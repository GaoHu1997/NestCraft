# LLD-CR194：搜索接入 Keenable 引擎实现方案

- 关联需求：[CR-194](../PRD/CR-194-搜索接入Keenable引擎.md)｜[STORY-248](../Plan/Story/STORY-248-搜索接入Keenable引擎.md)（AC-01～09）｜工作包：[WP-CR194](../LLD/WP-CR194-FEAT027-搜索接入Keenable工作包.md)
- 设计基准：[UI-CR194](../UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md)（继承 [UI-CR164-v4](UI-CR164-设置能力管理统一重设计.md) 搜索子页）
- 归属：FEAT-027 AI 搜索工具（不跨 Feature）。

## 1. 当前实现与复用点

| 位置 | 现状 | 本次复用/改动 |
| --- | --- | --- |
| `src-tauri/src/commands/search_web.rs` | `ALL_ENGINES = ["bing","ddg","tavily"]`；`EngineCfg` 携带 timeout/market/tavily 地址与密钥；`run_engine` 分派引擎；`run_search` 回退/冷却/缓存/note；`run_multi` 并发合并；`test_engine` 单引擎测试；`config_snapshot/config_save` 读写设置与 `secrets/search.json` | 追加 `keenable` 引擎、请求构造、响应解析、配置字段与密钥读写、保存后清理冷却 |
| `src-tauri/src/commands/search_tools.rs` | `search_config_get/set` 命令，`search_config_set` 显式参数转发 | 新增两个可选参数并转发 |
| `src-tauri/src/commands/ai_tools.rs` | `web_search`/`advanced_search`/`multi_search` 的 `engine(s)` 枚举为 `["bing","ddg","tavily"]` | 枚举补 `keenable`，更新描述 |
| `src-tauri/src/commands/capabilities.rs` | `web.search` 描述「默认免 key 抓取，可配 Tavily」 | 文案同步 |
| `src/modules/settings/SettingsSearch.tsx` | 三引擎卡、Tavily 专属配置面板、状态/脏检查/保存 | 新增 Keenable 元数据、状态、配置面板、脏检查与保存字段 |
| `src/api/index.ts` | `SearchConfig`、`searchConfigSet` 入参 | 新增 Keenable 字段 |
| `src/modules/settings/cr164-abilities.css` | `.eng-emblem.{bing,ddg,tavily}` 浅/深色 | 追加 `.eng-emblem.keenable` |
| `docs/UI/abilities-cr164/` | UI-CR164-v4 原型 | 原地升级 v5（搜索页新增 Keenable 卡与配置面板及场景） |

既有的失败分类（`classify`）、冷却表、LRU 缓存、`looks_relevant` 相关性守卫、`wrap_untrusted` 不可信边界、`result_json` 清洗与 2 路测试并发许可均直接复用，不改语义。

## 2. 选定方案

### 2.1 引擎注册与回退

- `ALL_ENGINES` 改为 `["bing", "ddg", "tavily", "keenable"]`。
- `read_config` / 回退链顺序逻辑不变：`engines` 设置缺失时回退为 `ALL_ENGINES`（新配置默认四引擎，Keenable 末位）；已保存配置保留原列表，Keenable 在 UI 停用区出现。
- `run_engine` 增加 `"keenable"` 分支；`run_search` 的失败重试/冷却/回退/缓存/`source` 标记/`note` 文案全部沿用既有循环（无需为 Keenable 特判）。成功结果 `provider` 为 `keenable`、每条 `source="keenable"`；`note` 中回退以既有「首选 X 不可用，已改用 keenable」表达。
- `run_multi` 的 `engines` 参数校验与默认取前 3 个启用引擎沿用现状（使用既有代码 `enabled.iter().take(3)`，Keenable 需在前 3 个启用引擎或被显式传入）。

### 2.2 Keenable 请求构造（纯函数，可离线单测）

```text
keenable_request(base, key, query, count, tr, safe) -> (url, body, headers)
```

- 地址：`base.trim().trim_end_matches('/')`，空值回退 `https://api.keenable.ai`（`KEENABLE_DEFAULT_BASE`）。
  - 有 Key（`key.trim()` 非空）：`{base}/v1/search`
  - 无 Key：`{base}/v1/search/public`
- 头：
  - 恒有 `Accept: application/json`（`User-Agent`/`Content-Type` 由 HTTP 基元设置）；
  - 有 Key：`X-API-Key: {key}`；无 Key：`X-Keenable-Title: NestCraft`（应用标识，纯 ASCII）。两者互斥。
