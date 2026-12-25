# CR-194：搜索接入 Keenable 引擎

- 状态：已确认（2026-12-24 用户「可以，按推荐执行，授权编码」）
- 来源：用户直提诉求——「我想在项目中增加搜索能力，比如 keenable，直接在能力/搜索里面增加还是怎么处理合适。需要ai能够调用他进行搜索」；代理调研后建议把 Keenable 作为新搜索引擎接入现有「能力管理 → 搜索」流水线，用户回复「可以，按推荐执行，授权编码」。
- 关联：[FEAT-027 AI 搜索工具](../Plan/Feature/FEAT-027-AI搜索工具.md)（[STORY-248](../Plan/Story/STORY-248-搜索接入Keenable引擎.md)）；既有基线 [CR-138](CR-138-AI联网搜索工具完善.md)、[CR-164](CR-164-设置能力管理布局统一重设计.md)、[UI-CR164-v4](../UI/文档/UI-CR164-设置能力管理统一重设计.md)、[UI-CR138-v1](../UI/文档/UI-CR138-搜索设置与引擎管理.md)。
- 归属：FEAT-027（一个执行会话一个 Feature）；不改变其它 Feature 的语义。

## 背景与问题

1. 现有 `web_search` / `advanced_search` / `multi_search` 在 `search_web.rs` 中按引擎注册表（`ALL_ENGINES = ["bing", "ddg", "tavily"]`）与设置中的启用顺序回退；「能力管理 → 搜索」是该流水线的唯一配置面。
2. Keenable（keenable.ai）是面向 AI 的独立 Web Search API：`POST https://api.keenable.ai/v1/search`（`X-API-Key` 头）或公共档 `POST https://api.keenable.ai/v1/search/public`（`X-Keenable-Title` 头命名应用）；返回 `results[].{title,url,snippet,published_at,...}`；支持 `max_results`（1–50）、`published_after`（相对 `7d`/`30min` 或日期）、`moderation`（`moderate`/`strict`）；错误有明确状态码（401/402/403/429 等）。
3. 项目内尚无 Keenable 接入；用户希望 AI 能直接调用它搜索。

## 本次范围

- 把 `keenable` 加入联网搜索引擎注册表与回退链：新引擎适配 `engine_keenable`、配置读写的 API 地址与密钥（`search.web.keenable.baseUrl`、本机受管密钥 `search.keenable`）、引擎测试与失败分类沿用既有机制。
- 认证双档：配置了 API Key 走 `POST {base}/v1/search`（`X-API-Key`）；未配置时走公共档 `POST {base}/v1/search/public`（`X-Keenable-Title: NestCraft`）。
- 参数映射：`query`、`count → max_results`（1–50）；`timeRange → published_after`（`day/week/month/year`、`12h/3d/2mo/1y` 换算为 Keenable 相对值，`YYYY-MM-DD` 原样）；`safeSearch=moderate|strict → moderation`（`off` 不传）；`market` 仅对 Bing 生效，对 Keenable 不传且不视为失败。
- AI 工具 schema：`web_search` / `advanced_search` / `multi_search` 的 `engine` 枚举补 `keenable`，描述同步；平台 AI 与 CLI workbench 通道不新增工具名。
- 能力管理 → 搜索页：新增 Keenable 引擎卡（K 徽章、`API Key / 公共档` 徽标、状态区分 `已启用 · 公共档` 与 `已启用`）、配置面板（API 地址 + API Key，公共档提示）。
- 保存配置后清理本进程引擎冷却，使切换 Key/公共档即时生效。
- 文档：PRD、Story AC、LLD、UI 设计更新与验证记录、需求汇总、导航与状态。

## 不做事项

- 不接入 Keenable Fetch（`/v1/fetch`）替代或并入 `web_fetch`，不改变 `web_fetch` 的 SSRF 白名单与正文转换逻辑（后续单独评估）。
- 不接入 Keenable MCP、Monitors、SELECT、Time Machine；不改「能力管理 → MCP」的传输/认证模型。
- 不新增数据库表或迁移；不改本地搜索（`fs_grep`/`fs_glob`）、平台搜索、视频搜索、缓存结构、回退算法与并发测试上限。
- 不改变既有引擎（Bing/DuckDuckGo/Tavily）的请求协议、默认参数与失败分类；不改变已保存配置用户的启用列表。
- 不做真实联网自动化测试、不提交真实密钥、不发布、不替换便携版。

## 业务规则与边界

