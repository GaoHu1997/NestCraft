# UI-BUG036：对话框权限档位按 CLI 同源

- 版本：UI-BUG036-v1（2026-12-02）
- 关联：[BUG-036](../../PRD/BUG-036-对话框权限档位与CLI管理不同源.md)／[LLD](../../LLD/LLD-BUG036-对话框权限按CLI同源修复.md)／[STORY-077 AC-CR099-02](../../Plan/Story/STORY-077-CLI与SDK管理评审调整.md#cr-099增量)
- 唯一设计入口：[仿真原型UI.html](../仿真原型UI.html)；内部资源 `docs/UI/workbench-v4/`。本轮不新增入口。
- 采用基线：UI-CR099-v2 的按 CLI 权限定义（Claude 五档、Codex 五档、Grok 三档），本轮只补 AI 对话框的消费与失效处理。

## 1. 设计变更（先于软件）

| 文件 | 变更 | hash（sha256 前 16） |
| --- | --- | --- |
| `docs/UI/workbench-v4/cr099.js` | 把 `D.ai.permissions` 接到同一份按 CLI 已验证定义，AI 侧栏与设置页同源 | `be8c6ed6ee07966e` |
| `docs/UI/workbench-v4/ai.js` | 权限弹窗过滤不可用档位；失效档位给出状态提示；底部只保留一条说明 | `275aa88dcb34d4a4` |
| `docs/UI/workbench-v4/cr069.js` | 切换 CLI 后旧档位不属于新 CLI 时回落到首档并提示 | `552cda8b00177d32` |

## 2. 场景与状态覆盖

| 编号 | 场景 | 设计预期 | 验证 |
| --- | --- | --- | --- |
| B035-S1 | Claude／Codex 会话打开权限弹窗 | 五档全部可选；无「未核验」字样、无禁用项 | 设计+软件截图与断言通过 |
| B035-S2 | Grok 会话打开权限弹窗 | 只三档（默认／代理／完全访问），无规划与自动审核 | 设计+软件截图与断言通过 |
| B035-S3 | 切换 CLI 后旧档位不属于新 CLI | chip 回落首档，toast 说明；不携带失效档位 | 设计+软件断言通过 |
| B035-S4 | 会话已有失效档位（数据遗留） | chip 标失效，弹窗提示重新选择，不静默回落 | 设计稿状态逻辑覆盖；软件未构造该遗留数据，未执行 |
| B035-S5 | 未知 CLI 无已验证档位 | 权限 chip 禁用并说明原因；弹窗不出现空列表可选项 | 代码路径覆盖；未构造未知 CLI 实例，未执行 |
| B035-S6 | 平台助理会话 | 仍为只读／受限／完全访问，不套用 CLI 档位 | 既有 CR-079 设计不变，未回归截图 |

## 3. 视觉与交互约束

- 弹窗宽度、层级、锚点、图标与既有 `ai-pop` / `chat-menu-row` 不变；只减少不可选项并新增一条提示/说明。
- 说明文案：`按当前 CLI 已验证的档位显示；不支持的档位不出现。`；失效提示：`当前档位「…」不属于该 CLI；请重新选择。`
- 深色主题与窄屏沿用既有样式，未新增颜色。
- **UI-SCROLL-001 适用判断**：权限弹窗最多 5 项，内容高度固定且不产生滚动容器；本轮未新增或改动滚动区域，不适用动态滚动条验收。未用 `overflow:hidden` 等禁用滚动实现隐藏。

## 4. 设计验证

- 脚本：`scripts/verify-BUG036-permission-parity.mjs`（设计稿模式）。
- 结果：3 项断言通过、0 页面异常；截图 `docs/Test/screenshots/bug036-design/01-claude-perm.png`、`02-grok-perm.png`、`03-grok-after-stale.png`。
- 记录的既有问题：原型入口 `?demo=ai` 首屏 render 早于 `cr069.js` 加载会报 3 次 `CR069 is not defined`；等待依赖就绪后重渲染恢复。非本次改动引入，未在本次修复。

## 5. 与软件的对照

- 软件实现：`src/modules/chat/ModelPicker.tsx`、`src/modules/chat/ChatPanel.tsx`、`src/modules/settings/cliCapabilities.ts`。
- 成对证据：设计 `docs/Test/screenshots/bug036-design/` ↔ 软件 `docs/Test/screenshots/bug036-software/`；两处均在同一条目、同一 1440×900 视口、隔离夹具下截图。
- 差异说明：软件 chip 与弹窗沿用现有 `chat-*` 类，布局与设计稿同结构；本轮只删除灰项、增加失效提示与统一说明，没有额外样式偏差。真实 Tauri WebView2 下的视觉未验。
