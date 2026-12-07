//! CR-139 DSH 发送登记。宿主先取得原生绑定独占所有权，再用本模块保护数据库写入。
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::path::Path;

const UNRESOLVED: &str =
    "DSH_SUBMISSION_UNRESOLVED：原会话仍有未核对的输入或停止结果，发送与恢复已阻止。";
const STALE: &str = "DSH_TURN_STALE：会话绑定、授权或轮次已变更。";
const STORAGE: &str = "DSH_DELIVERY_STORAGE：无法保存或核对会话提交状态。";
const INVALID: &str = "DSH_DELIVERY_IDENTITY：无法核对原生会话与提交身份。";
const PROOF_REQUIRED: &str = "DSH_DELIVERY_PROOF_REQUIRED：尚缺输入交付或会话静止的证据。";

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    let tx = immediate(conn)?;
    tx.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS dsh_turn_delivery_v1 (
            turnId TEXT NOT NULL PRIMARY KEY CHECK (length(turnId) > 0),
            sessionId TEXT,
            attemptId TEXT,
            generation INTEGER,
            instanceId TEXT,
            bindingFingerprint TEXT NOT NULL CHECK (
                length(bindingFingerprint) = 64 AND bindingFingerprint NOT GLOB '*[^0-9a-f]*'
            ),
            bindingRevision INTEGER,
            grantRevision INTEGER,
            userMessageId TEXT,
            deliveryState TEXT NOT NULL CHECK (deliveryState IN ('pending','unknown','notSubmitted','submitted')),
            stopState TEXT NOT NULL CHECK (stopState IN ('notRequested','awaiting','confirmed','unknown')),
            blockedReason TEXT CHECK (blockedReason IN ('submitting','awaitingTurn','submissionUnknown','possiblyQueued','terminationUnconfirmed')),
            proofKind TEXT CHECK (proofKind IN ('notSubmitted','inputExecuted','queueCleared')),
            proofDigest TEXT CHECK (length(proofDigest) = 64 AND proofDigest NOT GLOB '*[^0-9a-f]*'),
            createdAt INTEGER NOT NULL CHECK (createdAt >= 0),
            updatedAt INTEGER NOT NULL CHECK (updatedAt >= createdAt),
            resolvedAt INTEGER,
            CHECK (
                (sessionId IS NOT NULL AND length(sessionId) > 0
                    AND attemptId IS NOT NULL AND length(attemptId) > 0
                    AND generation IS NOT NULL AND generation > 0
                    AND instanceId IS NOT NULL AND length(instanceId) > 0
                    AND bindingRevision IS NOT NULL AND bindingRevision > 0
                    AND grantRevision IS NOT NULL AND grantRevision >= 0
                    AND userMessageId IS NOT NULL AND length(userMessageId) > 0)
                OR (sessionId IS NULL AND attemptId IS NULL AND generation IS NULL
                    AND instanceId IS NULL AND bindingRevision IS NULL AND grantRevision IS NULL
                    AND userMessageId IS NULL AND resolvedAt IS NULL)
            ),
            CHECK (
                (resolvedAt IS NULL AND blockedReason IS NOT NULL
                    AND proofKind IS NULL AND proofDigest IS NULL AND deliveryState <> 'notSubmitted')
                OR (resolvedAt IS NOT NULL AND resolvedAt = updatedAt AND blockedReason IS NULL
                    AND proofKind IS NOT NULL AND stopState IN ('notRequested','confirmed') AND
                    ((proofKind = 'notSubmitted' AND deliveryState = 'notSubmitted')
                    OR (proofKind IN ('inputExecuted','queueCleared') AND deliveryState = 'submitted')))
            )
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_dsh_delivery_pending_session
            ON dsh_turn_delivery_v1(sessionId) WHERE resolvedAt IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_dsh_delivery_pending_binding
            ON dsh_turn_delivery_v1(bindingFingerprint) WHERE resolvedAt IS NULL;
        "#,
    )
    .map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE.into())
}

/// 无原生绑定时先查旧平台会话。恢复原绑定前还须核对完整的原生绑定摘要。
pub(crate) fn ensure_clear(
    conn: &Connection,
    session_id: &str,
    binding_fingerprint: Option<&str>,
) -> Result<(), String> {
    if !valid_id(session_id) || binding_fingerprint.is_some_and(|digest| !valid_digest(digest)) {
        return Err(INVALID.into());
    }
    let blocked: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM dsh_turn_delivery_v1 WHERE resolvedAt IS NULL AND sessionId=?1)
                 OR EXISTS(SELECT 1 FROM dsh_turn_delivery_v1 WHERE resolvedAt IS NULL AND bindingFingerprint=?2)",
            params![session_id, binding_fingerprint],
            |row| row.get(0),
        )
        .map_err(|_| STORAGE)?;
    if blocked {
        return Err(UNRESOLVED.into());
    }
    Ok(())
}

