---
id: STORY-176
type: story
title: "新增执行器普通会话适配"
parent: FEAT-011
---

# STORY-176：新增执行器普通会话适配

> **2026-12-23 01:50 当前状态：开发中／部分验证，未完成开放验收。** 最新稳定源码 gate 5/5、broker 5/5、审批桥 18 通过、OAuth 6/6、真实 300 秒过期 1/1、cargo check/debug binary build 均 exit 0。官方 DSH rc1 经正式 workbench broker 的隔离 allow/deny/stop 测试通过，上游分别 1/0/0；AppHandle resolver 仍为测试替代，生产凭据/完整配置投影、桌面审批 UI、close 后代排空及原生绑定重启隔离未闭环。AC-13 不标通过，普通 DSH 门禁继续关闭，未替换便携版／发布。下文“尚未重跑／未执行真实 broker”均为此前检查点，当前证据以[报告最终复验](../../Test/REPORT-CR139-v3-npm与平台配置验证.md#最终稳定源码复验2026-12-23-01300150当前结论)为准。

### 2026-12-22 候选刷新与 DSH 安全门禁修复（授权开发）

- MiMo：成功的 SDK 检测/操作完成后通过 `app:settings-changed` 通知已挂载普通会话重新读取 `sdk_cli_candidates`；候选读取暂时失败时保留上次成功快照，避免误报 CLI 失效。
- DSH：已实现普通会话前置 MCP broker 安全链路，但继续保持版本与真实发行门禁关闭；当前 `0.2.0-rc.1` 不能因“已安装”直接开放。宿主启动时冻结 serverId/configuration fingerprint/tool schema，DSH 只得到受管 workbench broker 的名称与 schema；每次 `tools/call` 在 upstream 前逐次审批，并贯穿请求取消/EOF、父轮停止、权限/配置/审批 epoch 及持久 operation unknown 门禁。resources/templates/prompts 不透出。
- 验证：MiMo `sdk_detect_one` 成功通知、失败不通知、只读查询不通知 3/3。2026-12-23 真实 DSH `0.2.0-rc.1` 无 MCP 两轮/恢复合同曾在隔离 HOME + 本地 synthetic model 1/1 实际通过（0 工具、0 付费），见验证报告；该结论不证明 broker。宿主/transport 早期快照测试值 4/4、4/4、2/2、17/17 已执行，但最新 source 加入 gated OAuth refresh、CAS、真实 broker test 后尚未重新验证；最近重跑在 `driver_real_tests.rs` 发现 E0382 并停止，修复后总回归待执行。AC-STORY-176-13 的真实 broker allow/deny/stop 尚未运行，普通会话保持关闭。

> 2026-12-09 现行执行：继承用户「同意，授权编码」，按 [CR-139-v3 执行包](../../LLD/WP-CR139-v3-Kimi与Antigravity-CLI.md) 移除 ZCode、新增 Kimi，统一 npm 安装和平台模型／工具；Antigravity 已取消，无占位。UI-v3 设置与退役场景已准入，软件及真实 CLI 验证进行中，未获用户验收。下列旧方案／实际结果保留版本边界，现行增量优先。

- 类型：用户故事；唯一所属 [FEAT-011](../Feature/FEAT-011-会话历史与后台任务.md)，EPIC-006。
- 来源：[CR-139](../../PRD/CR-139-新增CLI执行器与会话适配方案.md)，用户 2026-12-04 要求详细调研并评审产出方案。
- 负责人／优先级／状态：独立工作包代理／P1／开发中；UI-v3 当前设置／退役场景已准入，其余验证依工作包记录。
- 目标：用户通过原有普通 AI 会话与 MiMo Code、Kimi Code、DSH 多轮交互，审批、停止、恢复与历史结果可信。
- 范围：MiMo／Kimi／DSH ACP 及统一事件、普通会话生命周期和现有统计组件消费；不开放平台子代理、受管任务、编排与无工具评审。
- 依赖：[STORY-174](STORY-174-新增执行器目录与实例就绪.md) 就绪与 [STORY-175](STORY-175-新增执行器能力与配置适配.md) 能力／配置受检合同。

## 验收标准

| 编号 | 可观察结果／方法 |
| --- | --- |
| AC-STORY-176-01 | 三目标独立 adapter；ACP 公共层不混 ZCode envelope；stderr 持续读取，错误帧／未知方法有界失败。握手、坏帧与反向 RPC 假进程合同通过。 |
| AC-STORY-176-02 | 身份包含实例／平台会话／原生会话／turn／attempt／generation，单会话单 in-flight；ACK 不等 done，重复乱序不串会话、不重复工具卡。多会话与迟到事件验证。 |
| AC-STORY-176-03 | 模型／权限确认后发送，正文／思考／工具用现有组件。已声明且宿主实现的审批与提问分别验证真实往返，拒绝／超时／退出按原生合同失败关闭。目标不支持提问时入口不可用，意外反向请求明确返回 unsupported 并结束，平台不代答。 |
| AC-STORY-176-04 | MiMo replay 去重且不重计，DSH resume 不清投影且不调用 load，ZCode 按锁定 wire 恢复；失败不冒充原生恢复。首轮收到线程身份即受 CAS 登记，停止后连续性实测。 |
| AC-STORY-176-05 | 停止先原生 cancel/stop 并失效 pending。DSH 当前活动取消后，加入迟到子任务与停放输入的测试，只有 close 的后代排空与持久化收敛已确认时显示已停止，并验证保留绑定后的 resume。另核验 MiMo end_turn 与取消意图冲突、Windows 进程所有权、正常退出及宿主崩溃重启，证据不足时隔离原绑定。 |
| AC-STORY-176-06 | 单轮 token、上下文 used/size、会话累计费用分开。MiMo 至少两个模型步骤与工具循环对照逐消息账本，只有完整覆盖才显示整轮合计，其余显示部分／未知。累计快照去重，缺数据与逐 token 指标保持未知。 |
| AC-STORY-176-07 | 旧 Claude/Codex/Grok、平台默认、路由组、历史搜索／草稿／后台回写保持；新目标不透出不在首期的执行入口。正反向回归通过。 |
| AC-STORY-176-08 | 事件 schema 在持久化与回读不丢，绑定兼容键和授权修订有效；升级／回退／失败可恢复历史，不直接写第三方 SQLite。数据合同、备份与回退验证。 |
| AC-STORY-176-09 | SC-139-04～08 可操作设计、版本总览及适用授权齐备后开发，浅深／宽窄成对视觉，继承中性错误与原阅读列，不增加技术重建横幅。 |
| AC-STORY-176-10 | UI-SCROLL-001 在消息、工具详情、历史与菜单验证初始、滚动、连续、700ms 停止、嵌套及焦点／光标／选区保持，有成对动态证据。 |
| AC-STORY-176-11 | 模拟 DSH 输入已入队而 RPC 返回错误、断线或后续 wake 会执行旧输入。关闭并重启平台后，原绑定仍阻止自动重发、手动重试与继续发送。只有可靠证据可解除原绑定阻断，无法核对时由用户选择新线程和是否重发，历史与草稿可回读。 |
| AC-STORY-176-13 | SDK 检测成功后已挂载普通会话刷新执行器候选；检测失败和只读查询不伪造刷新，候选读取暂时失败保留上次成功快照。DSH 只有当宿主 broker 在 `tools/call` 前审批、拒绝/未知/超时/停止均零上游副作用、清单冻结且 session close 排空，并通过锁定发行隔离测试后才可进入候选。 |

## 方案、数据与准入

[LLD-CR139 §5～10](../../LLD/LLD-CR139-执行器目录与会话适配方案.md)。复用 [DB-FEAT-001](../../DB/DB-FEAT-001-知识授权与工作台数据设计.md) 原生绑定与会话消息；事件 envelope 持久化增量尚须在实施准入前核对真实序列化／回读，若需字段须先补 DB 设计，不以通用 JSON 放行。

新目标可操作 UI 与最终 ZCode wire schema 尚未完成，**不进入开发**。UI-SCROLL-001 版本、hash 和本包容器见 LLD §7。拟实现位置为 chat/grok、品牌 adapter、binding/recovery 与现有会话组件；本轮没有实现提交、真实 CLI 测试或软件视觉证据。

## 实际结果

2026-12-04：方案草案已形成；多子智能体审查见 [REVIEW-CR139](../../调研/REVIEW-CR139-多子智能体方案评审.md)。软件 AC 全部未执行、用户验收待进行，不能把方案评审通过写成 Story 已完成。


### 2026-12-09 npm与平台唯一配置增量

安装操作统一npm，不以独立exe下载渠道替代；模型/端点/密钥引用/路由及工具/MCP/Skill/授权由平台单一来源。Kimi通过官方npm接入，ZCode退役新执行但旧历史可读。Antigravity已由用户明确取消，不实现安装／配置／发送或占位；不接独立账号或工具。以实际npm安装和平台模型/工具往返验收，源码/协议/构建检查不能代替。原直接PE/Google账号设计失效，尚未验收的软件实现必须按现行稿纠正。

### v3 当前追加验收标准

- AC-STORY-176-12：现行三目标独立 ACP driver 消费平台模型和工具；Kimi model／thinking／default 配置须获精确回执，session new／resume／close 与实际 npm 模型＋MCP 往返验证。ZCode／Antigravity 创建、切换、分叉、旧发送拒绝，历史可读，不能迁移成其他 CLI。

2026-12-09，AC-03／04／05／12 部分通过，状态验证中。MiMo 0.1.18 的平台模型与 MCP 往返、准确审批参数、批准后执行、拒绝与停止零调用、恢复同一会话和项目同名配置隔离通过，工作区已开放该精确版本。DSH 0.2.2-rc.5 的平台模型、MCP 回传和同会话恢复通过。通用 MCP 在零 ACP 审批时即可执行，拒绝和等待审批时停止未通过，故保持普通会话关闭。见 [REPORT-CR139-v3](../../Test/REPORT-CR139-v3-npm与平台配置验证.md#2026-12-09-mimo-与-dsh-平台工具会话验证)。
