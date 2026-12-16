---
id: STORY-119
type: story
title: "知识库绘图编辑"
parent: FEAT-009
---

# STORY-119：知识库绘图编辑

- 类型：用户故事
- 唯一所属 Feature：[FEAT-009 知识库目录与正文阅读](../Feature/FEAT-009-知识库目录与正文阅读.md)
- 需求：[PRD-003](../../PRD/PRD-003-知识库绘图能力.md)；方案：[LLD-FEAT-009](../../LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md#story-119-知识库绘图闭环)
- 来源与授权：用户 2026-11-27 对综合方案回复「执行吧，授权开发」；范围锁定为该方案中 FEAT-009 的本地脑图/流程图首批。本工作包只处理一个 Feature。
- 负责人：主代理；优先级：P0；状态：**已实现，验证中／待验收**。
- 目标：作为知识库使用者，我希望在库内创建并继续编辑脑图与流程图，以便将资料整理为可维护、可独立分享的视觉结构。
- 本次包含：`.mind.json`／`.flow.json` 文件、编辑器、撤销重做、保存与冲突处理、关闭重开和 PNG/SVG 导出。一个“新建绘图”入口包含脑图/流程图两种文件类型。
- 不包含：Office 编辑、格式无损互转、`.xmind`／`.drawio` 导入、协同、图形全文索引、Mermaid、AI 生成或跨 Feature 需求。

## 验收标准

- **AC-STORY-119-01 新建**：从知识树的“新建”菜单选择“脑图”或“流程图”时，在当前受管目录创建相应格式文件；同名、禁用知识库、不可写来源不能静默覆盖或落入别的目录。
- **AC-STORY-119-02 类型操作**：脑图支持新增/编辑/删除节点、父子结构及撤销重做；流程图支持新增/编辑/删除节点与连线及撤销重做。两种模式提供各自的操作提示与格式标签。
- **AC-STORY-119-03 本地保存与重开**：选择保存后关闭并重开同一图，内容、脑图层级/流程图节点连线、布局和可保存属性一致；保存过程不联网；草稿不修改其它知识文件。
- **AC-STORY-119-04 冲突与异常**：如果原文件被外部修改、删除、损坏、格式版本未知或超过限制，不覆盖源文件；显示明确错误且仍可导出/保留编辑草稿（支持范围以内）。
- **AC-STORY-119-05 导出**：两类图均可将当前内容导出为 PNG 或 SVG；导出是副本，不替换可编辑原件。
- **AC-STORY-119-06 界面准入/一致**：UI-FEAT009-DRAW-v1.1 覆盖 1440×900、1100×700、390×844，浅/深主题、脑图/流程图、空白/编辑/未保存/已保存/冲突/导出/只读状态；软件实现以该 UI 的核定资源指纹为准，同条件提供逐场景视觉对照，不宣称未核对页面。
- **AC-STORY-119-07 滚动**：UI-SCROLL-001 适用于文件树、工具栏溢出、节点/属性面板与对话框；验证初始隐藏、实际滚动显示、停止 700ms 隐藏、嵌套隔离与编辑状态保持。

## UI 准入与实现包

- 可操作设计：[固定公开设计入口](../../UI/仿真原型UI.html?design=knowledge-diagrams)，资源 [knowledge-diagrams/index.html](../../UI/knowledge-diagrams/index.html)；版本 UI-FEAT009-DRAW-v1.1。主题、视口和状态见 [交互规范](../../UI/文档/UI-FEAT009-DRAW-知识库绘图编辑.md)。
- UI-SCROLL-001：采用 UI-CR049-v1，源指纹 `b614ae94cde47545fc7240145b942d64567331d7f74aa59fd4982051f0f7b67e`；区域为目录树、窄屏/图编辑器滚动、属性/操作面板。按 AC-07 动态验证。
- 授权：明确编码指令，2026-11-27；范围为上述 STORY-119。工作区其它未提交变更不属于本工作包。
- 数据：不需数据库变更。文件包见 LLD；采用现有知识库授权边界及安全本地文件提交接口。
- 允许修改：`docs/PRD/PRD-003-知识库绘图能力.md`、本 Story、`docs/LLD/LLD-FEAT-009-知识资料编辑与绘图方案.md`、`docs/UI/knowledge-diagrams/**`、`docs/UI/文档/UI-FEAT009-DRAW-知识库绘图编辑.md`、唯一设计索引/入口及对应的 `src/modules/knowledge/**`、`src/api/index.ts`、`src-tauri/src/commands/**`、`src-tauri/src/lib.rs`、`package.json` 与锁文件、对应第三方许可文件、Story 验证文档/截图。不得改写其它 Feature 或清理已有差异。

## 实现位置与验证状态

- 实现：`src/modules/knowledge/DiagramEditor.tsx`、`diagramEngines.ts`、`diagramModel.ts`、`knowledge-diagram.css`、`src/api/index.ts`、`src-tauri/src/commands/knowledge.rs`、`knowledge_files.rs` 与 `src-tauri/src/lib.rs`。第三方许可在 `public/third-party/diagrams/`。
- 验证：[REPORT-STORY119](../../Test/REPORT-STORY119-知识库绘图实现与验证.md)；浏览器组件 16 组检查及真实隔离 Tauri/WebView2 主流程 24 项检查通过，前端构建、隔离 Rust 桌面构建通过，知识命令定向单测 28/28 通过；`git diff --check` 通过。
- 验收结论：AC-01～05 的既定覆盖通过；AC-06 未完成完整工作台逐场景成对视觉核验，AC-07 只覆盖编辑器属性面板的滚动行为。故状态为**已实现，验证中／待验收**，编码授权不代表用户验收。
