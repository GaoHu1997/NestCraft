//! 直接编译生产协议与聊天适配模块；只替换应用 ID/时钟，不复制算法。
pub mod models {
    pub fn new_id(prefix: &str) -> String {
        format!("{prefix}-{}", uuid::Uuid::new_v4())
    }
    pub fn now_ms() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
    }
}
include!(concat!(env!("OUT_DIR"), "/production.rs"));
