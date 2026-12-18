---
id: STORY-109
type: story
title: "记忆管理界面"
parent: FEAT-026
---

# STORY-109：记忆管理界面

- 类型：用户故事（界面）
- 所属 Feature / PRD：[FEAT-026](../Feature/FEAT-026-个人记忆层.md)／[CR-092](../../PRD/CR-092-个人记忆层与默认记忆库.md)
- 来源与确认依据：同上（正式编码授权）。
- 负责人 / 优先级 / 状态：主代理／P1／开发中
- 目标：作为用户，我能看到 AI 记住了我什么，能搜索、编辑、删除并追踪来源，做到可控可纠错。
- 本次包含：`src/modules/memory/`（`MemoryPane.tsx` 页签容器＝列表/画像/统计；`MemoryList.tsx`；`MemoryProfile.tsx`）、`src/theme/memory.css`；接线 invoke 命令（LLD §4.3）；知识库页或侧栏入口。不包含：后端命令实现（在 STORY-106 提供）。
- UI 准入（涉及界面，强制）：
  - 场景/状态：记忆列表（有/无数据/加载/错误）、按 kind/status 筛选、搜索、条目详情（内容/来源/重要度/时间）、编辑、删除（软/硬）、画像页（字段+摘要）、统计、深色、窄屏。
  - 可视设计资源与版本：`docs/UI/memory-manager/index.html`（UI-FEAT-026-v1）+ [UI-FEAT-026 说明](../UI/文档/UI-FEAT-026-记忆管理界面.md)；先设计后软件。
  - 覆盖检查：上述场景逐一覆盖；UI-SCROLL-001 逐场景记录（滚动时显示、停止隐藏）。
  - 确认/执行授权：CR-092 正式编码授权覆盖本界面。
  - 对照计划：实现后按设计稿同视口/主题截图成对对照，登记差异。
- 验收标准：
  - AC-STORY-109-01：列表/画像/统计可查看，数据来自 `memory_*` 命令。
  - AC-STORY-109-02：可搜索、编辑、删除（软删后列表过滤；硬删彻底移除）；操作有成功/失败反馈。
  - AC-STORY-109-03：空态/深色/窄屏正常；滚动条按 UI-SCROLL-001 动态显示。
  - AC-STORY-109-04：与设计稿关键场景视觉一致（成对截图）。
- 方案：[LLD-FEAT-026 §6](../LLD/LLD-FEAT-026-个人记忆层实现.md)
- 实现位置：`src/modules/memory/*`、`src/theme/memory.css`、入口接线
- 依赖：STORY-104（命令契约）、STORY-106（命令实现）
- 验证结果：`npm run build` exit 0（tsc + vite）；已接入知识库「记忆」页签（列表/画像/统计）；**真实 Tauri invoke 端到端与设计稿成对视觉截图未执行**；组件自动化测试、UI-SCROLL-001 动态三帧未跑。
- 验收结论：前端构建通过，真实端到端与视觉待验证
- 阻塞/下一步：需先出设计稿（本 Story 已列资源）。

## MEM-FIX-001 现行修复（2026-11-26）

- 归属仍唯一FEAT-026，状态：本轮源码修复与技术验证完成，待真实便携版验收，历史完成声称不覆盖此次缺口。
- 本次义务：[修复方案](../../LLD/LLD-FEAT-026-记忆范围与落盘修复.md) MEM-01～MEM-07，实际结果以[修复报告](../../Test/REPORT-MEMFIX001-记忆范围与落盘修复.md)为准。
- 用户决定：个人通用(global)／项目隔离(project:<id>)，个人需要进入个人记忆库。不得默认全scope给AI。
- 实现：分类路由与可信ctx；个人文件和索引镜像；三页签单scope和编辑/删除同步；既有project记录不自动提升个人。
- UI准入（109适用）：UI-FEAT-026-v2，唯一入口 memory-scopes，设计先于代码；UI-SCROLL-001 v1 700ms沿用列表/画像/textarea。设计与实际组件截图均已查看；整个壳层/真实WebView2像素一致不作通过。

## CR-167 三层记忆治理中心与会话顶栏浮层增量（2026-12-18）

- 采用设计基线：[UI-FEAT-026-v3](../../UI/文档/UI-FEAT-026-记忆管理界面.md#cr-167--ui-feat-026-v3三层记忆治理中心与会话记忆浮层2026-12-18)（SHA-256 `46D96529C4D0D66117859B890ECA7A08B9397A1EAC8AA229635BDC9C24C4B228`），按用户「授权你先编码在落文档」完成代码与可操作设计原型同步落地。
- 实现文件：`src/modules/memory/MemoryPane.tsx`、`MemoryList.tsx`、`MemoryProfile.tsx`、`src/theme/memory.css`、`src/modules/chat/SessionMemoryMenu.tsx`、`src/modules/chat/ChatPanel.tsx`、`src/modules/chat/chat-actions.css`。
- 验收标准映射：[CR-167](../../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md) `AC-CR167-04` 及 `UI-SCROLL-001`（700ms）。
- 验证结果：`tsc --noEmit` exit 0、`vite build` exit 0；真实 Tauri 桌面窗口成对截图与动态滚动三帧待桌面验收补齐。状态：**待验收**。
