# LLD-CR161：模型路由难度分层与条件规则引擎技术方案

- **关联需求**：[CR-161](../PRD/CR-161-模型路由规则与难度分层优化.md) / FEAT-014 / [STORY-128](../Plan/Story/STORY-128-模型路由组与上下文保持.md#cr-161-路由规则重构与高中低难度分层2026-12-17待确认)
- **数据设计**：[DB-CR161](../DB/DB-CR161-模型路由规则与分层配置.md)
- **UI 设计基准**：[UI-CR161-v1](../UI/文档/UI-CR161-模型路由规则与难度分层设计.md)
- **状态**：2026-12-17 已获用户「授权编码」，正式实现及集成验证中；仅 FEAT-014/STORY-128，未发布。

---

## 1. 现状与受影响模块

### 1.1 现有实现（CR-118 / CR-122）
- 配置与候选：`src-tauri/src/commands/model_routing.rs`（`setting_default` 键 `model.routing.v1`，仅支持 `order` / `rotate` / `speed` 与扁平 `members`）。
- 本地网关：`src-tauri/src/commands/model_routing_gateway.rs`（仅监听 `127.0.0.1:0` 的 loopback HTTP 转发器，提供首输出提交边界、连接探针、私有续接绑定检查与 EWMA 流速采样）。
- 设置前端：`src/modules/settings/SettingsModelRouting.tsx` 与 `src/modules/settings/cr118-routing.css`。
- 消费者：`model_route.rs`、`executor_capabilities.rs`、`dispatch.rs`、`platform_agent.rs`、`subagent.rs`、`orchestration/planner.rs`（全部经由 `__route_groups__` 与 `route-*::protocol` 虚拟标识接入）。

### 1.2 明确不改的边界
- **不改变虚拟供应商协议契约**：`ROUTE_PROVIDER_ID = "__route_groups__"` 与 `route-<id>::openai|anthropic` 保持完全不变，确保平台会话、CLI 派发、子智能体继承与编排节点零破坏兼容。
- **不改变首输出不可重放与同协议原则**：首个有效内容/思考/工具调用输出后立即提交，后续永不重放；禁止跨协议转换；禁止截断历史凑窗口。
- **不改 CR-059 CLI 单独任务槽**：`SettingsSdk.tsx` / `CliRoute.tsx` 保留原功能边界。

---

## 2. 核心架构：三阶段路由决策管线

在 `model_routing_gateway.rs` 收到本地转发请求并完成请求体大小/认证校验后、正式发起上游 HTTP 请求前，执行以下确定性三阶段管线（耗时目标 < 1ms，不持 DB 锁）：

```text
原始同协议请求（messages / system / tools / attachments / session_id）
  │
  ▼
[阶段 1：请求特征提取]
  提取：估算 input_tokens、是否含图片、是否含 tools 定义、最近工具错误计数、
       末轮用户文本 + 必要上下文摘要、是否携带私有续接标识
  │  └─ 若携带私有续接标识（previous_response_id / conversation / thinking signature）
  │     → 直接走 CR-118 既有原成员身份锁死逻辑，跳过重选档位
  ▼
[阶段 2：目标档位决策（仅 mode = "tiered" 时）]
  2.1 条件覆写规则（按用户排列优先级顺序求值，首条启用且命中的规则短路生效）
      - 上下文长度阈值（estimated_tokens >= N）
      - 多模态图片附件（has_image == true）
      - 工具调用 / 代理模式（has_tools == true）
      - 工具连续失败升级（recent_tool_errors >= N）
      - 关键词 / 正则匹配（末轮用户文本）
  2.2 会话防抖滞回检查（Hold Turns）
      - 若会话最近因高难/工具失败升档且剩余保持轮次 > 0，则至少维持 high 档（可配置）
  2.3 本地多维加权评分（未命中条件规则时）
      - 计算 10 项核心特征维度加权得分 S ∈ [-0.5, 1.5]
      - 结合灵敏度预设（eco / balanced / quality）对应边界 (T_low, T_high) 映射档位
      - Sigmoid 置信度校准：conf = 1 / (1 + exp(-k * dist_to_boundary))
      - 若 conf < confidence_threshold：
          ├─ 若启用「可选小模型裁判」且未超预算 → 发起短超时（≤ 1500ms）单轮三分类请求
          └─ 否则（或裁判超时/失败）→ 落入 ambiguous_default_tier（默认 medium）
  │
  ▼
[阶段 3：候选队列组装、硬约束过滤与档内负载均衡]
  3.1 组装有序池序列：
      - 主目标档（如 medium）
      - 跨档顺延链（按 escalate_on_exhausted 配置：low→medium→high；可选 allow_downgrade：high→medium）
      - 全局兜底池（fallback_members，可选）
      - 去重保留首次出现位置
  3.2 硬约束前置过滤：
      - 同协议匹配（Chat / Responses / Anthropic）
      - 成员有效且供应商启用
      - 上下文窗口 >= estimated_tokens * 1.1（安全余量）
      - 视觉能力（若 has_image）、工具调用能力（若 has_tools）、思考档位兼容
  3.3 档内负载均衡排序：
      - order：保持用户排列顺序
      - rotate：按 (group_id, protocol, tier) 维度原子轮转游标
      - speed：按近期 10 分钟内成功流输出 token/s（EWMA）降序，未知/过期周期性自然采样
      - weight：平滑加权轮询（Smooth Weighted Round-Robin，按成员权重 1～100 分配）
  │
  ▼
[上游转发与首输出前故障转移]（复用 CR-118 既有提交边界与连接探针）
```

---

## 3. 本地多维难度评分设计（零依赖、可解释）

所有维度均基于纯 Rust 内存计算（支持中英文词表与结构化特征），既可用于后端网关实时路由，也可通过同步 IPC `model_routing_simulate` 供前端「路由试算器」调用，保证前后端试算结果 100% 一致：

| 维度 | 权重 | 检测特征（中英双语） | 分值区间 |
| --- | --- | --- | --- |
| 推理与深度分析（`reasoning`） | 0.22 | 证明、推导、根因分析、架构设计、权衡对比、prove / theorem / root cause / architecture | `0.0 ～ 1.0` |
| 代码与工程密度（`code_density`） | 0.18 | 代码块（```` ``` ````）、函数/类定义、堆栈跟踪、diff 片段、SQL/Rust/TS 语法特征 | `0.0 ～ 1.0` |
| 多步规划与拆解（`multi_step`） | 0.14 | 编号步骤、阶段拆分、先…再…最后、完整实现与验证、step 1 / end-to-end / refactor | `0.0 ～ 0.8` |
| 上下文与输入规模（`token_scale`） | 0.14 | 短输入（< 80 tok 负分）、中长输入（500～4K）、长上下文（> 12K 强正分） | `-0.6 ～ 1.0` |
| 工具与代理复杂度（`agentic`） | 0.10 | 请求携带工具定义、多轮工具历史、修复/调试/部署/审查类指令 | `0.0 ～ 1.0` |
| 约束与格式严格度（`constraints`） | 0.08 | 性能复杂度、严格 JSON/Schema、兼容性约束、边界条件枚举 | `0.0 ～ 0.7` |
| 领域专业术语（`domain_tech`） | 0.06 | 并发锁、分布式、编译器/LSP、内存模型、安全漏洞、数据库事务 | `0.0 ～ 0.8` |
| 简单意图抑制（`simple_signal`） | 0.08 | 翻译、润色、总结、解释概念、生成示例、你好/什么是/怎么拼 | `-1.0 ～ 0.0` |

### 3.1 灵敏度预设边界

| 灵敏度预设 | 低→中边界 `T_low` | 中→高边界 `T_high` | 置信度门槛 | 适用偏好 |
| --- | --- | --- | --- | --- |
| **省流优先（`eco`）** | `0.24` | `0.62` | `0.65` | 尽量走低/中档轻量模型，仅明显高难才升旗舰 |
| **均衡默认（`balanced`）** | `0.15` | `0.48` | `0.70` | 日常研发推荐，简单问答走低档、编码走中档、架构排障走高档 |
| **质量优先（`quality`）** | `0.06` | `0.34` | `0.75` | 更积极使用高档旗舰模型，优先保障复杂编码准确率 |

> 说明：上述权重与阈值均为设计默认参数，可随用户配置覆盖，不承诺单一固定值适用于所有业务场景；正式实现阶段应配套基准样例集做离线回归测试。

---

## 4. 新增与演进 IPC 接口契约（草案）

保持原有三个命令向后兼容，新增一个纯只读试算命令与一个路由决策观测查询：

| IPC 命令 | 输入 | 输出 | 说明 |
| --- | --- | --- | --- |
| `model_routing_list` | 无 | `RouteConfigV2` | 读取配置；遇到 v1 自动内存升格为 `mode: "flat"` 返回，不破坏旧库 |
| `model_routing_save` | `RouteGroupV2` | `RouteConfigV2` | 事务校验并落盘；校验三档成员、权重范围、条件规则合法性与裁判模型存在性 |
| `model_routing_delete` | `id: String` | `RouteConfigV2` | 保持原逻辑 |
| `model_routing_speeds` | 无 | `Vec<SpeedSample>` | 保持原逻辑，返回 10 分钟内有效流速样本 |
| `model_routing_simulate`（新增） | `{ groupDraft: RouteGroupV2, prompt: String, estimatedTokens?: number, hasImage?: boolean, hasTools?: boolean, recentToolErrors?: number, protocol?: "openai" \| "anthropic" }` | `RouteSimulationResult` | **纯本地离线演算**，返回命中规则/各维度得分/置信度/判定档位/选中模型/档内策略/过滤原因/完整回退链，零网络请求 |

### 4.1 候选窗口与思考档位派生规则（面向模型选择器）
- 在 `mode = "tiered"` 路由组下，为模型选择器计算保守能力元数据：
  - 有效成员集合 = `low ∪ medium ∪ high ∪ fallback` 中启用且协议兼容的成员；
  - 只要任一档存在至少 1 个有效成员，该路由组即出现在「路由组」虚拟供应商列表中（单行原组名，继承 CR-122）；
  - 保守窗口取组内有效成员的最大可行窗口下界（运行时单次请求仍严格按实际候选成员窗口过滤）；
  - 当选中的目标档位配置了「档位默认思考强度」且用户在会话中设为「跟随路由/自动」时，网关应用该档位思考映射；若用户显式手选了思考档位，则优先尊重用户选择并做能力兼容过滤。

---

## 5. 防抖滞回与会话状态边界

- 进程内新增 `SessionTierState`（仅存内存，随会话结束或空闲 10 分钟自动回收，不落库、不存正文）：
  - `session_key: String`
  - `held_tier: Option<DifficultyTier>`
  - `remaining_hold_turns: u8`
  - `consecutive_tool_errors: u8`
- 当用户手动新建会话或切换路由组时自动清空对应滞回计数。
- 路由决策摘要（仅含 `tier`、`matched_rule_id`、`selected_provider_id`、`selected_model_id`、`fallback_count`、`confidence`，**不含任何提示词正文或凭证**）可按需随运行态回执推送给当前会话用于只读展示。

---

## 6. 分阶段实施顺序与验证计划（待授权后执行）

1. **阶段 A（数据与评分内核）**：在 `model_routing.rs` 实现 v1→v2 兼容结构、多维本地评分器、条件规则求值器、权重/防抖调度与 `model_routing_simulate` 命令；编写 30+ 项确定性 Rust 单元测试（中英样例、边界灵敏度、平滑权重分布、防抖滞回、v1 无损反序列化）。
2. **阶段 B（网关集成）**：在 `model_routing_gateway.rs` 接入三阶段决策管线与跨档回退链，复用既有 loopback 连接探针、首输出提交边界与私有续接保护；验证 429/503 跨档顺延与已输出不重放回归。
3. **阶段 C（前端设置重做）**：严格对照 `UI-CR161-v1` 重构 `SettingsModelRouting.tsx` 及样式，接入三档编辑、条件规则排序、灵敏度预设、内嵌试算抽屉与 `UI-SCROLL-001` 动态显隐，并执行同视口浅/深/窄屏成对视觉对照。

### 6.1 回退策略
- 存储键继续沿用 `setting_default`；v2 写入时对未启用分层的组保持 `mode: "flat"` 最小字段，若需回滚只需还原网关调度分支，不删除任何真实供应商或会话历史。

## 7. 2026-12-17 正式落地与实际取舍

- 已实现v2配置、八维本地评分、三档候选链、SWRR/轮转/自然采样、条件规则、可选裁判、只读试算IPC和真实设置抽屉；用户授权仅该Feature，未发布。
- 试算克隆网关调度状态并复用排序函数，默认4096输出预算计入窗口；不推进真实游标，不联网。它是当前快照演练，不承诺未来并发/会话保持/上游故障下必然选同模型。
- 分层虚拟候选窗口改为最大可行成员窗口、视觉取任一成员；真实请求逐模型复检。显式思考保持共同wire映射交集，各档建议由网关在没有客户端显式设置/私有续接时按实际模型应用；不抬高输出预算。
- 工具连续失败遇最近成功即终止，工具结果不作为用户关键词来源；高档保持按父会话/子代理/代次隔离，停止与切组清除。精确Chat/Responses/Anthropic API密钥选择遵守原模型范围。
- 最终本地验证：TypeScript/Vite exit0，Rust 契约 42 通过/1 忽略，真实试算回执 43 通过/1 忽略（正式 `simulate_with_candidates` 的 4 条八维回执），真实组件 78/78、14 组成对截图（1440/900/390 各自浅深，列表与抽屉）。实网裁判、原生 Tauri 命令层/用户 DB、外部供应商与全部原生视觉矩阵未验，见[正式报告](../Test/REPORT-CR161-模型路由分层实现验证.md)。
