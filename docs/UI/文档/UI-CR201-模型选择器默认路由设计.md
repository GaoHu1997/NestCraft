# UI-CR201-v1：AI 会话模型选择器 — 默认路由 Auto 在模型选择列表中

- **版本**：`UI-CR201-v1`（2026-12-25，响应 CR-201 第 3 点「且默认的路由没有在模型选择列表中出现」；仅设计稿，**未授权编码，正式软件未改**）
- **状态**：设计验证通过（`node scripts/verify-cr201-design.mjs` **70/70、0 页面异常、29 图**；含工作区／检测／路由／选择器四个设计资源）；正式软件仍为现行实现，待用户确认设计并另行授权编码。
- **唯一归属**：`EPIC-007` → [FEAT-014](../../Plan/Feature/FEAT-014-供应商模型与能力适配.md) → [STORY-128 §CR-201](../../Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-201模型路由默认折叠与默认路由进入选择器2026-12-25仅需求设计)
- **关联文档**：[CR-201 需求](../../PRD/CR-201-工作区默认项目与模型交互调整.md) · [UI-CR174-v4](UI-CR174-模型路由精简与Auto默认组设计.md) · [LLD-CR201](../../LLD/LLD-CR201-默认项目与模型交互实现方案.md) · [UI-CR118-v4](UI-CR118-模型路由组.md)（路由组单行契约） · [设计验证报告](../../Test/REPORT-CR201-设计验证.md)
- **唯一公开可操作入口**：[仿真原型UI.html?design=model-picker-cr201](../仿真原型UI.html?design=model-picker-cr201)
- **内部设计资源**：`docs/UI/model-picker-cr201/index.html`、`picker.css`、`picker.js`（仅合成夹具；复用 `workbench-v4/tokens.css` 与 `workbench-v4/scrollbar.js`，不读取真实模型/路由/会话）

## 1. 目标与继承

模型选择浮层（AI 会话输入区「模型」按钮）继续沿用现有实现结构：**424px 宽弹层**、标题与关闭按钮、搜索框、左「模型供应商」120px 列 + 右「可用模型」列表（网格高 215px）、底部思考等级与说明行。左侧供应商列除真实供应商外保留独立「**路由组**」虚拟分组（继承 UI-CR118-v4／CR-122：路由组按原组名单行显示，不拆协议后缀）。

本次新增规则：**默认路由 `Auto` 在模型选择列表中始终可见**，并明确其可选与不可用状态，解决「默认路由不出现在模型选择列表」的问题（不再沿用 CR-174 D4 的“未配置时完全隐藏”）。

## 2. 结构与规则

### 2.1 左侧供应商列
- 顺序固定：真实供应商（OpenAI 官方 12、Anthropic 官方 6、Google 官方 5）→ **路由组 7**（示例计数 = 1 条默认 Auto + 6 条自定义路由组）。
- 「路由组」始终存在（即使没有任何自定义组，计数仍为 1）；搜索只筛选右侧模型行，不隐藏左侧分组。
- 窄屏 390px：弹层宽度不超过 `calc(100vw - 16px)`（本例 ≤374px），两栏仍可用、不横向溢出。

### 2.2 「路由组」下的模型行
- **第一行固定为 `Auto`**，名称右侧带小标签「默认」。行样式、行高（≥32px）、悬停/选中色沿用现有模型行。
- **可用态**：`Auto` 启用 + 至少一个有效成员模型 + 与当前运行器（平台或当前 CLI）协议兼容。行可点击；右侧显示上下文窗口与视觉/思考能力图标（沿用现有候选投影；能力取兼容成员的交集/可用值）。
- **选中态**：触发条显示「路由组 · Auto」单行（不显示协议后缀）；头部副标题显示 `Auto`；行高亮；底部思考等级区切换为「跟随分发档位模型」：
  - 滑块禁用，下方 低/中/高三档按钮禁用显示；
  - 说明行「默认路由 Auto 的思考参数跟随实际分发到的档位模型；如需固定档位，可改用具体模型或自定义路由组。」（避免把路由难度档位与模型思考档位混为一谈）。
- **不可用态（仍列出，禁用但可解释）**：行使用 `aria-disabled="true"` 与弱化样式，能力位显示「—」，名称旁状态标签如下；点击不改变当前选择。在右侧模型列表**顶部**（紧跟搜索框、无需滚动）显示一行警示提示：

