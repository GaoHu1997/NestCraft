//! Managed storage rooted outside the library; host supplies an absolute staging root.
use super::{err, hash, MAX_TEXT};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

pub struct ManagedFiles {
    root: PathBuf,
}
fn safe_components(rel: &str) -> Result<Vec<&str>, String> {
    if rel.is_empty()
        || rel.len() > 1000
        || rel.contains(['\\', ':', '\0', '\r', '\n'])
        || rel.starts_with('/')
    {
        return Err("COMPILE_PATH".into());
    }
    let parts: Vec<_> = rel.split('/').collect();
    if parts.iter().any(|p| {
        p.is_empty()
            || *p == "."
            || *p == ".."
            || p.ends_with(['.', ' '])
            || p.contains(['<', '>', '|', '?', '*'])
            || p.chars().any(|c| c.is_control())
            || reserved(p)
    }) {
        return Err("COMPILE_PATH".into());
    }
    Ok(parts)
}
fn reserved(part: &str) -> bool {
    let base = part.split('.').next().unwrap_or("").to_ascii_uppercase();
    ["CON", "PRN", "AUX", "NUL"].contains(&base.as_str())
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && matches!(base.as_bytes()[3], b'1'..=b'9'))
}
pub fn validate_target(rel: &str) -> Result<(), String> {
    let p = safe_components(rel)?;
    if p.len() < 3 || p[0] != "generated" || p[1].starts_with('.') || !rel.ends_with(".md") {
        return Err("COMPILE_PATH".into());
    }
    Ok(())
}
fn reject_link(path: &Path) -> Result<(), String> {
    let m = fs::symlink_metadata(path).map_err(err)?;
    if m.file_type().is_symlink() {
        return Err("COMPILE_PATH_LINK".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err("COMPILE_PATH_LINK".into());
        }
    }
    Ok(())
}
fn pin_directory(path: &Path) -> Result<File, String> {
    reject_link(path)?;
    let mut o = OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        o.custom_flags(0x02000000 | 0x00200000).share_mode(3);
    }
    let f = o.open(path).map_err(err)?;
    if !f.metadata().map_err(err)?.is_dir() {
        return Err("COMPILE_PATH".into());
    }
    reject_link(path)?;
    Ok(f)
}
impl ManagedFiles {
    pub fn new(root: &Path) -> Result<Self, String> {
        if !root.is_absolute() {
            return Err("COMPILE_ROOT".into());
        }
        let mut path = PathBuf::new();
        for c in root.components() {
            path.push(c.as_os_str());
            if !matches!(c, Component::Prefix(_)) {
                reject_link(&path)?;
            }
        }
        let canonical = fs::canonicalize(root).map_err(err)?;
        if !canonical.is_dir() {
            return Err("COMPILE_ROOT".into());
        }
        Ok(Self { root: canonical })
    }
    fn parents(&self, rel: &str, create: bool) -> Result<(PathBuf, Vec<File>), String> {
        let parts = safe_components(rel)?;
        let mut path = self.root.clone();
        let mut pins = vec![];
        // Pin the root and every ancestor against rename/deletion on Windows.
        let mut ancestor = PathBuf::new();
        for c in self.root.components() {
            ancestor.push(c.as_os_str());
            if !matches!(c, Component::Prefix(_)) {
                pins.push(pin_directory(&ancestor)?);
            }
        }
        for part in parts.iter().take(parts.len() - 1) {
            path.push(part);
            if create && !path.exists() {
                match fs::create_dir(&path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(err(e)),
                }
            }
            pins.push(pin_directory(&path)?);
        }
        path.push(parts.last().ok_or("COMPILE_PATH")?);
        Ok((path, pins))
    }
    pub fn write_release(&self, rel: &str, content: &str) -> Result<(), String> {
        self.write_version(rel, content)
    }
    pub fn write_immutable(&self, rel: &str, content: &str) -> Result<(), String> {
        self.write_version(rel, content)
    }
    fn write_version(&self, rel: &str, content: &str) -> Result<(), String> {
        let parts = safe_components(rel)?;
        if parts.len() < 2 || content.len() > MAX_TEXT {
            return Err("COMPILE_PATH".into());
        }
        let (path, _pins) = self.parents(rel, true)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(0).custom_flags(0x00200000);
        }
        match options.open(&path) {
            Ok(mut f) => {
                f.write_all(content.as_bytes())
                    .and_then(|_| f.sync_all())
                    .map_err(err)?;
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if self.read(rel)? == content {
                    Ok(())
                } else {
                    Err("COMPILE_CANDIDATE_CHANGED".into())
                }
            }
            Err(e) => Err(err(e)),
        }
    }
    pub fn read(&self, rel: &str) -> Result<String, String> {
        let (path, _pins) = self.parents(rel, false)?;
        reject_link(&path)?;
        let mut o = OpenOptions::new();
        o.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            o.share_mode(1).custom_flags(0x00200000);
        }
        let f = o.open(&path).map_err(err)?;
        let m = f.metadata().map_err(err)?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return Err("COMPILE_PATH_LINK".into());
            }
        }
        if !m.is_file() || m.len() > MAX_TEXT as u64 {
            return Err("COMPILE_FILE_BUDGET".into());
        }
        let mut out = String::new();
        f.take(MAX_TEXT as u64 + 1)
            .read_to_string(&mut out)
            .map_err(err)?;
        if out.len() > MAX_TEXT {
            return Err("COMPILE_FILE_BUDGET".into());
        }
        Ok(out)
    }
    pub fn target_hash(&self, rel: &str) -> Result<Option<String>, String> {
        validate_target(rel)?;
        // A missing ancestor is an absent target, but existing ancestors must be safe.
        let parts = safe_components(rel)?;
        let mut p = self.root.clone();
        reject_link(&p)?;
        for part in parts {
            p.push(part);
            match fs::symlink_metadata(&p) {
                Ok(_) => reject_link(&p)?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(err(e)),
            }
        }
        Ok(Some(hash(&self.read(rel)?)))
    }
}
