# LLD-FEAT-026：记忆范围与落盘修复（MEM-FIX-001）

- 归属：FEAT-026 / STORY-105、106、108、109；范围仅此 Feature。
- 日期：2026-11-26；状态：设计基线，实施中。
- 用户规则：个人记忆(global)通用；项目记忆(project:<id>)仅所属项目可读写；个人记忆需要进入个人记忆知识库。承接本会话 FEAT-026 的正式开发授权及本次「继续」修复指令。不得推送/发布、读取真实私密对话测试。

## 事实诊断

1. memory_save 即使带 global 仍被 projectId 覆盖；读取同样默认项目，无法取个人。
2. 项目 memory_forget 按 id 删除而不核验条目 scope；with_project 的 or_insert 允许参数伪造项目。
3. 自动抽取不分类，一整段对话都写会话项目；个人偏好被藏在项目。
4. memory_* UI 默认只查 global，项目记录不可见。合并、重建画像从未写 Markdown。
5. knowledge.enabled_root 只接受 managed-directory，个人库 sourceKind=personal-memory 会被拒。
6. 旧报告把编译与 unrelated tests 当上述功能通过，不具充分证据；本修复验证必须独立覆盖这些义务。

## 固定契约

- 工具参数 scope 接受 personal/global(个人)、project(当前项目)、project:<当前id>；写入缺省为当前project（兼容旧行为），系统指引明确个人需 scope=personal。读取缺省为 personal+当前project，profile_get 缺省 personal。没有可信 ctx 不能借参数 projectId 访问项目。无项目时 project 拒绝，畸形scope拒绝。所有 memory_* 仅相信 ToolContext.project_id，不相信模型参数 projectId。
- tool_forget 对查询出的 item.scope 复检（仅个人或当前项目）。返回值含 scope / id / 同步状态，只有 DB+文件成功才说记住。
- 自动抽取输出 memoryScope=personal|project 的逐条分类；通用身份/偏好归个人，项目决策/技术约束归当前项目；未标分类旧输出保守留当前项目，不能自动把存量项目内容提升个人。
- UI 命令 scope=None 保持个人兼容；传 global/project:<id> 支持单范围；不默认全库给AI。所有者 UI 允许选任一实际存在项目，list/profile/stats 同范围、范围变化清除旧数据与异步响应。
- 个人文件：data/knowledge/memory/记忆/<稳定id>.md + 画像/个人画像.md；只同步 global。项目不落个人库，仍独立 SQLite。个人库 sourceKind=personal-memory 支持普通本地目录读取；不改原知识授权、不给项目库全局授权。
- 文件：受管派生镜像，不伪称独立权威。稳定ID、metadata范围/来源/状态。软删从活跃个人库移出但DB保留历史；硬删移除。编辑、忘记均更新画像和文件。初始化/查询个人库可幂等补存量 global；绝不把 project 导出其中。不覆盖其它用户笔记；路径/链接与安全根校验，不接受模型路径。
- 索引：成功文件变更通过同连接发布/重建知识索引；禁止持DB锁再次调用 db::conn()；向量不可用明确降级，不阻塞正文。文件失败返回 MEMORY_SYNC_FAILED(说明DB是否已保存)，不报成功。
- 简画像一行读 global 而不是项目；保持按需 memory_search/profile_get，不恢复TopK塞入。

## UI准入

沿用 memory-manager v1；更新 v2：列表/画像/统计共享个人/项目下拉选择；卡片范围徽标，个人/项目空态；保存草稿切换确认，窄/深/加载错误。UI-SCROLL-001=v1(700ms，仅实际滚动显示，不改宽度)，列表/画像/编辑textarea适用。先可操作稿、hash与索引，后实现。软件视觉无截图不得通过。

## 验收清单

- MEM-01：项目A下 scope=personal 真写global；scope=project写A；相同key不跨scope合并。
- MEM-02：项目B仅能读个人+B；篡改projectId/scope或猜A id遗忘均拒绝，无项目不能访问A。
- MEM-03：抽取混合输出分别入global/A；旧未标分类输出保守A；[]合法不报失败。
- MEM-04：个人新增/修改→知识库真实md、索引可列读搜；项目秘密不在个人目录与索引。
- MEM-05：软/硬删除→活跃md/索引/画像同步移除；文件故障不得说已同步；初始化补旧global。
- MEM-06：UI三页签同scope，切换无串数据/草稿损失；聚焦/刷新不盖编辑；浅深窄及UI-SCROLL-001。
- MEM-07：实际定向测试与cargo check/全量lib/npm build结果，失败记录不隐藏；不给真实收费模型/生产DB自动测试。

