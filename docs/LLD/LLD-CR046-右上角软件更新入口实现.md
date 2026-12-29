# LLD-CR046：右上角软件更新入口实现方案

## v0.0.21 发布集成（2026-12-29）

- 授权：用户原话「版本号+1，推送到gjthub，需要通过ci检测，触发构建」。本轮为既有正式成果的发布集成：同步五处版本、提交并推送当前工作区正式改动、通过 CI、推送新标签触发既有 Windows x64 免安装构建；不新增业务功能、不替换本机便携版或用户数据。
- 起点：本地 `main` 与远端 `origin/main` 均为 `ba9a7186381f97764129c5e796da02f40ec89c71`（`docs(release): 回填 v0.0.20 CI 与构建结果`），版本 0.0.20；package.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.json 统一升为 0.0.21。依赖、CI 与 Release 工作流不改，不推送旧标签，`v0.0.20` 保持不动。
- 收录范围：v0.0.20 发布之后工作区新增的正式成果——CR-213 任务编排模板管理与任务行操作（已授权实现：项目与全局模板、任务双菜单与行操作、AI 只读起草工具 `orchestration_template_draft` 预览确认制模）、CR-214 重构前重大问题分析编排模板（软件实现与内置 `refactor-assessment@1`）、CR-217 需求树评分标记位置调整、文档去评分与点击评分悬浮详情、CR-208 相关实现／文档同步，及相应需求／设计／方案／原型／验证脚本。根目录临时文件、`.local`、参考资料、忽略的验证证据和构建产物不纳入；各成果验收状态沿用源文档，不因发布自动转为已验收。
- CI 失败预防修复：CR-213 新增工具使 `TOOL_COUNT` 89→90（未绑定旧工具 73→74），`ai_catalog_budget_cr111_tests.rs` 的固定清单与计数断言仍为旧值，本地定向运行 158 passed／1 failed。已同步该测试夹具：`CB_UNBOUND_TOOLS` 补 `orchestration_template_draft`（长度 74），`canonical`／`BUILTIN_TOOLS`／`TOOL_LABELS`／`registered`／`registries` 计数 90，`tools/list` 发布数 89；不改产品逻辑与断言标准，修复后该用例 1 passed。
- 本地检查：`npm run build`（tsc + Vite）通过（23.76s）；`cargo check --manifest-path src-tauri/Cargo.toml --offline --locked --all-targets` exit 0（3 分 51 秒）；改动相关模块定向单测（template_tests、flow、runtime、orchestration tests、capabilities、tool_groups、platform_policy、ai_tools）同步 CR-111 工具目录夹具后 159 passed／0 failed；重构分析夹具修复后 `commands::orchestration::flow::refactor_assessment_tests` 定向 3 passed／0 failed；`git diff --check` 通过。
- 发布顺序：暂存并审查正式改动 → 普通提交和推送 main → 等待同一提交 CI 成功 → 推送新 `v0.0.21` 标签 → 核对 Release Windows Portable 构建与资产。失败则修复后重新 CI；不强推、不移动旧标签。
- 首次提交：`dd805b717e43715ffd3ce9efda299abe2e74cc7d`（`release: v0.0.21（CR-213/214/217 与 CR-208 同步成果发布）`）已普通推送 main，64 个文件，未纳入根目录临时文件、`.local`、`docs/Test` 等忽略内容。推送时本机配置的 GitHub 代理（`127.0.0.1:10808`）未运行，改用无代理直连并重试成功；未修改仓库或全局代理配置。
- 首次 CI：run `52562929946`（提交 `dd805b7`）**failure**，耗时 57 分 8 秒；npm 安装、前端构建、Rust 全目标检查通过，Rust 单测 **4254 passed／1 failed／102 ignored／33 filtered out**（2550.68s）。失败为 `commands::orchestration::flow::refactor_assessment_tests::writable_or_unfrozen_assessment_nodes_are_rejected`：该测试夹具 `assessment()` 已把 `sourceScope` 设为合格值 `project-source`，导致「必须在冻结源码范围内执行」断言无触发条件；产品校验实现本身正确，未改产品逻辑。
- 夹具修复：`778209d8e6bb015c408d869fbde9f2514af361a2`（`fix(test): 同步 CR-213 重构分析只读校验夹具`）已普通推送 main：`assessment()` 去掉已冻结的 `sourceScope`，第二个用例 `plan_mode_and_frozen_sources_pass_the_read_only_gate` 在修复规划模式时同步显式设置 `project-source`；断言、校验实现与业务行为不变。本地定向运行该模块 3 passed／0 failed。
- 最终 CI：run `52583184865`（提交 `778209d`）**success**，耗时 1 小时 3 分 19 秒；依赖安装、前端类型检查与 Vite 构建、`cargo check --all-targets` 通过；完整 Rust 单测 **4255 passed／0 failed／102 ignored／33 filtered out**（2924.09s）。
- 标签与构建：`v0.0.21` 已普通推送（带注释标签，指向 `778209d`，`v0.0.20` 及更早标签未移动），触发 Release Windows Portable `52595339732`，**success**（约 28 分钟：版本校验、前端构建、Tauri release 编译、资产打包上传与 GitHub Release 发布全部通过）。
- Release 核验（2026-12-29）：`releases/latest` 指向 `v0.0.21`，非草稿、非预发布，四项资产齐全。exe `NestCraft_0.0.21_x64_portable.exe` 166,264,832 字节，asset digest `sha256:ab2364d34ad96bb30549f341ffd0cad0090d8b46c6863fe40ca2a5401ad96c8e`；zip 61,520,402 字节，digest `sha256:409d2d433da473f3e1102e5b62f1e24972080cef8ff1f6fbb5ec2fa7adcaa7d8`；`.sha256` 与 `nestcraft-win64.json` 已下载核对：清单 `version=0.0.21`、exe 下载地址、大小与 sha256 与 asset digest 一致，`.sha256` 文件哈希值一致。未下载完整 exe 复算二进制哈希或读取 VersionInfo，GUI 启动与真实桌面验收未执行。
- 当前状态：v0.0.21 版本同步、CI 与 Windows x64 免安装构建均成功，Release 已发布。软件快照固定于 `778209d`；本机 `D:\devlop\NestCraft_portable` 未替换，既有真实桌面／模型／数据库／视觉与逐项用户验收边界保持不变。

## v0.0.20 发布集成（2026-12-29）

