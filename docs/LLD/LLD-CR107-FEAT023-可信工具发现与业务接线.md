# LLD-CR107-FEAT023：可信工具发现与业务接线

- projectId：本次协作标识 `NestCraft@D:/work/NestCraft`；featureId：`FEAT-023`；唯一执行上下文 `/root/execute_feat023`。
- 授权：2026-11-27 用户原话「可以，就这么干，授权你开发」；范围见 [CR-107](../PRD/CR-107-Agent能力闭环开发授权与范围.md)。不授权发布、真实主机/付费模型或用户库操作。
- 关联：[STORY-079](../Plan/Story/STORY-079-AI内置工作台工具集.md)。状态：设计完成、实施中，未验收。保留原 CR-106 未提交差异。

## 1. 目标与边界

工具发现与执行采用可信会话项目、工具启停和同一分组清单。模型给出的 projectId 不能切换会话绑定，也不能让未绑定会话读取任意项目。工具发现只改变可见 schema，不能创建业务授权、批准写入/服务器操作或改变需求验收状态。

本包仅实现工具层；知识文件授权/核验归 FEAT-008、需求源/场景归 FEAT-003、远程执行归 FEAT-016/017、worker 归 FEAT-019、源码提案归 FEAT-005。依其真实 service 接线，不注册没有实现的空壳。现有保存需求的路径、父项、Feature 与 CAS 检查保留。

## 2. 接口和方案

1. `discover_tools` 常驻基础组，返回工具组及已启用工具的简要目录；`enable_tool_group` 按需登记到宿主 session 的持久加载集合。没有 sessionId 的 stdio 兼容通道可枚举启用 schema，不把进程级参数虚构为可信业务授权。
2. 会话分组状态存于现有 setting 键值表，键含 sessionId；组名仅接受固定清单。默认组与动态组求并集，每次 schema 构造和执行均重新读取开关。加载结果明确 `authorizationChanged:false`。
3. `resolve_project_id` 只接受可信绑定；存在不一致模型参数时拒绝。知识图谱/链接也必须经过此路径，不能无项目退为所有者范围。`update_project` 等项目操作同样复检。
4. AI 不能新增库授权：`set_kb_grant(readAllowed=true)` 拒绝并提示所有者界面；撤销仅限绑定项目。建库不自动授予访问，新库由用户明确授权。
5. 只读知识调用归一入参后调用 FEAT-008 同步 service；不回退未经原件核验的缓存；允许 cursor/maxBytes，批读遵守全响应预算。
6. 需求全源与场景、任务/事件/产物、逆向草稿与服务器工具只连接已实现 service；返回真实 queued/pending/failed/unknown、原件与索引结果，不把工具通信成功解释为业务成功。

## 3. 文件白名单与共享边界

- `src-tauri/src/commands/ai_tools.rs`、`tool_groups.rs`、可新增同 Feature 工具模块。
- `capabilities.rs` 仅 `BUILTIN_TOOLS` 静态注册段；MCP 客户端由 FEAT-025 修改，禁止整文件覆盖。
- `src/modules/chat/sessionRuntime.ts` 仅工具中文标签。
- 本 LLD、STORY-079/FEAT-023 增量、相应设计/验证资源。
- 共享 `mod.rs/lib.rs/db.rs` 注册由协调者串行安排；不做全仓格式化。

## 4. AC 义务和验证

| 义务 | 行为与实现位置 | 验证 |
| --- | --- | --- |
| CR107-T01 | 可信项目绑定覆盖所有项目业务入口，伪造/未绑定拒绝 | 临时 DB 两项目、无绑定与冲突参数 |
| CR107-T02 | AI 不可自授读写权限，建库无默认 grant，撤权即时 | 临时受管库，真业务调用与 SQL 复核 |
| CR107-T03 | 发现/加载不扩权，停用即时过滤，加载持久且会话隔离 | 默认组/组名/不同 session/停用回归 |
| CR107-T04 | 知识核验读/写、完整需求和场景接线 | 依对应 service 的隔离集成夹具；缺 service 标未执行 |
| CR107-T05 | 实际任务与逆向/服务器结果真实返回 | 复用各 service fixture，queued 与终态分开 |
| CR107-T06 | 需求 AI 编辑不可自确认/完成，路径/CAS/父项保护保留 | 状态升级/冲突/越界回归 |
| CR107-T07 | UI 工具目录与步骤标签先设计后软件 | UI 增量版本/可操作资源及设计/软件证据，未验证如实登记 |

DB：复用现有 setting/capability 与业务表；本包不迁移业务模型。加载设置不携带密钥/正文。取消和平台 readonly/limited/full 由 FEAT-025 运行时复检，工具业务权限仍每调用检查。

UI：新增工具目录与步骤标签前先更新可操作稿与 UI-CR107-FEAT023，复用现行能力页/步骤布局。已读 UI-CR049-v1 与 CR-049；UI-SCROLL-001 适用工具列表/消息溢出，不改滚动机制；最终未获成对动态视觉证据不得声称视觉一致。

## 5. 恢复与交付

2026-11-27 受检续接 `/root/fresh_feat023`：保留此前所有差异。采用 UI-CR107-FEAT023-v3 后补齐已存在 service 的完整目录/schema/标签；服务器所有 shell 进入 FEAT017 一次审批，工具层不按关键词绕行；managed 只 prepare+提交审批+查询，worker 只消费可信冻结计划，逆向只查询/生成不接纳。工具 schema 禁止额外参数同时在执行层校验，AI 凭据参数明确拒绝。涉及业务规则变更的修复仍交原 Feature。验证按真实 crate 进行，缺成对 UI 动态证据不提升视觉状态。

源 HEAD `232b000`，编码前 ai_tools.rs 已有 CR-106 差异约 387 行新增/123 行删除；该差异保留。接口交接以 `docs/tmp/CR107-FEAT023-interface.md` 为本次过程文件，长期有效结论移入本 LLD。各 AC 记录实际结果后只到待验收，不代用户接受。

2026-11-27 `/root/close_feat023` 受检续接，限 CR107-T04/T05/T06 已授权业务接线与对应验证；不变更界面或滚动范围（本增量 UI-SCROLL-001 不适用，先前 v3 仍待按原要求验证）。需求新建先算候选编号与状态，将完整候选正文交 FEAT-003 校验，成功前不创建需求目录、不写文件；更新保持现有正文状态与 CAS。服务器审批的申请及查询使用宿主会话/项目范围，复用 FEAT-017 审批服务，工具不直接执行或根据风险自行放行。

2026-11-27 `/root/finish_feat023_scoped` 受检续接：限 CR107-T03/T05/T06、STORY-079 CR107-03～05 及其隔离回归。实现白名单为 `ai_tools.rs` 的审批和旧测试契约、`capabilities.rs` 的 `tool_set_enabled` 开关区（不涉及 MCP 客户端）、本 LLD/Story/验证记录。无 API 入参、可视布局、文案或滚动变更；沿用 v3 设计，UI-SCROLL-001 在本次后端增量不适用。普通 shell 和受管准备必须在可信会话内创建审批，受管计划仍要求可信项目；查询不暴露其他会话的审批账本。与 FEAT-017 约定，停用四项会产生这类审批的工具时，在同一 SQLite 事务失效已有未发出审批并保留已可能发出的未知结果；再启用不恢复旧审批。不改变 FEAT-016/017 的受管执行、GUI 人工决策和数据库模型。

## 6. 审批范围收尾的实际验证

2026-11-27，Windows、Rust 1.95、临时 SQLite 和项目目录。`cargo +1.95 test --manifest-path src-tauri/Cargo.toml --lib --no-run --message-format=json` 成功；按集成流程给测试程序临时副本嵌入 Common Controls v6 manifest 后运行 `commands::ai_tools::tests`（21/21）及 `commands::tool_groups::tests`、`commands::servers::approvals::tests`（合计 11/11），均无失败。旧需求范围夹具按现行绑定契约更新后通过。源码指纹和原始路径登记在本地报告 `docs/Test/REPORT-CR107-FEAT023-工具审批范围验证.md`；仓库规则将 `docs/Test/` 忽略，公开结论在本节同步保存。

- CR107-T01/T02：项目参数冲突、绑定丢失和过期会话被拒；AI 授权、自带凭据被拒，撤销后知识网关拒绝读取。本地覆盖项通过。
- CR107-T03：组加载持久化与会话隔离，错误记录拒绝，工具清单启停及停用后旧受管审批失效通过。
- CR107-T05：无会话拒绝创建和查询；普通命令和受管下载仅产生审批；同项目另一会话得到 `missing`；发起会话能查询合成失败结果；停用后再启用不复活旧审批，其他工具的正常审批不受影响。临时夹具未执行真实 SSH 或下载。
- CR107-T06：未确认的需求状态与伪造场景证据在写盘前被拒；绑定项目、Story 真实父项、Feature、路径与 CAS 回归通过。
- CR107-T04/T05 其余路径：本轮未逐项复验知识写入、逆向、worker 与远程结果从工具入口到业务终态的全链路。CR107-T07 的 v3 设计/软件成对动态视觉和真实外部执行均未验证。Story 保持验证中，仍待用户验收。

## 7. FIND-SRC-02：按清单版本读取需求原件

2026-11-27 复审续接，CR-107 授权不变。归属本包 CR107-T04／STORY-079 CR107-04，复用 FEAT-003 [AC-STORY-017-12](../Plan/Story/STORY-017-需求实体手动维护与提交调整.md) 的现行原件服务。白名单：`ai_tools.rs` 的读取 schema、工具包装及回归，本 LLD、STORY-079 和本地报告。依赖现有 `projects::read_requirement_source`，不改需求源解析、数据库或用户权限。

保持同一 `read_requirement_doc` 工具。调用方传入 `expectedDocumentHash` 时，必须同时传清单的 `sourceUri`、不可同时用 `entityId`，只从可信绑定项目的 `docs/Plan` 匹配原件；换源由现有服务拒绝，禁止退回通用读取。结果保留 `sourceUri`、`content`、`documentHash`。不传 hash 保留既有文档阅读入口，仍可预览绑定项目 `docs` 内的设计文档。新增的是模型调用参数；能力页文案/开关、UI 工具标签和结果组件不变，成功与失败复用 v3 的现有结果与错误卡。已核对 UI-CR049-v1 与 CR-049，本次无新增或调整的 UI 容器，UI-SCROLL-001 不适用于这个后端增量。

验证：经真实工具入口枚举临时原件并成功按其 hash 读取，修改原件后旧 hash 拒绝、重新枚举得到的新 hash 可读取；带 hash 的 Plan 外路径拒绝，无 hash 的兼容读取仍可用；同时给 `entityId` 或缺 `sourceUri` 不能隐式退回旧路径。

实际结果：2026-11-27 Windows/Rust 1.95，正式 crate 以 §6 的临时测试副本方式运行 `commands::ai_tools::tests --test-threads=1`，22 通过、0 失败。`cr107_requirement_tool_reads_the_exact_listed_plan_source_version` 覆盖上述正反例，实际使用绑定项目的持久会话和临时文件；结果包含匹配的版本与正文，无真实模型调用。验证使用的 `ai_tools.rs` SHA256 `bb8e4f79177b798d4de7b194c71f829042062c5f105619e74acdb4fed89c0060`，过程日志本地存于 `docs/tmp/CR107-FEAT023-source-read-tests.log`。本条工具接线通过，不覆盖 FEAT-003 其它解析和分母验收。

## 8. 知识搜索引用读取合同

2026-11-27 `/root/cr107_feat023_hitref` 在 `D:/work/NestCraft-cr107-integration` 受检续接。归属 CR107-T04／AC-STORY-079-CR107-04，授权继承 CR-107；源码白名单仅 `ai_tools.rs` 的单读 schema、参数校验和私有回归。本节与 STORY-079 记录先于本增量源码修改。知识网关、批读、工具目录数量、标签、权限、DB 和 UI 均沿用现行设计；没有新增或调整界面／滚动区域，本次 UI-SCROLL-001 不适用，先前 v3 视觉未验证结论不变。

