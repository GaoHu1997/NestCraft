# DB-CR161：模型路由规则与难度分层配置设计

- **归属**：FEAT-014 / [STORY-128](../Plan/Story/STORY-128-模型路由组与上下文保持.md) / [CR-161](../PRD/CR-161-模型路由规则与难度分层优化.md)
- **前序基线**：[DB-CR118-模型路由组配置.md](DB-CR118-模型路由组配置.md)
- **状态**：2026-12-17 已获「授权编码」，v2 配置读写已在正式源码实现；使用隔离内存库验证，不自动迁移或操作用户数据库。

---

## 1. 存储介质与兼容性原则

- **无新增 SQLite 表、无 DDL 变更**：继续复用现有 `setting_default(scope='global', key='model.routing.v1')`（保持键名稳定，靠 JSON 内 `version` 字段区分 `1` 与 `2`）。
- **只存稳定引用，零敏感数据**：只保存供应商 ID、模型 ID 与规则参数，绝不复制 API 密钥、端点地址、请求正文、对话历史或路由日志正文。
- **v1 → v2 无损向后兼容**：
  - 读取 `version: 1` 时，自动在内存中映射为 `version: 2`，原每组转换为 `mode: "flat"`，完整保留 `id`、`name`、`enabled`、`strategy`、`members`；
  - 仅在用户执行一次「保存」或「升级为难度分层」后写回 `version: 2`；
  - 损坏 JSON 或不支持的更高 `version`（`> 2`）继续显式报错，绝不静默清空覆盖用户配置。

---

## 2. Schema v2 结构定义

```jsonc
{
  "version": 2,
  "groups": [
    {
      "id": "route-550e8400-e29b-41d4-a716-446655440000",
      "name": "日常编码智能路由",
      "description": "简单问答走快模型，常规实现走均衡，复杂排障升旗舰",
      "enabled": true,
      "mode": "tiered",               // "tiered" | "flat"

      // mode = "flat" 时使用（兼容 CR-118）
      "strategy": "order",            // "order" | "rotate" | "speed" | "weight"
      "members": [
        { "providerId": "PRV-01", "modelId": "model-a", "weight": 60 }
      ],

      // mode = "tiered" 时使用：高 / 中 / 低三档独立模型池
      "tiers": {
        "low": {
          "strategy": "speed",        // "order" | "rotate" | "speed" | "weight"
          "defaultEffort": "low",     // ""（跟随会话）| "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
          "members": [
            { "providerId": "PRV-02", "modelId": "fast-mini", "weight": 70 },
            { "providerId": "PRV-01", "modelId": "flash-lite", "weight": 30 }
          ]
        },
        "medium": {
          "strategy": "weight",
          "defaultEffort": "medium",
          "members": [
            { "providerId": "PRV-01", "modelId": "sonnet-4", "weight": 65 },
            { "providerId": "PRV-03", "modelId": "codex-mid", "weight": 35 }
          ]
        },
        "high": {
          "strategy": "order",
          "defaultEffort": "high",
          "members": [
            { "providerId": "PRV-01", "modelId": "opus-4", "weight": 100 },
            { "providerId": "PRV-03", "modelId": "pro-flagship", "weight": 100 }
          ]
        }
      },

      // 跨档回退与全局兜底策略
      "fallbackPolicy": {
        "escalateOnExhausted": true,  // 低档全不可用→升中档→升高档
        "allowDowngrade": false,      // 高档全不可用时是否允许降到中档保可用
        "fallbackMembers": [          // 可选全局最后兜底模型（0～8 个）
          { "providerId": "PRV-02", "modelId": "reliable-fallback", "weight": 100 }
        ]
      },

      // 难度评估器配置
      "classifier": {
        "preset": "balanced",         // "eco" | "balanced" | "quality" | "custom"
        "lowToMedium": 0.15,          // 仅 custom 时生效，∈ [-0.5, 1.0]
        "mediumToHigh": 0.48,         // 必须严格大于 lowToMedium
        "confidenceThreshold": 0.70,  // ∈ [0.5, 0.95]
        "ambiguousDefaultTier": "medium", // "low" | "medium" | "high"
        "holdTurnsAfterEscalate": 2,  // 0～5 轮，多轮防抖滞回
        "llmJudge": {
          "enabled": false,           // 默认关闭，零额外费用
          "onlyWhenAmbiguous": true,  // 仅本地规则低置信度时触发
          "providerId": "",
          "modelId": "",
          "timeoutMs": 1500           // 500～5000ms
        }
      },

      // 条件覆写规则（按数组顺序求值，首条命中生效，最多 24 条）
      "rules": [
        {
          "id": "rule-long-ctx",
          "name": "超长上下文升至高档",
          "enabled": true,
          "when": {
            "type": "token_gte",      // "token_gte" | "has_image" | "has_tools" | "tool_errors_gte" | "keyword_any" | "regex"
            "threshold": 64000
          },
          "action": {
            "kind": "set_tier",       // "set_tier" | "pin_model"
            "tier": "high"
          }
        },
        {
          "id": "rule-tool-fail",
          "name": "工具连续出错升级排障",
          "enabled": true,
          "when": {
            "type": "tool_errors_gte",
            "threshold": 2
          },
          "action": {
            "kind": "set_tier",
            "tier": "high"
          }
        }
      ]
    }
  ]
}
```

---

## 3. 校验约束清单

| 字段 | 约束 | 违反时处理 |
| --- | --- | --- |
| `groups` 数量 | `0 ～ 64` 组，组 `id` 与忽略大小写的 `name` 均唯一 | 保存拒绝，保留用户草稿 |
| `mode = "tiered"` 成员 | 三档（`low / medium / high`）合计至少 1 个模型，每档最多 16 个、不重复；允许单档暂时为空（运行时按回退策略自动导向最近有成员的档并标注提示） | 合计为空时拒绝保存；单档为空时编辑器显示清晰提示 |
| `member.weight` | 整数 `1 ～ 100`，默认 `100`；仅 `strategy = "weight"` 时生效 | 越界拒绝保存 |
| `classifier` 阈值 | `-0.5 <= lowToMedium < mediumToHigh <= 1.5`；`0.5 <= confidenceThreshold <= 0.95`；`holdTurnsAfterEscalate ∈ 0..=5` | 越界或交叉时表单内联提示并拒绝保存 |
| `rules` 数量与正则 | 每组最多 `24` 条；`regex` 编译长度上限 256 字符、校验合法性防 ReDoS | 保存时 Rust 端编译校验，无效正则明确提示 |
| `llmJudge` | `enabled = true` 时必须选择已存在的文本模型；`timeoutMs ∈ 500..=5000` | 缺少模型时拒绝保存 |
| 失效成员 | 供应商停用或模型删除后保留原引用，不静默清空；界面标「已失效」，运行时跳过 | 严格延续 DB-CR118 规则 |

---

## 4. 运行态内存数据（不落库）

- **轮转游标**：按 `(group_id, protocol, tier_or_flat)` 独立维护，进程重启归零。
- **平滑加权轮询当前权重**：按 `(group_id, protocol, tier_or_flat)` 独立维护，成员变更即重置。
- **流速 EWMA 样本**：复用现有 10 分钟 TTL 内存表。
- **会话防抖状态**：按 `session_id` 维护 `held_tier` 与 `remaining_hold_turns`，空闲 10 分钟或会话结束自动清理。