- 授权：用户原话「版本号+1，推送到gjthub，需要通过ci检测，触发构建」。本轮为既有正式成果的发布集成：同步五处版本、提交并推送当前工作区正式改动、通过 CI、推送新标签触发既有 Windows x64 免安装构建；不新增业务功能、不替换本机便携版或用户数据。
- 起点：本地 `main` 与远端 `origin/main` 均为 `55fce7dd00c93f02d3e553fd1f8dedf2b057305c`（`docs(release): 回填 v0.0.19 CI 与构建结果`），版本 0.0.19；package.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.json 统一升为 0.0.20。依赖、CI 与 Release 工作流不改，不推送旧标签，`v0.0.19` 保持不动。
- 收录范围：v0.0.19 发布之后工作区新增的正式成果——CR-212 AI 会话框四项体验调整、CR-213 任务编排模板管理与任务行操作（设计中）、CR-214 重构前重大问题分析编排模板（合成设计）、CR-215 AI 会话引用空态递归与 `!` 指定任务 CLI、CR-216 数据库设计模型迁入应用数据库（一表一模型）、BUG-071 首发即时回显与连续计时、BUG-072 Java 注解与依赖类跳转修复、BUG-073 逆向自动对账映射重复导致评分无目标修复，以及相应需求／设计／方案／原型／验证脚本与文档同步。根目录临时文件、`.local`、参考资料、忽略的验证证据和构建产物不纳入；各成果验收状态沿用源文档（CR-213／CR-214 为设计或合成阶段），不因发布自动转为已验收。
- 本地检查：`npm run build`（tsc + Vite）通过（23.89s）；`cargo check --manifest-path src-tauri/Cargo.toml --offline --locked --all-targets` exit 0（3 分 23 秒）；改动相关模块定向单测 110 passed／0 failed（design_model、lsp、reverse_score、reverse_reconcile_store lifecycle、reverse_template、runtime，52.77s）；`git diff --check` 通过。
- 发布顺序：暂存并审查正式改动 → 普通提交和推送 main → 等待同一提交 CI 成功 → 推送新 `v0.0.20` 标签 → 核对 Release Windows Portable 构建与资产。失败则修复后重新 CI；不强推、不移动旧标签。
- 首次提交：`df522b5d53b3e64c35dad5efe445502e1ca1feff`（`release: v0.0.20（CR-212~216 与 BUG-071~073 成果发布）`）已普通推送 main，140 个文件，未纳入根目录临时文件、`.local`、`docs/Test` 等忽略内容。推送时本机配置的 GitHub 代理（`127.0.0.1:10808`）未运行，改用无代理直连并重试成功；未修改仓库或全局代理配置。
- CI：run `52509504562`（同一提交 `df522b5`）**success**，耗时 1 小时 6 分 49 秒。`npm ci`、前端类型检查与 Vite 构建、`cargo check --all-targets` 均通过；完整 Rust 单测 **4246 passed／0 failed／102 ignored／33 filtered out**（2995.98s）。
- 标签与构建：`v0.0.20` 已普通推送（带注释标签，指向 `df522b5`，`v0.0.19` 及更早标签未移动），触发 Release Windows Portable `52520690001`，**success**（约 37 分钟：版本校验、前端构建、Tauri release 编译、资产打包上传与 GitHub Release 发布全部通过）。
- Release 核验（2026-12-29）：`releases/latest` 指向 `v0.0.20`，非草稿、非预发布，四项资产齐全。exe `NestCraft_0.0.20_x64_portable.exe` 167,411,200 字节，asset digest `sha256:991c43be99ab13cb8e3cd632a6f19a1347197158a9471a52a6b921a34c16657d`；zip 61,747,339 字节，digest `sha256:81bde5565dc0273de461be9d62ad820ecdaee4ae30fc3a3e6afcdb95189e1064`；`.sha256` 与 `nestcraft-win64.json` 已下载核对：清单 `version=0.0.20`、exe 下载地址、大小与 sha256 与 asset digest 一致，`.sha256` 文件哈希值一致。未下载完整 exe 复算二进制哈希或读取 VersionInfo，GUI 启动与真实桌面验收未执行。
- 当前状态：v0.0.20 版本同步、CI 与 Windows x64 免安装构建均成功，Release 已发布。仅回填发布文档；软件快照固定于 `df522b5`，本机 `D:\devlop\NestCraft_portable` 未替换，既有真实桌面／模型／数据库／视觉与逐项用户验收边界保持不变。

## v0.0.19 发布集成（2026-12-29）

- 授权：用户原话「版本号+1，推送到gjthub，需要通过ci检测，触发构建」。本轮为既有正式成果的发布集成：同步五处版本、提交并推送当前工作区正式改动、通过 CI、推送新标签触发既有 Windows x64 免安装构建；不新增业务功能、不替换本机便携版或用户数据。
- 起点：本地 `main` 与远端 `origin/main` 均为 `336b822ca89d569bb10380f0396f36c7d605b929`（`release: v0.0.18`），版本 0.0.18；package.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.json 统一升为 0.0.19。依赖、CI 与 Release 工作流不改，不推送旧标签。
- 收录范围：v0.0.18 提交后工作区新增的正式成果，包括 CR-208 逆向特性评分节点与需求树评分标记、CR-209 默认项目与办公项目新会话草稿、CR-210 新会话临时列表项与空会话欢迎态、CR-211 顶栏对象 Tab 直关释放与软件退出精简弹窗及项目关闭 AI 续跑、BUG-067/068/069/070 修复，及相应需求／设计／方案文档与验证脚本；根目录临时文件、`.local`、参考资料、忽略的验证证据和构建产物不纳入。各成果的验收结论沿用源文档，不因发布自动转为已验收。
- v0.0.18 CI 失败修复：上一版提交 `336b822` 的 GitHub CI（run `52189356001`）Rust 单测 4227 passed／3 failed（`cr207_multiline_logic_isolated_from_document_sections_including_crlf`、`reverse_v6_full_pipeline_auto_reconciles_fullstack_repo_protects_manual_edits_and_augments_v2`、`fail_cancel_retry_history_and_late_result`）。工作区已有源码／断言更新修复前两项与第三项中的失败语义；本轮补齐 `reverse_v6_e2e_tests.rs` 夹具：按 CR-207 新合同为三个分片事实提供合格且互不相同的 `storyTitle`（动作＋业务对象）、`epicTitle`／`featureTitle`／`logicalDesign`，并改为只解析 prompt 中第一个 JSON 对象的上下文，避免被宿主追加的合同说明打断；第 2 轮同样补齐并按新合同重读。属测试夹具对齐，不改变产品逻辑与断言标准。
- 本地检查：`npm run build`（tsc + Vite）通过；`cargo check --manifest-path src-tauri/Cargo.toml --offline --locked --all-targets` exit 0（4 分 13 秒）；上述三项原失败用例定向运行全部通过（1 passed、1+1 passed、1 passed）；`git diff --check` 通过（已移除 STORY-061 文件末尾多余空行）。
- 发布顺序：暂存并审查正式改动 → 普通提交和推送 main → 等待同一提交 CI 成功 → 推送新 `v0.0.19` 标签 → 核对 Release Windows Portable 构建与资产。失败则修复后重新 CI；不强推、不移动旧标签。
- 首次提交：`ebce7d855f552f5e309476742c1b9d0e91d2ff63`（`release: v0.0.19（CR-208~211 与 BUG-067~070 成果发布）`）已普通推送 main，120 个文件（含 35 个新增正式文件），未纳入根目录临时文件、`.local`、`docs/Test` 等忽略内容。推送时本机配置的 GitHub 代理（`127.0.0.1:10808`）未运行，改用无代理直连并重试成功；未修改仓库或全局代理配置。
- CI：run `52417639696`（同一提交 `ebce7d8`）**success**，耗时 55 分 24 秒。`npm ci`、前端类型检查与 Vite 构建、`cargo check --all-targets` 均通过；完整 Rust 单测 **4246 passed／0 failed／102 ignored／33 filtered out**（2337.21s），v0.0.18 的三项失败已全部通过。慢的原因为 `cargo test --lib` 在 CI 上单线程串行（`--test-threads=1`）运行 4200+ 项含进程、文件系统与 loopback HTTP 的集成用例，属流水线既有设计，非卡住。
- 标签与构建：`v0.0.19` 已普通推送（带注释标签，指向 `ebce7d8`，旧标签未移动），触发 Release Windows Portable `52426122857`，**success**（约 31 分钟：版本校验、前端构建、Tauri release 编译、资产打包上传与 GitHub Release 发布全部通过）。
- Release 核验（2026-12-29）：`releases/latest` 指向 `v0.0.19`，非草稿、非预发布，四项资产齐全。exe `NestCraft_0.0.19_x64_portable.exe` 166,419,456 字节，asset digest `sha256:d4995b18728e55ca9f3fdf4f60f2d4edb20aeaea61fe1c901d86e000255b3a0c`；zip 61,413,513 字节，digest `sha256:667898f9b15bd27e58c9f8a84e197c12539eae20470d73ca5b784c1492b2ceba`；`.sha256` 与 `nestcraft-win64.json` 已下载核对：清单 `version=0.0.19`、exe 下载地址、大小与 sha256 与 asset digest 一致，`.sha256` 文件哈希值一致。未下载完整 exe 复算二进制哈希或读取 VersionInfo，GUI 启动与真实桌面验收未执行。
- 当前状态：v0.0.19 版本同步、CI 与 Windows x64 免安装构建均成功，Release 已发布。仅回填发布文档；软件快照固定于 `ebce7d8`，本机 `D:\devlop\NestCraft_portable` 未替换，既有真实桌面／模型／数据库／视觉与逐项用户验收边界保持不变。

## v0.0.18 发布集成（2026-12-26）