/// 与平台会话删除共用事务。原生绑定摘要必须继续拦截同一原生会话。
pub(crate) fn forget_session(tx: &Transaction<'_>, session_id: &str) -> Result<(), String> {
    tx.execute(
        "DELETE FROM dsh_turn_delivery_v1 WHERE sessionId=?1 AND resolvedAt IS NOT NULL",
        [session_id],
    )
    .map_err(|_| STORAGE)?;
    tx.execute(
        "UPDATE dsh_turn_delivery_v1 SET sessionId=NULL, attemptId=NULL, generation=NULL,
             instanceId=NULL, bindingRevision=NULL, grantRevision=NULL, userMessageId=NULL
         WHERE sessionId=?1 AND resolvedAt IS NULL",
        [session_id],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}

pub(crate) struct NativeBinding<'a> {
    reference: &'a str,
    compatibility_key: &'a str,
    fingerprint: String,
    binding_revision: i64,
    grant_revision: i64,
}

impl<'a> NativeBinding<'a> {
    /// 从宿主已确认的数据命名空间取实体身份，兼容修订不参与此摘要。
    pub(crate) fn from_directory(
        data_namespace: &Path,
        reference: &'a str,
        compatibility_key: &'a str,
        binding_revision: i64,
        grant_revision: i64,
    ) -> Result<Self, String> {
        if !data_namespace.is_absolute()
            || !valid_id(reference)
            || !valid_id(compatibility_key)
            || binding_revision <= 0
            || grant_revision < 0
        {
            return Err(INVALID.into());
        }
        let (volume, directory) = directory_identity(data_namespace)?;
        let mut hash = Sha256::new();
        hash.update(b"nestcraft/dsh-native-binding/v1\0");
        hash.update(volume.to_le_bytes());
        hash.update(directory.to_le_bytes());
        hash.update(reference.as_bytes());
        Ok(Self {
            reference,
            compatibility_key,
            fingerprint: format!("{:x}", hash.finalize()),
            binding_revision,
            grant_revision,
        })
    }

    pub(crate) fn fingerprint(&self) -> &str {
        &self.fingerprint
    }
}

#[cfg(windows)]
fn directory_identity(path: &Path) -> Result<(u64, u128), String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)]
    struct FileIdInfo {
        volume: u64,
        file_id: [u8; 16],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(
            handle: *mut std::ffi::c_void,
            class: i32,
            data: *mut std::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    let file = std::fs::OpenOptions::new()
        .access_mode(0x80) // FILE_READ_ATTRIBUTES
        .share_mode(7)
        .custom_flags(0x02000000) // FILE_FLAG_BACKUP_SEMANTICS：打开目录句柄
        .open(path)
        .map_err(|_| INVALID)?;
    if !file.metadata().map_err(|_| INVALID)?.is_dir() {
        return Err(INVALID.into());
    }
    let mut info = FileIdInfo {
        volume: 0,
        file_id: [0; 16],
    };
    // FILE_ID_INFO (18) 取出实际卷序列号和 128 位文件标识，同一目录的别名得到相同结果。
    let result = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            18,
            (&mut info as *mut FileIdInfo).cast(),
            std::mem::size_of::<FileIdInfo>() as u32,
        )
    };
    if result == 0 || info.file_id == [0; 16] {
        return Err(INVALID.into());
    }
    Ok((info.volume, u128::from_le_bytes(info.file_id)))
}

#[cfg(unix)]
fn directory_identity(path: &Path) -> Result<(u64, u128), String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(path).map_err(|_| INVALID)?;
    if !metadata.is_dir() || metadata.ino() == 0 {
        return Err(INVALID.into());
    }
    Ok((metadata.dev(), u128::from(metadata.ino())))
}

#[cfg(not(any(windows, unix)))]
fn directory_identity(_: &Path) -> Result<(u64, u128), String> {
    Err(INVALID.into())
}

pub(crate) struct Turn<'a> {
    pub(crate) turn_id: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) attempt_id: &'a str,
    pub(crate) generation: i64,
    pub(crate) instance_id: &'a str,
    pub(crate) binding: &'a NativeBinding<'a>,
}

