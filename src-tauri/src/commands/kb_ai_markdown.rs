//! CR-169 / FEAT-045：非 Markdown 多格式原文档转隐藏 AI 友好 Markdown 中转层（`.ai-md/`）。
//!
//! 核心约束：
//! 1. 中转文件统一存放在 `<library_root>/.ai-md/<safe_note_id>.ai.md`，在目录树、文件监控、
//!    全文快照编目与知识图谱节点中 100% 隐身不可见；
//! 2. 每个翻译出的语义块携带 `<!-- @prov {...} -->` 原文档精确位置（工作表/行区间、幻灯片页、
//!    Word 章节/表格、PDF 页码、图像离线 OCR 区域），派生出的卡片锚点与关系连线 100% 归属原文档；
//! 3. 按原文档 `(mtime, size, sourceHash, translatorVersion)` 增量同步，原文档修改后自动重译，
//!    原文档移入回收站或删除后自动级联清理 `.ai.md` 文件。

use crate::models::now_ms;
use calamine::{open_workbook_auto_from_rs, Data, Reader as CalamineReader};
use quick_xml::{events::Event, Reader as XmlReader};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub const AI_MD_DIR: &str = ".ai-md";
pub const TRANSLATOR_VERSION: &str = "ai-md-cr169-v1";

const MAX_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_XML_NODES: usize = 200_000;
const MAX_BLOCKS_PER_DOC: usize = 380;
const TABLE_ROWS_PER_BLOCK: usize = 45;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslatedBlock {
    pub ordinal: i64,
    pub heading: String,
    pub text: String,
    pub start_byte: i64,
    pub locator_json: String,
}

#[derive(Debug, Clone)]
pub struct AiMdTranslation {
    pub note_id: String,
    pub source_relative_uri: String,
    pub source_hash: String,
    pub md_hash: String,
    pub blocks: Vec<TranslatedBlock>,
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS kb_ai_md_projection (
            libraryId TEXT NOT NULL,
            noteId TEXT NOT NULL,
            sourceRelativeUri TEXT NOT NULL,
            sourceHash TEXT NOT NULL,
            sourceMtimeMs INTEGER NOT NULL,
            sourceSize INTEGER NOT NULL,
            translatorVersion TEXT NOT NULL,
            mdFileHash TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'ready',
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY(libraryId, noteId)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_ai_md_uri ON kb_ai_md_projection(libraryId, sourceRelativeUri);",
    )
    .map_err(|e| format!("CR-169 中转投影表初始化失败：{e}"))
}

pub fn normalized_extension(relative_uri: &str) -> String {
    let lower = relative_uri.trim().to_ascii_lowercase();
    if lower.ends_with(".mind.json") {
        return "mind.json".into();
    }
    if lower.ends_with(".flow.json") {
        return "flow.json".into();
    }
    lower
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_string())
        .unwrap_or_default()
}

pub fn is_native_markdown(relative_uri: &str) -> bool {
    matches!(
        normalized_extension(relative_uri).as_str(),
        "md" | "markdown" | "txt"
    )
}

pub fn is_translatable_non_md(relative_uri: &str) -> bool {
    matches!(
        normalized_extension(relative_uri).as_str(),
        "docx"
            | "pptx"
            | "xlsx"
            | "xls"
            | "csv"
            | "pdf"
            | "html"
            | "htm"
            | "mind.json"
            | "flow.json"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "bmp"
    )
}

pub fn is_supported_graph_source(relative_uri: &str) -> bool {
    let lower = relative_uri.to_ascii_lowercase();
    if lower
        .split('/')
        .any(|part| super::files::is_card_namespace_component(part) || part == "generated" || part == ".recycle")
    {
        return false;
    }
    is_native_markdown(relative_uri) || is_translatable_non_md(relative_uri)
}

fn safe_file_stem(note_id: &str) -> String {
    let mut out = String::with_capacity(note_id.len().min(96));
    for ch in note_id.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
        if out.len() >= 80 {
            break;
        }
    }
    if out.is_empty() {
        out.push_str("note");
    }
    let suffix = hex_sha256(note_id.as_bytes());
    format!("{out}-{}", &suffix[..12])
}

pub fn ai_md_file_path(root: &Path, note_id: &str) -> PathBuf {
    root.join(AI_MD_DIR)
        .join(format!("{}.ai.md", safe_file_stem(note_id)))
}

fn hex_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn ensure_hidden_ai_md_dir(root: &Path) -> Result<PathBuf, String> {
    let dir = root.join(AI_MD_DIR);
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("创建隐藏中转目录失败：{e}"))?;
    }
    #[cfg(windows)]
    {
        use windows::{
            core::HSTRING,
            Win32::Storage::FileSystem::{
                GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN,
                FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
            },
        };
        if let Some(s) = dir.to_str() {
            let clean = s.strip_prefix(r"\\?\").unwrap_or(s);
            let wide = HSTRING::from(clean);
            unsafe {
                let attrs = GetFileAttributesW(&wide);
                if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_HIDDEN.0) == 0 {
                    let _ = SetFileAttributesW(
                        &wide,
                        FILE_FLAGS_AND_ATTRIBUTES(attrs | FILE_ATTRIBUTE_HIDDEN.0),
                    );
                }
            }
        }
    }
    Ok(dir)
}

fn checked_original_path(root: &Path, relative_uri: &str) -> Result<PathBuf, String> {
    if relative_uri.is_empty()
        || relative_uri.starts_with('/')
        || relative_uri.contains('\\')
        || relative_uri
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == ".." || super::files::is_card_namespace_component(p))
    {
        return Err("KB_AI_MD_INVALID_PATH：无效的原文档相对路径".into());
    }
    let joined = root.join(relative_uri);
    let canonical = joined
        .canonicalize()
        .map_err(|_| "KB_AI_MD_SOURCE_MISSING：原文档不存在".to_string())?;
    if !canonical.starts_with(root) {
        return Err("KB_AI_MD_PATH_ESCAPE：原文档越出知识库根目录".into());
    }
    Ok(canonical)
}

fn file_stat_fingerprint(path: &Path) -> Result<(i64, i64), String> {
    let meta = fs::metadata(path).map_err(|e| format!("读取原文档元数据失败：{e}"))?;
    if !meta.is_file() {
        return Err("KB_AI_MD_NOT_FILE：目标不是普通文件".into());
    }
    let size = meta.len();
    if size > MAX_SOURCE_BYTES {
        return Err("KB_AI_MD_LIMIT：原文档超过 32MiB 安全解析上限".into());
    }
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Ok((mtime_ms, size as i64))
}

