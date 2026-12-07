# LLD-CR132：编码区页签菜单与顶部精简实现方案

- 关联需求：[PRD-CR-132](../PRD/CR-132-编码区页签菜单与顶部精简.md)；Story：[STORY-140](../Plan/Story/STORY-140-编码区页签操作菜单与顶部精简.md)；AC：STORY-140-01～07。
- 设计基准：[UI-CR132-v1](../UI/文档/UI-CR132-编码区页签菜单与顶部精简.md)，唯一入口 `docs/UI/仿真原型UI.html?design=code-review-cr132`。
- 当前状态：用户 2026-12-02 20:12「授权编码」后已实现，验证中。下文保留初始方案，实际落地差异以末节为准。

## 1. 当前实现与受影响模块

| 模块 | 现状 | 本 CR 影响 |
| --- | --- | --- |
| `src/modules/editor/index.tsx` | `cda-tab-tools` 渲染保存状态文字、保存失败重试和「编辑器更多操作」按钮；页签下渲染 `Breadcrumbs`；`closeTab` 单页签脏确认；`removeTab` 维护活动页签回落；`saveError` 错误条只有文字 | 删除保存状态与「⋯」；删除 `Breadcrumbs` 渲染；新增页签菜单状态与批量关闭确认；错误条补「重试」按钮；新增批量关闭处理 |
| `src/modules/editor/EditorTabs.tsx` | 页签渲染、拖拽排序、预览态、溢出更多；无右键菜单 | 新增页签 `onContextMenu` 与 Shift+F10／菜单键打开、菜单渲染与键盘、点击外部关闭；暴露关闭请求回调 |
| `src/modules/editor/FileContextMenu.tsx` | 已有通用右键菜单（贴边夹紧、↑↓ Home End Enter Esc、点击外部关闭、内部滚动 + UI-SCROLL-001 的 `ft-scrolling` 700ms） | 直接复用，不新增第二套菜单组件 |
| `src/modules/editor/CodeArea.css` | `.cda-tab-tools`、`.cda-save-state`、`.cda-mode-bar`、`.cda-reading-note`、`.cda-perf-notice` 等 | 调整页签工具区（只保留树开关）、删除保存状态样式引用；错误条内按钮样式；页签菜单复用 `ft-menu` 样式 |
| `src/modules/editor/Breadcrumbs` 相关（`navigation/Breadcrumbs.tsx`、`navText/navIndex`） | 顶部面包屑展示 | 停止渲染，保留组件文件与 Ctrl 导航实现；不删除导航能力 |

不改：`FileTree.tsx`、文件读写命令、保存队列、符号索引／Ctrl+点击／导航历史、Markdown 模式、只读窗口。

## 2. 选定方案与接口契约

### 2.1 页签菜单状态与渲染

在 `EditorTabs` 内新增菜单状态，避免父组件重复管理弹层定位：

```ts
// EditorTabs props 新增
onCloseCurrent(path: string): void;
onCloseBatch(kind: "others" | "left" | "right" | "all" | "unmodified", path: string): void;
onTogglePreview?(path: string): void;   // 窗口预览（大文件只读窗口）入口
onDiscard(path: string): void;          // 取消修改
onShowTree(): void;                     // 显示文件树
treeVisible: boolean;                   // 控制“显示文件树”是否显示
canPreview(path: string): boolean;      // 预览入口可用性
isPreviewing(path: string): boolean;    // “返回编辑”文案
```

- 右键页签：`event.preventDefault()`；`setTabMenu({ path, x: event.clientX, y: event.clientY })`；不改变当前活动页签。
- Shift+F10／ContextMenu 键：以页签矩形右下角为锚点打开同一菜单。
- 菜单条目由 `EditorTabs` 根据 `tabs`、当前右键页签索引、`treeVisible`、`canPreview` 计算；菜单项使用 `FileContextMenu` 的 `ContextMenuEntry`。
- `onSelect` 执行后关闭菜单并把焦点还给触发页签（`requestAnimationFrame(() => tabEl.focus())`）；点击外部／Esc 仅关闭菜单。

菜单条目固定顺序（与 PRD §2.2 一致）：

```
关闭
关闭其他        disabled: tabs.length < 2
关闭左侧        disabled: index <= 0
关闭右侧        disabled: index >= tabs.length - 1
关闭全部
关闭未修改      disabled: !tabs.some(t => !t.dirty)
────────
窗口预览／返回编辑  disabled: !canPreview
取消修改        disabled: !tabs[index].dirty
────────
显示文件树      disabled/hidden: treeVisible
```

