# Agent 工作台（个人 Agent 桌面应用）

Tauri 2 + React 18 + TypeScript 实现的个人 Agent 工作台：项目/需求管理、AI 会话（CLI 桥）、Git 管理、编码区、服务器运维（SSH）、知识库与统一设置。

## 运行

```bash
npm install
npm run tauri dev    # 开发运行（首次编译 Rust 需数分钟）
```

## 构建与发布

- 本地安装包：`npm run tauri build`（NSIS，未含签名配置）。
- 本地免安装 exe：`npx tauri build --no-bundle --target x86_64-pc-windows-msvc`，产物在 `src-tauri/target/x86_64-pc-windows-msvc/release/`。
- GitHub 发布：`.github/workflows/release-windows.yml` 通过手动触发或推送 `v*` 标签构建 Windows x64 免安装 exe，生成 `nestcraft-win64.json` 更新清单并创建 Release；当前只发布免安装 exe，不发布安装包。0.0.13 发布启动：推送 `v0.0.13` 标签触发 CI 与免安装 exe 构建，Release 资产核验结果随流水线完成后补记。历史发布：[v0.0.10](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.10)、[v0.0.9](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.9)、[v0.0.7](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.7)、[v0.0.6](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.6)、[v0.0.5](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.5)、[v0.0.4](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.4)、[v0.0.3](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.3)、[v0.0.2](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.2)、[v0.0.1](https://github.com/GaoHu1997/NestCraft/releases/tag/v0.0.1)。
- 持续集成：`.github/workflows/ci.yml` 在 push / PR 到 main 时执行前端类型检查与构建、`cargo check`、`cargo test --lib`。

环境要求：Node 24+、Rust 1.99+（MSVC 工具链）、git、Windows WebView2。

## 使用要点

- 首次启动自动建库：`%APPDATA%/com.agentworkbench.app/workbench.db`（SQLite，WAL）。
- **AI 会话前需先安装 CLI**：设置 → SDK 管理 → 安装 `claude` / `codex` / `grok`（npm 全局）。
- **模型供应商**：首次启动会预置一份 TierFlow 模板（含 Anthropic / OpenAI 双协议端点与 `tierflow`、`tierflow_pro` 模型），只需在「模型设置」里填入密钥即可用；也可自行新建其他供应商。
- 项目（编码）需选择本地目录；需求树读取项目 `docs/Plan/**` 下带 front matter 的 Markdown。
- 知识库以本地 `.md` 目录为源，按项目授权后才能被 AI 检索/读取（每次调用实时复检）。
- 服务器模块使用 russh；高风险命令（rm -rf、shutdown 等）需逐次审批。

## 文档

**CR-091 设置→通用布局重排（已实现，待验收）**：[同一原型](docs/UI/仿真原型UI.html?settings=general) → 左下头像 → 通用。原六区块平铺改为「个人资料／外观与显示／会话与行为／新建主机默认值／数据与存储／关于」六组，头像作为独立字段行、点开弹窗修改（不再占大块版面），补界面主题（含跟随系统）、界面密度、完成通知、启动恢复、存储占用与关于，保存改为单一草稿＋顶部粘附条＋内联校验。[需求](docs/PRD/CR-091-设置通用页布局重排.md)／[UI](docs/UI/文档/UI-CR091-设置通用页重排.md)／[方案](docs/LLD/LLD-CR091-设置通用页重排方案.md)／[验证](docs/Test/REPORT-CR091-通用页布局设计验证.md)（设计 38/38、软件隔离预览 20/20）。**已实现：`tsc` 与构建通过，隔离预览 20/20；真实 Tauri 窗口与真实迁移未验证。**

**CR-043 办公项目调整（仅设计）**：[同一原型](docs/UI/仿真原型UI.html) → 办公项目。左侧文件夹树可新建目录／文件；右侧直接复用编码模式完整AI侧栏；统一风格并补同源报告、台账、汇报、PDF与会话仿真样例。[本批需求](docs/PRD/CR-043-办公文件树与统一AI侧栏.md)／[UI说明](docs/UI/文档/UI-CR043-办公文件树与统一侧栏.md)／[验证](docs/Test/REPORT-CR043-办公文件树与统一侧栏.md)。不修改正式软件。

**CR-038 办公类型项目（仅设计）**：[同一原型](docs/UI/仿真原型UI.html) → 项目管理 → 办公 → 打开项目。办公内部调整为文档／成果、资料与多格式编辑、项目内AI、审阅与防覆盖保存；不是全局模式，不改Code项目。[完整需求](docs/PRD/CR-038-办公类型项目文档协作.md)／[UI设计](docs/UI/文档/UI-CR038-办公项目文档协作.md)／[验证报告](docs/Test/REPORT-CR038-办公项目设计验证.md)。原型仅合成仿真，未接真实Office引擎，设计待评审。

**UI唯一公开入口：[仿真原型UI.html](docs/UI/仿真原型UI.html)**（CR-036 按评审意见重构版，指向 `docs/UI/workbench-v4/`）。可直接用浏览器打开，无需安装、构建或启动服务：默认「工作台」，项目卡片＋目录选择、需求整宽树＋行尾菜单、设计三栏一体、任务 CLI 标识、编码三栏＋Git 面板、AI 侧栏可拖拽（历史／`@`/`/`／CLI／权限／模型／统计）、知识库多格式树＋授权、服务器满高三栏、设置固定弹窗。意见与落实对照见 [CR-036](docs/PRD/CR-036-主界面按评审意见重构.md)，设计见 [UI-CR036-v1](docs/UI/文档/UI-CR036-主界面重构设计.md)，验证见 [REPORT-CR036](docs/Test/REPORT-CR036-主界面按意见重构验证.md)（离线浏览器 27/27、28 张截图）。CR-035 与更早原型保留为历史；正式软件未修改／运行，视觉待用户评审。

**当前 UI 仿真原型固定在 [统一工作台](docs/UI/仿真原型UI.html)**，可用浏览器直接打开，无需安装、构建或启动服务；资源目录固定为 [设计图总览](docs/UI/文档/设计资源索引.html)。后续设计原地更新，不变更入口位置。CR-022 保留用户近期新设计，仅补已授权存量缺口和可信样例；本轮不修改正式软件。Agent 思想承接范围见 [现行需求](docs/PRD/PRD-002-需求派发与自主执行.md#cr-022研发-agent-思想的渐进承接)。

全部研发文档在 [docs/](docs/README.md)（需求/方案/数据/验证/参考索引）。技术方案：[docs/LLD/LLD-FEAT-002](docs/LLD/LLD-FEAT-002-Tauri正式实现方案.md)。

## 目录

```
src/                 前端（React）：modules/{projects,chat,git,editor,servers,knowledge,settings}
src-tauri/           后端（Rust）：commands/*、db.rs、ssh/、models.rs
docs/                研发文档（正式）+ tmp/（过程）+ 参考/（本地，不入库）
```

## 状态

当前版本 **0.0.13**：0.0.12 之后批量成果入库——CR-153 需求实体正文直接呈现、CR-154 取消平台工具调用次数硬上限、CR-155 编排复用会话执行能力（部分修复，BUG-STORY170-03 等缺口保留）、CR-156 工作区三项界面修正、CR-157 插件统一迁入设置中心、CR-158 项目管理页面重设计、CR-159 知识库与服务器管理差异化重设计、CR-160 编码区多语言 LSP 语义导航、CR-161 模型路由难度分层与条件规则、CR-162 SDK 与 CLI 新执行器统一全局安装、CR-163 全项目性能优化、CR-164 设置能力管理布局统一，以及 FEAT-045 微星节点；各特性的设计/软件验证与未闭环项见 [docs/README.md](docs/README.md) 对应条目。发布前本地验证 `npm run build`（tsc + vite build）exit 0、`cargo check --all-targets` exit 0；完整 `cargo test --lib`（串行、含 CI 同款跳过项）在本地暴露出执行器已发布归档用例的准备窗口租约时序抖动，测试构建放宽 claim 租约后定向用例通过，完整结果以 CI 核验为准；CI（run [50123431319](https://github.com/GaoHu1997/NestCraft/actions/runs/50123431319)）success，`cargo test --lib` 2502 passed / 0 failed / 27 ignored / 24 filtered out，前端构建与 `cargo check` 通过；v0.0.13 免安装 exe 发布构建（run 50131818163）success，Release `v0.0.13` 四资产齐全，清单、`.sha256`、实际下载 exe 与 GitHub asset digest 四方 SHA-256 一致（`4928aff9…7512`，87,796,224 字节），zip 内 `NestCraft.exe` 与单文件一致，exe VersionInfo 0.0.13，`releases/latest` 指向 v0.0.13；GUI 启动与逐项运行时验收未执行，待用户验收。当前状态：**待用户验收**。

2026-11-25 修复 BUG-001（便携版首次启动迁移 3.5 GB 历史数据被系统判「未响应」）：启动同步段只迁核心数据（含数据库），`chat/<cli>-profiles` 改为后台续传，迁移由「目标目录存在即整目录跳过」改为逐文件合并（缺失补齐、已有不覆盖），并新增 `data/logs/startup.log` 记录耗时。验证：`cargo test --lib` 538 通过 / 0 失败 / 8 忽略（新增 2 项）、`cargo check --all-targets` exit 0；全新目录 + 真实 3.5 GB 源实测窗口 3.8 s 出现且全程响应，详见 [REPORT-BUG-001](docs/Test/REPORT-BUG-001-首启迁移未响应修复验证.md)。**修复仅入源码，便携版 exe 需重新打包后才生效。**
