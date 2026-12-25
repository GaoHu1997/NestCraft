# WP-BUG065-FEAT070：全局下拉作用域修复工作包

- 关联：BUG-065／STORY-242 AC-STORY-242-12／FEAT-070／EPIC-029；关联 FEAT-031／STORY-170（编排执行节点下拉被波及）；需求 [BUG-065](../PRD/BUG-065-数据库搜索增强全局劫持所有下拉框.md)。
- 授权：2026-12-25 用户先反馈编排节点下拉样式异常，随后确认「我发现所有的下拉框都变成了这样，需要看是怎么导致的，整体修复」，并在授权询问中选择「授权修复正式软件（推荐）」。工作层级：正式编码实现（单一 Feature：FEAT-070；本次仅修复下拉作用域缺陷）。
- 工作边界（允许修改文件）：`src/dbkit/mount.ts`、`src/dbkit/main.ts`、`src/dbkit/ui/SearchableSelect.ts`、`src/dbkit/ui/SearchableInput.ts`；验证资源：`scripts/bug065-harness.tsx`、`scripts/verify-bug065-software.mjs`、`docs/Test/screenshots/bug065-software/`；文档：BUG-065、STORY-242、LLD-CR184、UI-CR184、需求汇总、README 与验证报告。不改 `src/theme/base.css`、`src/modules/orchestration/`、Rust、数据库结构、依赖与运行配置。

## 根因与方案

- 根因：`mountDbkit` 调用 `installSearchableSelects()`／`installSearchableInputs()` 时未传作用域（默认 `document`），监听器以 `document.contains` 命中全应用所有 `<select>`／`input[list]`；浮层追加到 `doc.body`，不在 `.dbkit-root` 内，导致 `searchable-select.css` 全部 `.dbkit-root` 限定规则失效，只呈现浏览器默认 `[popover]` 黑框、`<ul>` 圆点与裸搜索框；`dispose()` 未调用安装函数返回的清理句柄，监听器持续残留。
- 修复：
  1. `mount.ts`：以 `container.closest(".dbkit-root") ?? container` 作为作用域显式安装；保存 `disposeSelects`／`disposeInputs`，在 `dispose()` 与 `app.init()` 失败路径调用。
  2. `main.ts`：独立入口以 `root.closest(".dbkit-root") ?? root` 显式安装。
  3. `SearchableSelect.ts`：`root` 参数必填；浮层挂载优先所属对话框，否则 `scopeRoot`（当 root 为 HTMLElement），再回退最近 `.dbkit-root`／`document.body`；`MutationObserver` 只观察 `root`。
  4. `SearchableInput.ts`：同样显式 root、修正浮层挂载与观察范围。
- 不改宿主全局 CSS、不改编排节点实现、不改 dbkit 业务逻辑与数据结构。

## 验收对照（AC-STORY-242-12）

| AC 要点 | 实现/证据 |
| --- | --- |
| 挂载 dbkit 后宿主 select 不被接管 | BUG065-03、BUG065-05：`pointerdown`／`mousedown`／`click` 未 preventDefault、无增强属性、无浮层；真实 NodeInspector `#orch-model` 验证 |
| 宿主 input[list] 不被接管 | BUG065-04：保留 `list`、无增强角色/浮层 |
| dbkit 搜索下拉样式正确 | BUG065-07：浮层在 `.dbkit-root` 内，圆角 4px、1px 边框、`list-style-type: none`、padding-left 0、搜索框圆角 3px、占位「输入搜索…」 |
| 点选回写与关闭 | BUG065-08：选择第二项后 select 值变化、浮层关闭 |
| 卸载释放监听 | BUG065-10：dispose 后旧根新建 select 不被增强 |
| 宿主保持原生 | BUG065-09、BUG065-11 |
| 回归与构建 | `node scripts/verify-cr199-software.mjs` 15/15、`npx tsc --noEmit`、`npm run build` 通过；BUG065-01～12 全通过、0 页面异常 |

## 未验证／遗留

- 真实 Tauri／WebView2 桌面整窗、真实键盘／IME、真实数据库与多标签真实关闭/保活未执行；真实业务全页面逐页视觉未执行；待真实桌面与用户验收；未发布、未替换便携版、未提交。