已确认故障：真实隔离 MCP 检索返回经原件核验的 `hitRef`，随后 `knowledge_read({libId,hitRef})` 在公开参数层被拒绝。既有 `knowledge::ai::gateway` 已支持该身份，本包不重建读取服务。

选定合同：仍用工具名 `knowledge_read`，根 JSON Schema 为 object、拒绝额外属性，必需非空 `libId`；`oneOf` 的两个分支分别要求 `noteId` 或 `hitRef`，二者严格互斥。身份字段为非空且含非空白字符的 string；可选 `projectId` 仍只能匹配可信会话项目。模型得到搜索结果后传 `libId` 与该结果的 `hitRef`，原 `{libId,noteId}` 保持兼容；不提供路径降级，不开放 cursor/maxBytes 的新参数。服务器参数层同样拒绝双身份、缺失身份、空值、空白值、类型错误和未知属性，之后只调用现有核验网关。`knowledge_read_many` 合同不变。

验证计划：公开 schema 与 MCP 工具列举、两种读取身份、非法参数矩阵、批读回归、搜索→hitRef→原件正文、源外改拒绝、撤权拒绝及可信项目冲突。使用临时项目、数据库和 Markdown 原件，不读用户库、不调用付费模型；先运行正式 crate 定向测试，再 `cargo +1.95 check --all-targets`。正式桌面候选与本机语义 MCP 完整复验由协调者在各候选固定后执行，本包不预报通过。

### 8.1 本次实际验证（2026-11-27）

- 正式 crate Windows/Rust 1.95：`cargo +1.95 test --manifest-path src-tauri/Cargo.toml --lib cr107_knowledge_read_exposes_exactly_one_verified_source_identity --no-run --message-format=json` 编译成功；按项目规则仅对临时测试可执行副本嵌入 Common Controls v6 manifest 后运行同名测试，结果 **1 通过、0 失败**。测试通过真实 `list_tools` 返回检查 MCP 公布的顶层 object/oneOf schema，并覆盖 noteId 兼容、hitRef 合同、缺失/双身份/空值/类型错误/未知参数拒绝、可信项目冲突；用临时项目和库实际执行检索→核验 hitRef 读取正文、正文 hash 与 sourceVerified、源外改后的旧 hitRef 拒绝及撤权拒绝。关键词回退时本地语义模型缺失告警符合现有行为；检查的正文仍由原件核验网关返回。无真实模型、用户库或外部服务器调用。
- `cargo +1.95 check --manifest-path src-tauri/Cargo.toml --all-targets`：**exit 0**；有现存全仓 warnings，无本次编译错误。`git diff --check` 对本次三份文件通过。
- 实际源码 SHA-256：`src-tauri/src/commands/ai_tools.rs` = `6743AE2DDD63F482D1BD4AB98F2D3480DEF1C00B8B9D94AC27B49935BA695F30`。本地命令日志：`docs/tmp/CR107-FEAT023-hitref-build.stderr.log`、`docs/tmp/CR107-FEAT023-hitref-build.jsonl`、`docs/tmp/CR107-FEAT023-hitref-tests.log`、`docs/tmp/CR107-FEAT023-hitref-check.log`；完整接口和续验边界见 `docs/tmp/CR107-FEAT023-hitref-result.md`。
- 本次工具层合同和定向源核验通过；真实隔离 Tauri/MCP 完整语义闭环、FEAT-025 运行时复验、其他 CR107 工具端到端、完整视觉验收和用户验收仍未验证。Story 保持验证中，不能据本条结案。

## 9. FIND-AI-READ-01：文件与搜索共用业务路径边界

2026-11-27，执行身份 `NestCraft@D:/work/NestCraft + FEAT-023 / feat023_file_scope_repair`，沿用 CR-107 正式编码与隔离测试授权。独立审查已用正式 MCP 复现：同一可信项目根包含未授权知识库和应用数据目录时，知识网关拒绝，但 `fs_read`、`fs_grep`、`fs_glob` 能读取或列出其内容。关联 AC-STORY-079-CR107-01/02/04；这是现行独立知识授权及私密目录边界的修复。

本次允许修改 `ai_tools.rs` 的三个文件工具接线、`search_tools.rs` 的本地搜索过滤、私有共享 `ai_file_scope.rs`、本域测试和说明；其他 Feature、联网搜索、用户原生编辑、工具名/schema/界面保持现行契约。无新增持久化字段或迁移，复用 project/session、会话额外目录与知识库授权。无受影响 UI 或滚动区域，UI-SCROLL-001 不适用；早前工具目录的视觉未验证状态不变。

方案先于源码冻结：

1. 三工具复检可信项目与宿主会话绑定。模型参数不建立或切换项目；搜索保留当前项目根及同会话已授予额外目录，plan 档位仍仅项目根。开始与返回前复查项目根、权限档位和额外目录，变更拒绝旧结果。
2. 共享路径策略从当前 DB 读取全部登记库的精确目录及本项目独立 readAllowed/启停；读授权不由写授权代替。与项目/额外目录重叠的未授权或停用库仍被排除，获授权且位于私密数据目录之外的库允许读取。应用数据根优先拒绝，知识业务工具继续按自己的授权网关访问受管原件。库路径无法解析时不默认为无保护，保留可判定的绝对路径边界；无法核验的范围失败关闭。
3. 单读、搜索读和路径枚举用同一普通文件检查。沿用现有 Windows RootedPath 的父目录句柄固定及普通文件读锁；拒绝链接/reparse、路径穿越、ADS/设备和多硬链接别名。读前和返回前复查路径及当前权限，不能检查后换成无约束 File::open。搜索在进入目录前剪去被保护的子树，每个实际读取/返回文件再核验；最终权限变化不返回已缓存正文。
4. 单读保留 1MiB，grep 保留 4MiB 单文件和原结果上限；文件增长、二进制、不可读文件和不安全路径不绕过预算。被过滤目录不成为返回路径或 searchRoots；显式指向拒绝范围时返回复用的可读错误。无新游标或授权入口。

验证使用合成项目、应用数据子目录、登记库、会话额外目录及独立 SQLite 连接。至少覆盖未授权/停用/撤权、只写无读、大小写/前缀相似/链接和硬链接、项目/会话变更、读后撤权、受限预算与普通/授权路径正例。正式 crate 定向验证后由协调者锁定新桌面二进制进行真实 stdio 复验，旧漏洞复现日志不算修复通过。

### 9.1 本包实际实现与验证（2026-11-27）

`ai_file_scope.rs` 提供同一 AccessPolicy/普通文件句柄与路径证明，三个工具均接入。单读从同一权限快照获取项目根，避免两个查询之间换根后仍读旧根；搜索在返回前重读授权根、库权限与文件身份，grep 同时核对源字节 hash。目录身份和文件读锁在读取时保持，结果不包含未授权目录路径。数据根以内的库仍只能通过知识业务网关访问，文件工具不能借读授权读取应用私密目录；数据根之外已授权库与普通文件/会话额外目录正例通过。现行 Windows 句柄实现可用；其他平台没有受检句柄后端时明确返回 `SAFE_PLATFORM_UNAVAILABLE`，不伪造空结果。

正式 Rust 1.95 crate 的 Common Controls v6 临时测试副本执行：`commands::ai_tools::` **29/29**、`commands::search_tools::tests` **7/7**，均 0 失败/0 忽略。前者包含五项路径/目录句柄/硬链接/流/跨 SQLite 连接撤权/字节预算与来源 hash 测试，以及真实 MCP 消息处理入口的三工具一致性矩阵：未授权/只写/停用/撤权、私密数据、普通/前缀相似路径、已授读库、可信项目冲突、同会话额外目录与 plan 档位。该消息测试直接调用正式 handler，未冒称启动 MCP 子进程。测试原件 SHA-256 `7B0640FECBFFD9CB89E7B3C3257ED42AE4D2150E7F57BEFDED410BAD68C2E108`；临时副本仅嵌入系统控件清单，正式原件不修改。

`cargo +1.95 check --all-targets --offline` exit 0，新模块 rustfmt 与限定 diff 检查通过。当前源码 SHA-256：`ai_tools.rs` `48DB183909F527FC0E8963C175450AD48401D4D61971F061D04532344F92DAB4`；`ai_file_scope.rs` `82BDC454A0CF51E997039B7C67A8E5557C63A3460A30D2FFFF7C8294C82CD4CF`；`search_tools.rs` `394AAFFB7D35C35A426AF4EFCBF55CB059ED65C6CB69E16C50F8C3FB82C4C5E5`。本地日志为 `CR107-FEAT023-file-scope-tests.log`、`CR107-FEAT023-local-search-regression.log` 与 `CR107-FEAT023-file-scope-all-targets.log`。较早三次 no-run 被活跃验证器/worker 的移值与测试可见性错误阻塞，失败记录保留；当前成功不改写这些历史事实。

已提供真实候选 stdio 复验探针，需显式传候选 EXE/hash/成功隔离桌面日志；当前仅通过脚本语法检查。新桌面重建、实际子进程复验、最终全库回归和用户验收由协调层执行，本包不能据定向检查提升整个 CR-107 或 Story 为已完成。无数据迁移；若回退，先停用三个通用文件工具，避免重新开放既有绕过。

## 10. FIND-AI-READ-02：需求正文与摘要复用独立路径权限（2026-11-28，实施前方案）

沿CR-107授权，FEAT-023／STORY-079 CR107-01/02/04，唯一执行身份feat023_read_guard_v1。现行需求读分支只校验项目docs范围，不能证明其中登记的知识库或应用私密目录已获访问许可；清单标题/AC/场景及manifest义务正文同样属于读取内容。本增量白名单为工具层读取/只读service接线及私有回归、必要共享受检接口，不修改需求源业务解析、UI、数据库或依赖。

三个read_requirement_doc分支（实体、sourceUri、expectedDocumentHash）都在原范围/版本合同外先用AccessPolicy打开普通文件与受检父目录句柄，拒未授权/停用知识库和应用data目录；返回前复查当前授权/源字节。原有docs设计预览保留，hash读取仍限定Plan及真实匹配hash，不能回退。全源/树返回前先固定Plan Markdown全集，存在被保护源时整次拒绝，不能隐去它后声称完整；manifest还核其冻结的设计/规则原件。结果正文必须与受检字节一致，来源或授权变化拒绝旧投影。保持1MiB单文件预算，不创造新权限/授权入口。

验证用独立临时目录/SQLite和MCP正式handler：三分支、全源/树/manifest、无读/只写、grant读/撤权/停用、应用data位于docs、合法Plan/设计、近似前缀、hash漂移、受检期间跨连接撤权及hardlink拒绝。Cargo与其它Rustwriter串行，最终同桌面EXE子进程由根复验。UI-SCROLL-001无受影响界面/滚动区域，本增量不适用；早期UI未验状态不提升。DB复用现有授权/项目/会话，无迁移。回退先停用需求读取与清单工具，不能重新开放未授权正文。

2026-11-28 v4受检续接：先核实已有未验证的RequirementReadGuard半成实现，保留其固定普通文件、权限快照、来源全集和返回前复检。额外以32MiB总固定字节预算防止完整清单抓取无界累计，仍为1MiB单文件、5000个Markdown上限；超预算整次明确失败，不能返回缩水后的完整清单。knowledge_links工具名/schema/只读风险不变，最小接线至知识受检网关，项目由可信上下文解析；网关实现和原件修订证明由知识Feature负责。本writer只测试接线的绑定拒绝及正常消息传播，知识专项和最终子进程复验分别记录，不能把连接到函数当成反链已验收。

### 10.1 本包实际验证与交接（2026-11-28）

正式Windows/Rust 1.95 crate最终`test --lib --no-run --offline --message-format=json`成功（48s），`check --all-targets --offline` exit 0（34.22s）。对生成的lib测试程序仅制作临时副本并嵌入Common Controls v6 manifest，执行`commands::ai_tools:: --test-threads=1`：**35通过、0失败、0忽略，11.81s**，包含六项本次专项与此前文件、搜索入口、会话/项目、知识引用、审批和需求编辑回归。未启动新桌面或MCP子进程，MCP矩阵调用正式JSON-RPC handler，不冒称外部模型实测。

