# LLD-BUG008：图片预览关闭路径与输入法组合态边界修复

- 关联需求／Story／AC：[BUG-008](../PRD/BUG-008-图片预览浮层无法关闭.md)、[STORY-062](../Plan/Story/STORY-062-会话答复呈现与文件定位.md)、AC-BUG008-01～08（以 BUG-008 §4 为单源）。
- 本次解决的问题：图片预览在输入法组合态下按 Esc／键盘关闭按钮无法关闭，关闭后 React 残留隐藏 dialog，且焦点未回到原图。
- 状态：已实现，技术验证通过，待验收。

## 1. 当前实现与影响范围

| 项 | 事实 |
| --- | --- |
| 组件 | `src/modules/chat/AttachmentImages.tsx` 的 `ImageGallery`，同时服务附件缩略图与正文 Markdown 图片 |
| 原行为 | Esc 由 `onCancel` + React keydown 处理；组合态守卫被错误应用于只读预览 |
| 关闭入口 | 右上关闭按钮、遮罩、浏览器 Esc、右键菜单分层 Esc |
| 焦点来源 | `origin` 为触发缩略按钮或正文 `<img>` |
| 明确不改 | 预览视觉、图片缩放、多图导航、复制／保存菜单、主题、滚动条与其它弹窗 |
| 数据库 | 不适用：仅前端组件状态与焦点 |

## 2. 根因与选定方案

### 根因

1. 组合态守卫本意是保护文字输入法，避免 IME 的 Esc／Enter／方向键被当作应用命令；图片预览是只读模态层，不承接文本输入，不应继承该守卫。
2. `dialog.close()` 的原生关闭事件未同步 React 的 `present` 状态，留下 `open=false` 的隐藏实例。
3. 关闭按钮 click 在组合态被吞掉。
4. 正文 `<img>` 没有可聚焦属性，`focus()` 无法回焦。

### 选定方案

1. **窗口级捕获 Escape**：在 `ImageGallery` 挂载期间注册 `window.addEventListener("keydown", handler, true)`；仅当当前预览 dialog 是最后一个 `dialog[open]` 时处理。菜单打开时先 `setMenu(null)` 并聚焦关闭按钮；否则调用关闭回调。使用 `preventDefault()` 与 `stopImmediatePropagation()` 避免同一按键重复穿透。
2. **去掉只读预览的组合守卫**：`onCancel` 直接 `preventDefault()` 后关闭；关闭按钮 `onClick` 直接关闭。文字输入控件的组合态逻辑保持不变。
3. **同步原生关闭**：dialog 的 `onClose` 在 `!dialog.current?.open` 时调用关闭回调，保证 React 状态与原生 dialog 一致。
4. **回焦**：保留既有 `origin.focus()`；在 `MessageList.tsx` 给正文图片设置 `tabIndex=-1`，只允许程序化回焦，不增加 Tab 停靠点。
5. **分层语义**：菜单存在时 Esc 只关菜单；再次 Esc 关预览。普通点击关闭按钮／遮罩不依赖组合态。

## 3. 核心流程

- 打开：`showModal()` → 初始焦点关闭按钮。
- 菜单：右键／Shift+F10 打开；Esc 先关菜单；关闭按钮或遮罩按既有规则关预览。
- 关闭：关闭回调 → 父组件移除 `ImageGallery` → 卸载清理关闭原生 dialog → 若焦点仍在 dialog/body，则回原 `origin`。
- 组合态：仍可用于文字输入组件；图片预览的 Esc、关闭按钮和遮罩不受其拦截。
- 顶层检查：若其它 dialog 位于预览之上，预览的窗口级 Escape 不抢先关闭。

## 4. UI / 滚动条 / 安全 / 数据库

