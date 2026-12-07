//! Shared release file precheck. Actual host byte read still uses pinned scoped handles.
pub(crate) fn check_metadata(path: &std::path::Path, max: u64) -> Result<u64, &'static str> {
    let m = std::fs::symlink_metadata(path).map_err(|_| "runner_release_unavailable")?;
    if !m.is_file() || m.file_type().is_symlink() || m.len() > max {
        return Err("runner_release_invalid");
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err("runner_release_invalid");
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if m.permissions().mode() & 0o111 == 0 {
            return Err("runner_release_not_executable");
        }
    }
    Ok(m.len())
}
