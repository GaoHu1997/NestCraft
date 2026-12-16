---
id: EPIC-023
type: epic
title: 项目空间与需求研发闭环
status: 待澄清
---

- 类型：Epic
- 目标用户与价值：研发使用者能在工作台为本地代码目录建立编码项目，把需求、设计、验证与验收串成可追溯的链路，避免需求与实现对不上。
- 范围与边界：包含项目创建与工作区导航、需求树（Epic→Feature→Story）维护、验收标准与验证记录、逆向候选的独立评审入口；不包含 AI 会话执行、知识库检索与服务器运维，这些分别属于其他 Epic。
- 整体验收：使用者可从项目入口进入需求树，层级挂载正确；每条 Story 有可执行的验收标准与验证记录；逆向候选与正式需求分离，不自动写入正式需求。
- 建模依据：docs/PRD/PRD-001-个人Agent界面需求.md、docs/PRD/PRD-002-需求派发与自主执行.md、docs/LLD/LLD-CR069-平台主代理运行时实现.md、docs/DB/DB-FEAT-001-知识授权与工作台数据设计.md；代码 src-tauri/src/commands/projects.rs、src-tauri/src/commands/ai_tools.rs、src/modules/projects/。

## 子项
- FEAT-058 项目创建与工作区导航（本 Epic 直属，文档见同目录）
- FEAT-059 需求维护、验收与逆向评审（本 Epic 直属，文档见同目录）