- 体（JSON）：
  - `query`：原始查询；
  - `max_results`：`count.clamp(1, 50)`；
  - `published_after`：由 `TimeRange` 映射，见 §2.3；
  - `moderation`：仅当 `safeSearch` 为 `moderate` 或 `strict` 时发送同名值；`off` 不发送。
  - 不发送 `market`、`mode`、`objective`、`session_id` 等额外参数（`market` 仅 Bing 使用）。
- 不发送空 `X-API-Key`；不把密钥写入 URL、日志或错误文本。

### 2.3 时间过滤映射

| 输入 `timeRange` | `TimeRange` | 发送 `published_after` |
| --- | --- | --- |
| `day` | days=1 | `1d` |
| `week` | days=7 | `7d` |
| `month` | days=30 | `30d` |
| `year` | days=365 | `365d` |
| `12h` | days=0.5 | `12h`（不足 1 天按整小时，向下取整后至少 1h） |
| `3d` / `2w` | days=3 / 14 | `3d` / `14d` |
| `2mo` / `1y` | days=60 / 365 | `60d` / `365d` |
| `YYYY-MM-DD` | after=日期 | 原样 `YYYY-MM-DD` |
| 非法/空 | None | 不发送 |

Keenable 原生支持相对值（`min/h/d/w/mo/y`）与日期，故不做档位降级。

### 2.4 响应解析与错误处理

- 解析纯函数 `parse_keenable_results(value, count) -> Vec<Value>`：
  - 取 `results` 数组，最多 `count` 条；每条取 `title`、`url`、`snippet`、`published_at`，写入既有 `result_json(title, url, snippet, published)`（标题/摘要去标签、清洗、截断 300，`publishedAt` 保留长度 ≥10 的日期）；
  - `url` 为空或去空白后为空的条目丢弃；结果为空时由调用方按 `InvalidResponse` 返回「Keenable 未返回可解析结果」。
- HTTP 层 `post_json_with_headers(url, body, headers, timeout)`：
  - 先过 `url_allowed_strong`（仅 http/https，拒绝 localhost/私网/链路本地/CGNAT 等）；
  - 失败分支：`Status(code, resp)` 读取最多 4 KiB 错误体，经 `decode_body` 解码；若为 JSON 提取 `error.code/error.message` 或 `code/message/detail` 并截断 160 字符，拼为 `HTTP {code} {detail}`；网络错误为 `请求失败：{e}`；成功但非 JSON 为 `响应无效：{e}`。
  - 错误文本不包含请求头，不包含密钥。
- 失败分类沿用 `classify`：`HTTP 401/403`→`Auth`；`HTTP 402`/`insufficient`/`quota`/`balance`/`payment`→`Quota`；`429`/`rate limit`/`timeout`/`HTTP 5xx`/`connection`/`network`→`Transient`（同引擎重试一次后冷却 60s），`Auth`/`Quota` 进程冷却；未知/无效响应按既有规则。
- 引擎测试：`reserve_engine_test` 的 `ALL_ENGINES` 校验自动接受 `keenable`；`test_engine` 的 `EngineCfg` 读取 `safeSearch`、Keenable 地址与密钥，未配置 Key 时走公共档真实测试，不再出现「未配置则跳过」。

### 2.5 配置持久化

| 项 | 键 / 位置 | 说明 |
| --- | --- | --- |
| 启用引擎与顺序 | `setting_default` scope=global `search.web.engines` | 既有，不改结构；新增值 `keenable` 通过 `ALL_ENGINES` 过滤 |
| Keenable API 地址 | `setting_default` scope=global `search.web.keenable.baseUrl` | 新增；空值不写入，读取默认 `https://api.keenable.ai` |
| Keenable API Key | `secrets/search.json` 键 `search.keenable` | 新增；沿用 `read_secrets`/`write_secrets` 与文件权限；`None` 保持、空串清除、非空 trim 后写入 |
| 快照 | `search_config_get` | 新增 `keenableBase`（字符串）与 `hasKeenableKey`（布尔），不返回明文；`allEngines` 自动含 `keenable` |
| 保存 | `search_config_set` | 新增可选参数 `keenableBaseUrl`、`keenableKey`（Tauri 从 JS `keenableBaseUrl`/`keenableKey` 映射）；旧的调用不传时保持原值 |

