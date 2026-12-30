# WP-CR229-FEAT031：逆向质量合同运行接线工作包

- 日期：2026-12-30；执行身份：FEAT-031／STORY-170；状态：开发中。
- 授权：用户本轮先明确「授权编码」，再对主代理提出的「两个独立子代理上下文分别实现，再由当前会话集成验证」答复「允许」。此上下文仅实现 FEAT-031 接线，不承接 FEAT-005 合同实现。
- 范围：新默认 reverse@9、扫描／事实取证／全局规范化／结果汇总的版本化运行接线；reverse@8及更早原合同兼容；三层评分继续非阻断。
- 允许文件：`src/modules/orchestration/templates.ts`、`types.ts`；`src-tauri/src/commands/orchestration/runtime.rs`、`reverse_facts.rs`、`reverse_default.rs`、`types.rs`、`flow.rs`、`mod.rs` 和确有必要的模板种子／识别、对应测试；`scripts/verify-cr229-template.mjs`、本工作包、本域验证报告及 STORY-170／FEAT-031 本轮增量。其他代理拥有 FEAT-005 合同及独立文档／汇总渲染，不覆盖其改动。
- 方案单源：[LLD-CR229](LLD-CR229-逆向模板覆盖聚合与编号方案.md)；需求：[CR-229](../PRD/CR-229-逆向模板行为补漏语义聚合与分级编号.md)。跨域API需与FEAT-005代理核定，冻结后记录。

## 计划与义务

1. 已完成：复核版本门，v9继承v6执行族并使用显式质量marker。
2. 已完成：固定动作／规范化接口和生产消费。
3. 已完成：默认模板、冻结事实、实际候选校验与汇总落盘接线。
4. 已完成：模板新旧21项、正式事实模块隔离11项、最终Rust库及测试编译检查；TypeScript整体被并行CR228大小写问题阻断。
5. 已完成：记录验证／限制；待主协调集成可视检查、真实桌面／模型及用户验收。

当前工具表未提供 `update_plan`；在此维护可检查计划，不伪造工具调用。

## 恢复执行补充（主协调写入）

2026-12-30：继承完整父上下文的 FEAT031 恢复代理已成功读取本工作包；正式接手接线与检查。此前空消息代理未执行。当前计划先核对现场已有 v9 修改，再完成运行路径及定向测试；不覆盖 FEAT005。

接线进行中：已加入 `reverse_facts::prepare_v9`（原始模型frozen_facts用`actionDispositions[].factIndexes`，宿主转成capabilityIds，要求逐动作完整且动作证据在fact内）；分组重排同步动作引用；runtime已实际调用synthesize_candidate_v9/validate_candidate_v9。后端新入口使用quality_template，旧six_step_template保留v4历史构造；前端默认9。run.rs已将登记回执requirementSummary落盘到受管`.nestcraft/orchestration-runs/<run>/summaries/requirements-<attempt>.md`并回读，回执含requirementSummaryArtifact。无新summary模型节点。主crate check已启动但等build目录锁（本代理cargo进程可能为46088），tsc并行进行中；请其他执行上下文不要再开主crate cargo。

中途验证：第一轮 `cargo check --lib --tests --offline` exit0（3m03，含既有警告）；新增动作／版本门／汇总落盘测试后第二轮检查执行中，日志`docs/Test/cr229-feat031-cargo-check.log`。模板脚本CR229 6/6、CR221历史v8 8/8、CR208历史v7 7/7均通过。`npx tsc --noEmit` exit1：并行CR228现有`Deliverables.tsx`与`deliverables.ts`大小写解析冲突、RunNodePopover/RunView props不一致；不是本包模板改动，不擅自修复。将再次检查确认并记录真实结果。

第二轮cargo tests检查被并行新增`template_tests.rs:441`非法Rust转义`\u0000`阻断（应为Rust花括号格式，但本代理不改他人CR228测试），本包正式库另行检查。主协调可通知CR228责任方修复；不将此失败记为本包测试通过。

最终检查（接线已具备）：责任方已修正转义，`cargo check --lib --tests --offline`最终exit0（1m41，`cr229-feat031-cargo-check-final.log`）；新加本域Rust单测已编译，未执行完整crate测试二进制。正式reverse_facts模块独立rustc运行夹具11/11通过，含同surface查询/新建/修改、遗漏写动作拒绝、动作映射/证据、越界/重复引用、组合重排、同名不同权限独立ID、失败组保留3动作、空facet和缺动作矩阵拒绝。模型事实的规则/状态边界进入v9能力身份，防跨组先合并导致后续无从判别。runtime二次collect_shard按v6执行族选择collect_shard_v6，避免空facet在外层再次误走严格旧门。

