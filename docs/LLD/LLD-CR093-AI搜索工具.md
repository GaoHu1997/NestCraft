# LLD-CR093：AI 本地与联网搜索工具实现方案

- 关联需求：[CR-093](../PRD/CR-093-AI本地与联网搜索工具.md)；调研 [RESEARCH-009](../调研/RESEARCH-009-AI本地搜索工具与代码检索.md)。拟建 FEAT-027 / STORY-110～113。
- 本次实现范围：4 个内置 AI 工具（fs_grep / fs_glob / web_search / web_fetch）、授权目录与联网后端配置、设置·搜索界面、安全防护。用户 2026-11-25 明确授权开发。

## 1. 现状与复用点

- 工具目录 `src-tauri/src/commands/ai_tools.rs`（`workbench_tools()`，25→29 项）；平台 runtime（`platform_agent.rs`）与 CLI 的 `workbench` MCP 都经 `run_tool` 分发，**实现一次即两端共用**（沿用 CR-086）。
- 路径安全复用 `src-tauri/src/commands/fs.rs` 的 `ensure_under`（canonicalize + 前缀校验）。
- HTTP 底座复用现有 `ureq`（更新/MCP/模型探测/天气/生图均在用），不新增底层 HTTP 依赖。
- 配置存 `setting_default`（scope/key/value）；密钥存 `data_dir/secrets/search.json`（受管密钥文件，不进 setting_default、不进日志）。
- 内置工具注册表 `capabilities.rs` `BUILTIN_TOOLS`（23→27），设置·Tools 按 registry_id 启停。

## 2. 选定方案

### 2.1 本地搜索（fs_grep / fs_glob）——CR-104 会话级授权

- 遍历：`ignore` crate 的 `WalkBuilder`（ripgrep 同源，尊重 .gitignore、默认跳过隐藏/二进制）；`follow_links(false)` 防符号链接逃逸。
- 内容匹配：`regex` crate（大小写可选）；文件名匹配：`globset`。
- **默认范围＝会话绑定项目的根目录**（`project.rootUri` canonical），无需任何前置授权；会话额外目录存在 `setting_default(scope='session:<sessionId>', key='search.extraDirs')`，仅本会话有效。
- **权限档位收紧**：会话 `permissionMode='plan'` 时只保留项目根，额外目录不生效；`default/agent/auto/full` 使用项目根 + 额外目录。档位随 `session.permissionMode` 持久化（CR-104）。
- 越界：`path` 为绝对路径且不在任何可用根内，返回「搜索范围外」错误并指向 AI 侧栏「搜索授权」；相对路径相对项目根解析，`..`/符号链接经 canonicalize + `starts_with` 前缀校验拒绝。
- 结果附带 `searchRoots`（实际搜索根），便于模型与用户核对范围。
- 上限：单文件 ≤ 4 MiB、结果数上限（grep 默认 200/上限 1000；glob 默认 500/上限 5000）、二进制跳过（首 8KB 含 NUL 判定）。

### 2.2 联网搜索（web_search）
- 后端默认 `default`：抓 `html.duckduckgo.com/html/` 解析结果（`result__a`/`result__snippet`），失败回退 Bing（`b_algo`）。
- 可选 `tavily`：POST `{base}/search`（配置地址+密钥）；无密钥或失败 → 回退默认并在结果 `note` 提示。
- 结果结构 `{results:[{title,url,snippet,source}], backend, note, fetchedAt}`；结果标注为外部数据。
- 配置键：`search.web.backend`、`search.web.tavily.baseUrl`、`search.web.timeoutSec`、`search.web.maxResults`、`search.webFetch.enabled`；Tavily 密钥存 `secrets/search.json`（键 `search.tavily`）。

### 2.3 网页抓取（web_fetch）
- `ureq` 抓取（限时、限 8 MiB）；`content-type` 为 html 或正文以 `<` 开头时用 `htmd` 转 Markdown；文本/JSON 直出；其它类型报不支持。
- `maxChars`（默认 20000，上限 200000）截断并标注 `truncated`。

