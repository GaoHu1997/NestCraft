//! CR-107: explicit owner trust for SSH targets. Fingerprint probes never authenticate.
//! AI tools may read trust failures; only trusted application commands consume challenges.

use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

pub const CHALLENGE_TTL_MS: i64 = 10 * 60 * 1000;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyTarget {
    pub host: String,
    pub port: u16,
    pub username: String,
}

impl HostKeyTarget {
    pub fn new(host: &str, port: u16, username: &str) -> Result<Self, String> {
        let host = host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase();
        let username = username.trim().to_string();
        if host.is_empty()
            || host.len() > 253
            || host
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || "/\\@".contains(c))
        {
            return Err("SSH 主机地址无效".into());
        }
        if port == 0
            || username.is_empty()
            || username.len() > 128
            || username.chars().any(|c| c.is_control())
        {
            return Err("SSH 端口或用户名无效".into());
        }
        Ok(Self {
            host,
            port,
            username,
        })
    }

    fn key(&self) -> String {
        serde_json::to_string(&(&self.host, self.port, &self.username))
            .expect("string tuple serialization")
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustRecord {
    pub target: HostKeyTarget,
    pub fingerprint: String,
    pub trusted_at: i64,
    pub revision: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyChallenge {
    pub challenge_id: String,
    pub target: HostKeyTarget,
    pub fingerprint: String,
    pub previous_fingerprint: Option<String>,
    pub status: String,
    pub expires_at: i64,
}

pub fn migrate(conn: &Connection) -> Result<(), String> {
    if let Ok(mut stmt) = conn.prepare_cached(
        "SELECT count(*) FROM sqlite_master WHERE name IN ('ssh_host_trust','ssh_host_key_challenge','ssh_host_key_challenge_target')",
    ) {
        if let Ok(3i64) = stmt.query_row([], |r| r.get(0)) {
            return Ok(());
        }
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ssh_host_trust (
            targetKey TEXT PRIMARY KEY, host TEXT NOT NULL, port INTEGER NOT NULL,
            username TEXT NOT NULL, fingerprint TEXT NOT NULL, trustedAt INTEGER NOT NULL,
            revision TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS ssh_host_key_challenge (
            id TEXT PRIMARY KEY, targetKey TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL,
            username TEXT NOT NULL, fingerprint TEXT NOT NULL, previousFingerprint TEXT,
            createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS ssh_host_key_challenge_target ON ssh_host_key_challenge(targetKey);",
    ).map_err(|e| e.to_string())
}

pub fn lookup(conn: &Connection, target: &HostKeyTarget) -> Result<Option<TrustRecord>, String> {
    migrate(conn)?;
    conn.query_row(
        "SELECT fingerprint,trustedAt,revision FROM ssh_host_trust WHERE targetKey=?1",
        [target.key()],
        |r| {
            Ok(TrustRecord {
                target: target.clone(),
                fingerprint: r.get(0)?,
                trusted_at: r.get(1)?,
                revision: r.get(2)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn required(conn: &Connection, target: &HostKeyTarget) -> Result<TrustRecord, String> {
    lookup(conn, target)?.ok_or_else(|| "SSH_HOST_UNTRUSTED: 主机身份尚未确认，请由用户在主机表单或工作台核对指纹后确认；AI 不能代为信任".into())
}

pub fn required_global(target: &HostKeyTarget) -> Result<TrustRecord, String> {
    let guard = crate::db::conn()?;
    required(guard.as_ref().ok_or("db not initialized")?, target)
}

fn valid_fingerprint(fingerprint: &str) -> bool {
    fingerprint.strip_prefix("SHA256:").is_some_and(|s| {
        s.len() == 43
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    })
}

pub fn record_probe(
    conn: &Connection,
    target: &HostKeyTarget,
    fingerprint: &str,
    at: i64,
) -> Result<HostKeyChallenge, String> {
    if !valid_fingerprint(fingerprint) {
        return Err("SSH 指纹格式无效".into());
    }
    migrate(conn)?;
    conn.execute(
        "DELETE FROM ssh_host_key_challenge WHERE expiresAt<=?1",
        [at],
    )
    .map_err(|e| e.to_string())?;
    let previous = lookup(conn, target)?;
    let status = match &previous {
        Some(record) if record.fingerprint == fingerprint => "trusted",
        Some(_) => "changed",
        None => "untrusted",
    };
    let challenge = HostKeyChallenge {
        challenge_id: new_id("hostkey"),
        target: target.clone(),
        fingerprint: fingerprint.into(),
        previous_fingerprint: previous.map(|record| record.fingerprint),
        status: status.into(),
        expires_at: at + CHALLENGE_TTL_MS,
    };
    // Bound persistent challenges; do not silently evict another user's pending confirmation.
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM ssh_host_key_challenge", [], |r| {
            r.get(0)
        })
        .map_err(|e| e.to_string())?;
    if count >= 256 {
        return Err("主机身份确认请求过多，请稍后重试".into());
    }
    conn.execute(
        "INSERT INTO ssh_host_key_challenge(id,targetKey,host,port,username,fingerprint,previousFingerprint,createdAt,expiresAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![challenge.challenge_id,target.key(),target.host,target.port,target.username,fingerprint,challenge.previous_fingerprint,at,challenge.expires_at],
    ).map_err(|e| e.to_string())?;
    Ok(challenge)
}

/// Trusted owner decision only. A changed key cannot be replaced by consuming a challenge.
pub fn confirm(
    conn: &Connection,
    challenge_id: &str,
    fingerprint: &str,
    at: i64,
) -> Result<TrustRecord, String> {
    migrate(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let row: Option<(String,u16,String,String,Option<String>,i64)> = tx.query_row(
        "SELECT host,port,username,fingerprint,previousFingerprint,expiresAt FROM ssh_host_key_challenge WHERE id=?1",
        [challenge_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)),
    ).optional().map_err(|e| e.to_string())?;
    let (host, port, username, observed, previous, expires) =
        row.ok_or("SSH 身份确认请求不存在或已使用，请重新探测")?;
    if expires <= at {
        return Err("SSH 身份确认请求已过期，请重新探测".into());
    }
    if observed != fingerprint || !valid_fingerprint(fingerprint) {
        return Err("SSH 身份确认指纹与探测结果不一致".into());
    }
    let target = HostKeyTarget::new(&host, port, &username)?;
    let current = lookup(&tx, &target)?;
    if current.as_ref().map(|v| v.fingerprint.as_str()) != previous.as_deref() {
        return Err("SSH 信任已变化，请重新探测主机指纹".into());
    }
    if let Some(previous) = previous.as_deref() {
        if previous != observed {
            return Err(
                "SSH_HOST_KEY_CHANGED: 不能直接替换已变化的主机指纹；请先核实并显式撤销旧信任"
                    .into(),
            );
        }
    }
    let record = match current {
        Some(record) => record,
        None => {
            let record = TrustRecord {
                target: target.clone(),
                fingerprint: observed,
                trusted_at: at,
                revision: new_id("trust"),
            };
            tx.execute("INSERT INTO ssh_host_trust(targetKey,host,port,username,fingerprint,trustedAt,revision) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![target.key(),target.host,target.port,target.username,record.fingerprint,at,record.revision]).map_err(|e| e.to_string())?;
            record
        }
    };
    if tx
        .execute(
            "DELETE FROM ssh_host_key_challenge WHERE id=?1",
            [challenge_id],
        )
        .map_err(|e| e.to_string())?
        != 1
    {
        return Err("SSH 身份确认已由其它请求处理".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(record)
}

pub fn revoke(
    conn: &Connection,
    target: &HostKeyTarget,
    expected_fingerprint: &str,
) -> Result<(), String> {
    migrate(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let old = required(&tx, target)?;
    if old.fingerprint != expected_fingerprint {
        return Err("SSH 信任已变化，未撤销其他版本的信任".into());
    }
    tx.execute(
        "DELETE FROM ssh_host_trust WHERE targetKey=?1 AND fingerprint=?2",
        params![target.key(), expected_fingerprint],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM ssh_host_key_challenge WHERE targetKey=?1",
        [target.key()],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub async fn probe(target: &HostKeyTarget) -> Result<HostKeyChallenge, String> {
    let fingerprint = super::probe_host_key(&target.host, target.port).await?;
    let guard = crate::db::conn()?;
    record_probe(
        guard.as_ref().ok_or("db not initialized")?,
        target,
        &fingerprint,
        now_ms(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const B: &str = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    fn target() -> HostKeyTarget {
        HostKeyTarget::new("Example.COM", 22, "deploy").unwrap()
    }

    #[test]
    fn cr107_trust_requires_explicit_one_time_matching_unexpired_decision() {
        let c = Connection::open_in_memory().unwrap();
        let t = target();
        assert!(required(&c, &t).unwrap_err().contains("SSH_HOST_UNTRUSTED"));
        let ch = record_probe(&c, &t, A, 100).unwrap();
        assert_eq!(ch.status, "untrusted");
        assert!(required(&c, &t).is_err());
        assert!(confirm(&c, &ch.challenge_id, B, 101).is_err());
        let known = confirm(&c, &ch.challenge_id, A, 102).unwrap();
        assert_eq!(known.fingerprint, A);
        assert!(confirm(&c, &ch.challenge_id, A, 103).is_err());
        let expired = record_probe(&c, &t, A, 200).unwrap();
        assert!(confirm(&c, &expired.challenge_id, A, expired.expires_at).is_err());
    }

    #[test]
    fn cr107_changed_key_cannot_replace_old_trust_and_revocation_invalidates_challenges() {
        let c = Connection::open_in_memory().unwrap();
        let t = target();
        let initial = record_probe(&c, &t, A, 100).unwrap();
        confirm(&c, &initial.challenge_id, A, 101).unwrap();
        let changed = record_probe(&c, &t, B, 102).unwrap();
        assert_eq!(changed.status, "changed");
        assert!(confirm(&c, &changed.challenge_id, B, 103)
            .unwrap_err()
            .contains("SSH_HOST_KEY_CHANGED"));
        assert!(revoke(&c, &t, B).is_err());
        assert_eq!(required(&c, &t).unwrap().fingerprint, A);
        revoke(&c, &t, A).unwrap();
        assert!(required(&c, &t).is_err());
        assert!(confirm(&c, &changed.challenge_id, B, 104).is_err());
        let fresh = record_probe(&c, &t, B, 105).unwrap();
        assert_eq!(
            confirm(&c, &fresh.challenge_id, B, 106)
                .unwrap()
                .fingerprint,
            B
        );
    }

    #[test]
    fn cr107_target_identity_is_normalized_unambiguous_and_user_port_scoped() {
        let c = Connection::open_in_memory().unwrap();
        let t = target();
        let ch = record_probe(&c, &t, A, 0).unwrap();
        confirm(&c, &ch.challenge_id, A, 1).unwrap();
        assert!(required(
            &c,
            &HostKeyTarget::new("example.com", 23, "deploy").unwrap()
        )
        .is_err());
        assert!(required(&c, &HostKeyTarget::new("example.com", 22, "root").unwrap()).is_err());
        assert_eq!(t.host, "example.com");
        assert!(HostKeyTarget::new("example.com\nattack", 22, "u").is_err());
        assert!(HostKeyTarget::new("localhost", 0, "u").is_err());
    }
}
