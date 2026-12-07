# LLD-BUG025：模型管理拖动排序不可用

- 关联：[BUG-025](../PRD/BUG-025-模型管理拖动排序不可用.md)、FEAT-014、STORY-076。
- 状态：**已实现，核心技术验证通过，待用户验收**（2026-12-01 用户「授权编码」）。供应商／模型拖动、页面重载回读、恢复原序与键盘排序已通过正式 Tauri／WebView2 验证；生图模型排序、系统文件拖入消息输入区、知识树内部拖放未执行。

## 1. 根因

供应商与模型列表使用 HTML5 Drag and Drop：

- `SettingsModels.tsx` 在拖动手柄上设置 `draggable` 与 `onDragStart`，在卡片/行上处理 `onDragOver`、`onDrop`。
- `SettingsImageGen.tsx` 的生图有序列表使用同一模式。
- `src-tauri/tauri.conf.json` 未显式设置 `dragDropEnabled`；Tauri 2 默认值为 `true`。
- Tauri 在 Windows WebView2 中安装自己的拖放处理器后，会接管原生拖放，前端 HTML5 `dragstart`/`drop` 不再按预期触发；官方 schema 明确要求关闭该处理器才能使用前端 HTML5 拖放。

因此这不是 `moveItem`、后端 `provider_reorder` 或持久化单独失效，而是浏览器事件在正式宿主中被拦截。设计原型直接运行在 Chrome，没有 Tauri 原生处理器，所以演示正常。

## 2. 方案比较

| 方案 | 做法 | 优点 | 风险 | 结论 |
| --- | --- | --- | --- | --- |
| A. 关闭 Tauri 原生拖放处理器 | 在窗口配置设置 `dragDropEnabled: false` | 一处根因修复；同时恢复其他 HTML5 拖放区域；不重写交互 | 将不再接收 Tauri 原生 `DragDropEvent`；必须确认没有依赖该事件的业务 | **推荐** |
| B. 列表改用 Pointer Events | 为供应商、模型、生图列表实现 pointerdown/pointermove/pointerup 排序 | 保留原生拖放事件；不依赖 HTML5 拖放 | 多套列表重复实现，代码量更大；其他 HTML5 拖放区域仍失效 | 仅当必须保留原生文件拖入时采用 |
| C. 混用 | 列表用指针事件，其余保留原生 | 局部兼容 | 两套拖放机制并存，行为和维护成本最高 | 不采用 |

当前仓库搜索未发现 `onDragDropEvent`、`DragDropEvent` 或 Tauri 原生拖放监听消费者；消息输入区与知识树使用 DOM 拖放处理。基于此，方案 A 风险最低且最接近根因。

## 3. 已授权执行方案（2026-12-01）

1. 在 `src-tauri/tauri.conf.json` 的窗口配置设置 `"dragDropEnabled": false`。
2. 不删除拖动手柄、不改排序 UI、不改 `sortOrder` 数据结构或后端排序接口。
3. 执行前端类型检查、构建与 Rust 检查；已有键盘排序与排序 API 单测保持通过。
4. 在正式 Tauri 窗口验证供应商、模型、生图三处鼠标拖动，以及重启回读。
5. 回归消息输入图片拖入和知识树内部拖放；如果关闭原生处理器后出现回退，停止并改走方案 B。

### 3.1 开发工作包

- 设计基线：UI-CR099-v2，`cr099.js` SHA-256 `8ff52b6f66931b4c38eb064c46599fa638494a03521ab730b2b1713184074741`。
- 正式实现：`src/modules/settings/SettingsModels.tsx` 移除顶部 `.cr085-count`；`src-tauri/tauri.conf.json` 设置 `"dragDropEnabled": false`。
- 验证资源：更新 `scripts/verify-cr099-software.mjs`，新增 `scripts/verify-bug025-tauri-drag.mjs`；真机记录写入 [REPORT-BUG025 修复验证](../Test/REPORT-BUG025-模型管理拖动排序修复验证.md)。
- 验收映射：AC-CR099-13、AC-STORY-076-CR099-05、AC-BUG025-01～07。
- UI-SCROLL-001：本次只删除列表上方静态统计，不新增、移除或改写滚动容器；模型列表既有滚动与 700ms 按需显隐保持不变，真机对照时核查删除统计后无横向溢出、滚动条时序无回退。

## 4. 数据、界面与滚动

- 数据库：无 schema 变更，沿用 `provider.sortOrder` 与 `model.sortOrder`。
- UI：交互目标不变，不新增控件、不改变插入指示线或键盘等价路径。UI-CR099-v2 仅移除顶部统计，与本缺陷修复相互独立。
- UI-SCROLL-001：不新增滚动容器，不修改列表滚动、弹窗或输入区显隐时序；既有适用区域继续按 UI-CR049-v1/700ms 验收。

## 5. 验证门槛

- 正式 Tauri/WebView2：供应商拖动、模型拖动、生图排序、键盘等价、重启持久化。
- 文件拖入：消息输入区图片附件；知识树受支持拖放；无控制台异常。
- 构建：`npx tsc --noEmit`、`npm run build`、`cargo check`；排序相关定向测试。
- 不以 Chrome 原型或静态截图作为拖放可用性的通过证据。

## 6. 回退

若关闭原生处理器导致必须保留的文件拖入能力回退，则恢复配置并改走方案 B：为受影响的三个列表实现统一的 Pointer Events 排序，保留后端 API 与键盘路径；其余 HTML5 拖放缺陷单独登记，不混入本修复。

## 7. 实施与验证结果（2026-12-01）

- 正式实现：`SettingsModels.tsx` 移除顶部统计；`cr085-models.css` 清理对应样式；`tauri.conf.json` 设置 `dragDropEnabled: false`。
- 构建：`npm run build`、`cargo check`、`cargo build` 均 exit 0，仅有既有警告。
- 隔离预览：`verify-cr099-software.mjs` **16 项通过、0 页面异常**。
- 真实 Tauri／WebView2：`verify-bug025-tauri-drag.mjs` **8 项通过、0 页面异常**；供应商与模型鼠标拖动、页面重载回读、恢复原序、`Alt+↑/↓` 键盘排序通过，顶部统计不存在。
- UI-SCROLL-001：初始隐藏、实际滚动显示、连续滚动保持、停止约 700ms 隐藏通过。
- 未验证：插入指示线未做独立动态断言，未执行进程级重启回读；生图模型夹具为空，AC-BUG025-04 未执行；AC-BUG025-05／06 的宿主级拖放回归未执行。
- 结论：用户反馈的两处排序缺陷已修复，核心路径技术验证通过；不宣称所有 HTML5 拖放区域已完成回归，也未完成用户验收。
