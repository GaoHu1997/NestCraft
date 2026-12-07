# LLD-BUG036：对话框权限档位按 CLI 同源

- 关联需求：[BUG-036](../PRD/BUG-036-对话框权限档位与CLI管理不同源.md)
- 关联 Story：[STORY-077 CR-099 增量](../Plan/Story/STORY-077-CLI与SDK管理评审调整.md#cr-099增量)（AC-CR099-02）
- 本次设计范围：仅 AI 对话框权限选择的数据来源、显示、切换与发送复核；不涉及后端权限语义。

## 1. 当前实现与问题

| 位置 | 现状 | 问题 |
| --- | --- | --- |
| `src/modules/chat/ModelPicker.tsx` | 自带 `permissionOptions`，`auto`／`full` 固定禁用，未知 CLI 全部禁用 | 与 CR-099 已放开的真实能力不一致，出现不可选灰项 |
| `src/modules/settings/cliCapabilities.ts` | Claude 五档／Codex 五档／Grok 三档，全部可用 | 设置页正确，但只有它一个消费者 |
| `src/modules/settings/CliRoute.tsx` | 设置页权限下拉，按 CLI 取 `cliCapabilities` | 正常 |
| `src-tauri/src/commands/chat.rs` | `validate_permission` 已放行三 CLI 的档位，`spawn_cli` 有对应参数 | 后端无缺口 |
| `ChatPanel.tsx` | 切 CLI 不改权限；发送前不校验档位 | 切到 Grok 后仍可能带 `auto` 下发被拒 |

## 2. 方案

1. **单一来源**：`ModelPicker.tsx` 删除本地权限表，`permissionOptions`、`permissionSupported`、`PermissionId` 统一从 `@/modules/settings/cliCapabilities` 导入并 re-export，保持既有引用面不变。
2. **只渲染可用档位**：弹窗 `permissions = permissionOptions(cliId).filter(p => p.enabled)`；不可用档位不出现，不再渲染禁用项与「暂未核验」后缀。说明只保留一条「按当前 CLI 已验证的档位显示；不支持的档位不出现。」。
3. **失效档位可见**：会话存有当前 CLI 不支持的档位时，chip 追加 `stale` 样式，标题说明原因；弹窗顶部给出一条状态提示，要求重选，不静默改成其他档位。
4. **切换 CLI 回落**：`ChatPanel.applyCfg` 在 CLI 更新成功后，用新 CLI 复核 `permissionBySession ?? permissionMode`；不属于新 CLI 时调用 `chat_session_set_permission(id, "default")` 持久化并提示。重置失败只提示错误，不阻断 CLI 切换的 UI 更新。
5. **发送前复核**：`performSend` 在模型／思考档位校验之后复核权限档位属于当前 CLI，不属于则提示并保留草稿，不发送。
6. **无可用档位**：未知 CLI 时权限 chip 禁用，`title` 说明「当前 CLI 没有已验证的权限档位」，弹窗不出现空列表误选。

## 3. 接口与契约

- 前端 `cliCapabilities.permissionOptions(cliId)` 返回 `{ id, name, desc, enabled, risk? }`，CLI 与档位对应：
  - `claude`／`codex`：`default`／`plan`／`agent`／`auto`／`full`
  - `grok`：`default`／`agent`／`full`
  - 其他：空数组
- 持久化沿用 `session.permissionMode` 与 `chat_session_set_permission`，取值仍为五档 id。
- 平台会话（`runner=platform`）不参与上述校验，继续使用 `PlatformPermissionId`。

## 4. UI 与数据

- UI 设计：`docs/UI/workbench-v4/ai.js` 权限弹窗过滤与说明、`cr069.js` 切换 CLI 回落、`cr099.js` 将 `D.ai.permissions` 接到按 CLI 的已验证定义；版本 UI-BUG036-v1，hash 见[UI 说明](../UI/文档/UI-BUG036-对话框权限按CLI同源.md)。
- 数据：无新增表或字段；沿用 `session.permissionMode`。设计预览夹具补 `chat_session_set_permission` 仿真实现，以便隔离验证。

## 5. 验证与回退

- 验证：`tsc --noEmit`、`npm run build`、设计稿 Playwright（五档／三档／失效回落）、软件隔离预览 Playwright（同三项）。
- 回退：恢复 `ModelPicker.tsx` 本地权限表并移除 `ChatPanel` 的切 CLI 复核与发送前校验即可；无数据迁移。
- 未验证：真实 CLI 在 auto／full 下的行为、真实 Tauri WebView2 中的视觉；不因本次修改改变这些既有未验证登记。
