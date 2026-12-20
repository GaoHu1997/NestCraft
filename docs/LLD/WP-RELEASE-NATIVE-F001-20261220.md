# WP-RELEASE-NATIVE-F001-20261220：原生发布验收隔离启动入口

- 关联：`AI_Delelovelop` / `FEAT-001` / 发布工作包 [WP-RELEASE-20261220](WP-RELEASE-20261220-发布优化与集成验收.md) §1 REL-06。
- 负责人：`release-native001`；工作层级：隔离测试启动能力实现；授权依据：主代理 2026-12-20 明确批准“独立 `native-acceptance` 空 feature”，范围仅此小包。
- 唯一写入范围：`src-tauri/Cargo.toml`（只增加无依赖 feature）、`src-tauri/src/main.rs`、新建 `src-tauri/src/native_acceptance_startup.rs` 与本工作包。不得改 `lib.rs`、`storage_layout.rs`、UI、业务命令、依赖、lock、版本或发布产物。
- 协作：`worker-f019` 已确认无 `Cargo.toml` / `main.rs` 冲突；manifest 和 starter 已稳定，Rust/Cargo 由 root 在源码冻结后接力，本代理不执行 Cargo、不启动应用、不调用 CUA。

## 1. 目标与验收标准

让主代理可在宿主 CUA 正常选择并启动显式构建的原生程序时，安全启动既有 Smoke UI；不使用 shell `Process.Start`、wrapper 或脚本启动/操作 UI，不复制真实 APPDATA，不读迁真实 Known Folder 数据。普通 feature-off 产品构建行为必须完全不变。

- **AC-NATIVE-F001-01（feature 隔离）**：`native-acceptance = []` 是独立空 feature；普通 feature-off 不编译新启动门，不增加产品接口/桥接/后台写通道，不改 `lib.rs` 或业务入口。
- **AC-NATIVE-F001-02（fail closed）**：feature-on 构建启动必须先校验绝对当前 exe、父目录 `nestcraft-native-verify-*`、固定 marker `nestcraft-native-acceptance.marker` 内容 `isolated-native-release-acceptance-v1`、本机自有 root/data/webview 路径；任一失败返回非零并停止，不回退产品模式。参数一律拒绝，不接收 token/password/脚本参数。
- **AC-NATIVE-F001-03（路径隔离）**：拒绝 exe/root/data/profile/临时目录/WebView2 路径链及已有子树中的 symlink/reparse point；data 中出现产品 `workbench.db`、任意未许可数据库扩展文件或 db 目录含非允许文件时拒绝。现存 `storage-root.txt` / `storage-root.pointer` 若存在只能是普通文件且值精确指向本 exe root 下的 `data`；不打开/读取 `storage-root.prev.txt`。产品 `storage_layout::migrate_startup_sources` 在 Smoke 下须保持 lazy resolver 不调用，不能读取旧根或 Known Folder。
- **AC-NATIVE-F001-04（环境与外部副作用）**：仅当前进程把 USERPROFILE/HOME、APPDATA、LOCALAPPDATA、TEMP/TMP、WEBVIEW2_USER_DATA_FOLDER 限定到隔离 root 子目录；设置 `TAURI_SMOKE=1` 与 `SMOKE_KEEP_DB=1`。出现任何 Smoke suite/autorun、`REVERSE_NATIVE_*`、Tierflow 测试密钥或启用 CR151 测试桥的外部执行配置时，先 fail closed；其余 `SMOKE_*` 测试控制量清理，不泄漏进 GUI/子进程。绝不自动运行付费 CLI/provider suite。
- **AC-NATIVE-F001-05（测试与限制）**：独立 `rustc --test` 在 Windows 覆盖允许路径、缺失/错误 marker、self/foreign pointer、产品/未知数据库、外部 suite 配置、参数拒绝及两个真实 junction/reparse 负例。该测试不是 Cargo/Tauri 集成构建；Cargo feature-on 编译与 CUA 原生验收仍由 root 接力。本包不代表真实 CLI/MCP 完整链验收。

## 2. 当前机制与方案

