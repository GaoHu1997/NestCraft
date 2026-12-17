//! Bounded, exclusive-create SFTP operations used only by approved managed plans.
use super::{open_channel, SshConnection};
use russh_sftp::{
    client::SftpSession,
    protocol::{OpenFlags, StatusCode},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
pub const MAX_BYTES: usize = 32 * 1024 * 1024;

pub fn relative(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.len() > 1024
        || path.starts_with('/')
        || path.contains('\\')
        || path.chars().any(|c| c.is_control())
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == ".." || part.contains(':'))
    {
        return Err("受管路径必须是无空段、点段、反斜杠或控制字符的相对路径".into());
    }
    Ok(())
}
pub fn root(path: &str) -> Result<(), String> {
    if !path.starts_with('/') || path == "/" || path.ends_with('/') {
        return Err("远程受管根必须是明确的绝对目录，不能为根目录".into());
    }
    relative(&path[1..])
}
async fn session(conn: &SshConnection) -> Result<SftpSession, String> {
    let channel = open_channel(conn, "受管传输").await?;
    conn.ensure_active()?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(|e| e.to_string())?;
    SftpSession::new(channel.into_stream())
        .await
        .map_err(|e| format!("SFTP初始化失败：{e}"))
}
async fn safe_path(
    sftp: &SftpSession,
    base: &str,
    relative_path: &str,
    existing: bool,
) -> Result<String, String> {
    root(base)?;
    relative(relative_path)?;
    // Refuse aliases for the root itself, including symbolic links in its ancestors.
    if sftp.canonicalize(base).await.map_err(|e| e.to_string())? != base {
        return Err("受管根含符号链接或非规范路径".into());
    }
    let mut current = base.to_string();
    let parts: Vec<_> = relative_path.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        current.push('/');
        current.push_str(part);
        let last = index == parts.len() - 1;
        match sftp.symlink_metadata(&current).await {
            Ok(meta) => {
                if meta.is_symlink() || (!last && !meta.is_dir()) {
                    return Err("受管路径包含符号链接或非目录父项".into());
                }
                if last && !existing {
                    return Err("目标已存在，受管传输不覆盖文件".into());
                }
                if last && existing && !meta.is_regular() {
                    return Err("目标不是普通文件".into());
                }
            }
            Err(russh_sftp::client::error::Error::Status(status))
                if last && !existing && status.status_code == StatusCode::NoSuchFile => {}
            Err(error) => return Err(format!("受管路径检查失败：{error}")),
        }
    }
    Ok(current)
}
pub async fn upload(
    conn: &SshConnection,
    base: &str,
    path: &str,
    bytes: &[u8],
) -> Result<(), String> {
    if bytes.len() > MAX_BYTES {
        return Err("制品超过32MiB".into());
    }
    let sftp = session(conn).await?;
    let target = safe_path(&sftp, base, path, false).await?;
    conn.ensure_active()?;
    let mut file = sftp
        .open_with_flags(
            target,
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
        )
        .await
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).await.map_err(|e| e.to_string())?;
    file.close().await.map_err(|e| e.to_string())?;
    sftp.close().await.map_err(|e| e.to_string())
}
pub async fn download(conn: &SshConnection, base: &str, path: &str) -> Result<Vec<u8>, String> {
    let sftp = session(conn).await?;
    let target = safe_path(&sftp, base, path, true).await?;
    conn.ensure_active()?;
    let mut file = sftp.open(target).await.map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    (&mut file)
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| e.to_string())?;
    file.close().await.map_err(|e| e.to_string())?;
    sftp.close().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("远程文件超过32MiB，下载已拒绝".into());
    }
    Ok(bytes)
}

