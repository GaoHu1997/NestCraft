//! Explicit table/Office writes. File identity and CAS remain owned by knowledge_files.
use super::{db, files, resolve, writable_diagram_root};
use std::path::Path;

#[tauri::command]
pub fn kb_save_csv(
    id: String,
    note_id: String,
    relative_uri: String,
    expected_hash: String,
    content: String,
) -> Result<super::KnowledgeFileData, String> {
    if content.len() as u64 > files::TEXT_LIMIT || content.contains('\0') {
        return Err("表格保存仅支持1MiB内的UTF-8文本；草稿保留".into());
    }
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut root = writable_diagram_root(conn, &id)?;
    let (rel, title) = resolve(conn, &mut root, &id, &note_id)?;
    let ext = Path::new(&rel)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if rel != relative_uri || !["csv", "tsv"].contains(&ext.as_str()) {
        return Err("表格身份或格式不一致".into());
    }
    let before = files::read_bytes(&mut root, &rel, files::TEXT_LIMIT)?;
    if files::hash(&before) != expected_hash {
        return Err("文件已被外部修改：hash冲突，草稿保留".into());
    }
    let bytes = encode_table(&before, &content)?;
    files::save_bytes(&mut root, &rel, &expected_hash, &bytes, files::TEXT_LIMIT)?;
    files::data(&mut root, &rel, &note_id, &title)
}
fn encode_table(before: &[u8], content: &str) -> Result<Vec<u8>, String> {
    if before.starts_with(&[0xff, 0xfe]) || before.starts_with(&[0xfe, 0xff]) {
        let le = before[0] == 0xff;
        let mut bytes = before[..2].to_vec();
        for unit in content.encode_utf16() {
            bytes.extend_from_slice(&if le {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        return Ok(bytes);
    }
    if before.starts_with(&[0xef, 0xbb, 0xbf]) {
        let mut bytes = vec![0xef, 0xbb, 0xbf];
        bytes.extend_from_slice(content.as_bytes());
        return Ok(bytes);
    }
    if std::str::from_utf8(before).is_ok() {
        return Ok(content.as_bytes().to_vec());
    }
    let (bytes, _, errors) = encoding_rs::GBK.encode(content);
    if errors {
        return Err("输入含原GBK编码无法表示的字符；草稿保留，未改变文件编码".into());
    }
    Ok(bytes.into_owned())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn table_encoding_preserves_bom_and_rejects_unrepresentable_gbk() {
        let text = "名称,编码\r\n中文,00123\r\n";
        let utf8 = encode_table(&[0xef, 0xbb, 0xbf], text).unwrap();
        assert!(utf8.starts_with(&[0xef, 0xbb, 0xbf]));
        assert_eq!(&utf8[3..], text.as_bytes());
        for bom in [[0xff, 0xfe], [0xfe, 0xff]] {
            let bytes = encode_table(&bom, text).unwrap();
            let (encoding, offset) = encoding_rs::Encoding::for_bom(&bytes).unwrap();
            assert_eq!(offset, 2);
            assert_eq!(
                encoding
                    .decode_without_bom_handling_and_without_replacement(&bytes[2..])
                    .unwrap(),
                text
            );
        }
        let gbk = encoding_rs::GBK.encode("中文").0.into_owned();
        assert_eq!(
            encoding_rs::GBK
                .decode(&encode_table(&gbk, text).unwrap())
                .0,
            text
        );
        assert!(encode_table(&gbk, "🚀").is_err());
    }
    #[test]
    fn binary_save_is_atomic_and_checks_original_hash() {
        #[cfg(windows)]
        {
            let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
            std::fs::create_dir(&dir).unwrap();
            let path = dir.join("office.doc");
            std::fs::write(&path, b"original\0bytes").unwrap();
            {
                let mut root = files::SafeRoot::new(&dir).unwrap();
                let original = files::hash(b"original\0bytes");
                files::save_bytes(&mut root, "office.doc", &original, b"new\0bytes", 100).unwrap();
                assert_eq!(std::fs::read(&path).unwrap(), b"new\0bytes");
                assert!(files::save_bytes(
                    &mut root,
                    "office.doc",
                    &original,
                    b"must not overwrite",
                    100
                )
                .is_err());
                assert_eq!(std::fs::read(&path).unwrap(), b"new\0bytes");
            }
            std::fs::remove_file(path).unwrap();
            std::fs::remove_dir(dir).unwrap();
        }
    }
}
