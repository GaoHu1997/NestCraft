---
id: FEAT-026
type: feature
title: "个人记忆层"
parent: EPIC-009
---

# FEAT-026：个人记忆层

> CR-092（2026-11-25）：新建本 Feature，子项 STORY-104～109，实现「默认个人记忆库 + 对话沉淀 + 画像注入 + 记忆工具 + 记忆管理界面」。**开发中**（正式编码授权）。D1 内置独立记忆库、D2 会话结束抽取+手动兜底、D3 平台当前模型、D4 全局个人为主、D5 默认开启注入，均采用 [RESEARCH-008](../../调研/RESEARCH-008-个人记忆层与默认个人知识库方案建议.md) 推荐。见[需求](../../PRD/CR-092-个人记忆层与默认记忆库.md)／[方案](../../LLD/LLD-FEAT-026-个人记忆层实现.md)／[数据](../../DB/DB-FEAT-026-个人记忆数据设计.md)。

- 类型：Feature
- 所属 Epic：[EPIC-009 个人记忆与助手成长](../Epic/EPIC-009-个人记忆与助手成长.md)
- 目标用户与价值：AI 在长期使用中自动记住用户的事实、偏好、目标与决策，逐渐形成画像，从而"越来越懂我"，全程本地且用户可控。
- 范围与边界：内置「个人记忆库」（`sourceKind='personal-memory'`，目录 `data/knowledge/memory/`）；`memory_item`/`memory_profile` 派生表；抽取→合并→落盘管道；会话结束后台抽取 + 手动沉淀；新会话注入画像摘要与相关记忆；`memory_search/save/list/forget/profile_get` 5 个工具；记忆管理界面。不含云端 embedding、独立向量库、多租户。
- 负责人：主代理。优先级 P0（P1 界面随本批一并交付）。
- 当前状态：待验收（技术验证通过：`cargo check --all-targets` exit 0、`cargo test --lib` 607/0、`npm run build` exit 0；平台与 CLI 会话自动抽取均已接线，CLI 自动注入、真实 Tauri 端到端、设计稿视觉对照未完成。见 [REPORT-FEAT-026](../../Test/REPORT-FEAT-026-个人记忆层验证.md)）。
- 整体验收：见 [PRD-CR092](../../PRD/CR-092-个人记忆层与默认记忆库.md) 的 AC；关闭记忆注入/删除记忆后系统行为回到现状。

## 子项

- [STORY-104 记忆数据层与迁移](../Story/STORY-104-记忆数据层与迁移.md)：`memory_item`/`memory_profile` 表、迁移、store CRUD。
- [STORY-105 记忆抽取与合并服务](../Story/STORY-105-记忆抽取与合并服务.md)：LLM 抽取、Mem0 式合并、画像聚合。
- [STORY-106 记忆工具](../Story/STORY-106-记忆工具.md)：5 个 `memory_*` 工具注册进 `workbench_tools`，授权/预算/审计。
- [STORY-107 会话记忆注入](../Story/STORY-107-会话记忆注入.md)：新会话注入画像摘要 + 相关记忆 TopK。
- [STORY-108 会话结束后台抽取任务](../Story/STORY-108-会话结束后台抽取任务.md)：异步抽取 job + 手动"沉淀本会话"。
- [STORY-109 记忆管理界面](../Story/STORY-109-记忆管理界面.md)：记忆库页签、列表/画像/编辑/删除/搜索。

## 关联与证据

- [PRD-CR092](../../PRD/CR-092-个人记忆层与默认记忆库.md)／[LLD-FEAT-026](../../LLD/LLD-FEAT-026-个人记忆层实现.md)／[DB-FEAT-026](../../DB/DB-FEAT-026-个人记忆数据设计.md)／[UI](../../UI/文档/UI-FEAT-026-记忆管理界面.md)／[方案调研](../../调研/RESEARCH-008-个人记忆层与默认个人知识库方案建议.md)。

## MEM-FIX-001 现行增量

