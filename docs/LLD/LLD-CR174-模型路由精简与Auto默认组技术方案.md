# LLD-CR174：模型路由精简与默认 Auto 组技术方案

- **关联需求**：[CR-174](../PRD/CR-174-模型路由精简与默认Auto分层重构.md) · `EPIC-007` → [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md) → [STORY-128 §CR-174](../Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-174-模型路由精简与默认-auto-分组重构2026-12-20待确认)
- **数据设计**：[DB-CR174-模型路由精简配置设计.md](../DB/DB-CR174-模型路由精简配置设计.md)
- **UI 设计基准**：[UI-CR174-v2](../UI/文档/UI-CR174-模型路由精简与Auto默认组设计.md) · [可操作原型](../UI/仿真原型UI.html?design=model-routing-cr174)
- **状态**：**已实现 · 待验收**（2026-12-20 已落地正式前后端实现与隔离验证，详见 [正式实现验证报告](../Test/REPORT-CR174-模型路由精简正式实现验证.md)）

---

## 1. 现状审计与受影响模块

### 1.1 当前代码现状（CR-161 实现）
- **后端配置与内核**：`src-tauri/src/commands/model_routing.rs` 当前维护 `RouteConfigV2`（每组含 `mode: tiered|flat`、`tiers`、`fallbackPolicy`、`classifier`、`llmJudge`、`rules`）、平滑权重分流、`SessionTierState` 防抖以及 `model_routing_simulate` 试算命令。
- **本地回环网关**：`src-tauri/src/commands/model_routing_gateway.rs` 负责同协议转发、硬约束过滤、首输出前故障切换、连接探针、私有续接保护与 EWMA 流速采样。
- **前端设置页**：`src/modules/settings/SettingsModelRouting.tsx`、`src/modules/settings/routing-cr161.ts`、`src/modules/settings/cr118-routing.css`、`src/modules/settings/index.tsx` 与 `src/api/index.ts`。

### 1.2 明确不改的边界
- **虚拟供应商协议契约不变**：`ROUTE_PROVIDER_ID = "__route_groups__"`、`route-<id>::openai|anthropic` 内部协议标识、会话模型选择器「路由组」下单行原组名展示（CR-122）全部保持不变。
- **运行时安全边界不变**：不截断历史、同协议过滤、上下文窗口留安全余量、仅首个可观察输出前故障切换、首输出后永不重放、不重复执行工具、私有续接身份锁死（CR-118 / CR-122）。
- **其他设置页不变**：不动模型管理、模型检测、SDK 与 CLI（含 CR-059 单 CLI 任务槽）、能力管理与插件。

---

## 2. 架构简化方案

将路由分流彻底收敛为两条直观、零冗余的执行路径：

```text
进入 loopback 网关（虚拟模型 ID: route-<id>::<protocol>）
  │
  ├─ 若请求携带私有续接标识（previous_response_id / conversation / thinking signature）
  │    → 走 CR-118 既有原成员身份锁死逻辑，不切换模型
  │
  ├─ 分支 A：group_id == "route-auto"（系统默认 Auto 组）
  │    1. 本地轻量任务难度判定（离线 < 1ms，零费用、零外部请求）
  │       └─ 结合末轮提示词长度、代码块/推理/排障/工具信号与简单问答特征，输出 low | medium | high
  │    2. 组装候选序列：
  │       - 主档成员（按配置顺序排列）
  │       - 若 autoGroup.escalateOnExhausted == true（默认开）：按低→中→高向上顺延其余档位成员
  │       - 若目标档为空（用户尚未在该档配模型）：自动取最近有成员的档位（优先向上，其次向下）
  │       - 去重保留首次出现位置
  │    3. 硬约束过滤（同协议、启用有效、上下文窗口足够、视觉/工具/思考兼容）
  │    4. 依次尝试：第 1 个失败自动换下一个，全部失败再明确报错
  │
  └─ 分支 B：其他 group_id（用户创建的自定义模型路由组）
       1. 硬约束过滤（同协议、启用有效、上下文窗口足够、视觉/工具/思考兼容）
       2. 按该组配置规则决定优先尝试序列：
          - order（顺序优先）：保持用户排列顺序
          - speed（流速优先）：按近 10 分钟自然成功流 EWMA tok/s 降序；无样本/过期按自然采样窗口优先或列表序兜底
          - rotate（轮流均衡）：按 (group_id, protocol) 原子递增游标将首位轮转到队头，后续顺延环绕
          - weight（权重分流）：按 (group_id, protocol) 平滑加权轮询（SWRR，1～100 整数权重）确定首选，其余成员按权重降序紧随其后用于失败自动切换
       3. 依次尝试（每轮每成员最多一次）：
          - 首个候选在首输出前失败（连接失败 / 401 / 429 / 5xx / 空流或错误流）→ 自动切换下一个
          - 全部候选均不可用或全部失败 → 明确返回聚合脱敏错误（绝不回落至组外模型，不泄露凭证）
```