pub(crate) struct UserMessage<'a> {
    pub(crate) id: &'a str,
    pub(crate) content: &'a str,
    pub(crate) meta_json: Option<&'a str>,
    pub(crate) refs_json: Option<&'a str>,
    pub(crate) git_context_json: Option<&'a str>,
    pub(crate) created_at: i64,
}

#[must_use = "只有提交数据库事务后取得的许可可交给本轮发送者"]
pub(crate) struct PromptPermit<'a>(&'a Turn<'a>);

impl<'a> PromptPermit<'a> {
    /// 许可与本轮绑定且只能消费一次。出现短写或断开时，调用方应记录未知，不能重发。
    pub(crate) fn write_once<R>(self, write: impl FnOnce(&'a Turn<'a>) -> R) -> R {
        write(self.0)
    }
}

pub(crate) fn prepare<'a>(
    conn: &Connection,
    turn: &'a Turn<'a>,
    message: UserMessage<'_>,
) -> Result<PromptPermit<'a>, String> {
    if ![
        turn.turn_id,
        turn.session_id,
        turn.attempt_id,
        turn.instance_id,
        message.id,
    ]
    .into_iter()
    .all(valid_id)
        || turn.generation <= 0
        || message.created_at < 0
    {
        return Err(INVALID.into());
    }
    let tx = immediate(conn)?;
    require_current_binding(&tx, turn)?;
    ensure_clear(&tx, turn.session_id, Some(turn.binding.fingerprint()))?;
    let reused_turn: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM dsh_turn_delivery_v1 WHERE turnId=?1)
                 OR EXISTS(SELECT 1 FROM execution_session_turn WHERE id=?1)",
            [turn.turn_id],
            |row| row.get(0),
        )
        .map_err(|_| STORAGE)?;
    if reused_turn {
        return Err(STALE.into());
    }
    tx.execute(
        "INSERT INTO message (id,sessionId,role,content,metaJson,refsJson,gitContextJson,createdAt)
         VALUES (?1,?2,'user',?3,?4,?5,?6,?7)",
        params![
            message.id,
            turn.session_id,
            message.content,
            message.meta_json,
            message.refs_json,
            message.git_context_json,
            message.created_at
        ],
    )
    .map_err(|_| STORAGE)?;
    tx.execute(
        "INSERT INTO dsh_turn_delivery_v1 (turnId,sessionId,attemptId,generation,instanceId,bindingFingerprint,
             bindingRevision,grantRevision,userMessageId,deliveryState,stopState,blockedReason,createdAt,updatedAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'pending','notRequested','submitting',?10,?10)",
        params![turn.turn_id, turn.session_id, turn.attempt_id, turn.generation, turn.instance_id,
            turn.binding.fingerprint(), turn.binding.binding_revision, turn.binding.grant_revision,
            message.id, message.created_at],
    )
    .map_err(|_| STORAGE)?;
    tx.execute(
        "UPDATE session SET updatedAt=MAX(updatedAt,?2) WHERE id=?1",
        params![turn.session_id, message.created_at],
    )
    .map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE)?;
    Ok(PromptPermit(turn))
}

#[derive(Clone, Copy)]
pub(crate) enum Observation {
    AdmissionAcknowledged,
    DeliveryUncertain,
    PossiblyQueued,
    StopRequested,
    StopUnconfirmed,
    CloseConfirmed,
}

pub(crate) fn observe(
    conn: &Connection,
    turn: &Turn<'_>,
    observation: Observation,
    at: i64,
) -> Result<(), String> {
    let tx = immediate(conn)?;
    require_current_binding(&tx, turn)?;
    let (delivery, stop, reason) = unresolved_state(&tx, turn)?;
    let uncertain_delivery = if delivery == "submitted" {
        "submitted"
    } else {
        "unknown"
    };
    let (delivery, stop, reason): (&str, &str, &str) = match observation {
        Observation::AdmissionAcknowledged if delivery == "pending" => (
            "submitted",
            &stop,
            if reason == "terminationUnconfirmed" {
                &reason
            } else {
                "awaitingTurn"
            },
        ),
        Observation::DeliveryUncertain if reason != "possiblyQueued" => {
            (uncertain_delivery, &stop, "submissionUnknown")
        }
        Observation::PossiblyQueued => (uncertain_delivery, &stop, "possiblyQueued"),
        Observation::StopRequested if stop == "notRequested" => (&delivery, "awaiting", &reason),
        Observation::StopUnconfirmed if stop == "awaiting" => (
            &delivery,
            "unknown",
            if matches!(reason.as_str(), "submissionUnknown" | "possiblyQueued") {
                &reason
            } else {
                "terminationUnconfirmed"
            },
        ),
        Observation::CloseConfirmed if matches!(stop.as_str(), "awaiting" | "unknown") => {
            (&delivery, "confirmed", &reason)
        }
        Observation::CloseConfirmed | Observation::StopUnconfirmed if stop == "notRequested" => {
            return Err(PROOF_REQUIRED.into());
        }
        _ => (&delivery, &stop, &reason),
    };
    tx.execute(
        "UPDATE dsh_turn_delivery_v1 SET deliveryState=?2,stopState=?3,blockedReason=?4,
             updatedAt=MAX(updatedAt,?5) WHERE turnId=?1 AND resolvedAt IS NULL",
        params![turn.turn_id, delivery, stop, reason, at],
    )
    .map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE.into())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ResolutionKind {
    NotSubmitted,
    InputExecuted,
    QueueCleared,
}

