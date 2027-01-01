//! 命令模块汇总与注册。

pub mod ai_tools;
pub mod capabilities;
pub mod database;
// CR-216：数据库设计模型（一表一模型）持久化与只读查询，不写项目 docs/DB 文件。
pub mod chat;
pub mod chat_binding;
pub mod chat_checkpoints;
pub(crate) mod chat_recovery;
pub(crate) mod chat_worktree;
pub(crate) mod cli_retry;
pub mod demo_seed;
pub mod design_model;
pub mod dispatch;
pub mod examples_seed;
pub mod execution;
pub(crate) mod execution_artifact_publications;
pub mod execution_evidence_host;
pub mod execution_verification;
pub(crate) mod executor_capabilities;
pub(crate) mod external_chat;
pub mod global_search;
pub(crate) mod grok;
pub mod orchestration;
// CR-099：模拟客户端身份（仅客户端身份头，不触碰凭证）
pub mod client_identity;
pub mod fs;
// CR-195：AI 工作台侧栏文件管理只读文件命令（有界目录列举与只读预览）
pub mod general;
pub mod gitcmd;
pub mod gitconfig;
pub mod kb_index;
pub mod knowledge;
pub mod workbench_files;
// CR-160：编码区通用静态只读 LSP 宿主与 6 大语言分析插件
pub mod lsp;
// CR-092：个人记忆层（数据访问 / 业务 / 工具与命令）
pub mod memory;
pub mod memory_store;
pub mod memory_tools;
// CR-095：工具分组与按项目类型的默认暴露集
pub mod model_probe;
pub mod tool_groups;
// CR-115：平台主代理派发 CLI 子智能体（只启动 CLI，平台 runtime 不执行）
#[doc(hidden)]
pub mod child_dispatch_stdio;
pub(crate) mod cli_ssh_approval;
pub(crate) mod codex_child_dispatch;
pub(crate) mod image_artifacts;
pub mod image_gen;
pub(crate) mod model_route;
pub(crate) mod model_routing;
pub(crate) mod model_routing_gateway;
pub mod platform_agent;
pub(crate) mod platform_context;
pub(crate) mod platform_turn_lifecycle;
pub mod projects;
pub mod providers;
pub mod requirement_orchestration;
pub mod subagent;
// CR-078：概览页日程与待办
pub mod schedule;
// CR-078：概览页全平台 token 用量聚合
pub mod usage_stats;
// CR-078：概览页当前位置天气
pub mod weather;
// CR-059：内置思考等级知识库（由 scripts/gen-think-kb.mjs 生成）
pub mod sdk;
pub mod think_kb;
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