- `config_save` 末尾调用 `clear_all_cooldowns()` 清空本进程冷却表：改动引擎顺序、密钥或公共档后即刻生效；不改冷却时长规则。
- 数据库表结构不适用：无新增表/列/迁移，沿用既有 key-value 设置与受管密钥文件。

### 2.6 AI 工具面

- `ai_tools.rs`：`web_search.engine.enum`、`advanced_search.engine.enum`、`multi_search.engines.items.enum` 增加 `"keenable"`；`web_search` 描述列出 Bing/DuckDuckGo/Tavily/Keenable 并说明回退与不可信数据边界。
- `capabilities.rs`：`web.search` 初始描述改为「AI 联网搜索（默认免 Key 抓取，可配 Tavily / Keenable）」；已初始化数据库中既有描述是否更新依赖既有能力种子逻辑，本次不新增迁移（工具名、权限与开关语义不变）。
- 平台系统提示仍由「设置 · 搜索」决定启用引擎，不硬编码引擎清单；不新增工具名、不改 `tool_groups`/`platform_policy`。

### 2.7 前端实现（SettingsSearch.tsx）

- `ENGINE_META.keenable = { name: "Keenable", free: false, publicTier: true, code: "K", desc: "AI 原生独立搜索索引；未配置 API Key 时走公共档（按 IP 限流），配置后额度更高。" }`。
- 新增状态 `keenableBase`（默认 `https://api.keenable.ai`）、`hasKeenableKey`、`keenableKey`；`SavedSnapshot` 同步新增；`load()` 回填并清空草稿密钥；`dirty` 纳入 `keenableBase` 与 `Boolean(keenableKey.trim())`；`save()` 提交 `keenableBaseUrl`/`keenableKey`（仅非空提交密钥）并重载。
- 引擎卡状态：
  - 徽标：`API Key / 公共档`（`cap-pill warn`）；免费引擎仍 `免费`，Tavily 仍 `API Key`。
  - 状态：停用→`已停用`（muted）；启用且无 Key→`已启用 · 公共档`（blue）；启用且有 Key→`已启用`（ok，测试失败为 `上次测试失败` bad）；Tavily 无 Key 保持 `未配置，将跳过`（warn）。
- 配置面板按 `id` 分支：Tavily 保持既有节点与文案；Keenable 渲染 `keenable-base-input`（`.cap-input mono`）与 `keenable-key-input`（password，`autoComplete="off"`），标签/aria 为 `Keenable API 地址`、`Keenable API Key`；未配置时 field-hint「未配置（将使用公共档）」、占位「填写 Keenable API Key（可留空使用公共档）」，已配置时「已配置」/「已配置（留空保持不变）」；说明为公共档限流与密钥托管、留空不改动。
- `src/api/index.ts`：`SearchConfig` 增加 `keenableBase: string; hasKeenableKey: boolean;`；`searchConfigSet` 入参增加 `keenableBaseUrl?: string; keenableKey?: string;` 并映射为 `null` 默认值。
- `cr164-abilities.css` 追加 `.set-modal .eng-emblem.keenable` 浅/深色规则（与设计稿同值）。
- 滚动：不新增滚动容器、不改 `overflow` 或轨道宽度；沿用共享 `installScrollbarReveal()`（700ms）；展开配置面板后正文溢出仍由 `.cap-scroll` 原生滚动与按需显隐承担。

## 3. 变更文件

- 后端：`src-tauri/src/commands/search_web.rs`、`src-tauri/src/commands/search_tools.rs`、`src-tauri/src/commands/ai_tools.rs`、`src-tauri/src/commands/capabilities.rs`。
- 前端：`src/modules/settings/SettingsSearch.tsx`、`src/api/index.ts`、`src/modules/settings/cr164-abilities.css`。
- 设计：`docs/UI/abilities-cr164/index.html`、`abilities.js`、`abilities.css`；`docs/UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md`、`docs/UI/文档/设计资源索引.html`、（说明）`docs/UI/仿真原型UI.html` 入口不变。
- 文档：`docs/PRD/CR-194-*.md`、`docs/Plan/Story/STORY-248-*.md`、`docs/Plan/Feature/FEAT-027-*.md`、本 LLD、工作包、`docs/需求汇总.md`、`docs/README.md`、验证报告。
- 验证：`scripts/verify-cr194-design.mjs`、`scripts/verify-cr194-software.mjs`、`scripts/cr194-search-harness.tsx`（如需）、测试夹具与截图目录 `docs/Test/screenshots/cr194-design/`、`docs/Test/screenshots/cr194-software/`。