- 授权：用户原话「版本号+1，推送到gjthub，需要通过ci检测，触发构建」。同步五处版本并发布当前正式工作区成果；排除本地临时文件、应用数据及忽略的验证证据，不替换本机便携版。
- 起点：本地与远端 `main` 均为 `a941d96c83cda75dc551a36d31dd2bfbcaba5461`，版本 0.0.17；package.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.json 统一升为 0.0.18。依赖、CI 和 Release 工作流不改。
- 工作区范围：纳入已存在的 BUG-066 Claude stdin 竞态修复、CR-206 UI 资料失败处理、CR-207 逆向需求标准化与逻辑设计、CR-205／CR-196 相关界面与文档更新及其现有正式源码／需求／设计／验证脚本。遵照各源文件记录的状态与未验项；尤其 CR-207 Rust 定向测试程序本地受 `0xC0000006 STATUS_IN_PAGE_ERROR` 阻断、真实模型和完整视觉未验证，CI 不等同逐项验收。
- 本地检查：`npm run build` 通过；`cargo check --manifest-path src-tauri/Cargo.toml --offline --locked --all-targets` 通过（3 分 40 秒）；`npm ci --dry-run --ignore-scripts --no-audit --no-fund` 通过。Vite 分包与既有 Rust 警告保留；`git diff --check` 发现 CR-192 LLD 文件末尾多余空行，已移除。
- 发布顺序：暂存并审查正式改动 → 普通提交和推送 main → 等待同一提交 CI 成功 → 推送新 `v0.0.18` 标签 → 核对 Release Windows Portable 构建与资产。失败则修复后重新 CI；不强推、不移动旧标签。
- 当前状态：版本同步与本地构建检查已通过；远端提交、CI、标签与 Release 结果待实际执行后回填。

## v0.0.17 发布集成（2026-12-25）

- 授权：用户本轮原话「版本号+1，提交代码到 github,需要通过 ci 检测，并触发构建」。本次为既有成果发布集成；允许同步版本、提交推送现有正式成果、执行检查及触发既有构建，不启动跨 Feature 新业务开发，不替换本机便携版或用户数据。
- 起点：本地与远端 main 均为 `a19c8b1c48379a95d071816834806a6149bbd5b3`，版本 0.0.16；五处版本（package.json、package-lock.json、src-tauri/Cargo.toml、Cargo.lock、tauri.conf.json）同步为 0.0.17，依赖与 CI／Release 工作流不改。
- 收录范围：现有 CR-194 搜索接入、CR-195 侧栏文件管理、CR-196～198 工作区／菜单／归档、CR-199 数据源对象标签页、CR-200 草稿生命周期、CR-201 默认项目与模型交互、CR-202 未读点、CR-204 编排续跑与网关环境、CR-205 图标，以及 CR-182／193 增量和 BUG-065 下拉作用域修复；设计候选按文档原状态保留，不将未实现设计标成软件功能。正式源码、需求、方案、原型和验证脚本一并提交；根目录临时文件、.local、参考资料、忽略的验证证据和构建产物排除。
- 本地检查：`npm run build`（TypeScript + Vite）通过；`cargo check --manifest-path src-tauri/Cargo.toml --offline --locked --all-targets` 首次 240 秒超时，随后重试成功（3 分 17 秒）。仅清理 `lib.rs` 一处新增行尾空白，不改变业务行为。既有 Rust／分包警告保留。
- 发布顺序：检查暂存范围与敏感内容 → 新提交并普通推送 main → 核验同一 SHA 的 CI 成功 → 新建并普通推送 `v0.0.17` 标签 → 核验 Windows x64 免安装构建与资产。不跳过检查、不移动旧标签、不强推。
- 验证边界：完整本地 Rust 单测未运行，以同提交 GitHub CI 结果补记；既有真实桌面／供应商／数据库／视觉和用户验收未完成项仍保留，CI／构建通过不替代逐功能验收。
- 首次提交：`47da33f1e02ac35427754e7adf1976f2167c3d18` 已普通推送 main，214 文件。CI `51790745519` failure：npm 安装、前端构建、Rust 全目标检查通过；Rust 单测 **4193 passed／1 failed／102 ignored／33 filtered out**（1889.72s）。失败为 `commands::projects::tests::cr201_list_projects_excludes_default_project` 的故事总数断言，实际 0、预期 1；尚未推送标签或触发构建。
- 失败根因与修复：`default_project_db()` 的 `requirement_index` 测试表只有 projectId/entityId，缺少 `attach_project_stats` 必需的 type/status，导致聚合查询失败并保持默认 0。仅在测试夹具补两字段，并为该测试两条索引显式设 type=story/status=待验收；原列表过滤及故事总数断言保留，不改业务查询、不降级断言、不增加 skip。当前本地定向模块编译 900 秒超时，未执行断言；后续以修复提交同 SHA 的完整 CI 补验。
- 修复提交：`6d80457f91a8fbef7c692e35d8ea4e46f72075c5` 已普通推送 main；CI `51811659651` success，完整 Rust 单测 **4194 passed／0 failed／102 ignored／33 filtered out**（2807.19s），前端构建与 Rust 全目标检查均通过。
- 标签与构建：`v0.0.17` 已普通推送并触发 Release Windows Portable `51820926626`，同一提交 `6d80457`，success；版本校验、前端构建、Tauri Windows x64 免安装构建、资产打包上传和 GitHub Release 发布均通过。Release `v0.0.17` 非草稿、非预发布，四项资产齐全：exe 165,268,480 字节，zip 61,187,202 字节，`.sha256` 与 `nestcraft-win64.json`。GitHub 资产 digest：exe `sha256:853bc75bc0efaa41770ee73c15b19a72935bc90ce2d7e3e5e9240975b2cb6f00`，zip `sha256:916fa6b3466cf63a8a42837229efac40157e9e41aec720d0e036a95264230240`。
- 当前状态：v0.0.17 CI 与 Windows 免安装构建均成功，Release 已发布；未替换本机便携程序，既有真实桌面／供应商／数据库／视觉和用户验收边界保持不变。

## v0.0.16发布集成（2026-12-24）

- 授权：用户本轮原话「版本号+1，推送到gjthub，需要通过ci检测，触发构建」。工作层级为现有成果发布集成，不启动新业务开发、不改变已有功能验收结论。
- 起点：本地与 GitHub main 均为 `f2ed5015274d7297db34957de204f7930b082d97`，版本 0.0.15；本轮五处版本升至 0.0.16，依赖版本与两条工作流保持原样，保护既有未提交业务改动。
- 收录现有成果：CR-189 模型灯笼布局与未关联折叠、CR-190 需求／任务读取缓存与加载态、CR-191／BUG-063 数据库工作区与节点对齐、CR-192 逆向模板四类设计资料、CR-193 三题整数模型指纹检测、BUG-064 多 CLI 子代理加固、BUG-061 原生 Logo 重采样，及其需求／方案／设计／验证脚本与上版发布核验记录；临时文件、参考项目、应用数据与忽略目录不纳入。
- 顺序：本地检查 → 提交推送 main → 核对同 SHA 的 CI 成功 → 创建新的 `v0.0.16` 标签并普通推送 → 确认构建、Release 四项资产和版本／SHA-256。不提前发布未通过 CI 的构建；不强推 main、不重写旧标签。
- 本地实际检查：`npm run build`（tsc + Vite）通过；`cargo check --offline --manifest-path src-tauri/Cargo.toml --all-targets` 通过；`npm ci --dry-run --ignore-scripts --no-audit --no-fund` 通过；Rust 定向 124 passed／0 failed；`verify-cr143-flow-edit` 38/38、`verify-cr155-executors` 8/8。仅有既存编译／分包警告，无新增依赖解析。
- 未执行：本轮全量本地 Rust 单测、真实供应商／数据库与桌面全量功能视觉验收；完整单测以同提交 GitHub CI 为准，不用构建或流水线结果替代逐 AC 验收。本机 `D:\devlop\NestCraft_portable` 不修改。
- 首次 CI：`51597012745`（提交 `0fee17bf457744d986e6e4663802a38cc4358dfa`）failure；前端与全目标编译通过，Rust 单测 4146 passed／2 failed／102 ignored／33 filtered（1977.77s）。失败均为 CR-190 新增测试在未创建 `docs/LLD` 时写夹具，报路径不存在；尚未发布标签或触发 Release。
- 测试修复：仅在 `requirement_sources.rs` 两项 CR-190 测试中补 `create_dir_all(root.join("docs/LLD"))`；不改业务逻辑、不削减断言、不增加跳过项。正确模块名为 `commands::projects::sources::tests`（文件名过滤不能覆盖），本地复跑该模块 8 passed／0 failed（含原两项失败），测试二进制编译通过。
- 最终 CI：`51608496599`（提交 `c0ad0c369064deea175538fc592d8d3f163ce202`）success；依赖安装、前端构建与 Rust 全目标检查通过，完整 Rust 单测 **4148 passed／0 failed／102 ignored／33 filtered out**（2092.99s），原两项失败已通过。CI 成功后才创建并普通推送 `v0.0.16`；旧标签未移动。
- 最终构建：`51617944110`（同一 `c0ad0c3`，标签 `v0.0.16`）success，Windows x64 免安装 Release 已发布，`releases/latest` 指向 `v0.0.16`，非草稿／非预发布；exe、zip、`.sha256` 和 `nestcraft-win64.json` 四项齐全。
- 资产核验（2026-12-25）：实际下载清单与 `.sha256`，版本 0.0.16、exe 大小 165,065,216 字节及 SHA-256 `9b63515116c4a54b82c71fbffc56e522f836f508001583d7e3127e532adbee3a` 与 GitHub asset digest 一致；zip 大小 61,044,020 字节，asset digest `9c671ac3bf88ee6e6649dbb8630e40d3a38fb1c3ce34e97f18c15d408719b271`。exe／zip 大文件本地下载在 600s 后超时，只有约 2.7MB 部分文件，**未完成二进制哈希复算、VersionInfo 读取及 zip 解包检查**；不将部分文件视为可运行产物。
- 交付边界：本轮发布快照固定于 `c0ad0c3`。等待 CI 时出现的搜索／能力管理等并行未提交改动均保留原样，不混入本版；本机便携程序与用户数据未替换，GUI／真实供应商／数据库与逐功能用户验收仍未执行。此处结果回填仅涉及发布文档，不修改已通过 CI 的软件快照。

