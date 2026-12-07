# RESEARCH-033：AI 搜索工具完善对照与分期方案

- 日期：2026-12-04；负责人：lead；性质：只读调研与方案建议，**不是需求基线，不构成编码授权**。
- 来源：用户提出「设置中提供了搜索工具给 AI 使用，看是否只能借鉴 dsh-union-search 这个项目，完善一下我们现在的搜索工具」。
- 关联现状：[CR-093](../PRD/CR-093-AI本地与联网搜索工具.md)（已实现待验收）、[CR-104](../PRD/CR-104-本地搜索授权会话化.md)、[LLD-CR093](../LLD/LLD-CR093-AI搜索工具.md)、[RESEARCH-009](RESEARCH-009-AI本地搜索工具与代码检索.md)、[RESEARCH-010](RESEARCH-010-本地搜索工具授权机制对照.md)。
- 方法：只读对照固定提交源码（`dsh-union-search` 0.19.2，`87bf96f6`，MIT）；补充查阅官方文档与公开资料。未运行参考项目、未移植代码、未修改正式源码。

## 1. 结论先行

**不是只能借鉴这一个项目，但它是最贴合的主参考，建议以它为骨架，另外补三类来源。**

| 判断 | 依据 |
| --- | --- |
| 主参考成立 | 同为给 AI 用的搜索工具面，工具契约（`web_search`/`web_fetch`/时间过滤/多源合并）、失败回退、结果清洗这些**核心机制与本项目需求重合度最高**，且 MIT 许可、无运行时依赖可借。 |
| 不能只借它 | 它是 **DSH 插件**，大量代码用于「接管宿主 provider / 写宿主配置 / 兼容多个 DSH 版本代次 / 设置桥鉴权」。本项目是**宿主本身**（Rust/Tauri），这部分整体不适用，照搬会引入无谓复杂度。 |
| 需要补充的来源 | ① **SearXNG**：多引擎结果合并与权重/去重的成熟做法；② **MCP 官方 fetch 与主流抓取实现**：正文提取、字符集、反爬识别；③ **Claude / OpenAI / Tavily / Exa 的公开工具契约**：`sources[]`、`publishedAt`、引用与不可信数据边界的产品化口径。 |
| 关键差距不在「引擎数量」 | 本项目现在只有 2 个免费源 + 1 个可选 Tavily。真正的差距是**没有缓存、没有失败分类与冷却、没有时间过滤、没有多源合并、抓取缺字符集与挑战页识别、结果无结构化的可信度信号**。这些才是「完善」的重点。 |

一句话：**借鉴 dsh-union-search 的「机制」，不借鉴它的「插件外壳」；用 SearXNG 和公开工具契约补齐合并策略与输出契约。**

## 2. 现状核查（本仓库事实）

现有联网搜索实现集中在 `src-tauri/src/commands/search_tools.rs`（965 行，其中联网部分约 300 行）：

| 能力 | 现状 | 位置 |
| --- | --- | --- |
| 引擎 | 仅 DuckDuckGo HTML → Bing 备用；可选 Tavily（REST，需 key） | `search_tools.rs:702-793`、`807-855` |
| 回退 | 只有一条固定链 DDG → Bing；Tavily 失败回退 DDG；无失败分类、无冷却、无重试 | `search_tools.rs:841-847` |
| 结果结构 | `{title,url,snippet,source}`，无 `publishedAt`、无 `seenIn`、无 `provider` | `search_tools.rs:724-729` |
| 时间过滤 | **无** `timeRange` 参数 | `ai_tools.rs:807-820` |
| 多源合并 | **无** | — |
| 缓存 | **无**，同查询重复请求 | — |
| 抓取 | `ureq` + `htmd` 转 Markdown；无字符集探测、无挑战页识别、无相对链接绝对化、无跟踪参数剥离 | `search_tools.rs:857-894` |
| SSRF | 仅字面主机名/私网 IPv4 黑名单，**无 DNS 解析复查、无重定向逐跳复检** | `search_tools.rs:598-630` |
| 不可信数据 | 只在 `web_search` 描述里写「结果标注为外部数据」，返回值本身**没有边界包裹** | `ai_tools.rs:810` |
| 系统提示 | 平台系统提示词未注入当前搜索能力状态 | `platform_agent.rs:124-133` |
| 设置页 | 仅后端（default/tavily）、地址、密钥、超时、结果上限、web_fetch 开关 | `SettingsSearch.tsx:46-65` |
| 工具注册 | `web_search`/`web_fetch` 在 `search` 工具组，默认对 code/work/unbound 项目暴露 | `tool_groups.rs:46`、`capabilities.rs:416-419` |

已有、无需重做的部分：`fs_grep`/`fs_glob` 的会话级授权与路径校验（CR-104）已经比参考项目更严，**不在本次完善范围**。

## 3. 主参考：dsh-union-search 的可借鉴机制

只列对本项目有价值的部分，按「收益 / 成本」排序。

### 3.1 轻量、优先做

