# LLD-CR079：本地数据统一存储

- 关联：[CR-081](../PRD/CR-081-本地数据统一存储.md)、[UI-CR081](../UI/文档/UI-CR081-本地数据统一存储界面.md)
- 实现：`src-tauri/src/storage_layout.rs`、`lib.rs` 启动段、`commands/general.rs`、`src/modules/settings/SettingsGeneral.tsx`

## 结构

- `storage_layout::root()`：进程级唯一数据根。首次调用解析配置并写入 `OnceLock`，此后全进程固定。
- `configured_root()`：读取 exe 同目录 `storage-root.txt`；无配置时用 `exe/data`。
- `category(name)`：在根下建分类目录并返回路径；所有消费者只经此函数取路径。
- `write_pointer()`：改配置时写指针，并把旧根写入 `storage-root.prev.txt` 作为下次启动的迁移来源。
- `restart_required()`：配置与当前生效根不一致时为 true，设置页据此提示重启。
- `migrate_legacy(legacy, root)`：按已知类别搬移（rename 失败则复制），目标已存在即跳过。

## 启动顺序

1. `root()` 确定数据根。
2. 依次从 `previous_root()` 与系统 `app_data_dir()` 做**同步核心迁移**（`migrate_on_startup`）：只搬数据库、secrets、skills、examples、index、recycle、editor、git、office、avatar、generated-images、logs 等小体量数据；`chat/<cli>-profiles` 只登记为后台待迁。
3. 建全部分类目录。
4. 初始化编辑器恢复目录。
5. `db::init(root/db/workbench.db)`。
6. 既有启动工作（更新清理、SDK 清单、示例安装）。
7. 写 `logs/startup.log` 并 `spawn_deferred_migration` 后台续传 `chat/<cli>-profiles`。

数据库必须在同步迁移完成后打开，保证没有连接指向旧库；会话存储与数据库打开无关，放后台，见 §BUG-001。

## 消费者

数据库、workbench MCP 子进程 `--app-data-dir`（传统一根，子进程按 `root/db/workbench.db` 开库）、CLI 会话profile、Skill、MCP/供应商/服务器密钥、头像、图片生成、文档恢复、git 凭据、冒烟日志、知识库与回收站、示例资料。

索引根判定：库文件位于 `root/db/` 时索引固定 `root/index/`；其它环境（测试隔离库）与库文件同级，避免跨环境污染。

## BUG-001：首次启动迁移阻塞窗口（未响应）

- 关联：[STORY-099](../Plan/Story/STORY-099-首启数据迁移不阻塞启动.md)、用户 2026-11-25 报告与编码授权。
- 现场：便携版 0.0.5 首次启动把 `%APPDATA%\com.agentworkbench.app`（11617 文件 / 3.5 GB）从 C: 同步复制到 `D:\...\data`；跨卷 `rename` 必失败，退化为递归复制，全程在 Tauri `setup` 主线程执行，窗口消息循环不处理 → Windows 14:27:22 记 `AppHangB1`、提示「栖造 未响应」，用户「关闭程序」中断。14:28 重启后继续复制剩余 3.1 GB 才完成。
- 次生缺陷：原 `move_if_absent` 只要**目标目录存在**就整目录跳过，中断留下的半份 `chat\codex-profiles`（5651/10783 文件）此后永不补齐；源目录仍在，数据未丢但新根缺文件。
- 修复：
  1. `migrate_on_startup(legacy, root)`：主线程只做 `migrate_core`（数据库与小体量类别），返回 `chat/*-profiles` 的 `(来源, 目标)` 清单，不再同步搬大目录。
  2. `merge_path(from, to)` 取代 `move_if_absent`：目录递归逐项合并，文件级「目标存在则跳过、缺失则补齐」，中断后再次执行即续传；仍不覆盖、不删除源。
  3. `spawn_deferred_migration(root, pending)`：`db::init` 与示例安装完成后，在独立线程续传会话存储，写 `<root>/logs/startup.log` 记录同步耗时、待迁条目与后台完成耗时；失败不影响启动。
  4. `migrate_legacy` 保留为「同步做完全部迁移」的兼容入口，供测试与需要一次完成的调用方。