2026-11-26 用户要求个人通用、项目隔离、个人记忆进知识库。原报告错误地把编译与既有单测当作完整记忆闭环，现修复以[方案](../../LLD/LLD-FEAT-026-记忆范围与落盘修复.md)及[新验证](../../Test/REPORT-MEMFIX001-记忆范围与落盘修复.md)为准；旧project记录不自动提升个人。真实正在运行的便携exe未更新，不宣称本机该历史会话已保存成功。

2026-12-02 [STORY-108／AC-04](../Story/STORY-108-会话结束后台抽取任务.md#未完成轮次抽取防回流2026-12-02) 补充已知未完成轮次的隔离：共用抽取入口在限额前排除这些用户消息和部分回复。只读现有状态，不重新分类或删除既有记忆。该增量的正式 Rust 测试与真实模型抽取证据分开登记。

## CR-167：AI 会话三层记忆架构与知识库去污优化（2026-12-18）

2026-12-18 用户提出区分「会话临时记忆（`session:<id>`）」「项目长期记忆（`project:<id>`）」与「全局个人记忆（`global`）」并优化界面，明确「授权你先编码在落文档，可以借鉴github优秀项目」。现已完成前后端正式实现、定向单测与文档闭环（状态：**待验收**）：

- **三层分流与防污硬门禁**：仅 `global`（高重要度 `importance≥3` 且 `trust='own'`）同步至「个人记忆」知识库 Markdown；低重要度或 `external` 条目及无绑定项目会话的任务记忆自动降级至 `session:<id>`；会话删除联动物理清理 `session:<id>`。
- **工具与跨层流转**：5 个 `memory_*` 工具扩展 `session | project | personal` 枚举，新增 Owner UI 命令 `memory_create_item`、`memory_move_item_scope`、`memory_clear_session`、`memory_tier_overview`。
- **双入口界面（UI-FEAT-026-v3）**：知识库「记忆」页升级为三层记忆治理中心（三列层级切换卡、项目/会话目标选择器、新增弹窗、一键提炼到项目/升为个人/降级移出知识库、画像摘要编辑）；AI 会话顶栏新增 `SessionMemoryMenu` 三层记忆快捷浮层与临时记忆角标。
- 详见 [CR-167](../../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md) ／ [LLD-CR167](../../LLD/LLD-CR167-AI会话三层记忆架构与界面治理方案.md) ／ [UI-FEAT-026-v3](../../UI/文档/UI-FEAT-026-记忆管理界面.md#cr-167--ui-feat-026-v3三层记忆治理中心与会话记忆浮层2026-12-18) ／ [REPORT-CR167](../../Test/REPORT-CR167-AI会话三层记忆架构与界面优化验证.md)。

## CR-180：会话记忆总开关（2026-12-21～22）

用户要求「在设置，会话中加一个记忆开关，默认开启，关闭后不再有项目/全局记忆」。归属本 Feature，子项 [STORY-241](../Story/STORY-241-会话记忆注入开关.md)；设置壳由 FEAT-013 承载。

- 设置 → 通用 → 会话与行为新增左侧「记忆」总开关，默认开，键 `memory.inject.enabled`；右侧开关旁仅显示一次开启/关闭状态。
- 关闭后停止所有 scope 的 AI 记忆读取、注入、写入与自动抽取（包括 session）；已有数据保留，Owner 在记忆管理页手动查看/维护不受影响。
- 设计：[UI-CR180-v2](../../UI/文档/UI-CR180-会话记忆注入开关.md)；方案：[LLD-CR180](../../LLD/LLD-CR180-会话记忆注入开关实现方案.md)；工作包：[WP-CR180](../../LLD/WP-CR180-FEAT026-会话记忆注入开关工作包.md)。
- 验证：[REPORT-CR180](../../Test/REPORT-CR180-记忆总开关语义修正验证.md)；原型 26/26、软件组件 15/15、子代理此前 `cargo check --lib` 一次通过；本代理复跑受 crates.io 超时、离线解析后既有 `database.rs` trait 导入错误阻断。Rust 测试 runner `0xC0000139` 未能启动，TypeScript/Vite 因既有 `src/App.tsx` 与缺失模块错误受阻。状态：实现中，正式桌面及用户验收待执行。