- UI 基准：[UI-CR034](../UI/文档/UI-CR034-会话答复呈现与文件定位.md) §2.2、§4.2；本次无新增视觉，修复既有设计中的关闭与回焦行为。
- 设计澄清：原“输入组合阶段”约束只适用于文字输入控件；只读图片预览不承接 IME 文本，不把 Esc 作为输入取消。该澄清不改变视觉参数。
- **UI-SCROLL-001**（[规范](../UI/文档/UI-CR049-滚动条按需显示.md)，v1）：本次未新增／修改滚动区域；预览本身不成为滚动容器，沿用既有样式，故不新增滚动显隐场景。
- 安全／权限：无新增 IPC、文件访问或权限；不读取凭证。
- 数据库：不适用。

## 5. 实现文件与验证

| 文件 | 作用 |
| --- | --- |
| `src/modules/chat/AttachmentImages.tsx` | 窗口级 Esc、菜单分层、关闭状态同步、回焦 |
| `src/modules/chat/MessageList.tsx` | 正文图片 `tabIndex=-1`，使回焦可用 |
| `scripts/verify-bug008-lightbox-close.mjs` | 真实 WebView2 关闭与回焦回归 |

验证：

- `node scripts/verify-bug008-lightbox-close.mjs --phase=after`：**8/8**（真实安装版，鼠标关闭、遮罩、普通 Esc、组合态 Esc、组合态键盘关闭、菜单分层、无残留、回焦）。
- `node scripts/verify-bug007-real-app.mjs`：真实目标会话图片加载 5/5（同批修复的组合回归）。
- `npm run build` 与 `tauri build --no-bundle --ci`：exit 0。

## 6. §7.2.1 工作包义务清单

| 编号 | 义务 | 源与版本 | 实现／验证 |
| --- | --- | --- | --- |
| OB-BUG008-01 | 鼠标关闭按钮、遮罩关闭 | BUG-008 §4 AC-01/02 | 真实 WebView2 8/8 |
| OB-BUG008-02 | 普通／组合态 Esc 关闭 | BUG-008 §4 AC-03 | 真实 WebView2 8/8 |
| OB-BUG008-03 | 组合态键盘关闭按钮不被吞 | BUG-008 §4 AC-04 | 真实 WebView2 8/8 |
| OB-BUG008-04 | 菜单分层 Esc，不穿透 | BUG-008 §4 AC-05 | 真实 WebView2 8/8 |
| OB-BUG008-05 | 关闭后回原图／缩略按钮 | BUG-008 §4 AC-06 | `tabIndex=-1`；8/8 回焦断言 |
| OB-BUG008-06 | 多轮重开、无隐藏 dialog | BUG-008 §4 AC-07 | 每轮 `present=false, count=0` |
| OB-BUG008-07 | 视觉、图片与菜单零回归 | BUG-008 §4 AC-08 | 不改样式；既有组件路径复用 |
| OB-BUG008-08 | UI-CR034 设计澄清与登记 | AGENTS §6.3.1 | 只读预览不适用文字输入组合守卫；记录于 UI-CR034 |
| OB-BUG008-09 | UI-SCROLL-001 适用性登记 | UI-CR049-v1 | 不适用：未新增／修改滚动容器 |
| OB-BUG008-10 | 用户目视验收 | BUG-008 §4 AC-08 | **未完成，保持待验收** |
| OB-BUG008-11 | DB 结论 | AGENTS §6.3 | 不适用，无数据变化 |

## 7. 回退与风险

- 回退：移除窗口级 keydown 监听、恢复关闭按钮组合守卫与 `onCancel` 旧逻辑、移除图片 `tabIndex=-1`；不影响持久化数据。
- 风险：合成 `CompositionEvent` 不能完全替代系统输入法；真实 IME 与物理键盘仍需用户最终确认。若未来预览层加入文字编辑能力，必须重新评估 Esc 语义，不能直接复用只读规则。
- 未验证：系统级 IME 组合、系统级物理键盘、用户目视关闭按钮位置与视觉一致性。