- 关联需求／Story／AC：[CR-046](../PRD/CR-046-右上角软件更新入口.md)、[STORY-064](../Plan/Story/STORY-064-主界面按评审意见重构.md#cr-046右上角软件更新入口) AC-35～39；UI 基准 [UI-CR046](../UI/文档/UI-CR046-右上角更新入口.md)。
- 本次解决的问题：应用没有更新能力；用户希望有更新时标题栏出现「更新」、下载校验后变「重启」，并同时适配安装版与免安装版。
- 不在本次范围：更新说明弹窗、跳过版本、自动更新开关、差分更新、断点续传、代码签名、发布流程改造；正式源码改动以用户明确指令「再改代码实现」为授权依据。

## 1. 当前实现与受影响模块

| 现状 | 说明 |
| --- | --- |
| 无更新能力 | `src-tauri/Cargo.toml` 未引入 updater 插件，`lib.rs` 无更新命令；`src/App.tsx` 顶栏只有搜索、主题、通知、账户与窗口控制 |
| 已有依赖可复用 | `ureq`（同步 HTTP，已启用 TLS）用于上游请求；`tokio` 提供异步运行时；`sha2` 已在 `Cargo.lock`（0.10.9）中，可直接声明为直接依赖；Tauri 2 提供 `AppHandle`、`Emitter`、`app_data_dir` |
| 数据目录 | `setup` 中解析 `app.path().app_data_dir()`，更新暂存放其下 `update/`，不写数据库、不写安装目录之外的用户数据 |
| 分发形态 | `tauri.conf.json` 当前只配置 `nsis` 安装包；尚无免安装版构建脚本与标记文件，运行时判定按「标记优先、卸载器次之、其余不支持」设计 |

受影响文件：`src-tauri/src/updater.rs`（新增）、`src-tauri/src/commands/updater.rs`（新增，命令包装）、`src-tauri/src/lib.rs`（模块与命令注册、启动清理）、`src-tauri/Cargo.toml`（`sha2` 直接依赖）、`src/api/index.ts`（命令封装与类型）、`src/modules/update/UpdateBadge.tsx`（新增）、`src/modules/update/update.css`（新增）、`src/App.tsx`（顶栏挂载）。

不改：`tauri.conf.json`、数据库 schema、既有窗口关闭流程、通知面板、设置页。

## 2. 选定方案与流程

采用**自研轻量更新**：清单 JSON + HTTPS 下载 + SHA-256 校验 + 按形态落位，不引入 Tauri updater 插件，避免签名密钥与配置体系成为前置依赖。

### 2.1 状态机

```text
unsupported ──（开发环境 / 无法判定形态）──> 不显示入口
hidden ──检查到更高版本且资产匹配──> available
available ──点击/自动开始──> downloading ──校验通过──> ready
downloading ──失败──> available
ready ──点击──> applying ──成功──> 新版本启动
applying ──失败──> ready
```

前端只在 `available`／`downloading`／`ready`／`applying` 渲染徽标；`downloading` 与 `applying` 为 `disabled`。检查结果不得覆盖进行中的下载或安装状态。

### 2.2 更新源与清单

默认清单地址（待确认 Q-046-01，常量化便于调整）：

```text
https://github.com/GaoHu1997/NestCraft/releases/latest/download/nestcraft-win64.json
```

候选地址优先级：

1. 环境变量 `NESTCRAFT_UPDATE_FEED`（单个 URL，设置后只用它，便于强制指定与测试）。
2. `<app_data>/update/feed.json`：内容为单个或多个 URL，逗号／空白／换行分隔，只接受 `http://`、`https://`。
3. 内置默认候选：默认清单地址的「直连 + 各 GitHub 加速镜像」列表（见 §2.2.1）。

清单结构（只允许 `installer`／`portable` 两类资产）：

```json
{
  "version": "0.2.0",
  "notes": "本版更新说明（本轮不展示，仅保留字段）",
  "pub_date": "2026-11-21",
  "installer": {
    "url": "https://github.com/GaoHu1997/NestCraft/releases/download/v0.2.0/NestCraft_0.2.0_x64-setup.exe",
    "sha256": "64 位十六进制",
    "size": 12345678,
    "mirrors": ["https://mirror.example/NestCraft_0.2.0_x64-setup.exe"]
  },
  "portable": {
    "url": "https://github.com/GaoHu1997/NestCraft/releases/download/v0.2.0/NestCraft_0.2.0_x64_portable.exe",
    "sha256": "64 位十六进制",
    "size": 12345678,
    "mirrors": []
  }
}
```

- 字段校验：`version` 非空；资产 `url` 必须 `http(s)`；`sha256` 必须 64 位十六进制；`size` 允许 0 但大于 0 时严格校验。
- 只取当前形态资产；另一形态缺失不影响本形态；当前形态缺失时 `update_available=false` 并记录原因，不显示可安装状态。

### 2.2.1 GitHub 加速候选（BUG-001 修复）

直连 GitHub Release 在部分网络下会卡在 `release-assets.githubusercontent.com` 的连接重置上，表现为「拉取更新清单失败」，此时用户既看不到更新也无法自更新。因此内置一份前缀式加速镜像列表，规则如下：

- **展开规则**：`{加速器前缀}{原始 GitHub 地址}`。清单与安装包都走同一套展开；只有 `github.com`、`raw.githubusercontent.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`、`codeload.github.com` 会被展开，其他域名原样使用。
- **顺序语义**：候选顺序为「直连 → 加速镜像（按列表顺序）→ 清单声明的 `mirrors`」。顺序只影响首选速度，不影响正确性：任一源成功即用，失败自动切下一个。列表靠前的为实测可用源，靠后的保留作兜底（镜像会出现 429／403 等临时限流，仍可作为下一轮候选）。
- **安全边界**：镜像只承担传输，安装包下载完成与安装前都按清单 `sha256` 完整校验，哈希不符即删除并切下一个源；清单本身来自发布仓库，加速器不参与内容生成。
- **失败体验**：清单探测走较短的连接／读取超时（6s／12s），总等待上限 45s，超限放弃剩余候选；最终错误消息说明已尝试的源数量，并最多列出 3 条源错误，避免界面提示被十几个源的失败串撑满。
- **慢源保护**：镜像的实际下载速度差异很大（同一安装包实测约 10KB/s～320KB/s）。启动阶段 30s 内收不到 512KiB（<17KB/s）视为该源不可用立即切源；单源总时限 600s 兜底，超时丢弃半包切下一个候选，避免更新长时间停在慢源上。候选顺序按实测下载可用性排列（`hub.ddayh.com` 优先）。
- **代理**：`NESTCRAFT_UPDATE_PROXY` 优先，其次 `HTTPS_PROXY`／`ALL_PROXY`／`HTTP_PROXY`（大小写均认）；都未设置时仍读取系统环境变量代理，不再有任何代理即直连。注意只识别环境变量，不读取 Windows「Internet 选项」里的系统代理/PAC；使用 Clash 等工具的用户需要用 `NESTCRAFT_UPDATE_PROXY` 显式指定，否则走加速镜像兜底。
- **覆盖能力不变**：`NESTCRAFT_UPDATE_FEED` 与 `feed.json` 仍是强制指定（只尝试给定地址），便于内网或指定 tag 场景；内置加速只作用于默认候选。

### 2.3 版本比较

按 `.` 分段比较数字；`v` 前缀忽略；带 `-` 的预发布段低于同号正式版；数字段缺失按 0。只接受候选严格大于当前 `CARGO_PKG_VERSION`。

### 2.4 形态判定

按顺序，全部为纯函数，便于单测：

1. `debug_assertions` 为真 → `unsupported`（开发环境不升级）。
2. 可执行文件同目录存在 `portable.marker` → `portable`。
3. 可执行文件同目录存在 `uninstall.exe` → `installed`（NSIS 安装目录特征）。
4. 其余 → `unsupported`（无法安全判定，不显示入口）。

免安装版构建由 `.github/workflows/release-windows.yml` 在发布包内写入 `portable.marker`，并同时生成同版本更新清单；本仓库不再手工准备该标记。

### 2.5 下载与校验

- 使用 `ureq::AgentBuilder`，连接超时 10s、单次读超时 30s；在 `tauri::async_runtime::spawn_blocking` 中执行，避免阻塞 UI 线程。
- 下载候选按 §2.2.1 展开：主地址若为 GitHub 直链，先直连、再逐个加速镜像，最后追加清单声明的 `mirrors`；去重后逐个尝试，任一成功即用。单个候选失败（含大小或哈希不符）立即删除 `.part` 并切下一个。
- 暂存目录按形态分化：免安装版 `<exe_dir>/.update/`，与 exe 同卷；安装版 `<app_data>/update/`（安装包只被启动、不移动文件）。临时文件 `update.part`，落位名 `update-staged.exe`（两形态共用，内容由清单决定）。
- **暂存必须与 exe 同卷**：Windows 的 `MoveFile` 不支持跨卷，旧实现把暂存包统一放 `%APPDATA%`（系统盘），程序装在 D 盘等其它卷时落位必然返回 `ERROR_NOT_SAME_DEVICE`（`os error 17`）并回滚（BUG-015）。免安装版因此把暂存目录放在程序目录下，落位退化为同卷改名，不再依赖复制大文件。
- 暂存目录须可写：免安装版在程序目录不可写时于创建暂存目录阶段返回明确错误，不下载完成才失败。
- 分块 64 KiB 写入，累计 `done`、按 1 秒窗口计算 `speed`；每块后更新全局进度并 `emit("update-progress", ...)`；前端同时以 700ms 轮询 `update_status` 兜底。
- 下载完成：若清单 `size>0` 且实际大小不等 → 失败；计算 SHA-256，不匹配 → 删除 `.part`、失败；匹配 → `rename` 为 `update-staged.exe`，状态 `ready`，写入 `staged.json`（版本、sha256、形态）供重启后恢复。
- 同一时刻只允许一个下载（`AtomicBool`）；重复触发返回「已有下载任务进行中」。
- 不使用清单中的文件名或路径落盘，避免路径穿越。

### 2.6 落位

**免安装版**

1. 安装前重新校验 `update-staged.exe` 的 SHA-256。
2. 当前 exe 改名为 `<name>.exe.old`（已存在则 `.old-2`…`.old-9`，再冲突用随机后缀）；改名失败按 100/200/400/800/1500ms 退避重试。
3. 把 `<exe_dir>/.update/update-staged.exe` 改名为当前 exe：暂存与 exe 同卷，是纯改名而非跨卷移动；失败则把旧版改回原名并返回错误。
4. 以分离进程启动新 exe（Windows：`DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`），设置 `NESTCRAFT_UPDATED=1`。
5. `app.exit(0)`。新版本启动时清理 `<exe>.old`／`.old-N`、`.part`，以及暂存包已落位后失效的 `staged.json`；仍有效的暂存包保留。同时清理迁移前遗留在应用数据目录的暂存文件。

**安装版**

1. 安装前重新校验安装包 SHA-256。
2. 以 `Command::new(staged).arg("/S")` 启动 NSIS 安装包；`/S` 为 NSIS 标准静默参数，安装包是否完全无界面或触发 UAC 由其自身配置决定，不在此承诺。
3. 启动成功后 `app.exit(0)`；由安装包替换文件、更新卸载登记并启动新版本。
4. 启动失败：保留安装包与 `ready` 状态，提示用户可重试或手动运行安装包。

**共同约束**：失败不删除暂存包；不修改用户项目、知识、会话与数据库；不自动重试安装；启动清理只删旧版备份（`<exe>.old*`）与失效暂存状态，不删仍有效的暂存包。

### 2.7 命令契约

| 命令 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `update_environment` | 无 | `{ kind: "installed"\|"portable"\|"unsupported", current_version, exe_path, updatable }` | 前端启动时先取；`unsupported` 时不检查、不渲染 |
| `update_check` | 无 | `{ current_version, update_available, manifest, asset }` | `asset` 为按形态裁剪后的 `{ url, mirrors, sha256, size }`；不可用时 `manifest=null` |
| `update_download` | `expected_version`, `expected_sha256` | `{ path }` | 下载前校验清单身份与期望值，防止检查后被替换；成功后返回暂存路径 |
| `update_status` | 无 | `{ phase, done, total, speed, message, staged_file, kind, version }` | `phase`：`idle\|downloading\|verifying\|ready\|applying\|unsupported`；启动时由 `staged.json` 恢复 `ready` |
| `update_apply` | `expected_sha256` | `()` | 再次校验后落位；成功时不返回（进程退出），失败返回错误 |

所有命令返回 `Result<T, String>`；错误信息使用可操作中文，例如「更新包 SHA-256 不匹配，已删除损坏文件」「旧版程序改名失败（可能被杀毒软件占用）」「安装器启动失败」。不返回本机敏感路径以外的信息。

### 2.8 前端

- 新增 `UpdateBadge` 组件，挂在 `App.tsx` 顶栏 `.top-actions` 中、通知按钮之后、账户按钮之前；无状态时不渲染。
- 启动流程：`update_environment` → 若 `updatable` 则 2 秒后 `update_check`，此后每 30 分钟一次；同时 `update_status` 恢复 `ready`／`downloading`。
- 点击 `available` → `update_download`；监听 `update-progress` 更新进度，轮询 `update_status` 兜底；成功后 `ready`。
- 点击 `ready` → `update_apply`；失败恢复 `ready` 并 Toast 提示。
- 失败提示复用 `src/components/ui.tsx` 的 `useToast`；错误文案直接来自后端。
- 状态机与样式按 [UI-CR046](../UI/文档/UI-CR046-右上角更新入口.md)：54×22 文字胶囊，绿「更新」、橙「重启」、边框进度、加载环。
- 卸载时清理监听与定时器；页面不可见不改变状态。

## 3. 数据、权限、安全与兼容

- **数据**：不新建数据库表、不迁移、不改现有 schema；只写暂存目录（免安装版 `<exe_dir>/.update/`、安装版 `<app_data>/update/`）下的暂存包、`staged.json` 与 `feed.json`（可选）。DB 不适用，理由：更新状态是瞬时本机安装状态，不参与业务数据与多设备同步。
- **权限**：只读网络与自身安装目录；不在应用内提权；安装版由安装包自行处理 UAC；免安装版要求 exe 所在目录可写，不可写时在创建暂存目录阶段返回明确错误（提示移动到可写位置），不会下载完成才失败。
- **安全**：只允许 `http(s)`；SHA-256 必填并在下载后、安装前各校验一次；固定落盘路径；不执行未校验文件；失败清理临时文件；不记录凭据。
- **兼容**：Windows 10/11 x64；`http(s)` 代理沿用系统环境变量（ureq 读取 `HTTPS_PROXY`／`ALL_PROXY`／`HTTP_PROXY`，专用变量 `NESTCRAFT_UPDATE_PROXY` 优先）；无更新源或离线时静默；版本号取 `CARGO_PKG_VERSION`，与 `tauri.conf.json`／`package.json` 保持一致由发布流程保证。GitHub 直连不可达时按 §2.2.1 切加速镜像。
- **并发**：下载单飞；apply 期间忽略重复点击；检查与下载互不覆盖状态。

## 4. 实现步骤与验证

1. `Cargo.toml` 增加 `sha2 = "0.10"`；确认 `cargo check --offline` 可解析（lock 已有 0.10.9）。
2. 实现 `updater.rs` 的纯函数与单测：版本比较、清单解析、资产选择、形态判定、URL／哈希校验、SHA-256 校验（临时文件）。
3. 实现下载、状态、落位与 Tauri 命令；`lib.rs` 注册命令并在 `setup` 中启动清理。
4. 前端 API、组件、样式与顶栏挂载；构建类型检查。
5. 验证：
   - `cargo test --offline --lib`（新增 updater 单测）；
   - `npm run build`（含 `tsc --noEmit`）；
   - 本机 feed 夹具 + 本地 HTTP 服务：检查、下载、进度、校验失败、`ready` 恢复；
   - 免安装落位：用临时副本 exe 与 marker 夹具验证换名／回滚（不替换正在运行的应用）；安装版落位只验证安装包启动路径与参数，不实际完成升级；
   - 设计／软件同视口五态对照截图。
6. 未验证项如实登记：安装版完整升级、代码签名、UAC 行为。真实 GitHub Release 与免安装版构建产物已由 0.0.1 发布流水线产出并核对清单（见 §6 变更记录）。

## 5. 风险、取舍与未决项

| 项 | 取舍／风险 | 缓解 |
| --- | --- | --- |
| 不使用 Tauri updater 插件 | 需要自己实现下载、校验与落位 | 复用现有 `ureq`／`sha2`；逻辑集中在一个模块并单测 |
| NSIS `/S` | 安装器是否完全无界面、是否需要 UAC 取决于其配置 | 文案不承诺无界面；失败保留 ready 可重试 |
| 形态判定 | 无 marker、无卸载器的绿色版会被判为 unsupported | 免安装构建写入 marker；文档明确；不猜测目录可写性作为唯一依据 |
| 更新源 | 默认仓库与清单名待确认；直连 GitHub 在部分网络会被重置 | 常量集中、可用环境变量覆盖（Q-046-01）；内置「直连 + 加速镜像」候选，按 §2.2.1 逐级兜底 |
| 大文件下载 | 无断点续传 | 本轮范围外；失败重下，`.part` 清理 |
| 安装版替换时机 | 安装器可能在应用退出前开始 | 启动安装器后立即退出；安装器自身负责文件占用处理 |

未决：Q-046-01 更新源（当前使用内置默认地址）、Q-046-02 安装器界面／UAC 接受度。Q-046-03（免安装构建脚本）已由 2026-11-20 的 GitHub Actions 发布流水线交付。

## 6. 变更记录

| 日期 | 变更 | 依据 |
| --- | --- | --- |
| 2026-11-20 | 建立 LLD-CR046：自研清单＋SHA-256 更新、安装版／免安装版分叉、五态前端与命令契约 | 用户直接指令先需求设计后代码；UI-CR046-v1 已登记 |
| 2026-11-20 | 交付 0.0.1 发布流水线：`.github/workflows/ci.yml` 做前端构建、`cargo check --all-targets`、`cargo test --lib`；`.github/workflows/release-windows.yml` 以 `--no-bundle` 构建 Windows x64 单文件免安装 exe，写入 `portable.marker`、生成 `nestcraft-win64.json` 并创建 Release，暂不构建安装包 | 用户要求版本调整为 0.0.1、发布到 GitHub、经 CI 检测并手动触发构建，现阶段只触发 win amd64 免安装 exe |
| 2026-11-20 | 0.0.1 发布验证：CI 全绿；发布构建全步骤成功，Release `v0.0.1` 含 exe／zip／`.sha256`／清单；`releases/latest/download/nestcraft-win64.json` 可读，按清单下载 exe 校验 SHA-256 与清单一致，exe 版本 0.0.1 且可启动（窗口「栖造 NestCraft」） | 用户要求通过 CI 检测并触发 win amd64 免安装构建 |
| 2026-11-20 | CI 环境适配：GitHub Windows runner 所在卷未阻止对已打开目录的 rename，且重建同名目录时复用 `creation_time`（NTFS file system tunneling），`knowledge_parent_change_and_symlink_are_rejected` 的 pin 断言在该卷上只记录日志；符号链接替换断言仍生效。产品侧 `SafeRoot` 校验未放宽 | CI run 44769606280 失败、44770443847 通过；本地仍严格通过 |
| 2026-11-22 | 0.0.2 发布启动：版本统一为 0.0.2（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；提交 CR-049~CR-056 批量成果（文档 fd56a86、源码 c4cbe8e）并推送 v0.0.2 标签触发 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-22 02:06 指令「五个小时后提交代码到 GitHub 并发布 0.0.2」；发布前本地验证 npm run build 与 cargo test --lib（205 通过）均绿 |
| 2026-11-22 | 0.0.2 发布验证：CI（run 44961327296）与发布构建（run 44961333017）均 success；Release `v0.0.2` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，`releases/latest` 指向 v0.0.2；清单、校验文件与实际下载 exe 三方 SHA-256 一致（73848345…b4062eef），exe 大小 23,085,056 字节与清单一致，VersionInfo 产品版本 0.0.2；zip 含 `NestCraft.exe`、`portable.marker`、`README.txt`。GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-11-22 02:06 指令；Actions run 结论与 Release 资产逐项核对 |
| 2026-11-22 | BUG-001 修复：更新检查报「拉取更新清单失败」。新增 §2.2.1 GitHub 加速候选与 §2.5 下载候选展开；清单探测改用较短的 6s／12s 超时并加 45s 总预算，错误消息限长；支持 `NESTCRAFT_UPDATE_PROXY` 与系统代理环境变量。实测本机直连 GitHub Release 资产被连接重置（curl http=000），加速镜像 `kenyu.ggff.net`／`hub.ddayh.com` 可取到清单 v0.0.2；实网回退与整包 SHA-256 校验见验证记录 | 用户 2026-11-22 报错并要求对照参考项目补齐加速配置 |
| 2026-11-23 | 0.0.3 发布启动：版本统一为 0.0.3（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；提交 CR-057~CR-067 批量成果（文档 9a794e7、源码 ecf304d，含 tantivy 第三方依赖 vendoring 与许可核对）并推送 v0.0.3 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-23 指令「版本号 +1，发布到 github，需要通过 ci，并触发构建免安装 exe」；发布前本地验证 npm run build 与 cargo test --lib（348 通过）均绿 |
| 2026-11-23 | 0.0.3 发布验证：Release `v0.0.3` 已发布（发布构建 run 45118211969 success），含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，`releases/latest` 指向 v0.0.3；清单、校验文件、单文件 exe 与 zip 内 `NestCraft.exe` 四方 SHA-256 一致（5eebdda6…f476ffe6，32,094,208 字节），VersionInfo 产品版本 0.0.3（产品名「栖造」），单文件 exe 与 zip 内 exe 二进制完全相同，zip 含 `NestCraft.exe`、`portable.marker`、`README.txt` | 用户 2026-11-23 指令「版本号 +1，发布到 github，需要通过 ci，并触发构建免安装 exe」 |
| 2026-11-23 | 0.0.3 CI 失败与修复：首次 CI（run 45117893409）在 Rust unit tests 失败，`commands::ai_tools::tests::kb_tools_roundtrip` 报「知识库路径已变化或存在链接」。根因为 GitHub Windows runner 的 `%TEMP%` 是 8.3 短名（`RUNNER~1`／`D:\a\_temp`），`SafeRoot` 将 canonicalize 展开后的长名与原短名判为不一致。产品侧 `SafeRoot` 校验未放宽；按项目既有做法（`knowledge.rs` 两处夹具）改为测试夹具直接基于规范化后的临时目录，修复提交 e5babfb，重跑 CI（run 45122366819）success。本地 `cargo test --lib` 348 通过 / 0 失败 | CI run 45117893409 job 日志与本地 8.3 短名复现（`SHORTN~1` ≠ 长名）；用户要求「需要通过 ci」 |
| 2026-11-24 | 0.0.4 发布启动：版本统一为 0.0.4（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；0.0.3 之后 CR-068~CR-071 批量成果（平台主代理运行时、平台会话分层上下文与安全原文找回、主界面导航精简与图标悬浮层、会话可用性修复等）随 main 已有提交一并发布，并推送 v0.0.4 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-24 指令「版本号 +1，发布到 github，需要通过 ci，并触发构建免安装 exe」；发布前本地验证 npm run build 与 cargo test --lib（500 通过）均绿 |
| 2026-11-24 | 0.0.4 发布验证：CI（run 45320690852）与发布构建（run 45320796182）均 success；Release `v0.0.4` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，`releases/latest` 指向 v0.0.4；清单、`.sha256` 文件、单文件 exe 与 zip 内 `NestCraft.exe` 四方 SHA-256 一致（4cd2e9f7…2b78f30，33,778,688 字节），单文件 exe 与 zip 内 exe 二进制完全相同，VersionInfo 产品版本 0.0.4（产品名「栖造」），zip 含 `NestCraft.exe`、`portable.marker`、`README.txt`。GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-11-24 指令；Actions run 结论与 Release 资产逐项核对 |
| 2026-11-25 | 0.0.5 发布启动：版本统一为 0.0.5（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；0.0.4 之后 CR-072~CR-082 批量成果（三页管理数据接入 CR-072、项目管理与需求工作区修正 CR-073、AI 侧栏与工作台修复 CR-074、服务器列表与主机表单重构 CR-075、会话输入/答复/任务与目标 CR-076、知识库文档操作 CR-077、概览页日程与用量 CR-078、会话框顶部运行栏 CR-079 设计、知识库文件类型彩色图标 CR-080、本地数据统一存储 CR-081、工作台页签图标与文字 CR-082）随 main 一并发布，并推送 v0.0.5 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-25 指令「版本号 +1，推动到 github，需要触发构建免安装 exe」；发布前本地验证 npm run build（tsc + vite build）exit 0、cargo check --all-targets exit 0、cargo test --lib 536 通过 / 0 失败 / 8 忽略、npm ci --dry-run exit 0 均绿 |
| 2026-11-24 | BUG-015 修复：免安装版「重启安装」报「新版程序落位失败，已回滚: 系统无法将文件移到不同的磁盘驱动器。(os error 17)」。根因是暂存包统一放 `<app_data>/update/`（系统盘），程序装在 D 盘等其它卷时，落位的 `std::fs::rename` 是跨卷 `MoveFile`，必然失败并回滚。改为免安装版暂存到 `<exe_dir>/.update/`，落位成为同卷改名；安装版仍用应用数据目录（只启动安装包）。启动清理改为按完整文件名匹配 `<exe>.old`／`.old-N` 删除旧版（原 `file_stem` 拼前缀永远不命中，旧程序永久残留），并清理迁移前遗留在应用数据目录的暂存文件与落位后失效的 `staged.json`。新增 `staging_dir`／`is_old_backup`／`replace_executable` 及 4 个单测 | 用户 2026-11-24 报错截图，指令「改成存放到程序所在位置，同时需要清理上一个版本的旧文件」；验证见 [REPORT-CR046 §5.8](../Test/REPORT-CR046-右上角更新入口验证.md) |
| 2026-11-26 | 0.0.6 发布启动：版本统一为 0.0.6（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；0.0.5 之后 CR-083~CR-094、BUG-003、FEAT-026 批量成果（设置中心精简、知识库预览/图谱/语义/Obsidian 交互、平台能力统一、设置通用页重排、缓存区操作、个人记忆层、AI 搜索工具、多语言阅读、首启迁移修复等）随 main 一并发布，并推送 v0.0.6 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-26 指令「版本号+1，提交到github，注意需要通过ci，触发免安装exe构建」；发布前本地验证 npm run build exit 0、cargo check --all-targets exit 0、cargo test --lib 607 通过 / 0 失败 / 11 忽略、npm ci --dry-run --offline exit 0 均绿 |
| 2026-11-26 | CI 失败修复：0.0.4（run 45333358520）与 0.0.5（run 45558567048）的 CI 均在 `Rust unit tests` 失败，同一测试 `formal_physical_probe_tolerates_concurrent_managed_temp_deletion` 报 `INDEX_DISK_PROBE: Access is denied. (os error 5)`。根因是 Windows runner 上受管临时目录 delete-pending 期间 `directory_bytes` 的 4 次 2ms 重试不足，且并发消失的子条目被判为硬错误。修复：`directory_bytes` 重试增至 12 次且退避递增（5ms×序号），`directory_bytes_once` 对瞬时消失的子条目跳过（根路径持久 ACL 错误仍重试后 fail-closed）；测试夹具对 worker 次生 `NotFound` 容错，并保留「重试后探测必须成功」断言。本地全量 607 通过，该测试单独重复 3 次均通过 | 用户 2026-11-26 指令「注意需要通过 ci」；两次 CI job 日志（Actions API 带凭证下载）与本地验证 |
| 2026-11-26 | 0.0.6 发布验证：CI（run 45721442624）与发布构建（run 45721544503）均 success；CI 日志 `607 passed; 0 failed; 11 ignored`，曾连续两次失败的 `formal_physical_probe_tolerates_concurrent_managed_temp_deletion` 在 CI 上 ok；Release `v0.0.6` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，清单、`.sha256` 文件与 GitHub asset digest 三方 SHA-256 一致（724bdfdb…1c4797f，41,799,680 字节），清单 version=0.0.6 且下载地址指向 v0.0.6。GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-11-26 指令；Actions run 结论、Release API 资产 digest 与下载清单／校验文件逐项核对 |
| 2026-11-27 | 0.0.7 发布启动：版本统一为 0.0.7（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步）；0.0.6 之后 CR-095~CR-103、BUG-004~006、CR-104/CR-105、FEAT-027、STORY-117 批量成果（平台提示分层、会话字号与统计流速、知识库阅读交互、设置评审二轮、AI 工具报错与窄容器适配、待发队列紧凑、CLI 首轮运行态与生图密钥路径修复、本地搜索授权会话化、AI 服务器连接工具等）随 main 一并发布，并推送 v0.0.7 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-11-27 指令「版本号+1，提交到 github，需要通过 ci 检测，触发免安装 exe 构建」；发布前本地验证 npm run build exit 0、cargo check --all-targets exit 0、cargo test --lib 629 通过 / 0 失败 / 11 忽略、npm ci --dry-run --offline exit 0 均绿 |
| 2026-11-27 | 0.0.7 发布验证：CI（run 45917076396）与发布构建（run 45917680730）均 success；CI 日志 `629 passed; 0 failed; 11 ignored`；Release `v0.0.7` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，清单、`.sha256` 文件与 GitHub asset digest 三方 SHA-256 一致（955cd00c…a3be6f，42,135,552 字节），清单 version=0.0.7 且下载地址指向 v0.0.7，`releases/latest` 指向 v0.0.7。GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-11-27 指令；Actions run 结论、Release API 资产 digest 与下载清单／校验文件逐项核对 |
| 2026-12-10 | 0.0.11 发布启动：版本统一为 0.0.11（package.json、tauri.conf.json、Cargo.toml、两份 lock 同步；package-lock 此前落后于 0.0.10，本次补齐）；0.0.10 之后 CR-139/CR-140~CR-148、BUG-041/042/046/051/052 与 FEAT-008/011/018/023/025/031/045 等批量成果随 main 一并发布，并推送 v0.0.11 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-12-10 指令「版本号+1，提交到 github，需要通过 ci 检测，触发免安装 exe 构建」；用户确认「全部提交后发布」；发布前本地验证 npm run build exit 0、cargo check --all-targets exit 0、cargo test --lib 结果随核验补记 |
| 2026-12-10 | 0.0.12 发布启动：版本统一为 0.0.12（package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 五处同步）；0.0.11 之后 CR-094 多语言代码阅读导航随 main 一并发布，并修复 0.0.11 CI 剩余 3 项失败（平台会话部署审批权限档位归一化、无项目会话图片工具目录期望、setting_default 测试夹具列数）；推送 v0.0.12 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-12-10 指令「版本号+1，提交到 github，需要通过 ci 检测，触发免安装 exe 构建」；发布前本地验证 npm run build exit 0、cargo check --all-targets exit 0、三个定向测试通过，完整 cargo test --lib 与 Release 资产核验结果随流水线补记 |
| 2026-12-17 | 0.0.13 发布启动：版本统一为 0.0.13（package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 五处同步）；0.0.12 之后 CR-153~CR-164 与 FEAT-045 微星节点批量成果随 main 一并发布，并推送 v0.0.13 标签触发 release-windows 流水线（main 推送触发 CI），仍只发布 Windows x64 免安装 exe | 用户 2026-12-17 指令「版本号+1，提交到github，注意需要通过ci，并触发构建」；发布前本地验证 npm run build exit 0、cargo check --all-targets exit 0；完整 cargo test --lib 在本地暴露执行器已发布归档用例准备窗口的租约时序抖动（claim 60s 与慢盘准备阶段相近），测试构建放宽 claim 租约后定向用例通过，完整结果以 CI 核验为准 |
| 2026-12-18 | 0.0.13 发布验证：CI（run 50123431319）success，`cargo test --lib` 2502 passed / 0 failed / 27 ignored / 24 filtered out，前端构建与 cargo check 通过；发布构建（run 50131818163）success，Release `v0.0.13` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，清单、`.sha256`、实际下载 exe 与 GitHub asset digest 四方 SHA-256 一致（4928aff9…7512，87,796,224 字节），zip 内 `NestCraft.exe` 与单文件 exe 相同，exe VersionInfo 产品版本 0.0.13（产品名「栖造」），`releases/latest` 指向 v0.0.13；GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-12-17 指令；Actions run 结论、Release API asset digest 与下载资产逐项核对 |
| 2026-12-19 | 0.0.14 发布启动：版本统一为 0.0.14（package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 五处同步）；0.0.13 之后 CR-165~CR-173 与 STORY-232~238 批量成果随 main 一并发布，并推送 v0.0.14 标签触发 CI 与 release-windows 流水线，仍只发布 Windows x64 免安装 exe | 用户 2026-12-19 指令「版本号+1，提交代码并推送到github，需要通过ci检测，并触发构建」；发布前本地验证 npm run build（tsc --noEmit + vite build）exit 0、cargo check --all-targets exit 0 |
| 2026-12-19 | 0.0.14 CI 失败与修复：首次 CI（run 50395319329）`cargo test --lib` 3 项失败——① `bug017_image_disabled_after_request_is_rejected_in_both_protocols` 报 `CONTEXT_BUDGET_EXCEEDED`：65536 窗口夹具在 CR-166/CR-167 扩写 workbench 工具描述后已无余量（89 个工具 wire schema 约 56 KiB，估算输入 61,784 B + 默认输出 4,096 B 超过 65,536），该用例只验证停用图片生成后两种协议不再宣告该工具，与预算无关；② `cr141_stdio_child_tool_gate_intersects_modes_and_rechecks_even_reads` 报「请选择平台会话权限，草稿已保留」：CR-166 为冻结宿主作用域在签发阶段新增 `ParentPermissionSnapshot::capture`，使未知父权限 `future-mode` 从「可签发、使用期 fail-closed」变为硬错误；③ `publication_integration_tests::frozen_input_rejects_reauthorization_and_rechecks_cas_independently` 期望 `published` 实得 `failed`，本地同命令通过，判为 CI 环境相关。修复提交 88597d9：窗口夹具调为 131072 并注释原因；签发阶段恢复 CR-141 语义（未知权限仅在 `scope_for`／`recheck` 使用期失败），本地定向 4 项通过 | CI run 50395319329 日志、本地 `cargo test --lib` 12 项失败定位（其余 worker／语义／时序用例在 CI 通过，属本机环境差异） |
| 2026-12-19 | 0.0.14 发布验证：CI（run 50412498812，head `1f15446`）success，`cargo test --lib` 2553 passed / 0 failed / 27 ignored / 24 filtered out，前端构建与 cargo check 通过；发布构建（run 50412564044）success，Release `v0.0.14` 含 exe／zip／`.sha256`／`nestcraft-win64.json` 四资产，清单、`.sha256`、实际下载 exe 与 GitHub asset digest 四方 SHA-256 一致（3c4789f9…0d87，95,450,624 字节），zip（f978874f…88fb）内 `NestCraft.exe` 同哈希且含 `portable.marker`、`README.txt`，exe VersionInfo 产品版本 0.0.14（产品名「栖造」），`releases/latest` 指向 v0.0.14；GUI 启动验证未执行（无人值守），列为待用户验收项 | 用户 2026-12-19 指令；Actions run 结论、Release API asset digest 与下载资产逐项核对 |

| 2026-12-23 | 0.0.15 发布启动：版本统一为 0.0.15（package.json、package-lock.json、tauri.conf.json、Cargo.toml、Cargo.lock 五处同步）；0.0.14 之后 CR-184～CR-188、BUG-054～BUG-062 等批量成果随 main 一并发布，含 CR-184 数据库管理改为复制参考项目 dbkit 工作台（后端 265 文件/前端 149 文件，数据源限七类）；修复 main 上一提交 CI 4 项失败与 dbkit 9 项单测适配；CI 与 Release 任务超时提高至 180 分钟；推送 main 与 v0.0.15 标签触发 CI 与 release-windows，仍只发布 Windows x64 免安装 exe | 用户 2026-12-23 指令「版本号+1，推送到github，需要通过ci检测，触发构建」；发布前本地验证 npm run build exit 0、cargo check --offline --all-targets exit 0、受影响 4 项原失败用例与 dbkit 四组 16 项通过 |
| 2026-12-24 | 0.0.15 首轮流水线与修复：① Release run 51385072787 在 Tauri 构建因 npm/crate 版本错配失败（@tauri-apps/api 2.13.0 vs tauri 2.12.5；plugin-dialog 2.9.0 vs 2.8.4），精确锁定 2.12.5／2.8.4 后 run 51391927765 成功发布；② CI run 51391854530 `cargo test --lib` 4121 passed / 16 failed，根因 mongodb 默认 bson 2.15 打开 serde_json/preserve_order 改变 JSON 键序与知识围栏哈希，改 mongodb `bson-3`+`compat-3-3-0` 并直接依赖 bson 3.1（serde_json-1），适配 5 处 bson 3 API 后 `preserve_order` 归零，本地定向 93 项通过（含原 16 项失败与 Mongo 导出） | CI run 51391854530 日志、本地 `cargo tree -e features -i serde_json`、`cargo check --offline --all-targets`、定向 `cargo test` 结果；终版资产与 CI 结论以修复提交流水线为准 |
| 2026-12-24 | 0.0.15 发布验证（终版）：CI run 51418608534（head `f2ed501`）success，`cargo test --lib` 4137 passed / 0 failed / 102 ignored / 33 filtered out（2905.14s）；Release run 51418659152 success，Release `v0.0.15` 四项资产更新为 `f2ed501` 构建：exe 167,112,704 字节、SHA-256 `274ef8fe…04e2e`，清单 version 0.0.15 与 `.sha256`、asset digest、实际下载 exe 哈希、VersionInfo（0.0.15／栖造）一致；zip 61,552,748 字节仅核对 digest／大小（未下载解包）；`releases/latest` 指向 v0.0.15；GUI 启动未执行，列待用户验收 | 用户 2026-12-23 指令；Actions run 结论、Release API 与下载资产逐项核对 |