### 2.1 默认 Auto 组的内置难度判定（极简化）
- 复用现有纯 Rust 离线评分核心的**单一均衡默认配置**（无须前端暴露 3 套预设、无须自定义小数阈值、无须小模型裁判、无须 24 条正则规则编辑器与防抖状态机）；
- 对含图片或超长上下文的请求，自然通过后续「硬约束过滤（视觉能力 / 窗口余量）」自动筛选能承接的模型，不必让用户手写条件覆写规则；
- 判定耗时保持 `< 1ms`，不持 DB 锁、零额外费用、零网络调用。

### 2.2 候选目录投影（面向会话模型选择器）
- **默认 `Auto` 组**：当 `autoGroup.enabled == true` 且 `low ∪ medium ∪ high` 至少包含 1 个有效兼容成员时，在 `__route_groups__` 下投影 `route-auto::openai` / `route-auto::anthropic`（按存在有效成员的协议生成），显示名统一为 `Auto`，并在模型选择器中按 CR-122 合并为单行 `Auto`（排在路由组首位）；若三档都未配置有效模型，则不出现在模型选择器。
- **自定义路由组**：与 CR-118 / CR-122 完全一致，启用且至少有 1 个有效成员时按原组名在「路由组」下单行显示。

---

## 3. IPC 接口精简契约（待授权编码后实施）

| IPC 命令 | 变更 | 输入 / 输出 | 说明 |
| --- | --- | --- | --- |
| `model_routing_list` | 升级输出至 `RouteConfigV3` | 输出 `{ version: 3, autoGroup, groups }` | 自动内存兼容读取 `v1 / v2`，确保始终返回 `autoGroup` |
| `model_routing_save_auto`（新增）或复用 `model_routing_save` | 建议拆清或使用判别联体 | 保存 `AutoRouteGroup` | 固定 `id = "route-auto"`、`name = "Auto"`，校验三档无重复/无路由组嵌套 |
| `model_routing_save` | 简化入参为 `CustomRouteGroup` | `{ id?, name, description, enabled, strategy, members }` | 拒绝空名、重名、占用 `Auto`、空成员或重复成员 |
| `model_routing_delete` | 保持 | `id: String` | 显式拒绝删除 `route-auto`，仅删除自定义组 |
| `model_routing_speeds` | 保持 | `Vec<SpeedSample>` | 返回近 10 分钟自然成功流测速样本，供列表与抽屉只读展示 |
| `model_routing_simulate` | **移除前端调用并下线** | — | 按用户「测试什么都不要」要求，前端完全移除试算调用与展示；后端同步清理试算命令及关联试算代码，避免死代码维护成本 |

---

## 4. 受影响文件与分步实施计划（须待用户明确编码授权后启动）

1. **后端配置与网关（`FEAT-014`）**：
   - `src-tauri/src/commands/model_routing.rs`：落地 `RouteConfigV3`、`v1/v2 → v3` 无损映射、精简本地高/中/低判定、`Auto` 组与自定义组保存/删除校验，移除 `model_routing_simulate`、条件规则/小模型裁判/防抖状态与前端不再需要的复杂字段；
   - `src-tauri/src/commands/model_routing_gateway.rs`：路由分支收敛为「Auto 难度顺延」与「自定义组顺序/流速/轮流故障转移」两条清晰链，保留全部 CR-118/122 安全边界；
   - `src-tauri/src/lib.rs`、`src-tauri/src/commands/executor_capabilities.rs`、`src-tauri/src/commands/orchestration/planner.rs`：同步虚拟候选与 `route-auto` 识别。
2. **前端设置页（`FEAT-014`）**：
   - `src/api/index.ts`：更新 v3 类型与 IPC 绑定，移除 `modelRoutingSimulate`；
   - `src/modules/settings/SettingsModelRouting.tsx`、`src/modules/settings/routing-cr161.ts`、`src/modules/settings/cr118-routing.css`、`src/modules/settings/index.tsx`（仅更新 `routes` 副标题文案）：严格按 `UI-CR174-v1` 重构为「置顶默认 Auto 卡 + 自定义路由组列表 + 无 Tab 精简抽屉」。
3. **验证计划（编码后）**：
   - Rust 单元与隔离网关契约测试（覆盖 `Auto` 低/中/高分发、档内故障切换、向上顺延、`Auto` 空态不暴露、自定义组顺序/流速/轮流故障切换至全失败、首输出不重放、v1/v2 无损读取）；
   - `cargo check --lib`、`tsc --noEmit`、`vite build`；
   - 软件组件隔离渲染与 `UI-CR174-v1` 成对视觉对照（1440×900 / 900×900 / 390×844 浅深双主题 + `UI-SCROLL-001` 700ms 动态滚轮验证）。

---

## 5. 取舍与风险

- **取舍**：保留顺序 / 流速 / 轮流 / 权重 4 种自定义组路由规则（按用户确认保留权重分流，仅选中权重时显示行内数字与占比），彻底移除条件覆写规则（24 条）、灵敏度小数阈值、小模型裁判、防抖轮次与离线路由试算器，显著降低认知负担与代码维护复杂度。
- **风险**：已有 CR-161 用户如果创建过自定义 `tiered` 组，升级后需保证其已有会话选择和成员不丢失——已通过 DB-CR174 §4 的「首个旧分层组三档迁入 Auto + 原组稳定 ID 保留为自定义路由组」方案覆盖。