- `storage_layout::StartupMode::from_env()` 以 `TAURI_SMOKE` 是否存在判定 Smoke；Smoke 下 `migrate_startup_sources` 在调用两个延迟来源 resolver 前直接返回，现有 `lib.rs` 把 `previous_root()` 与 `app.path().app_data_dir()` 放在两个闭包中；Smoke 同时跳过正常根迁移、产品更新清理、个人记忆与自动种子/下载、后台迁移。
- `preview-verification` 现有用途仅为 `examples/verify_cr109_preview.rs` 的离线 Office 预览验证 example 条件编译；产品 `src/main.rs`、`src/lib.rs` 和 Office 业务门没有该 feature cfg。仍采用单独 `native-acceptance`，避免混用不同用途的 feature。
- `main.rs` 仅在 `#[cfg(feature = "native-acceptance")]` 下，于任何现有参数入口及 Tauri `run()` 前调用隔离校验；feature-off 原有代码路径不变。新模块不挂入 `lib.rs`，不注册 IPC 命令、不添加 bridge。
- 验证成功后仅在该测试进程创建/设置隔离 profile 目录变量，锁定既有 Smoke/Keep-DB；受保护数据根仍由当前 exe 同目录 `data` 派生。仅保留 `db/workbench-smoke.db` 与其 SQLite sidecar 作为可复用测试库；拒绝产品库及未知 db 文件。
- **能力边界**：该入口仅支持原生 UI / 既有 IPC / 隔离数据验收，不代表完整产品 setup，也不验收真实 CLI 或 MCP 链路。`TAURI_SMOKE=1` 按既有契约关闭内置 MCP 注入；本入口拒绝所有启动参数，因此也会拒绝 `--app-mcp-stdio` self-stdio 启动。不得为追求“原生全链”增加参数例外、改 Smoke 语义或添加生产测试桥。CLI/MCP 与权限矩阵由 FEAT-031 基于 production source / feature-off 路径独立验证。

## 3. 不包含与安全边界

- 不更改产品 UI、业务权限、Office 行为、storage layout 数据格式、迁移机制或默认产品启动模式；不修改系统/用户环境、权限、网络、注册表、安装或 Known Folder 内容。
- 不允许测试启动参数指定任意 root、凭证、套件、网址、程序或脚本；不运行 provider/CLI/付费/自动化测试套件，不读取环境中实际 provider key。
- 不把原生 Smoke 结果描述成真实 CLI/MCP/权限链全程通过；每条原生报告按场景注明对应的业务方法、隔离环境/数据根和实际证据。CLI/MCP/权限矩阵归 FEAT-031，必须使用其 production-source / feature-off 验证方式。
- 原生窗口的真实启动、CUA 访问许可、GUI 动态视觉/滚动、Smoke IPC 与全量发布验证由主代理执行，本包仅交付 feature-gated starter 与本地纯逻辑测试。
- 启用 feature 的 exe 是隔离验收测试构建，不是生产候选；最终 production build 必须 feature-off。无 marker、路径越界、链接、产品库或危险外部 suite 环境时都必须启动失败。

## 4. 实现与验证记录

- 实际变更：新增独立空 feature；`main.rs` 在 feature-on 时于既有参数路径、Tauri setup 之前执行检查，失败以退出码 `78` 终止；独立模块含固定标记/路径/pointer/database/environment校验与单测。没有改 `lib.rs` / `storage_layout.rs` / Office 门 / 业务 IPC / 依赖 / lock / 版本；没有新增任何测试 bridge。
- 隔离行为：仅当前进程的用户目录、临时目录及 WebView2 环境变量被重定向到 exe 自有 root 下；Smoke suites、autorun、反向原生外部配置、Tierflow key 与启用的 CR151 bridge 配置会被拒绝，其余 `SMOKE_*` 测试量清理后固定 Smoke+Keep-DB。旧迁移 resolver 依赖现有 Smoke 早退契约；本入口不访问 `storage-root.prev.txt`。
- 验证事实：`rustfmt --edition 2021 --check` 与本包 `git diff --check` 通过。Windows `rustc 1.99.1 --edition=2021 --test src-tauri/src/native_acceptance_startup.rs` 编译 exit 0，运行 **8 passed / 0 failed / 0 ignored**；覆盖 ordinary absolute pointer path 归一化，以及可执行文件祖先 junction、隔离 WebView profile 子树 junction 两个真实 reparse-point 拒绝用例。编译器仅报告独立 test crate 中未引用启动入口字段/函数的 3 条 dead_code warning；不是测试失败。完整输出与命令见[独立原生启动测试日志](../Test/release-20261220/native-startup-unit-tests.log)。
- 未执行：Cargo feature-on/Tauri 集成构建、feature-off 二进制对比、CUA 权限申请/桌面启动/Smoke IPC/动态视觉。以上交给 root 接力；不得当作通过或发布候选。FEAT-031 单独负责 CLI/MCP/权限矩阵。
- 状态：本次仅变更新隔离启动模块及本工作包/测试日志；manifest 和 `main.rs` 未变。模块 SHA-256：`E66A4DCFA36BC5162EB2C1D922F4EF08E42D27B8E7AF3AD85BF91C51811BB33B`。rustc 单测结束后已停止源码 writer，待 root 后续 Cargo/Tauri 编译与原生验收结果。
