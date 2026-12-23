# WP-CR178：FEAT-026 记忆与授权隔离

- 执行范围：NestCraft／FEAT-026／[STORY-105](../Plan/Story/STORY-105-记忆抽取与合并服务.md#cr-178)、STORY-107；2026-12-21 用户「授权编码」及通用范围纠正。工作区有既有未提交差异，增量补丁，不替换文件、不发布。
- 允许的实现：`memory.rs`（抽取、画像、测试）、`memory_tools.rs`（AI 读取/保存提示与来源）、`platform_context_runtime.rs`、`platform_agent.rs`（生效边界、实际派发门禁）。不修改 UI、依赖、生产库或部署。无 UI 及滚动区域改动，`UI-SCROLL-001` 不适用。
- 数据：复用 [DB-FEAT-026](../DB/DB-FEAT-026-个人记忆数据设计.md)；不迁移，自动画像不把未核实的历史运行偏好当常驻指令。所有记忆读取通路标为历史参考。在不确定时，只保留会话级记录；用户所有者手动升层保持有效。
- 派发：宿主在受理前从当前原文冻结显式委派意图，在模型调用的共同执行前置点（审批、日志索赔及启动前）阻止未授权 `subagent`/`send_message`；观察工具不受影响。保留 CR-176 可选执行器目录及现行权限。若自然语言不够清晰，不擅自启动。非代理操作仍由已有授权和审批控制，不新增基于关键词的全类型拦截。
- 验证：合成一次性请求、项目长期偏好、遗留污染画像、中文/英文委派及拒绝；同一测试矩阵覆盖普通任务、只读调查、单次部署意图的非执行示例和生图。单元与运行时测试不调用供应商。回退为常规源码回退，无 DB 回退需要。

## 实现结果（2026-12-21）

- 已实现：`platform_agent.rs` 的 `explicit_delegation_requested` 与 `run_subagent_tool` 门禁；`PLATFORM_SYSTEM_PROMPT` 记忆优先级/委派边界/生图回显；`platform_context_runtime.rs` 画像参考文案；`memory.rs` 注入前缀与 `one_off_execution_detail` 抽取降级；`memory_tools.rs` 读取 `referenceOnly` 标记与 CR-180 开关限制。
- 已通过：`cargo check --lib` exit 0；`tsc --noEmit`、`npm run build` exit 0；设计脚本 25/25；软件组件 10/10；图片解析 7/7。
- 未执行：Rust 单测（测试二进制 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，本机既有环境问题）；真实桌面会话 `user-82cd9b974b504665af3a137a9d710f71` 复跑；便携版替换与用户验收。
- 证据：[REPORT-CR178](../Test/REPORT-CR178-记忆参考化与图片回显验证.md)。
