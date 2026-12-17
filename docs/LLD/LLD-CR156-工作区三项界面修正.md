# LLD-CR156：工作区三项界面修正

- 关联需求：[CR-156](../PRD/CR-156-工作区三项界面修正.md)／[STORY-096 AC-14](../Plan/Story/STORY-096-项目管理与需求工作区界面修正.md#验收标准)／[STORY-034 AC-CR156-01](../Plan/Story/STORY-034-编码区正式实现.md#验收标准)／[STORY-035 AC-CR156-01](../Plan/Story/STORY-035-服务器管理正式实现.md#验收标准)／[UI-CR156-v1](../UI/文档/UI-CR156-工作区三项界面修正.md)。
- 本轮授权：用户 2026-12-17 直接提出三项问题并要求更正，当前会话执行。仅改以下三项，不扩到其他 Feature。
- 不适用项：无数据库变更（左栏宽度为会话内 `usePaneWidth` 偏好，窗口打开序号是内存状态）；无新外部依赖、无权限模型变更。

## 1. 设计页左轨图标恢复

**现状／根因**：`src/modules/projects/Workspace.tsx` 的 `DESIGN_SECTIONS` 同时带有 `icon`（未使用）与 `mark`（文／界／案／库），`DesignPane` 左轨 JSX 渲染的是 `<span className="design-rail-mark">{item.mark}</span>`，`projects.css` 的 `.design-rail-mark` 提供字号——与 UI-CR073 原稿（`screens-project.js` DESIGN_TABS 用 `icon(ic)`）不符。

**选定方案**：`DESIGN_SECTIONS` 只保留设计稿同名图标 `fileText／layers／code／database`；左轨按钮改为 `<Icon name={item.icon} size={16} aria-hidden="true" />` 并保留 `<span>{item.label}</span>`；删除失效的 `.design-rail-mark` 规则。不改名称、顺序、点击、选中态。

**实现位置**：`src/modules/projects/Workspace.tsx`（`DESIGN_SECTIONS`、`DesignPane` 左轨）、`src/modules/projects/projects.css`（删除 `.design-rail-mark`）。图标资源沿用 `public/ui/icon-sprite.svg` 的既有 symbol（`fileText`、`layers`、`code`、`database` 均存在）。

## 2. 编码区左栏共享宽度

**现状／根因**：`Workspace.tsx::CodePane` 的 `gitPane` 用 `usePaneWidth(project:<id>, "code-git", default 260)`；`CodeArea` 内部 `treePane` 用 `usePaneWidth(code:<projectId>:<rootUri>, "files", default 351)`。两个控制器相互独立：Git 管理默认 260 ≠ 文件管理 351，且拖宽后切换菜单各自读各自偏好会跳变。

**选定方案**：`CodePane` 提升一个 `leftPane` 控制器：`usePaneWidth(\`code:${project.id}:${project.rootUri}\`, "files", { default: 351, min: 180, max: 480, side: "left", containerRef: rootRef, reserve: 56, minCenter: 320, overlayInset: 56, disabled: !visible })`。键沿用原文件树键，已有手动宽度偏好不丢失。`CodeArea` 新增可选 `leftPane?: PaneWidthController` prop：`treePane = leftPane ?? ownTreePane`（不传的独立用法保持原样）。文件树 `<aside>` 的 `hidden` 改为 `hideTree || !treePane.visible`（共享控制器始终 visible，需要在 Git 菜单时按 hideTree 隐藏），`aria-hidden` 同步。`CodeArea` 与 Git 面板共用同一个 `leftPane` 的 `paneProps`、`ResizeHandle`、键盘/双击 reset；移除 `gitPane` 及 `gitPane.setVisible(true)` 调用。

**影响范围**：仅 `src/modules/projects/Workspace.tsx::CodePane`、`src/modules/editor/index.tsx::CodeArea` 的左侧栏控制器。其他 pane（`server` files/monitor、`design-toc`、`ai` 等）不改。最小宽度/最大宽度保持 180–480。

## 3. 服务器工作台切换页签保持连接

**现状／根因**：`src/modules/servers/Workbench.tsx` 的 `useEffect([reload, visible])` 在 visible 变 false 的 cleanup 中调用 `serverDisconnect(hostId)`，同时 `connectSeq.current += 1`、`connectBusy.current = false`、清 identityProbe/trustChallenge；同一 effect 的 body 在 visible 恢复时把 `autoTried.current = false` 再触发自动 `connect()`。`visible` 在切换窗口页签时变 false（`App.tsx` 的 `windows.map` 用 `visible={routeKey(route) === window.key}`）——于是「切到其他卡片→切回」会断线又自动重连。这与 CR-075 Q-CR075-01「关闭页签即断开；切换页签不断开」相违。

**选定方案**：
1. **切换页签不断开**：从 `[reload, visible]` effect 的 cleanup 中删除 `serverDisconnect`、`connectSeq.current += 1`、`connectBusy.current = false`、`setIdentityProbe(null)`、`setTrustChallenge(null)`，只保留 `loadSeq.current += 1`。`connect()` 的 `current()` 去掉 `visibleRef.current` 条件，使切走时进行中的连接可以继续完成（状态写回隐藏组件无害；切回由 reload 读真实 `serverList`）。
2. **只对「从入口打开工作台」自动试连一次**：`WorkspaceWindow` 新增可选 `openSeq`，`store/app.tsx::openObject` 每次自增并写入对应窗口；`activateWindow`（点击窗口页签切换）不变。`Workbench` 从 `useApp().windows` 找到 `server:<hostId>`：`openSeq` 变化时 `autoTried.current = false`（仅这一处）；同一次打开的 visible 开关不再重置。`openObject` 是服务器列表卡片与部署审批入口唯一路径，因此「打开工作台自动连接」（CR-075）保留；页签切换回来不会自动重连。
3. **断开后由用户重连**：`connPhase` 的 `"idle"` 不再当作「正在连接」（原 `connecting = !connected && connPhase !== "fail"`），改为 `connecting = !connected && connPhase === "connecting"`、`failed = ... === "fail"`、`disconnected = 其余`。新增「未连接」头部文案（无 spinner、class `idle`）和 `.srv-conn-state` 的「未连接／连接已断开，点击「重新连接」继续／重新连接按钮」。按钮复用 `retry()`（`autoTried.current=true; void connect()`）。连接失败仍是「连接失败」＋「重试」。
4. **显式关闭页签仍断开**：`store/app.tsx::closeWindow` 的 `serverDisconnect` 保持不变。`Workbench` 通过 `windows.find(...).open === false` 判 `windowOpen`，`windowOpen` 变 false 的 effect 才取消进行中的连接（`connectSeq.current += 1; connectBusy.current = false; ...`）。重新从列表打开时 `openSeq` 自增 → 可再自动试连一次。

**实现位置**：`src/modules/servers/Workbench.tsx`、`src/store/app.tsx`。无 Rust 接口或持久化改动。

## 4. 验证与交付

- 静态／类型：`npx tsc --noEmit` exit 0；`node scripts/verify-cr156-workbench-ui-fixes.mjs`（源码级断言，见 [REPORT-CR156](../Test/REPORT-CR156-工作区三项界面修正验证.md)）。
- 未验证：真实 Tauri/WebView2、真实 SSH 的连接保持/断开、浏览器像素对照、动态滚动。按项目规则保留未验证，不宣称用户验收。
- 回退：恢复本轮涉及的五个源文件（Workspace.tsx、editor/index.tsx、servers/Workbench.tsx、store/app.tsx、projects.css）即可；无数据迁移。

## 5. 未决与风险

- 既有 `code-git` 键的旧偏好（default 260 时的手动值）不再使用，不迁移；文件树偏好键沿用。这是有限的会话内偏好，不影响功能。
- 在 `visible=false` 期间完成的连接会由 `reload` 在切回时回读 `serverList` 确认；未做真实端到端验证，留待后续。
- `openSeq` 仅内存态，刷新应用后回到 0；首次从列表打开依然经 `openObject` 自增。
