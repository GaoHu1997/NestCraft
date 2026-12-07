# Linux 持久部署 runner 候选

本 crate 属于 FEAT-016／STORY-127 的独立受管 release 包。Rust 1.95.0 offline/locked/jobs1/debug0/incremental=false 已实际交叉构建静态 x86_64-unknown-linux-musl ELF；工具来源、manifest/hash、Linux TCG运行和实际失败见本包根目录记录。正式软件尚未应用本增量，真实SSH／生产Linux安装、HTTP健康、长任务、取消、恢复和桌面重启仍未验，不把安全拒绝计为部署能力完成。复用唯一 `server_deployment_health.rs`，不复制健康解析器。

运行入口 `runner run <absolute-run-dir>`；另有 `runner query <absolute-run-dir>` 和 `runner cancel <absolute-run-dir> <request-json-file>`，query 不启动 runner 或脚本。宿主通过 SFTP 原路径读 receipt／写 cancel，通常无需另起 query 进程。无 root／sudo 隐式授权；sudo 步骤只在配方明确冻结时以 `sudo -n` 执行。

runner-v1 采用 Linux setsid；systemd-transient 明确拒绝而不降级。Windows 宿主从 `src-tauri/managed-runner-release/` 固定构建输入内嵌原 manifest 和 ELF。构建及产品启动都用固定 manifest SHA pin、制品完整 SHA/大小/真实架构/静态入口及 deployment-v2/receipt-v1/service-identity-json-v1 协议核验。免安装版单 EXE（含 `tauri build --no-bundle`）已包含 runner 及许可原文，应用更新替换 EXE 时一并换入。无邻目录或网络回退；不接受模型、前端或用户配置注册。宿主保持已冻结 runnerHash，不能为早先任务替换 runner 或重放。

协议只信 manifest 原字节 hash、instance 绑定、真实 `/proc` 与服务 MainPID／独立进程观察，任意 stdout 文本不决定终态。远端管理员仍在可信 SSH 的权限边界内，不冒独立远程证明。

系统unit写入需要runner实际euid0；仅有sudo -n而runner非root时明确preflight阻断。补偿总预算覆盖停止／脚本／旧服务健康。日志固定512槽，健康stdout仅解析不复制普通日志；health观察最近5条与各冻结检查的最终证据在64KiB内。新增两项cfg(test)复用实际host metadata helper，在Linux验证真实文件符号链接、执行位和预算，不改变production runner行为。

可移除QEMU TCG内实际Linux kernel已运行同一ELF和15项runner/contract/health/metadata测试；另验证合成缺依赖配方落failed且未生成release、原query与二次run拒绝。隔离RAM、无网络／宿主目录挂载；它不等同真实SSH或成功安装部署。可复现构建见下节。Cargo.toml的旧“未构建”注释为继承历史描述，以本次实际构建记录为准，依赖声明未改。

## 复现固定 ELF

- Rust `1.95.0`（`59807616e`），官方 `rust-std-1.95.0-x86_64-unknown-linux-musl.tar.xz` SHA256 `aee540abf132920f791ef781489851a078d69dff493fb628d49c1d573f92bb3a`，使用 `rust-lld`；保留 `runner/Cargo.lock`。原构建为 `cargo +1.95.0 build --offline --locked --jobs 1 --manifest-path runner/Cargo.toml --target x86_64-unknown-linux-musl`，dev debug=0、增量关闭，固定源码路径复现需要沿用原路径与工具链输入。
- 已验证 ELF 为 2,765,720 bytes，SHA256 `2d849487503daafa449c661d951311b859d14ee1e568ff0778fa4fa101a6c17d`；manifest 原字节 SHA256 `d86ed00d0c2f0ace52ebb22dafec0ab3aad7db9eb16aff904c9003a4347ea45a`。单 EXE 构建复用仓库固定字节，无需在 Windows 发布机重新编译或下载 Linux target。未来换 runner 时须独立审查新 ELF、manifest 与固定 pin。
- Rust 原始 Apache-2.0、MIT 与标准库版权原文见 `src-tauri/managed-runner-release/licenses/`，分发 EXE 的 RCDATA 341、342、343 含相同字节。
