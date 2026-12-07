# LLD-CR138：AI 联网搜索工具完善实现方案

- 关联需求：[CR-138](../PRD/CR-138-AI联网搜索工具完善.md)；调研 [RESEARCH-033](../调研/RESEARCH-033-AI搜索工具完善对照与分期方案.md)；Story：[STORY-174](../Plan/Story/STORY-174-AI联网搜索与证据获取.md)。
- 设计基准：[UI-CR138-v1](../UI/文档/UI-CR138-搜索设置与引擎管理.md)（9 场景、资源 hash、UI-SCROLL-001 义务）。
- 授权：用户 2026-12-04 明确「授权开发，按照推荐的执行」，范围为 P0+P1+P2 全量。
- 本方案只改动联网搜索与设置页；本地 `fs_grep`/`fs_glob` 及 CR-104 会话授权模型不变。

## 1. 现状与复用点

- 现状：`src-tauri/src/commands/search_tools.rs` 的 `tool_web_search` 仅 DDG→Bing 固定链 + 可选 Tavily；`tool_web_fetch` 为 `ureq` + `htmd`；无缓存、无失败分类、无时间过滤、无多源合并。
- 复用：`ureq`（HTTP 底座）、`htmd`（HTML→Markdown）、`encoding_rs`（字符集）、`regex`、`serde_json`；`setting_get/setting_set`、`read_secrets/write_secrets`、`data_root`、`url_allowed`。
- 注册：工具定义在 `ai_tools.rs` `workbench_tools()`，分发在 `run_tool`；能力注册表 `capabilities.rs`；工具分组 `tool_groups.rs`；Tauri 命令在 `lib.rs`。

## 2. 选定方案

### 2.1 新增模块 `search_web.rs`

把联网搜索的核心机制独立成模块，`search_tools.rs` 只保留工具入口与配置命令委托。模块内容：

1. **引擎注册表**：`bing`、`ddg`、`tavily` 三个内置引擎实现统一的 `fn(query, count, timeout, time_range, cfg) -> Result<Vec<Value>, EngineError>`；`EngineError { class: FailureClass, message: String }`。启用列表与回退顺序由设置读取（`search.web.engines`，JSON 数组）。
2. **失败分类与冷却**：`FailureClass = Quota | Auth | BotWall | Transient | InvalidResponse | Unknown`；进程级 `static Mutex<HashMap<String, u64>>` 记录 `expires_at_ms`（`u64::MAX` 表示本会话永久）；quota/auth 永久，bot-wall 与 429 冷却 60s，transient 同引擎重试一次。
3. **结果缓存**：`static Mutex<VecDeque<CacheEntry>>` 容量 50，key = `query\0count\0timeRange\0engines\0fallback`；TTL 由设置 `search.web.cacheTtlMin`（0–5，0 关闭）；**回退命中条目 TTL = 配置/5（下限 1 分钟按整秒）**；命中标注 `cached: true`。
4. **时间过滤**：`parse_time_range` 支持 `day/week/month/year`、`12h/3d/2mo/1y`、`YYYY-MM-DD`；粗粒度引擎映射最近档。
5. **snippet 清洗与安全截断**：剔除登录/付费墙噪声短语、折叠空白、按字符（非字节）截断，默认 300。
6. **相关性守卫（简化）**：中文二元组、拉丁 ≥2 字符词；命中率过低判空，交给下一个引擎。
7. **不可信边界**：`wrap_untrusted(text)` 包 `<untrusted-web-content>` 并剥离网页自带同名标签；`note` 放边界外。
8. **多源合并 `multi_search`**：并发（`std::thread::scope`）2–3 个引擎；URL 归一化去重；记录 `seenIn`；按佐证数降序、首次出现序排序；全失败报可读错误。
9. **抓取增强 `web_fetch`**：字符集探测（Content-Type → BOM → `<meta charset>` → GB18030 映射）；挑战页/空壳页识别；相对链接绝对化；跟踪参数剥离；内容类型分派（HTML→Markdown，JSON/文本/RSS 原样）。
10. **平台搜索 `platform_search`**：GitHub / Hacker News / Stack Overflow 走公开 JSON API，返回统一 `{sources:[{url,title,snippet}]}`；上游失败返回可读错误，不以其它来源冒充。
11. **视频搜索 `video_search`**：Bing Videos + DuckDuckGo Videos 互回退。