/// 同步单个非 MD 原文档至隐藏 `.ai-md/<note_id>.ai.md` 中转文件并返回带原件坐标的结构化切片。
/// 若原文档未变更且中转文件完整，则直接从 `.ai.md` 毫秒级反序列化复用。
pub fn sync_source_to_ai_md(
    conn: &Connection,
    library_id: &str,
    canonical_root: &Path,
    note_id: &str,
    relative_uri: &str,
    known_source_hash: Option<&str>,
) -> Result<AiMdTranslation, String> {
    ensure_schema(conn)?;
    let source_path = checked_original_path(canonical_root, relative_uri)?;
    let (mtime_ms, size_i64) = file_stat_fingerprint(&source_path)?;
    let target_md_path = ai_md_file_path(canonical_root, note_id);

    let cached_row: Option<(String, String, i64, i64, String, String)> = conn
        .query_row(
            "SELECT sourceRelativeUri, sourceHash, sourceMtimeMs, sourceSize, translatorVersion, mdFileHash
             FROM kb_ai_md_projection WHERE libraryId=?1 AND noteId=?2",
            params![library_id, note_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((old_uri, old_src_hash, old_mtime, old_size, old_ver, old_md_hash)) = cached_row {
        let hash_matches = known_source_hash.map_or(true, |h| h.is_empty() || h == old_src_hash);
        if old_mtime == mtime_ms
            && old_size == size_i64
            && old_ver == TRANSLATOR_VERSION
            && hash_matches
            && target_md_path.is_file()
        {
            if let Ok(md_content) = fs::read_to_string(&target_md_path) {
                if hex_sha256(md_content.as_bytes()) == old_md_hash {
                    if let Some(mut blocks) = parse_ai_md_blocks(&md_content) {
                        if old_uri != relative_uri {
                            // 原件仅重命名/移动目录：同步更新中转头与投影路径，无需重跑重型解析
                            let updated_md = render_ai_md(
                                note_id,
                                relative_uri,
                                &old_src_hash,
                                mtime_ms,
                                size_i64,
                                &mut blocks,
                            );
                            let new_md_hash = hex_sha256(updated_md.as_bytes());
                            write_atomic(&target_md_path, updated_md.as_bytes())?;
                            conn.execute(
                                "UPDATE kb_ai_md_projection SET sourceRelativeUri=?3, mdFileHash=?4, updatedAt=?5 WHERE libraryId=?1 AND noteId=?2",
                                params![library_id, note_id, relative_uri, new_md_hash, now_ms()],
                            )
                            .map_err(|e| e.to_string())?;
                            return Ok(AiMdTranslation {
                                note_id: note_id.into(),
                                source_relative_uri: relative_uri.into(),
                                source_hash: old_src_hash,
                                md_hash: new_md_hash,
                                blocks,
                            });
                        }
                        return Ok(AiMdTranslation {
                            note_id: note_id.into(),
                            source_relative_uri: relative_uri.into(),
                            source_hash: old_src_hash,
                            md_hash: old_md_hash,
                            blocks,
                        });
                    }
                }
            }
        }
    }

    let bytes = fs::read(&source_path).map_err(|e| format!("读取原文档失败：{e}"))?;
    if bytes.len() as u64 > MAX_SOURCE_BYTES {
        return Err("KB_AI_MD_LIMIT：原文档大小超限".into());
    }
    let actual_hash = hex_sha256(&bytes);
    let ext = normalized_extension(relative_uri);
    let doc_stem = relative_uri
        .rsplit('/')
        .next()
        .unwrap_or(relative_uri)
        .trim();

    let mut raw_blocks = match ext.as_str() {
        "docx" => translate_docx(&bytes, doc_stem)?,
        "pptx" => translate_pptx(&bytes, doc_stem)?,
        "xlsx" | "xls" => translate_excel(&bytes, doc_stem)?,
        "csv" => translate_csv(&bytes, doc_stem)?,
        "pdf" => translate_pdf(&bytes, &source_path, doc_stem)?,
        "html" | "htm" => translate_html(&bytes, doc_stem)?,
        "mind.json" => translate_mind_json(&bytes, doc_stem)?,
        "flow.json" => translate_flow_json(&bytes, doc_stem)?,
        "svg" => translate_svg(&bytes, doc_stem)?,
        "png" | "jpg" | "jpeg" | "webp" | "bmp" => translate_image(&source_path, &bytes, doc_stem)?,
        _ => return Err(format!("KB_AI_MD_UNSUPPORTED：暂不支持的中转格式 {ext}")),
    };

    raw_blocks.truncate(MAX_BLOCKS_PER_DOC);
    ensure_hidden_ai_md_dir(canonical_root)?;
    let rendered = render_ai_md(
        note_id,
        relative_uri,
        &actual_hash,
        mtime_ms,
        size_i64,
        &mut raw_blocks,
    );
    let md_hash = hex_sha256(rendered.as_bytes());
    write_atomic(&target_md_path, rendered.as_bytes())?;

    conn.execute(
        "INSERT INTO kb_ai_md_projection (libraryId, noteId, sourceRelativeUri, sourceHash, sourceMtimeMs, sourceSize, translatorVersion, mdFileHash, status, updatedAt)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ready', ?9)
         ON CONFLICT(libraryId, noteId) DO UPDATE SET
            sourceRelativeUri = excluded.sourceRelativeUri,
            sourceHash = excluded.sourceHash,
            sourceMtimeMs = excluded.sourceMtimeMs,
            sourceSize = excluded.sourceSize,
            translatorVersion = excluded.translatorVersion,
            mdFileHash = excluded.mdFileHash,
            status = 'ready',
            updatedAt = excluded.updatedAt",
        params![
            library_id,
            note_id,
            relative_uri,
            actual_hash,
            mtime_ms,
            size_i64,
            TRANSLATOR_VERSION,
            md_hash,
            now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(AiMdTranslation {
        note_id: note_id.into(),
        source_relative_uri: relative_uri.into(),
        source_hash: actual_hash,
        md_hash,
        blocks: raw_blocks,
    })
}

/// 当原文档移入回收站或从知识库删除时，自动级联删除对应的 `.ai-md/<noteId>.ai.md` 文件与投影账本。
pub fn cleanup_orphan_ai_md(
    conn: &Connection,
    library_id: &str,
    canonical_root: &Path,
    active_note_ids: &BTreeSet<String>,
) -> Result<usize, String> {
    ensure_schema(conn)?;
    let projected: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT noteId FROM kb_ai_md_projection WHERE libraryId=?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([library_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };

    let mut removed = 0usize;
    let expected_files: BTreeSet<String> = active_note_ids
        .iter()
        .map(|id| format!("{}.ai.md", safe_file_stem(id)))
        .collect();

    for note_id in projected {
        if !active_note_ids.contains(&note_id) {
            let path = ai_md_file_path(canonical_root, &note_id);
            let _ = fs::remove_file(path);
            conn.execute(
                "DELETE FROM kb_ai_md_projection WHERE libraryId=?1 AND noteId=?2",
                params![library_id, note_id],
            )
            .map_err(|e| e.to_string())?;
            removed += 1;
        }
    }

    let dir = canonical_root.join(AI_MD_DIR);
    if dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.ends_with(".ai.md") && !expected_files.contains(&name) {
                    let _ = fs::remove_file(entry.path());
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or("KB_AI_MD_DIR")?;
    let tmp = parent.join(format!(
        ".tmp-{}-{}.pending",
        target
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("aimd"),
        now_ms()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("写入隐藏中转临时文件失败：{e}"))?;
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("提交隐藏中转文件失败：{e}"));
    }
    Ok(())
}

fn render_ai_md(
    note_id: &str,
    relative_uri: &str,
    source_hash: &str,
    mtime_ms: i64,
    size: i64,
    blocks: &mut [TranslatedBlock],
) -> String {
    let mut out = String::new();
    out.push_str("---\n");
    out.push_str("schema: nestcraft-ai-md/v1\n");
    out.push_str(&format!("translatorVersion: {TRANSLATOR_VERSION}\n"));
    out.push_str(&format!(
        "sourceNoteId: {}\n",
        serde_json::to_string(note_id).unwrap_or_default()
    ));
    out.push_str(&format!(
        "sourceRelativeUri: {}\n",
        serde_json::to_string(relative_uri).unwrap_or_default()
    ));
    out.push_str(&format!("sourceHash: {source_hash}\n"));
    out.push_str(&format!("sourceMtimeMs: {mtime_ms}\n"));
    out.push_str(&format!("sourceSize: {size}\n"));
    out.push_str("---\n\n");

    for (idx, block) in blocks.iter_mut().enumerate() {
        block.ordinal = idx as i64;
        let meta = json!({
            "ordinal": block.ordinal,
            "heading": block.heading,
            "locator": serde_json::from_str::<Value>(&block.locator_json).unwrap_or_else(|_| json!({})),
        });
        out.push_str("<!-- @prov ");
        out.push_str(&serde_json::to_string(&meta).unwrap_or_else(|_| "{}".into()));
        out.push_str(" -->\n");
        let start = out.len() as i64;
        block.start_byte = start;
        let clean = block.text.trim().to_string();
        block.text = clean.clone();
        out.push_str(&clean);
        out.push_str("\n\n");
    }
    out
}

fn parse_ai_md_blocks(content: &str) -> Option<Vec<TranslatedBlock>> {
    let marker = "<!-- @prov ";
    let mut blocks = Vec::new();
    let mut search_from = 0usize;
    while let Some(rel_pos) = content[search_from..].find(marker) {
        let marker_start = search_from + rel_pos;
        let json_start = marker_start + marker.len();
        let close_rel = content[json_start..].find(" -->\n")?;
        let json_end = json_start + close_rel;
        let meta: Value = serde_json::from_str(&content[json_start..json_end]).ok()?;
        let body_start = json_end + " -->\n".len();
        let next_marker = content[body_start..]
            .find(marker)
            .map(|p| body_start + p)
            .unwrap_or(content.len());
        let text = content[body_start..next_marker].trim().to_string();
        if !text.is_empty() {
            let locator_val = meta.get("locator").cloned().unwrap_or_else(|| json!({}));
            blocks.push(TranslatedBlock {
                ordinal: meta
                    .get("ordinal")
                    .and_then(Value::as_i64)
                    .unwrap_or(blocks.len() as i64),
                heading: meta
                    .get("heading")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                text,
                start_byte: body_start as i64,
                locator_json: serde_json::to_string(&locator_val).unwrap_or_default(),
            });
        }
        search_from = next_marker;
    }
    Some(blocks)
}

fn escape_md_cell(value: &str) -> String {
    value
        .replace('\r', " ")
        .replace('\n', " ")
        .replace('|', "\\|")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn push_block(
    blocks: &mut Vec<TranslatedBlock>,
    heading: &str,
    body: String,
    locator: Value,
) {
    let trimmed = body.trim();
    if trimmed.is_empty() || blocks.len() >= MAX_BLOCKS_PER_DOC {
        return;
    }
    // 单块过长时按双换行优雅切块（<= 3600 字节），保持标题与原件溯源
    if trimmed.len() <= 3600 {
        blocks.push(TranslatedBlock {
            ordinal: blocks.len() as i64,
            heading: heading.trim().to_string(),
            text: trimmed.to_string(),
            start_byte: 0,
            locator_json: serde_json::to_string(&locator).unwrap_or_default(),
        });
        return;
    }
    let mut current = String::new();
    for line in trimmed.lines() {
        if !current.is_empty() && current.len() + line.len() + 1 > 3200 {
            blocks.push(TranslatedBlock {
                ordinal: blocks.len() as i64,
                heading: heading.trim().to_string(),
                text: current.trim().to_string(),
                start_byte: 0,
                locator_json: serde_json::to_string(&locator).unwrap_or_default(),
            });
            current.clear();
            if blocks.len() >= MAX_BLOCKS_PER_DOC {
                return;
            }
        }
        if !current.is_empty() {
            current.push('\n');
        }
        current.push_str(line);
    }
    if !current.trim().is_empty() && blocks.len() < MAX_BLOCKS_PER_DOC {
        blocks.push(TranslatedBlock {
            ordinal: blocks.len() as i64,
            heading: heading.trim().to_string(),
            text: current.trim().to_string(),
            start_byte: 0,
            locator_json: serde_json::to_string(&locator).unwrap_or_default(),
        });
    }
}

// ==================== XML / OOXML 安全辅助结构 ====================

#[derive(Default, Debug)]
struct XmlNode {
    local: String,
    attrs: BTreeMap<String, String>,
    text: String,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn attr(&self, name: &str) -> &str {
        if let Some(v) = self.attrs.get(name) {
            return v;
        }
        for (k, v) in &self.attrs {
            if k.rsplit(':').next() == Some(name) {
                return v;
            }
        }
        ""
    }

    fn find_all<'a>(&'a self, local_name: &str, out: &mut Vec<&'a XmlNode>) {
        if self.local == local_name {
            out.push(self);
        }
        for c in &self.children {
            c.find_all(local_name, out);
        }
    }

    fn descendants(&self, local_name: &str) -> Vec<&XmlNode> {
        let mut out = Vec::new();
        self.find_all(local_name, &mut out);
        out
    }

    fn collect_text(&self) -> String {
        if matches!(self.local.as_str(), "t" | "v") && self.children.is_empty() {
            return self.text.clone();
        }
        let mut out = String::new();
        if !self.text.is_empty() && self.children.is_empty() {
            out.push_str(&self.text);
        }
        for child in &self.children {
            out.push_str(&child.collect_text());
            match child.local.as_str() {
                "br" => out.push(' '),
                "tab" => out.push('\t'),
                _ => {}
            }
        }
        out
    }
}

fn parse_xml_safe(bytes: &[u8]) -> Result<XmlNode, String> {
    let mut reader = XmlReader::from_reader(bytes);
    let mut stack = vec![XmlNode::default()];
    let mut nodes = 0usize;
    loop {
        match reader
            .read_event()
            .map_err(|_| "KB_AI_MD_XML：XML 结构无效".to_string())?
        {
            Event::Start(e) => {
                nodes += 1;
                if nodes > MAX_XML_NODES || stack.len() > 72 {
                    return Err("KB_AI_MD_XML_LIMIT：XML 节点或嵌套超限".into());
                }
                stack.push(build_xml_node(&e)?);
            }
            Event::Empty(e) => {
                nodes += 1;
                if nodes > MAX_XML_NODES {
                    return Err("KB_AI_MD_XML_LIMIT：XML 节点超限".into());
                }
                let n = build_xml_node(&e)?;
                stack.last_mut().unwrap().children.push(n);
            }
            Event::End(_) => {
                if stack.len() < 2 {
                    return Err("KB_AI_MD_XML_STACK".into());
                }
                let n = stack.pop().unwrap();
                stack.last_mut().unwrap().children.push(n);
            }
            Event::Text(e) => {
                let raw = e.decode().map_err(|_| "KB_AI_MD_XML_ENC")?;
                let text = quick_xml::escape::unescape(&raw).map_err(|_| "KB_AI_MD_XML_ESC")?;
                stack.last_mut().unwrap().text.push_str(&text);
            }
            Event::CData(e) => {
                let raw = e.decode().map_err(|_| "KB_AI_MD_XML_ENC")?;
                stack.last_mut().unwrap().text.push_str(&raw);
            }
            Event::DocType(_) => return Err("KB_AI_MD_XML_DTD：拒绝 DTD 声明".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(stack.pop().unwrap_or_default())
}

fn build_xml_node(e: &quick_xml::events::BytesStart<'_>) -> Result<XmlNode, String> {
    let qname = String::from_utf8_lossy(e.name().as_ref()).into_owned();
    let local = qname.rsplit(':').next().unwrap_or(&qname).to_string();
    let mut attrs = BTreeMap::new();
    for a in e.attributes().flatten() {
        let k = String::from_utf8_lossy(a.key.as_ref()).into_owned();
        let raw_v = String::from_utf8_lossy(&a.value);
        let v = quick_xml::escape::unescape(&raw_v)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_v.into_owned());
        attrs.insert(k, v);
    }
    Ok(XmlNode {
        local,
        attrs,
        ..Default::default()
    })
}

fn read_ooxml_parts(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "KB_AI_MD_OOXML：压缩包损坏或已加密".to_string())?;
    if archive.len() > 10_000 {
        return Err("KB_AI_MD_OOXML_LIMIT：条目过多".into());
    }
    let mut parts = BTreeMap::new();
    let mut total = 0u64;
    for idx in 0..archive.len() {
        let entry = archive
            .by_index(idx)
            .map_err(|_| "KB_AI_MD_OOXML_ENTRY".to_string())?;
        let name = entry.name().to_string();
        if !(name.ends_with(".xml") || name.ends_with(".rels")) {
            continue;
        }
        if entry.size() > 16 * 1024 * 1024 {
            return Err("KB_AI_MD_OOXML_ENTRY_SIZE".into());
        }
        let mut buf = Vec::new();
        entry
            .take(16 * 1024 * 1024 + 1)
            .read_to_end(&mut buf)
            .map_err(|_| "KB_AI_MD_OOXML_READ".to_string())?;
        total = total.saturating_add(buf.len() as u64);
        if total > MAX_EXPANDED_BYTES {
            return Err("KB_AI_MD_OOXML_EXPANDED".into());
        }
        parts.insert(name, buf);
    }
    Ok(parts)
}

fn resolve_ooxml_rels(parts: &BTreeMap<String, Vec<u8>>, base: &str) -> BTreeMap<String, String> {
    let Some((dir, file)) = base.rsplit_once('/') else {
        return BTreeMap::new();
    };
    let rel_path = format!("{dir}/_rels/{file}.rels");
    let Some(bytes) = parts.get(&rel_path) else {
        return BTreeMap::new();
    };
    let Ok(root) = parse_xml_safe(bytes) else {
        return BTreeMap::new();
    };
    let mut map = BTreeMap::new();
    for rel in root.descendants("Relationship") {
        if rel.attr("TargetMode").eq_ignore_ascii_case("External") {
            continue;
        }
        let id = rel.attr("Id");
        let target = rel.attr("Target");
        if id.is_empty() || target.is_empty() {
            continue;
        }
        let resolved = normalize_opc_path(dir, target);
        if !resolved.is_empty() {
            map.insert(id.to_string(), resolved);
        }
    }
    map
}

fn normalize_opc_path(base_dir: &str, target: &str) -> String {
    let mut segs: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for part in target.trim_start_matches('/').split('/') {
        match part {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            other => segs.push(other),
        }
    }
    segs.join("/")
}

// ==================== 1. DOCX -> AI 友好结构化 Markdown ====================

fn parse_docx_heading_styles(parts: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, usize> {
    let mut map = BTreeMap::new();
    for level in 1..=6 {
        map.insert(format!("Heading{level}"), level);
        map.insert(format!("heading{level}"), level);
        map.insert(format!("heading {level}"), level);
        map.insert(format!("{level}"), level);
    }
    let Some(bytes) = parts.get("word/styles.xml") else {
        return map;
    };
    let Ok(root) = parse_xml_safe(bytes) else {
        return map;
    };
    for style in root.descendants("style") {
        let style_id = style.attr("styleId");
        if style_id.is_empty() {
            continue;
        }
        let name_val = style
            .descendants("name")
            .first()
            .map(|n| n.attr("val").to_ascii_lowercase())
            .unwrap_or_default();
        let outline_lvl = style
            .descendants("outlineLvl")
            .first()
            .and_then(|n| n.attr("val").parse::<usize>().ok())
            .map(|v| (v + 1).min(6));
        if let Some(lvl) = outline_lvl {
            map.insert(style_id.to_string(), lvl);
        } else {
            for lvl in 1..=6 {
                if name_val == format!("heading {lvl}")
                    || name_val == format!("标题 {lvl}")
                    || name_val == format!("heading{lvl}")
                {
                    map.insert(style_id.to_string(), lvl);
                }
            }
        }
    }
    map
}

fn translate_docx(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let parts = read_ooxml_parts(bytes)?;
    let doc_bytes = parts
        .get("word/document.xml")
        .ok_or_else(|| "KB_AI_MD_DOCX：缺少 word/document.xml".to_string())?;
    let root = parse_xml_safe(doc_bytes)?;
    let heading_styles = parse_docx_heading_styles(&parts);

    let body = root
        .descendants("body")
        .into_iter()
        .next()
        .unwrap_or(&root);

    let mut blocks = Vec::new();
    let mut current_heading = doc_stem.to_string();
    let mut current_buf = String::new();
    let mut section_start_para = 1usize;
    let mut para_idx = 0usize;
    let mut table_idx = 0usize;

    let flush_prose = |blocks: &mut Vec<TranslatedBlock>,
                       heading: &str,
                       buf: &mut String,
                       para_from: usize,
                       para_to: usize| {
        if !buf.trim().is_empty() {
            push_block(
                blocks,
                heading,
                std::mem::take(buf),
                json!({
                    "format": "docx",
                    "section": heading,
                    "paragraphRange": format!("{para_from}-{}", para_to.max(para_from))
                }),
            );
        } else {
            buf.clear();
        }
    };

    for item in &body.children {
        match item.local.as_str() {
            "p" => {
                para_idx += 1;
                let mut line = item.collect_text().trim().to_string();
                // 补充段落内嵌入图片的说明文字
                for doc_pr in item.descendants("docPr") {
                    let descr = doc_pr.attr("descr").trim();
                    if !descr.is_empty() {
                        if !line.is_empty() {
                            line.push(' ');
                        }
                        line.push_str(&format!("（插图说明：{descr}）"));
                    }
                }
                if line.is_empty() {
                    continue;
                }
                let p_style = item
                    .descendants("pStyle")
                    .first()
                    .map(|n| n.attr("val"))
                    .unwrap_or("");
                let direct_outline = item
                    .descendants("outlineLvl")
                    .first()
                    .and_then(|n| n.attr("val").parse::<usize>().ok())
                    .map(|v| (v + 1).min(6));
                let heading_lvl = heading_styles
                    .get(p_style)
                    .copied()
                    .or(direct_outline);

                if let Some(lvl) = heading_lvl {
                    flush_prose(
                        &mut blocks,
                        &current_heading,
                        &mut current_buf,
                        section_start_para,
                        para_idx.saturating_sub(1),
                    );
                    current_heading = line.clone();
                    section_start_para = para_idx;
                    let hashes = "#".repeat(lvl.clamp(1, 6));
                    current_buf.push_str(&format!("{hashes} {line}\n\n"));
                } else {
                    let is_list = !item.descendants("numPr").is_empty();
                    if is_list {
                        current_buf.push_str(&format!("- {line}\n"));
                    } else {
                        current_buf.push_str(&line);
                        current_buf.push_str("\n\n");
                    }
                }
            }
            "tbl" => {
                table_idx += 1;
                flush_prose(
                    &mut blocks,
                    &current_heading,
                    &mut current_buf,
                    section_start_para,
                    para_idx,
                );
                section_start_para = para_idx + 1;
                let rows = extract_xml_table_rows(item, "tr", "tc");
                append_gfm_table_blocks(
                    &mut blocks,
                    &current_heading,
                    &rows,
                    |row_from, row_to| {
                        json!({
                            "format": "docx",
                            "section": current_heading,
                            "tableOrdinal": table_idx,
                            "rows": format!("{row_from}-{row_to}")
                        })
                    },
                );
            }
            _ => {}
        }
    }

    flush_prose(
        &mut blocks,
        &current_heading,
        &mut current_buf,
        section_start_para,
        para_idx,
    );
    Ok(blocks)
}

fn extract_xml_table_rows(tbl: &XmlNode, row_tag: &str, cell_tag: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    for child in &tbl.children {
        if child.local != row_tag {
            continue;
        }
        let mut row = Vec::new();
        for cell in &child.children {
            if cell.local == cell_tag {
                let mut cell_parts = Vec::new();
                for p in cell.descendants("p") {
                    let t = p.collect_text().trim().to_string();
                    if !t.is_empty() {
                        cell_parts.push(t);
                    }
                }
                let joined = if cell_parts.is_empty() {
                    cell.collect_text()
                } else {
                    cell_parts.join("；")
                };
                row.push(escape_md_cell(&joined));
            }
        }
        if row.iter().any(|c| !c.is_empty()) {
            rows.push(row);
        }
    }
    rows
}

fn append_gfm_table_blocks<F>(
    blocks: &mut Vec<TranslatedBlock>,
    heading: &str,
    rows: &[Vec<String>],
    make_locator: F,
) where
    F: Fn(usize, usize) -> Value,
{
    if rows.is_empty() {
        return;
    }
    let col_count = rows.iter().map(Vec::len).max().unwrap_or(0).clamp(1, 32);
    let header: Vec<String> = (0..col_count)
        .map(|idx| {
            let h = rows[0].get(idx).map(String::as_str).unwrap_or("").trim();
            if h.is_empty() {
                format!("列{}", idx + 1)
            } else {
                h.to_string()
            }
        })
        .collect();
    let sep: Vec<&str> = vec!["---"; col_count];
    let header_line = format!("| {} |", header.join(" | "));
    let sep_line = format!("| {} |", sep.join(" | "));

    let data_rows = if rows.len() > 1 { &rows[1..] } else { &rows[..] };
    for (chunk_idx, slice) in data_rows.chunks(TABLE_ROWS_PER_BLOCK).enumerate() {
        let start_row = chunk_idx * TABLE_ROWS_PER_BLOCK + 1;
        let end_row = start_row + slice.len().saturating_sub(1);
        let mut md = String::new();
        if !heading.is_empty() {
            md.push_str(&format!("## {heading}\n\n"));
        }
        md.push_str(&header_line);
        md.push('\n');
        md.push_str(&sep_line);
        md.push('\n');
        let mut seen_lines = BTreeSet::new();
        for (offset, r) in slice.iter().enumerate() {
            let cells: Vec<String> = (0..col_count)
                .map(|c| r.get(c).cloned().unwrap_or_default())
                .collect();
            let mut line = format!("| {} |", cells.join(" | "));
            if !seen_lines.insert(line.clone()) {
                // 保持行号后缀避免同一块内完全重复行导致逐字引文锚定歧义
                line = format!("| {} （行{}） |", cells.join(" | "), start_row + offset);
                seen_lines.insert(line.clone());
            }
            md.push_str(&line);
            md.push('\n');
        }
        push_block(blocks, heading, md, make_locator(start_row, end_row));
    }
}

// ==================== 2. PPTX -> AI 友好结构化 Markdown ====================

fn shape_coords(node: &XmlNode) -> (i64, i64) {
    for off in node.descendants("off") {
        let x = off.attr("x").parse::<i64>().unwrap_or(0);
        let y = off.attr("y").parse::<i64>().unwrap_or(0);
        return (y / 160_000, x);
    }
    (i64::MAX / 2, i64::MAX / 2)
}

fn is_title_shape(sp: &XmlNode) -> bool {
    sp.descendants("ph")
        .iter()
        .any(|ph| matches!(ph.attr("type"), "title" | "ctrTitle"))
}

fn translate_pptx(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let parts = read_ooxml_parts(bytes)?;
    let pres_base = "ppt/presentation.xml";
    let pres_bytes = parts
        .get(pres_base)
        .ok_or_else(|| "KB_AI_MD_PPTX：缺少 ppt/presentation.xml".to_string())?;
    let pres = parse_xml_safe(pres_bytes)?;
    let pres_rels = resolve_ooxml_rels(&parts, pres_base);

    let mut blocks = Vec::new();
    for (idx, sld_id) in pres.descendants("sldId").into_iter().enumerate() {
        let slide_no = idx + 1;
        let rid = {
            let explicit = sld_id.attr("r:id");
            if explicit.is_empty() {
                sld_id
                    .attrs
                    .iter()
                    .find(|(k, _)| k.ends_with(":id"))
                    .map(|(_, v)| v.as_str())
                    .unwrap_or("")
            } else {
                explicit
            }
        };
        let Some(slide_path) = pres_rels.get(rid) else {
            continue;
        };
        let Some(slide_bytes) = parts.get(slide_path) else {
            continue;
        };
        let Ok(slide_xml) = parse_xml_safe(slide_bytes) else {
            continue;
        };
        let slide_rels = resolve_ooxml_rels(&parts, slide_path);

        let mut slide_title = String::new();
        let mut body_lines: Vec<(i64, i64, String)> = Vec::new();
        let mut slide_tables: Vec<Vec<Vec<String>>> = Vec::new();

        // 收集文本框形状并按空间 (top, left) 排序
        for sp in slide_xml.descendants("sp") {
            let coords = shape_coords(sp);
            let mut paras = Vec::new();
            for p in sp.descendants("p") {
                let t = p.collect_text().trim().to_string();
                if !t.is_empty() {
                    paras.push(t);
                }
            }
            if paras.is_empty() {
                continue;
            }
            if slide_title.is_empty() && is_title_shape(sp) {
                slide_title = paras.join(" ");
            } else {
                let formatted = if paras.len() >= 2 {
                    paras
                        .into_iter()
                        .map(|p| format!("- {p}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                } else {
                    paras.remove(0)
                };
                body_lines.push((coords.0, coords.1, formatted));
            }
        }

        // 图片替代文本
        for pic in slide_xml.descendants("pic") {
            let coords = shape_coords(pic);
            for cnv in pic.descendants("cNvPr") {
                let descr = cnv.attr("descr").trim();
                if !descr.is_empty() {
                    body_lines.push((coords.0, coords.1, format!("> 图示说明：{descr}")));
                    break;
                }
            }
        }

        // 幻灯片表格
        for tbl in slide_xml.descendants("tbl") {
            let rows = extract_xml_table_rows(tbl, "tr", "tc");
            if !rows.is_empty() {
                slide_tables.push(rows);
            }
        }

        body_lines.sort_by_key(|(y, x, _)| (*y, *x));
        if slide_title.is_empty() {
            if let Some((_, _, first)) = body_lines.first() {
                slide_title = first
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim_start_matches("- ")
                    .chars()
                    .take(36)
                    .collect();
            }
        }
        let heading = if slide_title.is_empty() {
            format!("{doc_stem} · 第 {slide_no} 页")
        } else {
            format!("第 {slide_no} 页：{slide_title}")
        };

        let mut md = format!("# {heading}\n\n");
        for (_, _, text) in body_lines {
            md.push_str(&text);
            md.push_str("\n\n");
        }

        for rows in &slide_tables {
            let col_count = rows.iter().map(Vec::len).max().unwrap_or(1).clamp(1, 20);
            let head: Vec<String> = (0..col_count)
                .map(|c| {
                    let v = rows[0].get(c).cloned().unwrap_or_default();
                    if v.is_empty() {
                        format!("列{}", c + 1)
                    } else {
                        v
                    }
                })
                .collect();
            md.push_str(&format!("| {} |\n", head.join(" | ")));
            md.push_str(&format!("| {} |\n", vec!["---"; col_count].join(" | ")));
            for r in rows.iter().skip(1) {
                let cells: Vec<String> = (0..col_count)
                    .map(|c| r.get(c).cloned().unwrap_or_default())
                    .collect();
                md.push_str(&format!("| {} |\n", cells.join(" | ")));
            }
            md.push('\n');
        }

        // 演讲者备注（notesSlide）
        for rel_target in slide_rels.values() {
            if rel_target.contains("notesSlides/") {
                if let Some(note_bytes) = parts.get(rel_target) {
                    if let Ok(note_xml) = parse_xml_safe(note_bytes) {
                        let mut note_paras = Vec::new();
                        for p in note_xml.descendants("p") {
                            let t = p.collect_text().trim().to_string();
                            if !t.is_empty() && t.parse::<usize>().is_err() {
                                note_paras.push(t);
                            }
                        }
                        if !note_paras.is_empty() {
                            md.push_str("### 演讲者备注\n\n");
                            md.push_str(&note_paras.join("\n"));
                            md.push('\n');
                        }
                    }
                }
            }
        }

        if md.lines().count() > 2 {
            push_block(
                &mut blocks,
                &heading,
                md,
                json!({
                    "format": "pptx",
                    "slide": slide_no,
                    "title": slide_title
                }),
            );
        }
    }
    Ok(blocks)
}

// ==================== 3. XLSX / XLS / CSV -> AI 友好 GFM 表格 Markdown ====================

fn format_calamine_cell(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::DateTime(dt) => dt
            .as_datetime()
            .map(|d| d.to_string())
            .unwrap_or_else(|| cell.to_string()),
        Data::Float(f) => {
            if (f.fract()).abs() < 1e-9 {
                format!("{:.0}", f)
            } else {
                format!("{f}")
            }
        }
        other => other.to_string(),
    }
}

fn translate_excel(bytes: &[u8], _doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let mut workbook = open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|e| format!("KB_AI_MD_EXCEL：无法解析工作簿（{e}）"))?;
    let sheet_names = workbook.sheet_names().to_vec();
    let mut blocks = Vec::new();

    for (sheet_idx, sheet_name) in sheet_names.iter().take(64).enumerate() {
        let Ok(range) = workbook.worksheet_range(sheet_name) else {
            continue;
        };
        let mut rows = Vec::new();
        for row in range.rows().take(4000) {
            let converted: Vec<String> = row
                .iter()
                .take(32)
                .map(|c| escape_md_cell(&format_calamine_cell(c)))
                .collect();
            if converted.iter().any(|c| !c.is_empty()) {
                rows.push(converted);
            }
        }
        if rows.is_empty() {
            continue;
        }
        let heading = format!("工作表：{sheet_name}");
        append_gfm_table_blocks(&mut blocks, &heading, &rows, |r_from, r_to| {
            json!({
                "format": "xlsx",
                "sheet": sheet_name,
                "sheetOrdinal": sheet_idx + 1,
                "rows": format!("{r_from}-{r_to}")
            })
        });
    }
    Ok(blocks)
}

fn translate_csv(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_reader(Cursor::new(body));
    let mut rows = Vec::new();
    for record in reader.records().take(4000).flatten() {
        let row: Vec<String> = record.iter().take(32).map(escape_md_cell).collect();
        if row.iter().any(|c| !c.is_empty()) {
            rows.push(row);
        }
    }
    let mut blocks = Vec::new();
    let heading = format!("数据表：{doc_stem}");
    append_gfm_table_blocks(&mut blocks, &heading, &rows, |r_from, r_to| {
        json!({
            "format": "csv",
            "rows": format!("{r_from}-{r_to}")
        })
    });
    Ok(blocks)
}

// ==================== 4. PDF -> AI 友好结构化 Markdown ====================

fn looks_like_section_heading(line: &str) -> bool {
    let len = line.chars().count();
    if !(3..=42).contains(&len) {
        return false;
    }
    if line.ends_with(['。', '；', '，', '.', ',', ';']) {
        return false;
    }
    let first = line.chars().next().unwrap_or(' ');
    (first.is_ascii_digit() && (line.contains('.') || line.contains('、') || line.contains(' ')))
        || line.starts_with("第") && (line.contains('章') || line.contains('节'))
        || ["一、", "二、", "三、", "四、", "五、", "六、"]
            .iter()
            .any(|p| line.starts_with(p))
}

fn translate_pdf(
    bytes: &[u8],
    _source_path: &Path,
    doc_stem: &str,
) -> Result<Vec<TranslatedBlock>, String> {
    let doc = pdf_extract::Document::load_mem(bytes)
        .map_err(|_| "KB_AI_MD_PDF：PDF 损坏或受密码保护".to_string())?;
    if doc.is_encrypted() || doc.was_encrypted() {
        return Err("KB_AI_MD_PDF_ENCRYPTED：加密 PDF 不自动解密".into());
    }
    let pages = doc.get_pages();
    let mut blocks = Vec::new();

    for page_no in pages.keys().take(400) {
        let mut raw = String::new();
        if pdf_extract::output_doc_page(
            &doc,
            &mut pdf_extract::PlainTextOutput::new(&mut raw),
            *page_no,
        )
        .is_err()
        {
            continue;
        }
        let clean_lines: Vec<&str> = raw
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        if clean_lines.is_empty() {
            continue;
        }
        let mut page_heading = format!("{doc_stem} · 第 {page_no} 页");
        let mut md = String::new();
        for line in clean_lines {
            if looks_like_section_heading(line) {
                page_heading = line.to_string();
                md.push_str(&format!("\n## {line}\n\n"));
            } else {
                md.push_str(line);
                md.push('\n');
            }
        }
        push_block(
            &mut blocks,
            &page_heading,
            md,
            json!({
                "format": "pdf",
                "page": page_no
            }),
        );
    }
    Ok(blocks)
}

// ==================== 5. HTML / 脑图 / 流程图 / SVG -> 结构化 Markdown ====================

fn translate_html(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let html = String::from_utf8_lossy(bytes);
    let md = htmd::convert(&html).map_err(|e| format!("KB_AI_MD_HTML：{e}"))?;
    let mut blocks = Vec::new();
    push_block(
        &mut blocks,
        doc_stem,
        md,
        json!({ "format": "html" }),
    );
    Ok(blocks)
}

fn collect_mind_outline(node: &Value, depth: usize, out: &mut String) {
    let label = node
        .get("text")
        .or_else(|| node.get("title"))
        .or_else(|| node.get("label"))
        .or_else(|| node.get("topic"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !label.is_empty() {
        if depth == 0 {
            out.push_str(&format!("# {label}\n\n"));
        } else if depth == 1 {
            out.push_str(&format!("\n## {label}\n\n"));
        } else {
            let indent = "  ".repeat(depth.saturating_sub(2));
            out.push_str(&format!("{indent}- {label}\n"));
        }
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_mind_outline(child, depth + 1, out);
        }
    }
}

fn translate_mind_json(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let root: Value =
        serde_json::from_slice(bytes).map_err(|_| "KB_AI_MD_MIND：脑图 JSON 无效".to_string())?;
    let mut md = String::new();
    let target = root.get("root").unwrap_or(&root);
    collect_mind_outline(target, 0, &mut md);
    let mut blocks = Vec::new();
    push_block(
        &mut blocks,
        &format!("脑图：{doc_stem}"),
        md,
        json!({ "format": "mind" }),
    );
    Ok(blocks)
}

fn translate_flow_json(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let val: Value =
        serde_json::from_slice(bytes).map_err(|_| "KB_AI_MD_FLOW：流程图 JSON 无效".to_string())?;
    let mut id_to_label = BTreeMap::new();
    let mut md = format!("# 流程步骤：{doc_stem}\n\n");
    if let Some(nodes) = val.get("nodes").and_then(Value::as_array) {
        for (idx, n) in nodes.iter().enumerate() {
            let id = n.get("id").and_then(Value::as_str).unwrap_or("");
            let label = n
                .get("label")
                .or_else(|| n.get("text"))
                .or_else(|| n.get("data").and_then(|d| d.get("label")))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !label.is_empty() {
                if !id.is_empty() {
                    id_to_label.insert(id.to_string(), label.to_string());
                }
                md.push_str(&format!("{}. 节点：{label}\n", idx + 1));
            }
        }
    }
    if let Some(edges) = val.get("edges").and_then(Value::as_array) {
        if !edges.is_empty() {
            md.push_str("\n## 流程流转步骤\n\n");
            for (idx, e) in edges.iter().enumerate() {
                let from = e
                    .get("from")
                    .or_else(|| e.get("source"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let to = e
                    .get("to")
                    .or_else(|| e.get("target"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let rel = e.get("label").and_then(Value::as_str).unwrap_or("").trim();
                let from_name = id_to_label.get(from).map(String::as_str).unwrap_or(from);
                let to_name = id_to_label.get(to).map(String::as_str).unwrap_or(to);
                if !from_name.is_empty() && !to_name.is_empty() {
                    if rel.is_empty() {
                        md.push_str(&format!("{}. {from_name} → {to_name}\n", idx + 1));
                    } else {
                        md.push_str(&format!("{}. {from_name} →（{rel}）→ {to_name}\n", idx + 1));
                    }
                }
            }
        }
    }
    let mut blocks = Vec::new();
    push_block(
        &mut blocks,
        &format!("流程图：{doc_stem}"),
        md,
        json!({ "format": "flow" }),
    );
    Ok(blocks)
}

fn translate_svg(bytes: &[u8], doc_stem: &str) -> Result<Vec<TranslatedBlock>, String> {
    let root = parse_xml_safe(bytes)?;
    let mut items = Vec::new();
    let mut seen = BTreeSet::new();
    for tag in ["title", "desc", "text", "tspan"] {
        for n in root.descendants(tag) {
            let t = n.collect_text().trim().to_string();
            if t.chars().count() >= 2 && seen.insert(t.clone()) {
                items.push(t);
            }
        }
    }
    let mut blocks = Vec::new();
    if !items.is_empty() {
        let mut md = format!("# 矢量架构图：{doc_stem}\n\n");
        for (idx, item) in items.iter().enumerate() {
            md.push_str(&format!("{}. {item}\n", idx + 1));
        }
        push_block(
            &mut blocks,
            &format!("矢量图：{doc_stem}"),
            md,
            json!({ "format": "svg" }),
        );
    }
    Ok(blocks)
}

// ==================== 6. 图片 -> 本机系统离线 OCR + 元数据 -> 结构化 Markdown ====================

fn extract_png_text_chunks(bytes: &[u8]) -> Vec<String> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut pos = 8usize;
    while pos + 12 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let kind = &bytes[pos + 4..pos + 8];
        let data_start = pos + 8;
        let data_end = data_start.saturating_add(len);
        if data_end + 4 > bytes.len() {
            break;
        }
        if kind == b"tEXt" && len <= 65536 {
            let chunk = &bytes[data_start..data_end];
            if let Some(sep) = chunk.iter().position(|&b| b == 0) {
                let val = String::from_utf8_lossy(&chunk[sep + 1..]).trim().to_string();
                if val.chars().count() >= 6 {
                    out.push(val);
                }
            }
        } else if kind == b"iTXt" && len <= 65536 {
            let chunk = &bytes[data_start..data_end];
            if let Some(last_nul) = chunk.iter().rposition(|&b| b == 0) {
                let val = String::from_utf8_lossy(&chunk[last_nul + 1..])
                    .trim()
                    .to_string();
                if val.chars().count() >= 6 {
                    out.push(val);
                }
            }
        }
        pos = data_end + 4;
    }
    out
}

#[cfg(windows)]
fn run_native_offline_ocr(abs_path: &Path) -> Option<(u32, u32, Vec<String>)> {
    use windows::{
        core::HSTRING,
        Graphics::Imaging::BitmapDecoder,
        Media::Ocr::OcrEngine,
        Storage::{FileAccessMode, StorageFile},
    };
    let raw_path = abs_path.to_str()?;
    let clean_path = raw_path.strip_prefix(r"\\?\").unwrap_or(raw_path);
    let hpath = HSTRING::from(clean_path);
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    let (width, height, result) = rt.block_on(async {
        let file = StorageFile::GetFileFromPathAsync(&hpath).ok()?.await.ok()?;
        let stream = file.OpenAsync(FileAccessMode::Read).ok()?.await.ok()?;
        let decoder = BitmapDecoder::CreateAsync(&stream).ok()?.await.ok()?;
        let width = decoder.PixelWidth().ok()?;
        let height = decoder.PixelHeight().ok()?;
        if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
            return None;
        }
        let bitmap = decoder.GetSoftwareBitmapAsync().ok()?.await.ok()?;
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().ok()?;
        let result = engine.RecognizeAsync(&bitmap).ok()?.await.ok()?;
        Some((width, height, result))
    })?;
    let lines = result.Lines().ok()?;
    let count = lines.Size().ok()?;
    let mut recognized = Vec::new();
    let mut seen = BTreeSet::new();
    for i in 0..count {
        if let Ok(line) = lines.GetAt(i) {
            if let Ok(t) = line.Text() {
                // WinRT 中文 OCR 常在相邻汉字间插入单个空格，合并纯 CJK 间伪空格提升规则命中率
                let cleaned = normalize_cjk_ocr_spaces(&t.to_string_lossy());
                if !cleaned.is_empty() && seen.insert(cleaned.clone()) {
                    recognized.push(cleaned);
                }
            }
        }
    }
    Some((width, height, recognized))
}

#[cfg(not(windows))]
fn run_native_offline_ocr(_abs_path: &Path) -> Option<(u32, u32, Vec<String>)> {
    None
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x3000..=0x303F | 0xFF00..=0xFFEF
    )
}

fn normalize_cjk_ocr_spaces(input: &str) -> String {
    let chars: Vec<char> = input.trim().chars().collect();
    let mut out = String::with_capacity(input.len());
    for i in 0..chars.len() {
        let ch = chars[i];
        if ch == ' '
            && i > 0
            && i + 1 < chars.len()
            && is_cjk_char(chars[i - 1])
            && is_cjk_char(chars[i + 1])
        {
            continue;
        }
        out.push(ch);
    }
    out
}

fn translate_image(
    source_path: &Path,
    bytes: &[u8],
    doc_stem: &str,
) -> Result<Vec<TranslatedBlock>, String> {
    let mut lines = extract_png_text_chunks(bytes);
    let mut dims = (0u32, 0u32);
    if let Some((w, h, ocr_lines)) = run_native_offline_ocr(source_path) {
        dims = (w, h);
        for l in ocr_lines {
            if !lines.contains(&l) {
                lines.push(l);
            }
        }
    }

    let mut blocks = Vec::new();
    if lines.is_empty() {
        // 纯插画无任何可识别文本：保留空切片列表（完成指纹记录为 done 零卡片，不伪造虚假知识卡片）
        return Ok(blocks);
    }

    let clean_title = doc_stem
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(doc_stem);
    let heading = format!("图像识别：{clean_title}");
    let mut md = format!("# {heading}\n\n");
    for (idx, line) in lines.iter().enumerate() {
        if lines.len() >= 2 && !line.starts_with('|') && !line.starts_with('#') {
            md.push_str(&format!("{}. {line}\n", idx + 1));
        } else {
            md.push_str(line);
            md.push('\n');
        }
    }

    push_block(
        &mut blocks,
        &heading,
        md,
        json!({
            "format": "image",
            "ocr": true,
            "width": dims.0,
            "height": dims.1
        }),
    );
    Ok(blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_zip_bytes(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut cursor);
            let opts = zip::write::SimpleFileOptions::default();
            for (name, body) in entries {
                zip.start_file(*name, opts).unwrap();
                zip.write_all(body.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn docx_preserves_headings_and_gfm_tables_with_provenance() {
        let docx = make_zip_bytes(&[
            (
                "[Content_Types].xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>"#,
            ),
            (
                "word/styles.xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>"#,
            ),
            (
                "word/document.xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>权限门禁规范</w:t></w:r></w:p><w:p><w:r><w:t>增量授权是指按可信会话绑定的项目只读校验。</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>耗时</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>结论</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>热切入星图</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>14ms</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>零全表扫描</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>"#,
            ),
        ]);
        let blocks = translate_docx(&docx, "安全设计.docx").unwrap();
        assert_eq!(blocks.len(), 2);
        assert!(blocks[0].text.contains("# 权限门禁规范"));
        assert!(blocks[1].text.contains("| 指标 | 耗时 | 结论 |"));
        assert!(blocks[1].text.contains("| 热切入星图 | 14ms | 零全表扫描 |"));
        assert!(blocks[1].locator_json.contains(r#""format":"docx""#));
    }

    #[test]
    fn pptx_sorts_shapes_spatially_and_includes_speaker_notes() {
        let pptx = make_zip_bytes(&[
            (
                "[Content_Types].xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>"#,
            ),
            (
                "ppt/presentation.xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"#,
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/></Relationships>"#,
            ),
            (
                "ppt/slides/slide1.xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>全格式自动入图</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:spPr><a:xfrm><a:off x="100" y="900000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>因此业务无需手动转写 Markdown。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>"#,
            ),
            (
                "ppt/slides/_rels/slide1.xml.rels",
                r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>"#,
            ),
            (
                "ppt/notesSlides/notesSlide1.xml",
                r#"<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>补充说明：所有锚点始终指向原 PPT 文件。</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#,
            ),
        ]);
        let blocks = translate_pptx(&pptx, "季度评审.pptx").unwrap();
        assert_eq!(blocks.len(), 1);
        assert!(blocks[0].text.contains("# 第 1 页：全格式自动入图"));
        assert!(blocks[0].text.contains("演讲者备注"));
        assert!(blocks[0].locator_json.contains(r#""slide":1"#));
    }

    #[test]
    fn hidden_ai_md_roundtrip_updates_on_edit_and_cleans_up_on_delete() {
        let dir = std::env::temp_dir().join(format!("cr169-aimd-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let root = dir.canonicalize().unwrap();
        let conn = Connection::open_in_memory().unwrap();

        let csv_path = root.join("bench.csv");
        fs::write(&csv_path, "模块,优化前,优化后\n星图切入,1840ms,14ms\n").unwrap();

        let t1 = sync_source_to_ai_md(&conn, "lib1", &root, "note-csv", "bench.csv", None).unwrap();
        assert_eq!(t1.blocks.len(), 1);
        assert!(t1.blocks[0].text.contains("| 模块 | 优化前 | 优化后 |"));
        let hidden_file = ai_md_file_path(&root, "note-csv");
        assert!(hidden_file.is_file());
        assert!(super::super::files::is_card_namespace_component(AI_MD_DIR));

        // 修改原 CSV 文件：应自动重译并更新 md_hash
        fs::write(
            &csv_path,
            "模块,优化前,优化后,降幅\n星图切入,1840ms,14ms,-99.2%\n",
        )
        .unwrap();
        let t2 = sync_source_to_ai_md(&conn, "lib1", &root, "note-csv", "bench.csv", None).unwrap();
        assert_ne!(t1.md_hash, t2.md_hash);
        assert!(t2.blocks[0].text.contains("-99.2%"));

        // 原文件移除后：cleanup_orphan_ai_md 应级联删除物理 .ai.md 文件
        let active = BTreeSet::new();
        let cleaned = cleanup_orphan_ai_md(&conn, "lib1", &root, &active).unwrap();
        assert!(cleaned >= 1);
        assert!(!hidden_file.exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