| 状态 | 标签 | 提示文案 |
| --- | --- | --- |
| 未配置任何有效模型 | 待配置模型 | 默认路由 Auto 尚未配置模型：请先在 设置 → 模型路由 为低 / 中 / 高档配置模型后再选择。 |
| 已停用（开关关闭） | 已停用 | 默认路由 Auto 已停用：可在 设置 → 模型路由 重新启用后再选择。 |
| 与当前 CLI 协议不兼容 | 不适用当前 CLI | 默认路由 Auto 当前配置的模型与 Claude CLI 的协议不兼容：请在 设置 → 模型路由 为对应协议配置模型。 |

- **自定义路由组**：可用的自定义组继续按原组名单行显示（1 组 1 行，不拆协议）；停用/无有效成员的自定义组按现行候选过滤规则不显示为可选。本稿不改其规则。
- **既有选择不静默回退**：已选 `Auto` 的会话若其后自动变为不可用，沿用既有失效可辨识与提示处理（提示重选，不静默切到其他模型）。

### 2.3 搜索与空态
- 搜索框 `placeholder="搜索模型…"`，按名称/id 匹配当前分组行；在「路由组」下输入 `auto` 仅保留 `Auto` 行及其状态提示（若有）；无匹配时显示既有文案「没有匹配模型」。
- 切换左侧供应商分组时清空搜索并回到该组列表；不改变当前已选模型。

### 2.4 本次不包含
- 不改真实模型候选算法、路由策略、故障切换、上下文保持、思考档位映射与计费；
- 不新增路由组创建/编辑入口（仍在设置 → 模型路由）；
- 不改其它供应商模型行、搜索框、关闭按钮等既有布局；
- 不实现正式源码、后端候选接口或数据库变更（另行授权）。

## 3. 场景覆盖（`?design=model-picker-cr201&scene=…`）

| 场景编号 | `scene` | 覆盖内容 | 验证结果 |
| --- | --- | --- | --- |
| SC-CR201-PK-01 | `route`（默认） | 路由组选中；Auto 第一行带「默认」、可用且选中；触发条「路由组 · Auto」；思考等级跟随档位说明；7 条路由行可滚动 | ✅ 截图 `24-picker-route-auto.png` |
| SC-CR201-PK-02 | `openai` | 普通供应商（OpenAI 官方）视图：左侧列仍有「路由组 7」，点击可看到可用 Auto | ✅ 断言 D6 |
| SC-CR201-PK-03 | `unconfigured` | Auto 标签「待配置模型」、禁用、能力「—」、顶部提示可见；不可选 | ✅ 截图 `25-picker-auto-unconfigured.png` |
| SC-CR201-PK-04 | `disabled` | Auto 标签「已停用」、禁用、顶部提示 | ✅ 截图 `26-picker-auto-disabled.png` |
| SC-CR201-PK-05 | `incompatible` | Auto 标签「不适用当前 CLI」、禁用、顶部提示说明 Claude CLI 协议不兼容 | ✅ 截图 `27-picker-auto-incompatible.png` |
| SC-CR201-PK-06 | `dark` | 深色主题路由组视图，Auto 可用选中 | ✅ 截图 `28-picker-route-dark.png` |
| SC-CR201-PK-07 | `narrow`（390×844） | 弹层 ≤374px、路由组与 Auto 可见、无横向溢出 | ✅ 截图 `29-picker-route-390.png` |

交互断言（无单独截图，详见 `docs/Test/cr201-design-results.json`）：D4 点击自定义组/选回 Auto 更新触发条与头部；D5 搜索 `auto` 仅命中 Auto、无匹配显示「没有匹配模型」；D7 点击禁用 Auto 不改变选择；D12 模型列表真实溢出（`scrollHeight - clientHeight = 28px`）时 `UI-SCROLL-001` 动力学。

## 4. UI-SCROLL-001（滚动条按需显示）义务登记

- **采用版本**：[UI-CR049-v1](UI-CR049-滚动条按需显示.md)（`UI-SCROLL-001`，700ms 停止后隐藏；悬停/聚焦不唤醒；不改变轨道宽度/布局；嵌套容器独立计时）。
- **受影响滚动区**：① `.chat-model-list#modelList`（右侧模型列表，路由组场景 7 行溢出）；② `.chat-model-providers#providerList`（左侧供应商列，若超长）；③ 窄屏场景页面主滚动。
- **实测**（`verify-cr201-design.mjs` D12）：初始无 `scrollbar-active`；悬停 100ms 仍未激活；真实滚轮后仅 `#modelList` 激活、`#providerList` 未激活、列表宽度不变；停止 840ms 后恢复隐藏。深色/390 无横向溢出（D10/D11）。
- **正式编码准入要求**：获得编码授权后在正式软件选择器（`src/modules/chat/ModelPicker.tsx` + `model-picker.css`）用真实组件复测相同动态三态与嵌套隔离，并提交设计/软件同条件成对截图；本稿不代替正式软件验收。

