# BUG-070：逆向取证 logicalDesign 强校验与超长单行 JSON 组导致取证节点频繁失败

- 类型：缺陷修复（逆向取证／`frozen_facts` 提示词、归一化与校验）
- 日期：2026-12-28（Asia/Shanghai）
- 唯一实施归属：[FEAT-005 项目接管与逆向草稿](../Plan/Feature/FEAT-005-项目接管与逆向草稿.md)／[STORY-142 纯源码语义需求候选生成](../Plan/Story/STORY-142-纯源码语义需求候选生成.md#cr207)（关联 [CR-207](CR-207-逆向需求统一格式与逻辑设计.md)）
- 来源与编码授权：用户反馈部署目录 `D:\devlop\NestCraft_portable` 中 `flow-6728a23e8dbf44a485b7836657352458` 经常失败；只读核查便携版 `workbench.db` 与运行产物定位根因后，用户明确回复「授权修改代码」（2026-12-28）。
- 授权范围：仓库后端逆向取证生成、信封归一化、逻辑项长度校验与修复提示词定位（`reverse_facts.rs`、`reverse_coverage.rs`、`runtime.rs`）、测试与关联文档同步；**不包含**替换便携版 `NestCraft.exe`、修改便携版数据库或业务项目目录、触发真实付费全仓模型运行、Git 提交推送或发布。
- UI / DB 适用性：纯后端模型协议与校验修复，无用户界面、交互或持久化表结构变更；UI 与 DB 不适用。
- 状态：已实现（`cargo check --lib --tests --offline` 通过；隔离原生 Rust 测试 68/68 与真实便携版运行离线回放通过；真实模型端到端复跑、便携版替换与用户验收未执行）

## 1. 现象与复现证据

便携版 v0.0.18 数据库 `D:\devlop\NestCraft_portable\data\db\workbench.db` 中，项目 `broker`（`D:\work\Trust.Service.Broker`）的 `flow-6728a23e8dbf44a485b7836657352458`（模板 `reverse@7`，含 CR-207 标准逻辑设计校验）在 `flowrun-2b1724139e8b4ad1b83713475efaed0e` 运行中：

1. `scan` 与 `evidence-interaction`（1 组、约 6 KiB）首轮成功。
2. `evidence-integration` 连续 3 轮（1 次初跑 + 2 次自动修复 `maxAttempts=2`）失败：
   - attempt 0（18,632 字节）：单行 JSON 第 2961 字符多一个 `}`，且 `logicalDesign` 含附加空键 `"branchesNote": null`，报 `frozen_facts_invalid：response_must_be_one_json_object`；
   - attempt 1（11,047 字节）：`behavior` 文本内嵌未转义英文双引号 `"Starting with SkyWalking enabled."`，报 `frozen_facts_invalid：response_must_be_one_json_object`；
   - attempt 2（22,249 字节）：语法合法，但全部 8 条 `fact` 的 `logicalDesign.precision` 被模型输出为单个说明字符串而非字符串数组，报 `frozen_facts_invalid：logicalDesign.precision_array_required`，耗尽修复次数失败。
3. `evidence-service`（3 组）连续 3 轮失败：
   - attempt 0（95,406 字节）：group 0 在 `logicalDesign` 内多写 `"unknowns"` 数组触发 `logicalDesign_unknown_field`；group 1（30,005 字节）单行 JSON 数组引号错位；
   - attempt 1（47,159 字节）：group 0 漏写顶层 `dispositions` 触发 `dispositions_array_required`；group 1 因 `steps` 含 3 字步骤 `"初始化"` 未过 4 字门槛；
   - attempt 2（82,347 字节）：group 0 因 `inputs` 含 3 字业务名词 `"批次号"`、`"发送方"`、`"接收方"` 触发 `frozen_facts_invalid：logicalDesign.inputs_specific_text_required`；group 1 全部 8 条 `fact` 的 `logicalDesign.precision` 为单个字符串，耗尽修复次数失败。
4. 下游 `extract`、`documents-fork`、`prd`、`lld`、`db`、`ui`、`documents-merge`、`score`、`end` 全部因等待上游取证失败而 `blocked`，整次运行 `failed`。

## 2. 根因

1. **提示词 JSON 模板缺少 `logicalDesign` 结构示例**：`reverse_facts.rs` 的 `FACTS_INSTRUCTIONS` JSON 骨架未展示 `epicTitle`、`featureTitle`、`storyTitle` 与 `logicalDesign` 六个数组的键值形态，模型仅凭末尾文字说明高频将单条 `precision` 输出为字符串，或将 `unknowns`／`*Note` 误放入 `logicalDesign` 对象内。
2. **逻辑设计项 4 字符硬门槛误杀合法 2～3 字中文业务名词**：`reverse_coverage.rs` 的 `logical_item_valid` 一刀切要求 `chars().count() >= 4`，导致 `"批次号"`、`"发送方"`、`"接收方"`、`"初始化"` 等合法具体业务词触发整组报废。
3. **v6/v7 仍沿用 v5 的 16-surface 大分组上限**：加入 `logicalDesign` 六个数组后，16 个 surface 单次输出膨胀至 20～35 KiB 单行 JSON，大幅抬高模型括号错位、引号未转义及输出截断漏写 `dispositions` 的概率。
4. **信封归一化零容错且重试提示词无定位诊断**：`normalize_facts_envelope` 未对模型 `frozen_facts` 答复中无歧义的单字符串逻辑项、`logicalDesign.unknowns` 错位及单 surface 完整覆盖时的 `dispositions` 缺省做收敛；`checked_response` 丢弃了 `serde_json` 行列号与违规 `facts[i]` 索引，`frozen_retry_prompt` 不附带定位诊断与上次错误片段，导致模型盲目重跑几万字 JSON。

## 3. 修复目标与验收标准

- **AC-BUG-070-01（提示词与分组源头抑制）**：v6/v7 标准取证提示词明确给出含 `epicTitle`、`featureTitle`、`storyTitle` 及 `logicalDesign` 六个字符串数组的 JSON 结构模板、严禁额外键与非转义英文双引号约束；v6/v7 标准取证每组上限收敛为 8 个 surface（56 KiB 提示词目标），v5 旧分组上限（16 个 surface / 88 KiB）与既有行为完全保持。
- **AC-BUG-070-02（信封无损归一化容错与覆盖不伪造）**：仅在 v6/v7 标准取证（`allow_unresolved_empty_facet=true`）的 `frozen_facts` 信封层做可逆格式收敛，v5 原合同与下游 `capability_shard` / `requirements_candidate` 严格校验保持：① `logicalDesign` 六字段若为有效具体说明单字符串（≥4 字符且通过 `logical_item_valid`）包装为单元素字符串数组；空串、过短泛词或非字符串仍拒绝；② `logicalDesign` 内误放的 `"unknowns"` 字符串归并至同条 `fact.unknowns` 后移除，值为 `null` 的附加注释键清理；③ `errors` 中仅含 `condition` 与 `result`/`then` 两个非空字符串字段的对象无损转为带字段标签文本（`condition：… → result/then：…`），其他对象和非法元素仍拒绝；④ **缺失顶层 `dispositions` 一律拒绝，不根据 `facts.surfaceIds` 自动生成 `covered`**，避免将列出入口误判为完整覆盖。
- **AC-BUG-070-03（合法短业务词放行与泛词/序号拦截）**：`logical_item_valid` 允许 ≥2 个字符且至少含 2 个非数字字母/汉字有效字符的具体业务词（如 `"批次号"`、`"发送方"`、`"接收方"`、`"初始化"`、`"本金"`），继续严格拒绝空串、纯标点/序号（含 `"1."`、`"12."`）、空泛占位词（`"输入"`、`"输出"`、`"字段"`、`"参数"`、`"结果"`、`"未知"`、`"无"`、`"TODO"` 等）以及无具体说明的 `"待核验"`／`"不适用"`。
- **AC-BUG-070-04（精准修复诊断与真实失败样本验证）**：JSON 解析失败与标准字段校验失败保留原有错误码前缀，并附加精确行列号/错误附近片段或违规 `facts[i]` 定位信息供重试提示定向修复；用本次便携版真实失败落盘样本回放验证所有目标格式偏差均可收敛并端到端合成合法 v6 候选，且既有 CR-207 及 v5 负例契约保持不退化。
- **AC-BUG-070-05（单组失败不连坐且不伪造成功）**：v6/v7 取证中单组输出校验失败且修复耗尽时，将该组已分配 surface 明确记为 `unresolved`（保留缺失原因与完整分母），不沿未校验结果继续、不阻断其他已成功组检查点复用；`frozen_retry_prompt` 保持通用并仅传递已带定位信息的错误文本（不向 scan 强加 facts 专属格式要求）。
