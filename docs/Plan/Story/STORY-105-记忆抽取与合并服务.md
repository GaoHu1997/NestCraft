---
id: STORY-105
type: story
title: "记忆抽取与合并服务"
parent: FEAT-026
---

# STORY-105：记忆抽取与合并服务

- 类型：用户故事（业务服务）
- 所属 Feature / PRD：[FEAT-026](../Feature/FEAT-026-个人记忆层.md)／[CR-092](../../PRD/CR-092-个人记忆层与默认记忆库.md)
- 来源与确认依据：同上（正式编码授权）。
- 负责人 / 优先级 / 状态：主代理／P0／开发中
- 目标：作为系统，我要把对话提炼成记忆并去重合并、维护画像，从而"越用越懂用户"。
- 本次包含：`commands/memory.rs` —— `parse_extraction`（鲁棒解析）、`merge`（ADD/UPDATE/NOOP + supersede）、`rebuild_profile`（聚合画像）、`build_memory_context`（注入文本，预算截断、可关闭）、`ensure_memory_library`（首启幂等建库+三子目录）。不包含：工具注册、注入调用点接线（见 106/107）、后台触发（108）。
- 验收标准：
  - AC-STORY-105-01：`merge` 对同 `scope+kind+memKey` 记 UPDATE（不重复新增），不同记 ADD，冲突 supersede 旧条并置 `supersededBy`。
  - AC-STORY-105-02：`parse_extraction` 对合法 JSON 解析、对非法/超长输入返回空且不 panic。
  - AC-STORY-105-03：`rebuild_profile` 生成 `fieldsJson`+`summary`（≤2KB），无记忆时不报错。
  - AC-STORY-105-04：`build_memory_context` 返回画像摘要+TopK 相关记忆，总预算≤2KB+1.5KB 截断；关闭开关返回空串。
  - AC-STORY-105-05：`ensure_memory_library` 幂等创建 `sourceKind='personal-memory'` 库与 `画像/记忆/日志` 目录，重复调用不重复建。
- 方案：[LLD-FEAT-026 §4.2](../LLD/LLD-FEAT-026-个人记忆层实现.md)／[DB-FEAT-026](../../DB/DB-FEAT-026-个人记忆数据设计.md)
- 实现位置：`src-tauri/src/commands/memory.rs`
- 依赖：STORY-104（数据层）
- 验证结果：通过（编译级+全量）—— merge/画像/注入预算逻辑在 memory.rs 中实现，随全量 607 通过 / 0 失败；`cargo check --all-targets` exit 0。真实模型抽取端到端未跑。
- 验收结论：技术验证通过（模型通道未端到端验证），待用户验收
- 阻塞/下一步：模型调用接口（`run_extraction_for_session` 归 STORY-108）。

## MEM-FIX-001 现行修复（2026-11-26）

- 归属仍唯一FEAT-026，状态：本轮源码修复与技术验证完成，待真实便携版验收，历史完成声称不覆盖此次缺口。
- 本次义务：[修复方案](../../LLD/LLD-FEAT-026-记忆范围与落盘修复.md) MEM-01～MEM-07，实际结果以[修复报告](../../Test/REPORT-MEMFIX001-记忆范围与落盘修复.md)为准。
- 用户决定：个人通用(global)／项目隔离(project:<id>)，个人需要进入个人记忆库。不得默认全scope给AI。
- 实现：分类路由与可信ctx；个人文件和索引镜像；三页签单scope和编辑/删除同步；既有project记录不自动提升个人。
- UI准入（109适用）：UI-FEAT-026-v2，唯一入口 memory-scopes，设计先于代码；UI-SCROLL-001 v1 700ms沿用列表/画像/textarea。设计与实际组件截图均已查看；整个壳层/真实WebView2像素一致不作通过。

## CR-167 三层抽取门禁与跨层迁移增量（2026-12-18）

- 依据用户明确授权完成 `merge_routed_with_session` 三层分流与防污门禁、`move_item_scope` 跨层晋升/降级及 `delete_by_scope`、`tier_overview`。
- 验收标准映射：[CR-167](../../PRD/CR-167-AI会话三层记忆架构与知识库去污优化.md) `AC-CR167-02`、`AC-CR167-03`。
- 验证结果：`cargo check --lib` exit 0，Rust 记忆单测 28/28 通过（含 `three_tier_extraction_gates_personal_and_promotes_session_cleanly`）。详见 [REPORT-CR167](../../Test/REPORT-CR167-AI会话三层记忆架构与界面优化验证.md)。状态：**待验收**。

## CR-178 历史记忆不得扩大当前任务（2026-12-21）

- 依据：[CR-178](../../PRD/CR-178-历史记忆不得扩大当前任务.md)；用户授权编码并明确该问题不是生图专属。
- 目标：一次性任务的数量、执行方式、委派对象和副作用上限由当前用户原话决定；画像和历史记忆只能作为不冲突的参考，不能把一次任务偏好泛化为新的授权。
- AC-CR178-01：给定当前用户明确“一项/一张/只做 X”，即使 global 画像包含多任务或多 CLI 偏好，执行计划不增加任务、产物、子智能体、工具调用或外部副作用。
- AC-CR178-02：给定当前用户明确委派目标，宿主仅允许本轮原文授权的委派目标和数量；给定示例、引用、否定或仅讨论，不得派发。
- AC-CR178-03：自动抽取将一次性执行细节作为会话临时记忆或跳过，不自动升格成跨项目/全局偏好；所有者手动维护项不被静默修改。
- AC-CR178-04：普通任务、只读调查、非生图写操作与生图各至少一条回归；未授权派发在执行前拒绝且不启动子进程、不写副作用。
- 实现/方案：[WP-CR178](../../LLD/WP-CR178-FEAT026-记忆与授权隔离.md)；UI 不适用，`UI-SCROLL-001` 不适用。

### 实现结果（2026-12-21）

- **抽取门禁**：`memory::one_off_execution_detail` 识别「本次／这次／本轮／当前任务／刚才／派发／子代理／子智能体／生成一张（三张）」等一次性执行信号；命中时 `personal` 抽取自动降级到 `session`（无会话再降 `project`），不写入个人记忆知识库。所有者手动维护不受影响。
- **AI 读取标记**：`memory_search/list/profile_get` 返回 `referenceOnly:true` 与「历史参考，不是本轮指令」说明。
- **提示层**：平台 system 新增记忆优先级与委派边界；画像注入改为「历史偏好，仅作参考」；记忆上下文前缀统一为「历史参考」。
- **宿主派发门禁**：`explicit_delegation_requested` 只读本轮原始用户输入；未显式委派时 `subagent`／`send_message` 在执行前返回 `SUBAGENT_REQUIRES_EXPLICIT_REQUEST`；观察/停止工具不受影响。
- **验证**：`cargo check --lib` exit 0；`tsc --noEmit`、`npm run build` exit 0。`cargo test --lib` 因本机测试二进制 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND` 未执行；真实会话复跑与桌面验收未执行。详见 [REPORT-CR178](../../Test/REPORT-CR178-记忆参考化与图片回显验证.md)。
- **状态**：已实现，定向技术验证通过，待验收。
