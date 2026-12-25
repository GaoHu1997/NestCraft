---
id: STORY-248
type: story
parent: FEAT-027
title: "搜索接入 Keenable 引擎"
status: 待验收
---

# STORY-248：搜索接入 Keenable 引擎

- 类型：既有能力细化（新增搜索引擎）；所属 [FEAT-027](../Feature/FEAT-027-AI搜索工具.md)。
- projectId=`D:\github\AI_Delelovelop`，featureId=FEAT-027；负责人：搜索接入执行代理；优先级：高；状态：待验收（隔离验证通过；Rust 运行时单测受本机 `0xC0000139` 阻断、真实网络/桌面未验证，未用户验收）。
- 来源与确认依据：2026-12-24 用户「我想在项目中增加搜索能力，比如 keenable……需要ai能够调用他进行搜索」→ 代理推荐方案 → 用户「可以，按推荐执行，授权编码」。
- 目标：让 AI 的联网搜索工具能够按用户启用顺序使用 Keenable 引擎搜索；用户在「能力管理 → 搜索」中启用、排序、配置 API Key 或直接使用公共档并测试。
- 本次包含 / 不包含：见 [CR-194](../../PRD/CR-194-搜索接入Keenable引擎.md)（不包含 Keenable Fetch、MCP、Monitors、数据库结构与既有引擎协议变更）。
- 方案：[LLD-CR194](../../LLD/LLD-CR194-搜索接入Keenable引擎实现方案.md)；[工作包](../../LLD/WP-CR194-FEAT027-搜索接入Keenable工作包.md)；UI：[UI-CR194](../../UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md)。

## 验收标准

