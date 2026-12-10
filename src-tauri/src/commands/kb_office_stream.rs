//! CR-112：Office文件流。复用受保护根和Windows排它提交，不设文件体积门槛。
use super::*;
use sha2::{Digest, Sha256};
use std::io::{Seek, SeekFrom};

pub(crate) fn copy_hash_revision(
    reader: &mut impl Read,
    writer: &mut impl Write,
) -> Result<(String, String), String> {
    let mut fnv = 0xcbf29ce484222325u64;
    let mut sha = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        super::super::onlyoffice::open_task::checkpoint()?;
        let n = reader
            .read(&mut buffer)
            .map_err(|e| format!("读取文档流失败：{e}"))?;
        if n == 0 {
            break;
        }
        writer
            .write_all(&buffer[..n])
            .map_err(|e| format!("写入文档流失败：{e}"))?;
        sha.update(&buffer[..n]);
        for byte in &buffer[..n] {
            fnv = (fnv ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
        }
    }
    Ok((
        format!("fnv1a64:{fnv:016x}"),
        format!("{:x}", sha.finalize()),
    ))
}

pub(crate) fn copy_hash(reader: &mut impl Read, writer: &mut impl Write) -> Result<String, String> {
    let mut state = 0xcbf29ce484222325u64;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buffer)
            .map_err(|e| format!("读取文档流失败：{e}"))?;
        if n == 0 {
            break;
        }
        writer
            .write_all(&buffer[..n])
            .map_err(|e| format!("写入文档流失败：{e}"))?;
        for byte in &buffer[..n] {
            state = (state ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
        }
    }
    Ok(format!("fnv1a64:{state:016x}"))
}
pub(super) fn hash_file(file: &mut File) -> Result<String, String> {
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let result = copy_hash(file, &mut std::io::sink());
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    result
}
fn revision_matches(file: &mut (impl Read + Seek), expected: &str) -> Result<bool, String> {
    let (fnv, sha256) = copy_hash_revision(file, &mut std::io::sink())?;
    Ok(expected == fnv || expected == format!("sha256:{sha256}"))
}
pub(crate) fn snapshot(
    root: &mut SafeRoot,
    rel: &str,
    destination: &Path,
) -> Result<(String, String), String> {
    let mut source = open_snapshot(root, rel)?;
    let entity = snapshot_entity_id(&source)?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|e| e.to_string())?;
    let token = copy_hash(&mut source, &mut output)?;
    output.sync_all().map_err(|e| e.to_string())?;
    root.verify()?;
    Ok((token, entity))
}
pub(crate) fn source_hash(root: &mut SafeRoot, rel: &str) -> Result<String, String> {
    let mut file = open_snapshot(root, rel)?;
    let token = hash_file(&mut file)?;
    root.verify()?;
    Ok(token)
}
pub(crate) fn commit(
    root: &mut SafeRoot,
    rel: &str,
    expected: Option<&str>,
    source: &Path,
) -> Result<String, String> {
    commit_checked(root, rel, expected, None, None, source).map(|(token, _)| token)
}

pub(crate) fn commit_checked(
    root: &mut SafeRoot,
    rel: &str,
    expected: Option<&str>,
    expected_entity: Option<&str>,
    expected_source_sha256: Option<&str>,
    source: &Path,
) -> Result<(String, String), String> {
    #[cfg(not(windows))]
    {
        let _ = (
            root,
            rel,
            expected,
            expected_entity,
            expected_source_sha256,
            source,
        );
        return Err("当前平台尚无排它原子保存守护；文档副本保留".into());
    }
    #[cfg(windows)]
    {
        let parts = relative(rel)?;
        let name = parts.last().ok_or("文件名无效")?;
        let parent = root.parent(&parts[..parts.len() - 1].join("/"))?;
        let target = parent.join(name);
        let mut original = if let Some(token) = expected {
            root.file(rel)?;
            let mut file = open_exclusive(&target, false)?;
            if let Some(entity) = expected_entity {
                if snapshot_entity_id(&file)? != entity {
                    return Err("原件实体已变化：编辑副本保留".into());
                }
            }
            if !revision_matches(&mut file, token)? {
                return Err("原件已被外部修改：hash冲突，编辑副本保留".into());
            }
            Some(file)
        } else {
            if fs::symlink_metadata(&target).is_ok() {
                return Err("新副本已有同名文件，拒绝覆盖".into());
            }
            None
        };
        let temp = parent.join(format!("{}{}.tmp", TEMP_PREFIX, uuid::Uuid::new_v4()));
        let backup = parent.join(format!(
            "nestcraft-recovery-{}.{}",
            uuid::Uuid::new_v4(),
            target
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("office")
        ));
        let mut staged = open_exclusive(&temp, true)?;
        let result = (|| {
            let mut input = File::open(source).map_err(|e| e.to_string())?;
            let (token, source_sha256) = copy_hash_revision(&mut input, &mut staged)?;
            if expected_source_sha256.is_some_and(|expected| expected != source_sha256) {
                return Err("提交工作副本的SHA-256发生变化；原件未替换".into());
            }
            let staged_entity = snapshot_entity_id(&staged)?;
            staged.sync_all().map_err(|e| e.to_string())?;
            root.verify()?;
            if let Some(file) = original.as_mut() {
                // The exclusive original handle prevents writes/replacement throughout comparison and commit.
                rename_guarded(file, &backup)
                    .map_err(|_| "无法安全备份原件；原件与编辑副本保留".to_string())?;
            }
            if let Err(error) = root.verify().and_then(|_| {
                rename_guarded(&staged, &target)
                    .map_err(|_| "提交目标被占用，未覆盖外部文件".to_string())
            }) {
                if let Some(file) = original.as_ref() {
                    return match rename_guarded(file, &target) {
                        Ok(()) => Err(format!("{error}；原件已恢复")),
                        Err(_) => Err(format!("{error}；原件保留于{}", backup.display())),
                    };
                }
                return Err(error);
            }
            Ok((token, staged_entity))
        })();
        drop(original);
        drop(staged);
        if result.is_ok() {
            let _ = fs::remove_file(&backup);
        } else {
            let _ = fs::remove_file(&temp);
        }
        result
    }
}

