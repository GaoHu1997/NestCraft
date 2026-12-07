//! 浏览器图片只从宿主管理的引用读取；普通工具 JSON 不能指定任意路径。
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
pub fn session_key(session: &str) -> String {
    format!("{:x}", Sha256::digest(session.as_bytes()))[..24].into()
}
pub fn save(session: &str, data: &str, state: Value) -> Result<Value, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "capture_unavailable: 图片无效")?;
    if bytes.len() > 8 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("capture_unavailable: 图片格式或大小受限".into());
    }
    let artifact = uuid::Uuid::new_v4().simple().to_string();
    let key = session_key(session);
    let folder = crate::storage_layout::category("browser")?
        .join(&key)
        .join("artifacts");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    std::fs::write(folder.join(format!("{artifact}.png")), bytes).map_err(|e| e.to_string())?;
    let width = bytes_dimension(data, 16);
    let height = bytes_dimension(data, 20);
    Ok(
        json!({"browserResultVersion":1,"artifactId":artifact,"sessionKey":key,"mimeType":"image/png","width":width,"height":height,"capturedAt":crate::models::now_ms(),"state":state,"status":"completed"}),
    )
}
fn bytes_dimension(encoded: &str, offset: usize) -> Option<u32> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    Some(u32::from_be_bytes(
        bytes.get(offset..offset + 4)?.try_into().ok()?,
    ))
}
pub fn data(value: &Value) -> Option<String> {
    data_at(&crate::storage_layout::root().ok()?, value)
}
fn data_at(root: &std::path::Path, value: &Value) -> Option<String> {
    if value["browserResultVersion"] != 1 {
        return None;
    }
    let key = value["sessionKey"].as_str()?;
    let id = value["artifactId"].as_str()?;
    if key.len() != 24
        || id.len() != 32
        || ![key, id]
            .iter()
            .all(|s| s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return None;
    }
    let folder = root.join("browser").join(key).join("artifacts");
    let path = folder.join(format!("{id}.png"));
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || meta.len() > 8 * 1024 * 1024
        || !path
            .canonicalize()
            .ok()?
            .starts_with(folder.canonicalize().ok()?)
    {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
}
pub fn content(value: &Value) -> Vec<Value> {
    content_at(&crate::storage_layout::root().unwrap_or_default(), value)
}
pub fn content_at(root: &std::path::Path, value: &Value) -> Vec<Value> {
    let mut content = vec![json!({"type":"text","text":value.to_string()})];
    if let Some(data) = data_at(root, value) {
        content.push(json!({"type":"image","mimeType":"image/png","data":data}));
    }
    content
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cr119_image_reference_cannot_read_arbitrary_path() {
        assert!(data(
            &json!({"browserResultVersion":1,"sessionKey":"../../secrets","artifactId":"anything"})
        )
        .is_none());
        assert_ne!(session_key("a"), session_key("b"));
    }
}
