//! Independent launcher preparation. This neither opens a model session nor
//! grants any tool permission. The production caller chooses the current EXE.
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseIdentity {
    path: PathBuf,
    sha256: String,
}

pub struct PinnedRelease {
    pub identity: ReleaseIdentity,
    _reader: File,
}

impl ReleaseIdentity {
    pub fn executable(&self) -> &Path {
        &self.path
    }
    pub fn sha256(&self) -> &str {
        &self.sha256
    }
}

impl PinnedRelease {
    /// Never take a release path from CLI settings, a project, or PATH.
    pub fn current() -> Result<Self, &'static str> {
        #[cfg(all(test, windows))]
        if let Some(path) = super::worker_host_tests::real_codex_app() {
            const EXPECTED_V11_APP_SHA256: &str =
                "452b97cde3c95b035c1511b9386ea4b68a17081b1a5562c41f7e7e23fe46868e";
            let pin = pin_host_file(Path::new(&path))?;
            if pin.identity.sha256() != EXPECTED_V11_APP_SHA256 {
                return Err("WH5_TEST_APP_IDENTITY_MISMATCH");
            }
            return Ok(pin);
        }
        let exe = std::env::current_exe().map_err(|_| "CONSUMER_APP_EXE_UNAVAILABLE")?;
        pin_host_file(&exe)
    }

    /// Use the same compared, locked executable path until the actual Job has stopped.
    pub fn verify_current(expected: &ReleaseIdentity) -> Result<Self, &'static str> {
        let locked = Self::current()?;
        if &locked.identity != expected {
            return Err("CONSUMER_APP_RELEASE_CHANGED");
        }
        Ok(locked)
    }
}

#[cfg(windows)]
fn pin_host_file(path: &Path) -> Result<PinnedRelease, &'static str> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    let path = fs::canonicalize(path).map_err(|_| "CONSUMER_APP_EXE_UNAVAILABLE")?;
    let plain = |m: &fs::Metadata| m.is_file() && m.file_attributes() & 0x400 == 0;
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        || !fs::symlink_metadata(&path).is_ok_and(|m| plain(&m))
    {
        return Err("CONSUMER_APP_EXE_NOT_ORDINARY");
    }
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .map_err(|_| "CONSUMER_APP_EXE_LOCK_FAILED")?;
    let meta = file
        .metadata()
        .map_err(|_| "CONSUMER_APP_EXE_LOCK_FAILED")?;
    if !plain(&meta) || meta.len() == 0 {
        return Err("CONSUMER_APP_EXE_NOT_ORDINARY");
    }
    let mut hash = Sha256::new();
    let mut buf = [0; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|_| "CONSUMER_APP_EXE_READ_FAILED")?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(PinnedRelease {
        identity: ReleaseIdentity {
            path,
            sha256: format!("{:x}", hash.finalize()),
        },
        _reader: file,
    })
}

#[cfg(not(windows))]
fn pin_host_file(_: &Path) -> Result<PinnedRelease, &'static str> {
    Err("CONSUMER_APP_EXE_PLATFORM_UNVERIFIED")
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn canonical_current_binary_and_frozen_identity() {
        let pinned = PinnedRelease::current().unwrap();
        assert_eq!(
            pinned.identity.executable(),
            fs::canonicalize(std::env::current_exe().unwrap()).unwrap()
        );
        assert_eq!(pinned.identity.sha256().len(), 64);
        assert!(PinnedRelease::verify_current(&pinned.identity).is_ok());
        let mut mismatch = pinned.identity.clone();
        mismatch.sha256 = "0".repeat(64);
        assert_eq!(
            PinnedRelease::verify_current(&mismatch).err(),
            Some("CONSUMER_APP_RELEASE_CHANGED")
        );
    }
    #[test]
    fn pinned_file_does_not_share_write_or_rename() {
        let path =
            std::env::temp_dir().join(format!("fixture-{}-release-pin.exe", std::process::id()));
        let moved = path.with_extension("moved");
        assert!(!path.exists() && !moved.exists());
        fs::write(&path, b"fixture").unwrap();
        let pin = pin_host_file(&path).unwrap();
        assert!(OpenOptions::new().write(true).open(&path).is_err());
        assert!(fs::rename(&path, &moved).is_err());
        drop(pin);
        fs::rename(&path, &moved).unwrap();
        fs::remove_file(moved).unwrap();
    }
}