| # | 机制 | 具体做法 | 收益 |
| --- | --- | --- | --- |
| 1 | **失败分类 + 冷却表 + 单次重试** | 把失败分为 `quota`/`auth`/`bot-wall`/`transient`/`invalid-response`/`unknown` 六类；额度与鉴权类本进程永久冷却，反爬与 429 冷却 60 秒，瞬时类同引擎重试一次；结果 `note` 说明实际生效引擎与失败原因 | 消除「偶发 5xx 整个搜索直接失败」，且**可解释** |
| 2 | **timeRange 三形态解析** | `day/week/month/year` 固定档；`12h/3d/2mo/1y` 相对值；`YYYY-MM-DD` 绝对日期。非法值退化为无过滤而不报错。粗粒度引擎映射最近档（≤2d→day、≤14d→week、≤90d→month、否则 year） | 纯函数约 50 行，直接补上现缺能力 |
| 3 | **snippet 清洗与安全截断** | 剔除登录/付费墙噪声短语、折叠空白、默认截 300 字符（可按引擎放宽）；按 Unicode 码点截断避免断开代理对 | 防止把「登录后查看」当正文喂给模型 |
| 4 | **结果缓存** | key = query + 结果数 + 时间过滤 + 引擎/配置快照；LRU 50 条；TTL 可配 0–5 分钟；**回退命中的条目 TTL 取 1/5**（首选引擎恢复后最多 1 分钟拿到真实结果）；返回体标注 `cached: true` | 防免费引擎限流、省付费额度；短 TTL 是精髓 |
| 5 | **不可信数据边界** | 结果文本包进 `<untrusted-web-content>…</untrusted-web-content>`，并**先剥掉网页自带的同名标签**防提前闭合；工具自撰的 `note` 明确放在块外 | 提示注入防护的产品化做法，与宿主现有「外部数据」口径一致 |
| 6 | **相关性守卫（简化版）** | 中文取二元组、拉丁取 ≥2 字符词；若一批结果与查询几乎无字面重叠，判为空结果交给下一个引擎 | 防止 Bing 无结果时返回**完全无关的缓存页**（已知真实故障形态） |

### 3.2 中等成本

| # | 机制 | 具体做法 | 收益 / 代价 |
| --- | --- | --- | --- |
| 7 | **多源并发合并（multi）** | 并发 2–3 个已启用引擎；URL 归一化（小写 host、去尾斜杠、保留 query）；重复 URL 合并并记录 `seenIn: string[]`；按「被几个引擎同时命中」降序、再按首次出现序排序；同计费上游去重 | 给模型天然的**交叉验证信号**；代价是成倍消耗额度，须默认关闭、显式调用 |
| 8 | **智能路由** | 按查询文字是否含 CJK 决定首选组：中文 → Bing/百度系；英文 → Bing/Exa/Tavily；带时间过滤时把支持时间的引擎前移 | 规则十几行，避免「中文查询先打英文语义引擎」 |
| 9 | **`fallbackOn` 可配置** | 允许用户配置「哪些失败类才允许换引擎」；密钥错可要求立刻报错而不是静默换源 | 让「静默降级」变成可审计行为 |
| 10 | **平台/垂直搜索（platform_search）** | GitHub / V2EX / B站 / Reddit / HN / StackOverflow / 维基 / npm 走公开 JSON API，无需 key | 对开发场景价值高；代价是每个平台单独维护解析与限流 |

### 3.3 明确不借（插件外壳，本项目不需要）

- **接管宿主 `web.searchProvider` / 写 `cordis.patch.yml`**：本项目自己就是宿主，不存在接管。
- **设置桥 12 条 HTTP 路由 + 回环鉴权**：本项目设置页走 Tauri IPC，已有命令通道。
- **多版本 DSH 兼容分支、ALPN 自建 HTTPS 基元、浏览器 cookie 升级档**：前者无意义；后两者依赖浏览器/CDP，与本项目现有 `ureq` + 侧栏浏览器工具边界冲突，且 cookie 跨站抓取是明确的身份泄漏面。
- **SearXNG 多实例池与健康探测**：本项目不内嵌 Python 服务（CR-093 已排除）。

## 4. 补充参考来源（回答「是否只能借鉴一个」）