| 编号 | 可观察标准 | 当前结果 |
| --- | --- | --- |
| AC-STORY-248-01 | 引擎注册表 `ALL_ENGINES` 含 `keenable` 且位于末位；未保存过搜索配置时默认启用全部 4 个引擎（回退链 Keenable 末位）；已保存配置保留原启用列表，Keenable 出现在停用区；`web_search`/`advanced_search`/`multi_search` 在 Keenable 启用且前序引擎不可用时按回退链返回 `provider="keenable"` 且每条结果 `source="keenable"` | 部分通过：隔离 UI 验证默认顺序 `bing→ddg→tavily(停用)→keenable(停用)`、启用后 `#3`/`3/4`；`ALL_ENGINES` 单测已编译未运行；真实回退运行时未执行 |
| AC-STORY-248-02 | 配置了 API Key 时向 `POST {base}/v1/search` 发送 `X-API-Key` 且不发送 `X-Keenable-Title`；未配置 Key 时向 `POST {base}/v1/search/public` 发送 `X-Keenable-Title: NestCraft` 且不发送 `X-API-Key`；API 地址默认 `https://api.keenable.ai`、尾部斜杠被规范化、非法地址被既有地址门拒绝 | 未验证（断言未运行）：`keenable_request`/`keenable_endpoint` 单测已编写并编译；代码审查覆盖 |
| AC-STORY-248-03 | 参数映射：`count` 夹取 1–50 写入 `max_results`；`timeRange` 的 `day/week/month/year/12h/3d/2mo/1y` 与 `YYYY-MM-DD` 分别映射为 `1d/7d/30d/365d/12h/3d/60d/365d` 与日期原样写入 `published_after`；`safeSearch` 为 `off` 时不发送 `moderation`，为 `moderate`/`strict` 时发送同值；`market` 不发送 | 未验证（断言未运行）：时间映射与 moderation 单测已编写并编译；代码审查覆盖 |
| AC-STORY-248-04 | Keenable 响应按 `title/url/snippet/published_at` 映射为统一结果（`publishedAt`、标题与摘要清洗截断、丢弃空 URL、按 count 截断）；空结果/不可解析 → `invalid-response`；HTTP 401/403 → `auth`、402/`insufficient_credits` → `quota`、429/5xx/连接失败 → `transient`（重试一次后冷却 60s），错误详情不包含密钥；引擎测试在未配置 Key 时不再跳过，测试失败/成功/耗时/条数按真实结果返回 | 未验证（断言未运行）：结果解析/错误分类/错误详情提取单测已编写并编译；真实网络未调用 |
| AC-STORY-248-05 | AI 工具 `web_search`、`advanced_search`、`multi_search` 的 `engine`（或 `engines` 项）枚举包含 `keenable`，描述与能力注册表文案更新；`multi_search` 可并发查询含 Keenable 的启用引擎并合并去重；AI 不需要新工具名即可调用 | 编译通过（`cargo check --lib --offline` exit 0）；AI 运行时调用未验证 |
| AC-STORY-248-06 | `search_config_get` 返回 `keenableBase`、`hasKeenableKey`、`allEngines` 含 `keenable`；`search_config_set` 接受 `keenableBaseUrl`/`keenableKey`：留空不改、空串清除、非空写入本机受管密钥文件 `search.keenable`，快照只回布尔状态不回显明文；保存配置后本进程引擎冷却被清理（修正 Key 即时生效）；未传新字段时保持原值 | 前端通过（V6 载荷与状态断言）；后端单测 `config_save_clears_engine_cooldowns` 已编译未运行，真实密钥文件读写未执行；修复缺陷 CR194-V01（底栏保存闭包陈旧） |
| AC-STORY-248-07 | 「能力管理 → 搜索」显示 4 张引擎卡（Bing/DuckDuckGo/Tavily/Keenable）：Keenable 有 K 徽章与 `API Key / 公共档` 徽标；启用未配置 Key 显示蓝色状态 `已启用 · 公共档`，已配置 Key 显示 `已启用`，停用显示 `已停用`；配置面板提供 `Keenable API 地址`（默认 `https://api.keenable.ai`）与 `Keenable API Key`（密码框、已配置占位「已配置（留空保持不变）」、未配置提示公共档），保存提交 `keenableBaseUrl`/`keenableKey`，脏状态含新字段；`tavily` 配置面板与其余页面不变 | 通过（隔离范围）：设计 49/49 + 软件组件 31/31 + 成对截图目视；真实桌面未执行 |
| AC-STORY-248-08 | 既有引擎回归：Bing/DuckDuckGo/Tavily 的请求、状态文案（Tavily 未配置 Key 仍为「未配置，将跳过」）、测试跳过与排序、全局参数、保存/还原、2 路并发上限、就近内联结果保持；`web_fetch` 行为不变 | 通过（隔离范围）：`verify-cr175-software.mjs` 39/39（旧 3 引擎夹具）+ CR-194 软件脚本 Tavily 回归；Rust 既有单测未运行 |
| AC-STORY-248-09 | UI-SCROLL-001（UI-CR049-v1，700ms）：本次不新增滚动容器，`.cap-scroll`/`.set-nav-list` 原有按需显隐保持；配置面板展开后正文溢出时仍仅在实际滚动时显示滑块、停止 700ms 隐藏；密钥/地址输入不丢焦点与选区；浅/深色与 390px 窄屏无横向溢出 | 通过（隔离范围）：设计动态 + 软件动态探针（初始隐藏→滚动显现→连续保持→停止隐藏、焦点/选区保持）；真实桌面未复测 |

## 验收与证据边界

- 设计稿为预期基准（`docs/UI/abilities-cr164/`，经唯一入口 `仿真原型UI.html?design=abilities-cr164`）；软件截图是实现证据，二者分开存放。
- 本机 Rust 单测二进制若受既有 `0xC0000139` 阻断，只记录「编译通过、运行未执行」，不得写成测试通过。
- 未执行真实 Keenable 网络调用（无真实密钥、验证不联网）；公共档/API Key 的真实配额与延迟、真实 Tauri/WebView2 桌面、用户验收均保持未验证。
- 验证记录与结果见 [REPORT-CR194](../Test/REPORT-CR194-搜索接入Keenable验证.md)。
