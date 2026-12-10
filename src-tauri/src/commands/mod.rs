//! 命令模块汇总与注册。

pub mod ai_tools;
pub mod capabilities;
pub mod dispatch;
pub mod examples_seed;
pub mod demo_seed;
pub mod execution;
pub(crate) mod execution_artifact_publications;
pub mod execution_evidence_host;
pub mod execution_verification;
pub mod orchestration;
pub mod chat;
pub(crate) mod chat_worktree;
pub(crate) mod executor_capabilities;
pub(crate) mod external_chat;
pub(crate) mod grok;
pub mod chat_binding;
pub(crate) mod chat_recovery;
// CR-099：模拟客户端身份（仅客户端身份头，不触碰凭证）
pub mod client_identity;
pub mod fs;
pub mod general;
pub mod gitcmd;
pub mod gitconfig;
pub mod kb_index;
pub mod knowledge;
// CR-092：个人记忆层（数据访问 / 业务 / 工具与命令）
pub mod memory;
pub mod memory_store;
pub mod memory_tools;
// CR-095：工具分组与按项目类型的默认暴露集
pub mod tool_groups;
pub mod model_probe;
// CR-115：平台主代理派发 CLI 子智能体（只启动 CLI，平台 runtime 不执行）
pub mod subagent;
pub(crate) mod codex_child_dispatch;
pub(crate) mod cli_ssh_approval;
#[doc(hidden)]
pub mod child_dispatch_stdio;
pub mod platform_agent;
pub(crate) mod platform_context;
pub(crate) mod platform_turn_lifecycle;
pub mod projects;
pub mod requirement_orchestration;
pub(crate) mod model_route;
pub(crate) mod model_routing;
pub(crate) mod model_routing_gateway;
pub mod image_gen;
pub(crate) mod image_artifacts;
pub mod providers;
// CR-078：概览页日程与待办
pub mod schedule;
// CR-078：概览页全平台 token 用量聚合
pub mod usage_stats;
// CR-078：概览页当前位置天气
pub mod weather;
// CR-059：内置思考等级知识库（由 scripts/gen-think-kb.mjs 生成）
pub mod think_kb;
pub mod sdk;
// CR-093：AI 本地与联网搜索工具（fs_grep/fs_glob/web_search/web_fetch）
pub mod search_tools;
// CR-138：联网搜索增强核心机制（引擎/缓存/失败分类/多源/平台/视频/抓取增强）
pub mod search_web;
pub mod servers;
pub mod shell;
pub mod smoke;
pub mod smoke_seed;
pub mod sync;
pub mod updater;
pub mod window;