> 实现时「显示文件树」仅在树隐藏时显示（`treeVisible === false` 才渲染），避免无意义菜单项。

### 2.2 父组件批量关闭

`index.tsx` 新增：

```ts
type BulkCloseKind = "others" | "left" | "right" | "all" | "unmodified";
const [bulkClose, setBulkClose] = useState<{ paths: string[]; dirty: string[] } | null>(null);

const requestCloseBatch = (kind: BulkCloseKind, path: string) => {
  const tabs = tabsRef.current;
  const idx = tabs.findIndex(t => t.path === path);
  const targets = selectTargets(tabs, idx, kind); // 纯函数，见 2.3
  if (!targets.length) return;
  const dirty = targets.filter(t => t.dirty || t.saveError).map(t => t.path);
  const saving = targets.filter(t => t.saving || t.queue?.busy || t.saveSession?.unresolved);
  if (saving.length) { toast("有文件仍在保存，已保留对应页签", "warn"); }
  const closable = targets.filter(t => !saving.includes(t));
  if (!closable.length) return;
  if (dirty.length) setBulkClose({ paths: closable.map(t => t.path), dirty });
  else closable.forEach(t => removeTab(t.path));
};
```

确认弹窗复用现有 `Confirm` 组件：标题「关闭多个未保存文件」，正文列出 `dirty` 的文件名（>5 个时显示前 5 个 +「等 N 个」），并说明「关闭将丢弃这些草稿；取消会完整保留」。确认后 `paths.forEach(removeTab)`；取消清空 `bulkClose`，不做任何关闭。单页签关闭继续走现有 `closeTab` / `setCloseTarget`。

### 2.3 目标集合选择（纯函数，可单测）

```ts
function selectTargets(tabs: Tab[], index: number, kind: BulkCloseKind): Tab[] {
  if (index < 0) return [];
  switch (kind) {
    case "others": return tabs.filter((_, i) => i !== index);
    case "left": return tabs.slice(0, index);
    case "right": return tabs.slice(index + 1);
    case "all": return tabs;
    case "unmodified": return tabs.filter(t => !t.dirty && !t.saveError);
  }
}
```

- `all` 包含当前脏页签；确认后全部关闭。
- `unmodified` 不包含保存失败页签（`saveError` 视为需保护）。
- 活动页签回落沿用 `removeTab` 的 `rest[idx] ?? rest[idx-1]`：先选原位置右侧第一个，否则左侧最后一个，否则空态。

### 2.4 顶部与保存错误条

- `index.tsx` 渲染：
  - 删除 `cda-save-state` span、`重试` 按钮（原页签工具区）与 `编辑器更多操作` 按钮。
  - `.cda-tab-tools` 仅保留「文件树」PaneToggle（当文件树隐藏且未在抽屉模式时出现）。
  - `saveError` 错误条改为：
    ```tsx
    {activeTab?.saveError && <div className="cda-perf-notice error" role="alert">
      {activeTab.saveError} · 当前草稿已保留。
      <button className="btn sm" onClick={() => void saveActive()}>重试</button>
    </div>}
    ```
  - 删除 `<Breadcrumbs ... />` 渲染及仅供它使用的局部状态（`navText`、`navIndex`、`navLine`）；`navTick` 等导航计算保留（Ctrl 导航仍使用 `locateTarget` 与 history）。
- CSS：`.cda-save-state` 规则可保留兼容或删除；`.cda-tab-tools` 只在有 PaneToggle 时占位，避免空白。删除 `.breadcrumbs` 引用（组件仍在导航模块中，仅未挂载）。

### 2.5 菜单与滚动条

- `FileContextMenu` 已有 `ft-menu` 与 `ft-scrolling`：滚动时 class 着色，700ms 后移除；沿用 UI-SCROLL-001。菜单 `max-height: 380px; overflow:auto`；打开时先聚焦容器，↑↓ 到项，Enter 执行。
- 菜单打开不改变页签激活态；执行关闭后才改变活动页签。

### 2.6 键盘与无障碍