## 回退

关闭记忆工具/自动抽取；保留DB和个人md，不做破坏性重置。仅回退本Feature diff，不覆盖其它未提交工作。部署exe未重建时必须说明源码修复不自动生效。

## BUG016-MEM：启动元数据同步依赖包（2026-11-30）

- 执行身份：AI_Delelovelop / FEAT-026；关联 MEM-04、MEM-05 及 [BUG-016 诊断 §3.4](../Test/REPORT-BUG016-升级启动卡顿与语义索引内存诊断.md#34-个人记忆存在重复工作及-revision-冲突)。用户于 2026-11-30 明确要求「修复一下」；本次任务明确授权本依赖包正式修复，不含发布。诊断报告中的“未授权”仅描述当时调查阶段。
- 写入范围仅 `src-tauri/src/commands/memory.rs`、`src-tauri/src/commands/memory_sync.rs` 和本文；共享 Story、README、依赖及其他源码由主代理负责。基线 HEAD 为 `76e6a4e1e13d0b5078dcb91f4bf8bd2d776ce241`；开始时上述三个文件无未提交差异，保留其他已有改动。
- 根因及方案：现有同步在 Markdown 镜像和全文索引更新后检查模型并逐篇补向量，启动调用者可能仍持共享 DB 锁。新增 `pub(crate) fn memory::sync_personal_metadata_at(conn: &Connection, root: &Path) -> Result<usize, String>`，沿用 `ensure_memory_library` 与原错误语义，委托 `memory_sync::sync_metadata`。
- BUG016-MEM-01：`sync_metadata` 与 `sync` 复用私有布尔模式函数；复用 MUTATION 的 try_lock、受管 Markdown 镜像、项目隔离、note_index/全文/链接刷新，以及按 contentHash 清理旧向量。元数据模式在模型探测之前短路，不调用 `model_available`、ONNX 初始化、语义切块或推理；不启动线程、不入队。
- BUG016-MEM-02：既有 `sync`、`sync_locked`、`sync_personal`、`sync_personal_at` 保持默认启用语义补建；本包不改变旧向量 revision 规则、不新增 schema。FEAT-009 主代理负责启动调用和统一增量语义 worker。
- BUG016-MEM-03：用内存 SQLite 与独立临时目录补充无模型测试，覆盖个人 Markdown/画像落盘、项目排除、note_index、过期/删除向量清理、有效与其他库向量保留，以及显式模式分支跳过模型探测。无需真实模型、用户 DB、凭据或私密文件。
- UI / UI-SCROLL-001：不适用，本包无界面、滚动区域或交互变更；DB 复用现有记忆及知识索引表，无迁移。
- 步骤：登记接口与范围 → 复用私有分支并补隔离单测 → 静态审阅交接。不得运行 cargo、启动应用、联网下载或修改依赖；定向测试、编译和集成验证由主代理统一执行。
- 交付状态（2026-11-30）：接口、私有模式分支与隔离单测已写入上述文件；已逐项静态审阅调用链和最终差异，`git diff --check` exit 0（仅 LF/CRLF 提示），未改其他正式源码、共享文档或依赖。BUG016-MEM-01/02 已实现但尚无运行验证；BUG016-MEM-03 已补测试但未执行。
- 新增测试：`commands::memory::scope_fix_tests::metadata_sync_persists_personal_notes_and_cleans_stale_revisions_without_model`；`commands::knowledge::memory_sync::metadata_mode_tests::metadata_mode_never_probes_model`（探测闭包若执行即 panic）；`commands::knowledge::memory_sync::metadata_mode_tests::normal_mode_preserves_model_availability_gate`。测试使用内存 SQLite、合成数据、独立临时目录，未修改模型环境变量或读取用户数据。
- 未验证：未运行 cargo、Rust 单测、GUI 首启/重启、内存及锁等待实测；由 FEAT-009 主代理接入启动调用、统一 worker 后执行定向测试与集成验证。不得据本包声称 BUG-016 整体已修复、验收或发布。回退仅撤销本包三个文件的对应差异，保留 DB 与 Markdown。