| 来源 | 可核验机制 | 本项目取什么 | 许可/边界 |
| --- | --- | --- | --- |
| [SearXNG](https://github.com/searxng/searxng) | 元搜索聚合：多引擎结果按 URL 去重、引擎权重参与排序、`time_range` 仅 `day/month/year` 三档、`format=json` 需实例显式开启 | 结果去重与「共同命中优先」的排序思路；时间档位与粗粒度引擎的降级映射 | AGPL-3.0，**只借机制不内嵌代码** |
| [Perplexica（现仓库名 Vane）](https://github.com/ItzCrazyKns/Vane) | 以 SearXNG 为检索层、再对候选做重排与摘要 | 验证「先宽召回再重排」的分层结构；本项目首版**不做模型重排**，只保留结构位 | MIT（以仓库实际为准） |
| [MCP fetch server](https://github.com/modelcontextprotocol/servers) | 抓取→正文提取；限制协议、大小、重定向 | 正文提取与失败分类的边界口径 | 分目录许可，仅参考 |
| [Claude web_search 工具文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) | 结果含 `url`/`title`/`encrypted_index`，多轮需回传引用索引 | `sources[]` 的字段设计；**不引入**加密索引这类供应商私有字段 | 官方文档，产品契约参考 |
| [Tavily](https://docs.tavily.com/) / [Exa](https://docs.exa.ai/) / [Firecrawl](https://docs.firecrawl.dev/) 官方 API | `results[]` 含 `title/url/content/score/published_date`；Exa 有 `publishedDate`；Firecrawl 支持 `tbs` 时间过滤 | 统一结果契约对齐：`url/title/snippet/publishedAt/provider/score?` | 商业 API，仅按契约对接，不引入 SDK |

**结论**：dsh-union-search 提供的是「一套已经踩过坑的工程实现」，SearXNG 提供「聚合排序的理论与参数口径」，官方 API 提供「结果契约」。三者互补，不存在只能选一个的问题。

## 5. 建议方案（分期，不含编码授权）

### P0：可信度与稳定性（收益最高、风险最低）

1. **引擎抽象**：`trait WebSearchEngine { fn id() -> &str; fn search(...) }`，把 DDG/Bing/Tavily 从 `if backend ==` 改为注册表；新增引擎只加一个实现。
2. **失败分类 + 冷却 + 单次重试**（机制 1）。
3. **结果契约升级**：`{title, url, snippet, publishedAt?, source, provider}`，`snippet` 统一清洗截断（机制 3）。
4. **缓存**（机制 4），默认 TTL 5 分钟、可关。
5. **不可信边界**（机制 5）。
6. **相关性守卫（简化版）**（机制 6），只做「标题/摘要与查询零重叠则判空」。
7. **SSRF 补强**：重定向逐跳复检 + 私网/云元数据地址段补全（`100.64/10`、`fc00::/7`、`fe80::/10`）。

### P1：能力扩展（需要产品决策）

8. **`timeRange` 时间过滤**（机制 2）+ 新工具 `advanced_search`，或在 `web_search` 上加可选参数（**二选一，待确认**）。
9. **`web_fetch` 增强**：字符集探测（Content-Type → BOM → `<meta charset>` → GB18030 映射）、挑战页/空壳页识别、相对链接绝对化、跟踪参数剥离、`selector` 定向抽取（**selector 是否首版做，待确认**）。
10. **`multi_search` 多源合并**（机制 7），默认关闭、显式调用。
11. **设置页重构**：引擎启用开关 + 回退顺序 + 每引擎密钥/地址 + 超时/结果数/缓存 TTL + 「测试全部引擎」按钮。
12. **系统提示注入**：把当前启用的引擎、回退顺序、搜索结果不可信、不要自行改设置写进平台系统提示（机制见 §3.1）。

### P2：场景化（按需）

13. **`platform_search`**（机制 10，GitHub/HN/StackOverflow 优先）。
14. **`video_search`**：Bing Videos + DDG Videos 互回退。
15. **`search_fetch_tool_manual` 类按需说明**：把长规则从每轮 schema 移到按需工具，节省 token。

### 明确不做

- 不内嵌 SearXNG 服务、不做浏览器 cookie 抓取、不做模型重排、不做供应商私有引用索引、不改本地 `fs_grep`/`fs_glob` 授权模型。

## 6. 待用户决策

| # | 决策点 | 建议 |
| --- | --- | --- |
| D1 | 时间过滤做成**新工具 `advanced_search`**，还是 `web_search` 的可选参数？ | 建议后者：工具面更小，模型不易选错 |
| D2 | 首版是否做 `multi_search`？ | 建议做，但默认关闭、仅显式调用；它是「多源验证」的核心价值 |
| D3 | `web_fetch` 是否首版支持 `selector` 定向抽取？ | 建议 P1 后半段做；先做字符集与挑战页识别（影响面更大） |
| D4 | 设置页是否要「测试全部引擎」按钮？ | 建议要，成本低、排障价值高 |
| D5 | 是否引入 `platform_search`？ | 建议 P2，先做 GitHub/HN/StackOverflow 三个开发向平台 |
| D6 | 本轮是否授权正式编码？ | **需用户明确说「授权开发」；仅「完善/优化/继续」不构成编码授权** |

## 7. 证据与限制

- 参考项目为固定提交 `87bf96f65b59d677ca084373356b8375597300db`（0.19.2），MIT；只读源码，未运行、未移植。
- 本仓库现状行号取自当前工作区（`search_tools.rs` 965 行、`ai_tools.rs:807-833`、`SettingsSearch.tsx:46-65`）。
- 未验证：参考项目各引擎在真实网络下的成功率、限流阈值与结果质量；本项目改动后的真实联网效果。这些需实现后按实际网络复验。
- 参考项目的 `src/index.ts` 头部注释自述部分文件为「逐字搬移」，本次对照按最终行为理解，未逐行比对历史版本。