- 取舍：
  - 不新增启动进度窗口或文案：避免引入未设计的新界面；未响应来自主线程阻塞，去掉同步大目录复制即可消除。
  - 会话存储后台上传期间，若用户立刻打开历史 CLI 会话，其 profile 可能尚未补齐；该目录仅用于 `--resume` 续接，主数据仍在数据库。续传完成前 `logs/startup.log` 有记录可查。
  - 每次启动都会在后台遍历一次源 profiles 目录做存在性检查（不复制已有文件、不读大文件内容），代价是秒级 stat，不阻塞界面。
- 验证：`cargo test --lib storage_layout`（新增「启动只迁核心、会话存储进后台清单并续传」「merge_path 续传不覆盖」两项）；回归既有迁移 2 项。结果见 [REPORT-BUG-001](../Test/REPORT-BUG-001-首启迁移未响应修复验证.md)。

## 取舍

- 运行中不热切换根：数据库连接无法安全改指向，热切换会分叉。
- 不迁移第三方 CLI 家目录与用户项目：它们不属于本项目数据。
- 升级器暂存目录保持原行为（免安装版要求与 exe 同卷），不在本 CR 改动范围。

## 界面

设置 → 通用 → 「数据存储」（`SettingsGeneral.tsx`）：只读路径输入 + 选择目录；知识库目录提示；保存后若 `restartRequired` 为真提示「重启后迁移并生效」。设计版本与断言见 [UI-CR081](../UI/文档/UI-CR081-本地数据统一存储界面.md)。

## 验证与未验证

单测见 `storage_layout::tests`（分类落位、不覆盖、幂等、无关文件不动、同根跳过）。全量后端 510 通过；设计侧 10/10 断言、0 JS 异常、2 张截图；`tsc`、`npm run build`、`cargo build` 通过并确认新 exe 含该设置文案。真实安装环境的一次性迁移、改根重启迁移、深色／窄屏与软件成对视觉对照未验证。

## V10-ISO-01：smoke 启动来源惰性隔离提案（2026-11-29）

- 身份与层级：`projectId=NestCraft@D:/work/NestCraft`、FEAT-001、STORY-099／BUG-001 缺陷增量，关联 [CR-125](../PRD/CR-125-Agent能力补全与真实链路验收.md)。用户本次授权完整真实源码提案，但明确正式源码冻结、无 sourceGO 不 apply；本节是提案方案，不代表软件已修复。
- 唯一写树：`D:/work/NestCraft-cr107-integration`。仅写本节、Story 增量、新本域报告与 `docs/tmp/CR111-feat001-smoke-isolation-source-proposal/`。README／需求汇总／UI 入口归根，登记同步请求而不代写；不建代理、不占 native lane、不执行 Cargo／Rust 编译／构建，不打开真实用户数据或改动其目录。
- 根因：现行 `lib.rs` 在读取 `TAURI_SMOKE` 之前，已调用 `previous_root()`、系统 `app_data_dir()` 和迁移。更改 APPDATA 不能作为 Known Folder 隔离证明。另查明 setup 无条件调用的 `updater::cleanup()` 内部也解析 `app_data_dir()` 并清理旧更新暂存，必须在该调用点一并加 smoke 门控。
- 选定方案：setup 首先一次性读取既有 smoke／keep 标志；`StartupMode` 保持 `std::env::var("TAURI_SMOKE").is_ok()` 原语义（空串、`0` 等有效字符串仍为 smoke，非 Unicode 或未设置仍非 smoke），`SMOKE_KEEP_DB` 仍仅 `1` 保留。将两个旧源 resolver 作为 `FnOnce` 闭包传入 `migrate_startup_sources`；smoke 在调用任一 resolver／迁移前返回空清单。正常路径仍先 previous、后 legacy，沿用原 `migrate_on_startup` 分类／合并／不覆盖／后台续传逻辑，核心迁移后才开数据库。smoke 不调用更新清理或后台迁移入口。
- DB 结论：复用 [DB-FEAT-001](../DB/DB-FEAT-001-知识授权与工作台数据设计.md) 与 `db::init`，无需 schema、迁移脚本、新依赖或配置。只提取既有测试库文件选择与清理为可测试方法；保留 workbench-smoke.db／-shm／-wal 的既有清理顺序和忽略删除错误行为，正常 workbench.db 不清理。保留 IPC、真实 SQLite 与生产业务组件；不伪造能力或放宽权限。
- UI／UI-SCROLL-001：不适用。本提案仅后端启动来源、测试库策略与 smoke 更新清理门控，无页面、文案、控件或滚动区域变化；不修改 UI 资源。
- 边界：当前根解析保持原样，仍可读取复制候选旁的 storage-root.txt；因此后续驱动必须使用自建目录、核对无指向真实目录的指针和链接，不能宣称任意启动位置均全盘隔离。测试密钥／mockbin 入口权限不变；本包不设置真实凭据，不运行 driver，不绕过拒绝。
- 验证设计：真实 Rust 行为测试覆盖双 resolver 调用数严格 0、synthetic 禁止源内容与目标不变、正常 resolver 次序与实际迁移先后、分类／扁平来源优先级、不覆盖／续传／同根／来源缺失、smoke 保留／清库及 SQLite 重启持久性。新增夹具只在提案内专用目录创建。所有 Rust 测试先写 tmp，当前不运行，不能记通过。包一致性与补丁重建检查可运行，但仅证明交付字节一致。
- 交接：根独审后另行 sourceGO，按最小 patch 受检集成，lib 其他 Feature 挂载必须逐项保留；base 失配禁止整文件覆盖。根统一 v17 新构建与对应全库后，FEAT-023 用新候选／新驱动重 pin v10，v16 旧证据不签新结果。具体文件、SHA、义务及未验证项见提案 handoff 与本域新报告。



