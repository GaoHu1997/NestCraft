//! CR-139 普通会话。真实发行合同核验前，发送入口只消费发布门禁和账本拦截。

pub(crate) mod ledger;
pub(crate) mod driver;
pub(crate) mod policy;

// 待发行版确认后接入拥有原生进程的会话驱动。定向测试使用同一份源码。
#[allow(dead_code)]
mod adapters;
#[allow(dead_code)]
mod transport;
#[allow(dead_code)]
mod turn;

pub(super) fn ensure_send_allowed(
    conn: &rusqlite::Connection,
    session_id: &str,
    role: &str,
    executor_id: &str,
) -> Result<(), String> {
    policy::require_active(Some(executor_id))?;
    if !super::executor_capabilities::is_external_executor(executor_id) {
        return Ok(());
    }
    if role != "ordinary" {
        return Err("该执行器仅适用于普通会话".into());
    }
    if executor_id == "dsh" {
        // 恢复前还须持有独占权并按已确认原生绑定复核。
        ledger::ensure_clear(conn, session_id, None)?;
    }
    super::executor_capabilities::ensure_external_chat_release(conn, executor_id)?;
    Err("EXECUTOR_SESSION_DRIVER_UNAVAILABLE：该执行器的普通会话尚未开启，草稿已保留".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_refusal_does_not_change_the_user_draft_or_legacy_route() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE session(id TEXT PRIMARY KEY,draft TEXT NOT NULL); INSERT INTO session VALUES('s','retained draft');").unwrap();
        ledger::migrate(&conn).unwrap();
        for executor in ["mimo", "zcode", "dsh"] {
            assert!(ensure_send_allowed(&conn, "s", "ordinary", executor).is_err());
            assert_eq!(
                conn.query_row("SELECT draft FROM session WHERE id='s'", [], |row| row
                    .get::<_, String>(
                    0
                ))
                .unwrap(),
                "retained draft"
            );
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM dsh_turn_delivery_v1", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
                0
            );
            assert!(ensure_send_allowed(&conn, "s", "executor", executor).is_err());
        }
        for legacy in ["claude", "codex", "grok"] {
            assert!(ensure_send_allowed(&conn, "s", "ordinary", legacy).is_ok());
        }
    }
}
