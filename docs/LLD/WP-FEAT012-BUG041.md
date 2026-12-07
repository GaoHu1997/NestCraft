# WP-FEAT012-BUG041 · CLI 会话实时统计

`projectId=AI_Delelovelop`，`featureId=FEAT-012`，基线 `7d338fb`（保留共享工作区已有改动）。2026-12-02 用户回复「授权编码」，范围为 [BUG-041](../PRD/BUG-041-CLI会话运行中统计缺失.md) 的实时统计。采用 [UI-BUG041-v1](../UI/文档/UI-BUG041-CLI会话实时统计.md) 与 [数据链方案](LLD-BUG041-CLI实时统计的数据链.md)。设计先行，原型 18 项通过，工作包仅涵盖 FEAT-012 观测与呈现。各执行器里只接可核实的观测事件。

| 义务 | 边界及验证 |
| --- | --- |
| STORY-022 BUG041-01/02、SC-041-01/02 | `ChatPanel.tsx`、`MessageList.tsx`、`sessionRuntime.ts`、`chat.css`。发送派发立即可见，同源状态、已确认执行身份、耗时和量值。用模拟通道验证派发、失败、子代理结算。 |
| BUG041-03/04、SC-041-03/04 | `src/api/index.ts`、`chat.rs`、`platform_agent.rs`、`chat_stats.rs`，以及聊天实时统计、`StatsBar.tsx`。受理、已知的生成步骤边界和真实工具边界，有来源才计量。以 CLI 夹具和平台截获测试核对。 |
| BUG041-05/06、SC-041-05、UI-SCROLL-001 | [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)；规范 SHA-256 `a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c`，共享原型滚动脚本 `78c43b2fc7badcfb1ad7fd7dc5436879f9f14a357a7f39ca0b32aa511f233fc3`。顶部动态列表、消息区、超高统计详情按 700ms 显隐；统计条不滚动。用同主题、同视口的设计与软件截图检查，动态滚动证据检查静止、悬停、持续、停止、隔离和选区。 |
| 数据与权限 | 复用既有 user 消息 `metaJson` 的统计记录，无表变更、迁移及历史回填。派发能力与权限不变。 |

执行完成说明：新增 `AgentStatsMenu.tsx`、`liveStats.ts`，CLI 子用量事件补在 `subagent.rs`；`stats-bar.css` 只调整实时详情定位。20 项组件、9 项核心 Rust、最终前端构建和 cargo check 通过。完整 Rust 宿主测试启动错误保留，真实 CLI 与部署未验。[正式报告](../Test/REPORT-BUG041-CLI实时统计实现验证.md)。
