# WP-RELEASE-ACCEPT-20261220-FINAL：正式版全量复验、构建门禁修复与发布就绪闭环

- **协调/集成身份**：`NestCraft@D:/github/AI_Delelovelop` / `lead`（发布前全量验收与集成修复协调包；若后续全量测试中检出单 Feature 业务缺陷，按 §7.2.1 派发独立单 Feature 子上下文修复）。
- **用户授权依据**：2026-12-20 用户明确指令「执行验收，没问题就准备发正式版本了，有问题就处理，授权你直接编码优化，直到满足发布要求，我只要结果」（正式验收与编码修复授权；不包含未经另行指令的 `git push`、打 tag 发 GitHub Release、替换 `D:\devlop\NestCraft_portable` 或付费外部供应商实网调用）。
- **基线**：`main` HEAD `a34348ddab438dff4f7c472e6d6f96c539ec9160`，软件版本 `0.0.14`（`package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 五处一致）。保留既有未跟踪临时文件 `.tmp-mcp-candidate-20261218.json` 与 `.tmp-mcp-check-20261218b.mjs` 不删改。

## 1. 初审已识别的问题与修复范围

1. **CI 受控 MXC 测试未列入通用 runner 跳过清单（阻断通用 CI）**：
   - `a34348d` 新增 `src-tauri/src/commands/execution_managed_process_tests.rs`（挂载路径 `commands::execution::delivery::verifier::managed_process_tests::*`），与既有 `verifier::tests::*` 一样强依赖本机固定签名的官方 MXC helper 目录（`NESTCRAFT_VERIFIER_HELPER_ROOT`）与同目录 `nestcraft-verifier-runner.exe`。
   - `.github/workflows/ci.yml` 仅跳过了 `commands::execution::delivery::verifier::tests::` 与 `commands::execution::worker::consumer_scope_tests::`，漏跳 `commands::execution::delivery::verifier::managed_process_tests::`，导致通用 `windows-latest` runner 在无 `NESTCRAFT_VERIFIER_HELPER_ROOT` 时必然 panic 失败。
   - **处置**：在 `.github/workflows/ci.yml` 补齐 `--skip commands::execution::delivery::verifier::managed_process_tests::` 并注明受控宿主运行要求；同时在本机受控宿主配置真实 `NESTCRAFT_VERIFIER_HELPER_ROOT` + 同目录 `nestcraft-verifier-runner.exe` 全量实跑该 7 项测试（零跳过、零弱化断言）。
2. **`NESTCRAFT_TEST_MANIFEST=1` 下 `--all-targets` 链接冲突（`CVT1100` / `LNK1123`）**：
   - `src-tauri/build.rs` 使用 `cargo:rustc-link-arg=/MANIFEST:EMBED` 为测试目标注入 Common-Controls v6 清单，但 `--bin` 目标已由 `tauri-build` 通过 `cargo:rustc-link-arg-bins=.../resource.lib` 嵌入 `RT_MANIFEST`，导致 `NESTCRAFT_TEST_MANIFEST=1 cargo test --all-targets --no-run` 链接 bin 时报重复 MANIFEST 资源错误。
   - **处置**：在 `src-tauri/build.rs` 的 `embed_test_common_controls_manifest` 中对 bins 追加 `cargo:rustc-link-arg-bins=/MANIFEST:NO`（bin 继续使用 `tauri-build` 注入的 `resource.lib` 清单，lib 单测与集成测试目标继续嵌入 `test-common-controls.manifest`），消除全目标测试编译冲突。
3. **`Cargo.toml` 未声明测试条件特性 `provider-contract` 及新增未用导入告警**：
   - `src-tauri/Cargo.toml` 补齐空特性 `provider-contract = []`，消除 `driver_real_tests.rs` 的 4 处 `unexpected_cfgs` 告警；清理 `a34348d` 新增的 `capabilities.rs`、`node_command_config.rs`、`runtime.rs` 未用导入/`mut` 告警。
4. **文档现行状态与实现事实不一致**：
   - `README.md`、`docs/README.md`、`docs/需求汇总.md` 顶部仍停留在 `2026-12-19～20 正式版复验不放行` 旧结论，`README.md` 模型路由段落仍描述已被 CR-174 移除的「条件覆写与离线路由试算」。待全部技术、组件视觉、动态滚动与候选包冒烟通过后统一同步为真实最新结论。

## 2. 完整发布验收义务账（含 `UI-SCROLL-001`）

| 编号 | 义务与基准源 | 验证方法与通过门槛 |
| --- | --- | --- |
| `ACC-01` | 前端全量类型检查、生产构建与性能防退化棘轮（CR-163 / CR-173） | `npm run build`（`tsc --noEmit && vite build`）exit 0；`node scripts/verify-performance-ratchet.mjs` 14/14 通过；前端 Node 单测集与 `cr101-stats-view.mjs` 全绿 |
| `ACC-02` | Rust 全目标编译与全量集成测试（`--tests`） | `cargo check --all-targets`、`cargo check --features native-acceptance --bin agent-workbench`、`NESTCRAFT_TEST_MANIFEST=1 cargo test --all-targets --no-run` 均 exit 0；`cr115_lifecycle`、`kb_compile_contract`、`kb_compile_host_contract`、`model_routing_contract` 全绿 |
| `ACC-03` | Rust 全量库单测（CI 全集） | `NESTCRAFT_TEST_MANIFEST=1 cargo test --lib -- --test-threads=1 --skip ...` 全库 2600+ 用例一次运行 0 failed |
| `ACC-04` | FEAT-019 受控 worker / consumer scope 全集（REL-01） | 固定同源编译测试二进制执行 `commands::execution::worker::consumer_scope_tests::`（全 7 项）与 `commands::execution::worker::worker_host_tests::`（全 7 项有效 + 4 路由夹具 ignored）0 failed，保持 12s 原 deadline 与字节断言 |
| `ACC-05` | FEAT-020 / FEAT-031 真实受管 MXC 与节点工具/MCP broker 矩阵（REL-02） | 同目录 `nestcraft-verifier-runner.exe` + 官方签名 MXC helper 下 `managed_process_tests` 7/7 通过；`commands::orchestration` 全集（含 `broker::transport_tests` 10/10、`tool_approvals::tests` 8/8）与 `commands::capabilities`（含 `mcp_transport::tests` 18/18、`oauth_tests`、`cr107_*`）0 failed |
| `ACC-06` | UI 成对视觉与 `UI-SCROLL-001`（[UI-CR049-v1](../UI/文档/UI-CR049-滚动条按需显示.md) / [CR-049](../PRD/CR-049-滚动条仅在滚动时显示.md)，700ms 停止隐藏、禁止 `--hide-scrollbars`） | 复跑 `verify-cr174-design/software`、`verify-cr166-software`、`verify-composer-capabilities-acceptance`、`verify-cr155-v23-software`、`verify-cr168/169/170/172/173-software`、`verify-cr137-microstar`、`verify-cr146-software`、`verify-cr153-requirement-body`、`verify-cr157-software` 全部 0 failed / 0 页面异常，并用 `read_image` 抽检关键成对静态与滚轮三帧截图 |
| `ACC-07` | 原生隔离验收边界与最终正式候选包协议冒烟（REL-06 / REL-08） | 验证 `native_acceptance_startup` 隔离门禁；尝试 CUA 受控访问（若宿主环境禁用审批提示自动拒绝 `cua.getApp` 则严守规范不绕过、如实记录）；feature-off 构建正式 `release/agent-workbench.exe` 并通过 `verify-release-candidate.mjs` 7/7 协议与零 stderr 冒烟 |
| `ACC-08` | 文档、索引与交付一致性 | 同步 `README.md`、`docs/README.md`、`docs/需求汇总.md` 及正式验收报告 `docs/Test/REPORT-RELEASE-20261220-正式版全量验收报告.md`，区分技术验收通过与待用户发布操作/人工终验边界 |