- 三种正文身份（entityId/sourceUri/expectedDocumentHash）以及get_requirements/requirement_sources/requirement_manifest，在未授读、只有写/回收、停库和撤权时拒绝；错误没有受保护正文canary。显式readAllowed且库启用后正常，近似目录前缀和普通无hash设计预览保留。
- 应用data位于docs/Plan内、甚至同目录知识库已获读授权时仍拒绝通过需求通道读取；设计原件在独立未授权库时manifest拒绝，授权后真实冻结该设计原件，规则硬链接原件拒绝。
- 已固定原件的读取在另一SQLite连接撤权后返回前复检失败；Plan库存中新文件出现后拒绝旧全集；多硬链接别名拒绝。既有清单hash漂移正反例本轮重新通过。
- 真实单文件超过1MiB拒绝；真实33个各1MiB的原件使三种完整投影工具明确拒绝总预算，不能发出部分完整结果。
- knowledge_links不再调用旧片段读取入口，按可信项目进入知识网关；无绑定/失效绑定拒绝。本轮本Feature测试不替知识网关的改删、反链修订和预算专项签署通过，该部分由FEAT-008分别交接。

初版工具测试29通过/1失败保留为历史：受限Story夹具放在现行树不扫描的任意目录导致编号正控不存在，已移至约定Story目录并保留原断言；容量测试随后升级为真实原件全集。最终测试只引用重编后的候选，不能复用初版通过结论。

最终源码SHA-256：`ai_tools.rs` **F2628DE68BB7A4F45849345D8CDCD24A3B000B10807B6FAF0DFCC9FB67B00558**；`ai_file_scope.rs` **298C1674573BC8498B79F098D83048B49C746A28F528939D7B1556123F0C036A**。原lib测试程序SHA-256 **A40C0F0D843BA631AC8B350271E9EE920B2444DEB7F11B25367A9A553CFAD1C4**；只嵌系统控件manifest的临时副本 **71E142D37EE2BA37C1FD97DFA759FC7A17694728CD73AC27B5A303EF8B77C6E1**。限定文件diff检查通过。本writer产品源码冻结且Cargo释放给知识Feature；正式本地报告为`REPORT-CR107-FEAT023-需求读取权限-v4.md`。新候选实际stdio canary、完整集成/独审及用户验收仍由协调层完成，Story仍验证中。

## 11. READ02 Windows普通与规范项目根兼容（2026-11-28，v5方案）

归属FEAT023／STORY-079／AC-STORY-079-CR107-02、04，沿CR107正式编码授权。本包只修改`ai_tools.rs`需求读取局部路径与私有回归，必要时同域`ai_file_scope.rs`；不改变工具schema、权限、持久化、UI。现存DB目录绑定合同接受可访问普通绝对路径；DB迁移测试也保留此形式。READ02新增读取分支使用原DB根参与Windows规范路径比较，使正常LLD无hash预览因extended路径前缀不一致被误拒。旧`requirement_project_root`已有canonicalize，故按同一受支持根语义修复。

选定最小方案：`read_requirement_doc`在无hash/entity目录边界计算前，把`AccessPolicy`持有的原登记根规范化为当前本地根；AccessPolicy仍保持原DB绑定用于返回前精确复检，实际文件打开仍通过现有RootedPath/普通句柄/知识和应用数据授权。不得把starts_with改成字符串前缀或跳过reparse检查，不添加读取降级。hash分支维持现有清单原件核验；全集和manifest保持原授权/预算/返回前复核。无持久化变更，无需迁移；无界面或滚动区域，UI-SCROLL-001不适用。

验证：同一合成DB分别保存普通Windows绝对根和canonical根，核普通设计预览、相似前缀公开目录、entity/sourceUri/hash三分支和需求全集/manifest正控；未授权/只写、显式read授权、撤权、停用、应用数据保护仍按既有矩阵拒绝。先新增测试实跑保留失败，再修复重编执行工具全域与搜索回归、all-targets。最终MCP由根在新候选执行；不引用旧candidate为修复通过。

### 11.1 v5实际验证与交接

正式新增矩阵在修复前实际复现普通根公开预览误拒（0通过/1失败，日志保留），最小局部根规范化后正式工具全域36/36、搜索回归7/7，均0失败/0忽略；最终lib no-run与all-targets exit0。新增矩阵覆盖普通/规范登记根、公开/相似前缀预览及三身份/完整投影的独立授权、停用、撤权，原data/句柄/设计原件/预算回归同时重跑。生产demo_seed直接保存普通根佐证该形式不是非法测试数据。详见[本域报告](../Test/REPORT-CR107-FEAT023-需求读取根形式兼容-v5.md)。

ai_tools最终SHA256 `05259CD73154627347EC9441E52E30391EF588DE6EE6109B3F501930DF0BCD55`，ai_file_scope保持`298C1674573BC8498B79F098D83048B49C746A28F528939D7B1556123F0C036A`。原lib测试EXE `47D5A07FC45E6358B594952566485462C3E3304D57D930C4FE1233D35573C7AF`，临时清单副本`D41308601115DFA77C24BA6D301D4CAA964038EC9670F71EF14808748FA48505`。产品停写、Cargo释放；全库915项、新桌面候选MCP及独审由根完成，不沿用旧71DA候选为本修复代签，Story仍验证中。

## 12. 最终目录与平台工具标签修复准入（2026-11-29，源码前登记）

执行身份为`NestCraft@D:/work/NestCraft + FEAT-023 / /root/feat023_final_visual_v2`，用户CR-107原开发授权有效。协调层已明确限定两文件source GO；唯一实施树为`D:/work/NestCraft-cr107-integration`，主树只读。改前原始文件及既存diff已保存，本轮不覆盖其他writer的差异。

### 12.1 已复现事实与采用设计

最终v13应用在两个独立临时profile运行未修改的设计与软件。窄诊断`run-1795915186089`于2026-11-29 09:19:46～09:20:05+08:00退出0：真实UI发送进入生产平台SSE解析和业务工具，3次本机协议请求、2项tool_use/tool_result持久化，发现工具成功且`authorizationChanged:false`、非法组加载失败且`isError:true`；5张原始全帧及其显示副本完整保存、实际逐图查看。此为缺陷证实，不是完整动态视觉矩阵。

- `F023-LABEL-01`：平台生产toolUse携带裸`discover_tools`/`enable_tool_group`，标签映射只识别MCP前缀，真实成功/失败卡直显英文。预期使用既有中文标签，保留原始工具身份、参数、结果与错误。
- `F023-GROUP-01`：四个`workbench.reverse_*`在软件目录归“基础”，现行有效可操作设计归“项目与需求”。应修软件分类；设计不改。
- 逐名复核另见五个`workbench.execution_*`软件归“基础”、有效设计归“其他”，登记为`F023-GROUP-02`待协调层核定受影响源码范围；当前两文件GO不允许擅改目录渲染组件或隐藏工具。

设计采用[UI-CR107-FEAT023-v3](../UI/文档/UI-CR107-FEAT023-工具目录与状态呈现.md)及其继承UI-CR060的中文步骤／消息规则；说明SHA-256为`305F5EC3C971C20CE0D24323DF12FAA8724F514292E64E4BF6D3580623818978`。可操作`data2.js`为`49829CA3962A2FFEBD0F2031F38D28A368EC74A7DEF4B9DEA19B82681D1148C5`，`cr085-abilities.js`为`D36B2F03D9AA5BF4C38B62DDCEB2F5FD9FDC5D1288EA16BA1A93CD6B01D14F2D`；未修改可操作设计或反向覆盖有效预期。本次关联`AC-STORY-079-CR107-06`、`CR107-T07`，受影响场景为SC-STORY-079-CR107-01/04/05/06及v2逆向目录分组。

### 12.2 白名单、方案与义务

本次正式源码仅允许`src/modules/chat/sessionRuntime.ts`中的工具显示名映射和`src/modules/settings/capabilityHelpers.ts`的`builtinToolCategory`。改前SHA分别为`5B387B113A85F71EBCE30D56DD847950C4F453E4DE7B6B84F736BFD08EB61B61`和`2AC862FF4E943145DD1CCC22B0C0FAF2ADC052028CB35174A28AED8B358EAA36`。标签只对确切已登记的工作台工具名处理裸名／既有`mcp__workbench__`名，未知或外部命名空间保持原名；原始消息、运行时、状态、权限和工具执行均不改。分类只补有效设计要求的reverse工具，不改变其他业务授权。无DB结构、迁移、Rust或依赖变更。