pub fn health_url(url: &str) -> Result<(), String> {
    let authority_path = url
        .strip_prefix("http://127.0.0.1:")
        .ok_or("健康检查仅允许显式端口的127.0.0.1 HTTP地址")?;
    let (port, path) = authority_path
        .split_once('/')
        .ok_or("健康检查必须包含路径")?;
    if port.parse::<u16>().ok().filter(|p| *p > 0).is_none()
        || path.len() > 256
        || !path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
    {
        return Err("健康检查端口或路径无效".into());
    }
    Ok(())
}
fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// One Linux static-site release. Existing web service is required; no install/start scripts.
pub async fn deploy(
    conn: &SshConnection,
    base: &str,
    release: &str,
    bytes: &[u8],
    health: &str,
) -> Result<(String, i32), String> {
    relative(release)?;
    root(base)?;
    health_url(health)?;
    if release.contains('/') || release == "current" || release.starts_with('.') {
        return Err("发布版本必须为单一普通目录名".into());
    }
    let sftp = session(conn).await?;
    if sftp.canonicalize(base).await.map_err(|e| e.to_string())? != base {
        return Err("发布根不是规范目录".into());
    }
    // mkdir is exclusive. Old releases are retained; even a failed release ID is never reused.
    conn.ensure_active()?;
    sftp.create_dir(format!("{base}/{release}"))
        .await
        .map_err(|e| format!("创建独立版本目录失败：{e}"))?;
    sftp.close().await.map_err(|e| e.to_string())?;
    upload(conn, base, &format!("{release}/index.html"), bytes).await?;
    let staged = download(conn, base, &format!("{release}/index.html")).await?;
    if staged != bytes {
        return Err("远端制品回读校验失败，未切换current".into());
    }
    let script = switch_script(base, release, health, &crate::models::new_id("swap"))?;
    super::exec_command(conn, &script, 15).await
}
fn switch_script(base: &str, release: &str, health: &str, swap_id: &str) -> Result<String, String> {
    root(base)?;
    relative(release)?;
    health_url(health)?;
    relative(swap_id)?;
    if release.contains('/')
        || release.starts_with('.')
        || release == "current"
        || !release
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        || swap_id.contains('/')
    {
        return Err("发布版本或交换标识无效".into());
    }
    let temp = format!(".current-{swap_id}");
    // All model-controlled tokens are validated and shell-quoted. The previous link is
    // accepted only when it points to one direct release directory within this root.
    Ok(format!("set -eu\ncd -- {}\nold=''\nif [ -L current ]; then old=$(readlink current); case \"$old\" in ''|*/*|.*|*[!a-zA-Z0-9_-]*) echo 'invalid prior current'; exit 21;; esac; elif [ -e current ]; then echo 'current is not a symlink'; exit 22; fi\nln -s -- {} {}\nmv -Tf -- {} current\nif curl --noproxy '*' --max-time 5 --fail --silent --output /dev/null -- {}; then echo 'release healthy'; else if [ -n \"$old\" ]; then ln -s -- \"$old\" {}; mv -Tf -- {} current; else rm -- current; fi; echo 'health failed; previous current restored'; exit 23; fi",
        quote(base),quote(release),quote(&temp),quote(&temp),quote(health),quote(&temp),quote(&temp)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn traversal_and_ambiguous_paths_are_rejected() {
        for path in [
            "../x",
            "a/../x",
            "/etc/passwd",
            "a\\b",
            "a//b",
            "a/./b",
            "a\nX",
            "C:/x",
            "",
        ] {
            assert!(relative(path).is_err(), "{path}");
        }
        assert!(relative("releases/v1/index.html").is_ok());
        for path in ["/", "relative", "/var/../etc", "/tmp/"] {
            assert!(root(path).is_err());
        }
        assert!(root("/srv/site").is_ok());
    }
    #[cfg(windows)]
    #[test]
    fn switch_script_health_control_flow_with_scoped_link_adapter() {
        let bash = std::path::Path::new("D:/development/Git/bin/bash.exe");
        if !bash.is_file() {
            eprintln!("SKIP: local POSIX fixture unavailable");
            return;
        }
        let root = std::env::temp_dir().join(crate::models::new_id("cr107-deploy"));
        for d in ["bin", "old", "new", "first"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        // MSYS on this Windows host cannot create native symlinks. Supply a scoped
        // command adapter modelling link identity and replace the symlink type test
        // with its adapter equivalent. This checks control flow, not Linux FS semantics.
        std::fs::write(
            root.join("bin/curl"),
            "#!/bin/sh\nexit \"${FIXTURE_HEALTH_EXIT:-0}\"\n",
        )
        .unwrap();
        std::fs::write(root.join("bin/ln"),"#!/bin/sh\n[ \"$1\" = -s ] && shift\n[ \"$1\" = -- ] && shift\nprintf '%s' \"$1\" > \"$2\"\n").unwrap();
        std::fs::write(root.join("bin/readlink"), "#!/bin/sh\ncat -- \"$1\"\n").unwrap();
        let display = root.to_str().unwrap().replace('\\', "/");
        let posix = format!("/{}/{}", display[..1].to_ascii_lowercase(), &display[3..]);
        let script =
            switch_script(&posix, "new", "http://127.0.0.1:8080/health", "fixture").unwrap();
        let adapted = script.replace("[ -L current ]", "[ -f current ]");
        let run = |health: &str| {
            std::process::Command::new(bash)
                .args([
                    "--noprofile",
                    "--norc",
                    "-c",
                    &format!("export PATH={}/bin:$PATH\n{adapted}", quote(&posix)),
                ])
                .env("FIXTURE_HEALTH_EXIT", health)
                .output()
                .unwrap()
        };
        let success = run("0");
        assert!(
            success.status.success(),
            "{}",
            String::from_utf8_lossy(&success.stderr)
        );
        let read = || {
            std::process::Command::new(bash)
                .args(["-c", &format!("cat {}/current", quote(&posix))])
                .output()
                .unwrap()
        };
        assert_eq!(String::from_utf8_lossy(&read().stdout).trim(), "new");
        std::fs::write(root.join("current"), b"old").unwrap();
        let failed = run("1");
        assert_eq!(failed.status.code(), Some(23));
        assert_eq!(String::from_utf8_lossy(&read().stdout).trim(), "old");
        std::fs::remove_dir_all(root).unwrap();
    }
}