## CR-201 增量（2026-12-25，仅需求与设计 · 未授权编码）：默认项目存储分类 `default-project/`

- 关联：[CR-201](../PRD/CR-201-工作区默认项目与模型交互调整.md)／[DB-CR201](../DB/DB-CR201-工作区默认项目数据设计.md)／[LLD-CR201 §1](LLD-CR201-默认项目与模型交互实现方案.md)。
- 数据根分类新增 `default-project`（与 `db/`、`knowledge/`、`chat/` 等并列）：`storage_layout::CATEGORIES` 追加 `"default-project"`，`category("default-project")` 返回 `<数据根>/default-project`（默认 `<安装目录>/data/default-project`）。
- 切换数据根时该分类随既有 `migrate_on_startup` 合并迁移（缺失补齐、已有不覆盖、不删除源）；默认项目 `project` 行的 `rootUri` 在 ensure 时同步为当前生效路径；启动/目录创建失败按既有日志记录不阻塞其它启动步骤。
- 本次未修改 `storage_layout.rs`、配置或任何真实数据；仅追加设计。

### CR-201 实现结果（2026-12-25，获用户「授权编码」后 · FEAT-021／STORY-251 WP-201-A）

- `src-tauri/src/storage_layout.rs`：新增 `pub const DEFAULT_PROJECT_CATEGORY: &str = "default-project"` 并作为 `CATEGORIES` 成员追加在 `"browser"` 之后。启动流程 `lib.rs` 的 `for name in CATEGORIES { create_dir_all(dir.join(name)) }` 与 `migrate_on_startup` 分类循环自动包含该目录；它不属于 `chat`，因此不进入延迟清单，按既有 `merge_path` 同步迁移（缺失文件补齐、目标已有文件不覆盖、逐文件合并、重复执行幂等）；`legacy_source_fingerprint` 也遍历 `CATEGORIES`，旧标记指纹不含该分类时会触发一次幂等补缺，不覆盖已有文件。
- `src-tauri/src/commands/projects.rs`：`ensure_default_project(conn, data_root)` 确保 `<数据根>/default-project` 存在（`create_dir_all`，幂等）并把默认项目 `project.rootUri` 同步为当前生效 `<数据根>/default-project`；`workspace_default_project()` 命令与 `lib.rs` setup（`db::init` 后）调用同一 ensure；ensure 失败仅记录日志/返回错误，不阻断启动；不改动既有项目文件，不把旧项目文件迁入默认目录。
- 验证：新增 Rust 单测 `cr201_default_project_is_a_managed_category`（分类包含 `default-project` 且既有分类保留）与 `cr201_migrate_on_startup_merges_default_project_without_overwriting`（`default-project` 不进延迟清单、已有文件不被覆盖、缺失文件补齐、二次执行幂等）已编写；`cargo check --lib --offline` 通过；`cargo test --lib --offline --no-run` 因并行 CR-200 测试文件（`src/commands/chat_cr130_tests.rs:140`、`src/commands/chat_cr200_tests.rs:266`）编译失败未生成测试二进制，**Rust 单测未执行**（编译日志无 `storage_layout.rs` 错误）。真实安装环境下首次建目录、数据根切换迁移与用户验收**未执行**。详见 [REPORT-CR201-工作区软件实现验证](../Test/REPORT-CR201-工作区软件实现验证.md)。