UI-SCROLL-001采用[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md)与[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，源SHA分别`B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`和`FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`。本次分类改变目录内容分布、标签影响消息宽度，能力列表与消息／结果溢出适用；不因没有修改滚动机制而豁免。

验证先以实际导出函数覆盖裸名、MCP前缀、未知／外部原名、原型键与分类正反例；对现有recordToolUse/recordToolResult验证真实成功／失败状态未变，再运行TypeScript与前端构建。正式源码停写后交根统一v14候选，禁止以修后源码配旧EXE签通过。新候选浅／深×1280／390执行目录／开关／中文标签和真实结果的同条件设计／软件对照；两个真实scroll位移间隔小于700ms、continuous自首至少700ms而自末小于700ms且raw前后active、停止隐藏、无位移hover/focus不唤醒、宽差小于1px、草稿／焦点／选区及嵌套保持；保留raw/hash/实际比例/decoded并实际查看全部责任图。未取得这些结果前，T07与本次AC保持验证中。


### 12.3 三文件准入与v4恢复（2026-11-29，正式源码修改前）

旧v2执行在改源前断线，v3未收到任务且未写入；协调层现已通过持久工作包将同一FEAT-023唯一writer转交`/root/feat023_final_visual_v4`，原CR-107开发授权及有效设计保持。已重新核342源与v13逐字节一致、12构建输入不变，原生诊断进程已退出；三份改前完整字节、SHA及既存diff另存，不覆盖v2原件。

协调层已独核`F023-GROUP-02`，其五个精确身份为`workbench.execution_task_list`、`workbench.execution_event_list`、`workbench.execution_status`、`workbench.execution_start`、`workbench.execution_stop`；有效可操作设计将其放入“其他”。软件固定五组，故仅改分类会使工具行丢失。本增量取代§12.1中“待协调核定”及§12.2两文件白名单：在原两文件限制上，只新增`src/modules/settings/SettingsTool.tsx`现有groups内的`other/其他`并仅在该组有工具时展示，原开关、风险、权限和执行合同不变；helper只精确调整四reverse和五execution。第三文件改前SHA为`D029952DA551FC959BCC3641E47C953187FE9B0E9123AFBB9FD70D7FB3DE158A`（以本次备份pins.json的实际值为准）。工具中文名只命中已登记自有键，未知／外部命名空间与原始结果原样保留。

关联AC-STORY-079-CR107-06与SC-STORY-079-CR107-01/04/05/06，继承§12.1 UI-CR107-FEAT023-v3的说明和两份可操作资源SHA，均已实际核对未变。DB仍复用现状，无迁移。UI-SCROLL-001沿§12.2所列版本／hash，适用目录内容分布及消息名称宽度；本次不改滚动机制，不免除后续浅／深×1280／390的目录／消息严格700ms、真实位移、raw截图前后active、停止／hover-focus、保宽草稿选区焦点嵌套及全部原图审阅。软件与设计不得以注入样式修饰结果，旧v13不能替修后新bin签视觉通过。

实施顺序：保留有意义红测→只三文件最小修复→实际导出函数和真实组件分组投影的绿测，核新增目录无丢失／重复且空“其他”不显示→TypeScript检查→精确三文件delta和设计／输入／Rust冻结核验→停写交根统一v14。后续实际新候选原生及用户验收未完成，本节是准入，不是修复或验收结论。


### 12.4 v4三文件实际修复与停写（2026-11-29）

`toolDisplayName`现在仅对已登记自有键处理裸名／既有MCP前缀，并使用own-key检查，未知、外部命名空间和原型属性名保留原文；未改消息、事件、权限或成功／失败状态。`builtinToolCategory`只新增四个精确reverse→项目与需求、五个精确execution→其他；`SettingsTool`只为非空既定“其他”组增加显示，原五组、每工具开关和风险保持。已按改前完整字节逐个重建预期文本，三个文件分别只包含这几个目标局部修改，无整文件格式化。

真实导出函数及实际SettingsTool函数在隔离I/O／hook输入下的投影回归：改前实际53通过／39失败（exit1），改后92通过／0失败（exit0）。覆盖注册裸名／MCP名、未知／外部／原型键、空身份、四reverse／五execution及近似未登记名，实时与历史成功／失败／待执行状态保真；从真实原生目录原件抽取完整工具清单，实际组件分组无丢失／重复、五execution可见、原五组与每工具开关保持、无execution时其他组不展示。该组件投影不模拟原生渲染或代签视觉。首个测试夹具因JSX编译配置失败保留日志，修正仅测试配置后才取得上述真实红绿结果，不把夹具错误计为产品失败。

`npx tsc --noEmit`和三源／本域LLD限定`git diff --check`均exit0。相对v13仅三个前端文件变更，其余339源、113 Rust源、12构建输入及有效可操作设计SHA完全不变；源码已停写。SHA如下：

- `src/modules/chat/sessionRuntime.ts`：`132875C75C85C288CBCDA738CB1D5B1A6CFA254A4296FC48D3A722ECA7A423E6`。
- `src/modules/settings/SettingsTool.tsx`：`507424F33FBB5476FF4C2A73EA789374A55681BAC5AA011460723941050F6F3A`。
- `src/modules/settings/capabilityHelpers.ts`：`7CEA91060BEE9AF3E33534F26FEB558BE392080CD0E89EC75BE6C4B1EF512B97`。

精确delta、源指纹、红绿和TS日志位于本地`CR107-feat023-final-v4-source-handoff.json`所登记原件，协调层据此统一构建v14。尚未重建桌面、未执行修后候选四配置目录／中文标签／真实结果和严格滚动成对原生视觉；F023三项此时为“代码修复、定向回归通过、等待原生复验”，不提前关闭AC或Story，不声称完整视觉一致／用户验收／发布。

## 13. 最终文案与工具行差异处置准备（2026-11-29，尚未修改源或设计）

本节归属FEAT-023／STORY-079／AC-STORY-079-CR107-06、CR107-T07，并关联AC02/04/05的既有业务边界；执行者`/root/feat023_differences_v8`。用户原CR-107明确开发和子代理评审授权不变，唯一工作树为`D:/work/NestCraft-cr107-integration`。当前v15源／设计／构建输入／bin冻结，FEAT-017独占原生验证；本包只读分析，允许本域LLD和Test/tmp准备，未获新的source/design GO，未修改正式源码或可操作设计、未运行原生／Cargo／构建。§12.4保留当时事实，下述为后来实际采集的新发现，不改写旧失败或通过身份。

v14原生attempt18已取得116图对／12动态／352原图／12次真实UI→IPC→生产SSE请求、0错误，原件`cr107-feat023-native-v4-final-result.json`的SHA-256为`B2A55577644DBD81AE7CC90205FB5AD41288CE02FCAA8C77F2E6992E409C0B08`。该结果是技术采集完成等待全图审阅，不能签视觉通过。根负责44联系全量实审；本执行实际打开五张原件：浅390知识restore设计／软件、深390服务器新增行contact028、浅390工具头设计／软件，逐SHA和实际发现保存在本地`CR107-feat023-final-differences-v6-ready.json`，不代根签其他未查看帧。

### 13.1 三项开放差异及最小方案

1. `F023-FINAL-COPY-01`：22个唯一目录描述在四配置形成88条差异。目录事实来源为`capabilities::BUILTIN_TOOLS`，前端直接显示`ToolEntry.description`。其中`knowledge.restore`的可操作稿遗漏写授权，而[STORY-036 AC-STORY-036-CR107-03](../Plan/Story/STORY-036-知识库正式实现.md#cr-107ai受管markdown操作2026-11-27)明确恢复需write+recycle；软件权限及已有说明正确，不能为迎合稿削弱授权。拟先仅在`workbench-v4/data2.js`将恢复说明补为“需用户写及回收授权，从回收站恢复文档”，同步本域UI版本／覆盖和总览登记并实际打开核验，再统一软件目录说明。其余21项按现行可操作稿文案修软件，不改有效设计迎合软件；建库不自动授权、仅当前项目撤读分别继承AC02，待审逆向／授权执行／批准不等成功继承AC04/05。22项准确转换及仅restore一项设计转换已经准备在本地`cr107-feat023-final-differences-v6-preparation/`，均未应用。
2. `F023-FINAL-VISUAL-02`：有效工具行由`cr059.css`、`cr085-abilities.css`和`pages.css`继承定义；软件`settings.css`给行更深内缩、底线、不可收缩名称、说明nowrap／ellipsis，窄屏规则只有flex-wrap而没有设计的名称宽度，长`server_prepare_*`把开关挤到下一行。低风险软件灰而稿绿；深色中风险软件仍浅黄，风险字号／字重及开关尺寸也不同。拟只在`src/modules/settings/cr085-abilities.css`限定`.cr085-tools`覆盖有效工具树规则，恢复设计子列表padding/grid gap、工具行7px10px及圆角、可收缩名称和窄屏`calc(100% - 80px)`、说明自然换行、10.5px/600风险及主题令牌、34×20开关/16px滑块。保留现有warn/bad类即可，不为颜色另改TSX。不动通用设置壳、供应商／技能／MCP配置表单；同页存量和MCP工具行会受此树规则影响，必须纳入回归，由根先核继承布局边界再发精确source GO。
3. `F023-FINAL-LABEL-03`：实际浅390两图的“工作台·发现工具”中文和名称内中点一致，不能据此判为名称全角／半角错误。真实差异为软件名称与状态之间缺设计的“ · ”分隔，软件双span/flex gap8和12px状态字相对设计单metadata 12.5px不同。`toolDisplayName`映射已经正确，不建议再改映射或Rust工具label。若根完整图审核定该继承工具头修复范围，拟最小白名单为`MessageList.tsx`工具metadata和`message-zcode.css`对应head/status选择器；保留真实成功／错误／unknown／退出码及原始身份，不由此扩大重做整消息壳或结果卡。该范围仍待根核定，不将五张图审写成全图通过。

### 13.2 Rust、DB与验证影响

`BUILTIN_TOOLS`描述仅在`tool_list()`返回`ToolEntry.description`，capability表只查enabled，不持久化这些描述；模型使用的`ai_tools::workbench_tools`有现存独立ToolDef描述／schema，本方案不改它的参数、协议、权限或执行语义，也不另造前端文案映射。若改`capabilities.rs`，113份Rust源精确不变的继承条件失效，旧904通过／0失败／11忽略不能继续标作最终源码的完整全库实跑。根须安排新构建、正式crate工具目录／原工具权限回归及最终审查所需的全库复验或明确受影响分析，不能声称Rust未变。无DB字段／迁移／依赖变化，复用现存capability开关和运行合同。

UI-SCROLL-001沿§12.2的UI-CR049-v1及CR049 SHA。内容高度和消息头宽度受影响，能力目录、消息区及嵌套JSON结果均适用：浅／深×1280／390同条件真实位移，连续raw帧自身距首≥700ms／距末<700ms且raw前后active，初始／hover-focus无位移／停止隐藏，保宽<1px、草稿／焦点／选区和嵌套保持，原帧SHA／物理比例／decoded及全部责任图实际查看。新设计或源变化后，对应旧v14证据保原身份，不能预签新候选视觉通过。

执行顺序为：根审具体提案与边界→独立设计GO补restore已确认规则并登记／实看→等待017原生结束及根解除冻结→精确source GO→本域最小实现／定向回归／停写→根统一新候选及受影响集成→本域最终原生／全图和存量行／受影响聊天回归→本域与共享状态及独审。当前三差异均开放，未声明修复完成、视觉通过、用户验收或发布。

### 13.3 v7具体提案与同条件取证准入（2026-11-29，未应用）

恢复执行者`/root/feat023_recovery_v12`已按持久工作包完成第二步具体提案，仅写本域LLD及本地准备文件；没有正式源／设计GO，没有改源码、可操作设计、依赖或构建输入，也没有启动native／Cargo／build。根已有的44联系图352原图全审保持原v14身份，本执行重新实际查看深390长服务器行联系图及浅390工具头两原图，只对这三张登记实看，不代全量签署。三个差异继续开放。

精确软件白名单拟为四份：`src-tauri/src/commands/capabilities.rs`仅22目录描述；`src/modules/settings/cr085-abilities.css`仅追加`.cr085-tools`树覆盖；`src/modules/chat/MessageList.tsx`仅在工具名和状态span之间插入真实“ · ”文本；`src/modules/chat/message-zcode.css`仅metadata head恢复单行内文字流、12.5px／1.75及state12.5px。状态span内容、真实状态计算、工具身份／中文映射、原始结果／JSON、权限、schema及其他消息壳不变。工具树CSS恢复有效设计的子列表padding／grid gap／透明背景、7px10px行内边距／6px圆角／无底线、可收缩名称及自然换行说明、10.5px／600风险及主题令牌、34×20开关／16px滑块与14px位移；窄屏左20px、名称`calc(100% - 80px)`、说明order4全行。风险沿现有warn／bad类，不增TSX映射；不改通用`settings.css`、Skills、供应商或MCP配置表单。

该树覆盖同页全部既有内置及MCP工具行，故回归范围明确包括原五组／其他组、长名长说明、低中高风险、原开关启停／禁用、展开收起及空MCP组；既有MCP行没有单工具开关的行为保持。metadata回归涵盖完成／失败／运行／未返回、孤儿结果、拆分调用／结果、退出码及未知名。可操作视觉来源仍为§12／13.1登记的有效工具树和metadata模板；完整提案不是新的视觉设计，也没有更改有效设计去迎合软件。

先行设计白名单仅`data2.js`恢复一条说明补足已确认write＋recycle、本域UI说明登记UI-CR107-FEAT023-v4；总览由根统一更新。先实际打开浅深×1280／390恢复行并登记资源hash、覆盖和规则，再根发精确四源GO。准备阶段`data2.js`目标SHA为`4B66EBD13835D2327E936858784410DB1044AF656E46FF374A5BDC336F5EF297`；四源目标依次为目录描述`BE9C652FF0538CBB5A13B0F0B2C8D3D814F5CF63F97452F6F89DA8C8B194E65D`、工具CSS`D422FB4DF1033F42DA1B94E2A6C507C603CD7CDBEA191ECB9B3274DA671385B7`、metadata TSX`52F67EB63D44A1AB7A037266637B3A96DB1293F0EEED3B65A4C55A196A2973C5`、metadata CSS`7C7736E44D42447268365EBACC4A3A46ABB3A6CFA89BB8847C499B0294A453CC`。这些是未应用提案指纹，不能当作现行软件指纹。

取证离线诊断已确定两项条件差异：旧驱动把持久化成功结果JSON.parse成对象，而有效设计对string原样保留、对对象才pretty；直接执行设计原stringify函数对四配置8条输出验证全部原string保真，4条成功JSON经旧对象投影确实改变换行。旧宽屏软件消息区992px而设计371.200012px，窄屏软件390px而设计371.200012px，原因是软件停在工作台全会话、设计在需求页侧栏。后续驱动只在测试侧原string投影、用真实UI把软件切至需求AI侧栏，并在捕获前硬断言实际消息区宽差<1px；不注入样式、不改产品JSON或重做壳、不删除护栏。驱动提案仍留旧候选身份，必须由根在新候选下另建正确manifest／GO／lane／UI版本pins后才可运行；尚未实测同宽是否通过，不能据离线诊断签结果卡视觉一致。

完整文件提案、基线字节、最小正反delta及8条输出／四配置宽度记录已落盘`CR107-feat023-final-differences-v7-ready.md/json`与对应preparation。准备脚本实际exit0：6份提案全部反向逐字节还原、CSS解析／范围校验通过、TSX语法错误0、驱动语法通过；这不代替新源类型检查、实际视觉或全库。342正式源、12输入、18本域pins、125工作台设计资源、规则和双bin精确冻结核验通过。无DB／迁移／依赖变更；改Rust描述后必须重跑正式Rust全库，旧904／0／11不代签新源。

UI-SCROLL-001沿§12.2版本／hash，目录、消息及结果嵌套因内容高度和metadata宽度变化均适用：浅深×1280／390同输入同局部宽，真实scroll、700ms末次停止、continuous raw自身距首≥700／距末<700且raw前后active、无位移hover／focus不唤醒、初始／停止隐藏、保宽<1px、草稿／焦点／选区／嵌套保持及原帧SHA／比例／decoded／全部责任图实际view。新源／设计证据仍未执行；先设计实际检查、根解冻及source GO、本域最小实现／回归／停写、根新全库和统一候选，再原生／全图与最终独审，不能跳过。

### 13.4 v8仅设计GO实际结果（2026-11-29）

根磁盘仅设计GO后，已精确应用`data2.js`的restore双授权说明一处，目标SHA确为§13.3所列`4B66EBD13835D2327E936858784410DB1044AF656E46FF374A5BDC336F5EF297`，反向转换逐字节恢复原件；本域UI说明先登记预期再补实际结果，采用UI-CR107-FEAT023-v4，最终说明SHA为`D42E786CB70EA1725E08275904DB40434EFC153E6238DA7D47B523AEEED14B59`。共享总览由根后续实审登记，本执行未改索引。

隔离Microsoft Edge设计浏览器从唯一入口进入Tools知识组，浅／深×1280×720／390×844四配置0页面异常。4原始全帧和4同源未缩放裁切均经实际view_image查看并逐SHA登记，双授权说明完整、风险中与启用开关保持，窄屏自然换行，无本次新增遮挡。证据目录`docs/Test/screenshots/cr107-feat023-design-v8/run-1795927001422/`，完整本地交接为`CR107-feat023-final-differences-v8-design-handoff.md/json`。本轮仅设计单说明检查，不代软件、全域设计或UI-SCROLL-001动态验收。

342源／12构建输入／124其他工作台设计资源／双bin及其余冻结pins仍精确一致，限定diff检查exit0。正式源没有写入，未启动native／Cargo／build；三项软件差异仍开放。已准备未来新候选原生参数化提案，要求显式root候选版本、laneOwner及获批UI v4 pin文件，保留原string结果、真实侧栏选择、局部消息宽差<1px和全部原帧时序护栏；仅语法核验，尚未执行，还需存量／MCP行覆盖扩展。当前停止正式写入，等待根总览、017释放和精确四源GO，不把本次设计GO扩大为软件授权。

### 13.5 v9独审CSS层叠阻断修正（2026-11-29，仅提案）

根已实看v4四配置恢复行并登记总览，017 lane已释放；但独审发现`F023-REVIEW-CASCADE-01`，因此v7四源仍不得应用。真实bundle的能力CSS先于设置CSS，`.cr085-tools .switch`与后加载`.set-modal .switch`同优先级，后者30×17轨道／13px滑块／on left15覆盖设计尺寸，叠加提案translate14会越轨。该发现已核真实bundle SHA及源码`settings.css:63～65`，不通过改有效设计或全局CSS规避。

v9完整四源提案相对v7仅在工具CSS四个开关选择器增加`.tree-tool`一层，即`.cr085-tools .tree-tool .switch`及原attribute／pseudo后缀；其他三份提案逐字节不变。修正提高优先级且进一步限于本页工具行开关。工具CSS目标SHA更新为`0EC9247276BDA340A2FE78AF05BDD63C1CBD2BA3F090755EC1600614F7A99FD2`，其余三源目标沿§13.3。四份baseline及精确正反delta均核验，v7原件保留。

实际合成CSS层叠夹具用真实source样式按真实bundle顺序，在隔离Edge覆盖浅／深×off／on：旧v7复现30×17／13px、on右端42px超30px轨道；v9四例均34×20／16px／left2／on translate14、右端32px留2px。该夹具只证明层叠计算修正，不是正式软件原生视觉、UI-SCROLL-001动态或全量图审。完整结果位于本地`CR107-feat023-final-differences-v9-ready.md/json`及独立v9提案目录。

342源／12输入／双bin仍为v15，设计保持根登记v4全部pins，未改正式源／设计／共享文档，没有build／Cargo／native。metadata真实状态和原string、工具身份、权限／ToolDef、22描述、其他CSS与滚动算法保持原方案；存量builtin／MCP行回归、同输入／同消息宽、新Rust全库与UI-SCROLL-001全责任原生验证义务不变。当前仅修正提案、等待独立复核及根精确四源GO，三项软件差异仍开放。

### 13.6 v5全目录设计与v10提案（2026-11-29，未应用源）

共享工具树影响全页后，根暂停旧sourceGO；本次核18条已授权存量能力后补齐58builtin和搜索组，保留原40有效文案。MCP发现schema不提供可信风险评级，沿用统一中提示，无独立开关；业务样例保留，11行协议边界/空组通过显式按钮载入并标合成，不覆盖其他设置草稿。完整授权/场景/源版本以[UI-v5](../UI/文档/UI-CR107-FEAT023-工具目录与状态呈现.md)为准，实际目录全图/严格动态见[设计报告](../Test/REPORT-CR111-FEAT023-全工具目录设计覆盖-v5.md)。

v10仅tmp四源：capabilities共32description（22原提案+10有效旧设计），CSS/MessageList/metadata保持v9逐字节。新capabilities目标016250485BBFF428E5543CBB6C4A9E1CE38FC02E394FBD3CB000AC958C940EEB，其余三源目标沿13.5；四源精确正反byte核验通过，正式软件仍v15。没有DB/依赖/权限/ToolDef变化。设计不是软件证据；仍需独审、根总览/精确sourceGO、类型/全Rust/统一候选及全builtin/MCP/metadata同输入同消息宽原生三滚动区/严格raw/全图。

### 13.7 v12精确四源实施准入（2026-11-29，修改源码前登记）

唯一执行上下文`feat023-cli-v12-recovery`，协作projectId仍为`NestCraft@D:/work/NestCraft`、featureId为`FEAT-023`、Story为STORY-079。用户「可以，就这么干，授权你开发」「把需要补全的能力补全」已明确授权正式实现；本次按2026-11-29独立恢复指令及新GO正式实施，只修CR-107既定目录说明、工具行/开关及metadata三类差异，不替代其他Feature业务开发。源HEAD为`232b00094bcb82e4574e42cada5d6eb89f810438`，保留集成树中所有既存未提交改动，主树只读。

采用[UI-CR107-FEAT023-v5](../UI/文档/UI-CR107-FEAT023-工具目录与状态呈现.md)和继承的v3/CR060工具消息设计；浅/深×1280×720/390×844下58builtin、11条显式合成MCP边界、空组、六组完整顺序、总闸与单项on/off/disabled设计检查，以[本域设计报告](../Test/REPORT-CR111-FEAT023-全工具目录设计覆盖-v5.md)及根完整准入为依据。设计与软件证据分开，不以软件反向覆盖有效设计。根准入和资源指纹以本次新GO记录为准；历史暂停的v8 sourceGO不得执行。

本次精确源提案SHA-256为`6A40DFA5680C5CAC4288AEC1FC40867E4CE8549612B9D0EFC61EF05E1E020C6A`；根独审继承v11八组精确核查，并独立核v12四源正反、三目标／CSS前缀逐byte继承、两条opacity1及无关开关负例；结论为 passed-v12-root-independent-exact-delta-review-awaiting-source-go，SHA-256 2580A7548B3C4690574FFFEEB72D2BEBF2FB645D70F0B7CA398994F765C2D0BA。静态提案准入不代软件视觉。新sourceGO SHA-256：`F568E7CF022FFE51C8375BCC1EF0D339AF97B3A0DF6387AF2855E7289287F512`；实际根设计准入：`docs/tmp/CR111-root-feat023-v5-design-admission.json，SHA-256 9F051CB29DE3997B348FA6B78233B5E4A673EC564157326F2E7FEB2F3C405CE0`。根设计准入的历史“sourceGO未发”及opacity待办由本次锁定v12独审与GO完成代码层处置，不改写历史文件；F023-V11-DISABLED-01、F023-V11-DISABLED-OPACITY-01、CR111-F023-DESIGN-VERIFY-01均仅为“批准提案已处理、待新软件原生复验”。若任何目标或源/设计pins不同，先停止并重新核对，不用旧批准放行。

| 唯一允许正式源 | 精确目标SHA-256 | 本次变化 |
| --- | --- | --- |
| `src/modules/settings/cr085-abilities.css` | `75741975CF1926A7B23E5E8F008F5E04A79396C78121799FAAF3D9EE43EAEB49` | 仅本页工具行/风险/窄行及树内开关，树外总闸4个精确作用域规则及总闸／树行两条disabled opacity:1；轨道34×20、滑块16，真实disabled／checked／忙语义不改 |
| `src/modules/chat/MessageList.tsx` | `52F67EB63D44A1AB7A037266637B3A96DB1293F0EEED3B65A4C55A196A2973C5` | 名称与状态间仅插入有效设计中点文字；不改中文名映射、状态计算、退出码和原始输出 |
| `src/modules/chat/message-zcode.css` | `7C7736E44D42447268365EBACC4A3A46ABB3A6CFA89BB8847C499B0294A453CC` | 仅两条metadata head/state回归既定内联文字流及12.5px/1.75 |
| `src-tauri/src/commands/capabilities.rs` | `8AA8307D4A1B6A4EEA9F1E37B577A005AEB8DD0EDD84C6B66763D5E4D637D81C` | 32项说明与三次完整tuple移动，保持58个身份/risk/action、注册段外字节及实际ToolDef/schema/dispatcher/权限 |

三次目录移动：get_context移至fs.read之后；list_projects/create_project/update_project移至requirement_sources之前；knowledge.links/graph移至set_kb_grant之后。完整分组12/4/13/14/10/5逐项与设计一致；该静态目录只由tool_list显示和成员集合测试消费，不是运行执行顺序。未来新增消费者须重新审视此结论。MCP仍统一中风险提示、无逐工具开关，不把夹具输入risk当安全事实。

#### 本批完整义务与验证分工

| 义务 | 需求/设计与范围 | 本次实施及验证 |
| --- | --- | --- |
| V12-BOUNDARY-01 | AC-STORY-079-CR107-01～05、CR107-T01～06全部保留；本批无权限/服务/状态/数据库变更 | 四源逐byte目标与可逆delta；其余338源、12构建输入、两bin和有效工作台设计资源不变。相关旧技术结果仅按精确未变源继承，不冒新端到端 |
| V12-COPY-01 | AC-STORY-079-CR107-06、SC-079-V5-01/03/04 | 全部58行说明/风险/默认开关保留有效设计；32处说明变更核对；含restore双权限、不自授读权和save_server凭据边界 |
| V12-ORDER-01 | SC-079-V5-01与完整组序 | 六组每行完整顺序与设计一致；后续原生同时看整组截图与逐行，不能逐名定位掩盖排序差异 |
| V12-CONTROL-01 | SC-079-V5-02、STORY079原AC07的现行58项增量 | 总闸/单项on-off-disabled宽窄浅深；尺寸/滑块边界与状态持久；切总闸不删行、不丢单项状态。真实pending软件采集与设计分开 |
| V12-META-01 | SC-STORY-079-CR107-04/05/06、SC-079-V5-05、原AC08 | 生产ToolBlock/buildBlocks测试运行/完成/失败/未返回/孤儿/拆分/非零退出/unknown payload/未知名称，保留真实原始string和身份；后续原生同输入且真实局部消息宽差<1px |
| UI-SCROLL-001 | 目录set-scroll、消息、嵌套结果三个区域，含动态MCP列表与原生输入编辑；不是无适用项 | 初始/hover/focus隐藏，真实位移显示；continuous raw本身距首≥700ms/距末<700ms且前后active，末次700ms后隐藏；宽差<1px，保草稿/焦点/选区/父子隔离；不得注CSS/隐藏参数，完整责任图实际查看 |
| V12-REGRESSION-01 | STORY079原AC09、CR107-T07 | 本执行者仅npx tsc --noEmit与真实导出函数/生产render定向回归；新Rust全库、统一构建/smoke/五MCP/验证器和新候选原生成对全图由根串行执行。Rust已变，旧904/0/11不作当前全库 |
| V12-ACCEPTANCE-01 | 原AC10及全部本批视觉、用户验收 | 真实外部模型/主机、软件视觉和用户验收没有结果前保持未执行/验证中；应用目标字节不表示已完成 |

UI-SCROLL-001采用[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) SHA-256 `B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E`与[CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md) SHA-256 `FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2`，读取全文后显式登记。本批不改滚动算法，仍必须按受影响内容实际验证。UI状态或设计源变化使受影响旧证据失效，不因静态数量通过放行。

数据结论：复用现有capability/setting和消息数据；无新表、字段、索引、迁移、凭据或持久状态，DB设计不变；MCP启停和后端授权均不改。无依赖、配置、发布或其他页面改动。

实施顺序：先保留当前459通过/10失败的生产组件红测→根设计/新精确GO与本节登记→首写前全量复核→按完整Buffer逐byte应用四源→回读目标及338源/12inputs/双bin/设计冻结→npx tsc --noEmit与定向绿测→停写交根统一候选。若应用中断，先核实际四源与不确定写入记录，不盲重试。回退仅在确认当前字节仍为本目标时，按本次保存baseline和逆delta恢复本批四源；保留既存改动，禁止reset或整仓覆盖。根构建、原生和用户验收均另记实际结果。

#### V12-AC-COVERAGE：全量义务承接与未验证边界

原文单源为[STORY-079](../Plan/Story/STORY-079-AI内置工作台工具集.md)及本LLD §4；本清单不改写历史AC，不把原12工具数量当现行58分母。

| 稳定义务 | 原标准与本批责任 | 判定／后续验证 |
| --- | --- | --- |
| V12-ORIGINAL-01 | AC-STORY-079-01／02，派发注入及正式MCP协议／工具启停 | 本批不改注入、协议和handler；338其余源精确冻结。本轮不重跑子进程，根统一候选复验 |
| V12-ORIGINAL-02 | AC-STORY-079-03／04／05／06，项目／需求／知识／服务器工具合同 | 仅改静态目录说明与顺序；schema、身份、风险、权限、凭据边界与业务service保留；根按新源全库和五MCP复验，不以目录文本代业务通过 |
| V12-ORIGINAL-03 | AC-STORY-079-07，现行58builtin／11合成MCP／空组／六组顺序与启停 | 定向生产SettingsTool渲染验证真实props；新候选总闸／单项三态浅深宽窄、持久保持及所有行成对图仍必需 |
| V12-ORIGINAL-04 | AC-STORY-079-08，中文步骤及工具消息状态／耗时／原始结果 | 运行／完成／失败／未返回／孤儿／拆分／非零退出／结构化unknown及外部未知名生产渲染回归；新候选同原始string及同实际局部宽差<1px复验 |
| V12-ORIGINAL-05 | AC-STORY-079-09，全库／构建／smoke | 本执行仅npx tsc --noEmit及既有生产组件定向检查；不开build／Cargo／native。Rust字节已变后旧904/0/11只保旧候选身份 |
| V12-ORIGINAL-06 | AC-STORY-079-10，真实CLI／模型端到端及用户验收 | 本次未执行，不使用私密凭据／付费外部环境，不代用户验收 |
| V12-CR107-01 | AC-STORY-079-CR107-01／02／03及CR107-T01／T02／T03 | 可信会话项目、不自授读权、撤权即时、加载隔离／不扩权均保留，未改相关实现；本轮hash冻结不代新端到端 |
| V12-CR107-02 | AC-STORY-079-CR107-04／05及CR107-T04／T05／T06 | 真业务链路、状态保真、路径／父项／Feature／CAS及审批边界保留；不扩本Feature或静默新增能力 |
| V12-CR107-03 | AC-STORY-079-CR107-06及CR107-T07，SC-STORY-079-CR107-01～06、SC-079-V5-01～05 | 采用有效v5可操作设计与根实际准入；四源目标精确落实，全部软件视觉仍未通过 |
| V12-NATIVE-324 | 继承v8/v9原生准备工作包完整81图对/配置×4=324图对，16 control／12动态／48整组顺序序列 | 本执行不运行；根在新候选明确准入后执行，真实IPC已执行仅延迟响应交付的pending夹具不得改成伪造state／DOM；全部责任图实际查看 |

UI-SCROLL-001三滚动区责任实现沿现有共享scrollbar机制、SettingsTool目录set-scroll及MessageList消息／嵌套结果；本批四源只改变内容／行高／消息头流，不能据“算法未变”免验。完整义务含raw700ms、初始与hover／focus不唤醒、连续显示、停止隐藏、容器宽差<1px、草稿／焦点／选区／原生编辑及嵌套隔离；保原帧SHA／物理比例／decoded及实际全图审阅。禁止隐藏参数、测试CSS、重画设计迁就软件，324图对和完整消息状态不删减。

本批GO设计pins共12项、有效workbench-v4资源125项，342源/12inputs/双bin及既存Git差异已在首写前保存，prepare实际通过；源HEAD仍为 232b00094bcb82e4574e42cada5d6eb89f810438。首个prepare因只读git diff输出超过Node默认1MiB缓冲失败，复核四源仍baseline后仅扩大自身证据缓冲重跑成功，没有正式源副作用。正式写仅GO四源；其他可写仅本LLD、STORY079、本域Test及自身tmp，共享导航与设计入口／索引由根独占。

准入登记时间：2026-11-29T06:45:09.900Z。此刻正式源尚未写入，应用后实际结果另记[本批验证报告](../Test/REPORT-CR111-FEAT023-v12精确四源实施.md)。

### 13.8 v12已应用与源交接（2026-11-29）

独立恢复执行 `feat023-cli-v12-recovery` 已在§13.7准入之后，于14:46:02+08:00精确复制GO批准的四份完整proposed，全部回读等各自target。其余338源、12inputs、双bin、12设计pins及125工作台资源保持；没有重生提案、独审或改动设计／共享导航。仅本域LLD／报告／Story同步结果，既存混合差异保留。

`npx tsc --noEmit` exit0；既有真实生产ToolBlock／buildBlocks／SettingsTool定向检查469通过／0失败，显示／分类回归92通过／0失败。全源库存／SHA、inputs／bin／设计／批准pins回读及限定diff检查通过。命令、精确SHA、过程失败与恢复及未验证项见[本批报告](../Test/REPORT-CR111-FEAT023-v12精确四源实施.md)。其他Feature两份非pin设计资源在本执行以外变化，仅留只读观察，不覆盖，也不冒称整个并行工作区不变。

本域源停写交根统一构建；本执行未build／Cargo／native，无v16构建或新Rust全库结果。三个disabled finding仅批准代码层处理；软件原生324图对、同原string／同实际消息宽、UI-SCROLL-001三滚动区严格raw／编辑保持／全图与用户验收均未执行／未验证，AC与Story仍验证中。根执行后续真实验证及共享状态同步，不以四源应用代替视觉关闭。

### 13.9 CR-125 FEAT-023 v12后续视觉差异修复提案（2026-11-29）

本节只记录可审查源提案和实际局部检查，不构成正式源准入。正式目标限于`src/modules/settings/cr085-abilities.css`，候选完整文件位于`docs/tmp/CR111-feat023-visual-repair/targets/`，补丁`docs/tmp/CR111-feat023-visual-repair/CR111-feat023-visual-repair.patch`；交根独立审查，新精确source GO前不得应用。

依据有效UI-CR107-FEAT023-v5及其未变设计资源指纹（设计说明SHA `8AEA2349C1AA204249C6A5BB4F06BADD2629210699592A5AD8450E0A161183E2`；workbench入口、base.css、cr085-abilities.css SHA分别为`8560DFDCAE84347D4DB2E9E8F52557D752FFAE88975F06EC24DD9A2E44F56BCA`、`E712B690942DC67AF55C3908AF6C6F7A844CC7867CF02D7F098347DBD8149E9A`、`ADA847FEC00F498CF9555C627A09491DE795AF419178558628089D4982647C5A`），原始成对图确认四类残余差异：

| 发现 | 原始图证据 | 最小软件提案 |
| --- | --- | --- |
| 工具标识符观感偏轻 | `light-1280-all-builtin-row-fs-read-software/design.png` | `.cr085-tools .tree-name { font-family: var(--mono); }`，复用已存在主题token |
| 基础组头徽标/计数间距偏紧 | `light-1280-group-基础-0-software/design.png` | `.cr085-tools .tree-root .tag { margin-left: 5px; }`，复用设计资源既定间隔 |
| 空MCP组“验证连接”链接过亮且贴近说明 | `light-1280-empty-mcp-browser-software/design.png` | `.cr085-tools .tree-empty .link-btn { margin-left: 8px; color: var(--set-muted); }` |
| 长MCP名称与说明换行后的累计行高偏紧 | `light-1280-all-mcp-row-read_fixture_with_a_very_long_tool_name_for_narrow_view-software/design.png` | `.cr085-tools .tree-tool { line-height: 1.6; }`，继承原型body行高 |

所有raw实际查看登记在`docs/tmp/CR111-feat023-visual-repair/visual-raw-review-ledger.json`；证据由v16最终诊断映射到v9采集原始帧，diagnostic sheets SHA `A8657DA728CF68531B0FE3CBAF00215FD92ED5DCB11B4352EDE41BB47FF68AC2`。其中20张light/1280消息区与嵌套原始动态帧及以上8张目录成对原始帧有逐帧审阅记录，未重采、未把静帧计作700ms验证，也未外推到其他主题/视口矩阵。停止检查点SHA `2A0648289C318E5AC493C87A59E8A50838E26CBAE0BA8CFCCD8EEF695C9425D0`保留旧v16 CLI终止及lane释放身份；不复用其GO或启动已结束owner资源。

目标正式CSS精确基线SHA `75741975CF1926A7B23E5E8F008F5E04A79396C78121799FAAF3D9EE43EAEB49`；完整候选SHA `9B861C4F2BFE3DD94C2715180F533EC80B53A12FA2A76B7F242B3E0E78DF0865`；补丁SHA `8C5640850A49164670D4A16076379BFABC7A3038AD8C7C4B2161072F68A9F999`。`git apply --check`通过但未apply。proposal integrity、CSS解析及受检tmp副本生产组件469/0、显示分类92/0通过；这些不是原生视觉、全库/build或动态滚动通过。检查结果与脚本在同目录`checks/`。

候选保留已应用v12完整CSS前缀、58 builtin、11显式合成MCP、六组数据/顺序和metadata既有源指纹；不修改SettingsTool、MessageList、消息样式、能力/权限、数据、滚动实现、滚动宽度或gutter。DB结论：无新增或变化持久化数据，无DB文档/迁移修改。UI-SCROLL-001完整义务仍作用于能力列表set-scroll、AI消息区和嵌套结果区；实际初始/悬停隐藏、滚动显示、连续滚动、末次700ms隐藏、宽度稳定、嵌套隔离、草稿/焦点/选区/原生编辑保持，必须在根新GO后构建的新候选用动态raw证据逐场景验收。隔离启动迁移的FEAT-001修复按独立授权跟进；不得通过读取用户数据、移动目录或改APPDATA绕过。本提案不启动v10，也不占用FEAT-025编译lane。

交接状态：提案可供根独审，正式源码未改；没有source GO、apply、Cargo/build/native或全矩阵。检查结论见[本域提案验证报告](../Test/REPORT-CR111-FEAT023-剩余视觉修复提案.md)，精确交接在`docs/tmp/CR111-feat023-visual-repair/`。根完成精确独审及新source GO后再由责任协调安排新候选和原生复验；任一候选/基线/hash变化需重审。

## CR-125 新能力真实接线（2026-11-29，business-wiring-v1）

用户授权原话「用户已授权开发与子智能体评审」「正式源冻结，允许本域tmp完整目标/本域LLD/UI/Test/Story079/Feature023」，并指明本执行者独立工作且不得委派。前 writer 已退出。范围为本域设计、文档及隔离源码目标，编译和软件验收由根负责。对应 STORY-079 的 CR107-01／03／04／05／06 和原 AC02／07／08／09。

提案：[完整源码封包](../tmp/CR111-feat023-business-wiring/manifest.json)、[领域签名与设计指纹](../tmp/CR111-feat023-business-wiring/pins.json)、[可操作设计及准入登记](../UI/文档/UI-CR111-FEAT023-真实业务工具目录与回执.md)、[验证方案](../Test/TEST-CR111-FEAT023-真实工具接线.md)。运行路由经过真实 MCP schema、设置 registry、按需会话组及可信 `ToolContext`。新增在 stdio 和平台 schema 与 call 路径均复检会话绑定、总闸及精确开关；模型参数不承载宿主身份。`readonly` / `plan` 不运行快照落盘和辅助提案，已冻结原件、候选修订、部署状态和授权发布原件仍可读。既有 58 项、11 合成 MCP 和旧静态站点/词法路由保留。

- 005：四项调用 `commands::sync::reverse_host::{ai_snapshot,ai_source,ai_propose,ai_revision}`。快照续页要求三项身份相符；当前上游会重新核对 live 清单，期间源变化则拒绝，不混页。源读取接受不透明文件 ID 并校对快照、清单和文件哈希；`SaveReview` 严格解析，宿主覆盖项目；复用 `reverse_semantic::proposal_schema`。返回结构化领域错误的原始安全 JSON（含诊断 ID），不暴露 human-only 接纳或 `send_confirmed`。source-only 仍由用户许可后的主窗口既有 IPC 操作。
- 016：采用 binding-v4 `from_host_binding`、`deployment_plan/status`，只查原计划和原任务，状态与错误原文返回；保留 `workbench.server_operation_status` 旧门禁，并复检新开关。v4 已新增已保存主机、精确信任、本地权限和普通会话校验。准备/申请/对账/取消待 [F023-DEP-01](../tmp/CR111-feat023-business-wiring/adapter-requests.md)，不注册空实现；未知状态不触发连接或重放。
- 020：采用 PUB-CONTRACT-2 `ai_read::{list,detail,read}` 的 typed DTO 与项目 CAS；外层详情另对 `expectedRevision` 核身份，正文逐块由领域服务核权限、撤销、整文件完整性与字节边界。当前适配绑定项目、缺执行 Feature 的更窄范围；本工具路由下列三个工具对 Feature 执行会话关闭，待 020 提供分页前按授权范围限定的能力。普通会话用按需 `artifacts` 组。保持领域历史/撤销元数据与原件可读性区分。

DB 复用逆向快照/候选修订、原 server plan/job/event、发布只读目录及 CAS；FEAT023 无新表/迁移和新运行依赖。正式桌面初始化仍归各域；测试夹具可单独初始化合成库。UI 仅现有目录分组/说明/风险与现有消息标签的增量；UI-SCROLL-001 设计 pin 与 700ms 动态义务见 UI 文档。回滚为撤回该小补丁及新增三源；不回滚领域表。根登记唯一设计路由和总览、精准审查与 source GO 后才应用；之后做 Rust/TS、正式 MCP、统合矩阵与同条件软件动态对照。Story 状态未达完成。

本轮封包补验：10目标／34依赖pins与最终39张设计原图hash全审登记，`artifacts`同时进入组定义及加载schema枚举，67条真实registry/ToolDef/中文标签一致；返回成功正文前复检本域门禁。测试源含未知mode、executor角色与主机信任撤销，尚未运行Rust。code会话默认不含panel/media，加载artifacts后可见65条；完整验收仍67内置＋原11合成MCP，不拿会话过滤计数缩分母。最终文件清单及未验见[封包](../tmp/CR111-feat023-business-wiring/seal.json)，正式源未应用。

### CR-125 工具开关读取故障关闭（2026-11-30）

续验约束：平台模型的每次请求准备都须基于当前工具开关、会话组、scope重新生成工具定义，并用该定义完成完整请求预算；不能在整个多轮工具循环开始时只生成一次。执行前仍保留第二次门禁检查，避免准备后到调用前撤权。2026-11-30新增真实回环回归已复现：首轮发出get_context定义后把开关改成坏文本，调用拒绝且journal无业务副作用，但续轮仍带旧定义（根实跑2通过/1失败）。FEAT-023独立候选修复本准备缓存缺口；不改变权限默认、DB结构或UI，UI-SCROLL-001本后端变更不新增适用区域。旧功能视觉义务保持。

归因修正：该失败夹具注入UPDATE实际0行，未证明产品存在准备缓存缺口。现行实现已有逐轮定义准备；v5仅修测试启用行与affected rows，并增强真实两轮请求预算及其他工具保留断言。保留上段执行时点的判断及本更正，最终结论依修后实跑，不改生产逻辑。

CATALOG-FAILOPEN-01 关联 STORY-079 原 AC02/03/07/09 与 CR107-03/04。原读取器将 SQL、类型解码错误与“没有覆盖记录”一并默认放行，导致损坏 capability 值时旧工具仍被列出和执行。本次两源精确修复使用 `OptionalExtension::optional()` 仅区分 `QueryReturnedNoRows` 为合法缺省；精确 INTEGER 1 启用，0、其他整数、NULL、非可解码类型与 SQL/schema 错误返回 false。设置 `tool_list` 复用同一函数，实际 schema/discover/直接调用既有消费者自然同源；无新增错误文案或日志，不回传异常原值。

工作包、原三源提案及越界回放/恢复事故保存在 `docs/tmp/CR111-feat023-capability-failclosed-v1/`，根应用/身份及实跑结果在 `docs/tmp/CR111-feat023-failclosed-root-v2/`。根准入仅限已核 baseline 的 `ai_tools.rs` 和 `capabilities.rs`；原 `platform_agent.rs` 候选的测试作用域 E0425 保留为失败，未带入正式树，新包独立修正中。先前执行者退出后重新核对应用 SHA 和全源身份，未把事故恢复当作用户要求撤销。

数据复用现有 capability 表与 bool-as-integer producer；无迁移、清洗、写入坏值或自动改变合法覆盖记录。INTEGER affinity 下文本“1”存储为合法整数1；不可解码值关闭。UI 复用原有停用呈现，不改可见内容、控件、布局或滚动区域；本次 UI-SCROLL-001 无新增适用区，既有目录/消息/嵌套动态义务继续保持。原58注册和schema、业务权限/审批/运行预算不因本修复扩大，13新路由需独立准入。

Rust 1.95.0 offline/locked 单作业已编译，通过新增读取/目录/设置/直接调用故障回归2项及正式AI工具组33项（有交集）。同副本完整回归已启动，平台prepare后关闸实际续轮、修后普通应用stdio和最终独审仍需继续，不能由局部通过将本Story升级完成。若回退，仅对仍匹配两源post SHA的精确本补丁做逆向恢复，不覆盖现有混合改动或其他源；不回退业务数据库。实际状态见[正式集成报告§18](../Test/REPORT-CR111-正式集成与剩余能力-v3.md#18-正式工具故障关闭修复与后续组合2026-11-30)。

## 2026-11-30 CR111 stdio 权限与只提案入口闭合

普通 stdio 边界共用平台代理读写分类及权限解析，持久会话重读 runner/permissionMode 并在分派前复检绑定；readonly/plan/未知不执行真实写，limited 真实写须宿主可信批准而外部 stdio 无该通道时拒绝。无 session 的 58 项历史兼容保持既定本地边界；受管消费者仍仅三读，未授予通用写。内部 run_tool 保留可信批准调用路径。tools/list 仍依分组与开关列出，不把可见等同可执行。

只有现行合同明确为仅创建 pending、不执行动作的 ssh_exec 与 server_request_deployment_approval 可在 limited 申请审批，不能要求“先审批才能提出审批”；两项仍由领域检查当前权限、角色、Feature、开关与目标，真正服务器执行走人类批准后的 typed 票据。旧软件部署 marker 在任何有效提案通道仍专用拒绝。它们继续属于平台写工具，未改 is_write_tool 全局分类，不使平台代理跳过自己的审批与 journal。此增量无 UI、数据模型或依赖变更；UI-SCROLL-001 不适用。

实现指纹与验证：v9/v10 候选逐 SHA 受检合入，根 v10 AI47、平台128、部署66、consumer6通过；审批52/1的错误优先级缺陷促成只提案修复，原失败保留。v11 已编译，正式实跑结果另记，不把语法检查当成功。微小复检后业务并发不宣称跨文件操作全事务原子性，业务 CAS 与各域副作用规则仍为最终边界。

## 2026-12-01 FEAT-023 v53：恢复工具契约独立核验

执行身份 `NestCraft / FEAT-023 / feat023_permission_context_v53`；STORY-079 的 CR107-03／04／06，依赖 STORY-036 的 CR107-03，沿用用户“可以，就这么干，授权你开发”及当前补全指令。仅核验 AI 工具描述与知识恢复路由，不改知识领域权限服务、数据库、运行配置或其他 Feature。允许 `ai_tools.rs` 本工具及本域测试、本文和本域记录；现有未提交差异保留。

**先行事实**：UI-v4 在2026-11-29已实际补齐并检查“需用户写及回收授权，从回收站恢复文档”，现行 UI-v5／业务目录 v3.1 继承；`baseline.js`、`data2.js`、`capabilities.rs` 已一致。v50 根先前改动 AI schema 的描述在本次接手时已存在，本次不倒写它的实施顺序；本独立复核确认可继承既有设计和业务要求。AI schema 的描述供模型读取，能力目录显示另有 `capabilities.rs` 来源，本次不修改用户可见目录或可視资源。UI-SCROLL-001 没有新增适用滚动区域，既有目录／消息／嵌套结果动态及原生视觉责任仍保留。

**合同及实现约束**：`knowledge_restore` 明确同时要求写和回收，限定从回收站恢复且无永久删除；每次调用以可信项目绑定进入原领域服务，读取授权、库启用、受管目录及 `writeAllowed && recycleAllowed` 均须成立。模型参数不能自授权限；缺单权拒绝发生在操作领取和文件变更之前。双权成功恢复可按原 requestId 查询／重试既有结果，撤读后不得读取回执；同名不覆盖、未知不重放沿用原服务，复用现行 [知识写授权与操作事实数据设计](../DB/DB-CR107-FEAT008-知识写授权与操作事实.md)，本Feature无新表或迁移。

**核验顺序**：在本域 `cfg(test)` 用真实 `tools/list` 与 `tools/call` 路由覆盖无写无回收、仅写、仅回收、双权；负例同时检查原件未产生及未领取操作；双权检查正文、结果与同键回执；撤读、停库、错误项目保持拒绝。再运行既有领域“不覆盖同名／未知对账”用例。绑定当前源和测试二进制，Windows测试仅在隔离副本嵌入 Common Controls 清单；新正式普通 stdio EXE 的同合同复验交根组合构建后执行。

### v53 本域实际回归（2026-12-01）

实际使用新编译Rust库测试二进制，sha256 `7c846bce648235a8bd59b168423148a59234391f85f12576d19d7c6fec6c25bd`；为本机运行，仅复制到 `docs/tmp/CR111-feat023-permission-v53/test-run/` 后嵌入 `docs/tmp/CR107-test-common-controls.manifest`。新增 `commands::ai_tools::tests::cr111_restore_rpc_requires_both_grants_and_rechecks_current_scope` **1/1通过**：MCP JSON-RPC `tools/list` 精确schema描述；`tools/call` 对无写／无回收、仅写、仅回收三种组合逐一拒绝且没有操作领取和正文泄漏；双授权实际回收并恢复合成原件，同 requestId 返回原回执；错误项目、撤读及已禁用库拒绝。既有 `commands::knowledge::ai::tests::recycle_and_restore_are_separate_permissions_and_restore_never_overwrites` **1/1通过**，保留同名不覆盖与所有者核对未知操作边界。首次异盘的隔离夹具触发了正确的跨卷安全拒绝并失败；最终夹具落在隔离应用数据根同卷复测通过，未修改产品文件逻辑。

源码与执行证据保存在本地 `docs/tmp/CR111-feat023-permission-v53/`。成功构建时记录源无漂移并产出上列测试二进制；后续复核发现多个其他特性 Rust 文件在本次测试后续接期间已变化，完整列表见 `result.json/source-after.json`，所以本二项结果不外推到后来合成的全库源码。尚未运行当前最终普通stdio桌面EXE；该动作由根固定最终跨特性候选后完成。未完成外部模型调用、全目录原生视觉审查和用户验收，本增量只关闭恢复权限合同的本域功能回归。

## 2026-12-01 新增工具分组、组内顺序及中文呈现准入

沿用户既有正式开发授权，独立 FEAT-023 原生驱动准备上下文核查有效 `UI-CR111-FEAT023-v3.1 + UI-CR107-FEAT023-v5` 与当前源，发现七个新增工具误归基础组、五组顺序偏离、十三个新增工具缺聊天中文名。设计原有71内置行及11合成MCP演示行均保留，不能改稿迁就实现。

受检候选仅三目标：`capabilities.rs` 按设计重排相同工具元组，不改变名称／描述／风险／权限或执行；`capabilityHelpers.ts` 补四项逆向与三项发布读取的分组；`sessionRuntime.ts` 补十三项与宿主一致的中文名。无数据库或新持久配置，复用既有工具注册表。候选准入清单 `docs/tmp/CR111-feat023-native-v18/proposal-admission-v18.json` 登记基线／目标SHA、设计版本与继承覆盖，根按精确diff审核后集成，不覆盖其他域修改。

UI-SCROLL-001／UI-CR049-v1 继续适用于工具目录、长说明、聊天工具头／结果及嵌套区：原生四配置同条件图，真实wheel、700ms、保宽、焦点／草稿／选区和嵌套隔离全保留。本增量不新增容器，不因顺序和文案修复省略动态；原 v18 缺口不能由构建通过代签。新版本构建后重新固定源／App，再执行94对／配置、四配置376对、12动态、48目录序列及16控制检查，并实际图审。外部模型、外部MCP质量、用户验收不在本地合成原生矩阵的证明范围。


## 2026-12-01 v22 受检集成准入

授权使用真实用户原话“可以，就这么干，授权你开发”“把需要补全的能力补全”。各候选由独立单 Feature 上下文形成，根仅核对并精确集成。 复用现行 workbench-v4/ai.js 与 message-reference.css 的消息呈现及 UI-CR107-FEAT023-v5.1 / UI-CR111-FEAT023-v3.2；设计源 SHA 分别 5B30C64DB921BF3E524AC24CFFF2D55619D2AD94394CFEA2912DEEB5E16A9477 / CC5C5A53F5B98612886D400F2D9DA4884AD9AA3801C2593B4991508145D5FE49。SC 为相邻未知工具合组、2项/有失败摘要、过程徽标及嵌套结果正文。按有效设计将相邻工具全部合组，结果正文左40/右16且高度240px；实现仅 MessageList.tsx/message-zcode.css。40/16来自设计组24、工具左24、内边距16和边框1的几何核对，候选v66已静态解析/独审。DB与权限合同不变。UI-SCROLL-001 采用 UI-CR049-v1，规范 SHA B614AE94CDE47545FC7240145B942D64567331D7F74AA59FD4982051F0F7B67E，CR-049 SHA FA02FFC64E7A51E024E8B4E2122AFF70D82D7615FF3FDBFAC640FA4E6A6FBEE2；实际滚动、连续滚动、末次700ms隐藏、保宽、草稿/焦点/选区与嵌套隔离仍须新 App 定向补验。 容器为消息区与嵌套结果区。旧376对保留，v22仅重验受影响VIS-001/002/003四配置与相关动态，并另核8条master索引，不冒称全矩阵重新执行。

### v68结果盒模型核查方案（2026-12-01）

v67真实运行已证明短错误被误要求固定240px是验证器错误；有效设计是长结果最高240px，短结果自然高度。原失败保留，不回填通过。软件pre与设计pre的边框／padding归属不同，因此旧270.4／255.6外宽差只作为待核差异。v68按同一真实工具输出，分别定位成功长JSON与失败原文，先采每层 `getBoundingClientRect`、contentBox、client/scroll尺寸、margin/padding/border、字体及scrollbar，再通过真实消息容器位置采完整卡片分段图，落盘后保留原≤3px严格宽断言。不会通过测试CSS、固定短错误高度或改原结果来对齐。

本次仅本域验证资源，DB／权限／接口不变，设计资源未改；复用v5.1/v3.2和UI-CR049-v1全部源指纹。UI-SCROLL-001仍覆盖消息及成功长结果的真实位移／连续／末次700ms隐藏、保宽、焦点草稿选区和嵌套；短错误无溢出按真实状态处理。五新脚本语法和自检通过，原生未执行，未签视觉一致。具体封包与根执行次序见 `docs/tmp/CR111-feat023-exact-v66/HANDOFF-v68.md`；需要产品修复时只能在实际几何／图审后形成本域最小镜像候选，由根审查SHA后集成，当前没有新产品候选。

### 2026-12-02 结果卡窄容器内边距覆盖修复

按现行 `message-reference.css` 核对，结果卡的 14px/16px 内边距属于 `.chat-proto-tool-body`，其直接子 `pre` 不另加 padding。集成源中的 `@container chat-panel (max-width: 480px)` 曾给结果 `pre` 再加 `10px 12px`，使窄容器偏离该层级合同；现已删除这条覆盖。卡片仍由 `.chat-toolblock-body` 持有 `14px 16px`，结果 `pre` 保持 `padding: 0` 与 `max-height: 240px`；未改设计、正文、权限、数据或滚动算法。

PostCSS合同检查实跑通过：软件外层卡片 `14px 16px`、结果正文 `padding:0`／上限240px，与设计一致。消费验收驱动另修正 `restoreSyntheticProjectType` 的词法作用域，使异常路径的 `finally` 可恢复合成项目类型；驱动现在在输出目录已有证据或操作日志非空时拒绝覆盖，不再递归删除／清空已有产物。FEAT-019 的 `run.mjs` 与 FEAT-023 v68诊断驱动分别执行 `node --check` 并通过。未启动旧 v22 App：其构建输入早于当前源码，不可代表修后原生视觉；UI-SCROLL-001实际滚动、焦点/草稿/选区和新App同条件图仍未验。变更文件及hash见集成报告§20.19与本域Story记录。

## 2026-12-02 主线整合：按调用入口区分完整目录与 stdio 工具组

归属 FEAT-023／STORY-079 CR107-01、03、04、05，承接 CR-125 正式实现授权与 BUG-017 已确认的普通平台完整目录合同。主线整合发现 `visible_names` 仅服务 stdio，却依据持久 `runner=platform` 跳过组；同一会话的普通 MCP 调用因此错误绕过工具组。业务接线又未接收 `ToolBoundary`，使可信平台新业务调用错误要求已加载组。

本次恢复 `visible_names` 的 stdio 按需组门禁，从 `run_tool_with` 将实际调用入口传给业务执行和前后授权。只对可信入口、持久普通平台会话、无 Feature 绑定采用完整目录；受管 scope 优先并保持冻结产物三读，CLI／stdio／Feature／executor 不继承此例外。继续原业务 gate、当前总闸／单项、会话项目、权限与领域前后检查，不因模型可见全部定义而授权数据。改动限两源及现有业务读回归，无 UI／DB 变化，UI-SCROLL-001 没有本次适用滚动区域。根统一编译并复跑工具组、业务矩阵、BUG-017／预算及受管 worker 控制；未运行前不签通过。工作包义务和实际结果见 `docs/tmp/CR125-feat023-stdio-merge-result.md`。

### 2026-12-02 v23 原生复验补充

上段 `pre padding:0` 仅描述 `message-zcode.css` 的基础规则。最终运行时级联还包含 `chat-narrow.css` 对宽度不超过480px消息容器的 `10px 12px`，且有效 `cr100.css` 设计为同一响应式值；该窄容器内边距正确，不得删除。v23原生四配置的28对、8组动态均运行无页面错误，运行结果仍待视觉审阅。根实际查看10张结果卡切片，已发现浮动按钮、设计差异标识及视口相对位置的未决偏离；不能将宽度差约0.8px或无错误运行写作整项通过。构建身份、哈希、动态证据和剩余审图范围见[正式报告§20.20](../Test/REPORT-CR111-正式集成与剩余能力-v3.md#2020-v23原生构建及聊天四配置复验2026-12-02)。

## 2026-12-03 普通会话全量启用工具同源（取代 2026-12-02 stdio 组门禁）

归属 FEAT-023／STORY-079，承接 CR-095 增量决定与用户明确编码授权「按方案一执行，授权编码」。上节“CLI／stdio 不继承平台完整目录、首轮按组加载”的可见性规则在本日被取代；其业务授权、受管范围与冻结产物三读约束继续有效。

**根因**

设置页的“启用”与运行期“可调用”存在两套语义：平台通道按已启用项下发，普通 stdio 却仍以工具组是否显式加载作为额外门禁。用户已开启总闸和单项开关，模型仍收到“工具未启用／工作台·分组未启用”的提示，并需要调用 `enable_tool_group` 才能继续，属于可见性规则重复且与设置语义冲突。

**采用方案**

1. 在业务接线模块增加 `is_ordinary_session` 判定：会话必须存在，`runner` 为 `cli` 或 `platform`，`sessionRole='ordinary'`，`featureId IS NULL`；同时 `ToolContext.execution_feature_id` 为空且不是受管 consumer。任一条件不满足均按非普通会话处理。
2. `visible_names` 先处理受管发布工具；普通会话返回 `all_tool_names()`，与平台通道同源；其他会话回退 `allowed_tool_names_for_session()`，继续按项目类型默认组加该会话已登记组裁剪。
3. `authorize` 的 `Stdio` 分支仅在 `is_ordinary_session` 为真时放行全部工具名；Feature、executor、consumer 仍走原组过滤。
4. `discover_tools` 按同一判定返回 `allEnabledVisible` 和各组 `loaded`。普通会话展示全量目录；非普通会话不虚报全量。
5. `enable_tool_group` 保留为兼容接口：普通会话明确说明可见性不因此改变；非普通会话仍持久登记组但仅在其组边界内生效。

**保持不变**

- 总闸 `aiTools.enabled`、单项 `capability.enabled`、会话项目绑定、`readonly`／`plan` 写限制、业务领域 gate、审批和受管发布范围均未放宽。
- `tool_enabled` 对故障采用关闭策略；缺失单项覆盖仍继承内建默认。
- 无数据库迁移、无 UI 变更；`UI-SCROLL-001` 本次无适用滚动区域。

**代码位置**

- `src-tauri/src/commands/ai_business_cr111.rs`：`is_ordinary_session`、`authorize`。
- `src-tauri/src/commands/ai_tools.rs`：`visible_names`、`tool_discover`、`tool_enable_group`。
- `src-tauri/src/commands/tool_groups.rs`：`all_tool_names`。
- 回归：`ai_catalog_budget_cr111_tests.rs`、`ai_business_cr111_tests.rs`、`server_approval_deployment_tests.rs`、`tool_groups.rs` 单元测试。

**验证要求**

- 普通 CLI／stdio 会话首轮 `tools/list` 含非默认组已启用工具，且真实调用不再返回 `tool_group_not_loaded`。
- `discover_tools` 对普通会话 `allEnabledVisible=true`；executor／Feature 会话为 false 且不可见非默认组工具。
- 总闸关闭、单项停用、项目不匹配、只读写操作和部署审批负例保持拒绝。
- 受管 consumer 的冻结产物三读不变。

**回退**

仅回退本日对上述四文件的增量，恢复 2026-12-02 的 stdio 组门禁；不回退业务数据库，不改变受管执行与审批数据。
