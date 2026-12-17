//! Sole publication CAS. FEAT019 receives checked bytes, never an object path.
use super::contract::*;
use crate::commands::fs::guard::{self, RootedPath};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
pub(crate) fn digest(b: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(b))
}
pub(crate) fn json_hash<T: serde::Serialize>(domain: &str, v: &T) -> PubResult<String> {
    Ok(digest(
        &serde_json::to_vec(&(domain, v)).map_err(|e| e.to_string())?,
    ))
}
pub(crate) fn relative(s: &str) -> PubResult<()> {
    if s.is_empty()
        || s.len() > 4096
        || s.contains(['\\', ':', '\0'])
        || s.chars().any(char::is_control)
        || Path::new(s).is_absolute()
        || Path::new(s)
            .components()
            .any(|x| !matches!(x, Component::Normal(_)))
    {
        return Err("PUBLICATION_PATH_INVALID".into());
    }
    for p in s.split('/') {
        let n = p.split('.').next().unwrap_or("").to_ascii_uppercase();
        if p.is_empty()
            || p.ends_with([' ', '.'])
            || matches!(n.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (n.len() == 4
                && (n.starts_with("COM") || n.starts_with("LPT"))
                && n.as_bytes()[3].is_ascii_digit())
        {
            return Err("PUBLICATION_PATH_INVALID".into());
        }
    }
    Ok(())
}
fn ordinary(p: &Path) -> PubResult<()> {
    let m = fs::symlink_metadata(p).map_err(|_| "PUBLICATION_UNAVAILABLE")?;
    if guard::reparse(&m) || m.file_type().is_symlink() {
        return Err("PUBLICATION_LINK_OR_REPARSE".into());
    }
    Ok(())
}
pub(crate) fn safe_bytes(root: &Path, rel: &str) -> PubResult<Vec<u8>> {
    relative(rel)?;
    let target = root.join(rel);
    let scope = RootedPath::new(
        root.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
        target.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
        false,
    )?;
    let file = scope.read()?;
    crate::commands::execution::evidence::reject_hardlinks(&file)?;
    let identity = guard::identity(&file)?;
    let before = file.metadata().map_err(|_| "PUBLICATION_UNAVAILABLE")?;
    if !before.is_file() || before.len() > SINGLE_FILE_LIMIT {
        return Err("PUBLICATION_RESOURCE_BUDGET".into());
    }
    let mut data = Vec::new();
    (&file)
        .take(SINGLE_FILE_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| "PUBLICATION_UNAVAILABLE")?;
    let after = file.metadata().map_err(|_| "PUBLICATION_UNAVAILABLE")?;
    if data.len() as u64 != before.len()
        || after.len() != before.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err("PUBLICATION_CORRUPT".into());
    }
    scope.verify()?;
    let again = scope.read()?;
    crate::commands::execution::evidence::reject_hardlinks(&again)?;
    if guard::identity(&again)? != identity {
        return Err("PUBLICATION_CORRUPT".into());
    }
    Ok(data)
}
fn mkdir_safe(path: &Path) -> PubResult<()> {
    if path.exists() {
        ordinary(path)?;
        if !path.is_dir() {
            return Err("PUBLICATION_STORE_INVALID".into());
        }
        return Ok(());
    }
    let parent = path.parent().ok_or("PUBLICATION_STORE_INVALID")?;
    mkdir_safe(parent)?;
    let pin = RootedPath::new(
        parent.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
        parent.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
        false,
    )?;
    match fs::create_dir(path) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err("PUBLICATION_UNAVAILABLE".into()),
    };
    pin.verify()?;
    ordinary(path)
}
pub(crate) struct PublicationStore {
    root: PathBuf,
}
impl PublicationStore {
    pub(crate) fn open(host_root: &Path, create: bool) -> PubResult<Self> {
        if !host_root.is_absolute() {
            return Err("PUBLICATION_STORE_INVALID".into());
        }
        if create {
            mkdir_safe(host_root)?
        }
        for a in host_root.ancestors() {
            ordinary(a)?
        }
        let root = fs::canonicalize(host_root).map_err(|_| "PUBLICATION_UNAVAILABLE")?;
        if !root.is_dir() {
            return Err("PUBLICATION_UNAVAILABLE".into());
        }
        Ok(Self { root })
    }
    fn project_root(&self, project: &str, create: bool) -> PubResult<PathBuf> {
        let root = self
            .root
            .join(digest(project.as_bytes()).trim_start_matches("sha256:"));
        if create {
            mkdir_safe(&root)?;
            mkdir_safe(&root.join("objects"))?;
            mkdir_safe(&root.join("staging"))?
        }
        ordinary(&root)?;
        Ok(root)
    }
    pub(crate) fn seal(&self, project: &str, entry: &ArchiveEntry, data: &[u8]) -> PubResult<()> {
        if !valid_hash(&entry.sha256)
            || entry.bytes != data.len() as u64
            || digest(data) != entry.sha256
            || entry.bytes > SINGLE_FILE_LIMIT
        {
            return Err("PUBLICATION_CORRUPT".into());
        }
        let root = self.project_root(project, true)?;
        let key = format!("objects/{}", entry.sha256.trim_start_matches("sha256:"));
        let target = root.join(&key);
        if target.exists() {
            return self.read(project, entry).map(|_| ());
        }
        let scope = RootedPath::new(
            root.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
            target.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
            true,
        )?;
        let temp = root
            .join("staging")
            .join(crate::models::new_id("publication"));
        let temp_scope = RootedPath::new(
            root.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
            temp.to_str().ok_or("PUBLICATION_PATH_ENCODING")?,
            true,
        )?;
        let mut f = guard::exclusive(&temp_scope.path, true)?;
        f.write_all(data)
            .and_then(|_| f.sync_all())
            .map_err(|_| "PUBLICATION_UNAVAILABLE")?;
        drop(f);
        let rel = temp
            .strip_prefix(&root)
            .map_err(|_| "PUBLICATION_PATH_INVALID")?
            .to_string_lossy()
            .replace('\\', "/");
        if digest(&safe_bytes(&root, &rel)?) != entry.sha256 {
            return Err("PUBLICATION_CORRUPT".into());
        }
        temp_scope.verify()?;
        scope.verify()?;
        // Existing project guard pins all ancestors; Win32 write-through rename has
        // no REPLACE_EXISTING flag, hence cannot clobber an existing immutable object.
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            #[link(name = "kernel32")]
            extern "system" {
                fn MoveFileExW(a: *const u16, b: *const u16, flags: u32) -> i32;
            }
            let a: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
            let b: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
            if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 8) } == 0 {
                if !target.exists() {
                    return Err("PUBLICATION_UNAVAILABLE".into());
                }
            }
        }
        #[cfg(not(windows))]
        {
            return Err("SAFE_PLATFORM_UNAVAILABLE".into());
        }
        scope.verify()?;
        self.read(project, entry).map(|_| ())
    }
    pub(crate) fn read(&self, project: &str, entry: &ArchiveEntry) -> PubResult<Vec<u8>> {
        if !valid_hash(&entry.sha256) {
            return Err("PUBLICATION_CORRUPT".into());
        }
        let root = self.project_root(project, false)?;
        let bytes = safe_bytes(
            &root,
            &format!("objects/{}", entry.sha256.trim_start_matches("sha256:")),
        )?;
        if bytes.len() as u64 != entry.bytes || digest(&bytes) != entry.sha256 {
            return Err("PUBLICATION_CORRUPT".into());
        }
        Ok(bytes)
    }
    pub(crate) fn verify(&self, project: &str, entries: &[ArchiveEntry]) -> PubResult<()> {
        for e in entries {
            self.read(project, e)?;
        }
        Ok(())
    }
}
pub(crate) fn check_entries(entries: &[ArchiveEntry]) -> PubResult<PublicationBudget> {
    let mut total = 0u64;
    let mut names = std::collections::BTreeSet::new();
    let mut ids = std::collections::BTreeSet::new();
    for e in entries {
        relative(&e.relative_uri)?;
        if !valid_hash(&e.sha256)
            || !ids.insert(&e.file_id)
            || !names.insert(e.relative_uri.to_lowercase())
        {
            return Err("PUBLICATION_MANIFEST_INVALID".into());
        }
        total = total
            .checked_add(e.bytes)
            .ok_or("PUBLICATION_RESOURCE_BUDGET")?;
    }
    let b = PublicationBudget {
        single_file_limit: SINGLE_FILE_LIMIT,
        total_bytes_limit: TOTAL_BYTES_LIMIT,
        file_limit: FILE_LIMIT,
        actual_bytes: total,
        actual_files: entries.len(),
    };
    if entries.len() > FILE_LIMIT
        || total > TOTAL_BYTES_LIMIT
        || entries.iter().any(|e| e.bytes > SINGLE_FILE_LIMIT)
    {
        return Err("PUBLICATION_RESOURCE_BUDGET".into());
    }
    for role in [
        ArchiveRole::Artifact,
        ArchiveRole::SourceProof,
        ArchiveRole::VerificationProof,
        ArchiveRole::FinalReview,
    ] {
        if !entries.iter().any(|e| e.role == role) {
            return Err("PUBLICATION_PROOF_INCOMPLETE".into());
        }
    }
    Ok(b)
}
