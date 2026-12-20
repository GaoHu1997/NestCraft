//! Private bridge for FEAT-020. It starts one frozen workload suspended; the
//! trusted host must identify its image in the inherited Job before resuming.
use std::path::Path;
use std::process::{Command, Stdio};

#[cfg(windows)]
fn ordinary_directory(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    path.is_absolute()
        && std::fs::symlink_metadata(path).is_ok_and(|meta| {
            meta.is_dir() && !meta.file_type().is_symlink() && meta.file_attributes() & 0x400 == 0
        })
}
fn main() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        if args.len() < 4
            || !matches!(
                args[0].to_str(),
                Some("--nestcraft-frozen-workload-v2") | Some("--nestcraft-managed-workload-v1")
            )
            || !ordinary_directory(Path::new(&args[2]))
            || !ordinary_directory(Path::new(&args[3]))
        {
            std::process::exit(125);
        }
        // MXC rewrites well-known profile/temp variables. Restore the host's
        // frozen private directories for the workload and its descendants;
        // the inherited sandbox still enforces their exact read/write scope.
        let mut child = match Command::new(&args[1])
            .args(&args[4..])
            .env("TEMP", &args[2])
            .env("TMP", &args[2])
            .env("USERPROFILE", &args[3])
            .env("APPDATA", &args[3])
            .env("LOCALAPPDATA", &args[3])
            .env("CODEX_HOME", &args[3])
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .creation_flags(0x4 | 0x08000000)
            .spawn()
        {
            Ok(child) => child,
            Err(_) => std::process::exit(126),
        };
        match child.wait() {
            Ok(status) => std::process::exit(status.code().unwrap_or(127)),
            Err(_) => std::process::exit(127),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (Command::new(""), Stdio::null());
        std::process::exit(125);
    }
}