- 引擎注册表新增 `keenable` 于末位：`ALL_ENGINES = ["bing","ddg","tavily","keenable"]`。从未保存过搜索配置的新配置默认启用全部引擎（Keenable 位于回退链末位）；已保存配置的用户 Keenable 出现在停用区，需在「能力管理 → 搜索」手动启用；启用后可用拖动或 ▲▼ 调整优先级。
- API 地址默认 `https://api.keenable.ai`；尾部 `/` 自动去除；空值回退默认地址；仅 http/https 且经既有 SSRF 地址门校验；不因用户填写地址决定密钥是否外发（密钥只发送到该 API 地址）。
- 密钥只写入本机受管密钥文件（`secrets/search.json` 的 `search.keenable`），界面只显示「已配置 / 未配置」；留空保存不改动；接口返回值、错误信息、日志不含明文密钥。
- 有 Key 时请求头发送 `X-API-Key`；无 Key 时发送 `X-Keenable-Title: NestCraft` 并调用 `/v1/search/public`；两者互斥，不向公共档发送空 Key。
- 失败分类沿用既有 `classify`：HTTP 401/403 → `auth`；HTTP 402 / `insufficient` / `quota` / `balance` → `quota`；HTTP 429 / 5xx / 超时 / 连接失败 → `transient`（同引擎重试一次后冷却 60s）；响应为空或不可解析 → `invalid-response`。错误详情若为 JSON，可附带截断后的 `code`/`message`，不得泄露请求头与密钥。
- 失败自动回退到下一个启用引擎并在 `note` 说明；结果 `source` 标记为 `keenable`；结果文本仍按不可信外部数据包裹。
- 安全搜索：`off` 不发送 `moderation`；`moderate`/`strict` 发送同名参数。
- 时间过滤：`day→1d`、`week→7d`、`month→30d`、`year→365d`、`12h→12h`、`3d→3d`、`2mo→60d`、`1y→365d`、`YYYY-MM-DD` 原样；`12h` 类不足 1 天的换算为整小时（最少 1h）。
- 配置文件保存后清理本进程所有引擎冷却，避免修正 Key 后仍被旧 `auth`/`quota` 永久冷却挡住。
- AI 调用：`web_search`（可传 `engine: "keenable"` 优先使用，失败仍回退）、`advanced_search`、`multi_search`（可传 `engines: ["keenable", ...]` 并发）；是否默认走它由用户在搜索页的启用顺序决定。显式 `engine` 参数沿用既有实现行为（在 `ALL_ENGINES` 内的引擎会移到回退链首位），本次不修改该语义。
- 密钥/地址为严格新增可选字段：旧前端不传 `keenableBaseUrl`/`keenableKey` 时后端保持原值，旧配置数据可直接读取。

## 界面变化

「能力管理 → 搜索」子页（现有 `UI-CR164-v4` 布局内增量，见 [UI-CR194](../UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md)）：
- 引擎回退链新增第 4 张卡：Keenable（K 徽章、`API Key / 公共档` 徽标、说明文案）；停用态、启用未配置 Key 态（`已启用 · 公共档`）、启用已配置 Key 态（`已启用`）、测试成功/失败就近内联结果。
- 配置面板按引擎切换：Tavily 维持原 API 地址 + API Key；Keenable 为 API 地址（默认 `https://api.keenable.ai`）+ API Key（未配置时提示将使用公共档）；说明文字注明公共档按 IP 限流与密钥托管规则。
- 页面其余结构、参数、说明条、停靠底栏、页签计数（`启用数/全部数`）与滚动行为不变。

## 验收标准（详见 Story）

- [STORY-248 AC-STORY-248-01～09](../Plan/Story/STORY-248-搜索接入Keenable引擎.md#验收标准)：注册与回退、认证双档、参数映射、失败回退与测试、AI 工具 schema、配置持久化与冷却清理、搜索页 UI、既有引擎回归、滚动与安全边界。

## 确认记录

- 2026-12-24：用户提出「增加搜索能力，比如 keenable……需要 ai 能够调用」；代理调研后提出推荐方案（在能力管理·搜索中作为新引擎接入；认证双档；首期只接搜索不接 Fetch；默认位置由代理按保守方式确定），用户回复「可以，按推荐执行，授权编码」——授权按推荐执行、补充需求/设计文档并正式编码实现与验证。
- 代理对未明确项的默认取值：提交「默认启用全部引擎、Keenable 排末位；已保存配置用户需手动启用」；不改显式 `engine` 优先级语义；保存配置清理冷却。

## 变更记录

| 日期 | 编号 | 说明 |
| --- | --- | --- |
| 2026-12-24 | CR-194 | 新建：搜索接入 Keenable 引擎（已授权编码）。 |

## 验证结果（2026-12-24，已授权编码并实现 · 隔离验证通过 · 待补验与用户验收）

- 实现：后端 `search_web.rs`（Keenable 适配、双档认证、参数映射、配置与密钥、保存后清理冷却、9 项离线单测）、`search_tools.rs`、`ai_tools.rs`、`capabilities.rs`；前端 `SettingsSearch.tsx`（Keenable 卡/状态/配置面板/保存 ref 修复）、`src/api/index.ts`、`cr164-abilities.css`。设计先行：原型原地升级 `UI-CR164-v5`（[UI-CR194](../UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md)）。
- 验证：设计验证 **49/49**（0 页面异常，9 图）；软件隔离组件验证 **31/31**（真实 `SettingsCenter` + `SettingsSearch` + 真实 CSS，mock IPC，0 页面异常，6 图）；既有共享壳回归 `verify-cr175-software.mjs` **39/39**；`npm run build`（`tsc --noEmit` + `vite build`）exit 0；`cargo check --lib --offline` exit 0；`cargo test --lib --offline --no-run` 测试二进制编译 exit 0。验证中发现并修复缺陷 CR194-V01（停靠底栏保存闭包陈旧导致引擎启停后继续编辑的地址/Key 未提交），修复后复跑通过。
- 未执行：Rust 单测断言运行（本机测试进程 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`，既有环境问题）；真实 Keenable 网络调用（公共档/API Key）、真实密钥文件读写、真实 Tauri/WebView2 桌面与用户验收；未发布、未替换便携版。
- 详细记录：[REPORT-CR194](../Test/REPORT-CR194-搜索接入Keenable验证.md)、[LLD-CR194](../LLD/LLD-CR194-搜索接入Keenable引擎实现方案.md)、[工作包](../LLD/WP-CR194-FEAT027-搜索接入Keenable工作包.md)。