pub(crate) struct VerifiedResolution<'a> {
    turn: &'a Turn<'a>,
    kind: ResolutionKind,
    digest: Option<&'a str>,
    quiescent: bool,
}

impl<'a> VerifiedResolution<'a> {
    /// 仅限已验证的后端适配器。收到 ACK、关闭应答或进程退出不能单独构造此证据。
    pub(crate) fn from_adapter(
        turn: &'a Turn<'a>,
        kind: ResolutionKind,
        digest: Option<&'a str>,
        quiescent: bool,
    ) -> Result<Self, String> {
        if digest.is_some_and(|value| !valid_digest(value)) {
            return Err(PROOF_REQUIRED.into());
        }
        Ok(Self {
            turn,
            kind,
            digest,
            quiescent,
        })
    }
}

/// 与本轮终态和消息同事务提交。持久化失败时保留原拦截记录。
pub(crate) fn settle(
    conn: &Connection,
    proof: VerifiedResolution<'_>,
    at: i64,
    persist: impl FnOnce(&Transaction<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let turn = proof.turn;
    let tx = immediate(conn)?;
    require_current_binding(&tx, turn)?;
    let (delivery, stop, _) = unresolved_state(&tx, turn)?;
    if matches!(stop.as_str(), "awaiting" | "unknown")
        || (!proof.quiescent
            && (proof.kind != ResolutionKind::NotSubmitted || delivery != "pending"))
        || (proof.kind == ResolutionKind::NotSubmitted && delivery == "submitted")
    {
        return Err(PROOF_REQUIRED.into());
    }
    let (kind, settled_delivery) = match proof.kind {
        ResolutionKind::NotSubmitted => ("notSubmitted", "notSubmitted"),
        ResolutionKind::InputExecuted => ("inputExecuted", "submitted"),
        ResolutionKind::QueueCleared => ("queueCleared", "submitted"),
    };
    tx.execute(
        "UPDATE dsh_turn_delivery_v1 SET deliveryState=?2,blockedReason=NULL,proofKind=?3,proofDigest=?4,
             updatedAt=MAX(updatedAt,?5),resolvedAt=MAX(updatedAt,?5)
         WHERE turnId=?1 AND resolvedAt IS NULL",
        params![turn.turn_id, settled_delivery, kind, proof.digest, at],
    )
    .map_err(|_| STORAGE)?;
    persist(&tx)?;
    let confirmed_allowed = proof.kind == ResolutionKind::InputExecuted && stop == "notRequested";
    let terminal_persisted: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_session_turn
             WHERE id=?1 AND sessionId=?2 AND expectedBindingRevision=?3 AND grantRevision=?4
             AND settledAt IS NOT NULL AND (outcome IN ('blocked','archived') OR (?5 AND outcome='confirmed')))",
            params![turn.turn_id, turn.session_id, turn.binding.binding_revision,
                turn.binding.grant_revision, confirmed_allowed],
            |row| row.get(0),
        )
        .map_err(|_| STORAGE)?;
    if !terminal_persisted {
        return Err(PROOF_REQUIRED.into());
    }
    tx.commit().map_err(|_| STORAGE.into())
}

fn immediate(conn: &Connection) -> Result<Transaction<'_>, String> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(|_| STORAGE.into())
}