- 页签元素补 `tabIndex={0}`（当前用 `div role="tab"`，需确认现有焦点行为；若已由父级 tablist 管理，则保留现有 roving tabindex，仅补 `onKeyDown` 处理 ContextMenu 键）。
- 菜单 `role="menu"`、条目 `role="menuitem"`，`aria-disabled` 由 `disabled` 表达；菜单 `aria-label="页签操作"`。
- `Escape` 关闭菜单并 `focus()` 回触发页签。

## 3. 数据与兼容性

- **无数据库变更**：页签、活动页签、批量关闭确认均为会话内存状态；不新增表、不写用户配置。
- 兼容现有：
  - CR-090 预览页签：`isPreview` 为 `true` 的页签参与所有关闭语义；双击转正保留。
  - CR-125 保存状态：`dirty`、`saving`、`saveError` 语义不变；只改变展示位置。
  - STORY-103 面包屑：顶部不渲染，但 `navigation/history.ts`、`goto.ts`、`modifier.ts`、`IncomingGoto` 不变。
  - STORY-102 页签拖拽：Pointer Events 不变，菜单打开时禁用拖拽会话（`dragRef` 不启动）。
- 风险：
  - 批量关闭与正在保存页签竞争：沿用 `removeTab` 的保护逻辑，跳过保存中的页签并提示；不丢草稿。
  - 页签菜单与编辑器右键菜单（CR-094）冲突：菜单只在 `.cda-tab` 上触发；编辑器正文的 `contextmenu` 行为不变。
  - 键盘焦点：`FileContextMenu` 当前聚焦容器，需确保关闭后焦点回页签，避免焦点掉到 body。

## 4. 实现步骤（授权后）

1. `EditorTabs.tsx`：加 `onContextMenu`／键盘触发、菜单状态、条目生成、`FileContextMenu` 挂载。
2. `index.tsx`：加 `requestCloseBatch`、`bulkClose` 确认框、错误条重试、删除顶部状态/更多/面包屑。
3. `CodeArea.css`：页签工具区与错误条按钮样式；确认布局。
4. 单测：`selectTargets`、批量脏页签确认（取消/确认）、单页签关闭语义、菜单禁用态。
5. 构建：`npx tsc --noEmit`、`npm run build`；隔离预览脚本核对菜单键盘、关闭集合、顶部无残留、浅深／390。

## 5. 验证与交付

- 设计侧：原型交互断言 + 截图（UI-CR132-v1），记录在 [REPORT-CR132](../Test/REPORT-CR132-编码区页签菜单设计验证.md)。
- 软件侧（授权后）：组件/集成测试、`tsc`／构建、与设计的同条件成对截图（浅深、宽窄、菜单、批量确认、保存失败）；真实文件系统只读/占用场景另行验证。
- 未授权前不修改 `src/**`、不运行正式构建、不替换便携版、不执行真实用户文件操作。

## 6. 未决项与假设

- 无影响范围的未决项；菜单新增「窗口预览／取消修改／显示文件树」是为避免删除既有能力，属代理采用的合理可逆默认值，设计评审可调整。
- 假设：页签数量较多时批量关闭确认只列前 5 个文件名；如用户要求显示全部，可在实现前调整（不影响核心语义）。

## 7. 正式落地与方案修订（2026-12-02）

`EditorTabs` 管理目标路径、触发元素及菜单，向父组件发送 `TabCloseAction`。`FileContextMenu` 增加可选标题与可选图标，页签菜单用原生按钮聚焦；旧文件树与编辑器正文菜单保留原行为。菜单顶端按页签栏底边定位，短窗口允许夹紧。

`index.tsx` 通过稳定页签对象集合一次性关闭，检查整个集合保存是否未决；如未决整批保留并提示，不逐个关闭。弹窗确认时再次复核目标集合与缓冲版本，草稿发生变化要求重新发起。活动项关闭后按原序右侧优先、否则左侧回落，避免循环删除导致落点漂移。关闭未修改排除错误与保存未决项。

删除仅用于面包屑的状态、200ms 光标更新和全量文档转换，保留延迟预热索引、Ctrl 跳转与历史。保存失败重试进错误条，页签保留脏点。未新增数据库或 API。数据与权限保持既有设计。

[授权、设计指纹与义务](WP-FEAT007-CR132.md) / [正式验证](../Test/REPORT-CR132-编码区页签菜单正式验证.md)。41项正式组件与最终构建通过；全量视觉与原生环境待验。§2 的最初示例代码不作为当前实现源码；本节替代其中「跳过保存中逐个关闭」的算法，确认清单过期时不执行。
