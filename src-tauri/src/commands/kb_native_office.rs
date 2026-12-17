//! CR-150: bounded local document sessions with source identity and version CAS.
use super::{db, files, onlyoffice::open_task::WorkDir, preview, resolve, writable_diagram_root};
use base64::{engine::general_purpose::STANDARD, Engine};
use knowledge_xlsx::{
    Cell as XlsxCell, Edit as XlsxEdit, SheetInfo as XlsxSheetInfo, Workbook as XlsxWorkbook,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

const MAX_CHUNK: usize = 1024 * 1024;
const MAX_SESSIONS: usize = 16;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOfficeView {
    session_id: String,
    file_name: String,
    relative_uri: String,
    format: String,
    editing: bool,
    size_bytes: u64,
    source_hash: String,
    saved: u32,
    dirty: bool,
    warning: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOfficeChunk {
    offset: u64,
    eof: bool,
    base64: String,
}

struct Upload {
    id: String,
    path: PathBuf,
    file: File,
    declared_bytes: u64,
    written_bytes: u64,
}

struct NativeSession {
    owner: String,
    library_id: String,
    note_id: String,
    source_root: PathBuf,
    source_entity: String,
    source_rel: String,
    work: WorkDir,
    snapshot_path: PathBuf,
    charts: preview::chart_links::OfflineCharts,
    view: NativeOfficeView,
    upload: Option<Upload>,
    workbook: Option<XlsxWorkbook<BufReader<File>>>,
    xlsx_edits: Vec<XlsxEdit>,
}

type SessionRef = Arc<Mutex<NativeSession>>;
static SESSIONS: OnceLock<Mutex<HashMap<String, SessionRef>>> = OnceLock::new();
fn sessions() -> &'static Mutex<HashMap<String, SessionRef>> {
    SESSIONS.get_or_init(Default::default)
}

fn sha256_file(file: &mut (impl Read + Seek)) -> Result<String, String> {
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let bytes = digest.finalize();
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn modern_format(relative_uri: &str) -> Result<String, String> {
    let extension = Path::new(relative_uri)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if matches!(extension.as_str(), "docx" | "xlsx" | "pptx") {
        Ok(extension)
    } else {
        Err("当前内置编辑仅支持 DOCX、XLSX 与 PPTX；旧格式原件保持不变".into())
    }
}

fn session(owner: &str, session_id: &str) -> Result<SessionRef, String> {
    let item = sessions()
        .lock()
        .map_err(|_| "Office会话状态不可用")?
        .get(session_id)
        .cloned()
        .ok_or("内置Office会话已结束")?;
    if item.lock().map_err(|_| "Office会话状态不可用")?.owner != owner {
        return Err("内置Office会话不属于当前窗口".into());
    }
    Ok(item)
}

#[tauri::command]
pub async fn kb_native_office_open(
    webview: tauri::Webview,
    library_id: String,
    note_id: String,
    editing: bool,
) -> Result<NativeOfficeView, String> {
    let owner = webview.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::knowledge_connection()?;
        let mut root = if editing {
            writable_diagram_root(&conn, &library_id)?
        } else {
            super::enabled_root(&conn, &library_id)?
        };
        let (relative_uri, _) = resolve(&conn, &mut root, &library_id, &note_id)?;
        let format = modern_format(&relative_uri)?;
        let file_name = Path::new(&relative_uri)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Office 文档")
            .to_owned();
        let mut source = files::open_snapshot(&mut root, &relative_uri)?;
        let source_entity = files::snapshot_entity_id(&source)?;
        let size_bytes = source.metadata().map_err(|e| e.to_string())?.len();
        if size_bytes == 0 {
            return Err("Office文件为空，未修改原件".into());
        }
        let folder = crate::storage_layout::category("office")?.join("native-work/sessions");
        let work = WorkDir::new(&folder)?;
        let pending_path = work.path.join(format!("source.pending.{format}"));
        let mut input = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pending_path)
            .map_err(|e| e.to_string())?;
        let (_, source_sha) = files::office_stream::copy_hash_revision(&mut source, &mut input)?;
        drop(input);
        let input_path = work.path.join(format!("source-{source_sha}.{format}"));
        fs::rename(&pending_path, &input_path).map_err(|e| e.to_string())?;
        root.verify()?;
        if files::snapshot_entity_id(&source)? != source_entity {
            return Err("文档打开期间原件身份变化，未建立编辑会话".into());
        }
        let offline_path = work.path.join(format!("offline-{source_sha}.{format}"));
        let charts = preview::chart_links::prepare(&input_path, &offline_path, &format)?;
        let snapshot_path = if charts.is_empty() {
            input_path.clone()
        } else {
            offline_path
        };
        let snapshot_size = fs::metadata(&snapshot_path)
            .map_err(|e| e.to_string())?
            .len();
        let warning = charts.has_inert_objects().then(|| {
            "文档含惰性嵌入对象或外部图表；仅显示离线缓存，保存时将核验并恢复原始部件".to_string()
        });
        let session_id = uuid::Uuid::new_v4().to_string();
        let view = NativeOfficeView {
            session_id: session_id.clone(),
            file_name,
            relative_uri: relative_uri.clone(),
            format,
            editing,
            size_bytes: snapshot_size,
            source_hash: format!("sha256:{source_sha}"),
            saved: 0,
            dirty: false,
            warning,
        };
        let item = Arc::new(Mutex::new(NativeSession {
            owner,
            library_id,
            note_id,
            source_root: root.path.clone(),
            source_entity,
            source_rel: relative_uri,
            work,
            snapshot_path,
            charts,
            view: view.clone(),
            upload: None,
            workbook: None,
            xlsx_edits: Vec::new(),
        }));
        let mut active = sessions().lock().map_err(|_| "Office会话状态不可用")?;
        if active.len() >= MAX_SESSIONS {
            return Err("内置Office会话已满，请先关闭其他文档".into());
        }
        active.insert(session_id, item);
        Ok(view)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_read(
    webview: tauri::Webview,
    session_id: String,
    offset: u64,
    length: usize,
) -> Result<NativeOfficeChunk, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if length == 0 || length > MAX_CHUNK {
            return Err("Office分块读取长度超出范围".into());
        }
        let session = item.lock().map_err(|_| "Office会话状态不可用")?;
        let mut file = File::open(&session.snapshot_path).map_err(|e| e.to_string())?;
        let size = file.metadata().map_err(|e| e.to_string())?.len();
        if offset > size {
            return Err("Office分块偏移超出文件范围".into());
        }
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| e.to_string())?;
        let mut bytes = vec![0; (size - offset).min(length as u64) as usize];
        let count = file.read(&mut bytes).map_err(|e| e.to_string())?;
        bytes.truncate(count);
        Ok(NativeOfficeChunk {
            offset,
            eof: offset + count as u64 >= size,
            base64: STANDARD.encode(bytes),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_save_begin(
    webview: tauri::Webview,
    session_id: String,
    size_bytes: u64,
) -> Result<String, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if !session.view.editing {
            return Err("当前文档为只读会话".into());
        }
        if session.upload.is_some() {
            return Err("已有一份Office文档正在暂存".into());
        }
        if size_bytes == 0 {
            return Err("Office保存副本大小无效".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let path = session
            .work
            .path
            .join(format!("draft-{id}.{}", session.view.format));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        session.upload = Some(Upload {
            id: id.clone(),
            path,
            file,
            declared_bytes: size_bytes,
            written_bytes: 0,
        });
        session.view.dirty = true;
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_save_write(
    webview: tauri::Webview,
    session_id: String,
    upload_id: String,
    offset: u64,
    base64: String,
) -> Result<u64, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if base64.len() > (MAX_CHUNK * 4 / 3) + 8 {
            return Err("Office分块写入长度超出范围".into());
        }
        let bytes = STANDARD.decode(base64).map_err(|_| "Office分块编码无效")?;
        if bytes.is_empty() || bytes.len() > MAX_CHUNK {
            return Err("Office分块写入长度超出范围".into());
        }
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        let upload = session
            .upload
            .as_mut()
            .ok_or("没有待写入的Office暂存文件")?;
        if upload.id != upload_id || upload.written_bytes != offset {
            return Err("Office暂存版本或分块顺序不匹配".into());
        }
        if upload.written_bytes + bytes.len() as u64 > upload.declared_bytes {
            return Err("Office暂存内容超过申报长度".into());
        }
        upload.file.write_all(&bytes).map_err(|e| e.to_string())?;
        upload.written_bytes += bytes.len() as u64;
        Ok(upload.written_bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_save_abort(
    webview: tauri::Webview,
    session_id: String,
    upload_id: String,
) -> Result<(), String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        let upload = session
            .upload
            .as_mut()
            .ok_or("没有待放弃的Office暂存文件")?;
        if upload.id != upload_id {
            return Err("Office暂存版本不匹配".into());
        }
        upload.file.flush().map_err(|e| e.to_string())?;
        upload.file.sync_all().map_err(|e| e.to_string())?;
        let upload = session.upload.take().ok_or("Office暂存文件已关闭")?;
        drop(upload.file);
        fs::remove_file(upload.path).map_err(|e| format!("Office暂存草稿删除失败：{e}"))?;
        session.view.dirty = true;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_save_commit(
    webview: tauri::Webview,
    session_id: String,
    upload_id: String,
) -> Result<NativeOfficeView, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        let draft = {
            let upload = session.upload.as_mut().ok_or("没有待提交的Office文档")?;
            if upload.id != upload_id || upload.written_bytes != upload.declared_bytes {
                return Err("Office文档暂存尚未完整，草稿保持不变".into());
            }
            upload.file.flush().map_err(|e| e.to_string())?;
            upload.file.sync_all().map_err(|e| e.to_string())?;
            upload.path.clone()
        };
        commit_draft(&mut session, &draft, &upload_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn commit_draft(
    session: &mut NativeSession,
    draft: &Path,
    upload_id: &str,
) -> Result<NativeOfficeView, String> {
    let format = session.view.format.clone();
    let restored = session
        .work
        .path
        .join(format!("restored-{upload_id}.{format}"));
    if session.charts.is_empty() {
        fs::copy(draft, &restored).map_err(|e| e.to_string())?;
    } else {
        preview::chart_links::restore(&session.charts, draft, &restored, &format)?;
    }
    let mut draft_file = File::open(&restored).map_err(|e| e.to_string())?;
    preview::check_office(&mut draft_file, &format)?;
    let output_sha = sha256_file(&mut draft_file)?;
    let next_static = session
        .work
        .path
        .join(format!("offline-next-{upload_id}.{format}"));
    let next_charts = preview::chart_links::prepare(&restored, &next_static, &format)?;
    let next_snapshot = if next_charts.is_empty() {
        restored.clone()
    } else {
        next_static
    };
    let next_size = fs::metadata(&next_snapshot)
        .map_err(|e| e.to_string())?
        .len();
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let conn = db::knowledge_connection()?;
    let mut root = writable_diagram_root(&conn, &session.library_id)?;
    if root.path != session.source_root {
        return Err("知识库根已变化，编辑副本保留".into());
    }
    let (relative_uri, _) = resolve(&conn, &mut root, &session.library_id, &session.note_id)?;
    if relative_uri != session.source_rel {
        return Err("Office原件路径已变化，编辑副本保留".into());
    }
    let (_, committed_entity) = files::office_stream::commit_checked(
        &mut root,
        &relative_uri,
        Some(&session.view.source_hash),
        Some(&session.source_entity),
        Some(&output_sha),
        &restored,
    )?;
    session.source_entity = committed_entity;
    session.view.source_hash = format!("sha256:{output_sha}");
    session.view.size_bytes = next_size;
    session.view.saved += 1;
    session.view.dirty = false;
    session.view.warning = next_charts.has_inert_objects().then(|| {
        "文档含惰性嵌入对象或外部图表；仅显示离线缓存，保存时将核验并恢复原始部件".to_string()
    });
    session.snapshot_path = next_snapshot;
    session.charts = next_charts;
    session.upload = None;
    session.workbook = None;
    session.xlsx_edits.clear();
    if let Err(error) = super::touch_source(&conn, &session.library_id) {
        session.view.warning = Some(format!("文档已保存，但知识库索引通知失败：{error}"));
    }
    Ok(session.view.clone())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeXlsxMeta {
    sheets: Vec<XlsxSheetInfo>,
    active: usize,
    read_only_reason: Option<String>,
}

fn ensure_xlsx(session: &mut NativeSession) -> Result<(), String> {
    if session.workbook.is_none() {
        let file =
            File::open(&session.snapshot_path).map_err(|e| format!("Excel 原件读取失败：{e}"))?;
        session.workbook = Some(
            XlsxWorkbook::open(BufReader::new(file))
                .map_err(|e| format!("Excel 工作簿无法解析：{e}"))?,
        );
    }
    Ok(())
}

fn xlsx_sheet<'a>(
    workbook: &'a XlsxWorkbook<BufReader<File>>,
    index: usize,
) -> Result<&'a XlsxSheetInfo, String> {
    workbook
        .sheets()
        .get(index)
        .ok_or_else(|| "Excel 工作表不存在".to_string())
}

fn xlsx_display(address: &str, value: &knowledge_xlsx::Value) -> XlsxCell {
    match value {
        knowledge_xlsx::Value::Text(text) => XlsxCell {
            address: address.to_owned(),
            value: text.clone(),
            formula: None,
            style: None,
            kind: "inlineStr".into(),
        },
        knowledge_xlsx::Value::Number(number) => XlsxCell {
            address: address.to_owned(),
            value: number.clone(),
            formula: None,
            style: None,
            kind: "n".into(),
        },
        knowledge_xlsx::Value::Bool(value) => XlsxCell {
            address: address.to_owned(),
            value: if *value { "1" } else { "0" }.into(),
            formula: None,
            style: None,
            kind: "b".into(),
        },
        knowledge_xlsx::Value::Formula(formula) => XlsxCell {
            address: address.to_owned(),
            value: String::new(),
            formula: Some(formula.clone()),
            style: None,
            kind: "str".into(),
        },
    }
}

#[tauri::command]
pub async fn kb_native_office_xlsx_meta(
    webview: tauri::Webview,
    session_id: String,
) -> Result<NativeXlsxMeta, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if session.view.format != "xlsx" {
            return Err("当前会话不是 Excel 文档".into());
        }
        ensure_xlsx(&mut session)?;
        let workbook = session.workbook.as_ref().ok_or("Excel 工作簿未就绪")?;
        Ok(NativeXlsxMeta {
            sheets: workbook.sheets().to_vec(),
            active: workbook.active_sheet,
            read_only_reason: workbook.read_only_reason().map(str::to_owned),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_xlsx_window(
    webview: tauri::Webview,
    session_id: String,
    sheet: usize,
    top: u32,
    left: u32,
    height: u32,
    width: u32,
) -> Result<Vec<XlsxCell>, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if session.view.format != "xlsx" {
            return Err("当前会话不是 Excel 文档".into());
        }
        ensure_xlsx(&mut session)?;
        session
            .workbook
            .as_ref()
            .ok_or("Excel 工作簿未就绪")?
            .window(sheet, top, left, height, width)
            .map_err(|e| format!("Excel 视口读取失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_xlsx_edit(
    webview: tauri::Webview,
    session_id: String,
    sheet: usize,
    address: String,
    value: knowledge_xlsx::Value,
) -> Result<XlsxCell, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if session.view.format != "xlsx" || !session.view.editing {
            return Err("当前 Excel 会话不可编辑".into());
        }
        ensure_xlsx(&mut session)?;
        let workbook = session.workbook.as_ref().ok_or("Excel 工作簿未就绪")?;
        if workbook.read_only_reason().is_some() {
            return Err(workbook.read_only_reason().unwrap_or("Excel 只读").into());
        }
        let info = xlsx_sheet(workbook, sheet)?;
        if info.hidden {
            return Err("隐藏工作表不能编辑".into());
        }
        let address = address.trim().to_ascii_uppercase();
        let (row, column) = knowledge_xlsx::address(&address).map_err(|e| e.to_string())?;
        if row > info.row_count || column > info.column_count {
            return Err("单元格超出工作表维度".into());
        }
        knowledge_xlsx::validate_value(&value).map_err(|e| format!("单元格内容无效：{e}"))?;
        let display = xlsx_display(&address, &value);
        if let Some(existing) = session
            .xlsx_edits
            .iter_mut()
            .find(|edit| edit.sheet == sheet && edit.address == address)
        {
            existing.value = value;
        } else {
            if session.xlsx_edits.len() >= 10_000 {
                return Err("单次打开的 Excel 修改不能超过 10000 个单元格".into());
            }
            session.xlsx_edits.push(XlsxEdit {
                sheet,
                address,
                value,
            });
        }
        session.view.dirty = true;
        Ok(display)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_xlsx_discard_edits(
    webview: tauri::Webview,
    session_id: String,
) -> Result<NativeOfficeView, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if session.view.format != "xlsx" {
            return Err("当前会话不是 Excel 文档".into());
        }
        if session.upload.is_some() {
            return Err("Excel 已进入保存暂存，不能放弃已提交的暂存".into());
        }
        session.xlsx_edits.clear();
        session.view.dirty = false;
        Ok(session.view.clone())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kb_native_office_xlsx_save(
    webview: tauri::Webview,
    session_id: String,
) -> Result<NativeOfficeView, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = item.lock().map_err(|_| "Office会话状态不可用")?;
        if session.view.format != "xlsx" || !session.view.editing {
            return Err("当前 Excel 会话不可保存".into());
        }
        if session.xlsx_edits.is_empty() {
            return Err("没有待保存的 Excel 单元格修改".into());
        }
        ensure_xlsx(&mut session)?;
        let upload_id = uuid::Uuid::new_v4().to_string();
        let draft = session
            .work
            .path
            .join(format!("draft-xlsx-{upload_id}.xlsx"));
        {
            let workbook = session.workbook.as_ref().ok_or("Excel 工作簿未就绪")?;
            let output = File::create(&draft).map_err(|e| format!("Excel 暂存创建失败：{e}"))?;
            let output = workbook
                .save(&session.xlsx_edits, output)
                .map_err(|e| format!("Excel 最小写回失败：{e}"))?;
            output
                .sync_all()
                .map_err(|e| format!("Excel 暂存落盘失败：{e}"))?;
        }
        session.workbook = None;
        session.view.dirty = true;
        commit_draft(&mut session, &draft, &upload_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn preserve_recovery(session: &mut NativeSession) {
    if let Some(upload) = session.upload.as_mut() {
        let _ = upload.file.flush();
        let _ = upload.file.sync_all();
    }
    let xlsx_recovery = (!session.xlsx_edits.is_empty())
        .then(|| serde_json::to_vec_pretty(&session.xlsx_edits))
        .transpose();
    if let Ok(Some(bytes)) = &xlsx_recovery {
        let _ = fs::write(session.work.path.join("xlsx-edits.json"), bytes);
    }
    let manifest = serde_json::json!({
        "libraryId": session.library_id,
        "noteId": session.note_id,
        "relativeUri": session.source_rel,
        "format": session.view.format,
        "baseSha256": session.view.source_hash,
        "draftId": session.upload.as_ref().map(|upload| upload.id.as_str()),
        "draftBytes": session.upload.as_ref().map(|upload| upload.written_bytes),
        "declaredBytes": session.upload.as_ref().map(|upload| upload.declared_bytes),
        "xlsxEditCount": session.xlsx_edits.len(),
        "xlsxEdits": xlsx_recovery.as_ref().ok().and_then(|value| value.as_ref()).is_some().then_some("xlsx-edits.json"),
    });
    if fs::write(
        session.work.path.join("recovery.json"),
        manifest.to_string(),
    )
    .is_ok()
    {
        session.work.keep();
    }
}

#[tauri::command]
pub async fn kb_native_office_close(
    webview: tauri::Webview,
    session_id: String,
    discard: bool,
) -> Result<(), String> {
    let owner = webview.label().to_owned();
    let item = session(&owner, &session_id)?;
    {
        let mut held = item.lock().map_err(|_| "Office会话状态不可用")?;
        if held.view.dirty || held.upload.is_some() {
            if !discard {
                preserve_recovery(&mut held);
                return Err("Office草稿尚未保存；恢复副本已保留，请先保存或显式放弃".into());
            }
            held.view.dirty = false;
            held.upload = None;
        }
    }
    sessions()
        .lock()
        .map_err(|_| "Office会话状态不可用")?
        .remove(&session_id);
    Ok(())
}

pub fn close_window(owner: &str) {
    if let Ok(mut active) = sessions().lock() {
        active.retain(|_, item| {
            item.lock()
                .map(|mut session| {
                    if session.owner != owner {
                        return true;
                    }
                    if session.view.dirty || session.upload.is_some() {
                        preserve_recovery(&mut session);
                    }
                    false
                })
                .unwrap_or(true)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn format_gate_only_allows_modern_editable_packages() {
        assert_eq!(modern_format("a/DOCUMENT.DOCX").unwrap(), "docx");
        assert_eq!(modern_format("book.xlsx").unwrap(), "xlsx");
        assert_eq!(modern_format("deck.pptx").unwrap(), "pptx");
        assert!(modern_format("old.doc").is_err());
        assert!(modern_format("view.pdf").is_err());
    }

    #[test]
    fn session_capabilities_are_bound_to_the_owner() {
        let folder = std::env::temp_dir().join(format!("native-office-{}", uuid::Uuid::new_v4()));
        let work = WorkDir::new(&folder).unwrap();
        let session_id = uuid::Uuid::new_v4().to_string();
        sessions().lock().unwrap().insert(
            session_id.clone(),
            Arc::new(Mutex::new(NativeSession {
                owner: "window-a".into(),
                library_id: "lib".into(),
                note_id: "note".into(),
                source_root: folder.clone(),
                source_entity: "entity".into(),
                source_rel: "a.docx".into(),
                work,
                view: NativeOfficeView {
                    session_id: session_id.clone(),
                    file_name: "a.docx".into(),
                    relative_uri: "a.docx".into(),
                    format: "docx".into(),
                    editing: false,
                    size_bytes: 1,
                    source_hash: "sha256:base".into(),
                    saved: 0,
                    dirty: false,
                    warning: None,
                },
                snapshot_path: folder.join("source.docx"),
                charts: preview::chart_links::OfflineCharts::default(),
                upload: None,
                workbook: None,
                xlsx_edits: Vec::new(),
            })),
        );
        assert!(session("window-a", &session_id).is_ok());
        assert!(session("window-b", &session_id).is_err());
        sessions().lock().unwrap().remove(&session_id);
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn chunk_base64_and_sha256_are_deterministic() {
        let bytes = b"native office draft";
        let expected = sha256_file(&mut Cursor::new(bytes)).unwrap();
        let digest = Sha256::digest(bytes);
        assert_eq!(
            expected,
            digest
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        );
        assert_eq!(STANDARD.decode(STANDARD.encode(bytes)).unwrap(), bytes);
    }
}