### 2.4 安全
- SSRF：仅 http/https；拒绝 `localhost`/`.local`/`0.0.0.0`/`::1` 及字面 IPv4 私网（127/10/192.168/172.16-31/169.254/0）。**未做 DNS 解析防重绑定**（限制见 §5）。
- 本地路径：只在授权目录内遍历；`path` 子路径 canonicalize 校验；不读应用数据目录（工具默认不指向）。
- 密钥：只写入受管密钥文件；`search_config_get` 只返回 `hasTavilyKey` 布尔，不返回明文；不写日志。

### 2.5 设置界面与入口（CR-104）
- 「设置 · 搜索」页签只保留联网配置：后端（默认/Tavily+地址+密钥）、超时、结果数、web_fetch 开关；删除「本地搜索授权目录」整卡，底部一行说明指向会话授权入口。
- AI 侧栏输入框「+」菜单 →「指令」新增「搜索授权」，打开会话级授权弹窗（`SessionSearchGrant.tsx`）：项目根只读展示、额外目录列表、添加（系统目录选择器）/移除、空态与规划模式提示。
- 工具分组：`builtinToolCategory` 保留 `search` 组，设置·Tools 显示「搜索」分类。
- Tauri 命令：`search_session_scope_get`、`search_session_dirs_add`、`search_session_dirs_remove`、`search_config_get/set`、`chat_session_set_permission`（lib.rs 注册）。

## 3. 变更文件

- 新增：`src-tauri/src/commands/search_tools.rs`（工具+配置+密钥+2 组命令+单测）、`src/modules/settings/SettingsSearch.tsx`、`src/modules/settings/settings-search.css`。
- 修改：`Cargo.toml`（ignore/globset/regex/htmd）、`commands/mod.rs`（声明模块）、`ai_tools.rs`（+4 ToolDef、+4 标签、+4 分发、TOOL_COUNT 25→29、同步测试断言）、`capabilities.rs`（BUILTIN_TOOLS 23→27）、`lib.rs`（注册 4 命令）、`src/api/index.ts`（SearchConfig 与 4 个接口）、`settings/index.tsx`（新增「搜索」页签）、`SettingsTool.tsx` + `capabilityHelpers.ts`（搜索分组）。

### 3.1 CR-104 变更文件

- 新增：`src/modules/chat/SessionSearchGrant.tsx`、`src/modules/chat/session-search-grant.css`。
- 修改：`search_tools.rs`（`search_roots`/`start_under_root`/会话授权命令、规划模式收紧、`searchRoots` 结果）、`ai_tools.rs`（`ToolContext.session_id`、`--session-id`）、`dispatch.rs`（MCP 行传 `--session-id`）、`platform_agent.rs`（平台 ctx 带会话 id）、`db.rs`（`session.permissionMode` + 迁移）、`chat.rs`（列序、`chat_session_set_permission`、发送时持久化档位）、`models.rs`、`lib.rs`（命令注册）、`src/api/index.ts`、`src/modules/settings/SettingsSearch.tsx`（删授权卡片）、`src/modules/chat/ChatPanel.tsx`、`src/modules/chat/Composer.tsx`。

## 4. 验证方法

- Rust：`cargo test --lib`（含 search_tools 的 URL 白名单/解码/去标签/编码/二进制识别单测 + 既有 registry 同步测试）。
- 前端：`npm run build`（`tsc --noEmit` + vite）。
- 手工：默认无 key 的 web_search、配置 Tavily 后优先与回退、web_fetch 转 Markdown、SSRF 拦截、授权目录内 grep/glob、未授权提示、设置页交互。
- 未验证项如实登记（真实联网抓取受反爬/页面结构影响，需实际网络复验）。

## 5. 未决项、假设与限制

- **CR-104 已取代原假设**：授权改为会话级——默认项目根、额外目录按 `session:<id>` 存储，规划模式只保留项目根；原「按项目存储即等价对话时授权」不再成立。
- 会话权限档位目前只在前端显式选择/发送时写入 `session.permissionMode`；平台助理权限（readonly/limited/full）尚未持久化到同一字段，后续统一时需补迁移与 UI 证据。
- SSRF 仅字面主机/私网黑名单，未做 DNS 解析防重绑定；生产如需可加 `resolve` 校验。
- DuckDuckGo/Bing 结果页解析依赖当前 HTML 结构，随站点改版可能失效，需回归；合规上遵守目标站 ToS 与频率限制（限速需在后续加入）。
- 未实测真实 Tavily/DuckDuckGo/Bing 网络请求与真实 Tauri 窗口视觉；本轮以编译与单测为技术验证基线。

