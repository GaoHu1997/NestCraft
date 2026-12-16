---
id: STORY-126
type: story
title: "知识候选审阅与维护"
parent: FEAT-029
---

# STORY-126：知识候选审阅与维护

- 类型：用户故事；唯一父项：[FEAT-029](../Feature/FEAT-029-知识编纂与可审阅维护.md)；需求：[CR-117](../../PRD/CR-117-知识自动组织与图检索闭环.md)；方案：[LLD-CR117](../../LLD/LLD-CR117-分特性执行与接口契约.md)。
- 来源与授权：用户2026-11-30 19:07“按推荐的执行，授权开发”。状态：设计中／待UI准入与实现。
- 目标：用户能看懂生成知识的变更、证据和风险，处理冲突／重复／缺页／模型不确定候选，并安全维护已发布知识。
- 包含：Review队列、候选diff、来源证据、接受／拒绝／重试／合并／拆分／撤销、冲突类型、结构Lint与语义Lint、孤立／稀疏／桥梁探索线索。
- 不包含：把点击处理当事实核验、自动删除用户内容、未经证据的时间事实、无限自动推理。

## 验收标准

| AC | 可观察结果 |
| --- | --- |
| AC-STORY-126-01 | Review条目显示类型、描述、影响页、sourceRefs、生成模型／规则、当前状态与可执行动作；未知／过期／无权限状态不隐藏。 |
| AC-STORY-126-02 | 接受／拒绝／重试／合并／拆分／撤销动作有幂等ID、操作者、时间和原因；重复提交不重复发布，失败保留原候选。 |
| AC-STORY-126-03 | 冲突区分source_conflict、temporal_update、stale_source、model_uncertain、duplicate_entity；没有正文／明确元数据不填写validAt/invalidAt。 |
| AC-STORY-126-04 | **部分达成**：`kb_compile_structure_lint`提供确定性孤立页、悬空wikilink、generated缺索引登记线索；仅返回有界Review线索、不改正文。语义Lint IPC返回`COMPILE_SEMANTIC_LINT_UNCONFIGURED`，语义Lint结果候选及其Review闭环尚未实现。 |
| AC-STORY-126-05 | P1相关度展示direct/shared-source/Adamic-Adar/type贡献和非校准score；社区输出算法、限制、truncated和成员；不把线索新增为事实边。 |
| AC-STORY-126-06 | 生成候选发布前再次检查源hash、grant、目标expectedHash；撤权／源改动后不可继续发布旧证据。 |

## UI准入

- 先完成UI-CR117可操作稿：队列、筛选、证据抽屉、diff、状态、冲突和洞察空态／错误／无权限／成功；继承知识工作台令牌，不新增第二公开入口。
- 采用UI-SCROLL-001 v1/700ms；长队列、diff、证据、洞察清单分别动态验证，编辑草稿、选中和焦点保持。

## 验证与状态

- 实现：`src-tauri/src/commands/kb_compile_ipc.rs`新增`kb_compile_diff`与`kb_compile_structure_lint`。结构Lint从当前`knowledge_note_index`与`kb_link`生成最多200项线索，不修改内容。
- 未实现：语义Lint只返回`COMPILE_SEMANTIC_LINT_UNCONFIGURED`；语义Review候选流程未达成AC-126-04其语义部分。
- **2026-12-01 实测**：`cargo check --lib` exit 0；知识库串行单元测试 **274 通过／0 失败／9 忽略**；编纂契约 **23/23**；生产 UI 矩阵 **12/12（516 截图、72 条滚动记录、0 JS 错误）**，覆盖冲突／过期／无权限／证据 dialog／发布分步状态。
- **契约取舍**：canonical merge 允许 `targetCanonicalId` 为空＝显式新建规范实体（设计稿原写“目标必填”）；UI 忠实呈现“留空创建”，不伪造 ID。
- **未验证**：真实模型语义与跨文档对齐质量；设计稿与生产软件未做逐场景成对截图；用户验收未进行。状态维持验证中。

## CR-129 授权后自动发布

已实现，验证中。正常项目 AI 工具 `knowledge_publish` 依据项目读写授权与来源版本排队，由后台将单个新派生页面和同代索引共同发布。旧候选保持原状态，重复提交幂等；7 项边界测试与正常 MCP／桌面发布闭环通过。用户验收未执行。[需求](../../PRD/CR-129-知识库管理与三维图谱精简.md) · [设计](../../UI/文档/UI-CR129-三维知识图谱与管理入口.md) · [专项验证](../../Test/REPORT-CR129-FEAT029-自动发布验证.md) · [集成验证](../../Test/REPORT-CR129-知识库软件集成验证.md)

- AC-STORY-126-129-01：管理移除编纂审阅菜单。本轮生成内容在具备写授权且校验通过时自动发布，发布可追踪，重复运行不产生重复发布。授权仍按项目区分读、写、删。
- AC-STORY-126-129-02：撤回权限、源版本或目标版本变化、冲突、校验失败时停止本次发布，保留旧版并记录原因。既有待审候选保持原状态。
