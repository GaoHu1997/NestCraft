# RESEARCH-032 编排交接与逆向评估机制对照

2026-12-04 对读 GitHub 固定版本的实现或设计文档、许可证和论文摘要；定稿时补读下列四篇论文全文的相关章节及折叠内核源码。对应统一编排 v2.1 的后续方案，外部材料用于对照机制。这些资料中的效果取决于各自数据和执行条件。 [LLD-CR136-统一编排交接与逆向质量方案.md](../LLD/LLD-CR136-统一编排交接与逆向质量方案.md)

| GitHub 原件 | 可核验的机制 | 本项目的选取 |
| --- | --- | --- |
| [billion-context `README.md`](https://github.com/ranxianglei/billion-context/blob/ebc859cbddb1cd6c13423aca8bca2aacd2ea6399/README.md#L76) · [内核设计](https://github.com/ranxianglei/billion-context/blob/ebc859cbddb1cd6c13423aca8bca2aacd2ea6399/docs/architecture/kernel.zh-CN.md#L13) | 用户点名的参考。支持增量折叠、分层摘要、稳定消息 ID、按引用取回原文和检索。 | 以平台会话记录作原件，将折叠实现为可回读视图。只处理新增区间，严格保留来源及必保字段。后续 CLI 使用平台提供的读取接口。 |
| [Tekton `pipelines.md`](https://github.com/tektoncd/pipeline/blob/dff65f9f2609554fed00a6ad4cbd18c197e0ca2d/docs/pipelines.md#L1284) | 一个任务的具名 Result 可作为下游参数或条件输入。 | 节点声明出口，边声明消费字段和必需性。编排器判定缺失和版本冲突，模型只消费已选结果。 |
| [Google ADK `base_artifact_service.py`](https://github.com/google/adk-python/blob/84e103b7993417a21ff3c00729db4f074cf24883/src/google/adk/artifacts/base_artifact_service.py#L124) | `load_artifact` 可按指定版本读取，也允许以 `None` 取最新版。 | 生产运行显式固定尝试、版本和内容哈希。受影响消费者重跑使用新回执，历史消费仍指向原件。 |
| [LangGraph `checkpoint/README.md`](https://github.com/langchain-ai/langgraph/blob/8f3d009ae01c640eba5c39c9b52ba1b89069ecdd/libs/checkpoint/README.md#L19) | 记录图状态，用 `thread_id`、`checkpoint_id` 识别和恢复检查点。 | 恢复所需的任务、输入与业务状态由平台检查点持有。CLI 原生引用作为同节点返工的可选执行通道。 |
| [Aider `repomap.py`](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/repomap.py#L365) | 路径、符号及引用关系参与代码地图排序。 | 先形成用于定位的代码地图和符号入口。关键结论回读同一代源码，检查清单未覆盖的业务表面。 |
| [GitHub Spec Kit `spec-template.md`](https://github.com/github/spec-kit/blob/2a559c5e4517902884f021ca1b0d2cbfd6226c09/templates/spec-template.md#L15) | 模板要求用户故事可独立验证，列出验收场景和边界情况。 | 逆向先识别独立能力，再形成 Story 和适用 AC，按场景与证据检查验收深度。 |

| 论文 | 证据与适用范围 | 本项目的选取 |
| --- | --- | --- |
| [Lost in the Middle](https://arxiv.org/abs/2307.03172) | 在多文档问答及键值检索中，关键信息位于长上下文中段时表现常下降。 | 先给任务、关键事实和必读项，细节由消费者回读。项目仍须测交接信息的保留率。 |
| [AgentFold](https://arxiv.org/abs/2510.24699) | 在长流程网页任务中，对细节和子任务以不同粒度折叠历史。 | 过程摘要带来源范围，结构化关键字段由平台投影，引用指向封存原件。 |
| [RECOMP](https://arxiv.org/abs/2310.04408) | 在语言建模和开放域问答中验证抽取与生成式压缩，并可跳过无关材料。 | 优先做字段投影和可选文本压缩。必要字段与证据用回读验证。 |
| [RepoCoder](https://arxiv.org/abs/2303.12570) | 在仓库级代码补全中迭代检索上下文，补充其他文件里的线索。 | 代码地图负责召回，源文件回读负责验证。覆盖账本保留未命中项。 |
| [Reverse Engineering User Stories from Code using Large Language Models](https://arxiv.org/abs/2509.19587) | 1,750 段标注的 C++ 样本中，最多 200 行非空源码的子集平均 BERTScore F1 约 0.8（文本语义相似度，并非业务事实集合的精确率／召回率），示例有助于部分模型。 | 以可复核的小分片识别行为，归并到独立业务能力，再对全仓 Story、AC 与设计进行盲测。论文没有验证 NestCraft 的全仓、跨语言重建或 90%／95%／98% 表现。 |

本地应用范围、文件和许可证已逐项核对。采用机制设计，外部仓库没有成为本项目依赖。历史复测的召回率与本次提议的分层 F1 使用不同口径，保留原指标做同口径对照。 [复测 D](../Test/REPORT-CR032-统一编排CLI逆向复测-20261204D.md) · [现行盲测要求](../PRD/CR-032-需求设计与代码双向变更及高保真逆向.md#5-只有代码的高保真重建)

用户给出的仓库地址末尾为 `billion-contex`，实际仓库名为 `billion-context`。本轮读取固定提交的 README、架构、内核和作者的分层增量压缩论文稿。作者的压缩率、费用和召回数据属于该仓库的自测。此处仅用其设计机制，采用平台持有会话原件的折叠接口。 [模型驱动的分层增量压缩](https://github.com/ranxianglei/billion-context/blob/ebc859cbddb1cd6c13423aca8bca2aacd2ea6399/paper/模型驱动的分层增量压缩-免训练多代上下文管理.md)


## v2.0 最终论证（2026-12-04）

本次补读实际取得的原件：AgentFold v1、Lost in the Middle v3、RECOMP v1、用户故事逆向论文 v1 的 HTML 全文；重点核对以下章节。RepoCoder 本轮维持此前摘要级证据。没有运行外部训练、代码或 benchmark，也没有把外部性能当成本项目结果。

| 问题与原件位置 | 核对结果 | 本项目裁决及代价 |
| --- | --- | --- |
| [billion-context unit-projection.ts](https://github.com/ranxianglei/billion-context/blob/ebc859cbddb1cd6c13423aca8bca2aacd2ea6399/kernel/src/unit-projection.ts) 与 [state.ts](https://github.com/ranxianglei/billion-context/blob/ebc859cbddb1cd6c13423aca8bca2aacd2ea6399/kernel/src/state.ts) | 投影逻辑显式处理受保护消息、工具消息配对、轮次边界；状态保存块和原始消息引用映射。 | 采纳稳定ID、配对边界、分层块和原件回读；不引入其整个代理／内核。平台保存自己实际采集的原件，不承诺CLI未公开内容可恢复。代价是需要适配器完整度标记及读取测试。 |
| [AgentFold §3.2–3.4](https://arxiv.org/html/2510.24699v1) | 多尺度摘要保留近期交互；§3.4 明确训练轨迹生成与拒绝采样，并指出仅提示词难以可靠获得所需结构响应。 | 采纳增量多层视图，不把其训练后指标外推到通用CLI。Schema／引用校验失败时回到结构字段和原文导航；语义正确性另核验。 |
| [RECOMP 方法与实验](https://arxiv.org/html/2310.04408v1) | 抽取式／生成式压缩围绕检索材料与任务相关性，涉及训练及下游任务评估。 | 交接按消费者任务投影，必需义务和原件指针不受相关性排序删除。压缩率只作测量项，不设未经证明的固定省token承诺。 |
| [Lost in the Middle §2–5](https://arxiv.org/html/2307.03172v3) | 长上下文信息使用依位置和任务变化，增加检索材料不总增加效果。 | 提示包前置任务／义务／冲突，正文按需回读；拒绝用UTF-8字节硬上限代替模型token能力。 |
| [用户故事逆向论文 §III-D、§V](https://arxiv.org/html/2509.19587v1) | 0.8是采用 bert-base-uncased 的 BERTScore F1；作者讨论来自竞赛代码、自包含C++片段和主观标注的外部有效性限制。 | 全仓按实体及原子事实匹配；向量相似度仅辅助匹配。完整原资料与源码可证子集同时给分母，不把不可恢复项静默剔除。 |
| 本仓库 [store.rs](../../src-tauri/src/commands/orchestration/store.rs)、[run.rs](../../src-tauri/src/commands/orchestration/run.rs) 与DB物理模型 | 事件seq全局递增；运行输入、终态attempt不可修改，execution_*是执行权威。 | preflight和折叠以追加事件发布；新返工attempt产生新session，CAS发布头引用既有执行fence。代价是恢复对账必须覆盖文件／DB的提交间隙。 |

方案中没有采纳“摘要即完整事实”“原生resume必然恢复全部内部上下文”“一次扫描穷尽业务”“加权均分即可代表恢复质量”。理由分别是语义失真不可由哈希排除、CLI可能自行压缩、静态入口不等于业务语义、均分会掩盖整层漏项。选择可见记录完整度、双通道返工、单调覆盖账本及最弱项定级，增加验证成本以换取可定位的失败边界。

**论证结论。** 现有统一编排和版本化文件引用可作为承载基础；需要新增的实质能力是 preflight、可回读平台会话、受约束折叠、返工调度与一致性对账、结构化逆向候选及独立评分。最终建议具备明确接口和故障验收矩阵，尚无本项目全仓实验可以证明达到90%／95%／98%。所有新增评分门槛及预算建议均需在实际验收前冻结，不能在看到结果后调参提档。
