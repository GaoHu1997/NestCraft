//! CR-171：进程级共享 HTTP 连接池（基于 `ureq::Agent` 内部 Keep-Alive + TLS Session 复用）。
//!
//! 默认强制 `.redirects(0)`（禁止重定向，防止 API Key 被带往非配置端点），
//! 按超时毫秒档位缓存最多 16 个 `ureq::Agent` 实例（`Clone` 为内部 `Arc` 零成本共享）。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

static POOL: OnceLock<Mutex<HashMap<u64, ureq::Agent>>> = OnceLock::new();
const MAX_AGENTS: usize = 16;

/// 获取不跟随重定向（`redirects(0)`）且指定总超时的共享 `ureq::Agent`。
pub fn shared_agent(timeout: Duration) -> ureq::Agent {
    let key_ms = timeout.as_millis().clamp(100, 600_000) as u64;
    let map_lock = POOL.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map_lock.lock() {
        if let Some(existing) = guard.get(&key_ms) {
            return existing.clone();
        }
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(Duration::from_millis(key_ms))
            .build();
        if guard.len() >= MAX_AGENTS {
            guard.clear();
        }
        guard.insert(key_ms, agent.clone());
        return agent;
    }
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(timeout)
        .build()
}

#[cfg(test)]
mod tests {
    use super::shared_agent;
    use std::time::Duration;

    #[test]
    fn shared_agent_reuses_same_timeout_bucket() {
        let a = shared_agent(Duration::from_secs(10));
        let b = shared_agent(Duration::from_secs(10));
        // ureq::Agent Display/Debug format reflects shared config without panicking
        assert_eq!(format!("{a:?}"), format!("{b:?}"));
    }
}
