# LLD-CR180：会话记忆总开关实现方案

- 关联需求：CR-180／STORY-241 AC-STORY-241-01～07。设计基线：[UI-CR180-v2](../UI/文档/UI-CR180-会话记忆注入开关.md)；记忆优先级见 LLD-CR178，图片预览见 UI-CR179。
- 数据设计：复用现有 `setting_default` / `memory.inject.enabled` 与记忆表，无数据库结构变更或迁移；缺少该设置时按开启。

## 1. 当前实现与问题

- `memory.inject.enabled` 已控制系统注入，缺省视为开启；画像行与 `build_memory_context_for_session` 已受 `injection_enabled_for_session` 门禁。
- AI tools 旧逻辑仅屏蔽项目/全局，仍可读取/写入会话 scope；个人记忆库停用检查在关闭判断之前。
- `run_extraction_for_session` 仅检查独立的 `memory.extract.enabled`，关闭记忆总开关仍会积累新条目。
- 聊天记忆浮层关闭时仍读取计数与会话内容，并提供新增、迁移、删除、清空、手动提炼操作。

## 2. 实现方案

1. **总开关判定**：保留 `memory.inject.enabled` 作为兼容键，缺省为开。通过可信会话/project scope 使用 `injection_enabled_for_session`；无会话时用 `injection_enabled`。现有 session/project 局部关闭设置同样影响适用范围。
2. **AI 工具先行门禁**：`run_tool` 在访问个人库、解析模型给定 scope、读取记忆或计数之前检查总开关。关闭时，`memory_search`／`memory_list`／`profile_get` 对所有 scope 返回不泄露内容/计数的空 disabled 结果（`disabled:true`、`reason:"MEMORY_DISABLED"`、`referenceOnly:true`）；`memory_save`／`memory_forget` 均返回 `MEMORY_DISABLED`，覆盖 session/project/global。个人库停用、参数或权限错误不得提前读取/泄露内容。
3. **记忆抽取双门禁**：后台抽取启动前同时检查 `memory.extract.enabled` 与适用的 `memory.inject.enabled`；保留两个设置彼此独立的含义，只有均开启才允许抽取。模型返回后，在写入 transaction 前持 DB 锁再次检查注入总开关，若期间关闭则丢弃未提交结果。自动触发的所有调用点复用中央入口门禁。
4. **Owner 记忆管理**：总开关只控制 AI 使用及积累，不删除数据，不影响用户显式进入 Owner 记忆管理页面手动查看/新增/编辑/删除已有数据。
5. **设置 UI**：`SettingsGeneral` 加载缺省 `true`，保存 `memory.inject.enabled=true|false`。左侧只写「记忆」，右侧开关旁唯一文字「开启／关闭」，删除冗余 badge 样式。关闭说明为「AI 不读取、不注入、不保存，也不自动提炼任何层级；已有记录保留，可由你在记忆管理中手动查看或维护」。
6. **聊天浮层**：设置尚未读取时不加载记忆数据/计数；关闭时清空已有组件 state、所有层级 tab disabled、scope 为空，并停止列表、快捷新增、scope 迁移、删除、清空及手动提炼请求；显示关闭说明与 Owner 手动管理提示。后端门禁仍是最终安全边界。

## 3. 接口、安全与兼容

- 无 API/IPC/schema 或 DB 变更；复用当前 memory tool 返回 envelope 与 `referenceOnly` 约定。
- 模型参数不能绕过 trusted ctx；关闭判断早于库可用性和 scope 解析。
- 已有记忆不变；重新开启后恢复原读取/写入/注入/自动抽取能力。未提交的长时抽取结果在提交前丢弃。
- `memory.extract.enabled` 继续独立生效；关闭它仅停自动抽取，不等同关闭工具/注入总开关。

## 4. 验证计划与 UI-SCROLL-001

- UI 先行：UI-CR180-v2 可查看原型、浅深主题与开关/关闭态设计脚本；再按该稿实现。软件侧用隔离真实组件 harness 测设置和 SessionMemoryMenu。
- Rust：覆盖缺省开、明确关、所有 scope 读/写禁用、数据/计数不泄露、Owner 手动路径不受影响、两开关组合、抽取提交前关闭、重新开启恢复；执行 `cargo check --lib` 与目标单测并如实记录 runner 状态。
- 前端：`tsc --noEmit`、`npm run build` 与 `verify-cr180-software.mjs`；同视口浅深截图对照设计。未运行真实桌面时保留未验证结论。
- **UI-SCROLL-001**：必读 [UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)。设置正文沿用 `.set-scroll`；关闭浮层不增加滚动容器。设计脚本实测原型设置正文初始隐藏/滚动显示/停止 700ms 隐藏；软件验证需检查设置正文与可滚动浮层按项目动态滚动条规则表现，真实 WebView2 范围另行标记。

## 5. 授权依据与变更

- 用户 2026-12-21 明确授权新增开关与正式编码。
- 2026-12-22 用户反馈将关闭语义明确扩展为停止所有 AI scope 的读取、写入与记忆积累，并要求左侧标题只显示「记忆」。该反馈作为 CR-180 的范围修正和本次实现授权依据；不改变 Owner 手动管理既有记录的能力。
