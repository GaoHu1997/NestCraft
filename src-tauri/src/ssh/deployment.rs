//! FEAT016 transport. No arbitrary shell API, approval construction, or retry install.
use super::{open_channel, SshConnection};
use crate::commands::servers::deployment::{contract::*, health};
use russh_sftp::{
    client::SftpSession,
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use serde::Deserialize;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
type R<T> = Result<T, String>;
type Gate<'a> = Option<&'a dyn Fn() -> R<()>>;
fn check(g: Gate<'_>) -> R<()> {
    if let Some(g) = g {
        g()?;
    }
    Ok(())
}
struct Fenced<'a> {
    inner: SftpSession,
    gate: Gate<'a>,
}
impl std::ops::Deref for Fenced<'_> {
    type Target = SftpSession;
    fn deref(&self) -> &SftpSession {
        &self.inner
    }
}
async fn session<'a>(c: &SshConnection, gate: Gate<'a>) -> R<Fenced<'a>> {
    check(gate)?;
    let ch = open_channel(c, "部署协议").await?;
    c.ensure_active()?;
    check(gate)?;
    ch.request_subsystem(true, "sftp")
        .await
        .map_err(|e| e.to_string())?;
    check(gate)?;
    let inner = SftpSession::new(ch.into_stream())
        .await
        .map_err(|e| e.to_string())?;
    Ok(Fenced { inner, gate })
}
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}
fn directory(base: &str, b: &RunBinding) -> R<String> {
    if !root(base) || !id(&b.remote_run_id) || !hex(&b.manifest_hash) || !hex(&b.instance_nonce) {
        return Err("binding_path".into());
    }
    Ok(format!("{base}/.nestcraft-deploy/runs/{}", b.remote_run_id))
}
async fn canonical(s: &Fenced<'_>, path: &str) -> R<()> {
    check(s.gate)?;
    let path2 = s.canonicalize(path).await.map_err(|e| e.to_string())?;
    check(s.gate)?;
    let meta = s.symlink_metadata(path).await.map_err(|e| e.to_string())?;
    if path2 != path || !meta.is_dir() {
        return Err("noncanonical_directory".into());
    }
    Ok(())
}
async fn dir(s: &Fenced<'_>, p: &str, exclusive: bool) -> R<()> {
    check(s.gate)?;
    match s.create_dir(p).await {
        Ok(()) => {
            let mut m = FileAttributes::default();
            m.permissions = Some(0o700);
            check(s.gate)?;
            s.set_metadata(p, m).await.map_err(|e| e.to_string())?;
        }
        Err(e) => {
            if exclusive {
                return Err(format!("exclusive_directory: {e}"));
            }
        }
    }
    canonical(s, p).await
}
async fn safe_file(s: &Fenced<'_>, base: &str, rel: &str, existing: bool) -> R<String> {
    if !root(base) || !relative(rel) {
        return Err("unsafe_path".into());
    }
    canonical(s, base).await?;
    let mut p = base.to_string();
    let parts = rel.split('/').collect::<Vec<_>>();
    for (i, part) in parts.iter().enumerate() {
        p.push('/');
        p.push_str(part);
        let last = i + 1 == parts.len();
        check(s.gate)?;
        match s.symlink_metadata(&p).await {
            Ok(m) => {
                if m.is_symlink()
                    || (!last && !m.is_dir())
                    || (last && (!existing || !m.is_regular()))
                {
                    return Err("unsafe_or_existing_path".into());
                }
            }
            Err(russh_sftp::client::error::Error::Status(e))
                if last && !existing && e.status_code == StatusCode::NoSuchFile => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(p)
}
async fn read(s: &Fenced<'_>, base: &str, rel: &str, max: usize) -> R<Vec<u8>> {
    let p = safe_file(s, base, rel, true).await?;
    check(s.gate)?;
    let mut f = s.open(p).await.map_err(|e| e.to_string())?;
    let mut out = vec![];
    loop {
        check(s.gate)?;
        let mut chunk = [0u8; 8192];
        let n = f.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        out.extend_from_slice(&chunk[..n]);
        if out.len() > max {
            return Err("remote_size".into());
        }
    }
    check(s.gate)?;
    f.close().await.map_err(|e| e.to_string())?;
    Ok(out)
}
async fn upload(s: &Fenced<'_>, base: &str, rel: &str, bytes: &[u8], mode: u32) -> R<()> {
    let p = safe_file(s, base, rel, false).await?;
    check(s.gate)?;
    let mut f = s
        .open_with_flags(
            &p,
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE,
        )
        .await
        .map_err(|e| e.to_string())?;
    for chunk in bytes.chunks(32768) {
        check(s.gate)?;
        f.write_all(chunk).await.map_err(|e| e.to_string())?;
    }
    check(s.gate)?;
    f.close().await.map_err(|e| e.to_string())?;
    let mut m = FileAttributes::default();
    m.permissions = Some(mode);
    check(s.gate)?;
    s.set_metadata(p, m).await.map_err(|e| e.to_string())?;
    if read(s, base, rel, bytes.len()).await? != bytes {
        return Err("upload_readback".into());
    }
    Ok(())
}
/// Fixed launcher. Its exit status is only transport evidence; ack is the independently
/// read, bound receipt plus /proc identity below. Never invoked by query/reconcile.
fn launcher(run: &str) -> String {
    format!("set -eu\numask 077\ncd -- {}\ntest ! -L runner\ntest -f runner\nnohup setsid ./runner run {} </dev/null >/dev/null 2>/dev/null &\n",quote(run),quote(run))
}
async fn launch(c: &SshConnection, run: &str, gate: Gate<'_>) -> R<()> {
    check(gate)?;
    let mut ch = open_channel(c, "部署启动").await?;
    c.ensure_active()?;
    check(gate)?;
    ch.exec(true, launcher(run).as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let mut n = 0usize;
    let mut code = None;
    loop {
        check(gate)?;
        let Some(msg) = ch.wait().await else {
            break;
        };
        match msg {
            russh::ChannelMsg::Data { data } | russh::ChannelMsg::ExtendedData { data, .. } => {
                n += data.len();
                if n > 8192 {
                    return Err("launcher_output_limit".into());
                }
            }
            russh::ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
            russh::ChannelMsg::Close => break,
            _ => {}
        }
    }
    if code != Some(0) {
        return Err("launcher_not_confirmed".into());
    }
    Ok(())
}
async fn runner_alive(s: &Fenced<'_>, p: &ProcessIdentity) -> R<bool> {
    if p.pid == 0 {
        return Err("runner_pid".into());
    }
    let stat = read(s, "/proc", &format!("{}/stat", p.pid), 16384).await?;
    let stat = std::str::from_utf8(&stat).map_err(|_| "runner_stat")?;
    let boot = read(s, "/proc", "sys/kernel/random/boot_id", 128).await?;
    let boot = std::str::from_utf8(&boot)
        .map_err(|_| "runner_boot")?
        .trim();
    Ok(
        health::proc_start_ticks(stat, p.pid).as_deref() == Some(&p.start_ticks)
            && boot == p.boot_id,
    )
}
pub(crate) async fn dispatch(
    c: &SshConnection,
    m: &FrozenManifest,
    b: &RunBinding,
    runner: &[u8],
    payloads: &[Vec<u8>],
    guard: &dyn Fn() -> R<()>,
) -> R<()> {
    let manifest = super_canonical(m)?;
    if sha(&manifest) != b.manifest_hash
        || sha(runner) != b.runner_hash
        || payloads.len() != m.artifacts.len()
    {
        return Err("dispatch_bytes_binding".into());
    }
    let s = session(c, Some(guard)).await?;
    let base = &m.spec.remote_root;
    canonical(&s, base).await?;
    for p in [
        format!("{base}/.nestcraft-deploy"),
        format!("{base}/.nestcraft-deploy/runs"),
    ] {
        dir(&s, &p, false).await?;
    }
    let run = directory(base, b)?;
    dir(&s, &run, true).await?;
    dir(&s, &format!("{run}/payloads"), true).await?;
    upload(&s, &run, "manifest.json", &manifest, 0o400).await?;
    upload(&s, &run, "instance.json", &super_canonical(b)?, 0o400).await?;
    for (i, (a, bytes)) in m.artifacts.iter().zip(payloads).enumerate() {
        if bytes.len() as u64 != a.size_bytes || sha(bytes) != a.sha256 {
            return Err("payload_binding".into());
        }
        upload(&s, &run, &format!("payloads/{i:03}"), bytes, 0o400).await?;
    }
    upload(&s, &run, "runner", runner, 0o700).await?;
    launch(c, &run, Some(guard)).await?;
    let end = Instant::now() + Duration::from_secs(3);
    loop {
        c.ensure_active()?;
        if let Ok(bytes) = read(&s, &run, "receipt.json", MAX_RECEIPT).await {
            let r = validate_receipt(&bytes, b, None)?;
            if runner_alive(&s, &r.runner).await? {
                check(s.gate)?;
                check(s.gate)?;
                s.close().await.map_err(|e| e.to_string())?;
                return Ok(());
            }
        }
        if Instant::now() >= end {
            return Err("dispatch_ack_unknown".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}
fn super_canonical<T: serde::Serialize>(v: &T) -> R<Vec<u8>> {
    crate::commands::servers::deployment::contract::canonical(v)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LogFrame {
    pub sequence: u64,
    pub stream: String,
    pub output: String,
    pub occurred_at_ms: u64,
    pub output_truncated: bool,
}
pub(crate) struct Observation {
    pub receipt: Vec<u8>,
    pub logs: Vec<LogFrame>,
    pub runner_alive: bool,
}
async fn read_checked_log_frame(
    s: &Fenced<'_>,
    c: &SshConnection,
    logs_dir: &str,
    sequence: u64,
) -> R<LogFrame> {
    c.ensure_active()?;
    check(s.gate)?;
    let slot = sequence % 512;
    let p = format!("{logs_dir}/{slot:03}.json");
    let m = s.symlink_metadata(&p).await.map_err(|e| e.to_string())?;
    if m.is_symlink() || !m.is_regular() {
        return Err("unsafe_or_existing_path".into());
    }
    if m.size.is_some_and(|sz| sz > 8192) {
        return Err("remote_size".into());
    }
    check(s.gate)?;
    let mut f = s.open(&p).await.map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(m.size.unwrap_or(512).min(8192) as usize);
    let mut read_err: Option<String> = None;
    loop {
        if let Err(e) = check(s.gate) {
            read_err = Some(e);
            break;
        }
        let mut chunk = [0u8; 8192];
        match f.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                out.extend_from_slice(&chunk[..n]);
                if out.len() > 8192 {
                    read_err = Some("remote_size".into());
                    break;
                }
            }
            Err(e) => {
                read_err = Some(e.to_string());
                break;
            }
        }
    }
    if let Some(e) = read_err {
        let _ = f.close().await;
        return Err(e);
    }
    check(s.gate)?;
    f.close().await.map_err(|e| e.to_string())?;
    let f: LogFrame = serde_json::from_slice(&out).map_err(|_| "log_shape")?;
    if f.sequence != sequence
        || !matches!(f.stream.as_str(), "stdout" | "stderr")
        || f.output.len() > 8192
    {
        return Err("log_slot_changed_retry_original".into());
    }
    Ok(f)
}
pub(crate) async fn read_original(
    c: &SshConnection,
    base: &str,
    b: &RunBinding,
    after: u64,
    guard: &dyn Fn() -> R<()>,
) -> R<Observation> {
    let s = session(c, Some(guard)).await?;
    let run = directory(base, b)?;
    canonical(&s, &run).await?;
    let instance: RunBinding =
        serde_json::from_slice(&read(&s, &run, "instance.json", 8192).await?)
            .map_err(|_| "instance_shape")?;
    if &instance != b {
        return Err("instance_changed".into());
    }
    let receipt = read(&s, &run, "receipt.json", MAX_RECEIPT).await?;
    let r = validate_receipt(&receipt, b, None)?;
    let alive = runner_alive(&s, &r.runner).await.unwrap_or(false);
    let mut logs = vec![];
    // Read at most one 100-frame page from the bound receipt's ring snapshot.
    // Slot reuse during read is a conflict, never a fabricated continuous log.
    let first = after
        .saturating_add(1)
        .max(r.log_sequence.saturating_sub(511));
    let last = r.log_sequence.min(first.saturating_add(99));
    if first <= last {
        if !root(&run) {
            return Err("unsafe_path".into());
        }
        // Validate `run/logs` once as a canonical non-symlink directory instead of
        // repeating ancestor canonicalize + parent lstat up to 100 times per page.
        let logs_dir = format!("{run}/logs");
        check(s.gate)?;
        let logs_meta = s
            .symlink_metadata(&logs_dir)
            .await
            .map_err(|e| e.to_string())?;
        if logs_meta.is_symlink() || !logs_meta.is_dir() {
            return Err("unsafe_or_existing_path".into());
        }
        canonical(&s, &logs_dir).await?;
        let sequences: Vec<u64> = (first..=last).collect();
        for batch in sequences.chunks(8) {
            match batch {
                [s0, s1, s2, s3, s4, s5, s6, s7] => {
                    let (f0, f1, f2, f3, f4, f5, f6, f7) = tokio::try_join!(
                        read_checked_log_frame(&s, c, &logs_dir, *s0),
                        read_checked_log_frame(&s, c, &logs_dir, *s1),
                        read_checked_log_frame(&s, c, &logs_dir, *s2),
                        read_checked_log_frame(&s, c, &logs_dir, *s3),
                        read_checked_log_frame(&s, c, &logs_dir, *s4),
                        read_checked_log_frame(&s, c, &logs_dir, *s5),
                        read_checked_log_frame(&s, c, &logs_dir, *s6),
                        read_checked_log_frame(&s, c, &logs_dir, *s7),
                    )?;
                    logs.extend([f0, f1, f2, f3, f4, f5, f6, f7]);
                }
                rest => {
                    for &sequence in rest {
                        logs.push(read_checked_log_frame(&s, c, &logs_dir, sequence).await?);
                    }
                }
            }
        }
    }
    logs.sort_by_key(|l| l.sequence);
    if logs.windows(2).any(|w| w[0].sequence == w[1].sequence) {
        return Err("log_duplicate".into());
    }
    check(s.gate)?;
    s.close().await.map_err(|e| e.to_string())?;
    Ok(Observation {
        receipt,
        logs,
        runner_alive: alive,
    })
}
pub(crate) async fn request_cancel(
    c: &SshConnection,
    base: &str,
    q: &CancelRequest,
    guard: &dyn Fn() -> R<()>,
) -> R<()> {
    if q.schema_version != 1 || !hex(&q.nonce) {
        return Err("cancel_shape".into());
    }
    let s = session(c, Some(guard)).await?;
    let run = directory(base, &q.binding)?;
    let b: RunBinding = serde_json::from_slice(&read(&s, &run, "instance.json", 8192).await?)
        .map_err(|_| "instance_shape")?;
    if b != q.binding {
        return Err("cancel_binding".into());
    }
    let bytes = super_canonical(q)?;
    // Publish a complete immutable request with one rename; runner never sees a prefix.
    if let Ok(old) = read(&s, &run, "cancel.json", 16384).await {
        if old != bytes {
            return Err("cancel_nonce_conflict".into());
        }
        return Ok(());
    }
    let temp = format!("cancel-{}.tmp", q.nonce);
    match read(&s, &run, &temp, 16384).await {
        Ok(old) => {
            if old != bytes {
                return Err("cancel_temp_conflict".into());
            }
        }
        Err(_) => upload(&s, &run, &temp, &bytes, 0o400).await?,
    }
    safe_file(&s, &run, "cancel.json", false).await?;
    check(s.gate)?;
    s.rename(format!("{run}/{temp}"), format!("{run}/cancel.json"))
        .await
        .map_err(|e| e.to_string())?;
    if read(&s, &run, "cancel.json", 16384).await? != bytes {
        return Err("cancel_publication_unknown".into());
    }
    check(s.gate)?;
    s.close().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launcher_quotes_path_without_interpolation() {
        let s = launcher("/srv/it's app/run");
        assert!(s.contains("'/srv/it'\\''s app/run'"));
        assert!(!s.contains("receipt.json"));
        assert!(s.contains("nohup setsid ./runner run"));
    }
}