### 2.2 SSRF 补强

在现有 `url_allowed` 基础上：补 `100.64.0.0/10`、IPv6 ULA `fc00::/7`、`fe80::/10`、云元数据 `169.254.169.254`；抓取时关闭 `ureq` 自动重定向，改为手动逐跳复检地址（≤5 跳）。

### 2.3 设置存储新增键（`setting_default` scope=`global`）

| 键 | 含义 | 默认 |
| --- | --- | --- |
| `search.web.engines` | 启用引擎与顺序（JSON 数组） | `["bing","ddg","tavily"]` |
| `search.web.cacheTtlMin` | 缓存 TTL 分钟 | `5` |
| `search.web.safeSearch` | 安全搜索 off/moderate/strict | `off` |
| `search.web.bingMarket` | Bing 市场 | `zh-CN` |

密钥仍只写 `secrets/search.json`（`search.tavily` 等按引擎 id 存），`search_config_get` 只返回 `hasKey` 布尔。

### 2.4 设置页实现（按 UI-CR138-v1）

重写 `SettingsSearch.tsx`：引擎列表（徽章/开关/▲▼/测试/展开配置）、全局参数、引擎测试结果卡、说明卡、底部保存/还原。复用 `usePointerSort`（拖动）+ 键盘排序；复用 `SettingsSwitch`；滚动容器沿用 `set-scroll`（UI-SCROLL-001 由 `src/components/scrollbar.ts` 全局机制承担）。

新增 Tauri 命令：`search_config_get`/`set` 扩展为含 engines/cacheTtl/safeSearch/bingMarket；新增 `search_engine_test(engine)` 测试单个引擎。

### 2.5 系统提示注入

`platform_agent.rs` 的 `PLATFORM_SYSTEM_PROMPT` 追加一段动态搜索能力说明（当前启用引擎、回退顺序、搜索结果不可信、勿自行改设置）。为不改动态注入结构，先以静态说明补充，并注明当前引擎由设置决定。

## 3. 变更文件

- 新增：`src-tauri/src/commands/search_web.rs`（核心机制 + 平台/视频/多源 + 单测）。
- 修改：`search_tools.rs`（委托 `web_search`/`web_fetch`，新增 advanced/multi/platform/video 入口，扩展配置命令）、`ai_tools.rs`（+4 ToolDef + 标签 + 分发）、`capabilities.rs`（+4 能力）、`tool_groups.rs`（search 组加工具）、`commands/mod.rs`（声明模块）、`lib.rs`（注册命令）、`platform_agent.rs`（提示）、`src/api/index.ts`（SearchConfig 扩展 + 引擎测试接口）、`SettingsSearch.tsx` + `settings-search.css`。
- 文档：`docs/需求汇总.md`、`FEAT-027`、`docs/README.md`、`Test/REPORT-CR138-*`。

## 4. 验证

- Rust 单测：时间过滤解析、失败分类、URL 归一化、snippet 截断、SSRF 补强、平台 URL 构造（不联网）。
- `cargo check`/`cargo test --lib`（受本机环境影响时如实记录）。
- `npm run build`（前端类型与构建）。
- 真实联网：引擎、时间过滤、多源、平台、视频、抓取（受网络影响，逐项标注）。
- 视觉：设置页按 UI-CR138 逐场景对照；UI-SCROLL-001 动态证据（浏览器不可用时如实标注未验证）。

## 5. 未决与风险

- ureq 同步阻塞；多源并发用 `std::thread::scope`，注意每个引擎独立 `Agent` 与超时。
- 真实引擎解析结构随上游变化，解析失败归 `InvalidResponse` 并回退。
- 平台搜索部分接口有限流/需 UA，失败不伪造结果。