fn require_current_binding(tx: &Transaction<'_>, turn: &Turn<'_>) -> Result<(), String> {
    let valid: bool = tx
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM session s WHERE s.id=?1 AND s.runner='cli' AND s.cliId='dsh'
                AND s.sessionRole='ordinary' AND s.featureId IS NULL AND s.nativeThreadRef=?2
                AND s.nativeCompatibilityKey=?3 AND s.nativeBindingRevision=?4 AND s.nativeGrantRevision=?5
                AND (SELECT COALESCE(SUM(g.revision),0) FROM project_library_grant g WHERE g.projectId=s.projectId)=?5
            )",
            params![turn.session_id, turn.binding.reference, turn.binding.compatibility_key,
                turn.binding.binding_revision, turn.binding.grant_revision],
            |row| row.get(0),
        )
        .map_err(|_| STORAGE)?;
    if !valid {
        return Err(STALE.into());
    }
    Ok(())
}

fn unresolved_state(
    tx: &Transaction<'_>,
    turn: &Turn<'_>,
) -> Result<(String, String, String), String> {
    tx.query_row(
        "SELECT d.deliveryState,d.stopState,d.blockedReason FROM dsh_turn_delivery_v1 d
         JOIN message m ON m.id=d.userMessageId AND m.sessionId=d.sessionId AND m.role='user'
         WHERE d.turnId=?1 AND d.sessionId=?2 AND d.attemptId=?3 AND d.generation=?4 AND d.instanceId=?5
             AND d.bindingFingerprint=?6 AND d.bindingRevision=?7 AND d.grantRevision=?8 AND d.resolvedAt IS NULL",
        params![turn.turn_id, turn.session_id, turn.attempt_id, turn.generation, turn.instance_id,
            turn.binding.fingerprint(), turn.binding.binding_revision, turn.binding.grant_revision],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|_| STORAGE)?
    .ok_or_else(|| STALE.into())
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 4096 && !value.contains('\0')
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    struct SqliteFixture {
        root: PathBuf,
    }

    impl SqliteFixture {
        fn new() -> Self {
            static ID: AtomicUsize = AtomicUsize::new(0);
            let root = std::env::temp_dir().join(format!(
                "nestcraft-dsh-ledger-{}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                ID.fetch_add(1, Ordering::Relaxed),
            ));
            std::fs::create_dir(&root).unwrap();
            Self { root }
        }

        fn open(&self) -> Connection {
            let conn = Connection::open(self.root.join("fixture.sqlite3")).unwrap();
            conn.busy_timeout(Duration::ZERO).unwrap();
            conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")
                .unwrap();
            conn
        }

        fn binding(&self) -> NativeBinding<'_> {
            make_binding(&self.root, "native-fixture", "compat-v1", 1, 1)
        }
    }

    impl Drop for SqliteFixture {
        fn drop(&mut self) {
            for file in [
                "fixture.sqlite3-wal",
                "fixture.sqlite3-shm",
                "fixture.sqlite3",
            ] {
                let _ = std::fs::remove_file(self.root.join(file));
            }
            let _ = std::fs::remove_dir(&self.root);
        }
    }

    fn seed(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE session(id TEXT PRIMARY KEY, projectId TEXT, featureId TEXT, runner TEXT,
                cliId TEXT, sessionRole TEXT, nativeThreadRef TEXT, nativeCompatibilityKey TEXT,
                nativeBindingRevision INTEGER, nativeGrantRevision INTEGER, draft TEXT, updatedAt INTEGER);
             CREATE TABLE message(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
                role TEXT NOT NULL,content TEXT NOT NULL,metaJson TEXT,refsJson TEXT,gitContextJson TEXT,createdAt INTEGER NOT NULL);
             CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,revision INTEGER);
             CREATE TABLE execution_session_turn(id TEXT PRIMARY KEY, sessionId TEXT, outcome TEXT,
                expectedBindingRevision INTEGER, grantRevision INTEGER, settledAt INTEGER);
             INSERT INTO project_library_grant VALUES ('demo-project','demo-library',1);
             INSERT INTO session VALUES('session-a','demo-project',NULL,'cli','dsh','ordinary',
                'native-fixture','compat-v1',1,1,'原草稿',0),
               ('session-b','demo-project',NULL,'cli','dsh','ordinary',
                'native-fixture','compat-v1',1,1,'新会话草稿',0),
               ('legacy',NULL,NULL,'cli','codex','ordinary',NULL,NULL,0,NULL,'',0);
             INSERT INTO message(id,sessionId,role,content,metaJson,createdAt)
                VALUES('old','legacy','assistant','既有历史','{}',0);",
        ).unwrap();
    }

    fn make_binding<'a>(
        namespace: &Path,
        reference: &'a str,
        compatibility: &'a str,
        binding_revision: i64,
        grant_revision: i64,
    ) -> NativeBinding<'a> {
        NativeBinding::from_directory(
            namespace,
            reference,
            compatibility,
            binding_revision,
            grant_revision,
        )
        .unwrap()
    }

    fn turn<'a>(binding: &'a NativeBinding<'a>, id: &'a str, session: &'a str) -> Turn<'a> {
        Turn {
            turn_id: id,
            session_id: session,
            attempt_id: "attempt-fixture",
            generation: 1,
            instance_id: "instance-fixture",
            binding,
        }
    }

    fn input(id: &str) -> UserMessage<'_> {
        UserMessage {
            id,
            content: "原始用户输入",
            meta_json: Some(
                r#"{"executorEventV1":{"attemptId":"attempt-fixture"},"legacyKey":true}"#,
            ),
            refs_json: Some("[]"),
            git_context_json: None,
            created_at: 10,
        }
    }

    fn proof<'a>(
        turn: &'a Turn<'a>,
        kind: ResolutionKind,
        quiescent: bool,
    ) -> VerifiedResolution<'a> {
        VerifiedResolution::from_adapter(turn, kind, None, quiescent).unwrap()
    }

    fn terminal(tx: &Transaction<'_>, turn: &Turn<'_>, outcome: &str) -> Result<(), String> {
        tx.execute(
            "INSERT INTO execution_session_turn VALUES (?1,?2,?3,?4,?5,20)",
            params![
                turn.turn_id,
                turn.session_id,
                outcome,
                turn.binding.binding_revision,
                turn.binding.grant_revision
            ],
        )
        .map_err(|_| "写入测试终态失败".to_string())?;
        Ok(())
    }

    fn state(conn: &Connection, id: &str) -> (String, String, Option<String>, Option<i64>) {
        conn.query_row(
            "SELECT deliveryState,stopState,blockedReason,resolvedAt FROM dsh_turn_delivery_v1 WHERE turnId=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).unwrap()
    }

    #[test]
    fn migration_is_atomic_idempotent_and_preserves_old_history() {
        let conn = Connection::open_in_memory().unwrap();
        seed(&conn);
        // 第二个索引写入失败时，整个迁移回滚。
        conn.execute_batch("CREATE TABLE idx_dsh_delivery_pending_binding(id INTEGER);")
            .unwrap();
        assert!(migrate(&conn).is_err());
        let leaked: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('dsh_turn_delivery_v1','idx_dsh_delivery_pending_session')",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(leaked, 0);
        conn.execute_batch("DROP TABLE idx_dsh_delivery_pending_binding;")
            .unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(
            conn.query_row("SELECT content FROM message WHERE id='old'", [], |r| r
                .get::<_, String>(
                0
            ))
            .unwrap(),
            "既有历史"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM dsh_turn_delivery_v1", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn deferred_commit_failure_persists_neither_input_nor_permit() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let binding = fixture.binding();
        let current = turn(&binding, "turn-a", "session-a");
        conn.execute_batch(
            "CREATE TABLE fault_parent(id INTEGER PRIMARY KEY);
             CREATE TABLE fault_child(pid INTEGER REFERENCES fault_parent DEFERRABLE INITIALLY DEFERRED);
             CREATE TRIGGER deferred_fault AFTER INSERT ON dsh_turn_delivery_v1
                BEGIN INSERT INTO fault_child VALUES(1); END;",
        ).unwrap();
        assert!(matches!(prepare(&conn, &current, input("input-a")), Err(ref e) if e == STORAGE));
        let observer = fixture.open();
        assert_eq!(
            observer
                .query_row("SELECT COUNT(*) FROM message WHERE id='input-a'", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        ensure_clear(&observer, "session-a", Some(binding.fingerprint())).unwrap();
        observer
            .execute_batch("DROP TRIGGER deferred_fault;")
            .unwrap();
        let permit = prepare(&observer, &current, input("input-a")).unwrap();
        assert_eq!(permit.write_once(|identity| identity.turn_id), "turn-a");
    }

    #[test]
    fn interrupted_prepared_turn_blocks_both_identities_after_reopen() {
        let fixture = SqliteFixture::new();
        let binding = fixture.binding();
        let successor_binding =
            make_binding(&fixture.root, "unrelated-new-native", "compat-v2", 2, 1);
        let current = turn(&binding, "turn-a", "session-a");
        {
            let conn = fixture.open();
            seed(&conn);
            migrate(&conn).unwrap();
            drop(prepare(&conn, &current, input("input-a")).unwrap());
            conn.execute(
                "UPDATE session SET draft='发送后又写的新草稿' WHERE id='session-a'",
                [],
            )
            .unwrap();
        }
        let conn = fixture.open();
        assert_eq!(state(&conn, "turn-a").0, "pending");
        assert_eq!(
            ensure_clear(&conn, "session-a", Some(successor_binding.fingerprint())),
            Err(UNRESOLVED.into())
        );
        assert_eq!(
            ensure_clear(&conn, "session-b", Some(binding.fingerprint())),
            Err(UNRESOLVED.into())
        );
        ensure_clear(&conn, "session-b", Some(successor_binding.fingerprint())).unwrap();
        let saved = conn.query_row(
            "SELECT m.content,s.draft,m.metaJson FROM message m JOIN session s ON s.id=m.sessionId WHERE m.id='input-a'",
            [], |r| Ok((r.get::<_, String>(0)?,r.get::<_, String>(1)?,r.get::<_, String>(2)?)),
        ).unwrap();
        assert_eq!(
            (saved.0.as_str(), saved.1.as_str()),
            ("原始用户输入", "发送后又写的新草稿")
        );
        assert_eq!(saved.2, input("ignored").meta_json.unwrap());
    }

    #[test]
    fn busy_database_and_duplicate_turn_never_grant_a_second_prompt() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let second = fixture.open();
        let binding = fixture.binding();
        let first_turn = turn(&binding, "turn-a", "session-a");
        let duplicate_id = turn(&binding, "turn-a", "session-b");
        let other_session = turn(&binding, "turn-b", "session-b");
        let writer = immediate(&conn).unwrap();
        assert!(
            matches!(prepare(&second, &other_session, input("input-b")), Err(ref e) if e == STORAGE)
        );
        writer.commit().unwrap();
        let permit = prepare(&conn, &first_turn, input("input-a")).unwrap();
        permit.write_once(|_| ());
        assert!(
            matches!(prepare(&second, &other_session, input("input-b")), Err(ref e) if e == UNRESOLVED)
        );
        settle(
            &conn,
            proof(&first_turn, ResolutionKind::NotSubmitted, false),
            20,
            |tx| terminal(tx, &first_turn, "blocked"),
        )
        .unwrap();
        assert!(
            matches!(prepare(&second, &duplicate_id, input("input-b")), Err(ref e) if e == STALE)
        );
        assert_eq!(
            second
                .query_row("SELECT COUNT(*) FROM message WHERE id='input-b'", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn changed_binding_grants_and_stale_events_do_not_clear_a_turn() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let binding = fixture.binding();
        let current = turn(&binding, "turn-a", "session-a");
        let stale_attempt = Turn {
            attempt_id: "stale-attempt",
            ..turn(&binding, "turn-a", "session-a")
        };
        let newer_connection = Turn {
            generation: 2,
            ..turn(&binding, "turn-a", "session-a")
        };
        conn.execute(
            "UPDATE session SET nativeBindingRevision=2 WHERE id='session-a'",
            [],
        )
        .unwrap();
        assert!(matches!(prepare(&conn, &current, input("input-a")), Err(ref e) if e == STALE));
        conn.execute(
            "UPDATE session SET nativeBindingRevision=1 WHERE id='session-a'",
            [],
        )
        .unwrap();
        drop(prepare(&conn, &current, input("input-a")).unwrap());
        assert_eq!(
            observe(&conn, &stale_attempt, Observation::CloseConfirmed, 12),
            Err(STALE.into())
        );
        assert_eq!(
            observe(&conn, &newer_connection, Observation::DeliveryUncertain, 12),
            Err(STALE.into())
        );
        conn.execute("UPDATE project_library_grant SET revision=2", [])
            .unwrap();
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::InputExecuted, true),
                20,
                |_| panic!("拒绝迟到证据")
            ),
            Err(STALE.into())
        );
        assert_eq!(
            ensure_clear(&conn, "session-a", Some(binding.fingerprint())),
            Err(UNRESOLVED.into())
        );
    }

    #[test]
    fn close_ack_and_late_admission_do_not_discard_an_unverified_queued_input() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let binding = fixture.binding();
        let current = turn(&binding, "turn-a", "session-a");
        drop(prepare(&conn, &current, input("input-a")).unwrap());
        observe(&conn, &current, Observation::PossiblyQueued, 11).unwrap();
        observe(&conn, &current, Observation::AdmissionAcknowledged, 12).unwrap();
        observe(&conn, &current, Observation::DeliveryUncertain, 13).unwrap();
        observe(&conn, &current, Observation::StopRequested, 14).unwrap();
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::QueueCleared, true),
                15,
                |_| panic!("等待静止")
            ),
            Err(PROOF_REQUIRED.into())
        );
        observe(&conn, &current, Observation::StopUnconfirmed, 16).unwrap();
        observe(&conn, &current, Observation::CloseConfirmed, 17).unwrap();
        assert_eq!(
            state(&conn, "turn-a"),
            (
                "unknown".into(),
                "confirmed".into(),
                Some("possiblyQueued".into()),
                None
            )
        );
        assert_eq!(
            ensure_clear(&conn, "session-b", Some(binding.fingerprint())),
            Err(UNRESOLVED.into())
        );
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::QueueCleared, false),
                18,
                |_| panic!("未证明队列清理")
            ),
            Err(PROOF_REQUIRED.into())
        );
        settle(
            &conn,
            proof(&current, ResolutionKind::QueueCleared, true),
            20,
            |tx| terminal(tx, &current, "archived"),
        )
        .unwrap();
        ensure_clear(&conn, "session-b", Some(binding.fingerprint())).unwrap();
        assert_eq!(
            observe(&conn, &current, Observation::AdmissionAcknowledged, 21),
            Err(STALE.into())
        );
    }

    #[test]
    fn terminal_write_failure_and_missing_terminal_record_keep_delivery_blocked() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let binding = fixture.binding();
        let current = turn(&binding, "turn-a", "session-a");
        drop(prepare(&conn, &current, input("input-a")).unwrap());
        observe(&conn, &current, Observation::AdmissionAcknowledged, 11).unwrap();
        observe(&conn, &current, Observation::DeliveryUncertain, 12).unwrap();
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::NotSubmitted, true),
                20,
                |_| panic!("已有提交回执")
            ),
            Err(PROOF_REQUIRED.into())
        );
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::InputExecuted, true),
                20,
                |tx| {
                    terminal(tx, &current, "confirmed")?;
                    Err("注入终态消息写入失败".into())
                }
            ),
            Err("注入终态消息写入失败".into())
        );
        assert_eq!(
            settle(
                &conn,
                proof(&current, ResolutionKind::InputExecuted, true),
                20,
                |_| Ok(())
            ),
            Err(PROOF_REQUIRED.into())
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM execution_session_turn", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(state(&conn, "turn-a").0, "submitted");
        assert_eq!(
            ensure_clear(&conn, "session-a", Some(binding.fingerprint())),
            Err(UNRESOLVED.into())
        );
        settle(
            &conn,
            proof(&current, ResolutionKind::InputExecuted, true),
            20,
            |tx| terminal(tx, &current, "confirmed"),
        )
        .unwrap();
        ensure_clear(&conn, "session-a", Some(binding.fingerprint())).unwrap();
    }

    #[test]
    fn deleting_unknown_turn_keeps_only_a_tombstone_across_alias_and_config_change() {
        let fixture = SqliteFixture::new();
        let conn = fixture.open();
        seed(&conn);
        migrate(&conn).unwrap();
        let binding = fixture.binding();
        let current = turn(&binding, "turn-a", "session-a");
        let earlier = turn(&binding, "turn-previous", "session-a");
        drop(prepare(&conn, &earlier, input("input-previous")).unwrap());
        settle(
            &conn,
            proof(&earlier, ResolutionKind::NotSubmitted, false),
            20,
            |tx| terminal(tx, &earlier, "blocked"),
        )
        .unwrap();
        drop(prepare(&conn, &current, input("input-a")).unwrap());
        observe(&conn, &current, Observation::PossiblyQueued, 21).unwrap();
        let tx = immediate(&conn).unwrap();
        forget_session(&tx, "session-a").unwrap();
        tx.execute("DELETE FROM session WHERE id='session-a'", [])
            .unwrap();
        tx.commit().unwrap();
        let alias_root = fixture.root.join(".");
        let reconfigured_binding = make_binding(&alias_root, "native-fixture", "compat-v2", 2, 1);
        assert_eq!(binding.fingerprint(), reconfigured_binding.fingerprint());
        assert_eq!(
            ensure_clear(
                &fixture.open(),
                "session-b",
                Some(reconfigured_binding.fingerprint())
            ),
            Err(UNRESOLVED.into())
        );
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM dsh_turn_delivery_v1 WHERE sessionId IS NULL AND attemptId IS NULL AND generation IS NULL
            AND instanceId IS NULL AND bindingRevision IS NULL AND grantRevision IS NULL AND userMessageId IS NULL AND resolvedAt IS NULL",
            [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM dsh_turn_delivery_v1", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM message WHERE sessionId='session-a'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
}