## 5. 设计资源指纹（SHA-256）

| 资源 | SHA-256 |
| --- | --- |
| `docs/UI/model-picker-cr201/index.html` | `4E2388F3011DEE6722047ACDD1C309AE7B21DB105CE195F9515023A625EE1A6B` |
| `docs/UI/model-picker-cr201/picker.css` | `534A4CD0C6CC1BEE746809EB385F52451D637BD3179F70B02961CFD51CF071CE` |
| `docs/UI/model-picker-cr201/picker.js` | `8492AF7894057C1EACEDAE59A519B8C16F622AC94DC38CFA99DBDF04EB0BFC8E` |
| `docs/UI/仿真原型UI.html` | `20DA019FE425D699BC3B36EC675267261E4BFD954541A109E8D3FF38E245BCC6` |

## 6. 未决项与默认口径

- 默认路由 `Auto` 始终显示（含未配置/停用/不兼容的禁用态），而非未配置时隐藏——对应 CR-201 Q7，待用户随设计确认。
- 「路由组」计数示例为 1 条 Auto + 6 条自定义；正式实现应按实际可用路由行计数，但 Auto 始终计入。
- 不可用提示位于右侧列表顶部（而非底部），确保不被长列表滚出可见区。

## 7. 实现结果（2026-12-25，已授权编码；状态：实现完成 · 隔离验证 86/86 · 待验收）

- 实现位置：`src-tauri/src/commands/model_routing.rs` 新增只读 `model_routing_auto_status() -> AutoRouteStatus{enabled, hasValidMembers, protocols}`（`auto_status_for` 由当前 Auto 配置 + 真实已配置模型/供应商解析有效成员与上游协议去重；配置缺失/损坏/供应商读取失败安全返回 `enabled:true, hasValidMembers:false, protocols:[]`，不报错；无 DB/迁移；`candidates` 既有 `route-auto::<protocol>` 输出补回归测试）；`lib.rs` 注册；`src/api/index.ts` 新增 `AutoRouteStatus`/`modelRoutingAutoStatus()`；`src/modules/chat/ModelPicker.tsx` + `model-picker.css`（浮层打开/模型列表刷新时并行读取，失败降级 `hasValidMembers:false` 不阻塞其它供应商；`disabled > unconfigured > incompatible > ready`；左侧末尾始终含「路由组」，计数 = 1 Auto + 可用自定义组；右侧首行恒为 Auto；不可用禁用行 `aria-disabled=true`/`.is-unavailable`/标签/能力「—」/点击守卫；列表顶部 `.picker-hint[role=status]`；可用 Auto 候选缺失时按当前协议合成；Auto 选中触发条「路由组 · Auto」、思考区「跟随分发档位模型」+ 禁用滑块 + 说明；既有失效不静默切换）。
- 验证结果：真实组件隔离验证 `node scripts/verify-cr201-model-software.mjs` **86/86、0 页面异常、41 截图**（`docs/Test/cr201-model-software-results.json`）：ready/unconfigured/disabled/incompatible（Claude CLI 与 Codex CLI 动态名称）/状态接口失败降级/已选 Auto 失效不静默切换/可用但候选缺失合成行；标签/提示/能力位/计数/搜索/切组清空搜索/触发条/思考区/自定义组与其它供应商回归；1440×900 浅/深、390×844 无横向溢出；模型列表 7 行溢出 `UI-SCROLL-001` 初始隐藏/悬停不唤醒/实际滚动显现/停止 700ms 隐藏/宽度不变/父与供应商列不联动。`tsc --noEmit`、`cargo check --lib`、`cargo test --lib --no-run` 编译通过。详见 [REPORT-CR201-模型软件实现验证](../../Test/REPORT-CR201-模型软件实现验证.md)。
- 偏差/未验边界：Auto 选中时头部摘要沿用软件既有格式 `Auto · 跟随分发档位模型`（本设计 §2.2 写「头部副标题显示 Auto」）；能力上下文沿用软件既有小写 `128k`（本原型 `128K`）；不可用行使用 `aria-disabled` + 点击守卫而非原生 `disabled`；设计原型中的 `picker-empty` 在软件中为既有 `.chat-model-empty` 空态文案「没有匹配模型」。未做逐像素/图像 diff；Rust 单测未实际运行、`npm run build`、真实 Tauri/WebView2、真实模型保存与 CLI 协议兼容、真实路由网关与用户验收未执行。本设计稿规则与既有 SHA-256 未改。
