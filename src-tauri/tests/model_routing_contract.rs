//! CR-118：直接编译正式路由模块的隔离契约测试；不初始化工作台数据库或受管密钥。
//! Tauri宿主以外的配置依赖均拒绝访问。HTTP与SQLite测试使用各自临时夹具。
// CR-141：直接使用正式库的共享图片预算，避免独立装配复制算法或引入预算桩。
use agent_workbench_lib::commands::platform_agent;
#[path = "../src/commands/model_routing_gateway.rs"]
mod gateway_impl;
#[path = "../src/models.rs"]
mod models;
#[path = "../src/commands/model_route.rs"]
mod route_impl;
#[path = "../src/commands/model_routing.rs"]
mod routing_impl;
mod db {
    pub fn conn() -> Result<std::sync::MutexGuard<'static, Option<rusqlite::Connection>>, String> {
        Err("隔离路由测试禁止访问工作台数据库".into())
    }
}
mod commands {
    pub mod dispatch {
        pub fn read_secret(_: &tauri::AppHandle, _: &str) -> Option<String> {
            None
        }
    }
    pub mod providers {
        pub fn load_providers_inner(
            _: &rusqlite::Connection,
        ) -> Result<Vec<crate::models::Provider>, String> {
            Ok(Vec::new())
        }
        pub fn key_secret_ref_for_routing(_: &str, _: &str) -> Result<String, String> {
            Err("隔离测试禁止访问受管凭据".into())
        }
    }
    pub mod chat {
        pub(crate) fn is_running(_: &str) -> bool {
            false
        }
    }
    pub(crate) use crate::gateway_impl as model_routing_gateway;
    pub(crate) use crate::route_impl as model_route;
    pub(crate) use crate::routing_impl as model_routing;
}