### 6.1 变更记录（CR-104）

| 日期 | 变更 |
| --- | --- |
| 2026-11-26 | 本地搜索授权由「按项目白名单」改为「会话默认项目根 + 会话额外目录 + 规划模式收紧」；设置页删除授权卡片；新增 AI 侧栏搜索授权弹窗与 `session.permissionMode` 持久化。 |

<a id="codebase-memory"></a>

## 7. Codebase Memory 通用项目索引提案（待评审）

2026-12-03，按用户明确的使用范围，将 Codebase Memory 定位为编码项目的通用本地能力，覆盖项目对话、开发与纯源码逆向。拟由 FEAT-027 管理共享检索服务，开发运行时和 FEAT-005 各自接入。共享层继承 §2.1 的会话授权，纯源码接入使用专门的读取与证据契约。[LLD-CR032-双向变更与高保真逆向.md](LLD-CR032-双向变更与高保真逆向.md#source-memory-design)

### 7.1 三种使用方式

| 场景 | 给模型什么 | 正文来源和版本 |
| --- | --- | --- |
| 普通项目对话 | 用户问「这个项目在哪处理登录」，按需搜路径、符号和关键词，返回少量相关位置，需要解释时再读取正文并给出文件与行号。闲聊继续直接回答。 | 可信会话绑定的项目工作树。没有绑定项目时不启用项目索引。 |
| 开发 | 定位入口、调用方、类型和相关测试，再打开目标文件。代码变更后按变化更新索引，检查可能受影响的范围。写入、测试及执行沿用开发运行时的授权。 | 当前任务的可信 worktree，包含该范围内允许读取的未提交落盘改动。已知路径可直接读。编辑前重读当前内容并核对文件摘要。仅编辑器内未保存的内容由现有编辑能力显式提供。 |
| 纯源码逆向 | 搜索冻结代中的产品模块和相关符号，分段读取后形成带行证据的候选需求。 | 本次同意后冻结的脱敏快照。索引单独封存，绑定本次 manifest。仅含允许产品源码，隔离实时工作树、测试、文档、历史候选和评价基准。 |

### 7.2 共用机制与使用边界

1. 宿主从可信会话或任务解析项目、规范化根目录、工作树和可读范围，结合现有策略过滤。普通会话索引键含项目、工作树身份及策略版本，逆向索引键含项目、快照与 manifest 摘要。权限或工作树身份改变后重新选代。项目外的临时会话授权仍走现有实时搜索，权限收紧时同时约束命中数、路径、预览和后续读取。
2. SQLite 保存路径、文件版本、哈希、行偏移及更新状态。Tantivy 保存倒排词元和定位字段。初版可定位路径、标识符、关键词及已有可信声明。普通对话与开发从当前文件按需读取，索引只保留派生数据。逆向需要稳定证据，脱敏正文另按快照分块。索引范围是授权源码及其派生定位信息。对话历史、业务文档、长期记忆和运行回执各自沿用原有入口。首次构建逐文件处理，使用有界队列、单批写入与内存上限。索引可跨进程复用，新代按文件哈希增量更新。只在实际查询时将少量命中和正文送到模型，发送仍走现行会话或逆向的内容和供应商授权。
3. 命中返回相对路径、行号、来源版本、覆盖和是否过期。实时模式先核对命中的文件，变化范围用原有搜索补查，捕捉还未进索引的新文件和新匹配。无法可靠确定变化范围、任意正则覆盖不明、索引未就绪或失败时，实时模式回退现有 `fs_grep/fs_glob`，逆向回退同一冻结代的有界扫描。只做了部分搜索就标明实际范围。切分支、切工作树、删除或撤权后拒绝投递旧命中。系统文件通知只作更新提示，按哈希和可信根对账；更新并发受配额限制，使用阶段性发布和旧代回收。
4. 推荐有明确代码检索需求时，先用现有工具立即完成查询，同时在本机排队构建，后续搜索再命中持久索引。首期优先平台项目对话和开发任务，受管 CLI 在验证其可信工具接线后复用。读取缺陷修复可独立交付。冻结逆向接入用相同检索契约及独立代。任意入口均可降级使用既有搜索，不需要等待首次构建。磁盘、并行量及运行时内存分别设限，停用、清理和重建只作用于索引缓存。需新增用户控制入口时先登记并验证 UI 设计。

### 7.3 收益、代价与取舍

| 维度 | 收益 | 代价与处理 |
| --- | --- | --- |
| 查找和上下文 | 中大型仓库里的多轮问答、跨文件开发以及重复查同一模块时，可复用定位结果，减少逐目录扫描、模型工具往返和源码 token。 | 首次索引要扫描，单次查一个已知文件或小仓库可能比现有搜索更慢。首查走现有工具，已知路径直读，索引收益按场景实测。 |
| 资源占用 | 逐文件建索引、按需读取，可以限制应用进程中的源码缓存和传给模型的内容。 | 索引占磁盘，首次构建、切分支和批量改动会使用 CPU、内存和磁盘 I/O。多个 worktree 可能产生重复数据。按范围限制构建并发、容量和旧代保留，分别计量进程私有内存与 OS 文件缓存。 |
| 时效和正确性 | 路径、符号、版本和行号可核对，帮助开发快速回到当前源文件。 | 增量可能滞后，排序也可能漏掉同义词、动态调用和宏生成的关系。命中回源验证，变化范围补扫，关键结论读实际代码。 |
| 权限和维护 | 索引在本机可缓存、清理和重建，三种场景共用检索接口与测试。 | 索引词元和路径也可能含敏感信息，跨项目及跨工作树的代际隔离增加维护成本。按实际读取权限过滤索引、查询和预览，排除敏感区，坏索引回退，回滚只切换索引入口。 |

建议首期采用本地关键词与符号索引，保留直接读取和实时扫描作为基线。向量、跨库图谱与模型摘要需要额外磁盘、计算和更新成本，按后续真实问题的漏检数据决定。GitHub 取舍可回查固定版本源码。[RESEARCH-024-源码读取机制对照与逆向调整方案.md](../调研/RESEARCH-024-源码读取机制对照与逆向调整方案.md#source-memory-research)

### 7.4 上线前的对照

以现有 `fs_grep/fs_glob` 加正文读取为基线，对同一仓库、查询集、权限和结果范围比较小仓库首查、中型与大仓库重复查、代码修改后的下一次查询、切分支和多 worktree。计量首次可用时间、热查 P95、文件到命中的更新延迟、漏检率、正文发送量与模型 token，同时记录私有峰值内存、索引磁盘、冷构建与 I/O。建议热查 P95 相对同结果基线至少降低 30%，作为启用候选阈值。小仓库首查继续即时可用，冷构建不能挡住本轮回答。还需验证同路径两项目、撤权、删除和切工作树时的结果隔离，逆向沿用固定版本 IPC 复验和盲评。上述均待实测。[TEST-CR032-双向变更与逆向保真验证.md](../Test/TEST-CR032-双向变更与逆向保真验证.md#source-memory-validation)



### 7.5 成本实测与采用建议

2026-12-03 使用本仓库 514 份源码测得，重复全仓定位稀有符号的单次本地收益约 0.24 秒，常见词快速达输出上限时收益很小。隔离轻量原型建库约 2.57 秒、磁盘约 25.5 MiB、查询结束时相对实时扫描多约 0.8 MiB 私有内存。建议暂缓随包分发完整 Codebase Memory 和默认建库。若后续项目对话或开发实跑频繁触发全仓扫描，优先评估按项目启用的版本。安装包增量及桌面端到端收益待正式构建核对。详细测量见 [RESEARCH-024-源码读取机制对照与逆向调整方案.md](../调研/RESEARCH-024-源码读取机制对照与逆向调整方案.md#codebase-memory-cost)。