## 4. 验证方案

1. 设计验证（先于编码落地并在软件实现前执行）：无头 Edge 打开唯一入口 `仿真原型UI.html?design=abilities-cr164&scene=...`，断言 4 引擎卡、Keenable 徽标/状态/配置面板/测试就近结果、公共档与已配置 Key 两态、停用态、深色、390px 窄屏、UI-SCROLL-001 700ms（滚动显现→停止隐藏、嵌套隔离）与输入焦点/选区；保存截图与 JSON 结果。
2. Rust 离线单测（不联网）：`keenable_request` 的地址/头/体/时间映射/安全过滤各分支；`parse_keenable_results`；`keenable_endpoint` 规范化；`classify` 的 Keenable 错误样例；`clear_all_cooldowns`；`ALL_ENGINES` 顺序与 `reserve_engine_test("keenable")`。运行结果如实记录（若本机测试二进制 0xC0000139 阻断则只记录编译通过）。
3. 前端：`npm run build`（`tsc --noEmit` + `vite build`）；隔离组件验证 `verify-cr194-software.mjs`（esbuild 打包真实 `SettingsSearch` + `installScrollbarReveal`，mock IPC 返回含 Keenable 的配置）：卡片/徽标/状态三态、配置面板、dirty、保存 payload、测试调用 `search_engine_test`、Tavily 与全局参数回归、浅/深色、390px、UI-SCROLL-001 动态、输入节点/焦点/选区保持；成对截图与设计稿对照。
4. 既有回归：`verify-cr164-software.mjs` 等旧脚本按其历史夹具继续运行并如实记录结果（旧原型脚本对 v4 引擎数量的断言属于历史版本的硬断言，按规则保留不伪装通过）。
5. 未验证边界：真实 Keenable 网络（公共档与 Key）、真实 Tauri/WebView2、用户验收、发布。

## 5. 未决项、假设与风险

- 假设：Keenable 错误响应为 JSON（`error.code/message` 或 `code/message`）；解析为容错实现，无法解析时只保留 `HTTP {code}`。
- 假设：`X-API-Key` 与 `X-Keenable-Title` 为 Keenable 文档公开的请求头与格式（docs.keenable.ai 快速开始与 MCP 文档）。
- 风险：公共档按 IP 共享限流，受限时按 `transient` 冷却 60s 并回退到下一引擎；用户可在搜索页查看失败分类并配置 Key。
- 风险：显式 `engine: "keenable"` 在引擎未启用时仍会被移到回退链首位（既有实现行为），本次不改变；仅记录于 PRD/LLD。
- 风险：Rust 单测受本机测试二进制环境限制未执行时，以静态断言 + 编译 + 隔离前端验证为准，并在报告如实登记。
- 变更记录：2026-12-24 初稿（授权后、设计更新前）。

## 6. 实现与验证记录（2026-12-24）

- 已按本方案实现并回写：`search_web.rs`（`ALL_ENGINES` 末位追加 `keenable`；`keenable_endpoint`/`keenable_published_after`/`keenable_request`/`parse_keenable_results`/`engine_keenable`/`post_json_with_headers`/`error_detail`/`clear_all_cooldowns`；`read_config`/`engine_cfg`/`run_search`/`run_multi`/`test_engine`/`config_save` 读写 Keenable 地址与密钥）、`search_tools.rs`（`search_config_set` 新增两参数）、`ai_tools.rs`（三处 `engine(s)` 枚举 + 描述）、`capabilities.rs`（文案）、`SettingsSearch.tsx`、`src/api/index.ts`、`cr164-abilities.css`。
- 实现偏差与补充：`test_engine` 同步读取 `safeSearch` 与 Keenable 配置；`config_save` 末尾清理本进程冷却表；`error_detail` 以 `error.code/message`、`code/message`、`detail` 容错提取；前端保存改为 `saveRef` 取最新闭包（修复验证发现的 CR194-V01）。
- 验证结果：设计 49/49、软件组件 31/31、`verify-cr175-software.mjs` 39/39、`npm run build` exit 0、`cargo check --lib --offline` exit 0、`cargo test --lib --offline --no-run` exit 0；Rust 单测断言运行因本机测试进程 `0xC0000139` 未执行；真实网络/桌面/用户验收未完成。完整记录见 [REPORT-CR194](../Test/REPORT-CR194-搜索接入Keenable验证.md)。
