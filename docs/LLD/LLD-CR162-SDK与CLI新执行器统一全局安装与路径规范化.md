# LLD-CR162：设置 → SDK 与 CLI 新执行器统一全局 npm 安装、界面对齐与路径规范化技术方案

- **关联需求与 Story**：[CR-162](../PRD/CR-162-SDK与CLI新执行器统一全局安装与界面对齐.md) · 唯一归属 `EPIC-007 → FEAT-015 → STORY-174`（[AC-STORY-174-CR162-01～08](../Plan/Story/STORY-174-新增执行器目录与实例就绪.md#cr-162-三新执行器统一全局-npm-与界面对齐增量2026-12-17)）
- **关联 UI 设计**：[UI-CR162-v1](../UI/文档/UI-CR162-SDK与CLI六执行器统一管理设计.md) · [可操作原型](../UI/仿真原型UI.html?design=sdk-cli-cr162)
- **当前阶段**：**已获用户 2026-12-17「授权编码」并已实施，验证中**（权限档位按 ccgui 逐 CLI 定，DSH 取消稳定/预览通道；见 §10 实施记录）

---

## 1. 现状诊断与架构割裂点

通过核对现有代码，定位出 5 处造成体验割裂与路径异常的精确位置：

1. **后端安装路径割裂（`src-tauri/src/commands/sdk.rs` + `sdk/npm.rs`）**：
   - `sdk.rs` L704–707 根据 `descriptor.legacy` 分流：`claude/codex/grok` 走 `run_legacy_job` 执行 `npm install -g <pkg>@<ver>` / `npm uninstall -g <pkg>`；
   - `mimo/kimi/dsh` 走 `launch_managed_job` → `npm::install`，使用 `--prefix <appData>/sdk-managed/npm/<id>/generations/<uuid>` 与 `--bin-links=false` 安装到应用私有目录，且 `launch_managed_job` L823–833 拒绝卸载非受管（全局）安装。
2. **后端检测与路径存储割裂（`src-tauri/src/commands/sdk/catalog.rs`）**：
   - `catalog.rs` L475 `canonical_entry` 调用 `std::fs::canonicalize(path)`，在 Windows 下必然返回 `\\?\C:\...`（或 `\\?\UNC\...`）verbatim 前缀路径；
   - `managed.rs` L96 `checked_path` 与 `npm.rs` L371 同样调用 `canonicalize()`；
   - `catalog.rs` L742–745 将 verbatim 路径直接存入 `ExecutorInstance.path`，再由 `project_state` / `sdk_snapshot` 透传给前端展示。
3. **运行租约依赖私有 receipt（`src-tauri/src/commands/sdk.rs` L558–634）**：
   - `lease_external_instance` 通过 `record.npm_install` / `native_install` / `managed_install` 决定 `(program, args_prefix)`；当走全局安装（无私有 receipt）时走 `else` 分支直接使用 `PathBuf::from(&instance.path)`，并在 L618 要求 `target.canonicalize().ok().as_ref() == Some(target)`——这里如果 `instance.path` 去掉了 `\\?\` 前缀而 `target.canonicalize()` 带 `\\?\`，直接相等比较会失败！因此**必须将「展示/存储路径」与「canonical 身份校验」清晰分离**。
4. **前端双轨渲染割裂（`src/modules/settings/SettingsSdk.tsx`）**：
   - L30 `SDK_IDS = ["claude", "codex", "grok"]`，导致 L182 `boot()` 与 L187 `detectAll()` 压根不对 `mimo/kimi/dsh` 发起后台检测；
   - L473–563 `executorCliBody` 塞入了「工具来源」「可执行文件路径」「启动配置」「检测详情」；
   - L413–471 `executorSdkBody` 用另一套按钮文案、锁死外部安装（`external`）、刷新按钮只调用 `loadVersions` 而不同步检测本机版本、卡片头 `headline` 强制为 `null`（L666）不展示 `当前 → 最新` 与 `有新版本`。
5. **会话/编排依赖契约（`external_chat/bridge.rs`、`orchestration/external_executor.rs`）**：
   - 两者均消费 `sdk::executor_readiness` 与 `sdk::lease_external_instance`，依赖 `ExecutorInstance { instance_id, path, entry_hash, version, ... }` 与 `driver::supports_release(id, version)`。统一全局安装后，必须保持这些下游结构体和运行期校验完全兼容。

---

## 2. 统一目标架构（核心设计）

### 2.1 Windows 路径规范化（彻底消除 `\\?\` 与 `//?/`）

在 `src-tauri/src/util.rs` 新增统一纯函数 `normalize_display_path(path: &Path) -> String`（以及 `strip_verbatim_prefix(path: &Path) -> PathBuf`）：

```rust
/// 将 Windows canonicalize 返回的 verbatim 前缀（\\?\C:\...、\\?\UNC\server\share）
/// 或已被斜杠化/转义的 //?/ 前缀剥离为标准可读路径，供展示与持久化使用。
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::path::{Component, Prefix};
        let mut components = path.components();
        if let Some(Component::Prefix(prefix)) = components.next() {
            let mut out = match prefix.kind() {
                Prefix::VerbatimDisk(drive) => PathBuf::from(format!("{}:\\", char::from(drive))),
                Prefix::VerbatimUNC(server, share) => {
                    let mut unc = OsString::from(r"\\");
                    unc.push(server);
                    unc.push(r"\");
                    unc.push(share);
                    unc.push(r"\");
                    PathBuf::from(unc)
                }
                _ => return strip_slash_verbatim(path),
            };
            for component in components {
                if let Component::Normal(part) = component {
                    out.push(part);
                }
            }
            return out;
        }
        return strip_slash_verbatim(path);
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}
```

- 同时对历史已持久化的脏字符串做读时清洗（`normalize_display_path_str`）：若开头匹配 `\\?\UNC\`、`//?/UNC/`、`\\?\`、`//?/`，一律清洗为标准磁盘或 UNC 路径，确保老数据无需重新检测也能立刻正确显示。
- **校验与展示分层原则**：
  - **外部展示 & DB 字段**（`SdkState.path`、`ExecutorInstance.path`、`ExecutorInstance.node_path`）：全部存储/返回 `normalize_display_path(...)` 后的干净路径（例：`C:\Users\alice\AppData\Roaming\npm\mimo.cmd`）。
  - **内部文件安全校验**（`lease_external_instance`、symlink/reparse 检查、SHA-256 指纹）：在打开文件或校验时对目标路径执行 `std::fs::canonicalize`，两侧均使用 canonical 值比较（`canonical_a == canonical_b`），绝不拿干净路径直接与 verbatim 路径做 `!=` 比较。

### 2.2 六款执行器统一全局 npm 安装 / 升级 / 卸载链路

把 `sdk_run_job` 收敛为**全局 npm 统一流水线**，取消对 `mimo / kimi / dsh` 强制写入 `sdk-managed/npm/` 的分支：

1. **包注册表统一（`catalog::EXECUTORS` 单一事实源）**：
   - `claude` → `@anthropic-ai/claude-code`（bin: `claude`）
   - `codex` → `@openai/codex`（bin: `codex`）
   - `grok` → `@xai-official/grok`（bin: `grok`）
   - `mimo` → `@mimo-ai/cli`（bin: `mimo`）
   - `kimi` → `@moonshot-ai/kimi-code`（bin: `kimi`）
   - `dsh` → `@deepseek-ai/dsh`（bin: `dsh`，支持 `prerelease` 通道）
2. **安装前精准 `engines.node` 预检（保留 2026-12-11 修复成果）**：
   - 发起安装前，对需要 Node 最低版本门禁的包（如 `kimi`、`dsh`，或任意在 registry 元数据中声明了 `engines.node` 的包）：
     - 先读取所选精确版本的 registry 元数据 `engines.node`；
     - 对全局 `node`（`crate::util::resolve_command("node")`）检查是否满足 semver 范围；
     - 若全局 `node` 缺失或版本不足，直接以明确脱敏提示失败（例：`当前全局 Node v20.11.0 不满足 @moonshot-ai/kimi-code@2.10.0 要求的 >=22.19.0，请升级系统 Node.js 后重试`），不再静默回退到应用私有 Node 安装到私有目录。
3. **统一全局安装与卸载执行**：
   - 安装 / 升级：`npm install -g <pkg>@<exact_version> --registry <effective_registry>`（支持取消、10 分钟超时、脱敏 stderr 摘要 `npm_error_summary`）；
   - 卸载：`npm uninstall -g <pkg>`（支持取消、超时与脱敏错误摘要）；
   - 并发互斥：保留单 `sdk_id` 任务锁（`reserve_operation`）与外部运行共享读锁（`lock_external`），避免正在跑会话时卸载或覆盖。
4. **全局安装后立刻复核与旧私有代次退场**：
   - 安装完成后立即调用统一检测流程刷新 `cli_sdk` 与（针对 `mimo/kimi/dsh` 的）`InstanceRecord`；
   - 若此前存在历史 `sdk-managed` 记录（`npm_install` / `managed_install` / `native_install`），在全局安装并检测通过后清空旧私有指针、递增 `revision`，并在无运行租约时异步安全回收对应旧 `sdk-managed/.../generations/<gen>` 目录。

### 2.3 六款执行器统一检测链路

统一 `detect_global_npm(descriptor)` 为标准两步法：

1. **优先查询全局 npm 已安装包**（`npm ls -g --depth=0 --json`）：
   - 命中 `dependencies[pkg].version` → 取得精确包版本；
   - 通过 `resolve_command(bin)`（Windows 按 `PATHEXT` 优先 `.cmd`/`.exe`）定位全局可执行入口绝对路径，经 `strip_verbatim_prefix` 规范化；
   - 针对部分 CLI（如 MiMo 的 npm 包自带 `vendor/mimo.exe` 或 npm 生成的 `.cmd` shim）：
     - 展示路径始终为全局 shim 路径（如 `C:\Users\...\AppData\Roaming\npm\mimo.cmd`），与 `codex.cmd` / `claude.cmd` / `grok.cmd` 风格 100% 一致；
     - `ExecutorInstance` 记录规范化入口路径、文件 SHA-256 指纹与版本号（供 `lease_external_instance` 校验与普通会话调用）。
2. **兜底检测**：
   - 若 `npm ls -g` 未命中（例如用户通过 pnpm/volta/独立安装放在 `PATH` 中），直接 `resolve_command(bin)` 并运行 `<bin> --version` 解析版本；
   - 针对历史未全局安装但本机仍保留旧 `sdk-managed` 受管目录的情况：仅作为只读兜底识别（并规范化其展示路径，不含 `\\?\`），待用户点击「安装 / 升级」后自然迁移到全局 npm。
3. **缓存与刷新一致**：
   - `DETECT_TTL_MS = 10 分钟` 统一覆盖全部 6 款执行器；
   - `force = true` 强制绕过缓存重检；失败时保留上次成功结果并回传错误信息。

### 2.4 `lease_external_instance` 与会话/编排兼容细节

统一安装到全局 npm 后，MiMo / Kimi / DSH 的普通会话（`external_chat/bridge.rs`）和编排执行（`orchestration/external_executor.rs`）继续通过 `sdk::lease_external_instance` 获取可执行入口：

- 当 `record.npm_install / managed_install / native_install` 均为空（即全局 npm 安装）时：
  - `program` 取全局可执行入口（Windows `.cmd` / `.exe`，或针对 `.cmd` 解析其实际 node + script 或直接交由安全 `Command::new` 启动，具体在编码阶段以 Windows `mimo.cmd` / `kimi.cmd` / `dsh.cmd` 实测为准）；
  - 特别注意 Windows 上 `npm install -g` 生成的 `.cmd` shim 经 `Command::new` 调用时需避免 `cmd.exe` 注入风险：对全局 npm 包可直接从全局 `npm root -g` 定位 `package.json` 的 `bin` 入口脚本（`.js`/`.mjs`）并用全局 `node.exe` 直接 `spawn(node, [script, ...])`（或对 `mimo` 直接运行其包内 `vendor/mimo.exe`），**既完全安装和存在于全局 Node/npm 中、展示干净的全局路径，又在进程启动与信号终止（JobObject）上比 `.cmd` 包装脚本更可靠**！
  - `lease_external_instance` 内部校验文件身份时，对 `program` 与 `instance.path` 均做 canonicalize 对比，避免剥离 `\\?\` 后误报 `executorEntryChanged`。

---

## 3. 前端组件收敛设计（`SettingsSdk.tsx`）

| 区域 | 改造前（双轨割裂） | 改造后（六执行器统一） |
| --- | --- | --- |
| 初始化与全局刷新 | `SDK_IDS = ["claude","codex","grok"]`，漏刷 `mimo/kimi/dsh` | 统一 `EXECUTOR_IDS = ["claude","codex","grok","mimo","kimi","dsh"]`，`boot()` 与 `detectAll()` 覆盖全部 6 款 |
| CLI 管理卡片正文 | 旧三项走 `cliBody`；新三项走 `executorCliBody`（塞入工具来源、可执行文件路径、启动配置、检测详情） | **删除 `executorCliBody`**，6 款共用唯一 `cliBody`：任务模型路由（兜底＋0～5 槽＋思考等级）＋ 权限模式下拉 ＋「保存 / 放弃修改 / 刷新」按钮行 |
| 权限模式下拉 | DSH 单独渲染静态文字，MiMo/Kimi 另写 select | 6 款共用同一权限模式下拉控件（MiMo/Kimi/DSH 从 `capabilities` 读取已支持档位，如 DSH 为单档「逐次审批」＋下方说明） |
| SDK 管理卡片头 | 新三项 `headline = null`，无 `当前 → 最新` 与 `有新版本` | 6 款统一计算 `headlineVersion`，存在更新时显示 `v当前 → v最新` ＋ `有新版本` 标签；已装最新不显示多余标签；未安装显示 `未安装` |
| SDK 管理卡片正文 | 旧三项走 `sdkBody`；新三项走 `executorSdkBody`（锁死外部安装、刷新不检测） | **删除 `executorSdkBody`**，6 款共用唯一 `sdkBody`：可选通道（仅 DSH 显示轻量稳定/预发布下拉，见 Q1）＋ 目标版本下拉 ＋ 单一「刷新」（同步检测＋拉版本）＋ 合并安装/升级按钮 ＋ 卸载按钮 ＋ 当前/最新版本摘要 ＋ 干净的全局安装路径（单行 mono，绝无 `\\?\` / `//?/`） |
| 卸载确认弹窗 | 新三项写“卸载工作台管理的运行包”，旧三项写“从全局 npm 环境卸载” | 6 款统一为「将从全局 npm 环境卸载 `<package>`。你的登录、配置与历史会话会保留。确定继续？」 |
| 前端防御清洗 | 原样渲染 `state.path` | 额外加 `formatInstallPath(path)` 防御剥离任何历史缓存中的 `\\?\` / `//?/` 前缀 |

---

## 4. 安全、权限与非功能约束

- **模型与工具来源唯一性**：MiMo / Kimi / DSH 的模型、API 端点、密钥引用、路由组、MCP 与工具授权继续由平台模型管理与能力设置提供；界面移除「工具来源」冗余静态说明，不等于放开 CLI 自带登录或自带工具源。
- **会话开放门禁不变**：`sdk_cli_candidates` 与 `external_chat/driver::supports_release` 维持现有已核验版本准入（例如 DSH 普通会话在未通过全链路核验前仍不放行发送），但 SDK 安装与 CLI 模型偏好配置完全可用。
- **脱敏与日志**：操作记录继续保留最近 5 条操作与脱敏日志，绝不将密钥、完整凭据 URL 或无关环境变量写入日志。
- **滚动条约束（`UI-SCROLL-001`）**：设置正文（`.set-scroll`）、长路径横滚槽（`.s85-path` / `.set-sdk-path`）、操作记录列表与日志区严格遵守 `UI-CR049-v1`（静止透明、实际滚动显示、连续滚动重置、停止 700ms 隐藏、悬停不唤醒）。

---

## 5. 数据持久化与存量兼容迁移

- **数据库表结构**：**无 DDL 变更**。继续复用既有 `cli_sdk` 表（`id, package, enabled, installState, version, path, updatedAt`）与 `setting_default` 表（`scope='executor-sdk'` 存放 `InstanceRecord`、`scope='global'` 存放 `cli.preferences.<id>` 与 `npmRegistry`）。
- **旧记录兼容**：
  - 读取 `InstanceRecord` 时若 `configured_path` 曾有历史值，后端自动忽略不再覆盖全局检测（或仅在全局未检测到时做只读回退，安装成功后清空）；
  - 读取 `path` 字段时统一经过 `normalize_display_path_str` 清洗旧的 `\\?\` / `//?/` 字符串；
  - 读取 `cli.preferences.<id>` 的路由与权限配置 100% 保持原格式兼容。
- **旧私有目录回退与清理**：
  - 安装新全局版本失败时，旧全局版本（或旧私有代次）与历史检测记录保持不变；
  - 全局安装成功后清理旧 `<appData>/sdk-managed/npm/<id>` / `dsh` / `mimo` 目录，若因文件占用清理失败仅记日志“旧目录待回收”，不影响新全局版本生效。

---

## 6. 正式编码改动清单（待明确编码授权后执行）

| 文件 | 改动摘要 |
| --- | --- |
| `src-tauri/src/util.rs` | 新增 `strip_verbatim_prefix`、`normalize_display_path`、`normalize_display_path_str` 及单测 |
| `src-tauri/src/commands/sdk.rs` | `sdk_run_job` 统一走全局 `npm install -g` / `npm uninstall -g`（含精准 `engines.node` 预检与旧私有代次回收）；`sdk_detect_one` / `sdk_snapshot` 覆盖 6 款统一路径规范化；修正 `lease_external_instance` 全局入口解析与 canonical 比较 |
| `src-tauri/src/commands/sdk/catalog.rs` | `detect_instance` 优先识别全局 npm 包与 `PATH` 入口，写入规范化路径而非 verbatim 路径；保留只读兼容旧私有目录 |
| `src-tauri/src/commands/sdk/npm.rs` | 复用精准 `engines.node` 校验与版本元数据查询函数给全局安装链路，移除新建私有代次写入逻辑（仅保留旧代次只读识别与清理函数） |
| `src/modules/settings/SettingsSdk.tsx` | 删除 `executorCliBody` / `executorSdkBody` 双轨分支，`SDK_IDS` 合并为 6 款，统一卡片头、表单、刷新与路径清洗展示 |
| 单元测试 & 组件验证 | Rust 单测（路径去 `\\?\` / `//?/`、6 款全局检测与 Node 预检、lease canonical 校验、旧私有兼容）；前端组件验证与设计/软件同条件成对图审 + `UI-SCROLL-001` 动态滚动验证 |

---

## 7. 未决项与风险

- **待确认**：PRD §4 的 Q1（DSH 通道下拉 vs 合并进版本下拉）、Q2（旧 `sdk-managed` 清理策略）、Q3（DSH 权限下拉对齐）。
- **风险与缓解**：Windows 全局 `npm install -g` 可能因权限或旧进程占用报错 `EACCES`/`EPERM`——沿用既有 `npm_error_summary` 给出中文可操作提示；全局 `.cmd` shim 启动时的进程树终止与参数转义风险——启动时从全局 `npm root -g` 解析真实 JS/EXE 入口直接由 `node.exe` 或原生 exe `spawn` 并挂入 Windows JobObject。

---

## 8. 实施记录（2026-12-17，已授权编码）

用户确认：「权限参考ccgui的权限选项，每个cli都不同，ccgui是验证过了的。dsh不区分稳定/预览。其他的按照推荐来。授权编码」。

### 8.1 权限选项（按 ccgui 的 provider 门控）

- `src/modules/settings/cliCapabilities.ts`：Claude 5 档（默认模式 / 规划模式 / 代理模式 / 自动审批 / 全自动）、Codex 5 档（建议模式 / 规划模式 / 自动编辑 / 替我审批 / 全自动）、Grok / Kimi / DSH / MiMo 3 档（默认模式 / 代理模式 / 全自动）；替换原三新执行器单档「逐次审批」。
- `src-tauri/src/commands/executor_capabilities.rs`：`configuration_permissions` 对 mimo / kimi / dsh 返回 3 档；`validate_configuration_permission` 接受三档并按 CLI 映射（MiMo `build`；Kimi `default` / `yolo` / `auto`；DSH 由 patch 的 `sandbox-policy` / `approval` 控制）。
- `src-tauri/src/commands/dispatch/external_config.rs`：DSH 权限三档映射 patch（workspace-write+ask / workspace-write+never / danger-full-access+never）与 `DSH_PERMISSION_MODE`；MiMo 按 `default`/`agent`/`full` 调整平台权限 map，`full` 时 `MIMOCODE_DANGEROUSLY_SKIP_PERMISSIONS=1`。

### 8.2 实际改动文件

| 文件 | 改动 |
| --- | --- |
| `src-tauri/src/util.rs` | 新增 `normalize_display_path_str` / `display_path` 与单测（剥 `\\?\`、`//?/`、UNC） |
| `src-tauri/src/commands/sdk/catalog.rs` | `load_record` 读时清洗旧缓存；`detect_instance` 的 `path` / `node_path` 存普通绝对路径 |
| `src-tauri/src/commands/sdk.rs` | `sdk_run_job` 非 legacy 转 `launch_global_npm_job`（全局 `npm install -g` / `npm uninstall -g`）；`after_global_npm_job` 清旧私有记录并检测；`lease_external_instance` 的 canonical 比较兼容去前缀路径；`sdk_versions` 非 legacy 返回全部版本（不分通道） |
| `src-tauri/src/commands/sdk/npm.rs` | 新增 `precheck_node`：全局安装前按所选版本 `engines.node` 预检 |
| `src-tauri/src/commands/executor_capabilities.rs` | 逐 CLI 3 档权限；`safe_permission` 同步 |
| `src-tauri/src/commands/dispatch/external_config.rs` | DSH / MiMo 权限三档的实际配置映射 |
| `src/modules/settings/SettingsSdk.tsx` | 删除 `executorCliBody` / `executorSdkBody` 双轨分支；6 款统一 `cliBody` / `sdkBody`；`boot` / `detectAll` 覆盖 6 款；移除「可执行文件路径」「工具来源」「启动配置」「检测详情」；`cleanInstallPath` 前端防御清洗 |
| `src/modules/settings/cliCapabilities.ts` | ccgui 逐 CLI 权限选项及文案 |
| `docs/UI/workbench-v4/cr138-settings.js` | UI-CR162-v1 原型同步：DSH 取消通道，新三款三档权限 |

### 8.3 验证结果

- `npx tsc --noEmit`：通过。
- `cd src-tauri && cargo check --lib --offline`：通过。
- `cargo test --lib --offline sdk`：27 passed / 0 failed / 3 ignored。
- `cargo test --lib --offline executor_capabilities`：6 passed / 0 failed。
- `cargo test --lib --offline external_config`：9 passed / 0 failed。
- 设计原型：`node scripts/verify-cr162-design.mjs` 27/27 通过（已按无通道/新权限更新断言）。
- **未验证**：真实全局 `npm install -g` 安装 MiMo / Kimi / DSH 与真实 CLI 会话调用（本机未安装三款全局包，未用真实凭据）；真实桌面 Tauri 视觉对照未执行。
