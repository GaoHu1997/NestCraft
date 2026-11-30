//! Explicit table/Office writes. File identity and CAS remain owned by knowledge_files.
use super::{db, files, resolve, writable_diagram_root};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Clone,serde::Serialize)]
#[serde(rename_all="camelCase")]
pub struct EditSession {
    session_id: String, library_id: String, note_id: String, relative_uri: String,
    expected_hash: String, working_path: String,
    #[serde(skip)] owner: String,
}
static SESSIONS: OnceLock<Mutex<HashMap<String,EditSession>>>=OnceLock::new();
fn sessions()->&'static Mutex<HashMap<String,EditSession>> { SESSIONS.get_or_init(||Mutex::new(HashMap::new())) }
pub(super) fn office_sessions_active()->bool { sessions().lock().map(|s|!s.is_empty()).unwrap_or(true) }
fn office_format(rel:&str)->Result<String,String> {
    let ext=Path::new(rel).extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    if ["doc","dot","docx","rtf","xls","xlsx","ppt","pps","pot","pptx"].contains(&ext.as_str()) { Ok(ext) } else { Err("此格式不支持 Office 工作副本编辑".into()) }
}
#[tauri::command]
pub fn kb_save_csv(id:String,note_id:String,relative_uri:String,expected_hash:String,content:String)->Result<super::KnowledgeFileData,String> {
    if content.len() as u64>files::TEXT_LIMIT||content.contains('\0') { return Err("表格保存仅支持1MiB内的UTF-8文本；草稿保留".into()); }
    let _mutation=files::MUTATION.lock().map_err(|_|"知识操作锁不可用")?;
    let guard=db::conn()?;let conn=guard.as_ref().ok_or("db not initialized")?;
    let mut root=writable_diagram_root(conn,&id)?;
    let (rel,title)=resolve(conn,&mut root,&id,&note_id)?;
    let ext=Path::new(&rel).extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    if rel!=relative_uri||!["csv","tsv"].contains(&ext.as_str()) { return Err("表格身份或格式不一致".into()); }
    let before=files::read_bytes(&mut root,&rel,files::TEXT_LIMIT)?;
    if files::hash(&before)!=expected_hash { return Err("文件已被外部修改：hash冲突，草稿保留".into()); }
    let bytes=encode_table(&before,&content)?;
    files::save_bytes(&mut root,&rel,&expected_hash,&bytes,files::TEXT_LIMIT)?;
    files::data(&mut root,&rel,&note_id,&title)
}
fn encode_table(before:&[u8],content:&str)->Result<Vec<u8>,String> {
    if before.starts_with(&[0xff,0xfe])||before.starts_with(&[0xfe,0xff]) {
        let le=before[0]==0xff;let mut bytes=before[..2].to_vec();
        for unit in content.encode_utf16() { bytes.extend_from_slice(&if le{unit.to_le_bytes()}else{unit.to_be_bytes()}); }
        return Ok(bytes);
    }
    if before.starts_with(&[0xef,0xbb,0xbf]) { let mut bytes=vec![0xef,0xbb,0xbf];bytes.extend_from_slice(content.as_bytes());return Ok(bytes); }
    if std::str::from_utf8(before).is_ok() { return Ok(content.as_bytes().to_vec()); }
    let (bytes,_,errors)=encoding_rs::GBK.encode(content);
    if errors { return Err("输入含原GBK编码无法表示的字符；草稿保留，未改变文件编码".into()); }
    Ok(bytes.into_owned())
}
#[tauri::command]
pub fn kb_office_edit_open(window:tauri::WebviewWindow,id:String,note_id:String)->Result<EditSession,String> {
    let _lease=super::plugins::lease("office")?;
    let mut sessions=sessions().lock().map_err(|_|"编辑会话锁不可用")?;
    if let Some(session)=sessions.values().find(|s|s.library_id==id&&s.note_id==note_id&&s.owner==window.label()) {
        launch_editor(Path::new(&session.working_path))?;
        return Ok(session.clone());
    }
    if sessions.len()>=8 { return Err("已有8份 Office 工作副本，请先完成并结束其中一份".into()); }
    let _mutation=files::MUTATION.lock().map_err(|_|"知识操作锁不可用")?;
    let guard=db::conn()?;let conn=guard.as_ref().ok_or("db not initialized")?;
    let mut root=writable_diagram_root(conn,&id)?;
    let (rel,_)=resolve(conn,&mut root,&id,&note_id)?;
    let format=office_format(&rel)?;
    let bytes=files::read_bytes(&mut root,&rel,files::FILE_LIMIT)?;
    let expected=files::hash(&bytes);
    // Validate exactly the bytes to be copied, through a private checked temporary file.
    let store=crate::storage_layout::category("office")?.join("edit-sessions");
    std::fs::create_dir_all(&store).map_err(|e|e.to_string())?;
    let _pins=files::SnapshotPins::new(&store)?;
    let session_id=uuid::Uuid::new_v4().to_string();
    let dir=store.join(&session_id);std::fs::create_dir(&dir).map_err(|e|e.to_string())?;
    let name=Path::new(&rel).file_name().ok_or("文件名无效")?;
    let work=dir.join(name);
    let mut file=std::fs::OpenOptions::new().read(true).write(true).create_new(true).open(&work).map_err(|e|e.to_string())?;
    file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?;
    super::preview::check_office(&mut file,&format)?;
    drop(file);
    let profile=dir.join("profile");super::preview::office_profile(&profile)?;
    let session=EditSession{session_id:session_id.clone(),library_id:id,note_id,relative_uri:rel,expected_hash:expected,working_path:work.display().to_string(),owner:window.label().to_string()};
    std::fs::write(dir.join("session.json"),serde_json::to_vec(&session).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    launch_editor(&work)?;
    sessions.insert(session_id,session.clone());Ok(session)
}
fn launch_editor(work:&Path)->Result<(),String> {
    let executable=crate::commands::kb_office::soffice_path(None)?;
    let profile=work.parent().ok_or("工作副本路径无效")?.join("profile");
    // No shell, no source path. A fresh profile disables macros and automatic link updates.
    std::process::Command::new(executable)
        .arg(format!("-env:UserInstallation={}",super::preview::file_url(&profile)?))
        .args(["--norestore","--nodefault","--nofirststartwizard"])
        .arg("-o").arg(&work).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
        .spawn().map_err(|e|format!("无法打开本机编辑器：{e}；工作副本已保留"))?;
    Ok(())
}
fn session_for(owner:&str,id:&str)->Result<EditSession,String> {
    let sessions=sessions().lock().map_err(|_|"编辑会话锁不可用")?;
    sessions.get(id).filter(|s|s.owner==owner).cloned().ok_or("编辑会话不存在或不属于当前窗口".into())
}
fn working_bytes(session:&EditSession)->Result<Vec<u8>,String> {
    let dir=crate::storage_layout::category("office")?.join("edit-sessions").join(&session.session_id);
    let mut root=files::SafeRoot::new(&dir)?;
    let name=PathBuf::from(&session.working_path).file_name().ok_or("工作副本路径无效")?.to_str().ok_or("工作副本路径无效")?.to_string();
    let bytes=files::read_bytes(&mut root,&name,files::FILE_LIMIT).map_err(|error|format!("工作副本暂不可读：请先在本机编辑器保存并关闭文档，再提交；副本保留。{error}"))?;
    let mut file=files::open_snapshot(&mut root,&name)?;
    super::preview::check_office(&mut file,&office_format(&session.relative_uri)?)?;
    // Read again from the held snapshot, so validation and committed bytes cannot diverge.
    file.seek(SeekFrom::Start(0)).map_err(|e|e.to_string())?;
    let mut checked=Vec::new();file.take(files::FILE_LIMIT+1).read_to_end(&mut checked).map_err(|e|e.to_string())?;
    if bytes!=checked { return Err("工作副本仍在保存，请完成保存后重试".into()); }
    Ok(bytes)
}
#[tauri::command]
pub fn kb_office_edit_commit(window:tauri::WebviewWindow,session_id:String)->Result<serde_json::Value,String> {
    let _lease=super::plugins::lease("office")?;
    let session=session_for(window.label(),&session_id)?;
    let bytes=working_bytes(&session)?;
    let _mutation=files::MUTATION.lock().map_err(|_|"知识操作锁不可用")?;
    let guard=db::conn()?;let conn=guard.as_ref().ok_or("db not initialized")?;
    let mut root=writable_diagram_root(conn,&session.library_id)?;
    let (rel,_)=resolve(conn,&mut root,&session.library_id,&session.note_id)?;
    if rel!=session.relative_uri { return Err("原件路径已改变；工作副本保留，未覆盖".into()); }
    let hash=files::save_bytes(&mut root,&rel,&session.expected_hash,&bytes,files::FILE_LIMIT)?;
    if let Some(current)=sessions().lock().map_err(|_|"编辑会话锁不可用")?.get_mut(&session_id) { current.expected_hash=hash.clone(); }
    Ok(serde_json::json!({"noteId":session.note_id,"relativeUri":rel,"hash":hash,"sizeBytes":bytes.len()}))
}
#[tauri::command]
pub fn kb_office_edit_close(window:tauri::WebviewWindow,session_id:String)->Result<(),String> {
    let _=session_for(window.label(),&session_id)?;
    sessions().lock().map_err(|_|"编辑会话锁不可用")?.remove(&session_id);
    // A finished session retains its working file for recovery. Never delete an open user's document.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_encoding_preserves_bom_and_rejects_unrepresentable_gbk() {
        let text="名称,编码\r\n中文,00123\r\n";
        let utf8=encode_table(&[0xef,0xbb,0xbf],text).unwrap();
        assert!(utf8.starts_with(&[0xef,0xbb,0xbf]));assert_eq!(&utf8[3..],text.as_bytes());
        for bom in [[0xff,0xfe],[0xfe,0xff]] { let bytes=encode_table(&bom,text).unwrap();let (encoding,offset)=encoding_rs::Encoding::for_bom(&bytes).unwrap();assert_eq!(offset,2);assert_eq!(encoding.decode_without_bom_handling_and_without_replacement(&bytes[2..]).unwrap(),text); }
        let gbk=encoding_rs::GBK.encode("中文").0.into_owned();
        assert_eq!(encoding_rs::GBK.decode(&encode_table(&gbk,text).unwrap()).0,text);
        assert!(encode_table(&gbk,"🚀").is_err());
    }
    #[test]
    fn binary_save_is_atomic_and_checks_original_hash() {
        #[cfg(windows)] {
            let dir=std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());std::fs::create_dir(&dir).unwrap();
            let path=dir.join("office.doc");std::fs::write(&path,b"original\0bytes").unwrap();
            { let mut root=files::SafeRoot::new(&dir).unwrap();let original=files::hash(b"original\0bytes");
              files::save_bytes(&mut root,"office.doc",&original,b"new\0bytes",100).unwrap();
              assert_eq!(std::fs::read(&path).unwrap(),b"new\0bytes");
              assert!(files::save_bytes(&mut root,"office.doc",&original,b"must not overwrite",100).is_err());
              assert_eq!(std::fs::read(&path).unwrap(),b"new\0bytes"); }
            std::fs::remove_file(path).unwrap();std::fs::remove_dir(dir).unwrap();
        }
    }
}