#[cfg(test)]
mod revision_tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn revision_check_accepts_legacy_fnv_and_sha256_tokens() {
        let bytes = b"office revision";
        let legacy = format!(
            "fnv1a64:{:016x}",
            bytes.iter().fold(0xcbf29ce484222325u64, |state, byte| {
                (state ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
            })
        );
        let digest = Sha256::digest(bytes);
        let sha = format!(
            "sha256:{}",
            digest
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        );
        for expected in [legacy.as_str(), sha.as_str()] {
            let mut file = std::io::Cursor::new(bytes);
            assert!(revision_matches(&mut file, expected).unwrap());
        }
        let mut file = std::io::Cursor::new(bytes);
        assert!(!revision_matches(&mut file, "sha256:wrong").unwrap());
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn office_large_stream_roundtrip_and_cas() {
        let dir = std::env::temp_dir().join(format!("cr112-stream-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("source.docx");
        let mut file = File::create(&source).unwrap();
        for _ in 0..513 {
            file.write_all(&[7u8; 65536]).unwrap();
        }
        drop(file);
        let library = dir.join("library");
        fs::create_dir(&library).unwrap();
        let mut root = SafeRoot::new(&library).unwrap();
        let first = commit(&mut root, "large.docx", None, &source).unwrap();
        assert!(library.join("large.docx").metadata().unwrap().len() > FILE_LIMIT);
        assert!(commit(&mut root, "large.docx", None, &source).is_err());
        assert!(commit(&mut root, "large.docx", Some("wrong"), &source).is_err());
        let copy = dir.join("snapshot.docx");
        let (token, _) = snapshot(&mut root, "large.docx", &copy).unwrap();
        assert_eq!(first, token);
        File::create(&source)
            .unwrap()
            .write_all(b"new document")
            .unwrap();
        let next = commit(&mut root, "large.docx", Some(&first), &source).unwrap();
        assert_eq!(next, hash(b"new document"));
        assert_eq!(
            fs::read(library.join("large.docx")).unwrap(),
            b"new document"
        );
        drop(root);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn same_content_replacement_does_not_satisfy_entity_and_revision_cas() {
        use sha2::Digest;

        let dir = std::env::temp_dir().join(format!("cr150-entity-cas-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let library = dir.join("library");
        fs::create_dir(&library).unwrap();
        let source = dir.join("source.docx");
        fs::write(&source, b"same content").unwrap();
        let mut root = SafeRoot::new(&library).unwrap();
        let revision = commit(&mut root, "document.docx", None, &source).unwrap();
        let original = open_exclusive(&library.join("document.docx"), false).unwrap();
        let original_entity = snapshot_entity_id(&original).unwrap();
        drop(original);
        fs::remove_file(library.join("document.docx")).unwrap();
        fs::copy(&source, library.join("document.docx")).unwrap();
        let replacement = open_exclusive(&library.join("document.docx"), false).unwrap();
        let replacement_entity = snapshot_entity_id(&replacement).unwrap();
        drop(replacement);
        assert_ne!(original_entity, replacement_entity);
        let output_sha = format!("{:x}", sha2::Sha256::digest(b"same content"));
        assert!(commit_checked(
            &mut root,
            "document.docx",
            Some(&revision),
            Some(&original_entity),
            Some(&output_sha),
            &source
        )
        .is_err());
        assert_eq!(
            fs::read(library.join("document.docx")).unwrap(),
            b"same content"
        );
        drop(root);
        fs::remove_dir_all(dir).unwrap();
    }
}
