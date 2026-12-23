# WP-CR180-FEAT026：会话记忆总开关工作包

- Feature：FEAT-026 个人记忆层（唯一 featureId）
- Story／AC：STORY-241 AC-STORY-241-01～07
- 工作层级与授权：用户 2026-12-21 明确授权新增开关并正式编码；2026-12-22 明确修正关闭语义为停止所有 scope 的 AI 记忆读取、写入与积累，并要求左侧只显示「记忆」。
- 有效设计：`docs/UI/memory-inject-cr180/index.html`（UI-CR180-v2）；说明 `docs/UI/文档/UI-CR180-会话记忆注入开关.md`。
- 允许修改文件：`src-tauri/src/commands/memory_tools.rs`、`src-tauri/src/commands/memory.rs`、`src/modules/settings/SettingsGeneral.tsx`、`src/modules/settings/general.css`、`src/modules/chat/SessionMemoryMenu.tsx`、对应定向测试/验证脚本与本工作包关联文档。
- 不包含：记忆抽取算法、DB 结构、删除既有记忆、知识库 Owner 记忆页改版、CR-178 宿主派发门禁。

## 强制义务

- 默认开启；键缺失视为开启；保存布尔字符串。
- 关闭后所有 scope 的 AI 记忆读取、注入、写入和自动抽取均停止；session 不例外。
- 抽取起始检查 `memory.extract.enabled` + 总开关；进入落库 transaction 前再次检查总开关，提交前关闭则舍弃结果。
- AI tools 关闭检查优先于个人库访问、scope 解析和记忆查询；读类只返回无内容/无计数 disabled，写类拒绝所有 scope。
- 记忆浮层关闭后不加载内容/计数；所有 tabs、快捷新增、迁移、删除、清空、手动提炼禁用或隐藏。
- Owner 显式进入记忆管理页可手动查看/维护已有数据；关闭不删除记忆。
- UI-SCROLL-001：采用 UI-CR049-v1。设置正文沿用 `.set-scroll`，浮层按需滚动，不新增滚动容器；验证原型和实现容器适用的显隐行为。

## 验证

- 设计脚本：`node scripts/verify-cr180-design.mjs`，浅/深主题、设置开关、关闭态浮层、原型滚动状态。
- 软件：`node scripts/verify-cr180-software.mjs` 应覆盖 `SettingsGeneral` 与 `SessionMemoryMenu` 关闭不加载/禁操作；`tsc --noEmit`、`npm run build`。
- Rust：`cargo check --lib`、CR-180 记忆工具/抽取定向测试；若测试 runner 启动失败记录真实错误与编译结果，不宣称运行通过。
- 视觉：真实组件同视口浅深与 UI-CR180-v2 对照；真实桌面未操作时标未验证。

## 回退

改动集中且无数据迁移；回退代码不改写 `memory_item`/`memory_profile` 数据。恢复运行环境前需考虑旧代码可能再次允许 AI scope 读写/抽取。
