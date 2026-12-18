---
id: STORY-108
type: story
title: "会话结束后台抽取任务"
parent: FEAT-026
---

# STORY-108：会话结束后台抽取任务

- 类型：用户故事（后台任务）
- 所属 Feature / PRD：[FEAT-026](../Feature/FEAT-026-个人记忆层.md)／[CR-092](../../PRD/CR-092-个人记忆层与默认记忆库.md)
- 来源与确认依据：同上（正式编码授权）。
- 负责人 / 优先级 / 状态：主代理／P1／开发中
- 目标：作为系统，我在会话结束后自动把对话沉淀为记忆，无需用户手动整理。
- 本次包含：`memory::run_extraction_for_session`（取消息→调平台模型抽取→merge→rebuild_profile）；会话结束触发（`lib.rs` 后台线程/异步，失败仅日志、不阻塞、可取消）；手动"沉淀本会话"命令 `memory_resediment_session`。不包含：工具/界面主体。
- 验收标准：
  - AC-STORY-108-01：会话结束后台调用抽取，成功则 `memory_item` 增/改、画像重建；失败仅记日志，不影响会话。
  - AC-STORY-108-02：平台模型通道不可用时返回明确错误并降级，不 panic、不伪装成功；记原因。
  - AC-STORY-108-03：手动 `memory_resediment_session` 触发同一管道。
  - AC-STORY-108-04：自动和手动抽取均在取最近消息的限额前排除已知未完成轮次的用户和助手消息；保留已完成轮次及无生命周期行的历史消息，只读取本会话。
- 方案：[LLD-FEAT-026 §4.2（run_extraction_for_session）/§4.6/§10](../LLD/LLD-FEAT-026-个人记忆层实现.md)
- 实现位置：`src-tauri/src/commands/memory.rs`、`src-tauri/src/lib.rs`
- 依赖：STORY-104、STORY-105
- 验证结果：**平台与 CLI 会话均已接线** —— 平台 `persist` 与 CLI `persist_and_settle` 落库后均 spawn `run_extraction_for_session`（CLI 全用平台供应商，模型通道可用；失败仅记日志、不阻塞、可经 `memory.extract.enabled` 关闭）；手动命令 `memory_resediment_session` 可用。`cargo test --lib` 607/0、`cargo check --all-targets` exit 0；真实模型抽取端到端未跑。
- 验收结论：技术验证通过（平台+CLI 自动抽取），待用户验收
- 阻塞/下一步：平台模型调用接口以实读为准。

## MEM-FIX-001 现行修复（2026-11-26）

- 归属仍唯一FEAT-026，状态：本轮源码修复与技术验证完成，待真实便携版验收，历史完成声称不覆盖此次缺口。
- 本次义务：[修复方案](../../LLD/LLD-FEAT-026-记忆范围与落盘修复.md) MEM-01～MEM-07，实际结果以[修复报告](../../Test/REPORT-MEMFIX001-记忆范围与落盘修复.md)为准。
- 用户决定：个人通用(global)／项目隔离(project:<id>)，个人需要进入个人记忆库。不得默认全scope给AI。
- 实现：分类路由与可信ctx；个人文件和索引镜像；三页签单scope和编辑/删除同步；既有project记录不自动提升个人。
- UI准入（109适用）：UI-FEAT-026-v2，唯一入口 memory-scopes，设计先于代码；UI-SCROLL-001 v1 700ms沿用列表/画像/textarea。设计与实际组件截图均已查看；整个壳层/真实WebView2像素一致不作通过。

## 未完成轮次抽取防回流（2026-12-02）

AC-STORY-108-04 按用户已授权的 Agent 中断恢复范围执行，见[实现方案](../../LLD/LLD-FEAT-026-个人记忆层实现.md#story-108未完成轮次不进入记忆抽取2026-12-02)。修复范围仅后端抽取入口，复用轮次状态，不修订聊天、既有记忆、UI 或数据库结构。本增量独立验证，早期全库通过不覆盖新源；真实模型抽取端到端和用户验收仍待。

AC-STORY-108-04 本地 Rust 回归通过：已完成／旧轮保留，进行中／中断轮及部分回复在限额前排除，同时间戳与会话隔离通过；记忆与记忆工具权限合计 8/8。见[实测记录](../../Test/REPORT-CR111-正式集成与剩余能力-v3.md#cr111-current-20261202-20-29)。

## CR-167 会话结束抽取三层路由与生命周期清理（2026-12-18）

- `run_extraction_for_session` 改为调用 `merge_routed_with_session(&tx, project_id.as_deref(), Some(session_id), &extracted, Some(session_id))` 并采用新版三层抽取提示词，防止无项目会话或临时排查细节回退污染全局个人记忆知识库；`chat_session_delete` 联动物理清除 `session:<id>` 临时记忆。
- 详见 [CR-167](../../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md) 与 [REPORT-CR167](../../Test/REPORT-CR167-AI会话三层记忆架构与界面优化验证.md)。
