# LLD-CR135：供应商排序落点反馈与列表顶部留白

- 关联：[CR-135](../PRD/CR-135-供应商排序落点提示与顶部留白.md)、[UI-CR135-v2](../UI/文档/UI-CR135-供应商排序落点提示与顶部留白.md)、FEAT-014、STORY-076。
- 状态：**已实现，待验收**。2026-12-03 用户回复「授权开发」；已按 UI-CR135-v2 落地正式软件，隔离预览 7 项通过、0 页面异常，`vite build` 通过；真实 Tauri／WebView2 未验。

## 1. 当前实现与复用点

- 正式软件 `src/modules/settings/SettingsModels.tsx` 已使用 `usePointerSort` 处理供应商和模型排序；`usePointerSort.ts` 输出 `sort.target`，包含目标 id 与 `after` 方向。
- 现有样式在 `src/modules/settings/cr085-models.css` 用 `.cr085-drop-before/after` 绘制 2px 插入线；供应商与模型共用同一套类名。
- 排序持久化继续使用既有 `provider_reorder`／模型排序接口和 `provider.sortOrder`／`model.sortOrder`，本增量不触碰后端、数据库或迁移。
- 设置正文滚动沿用 UI-SCROLL-001；模型页 `.set-scroll` 的顶部内边距与供应商列表间距可在前端样式内局部覆盖，不新增滚动容器。

## 2. 选定方案

### 2.1 视觉层

1. **顶部留白**：模型页滚动区顶部内边距由通用 18px 提升到 32px；窄屏为 24px。不渲染说明行、统计或信息卡。
2. **来源与目标**：拖动开始时给来源卡增加 `cr135-sort-source` 类，降低透明度并改为虚线边框；`sort.target` 命中时给目标卡增加 `cr135-drop-before/after` 的增强样式：主色浅底、3px 插入线、左侧圆点。
3. **无文字反馈**：不创建跟随指针的浮层、名称标签或「之前／之后」文案；前后关系只由目标上缘或下缘的插入线表达。
4. **清理**：`pointerup`、`pointercancel`、`lostpointercapture`、窗口失焦、Escape 都清理来源类与目标类；无有效目标时立即清除旧目标，不保留幽灵落点。

### 2.2 正式实现建议

- 已由 `sort.target` 驱动 `.cr085-drop-before/after`，并由 `usePointerSort` 新增 `sort.source` 标记拖动来源；不新增文字提示组件。
- 供应商与模型共用同一组样式选择器，确保 3px 线、圆点、目标浅底和来源降噪完全一致；不改 `usePointerSort` 的目标判定或排序提交逻辑。
- 不新增浮层层级、定位计算、`aria-live` 播报或高频文本更新；避免原生 `<dialog>` 顶层、指针遮挡与重绘开销问题。
- 顶部留白只作用于模型页滚动容器，不参与排序、不影响草稿状态；切换页签或重绘后由 React 正常保留。

### 2.3 实际落地

| 文件 | 变更 |
| --- | --- |
| `src/modules/settings/usePointerSort.ts` | 新增 `SortSource`；拖动超过 5px 设置来源，`cleanup` 同时清理来源与目标。 |
| `src/modules/settings/SettingsModels.tsx` | 供应商/模型行应用 `cr135-sort-source`；供应商列表增加 `cr135-provider-list` 容器。 |
| `src/modules/settings/cr085-models.css` | 顶部 32px／24px；来源降噪与虚线；目标浅底、3px 线、8px 圆点。 |

## 3. 数据、权限与兼容

- 数据库：无变更。复用 `provider.sortOrder` 与 `model.sortOrder`；不新增表、字段、索引或迁移。
- 权限：无变更；排序仍只允许已授权设置页用户操作。
- 键盘：`Alt+↑/↓` 路径保持，不因新增视觉反馈改变键盘焦点、折叠状态、输入草稿或滚动位置。
- 失败恢复：排序写失败仍恢复已确认顺序并提示；本增量只增强拖动反馈，不改变失败语义。

## 4. 验证方法

1. 设计侧：运行 `node scripts/verify-cr135-design.mjs`，检查 SC-135-01～08、浅/深色、390px、滚动条初始/滚动/停止状态。
2. 软件隔离验证：`node scripts/verify-cr135-software.mjs` **7 项通过、0 页面异常**，覆盖来源/目标类、3px 线、8px 圆点、松手清理、浅/深色、390px 与 UI-SCROLL-001。
3. 构建：`npx vite build` exit 0；项目配置下 `npx tsc --noEmit` 被既有无关错误 `RequirementsDispatch.tsx:30` 阻断，本任务未修复；`npx tsc --noEmit --lib ES2023,DOM,DOM.Iterable` 全量通过，确认本次改动无类型错误。
4. 真机：真实 Tauri／WebView2 中的 3px 线与圆点清晰度、拖动自动滚动、Esc/失焦清理及重启回读仍未验证。

## 5. 风险与回退

- 风险：无文字提示时，用户可能仍难以判断落点；以 3px 线、圆点和目标浅底提高辨识度，若仍不足需重新评估，不得擅自恢复浮层。
- 风险：来源降噪可能让用户误以为数据被删除；正式实现只在拖动期间生效，松手立即恢复。
- 回退：删除 `cr135-*` 样式即可恢复 CR-108 的 2px 插入线行为；排序逻辑、数据库和接口不受影响。