`npx tsc --noEmit`最终仍exit2：CR228 `Deliverables.tsx`/`deliverables.ts`仅大小写差异导致TS1149，完整输出`cr229-feat031-tsc.log`，本包不改这些文件；本包templates/types被esbuild及模板回归实际加载通过。FEAT005的模块为reverse_synthesis path子模块，mod.rs无需单独注册reverse_quality。所有新增汇总文件只进本run受管目录，绝不覆盖项目人工`docs/需求汇总.md`。旧用户通过模板管理新建「逆向」模板获得v9；已有用户模板、任务、运行不自动迁移，也不复活删除模板。

交付检查：在最后一次runtime二次分片门修改后，重跑`cargo check --lib --tests --offline`再次exit0（25.33秒，final日志已更新）；模板三套仍21/21通过，限定本包`git diff --check`通过。新增测试及文档已写入，不提交。FEAT031实施停止，可由主协调只读审查；新增Rust库单测未实跑，runtime完整自动登记链及汇总文件打开仍不能据编译宣称通过。

此文件即 FEAT031 恢复代理的完整任务入口，消息正文可能被平台丢弃；读取后请立即在本节记录接手时间和进度，再完成上述授权范围内代码，不等待聊天中重复授权。你不是唯一编辑者，不回退现存工作。禁止真实模型、真实数据库、打包、提交或发布。

- FEAT005 正在实现 `reverse_synthesis::synthesize_candidate_v9(inventory, shards, snapshots)`、`validate_candidate_v9(candidate, inventory, shards, snapshots)`；`render_registered_summary` 已由其接到 `reverse_reconcile_store` 的 `requirementSummary` 回执。直接阅读同目录实现确认签名，发现冲突写本工作包，不覆盖对方文件。
- v9 inventory 的每个 surface 包含非空 `actions`；action 字段为 `id,businessObject,action,outcome,evidenceRefs,entryRefs,sideEffects`；事实分片 capability 包含 `actionIds`，分片包含逐动作完整 `actionDispositions`（`actionId,status,capabilityIds,reason`，非covered必有reason）。提示、生产和消费必须同时接入，不能只追加提示词。
- `runtime.rs` 中扫描、冻结取证、候选构树、校验、无事实、登记回执到输出都要走 v9；已有 `uses_reverse_v6_contract` 继承v9，且质量合同只按v9 marker启用。`reverse_facts.rs` 是未跟踪还是已存在请按现场核实，其接线同属你负责。
- 汇总字符串必须真正落盘并由回执/工件可找到；仅返回JSON字段并不等于可阅读文件。模板最终汇总节点应消费宿主生成的 `requirementSummary`，不让模型重新自由编写编号。
- 默认9与历史8测试都要跑；`scripts/verify-cr221-template.mjs` 原把默认8写死，应显式8做历史回归。不得自动覆盖已保存/已编辑的用户模板或复活被删除模板；最终文档写清旧用户用模板管理新建逆向模板获取v9。
- 你负责主crate `cargo check --lib --tests`、`npx tsc --noEmit`、模板回归（不运行发布构建）。检查新增文件并补定向运行测试，若环境不支持运行则写原始失败；FEAT005用独立纯Rust harness避免cargo争锁。
- 最终更新 `REPORT-CR229-FEAT031.md`、本工作包、STORY170/FEAT031的CR229增量，列真实命令/结果/未验证；至少中途一次把进度、API接线和结果写本文件，主协调以文件读结果。

| 义务 | 设计／版本 | 验证方式 |
| --- | --- | --- |
| WP031-01 | CR-229／AC-STORY-142-CR229-01～05、09 | v9逐动作事实与FEAT-005合同接线，缺动作／占位／错误合并负例，v8不受影响 |
| WP031-02 | reverse@9，继承v6执行族及v8评分v2 | 前后端默认、扫描／冻结事实／对账／读视图版本门；BUG-081类漏门回归 |
| WP031-03 | UI-CR229-v1，原型SHA-256 `DA197462F8B6388F3BAF25E549607C51E4C15C23391CC134C6267918F99AA6A4` | 本域只传递规范化／摘要，不修改阅读器、导图或滚动容器；汇总渲染由FEAT-005负责 |
| UI-SCROLL-001 | UI-CR049-v1，700ms，规范SHA-256 `A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C` | 本域不增加／改变UI容器或样式，沿用既有；不据此宣称正式软件动态视觉通过 |
| WP031-04 | DB复用现有运行工件与实体结构 | 无Schema／迁移，不读写用户真实DB；合成／临时夹具验证 |
| WP031-05 | 用户限制与工作区保护 | 不真实模型、不构建发布产物、不提交／推送／替换便携版；测试／类型检查不代表全仓语义找全 |
