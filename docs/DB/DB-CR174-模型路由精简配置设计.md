# DB-CR174：模型路由精简配置与默认 Auto 组数据设计

- **归属**：`EPIC-007` → [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md) → [STORY-128 §CR-174](../Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-174-模型路由精简与默认-auto-分组重构2026-12-20待确认) / [CR-174 需求](../PRD/CR-174-模型路由精简与默认Auto分层重构.md)
- **前序基线**：[DB-CR118-模型路由组配置.md](DB-CR118-模型路由组配置.md) · [DB-CR161-模型路由规则与分层配置.md](DB-CR161-模型路由规则与分层配置.md)
- **状态**：**已实现 · 待验收**（Schema v3 与 v1/v2→v3 无损内存升格已在 `model_routing.rs` 正式落地并通过隔离测试，不自动操作用户数据库）

---

## 1. 存储介质与零 DDL 原则

- **无新增 SQLite 表、无 DDL 迁移**：继续复用既有全局配置行 `setting_default(scope='global', key='model.routing.v1')`，通过 JSON 顶层 `"version": 3` 区分精简后的结构。
- **只存稳定引用，零敏感数据**：仅保存 `providerId`、`modelId`、组标识与精简规则字段；绝不复制 API 密钥、请求端点、提示词内容或会话历史。
- **权限边界**：仅由设置中心与模型路由服务读写；前端无法直接绕过后端校验写库。

---

## 2. Schema v3 结构定义

将「系统默认 Auto 组」与「用户创建的自定义模型路由组」在模型层面清晰分离，消除 v2 中每个组都夹带整套 `tiers / rules / classifier / llmJudge` 嵌套字段的复杂度：

```jsonc
{
  "version": 3,

  // 系统内置默认 Auto 组（始终存在，固定 id = "route-auto"，name 恒为 "Auto"，不可删除、不可改名）
  "autoGroup": {
    "id": "route-auto",
    "name": "Auto",
    "enabled": true,
    "escalateOnExhausted": true,     // 本档未配置或全部不可用时，是否自动向上顺延（低 → 中 → 高）
    "tiers": {
      "low": [
        { "providerId": "PRV-02", "modelId": "deepseek-v4.1-flash" }
      ],
      "medium": [
        { "providerId": "PRV-01", "modelId": "claude-sonnet-4" },
        { "providerId": "PRV-03", "modelId": "gpt-5.2-codex" }
      ],
      "high": [
        { "providerId": "PRV-01", "modelId": "claude-opus-4" },
        { "providerId": "PRV-03", "modelId": "gpt-6.1-sol" }
      ]
    }
  },

  // 用户创建的自定义分组：全部为纯粹的模型路由组
  "groups": [
    {
      "id": "route-550e8400-e29b-41d4-a716-446655440000",
      "name": "主力编码高可用",
      "description": "按列表顺序优先，失败自动切下一个",
      "enabled": true,
      "strategy": "order",           // "order"（顺序优先）| "speed"（流速优先）| "rotate"（轮流均衡）| "weight"（权重分流）
      "members": [
        { "providerId": "PRV-01", "modelId": "claude-sonnet-4", "weight": 60 },
        { "providerId": "PRV-03", "modelId": "gpt-5.2-codex", "weight": 40 }
      ]
    }
  ]
}
```

---

## 3. 字段约束与校验规则

| 字段 | 约束 | 违反时处理 |
| --- | --- | --- |
| `autoGroup.id` / `autoGroup.name` | 系统保留常量 `"route-auto"` / `"Auto"`，保存时由后端强制规范，不可改名或删除 | 后端忽略外部篡改并拒绝删除 `route-auto` |
| `autoGroup.tiers.{low,medium,high}` | 每档 `0 ～ 16` 个成员，档内不允许重复 `(providerId, modelId)`，禁止引用路由组自身；允许全部为空（此时不在模型选择器暴露 `Auto`） | 重复或引用路由组时拒绝保存并保留草稿 |
| `groups` 数量与唯一性 | `0 ～ 64` 组；`id` 唯一且不得为 `route-auto`；忽略大小写的 `name` 唯一且不得为 `auto`（去除首尾空白后） | 重名、空名或占用 `Auto` 时内联提示并拒绝保存 |
| `groups[].strategy` | 枚举 `"order" \| "speed" \| "rotate" \| "weight"` | 非法枚举拒绝保存 |
| `groups[].members` | `1 ～ 32` 个文本模型引用；组内不重复，不允许嵌套引用路由组；`weight` 可选，存在时须为 `1 ～ 100` 整数（默认 `100`） | 空成员、重复成员或权重越界拒绝保存并保留草稿 |
| 失效成员 | 供应商停用或模型删除后继续保留原 `(providerId, modelId)` 引用，不静默清空；界面标「已失效」，运行时自动跳过 | 严格延续 DB-CR118 规则 |

---

## 4. 存量数据兼容与迁移策略（v1 / v2 → v3）

- **惰性读取升格、零破坏写回**：
  - 读取时检测到 `version: 1` 或 `version: 2`，在内存中无损映射为 `v3` 返回给前端与网关；**仅在用户显式点击「保存」时才写回 `version: 3`**，避免只读打开设置就改写用户库；
  - 损坏 JSON 或不支持的更高 `version`（`> 3`）继续显式报错并阻断保存覆盖。
- **`v1` → `v3` 映射**：
  - 生成初始空 `autoGroup`（`enabled: true`, `escalateOnExhausted: true`, 三档为空）；
  - 原 `v1.groups` 100% 原样映射至 `v3.groups`（保留原稳定 `id`、`name`、`enabled`、`strategy`、`members`）。
- **`v2`（CR-161）→ `v3` 无损映射**：
  - 若原 `v2.groups` 中存在 `mode: "tiered"` 组：
    - 将**第一个** `tiered` 组的 `tiers.{low,medium,high}.members` 成员引用迁入 `autoGroup.tiers`（并承接其 `fallbackPolicy.escalateOnExhausted`），减少已有分层用户重复配置成本；
    - 所有原 `v2.groups` 条目仍按原稳定 `id` 保留在 `v3.groups` 中（保证已有会话/编排绑定不断链）：其中 `flat` 组原样保留；原 `tiered` 组按 `high → medium → low → fallbackMembers` 合并去重为 `members`（策略取 `order`，名称若恰好叫 `auto` 则自动追加后缀如 `auto（自定义）` 以避让系统保留名）。
  - 原 `v2` 中 `strategy: "weight"` 与每个成员的 `weight`（1～100）**100% 原样无损保留**。
- **回退策略**：
  - 正式实现前若需回滚或降级，因仅改 JSON 内容不改表结构且不删除真实供应商/会话记录，只需恢复设置快照或代码分支即可。

---

## 5. 运行态内存状态（不落库）

- **轮转游标**：按 `(group_id, protocol)` 独立原子递增，进程重启归零。
- **平滑加权轮询状态**：按 `(group_id, protocol)` 独立维护平滑加权轮询（SWRR）当前权重，成员或权重变更自动重置。
- **流速 EWMA 样本**：继续复用现有 10 分钟 TTL 内存表，基于真实成功流自然采样，不发额外探测请求。
- **移除的状态**：不再需要跨轮防抖滞回状态表与小模型裁判调用缓存（降低内存与状态复杂度）。
