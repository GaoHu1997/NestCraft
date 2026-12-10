# LLD-CR143-FEAT018：需求生成后端

- 正式范围为FEAT-018，STORY-038 AC-09～11及继承范围/版本/幂等/权限；源 [CR-143](../PRD/CR-143-通用任务编排与流程模板精简.md)、[独立工作包](WP-CR143-FEAT018-需求流程执行.md)、[数据](../DB/DB-CR143-FEAT018-需求流程来源与幂等.md)。不改FEAT-031执行引擎/画布。
- 可选方案：将requestId只放start.config最少变更，但用户可编辑/删除配置会丢幂等事实；新增独立回执表可保留稳定关系与原子提交。本包选择后一方案，局部JSON保留来源投影。

## 契约与流程

1. trusted main窗口只读preview，服务器canonicalize当前code项目根；用现有projects完整磁盘源收集器核对稳定ID、类型、唯一父链、选中范围及其祖先，只展开选中scope叶Story。缺失/重复/环/不合法父项拒绝，不能信任数据库投影或客户端正文。
2. 当前源版本可通过scope.version传入；preview返回scopeHash/scopeVersion及完整选中成员selectedStoryIds、可规划planningStoryIds、可执行eligibleStoryIds、终态excluded和executionBlockers。generate必须传expectedScopeHash，scopeHash含全部成员、阻断/排除、AC/场景/设计源及真实Git基线；生成前后与持立即事务的保存/提交前重新核对，变化返回REQUIREMENT_BASELINE_CHANGED，不保存假成功。
3. 规划是设计动作：结构可信的未确认、缺AC、缺可执行场景/设计Story保留完整正文与阻断原因，只生成可编辑草稿，启动仍拒绝。完成/取消成员绑定在完整范围与excluded中，不进入规划；范围外依赖保守阻断执行，不扩scope、不取最新产物，范围内阻断向后传播，环拒绝。零可规划成员明确拒绝。模型仅接收选中规划Story、祖先身份摘要与受检设计；不会从其它scope添目标。Bug作为Story范围选择保留真实BUG编号/kind；缺受支持执行证据不伪造场景。辅助Plan导航文档可读但不作为需求成员，编号/父链/坏源仍拒绝。
4. generate同项目进程互斥，事务先绑定requestHash/scopeHash；同请求重放持久flowId，同scope已保存草稿直接复用。同传统activeKeyHeld任务冲突返回其真实taskId供统一列表定位。规划阶段用FEAT031公开draft_requirement与现有平台已记住模型配置，不请求全局模型、不制造静态成功、不调用执行节点。
5. 真实模型返回后重复范围/项目根/基线与活动任务核对，BEGIN IMMEDIATE保存可编辑草稿并追加来源元数据和持久回执；不创建执行Task/Run/Version，不启动CLI或定时。旧任务与运行保持原数据。
6. FEAT-031使用 `verify_definition_scope(conn,project_id,flow_id,definition)` 在启动、启用及创建定时运行时复核需求。权威范围按项目与flowId从回执读取，重算当前全部成员、规划/执行资格、阻断、来源/设计/AC哈希并检查传统活动任务。执行资格未齐备返回REQUIREMENT_EXECUTION_NOT_READY，编辑图上的需求来源字段或删除投影不会改变回执。schema1沿用其原hash与成员事实，schema2明确绑定完整集合。运行当前代码快照由FEAT-031启动入口捕获，生成到保存的代码漂移必须拒绝；文件系统与SQLite不具跨介质原子锁，提交前及启动持续复检。

## 质量、权限与验证

- 根/引用读取采用既有RootedPath与需求源版本保护，正式docs参考不得链接逃逸或落入tmp/参考目录。输入资源预算错误明确返回，不截断后声称完整。
- 规划模型失效、HTTP失败、模型结果无效均不创建flow；错误只保存类别，不保存可能含供应商凭据的原始响应。输出模型请求与节点模型分离；节点执行时的预算、能力和文件权限仍由FEAT031一次启动校验，不由规划完成推导授权。
- 无UI源码，因此UI-SCROLL-001无本包直接滚动区域；规范UI-CR049-v1及700ms继承由父FEAT018前端逐场景对照，本后端不出具视觉通过。
- 测试采用隔离文件/数据库与planner替身，覆盖scope精确性、缺源/漂移/依赖/活动task、失败零flow、幂等和事务并发。真实付费模型、主应用GUI、用户数据与完整验收本包不试跑，不把构建通过当作端到端通过。

## 计划与检查点

update_plan工具不可用，计划：已完成源与契约检查；进行中实现本后端与隔离测例；待执行定向cargo/test与结果登记。2026-12-07尚无正式源码结果。

2026-12-07恢复实施：已完成上述schema2分层、Bug兼容、持事务完整范围/真实Git复核；新增7条行为用例、现20条，测试使用真实临时Git和隔离SQLite。实际运行结果由正式报告登记，尚不能将编写用例记通过。外部精确发布产物消费分支仍需原执行域契约，当前显式保守阻断，继承AC-04不记全通过。
