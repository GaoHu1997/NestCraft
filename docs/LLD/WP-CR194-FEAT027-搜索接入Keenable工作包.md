# WP-CR194-FEAT027：搜索接入 Keenable 引擎工作包

- 工作包编号：WP-CR194-FEAT027-V1
- projectId：`D:\github\AI_Delelovelop`
- featureId：**FEAT-027**（EPIC-006 → FEAT-027 → STORY-248）
- 本次 Story / AC：STORY-248 AC-STORY-248-01～09
- 任务类型：既有能力细化（新增搜索引擎 + 设置页增量）
- 工作层级：正式需求/设计/编码实现与验证（2026-12-24 用户「可以，按推荐执行，授权编码」）
- 状态：**实现完成（2026-12-24），隔离验证通过（设计 49/49、软件 31/31、旧壳回归 39/39、前端构建与 `cargo check`/测试编译 exit 0）；Rust 运行时单测受本机 `0xC0000139` 阻断未执行，真实 Keenable 网络/桌面与用户验收未完成，待验收（未发布）**

## 1. 授权与边界

- 授权依据：2026-12-24 用户「我想在项目中增加搜索能力，比如 keenable，直接在能力/搜索里面增加还是怎么处理合适。需要ai能够调用他进行搜索」→ 代理推荐「作为新引擎接入能力管理·搜索流水线、认证双档、首期只接搜索、默认末位」→ 用户「可以，按推荐执行，授权编码」。
- 本工作包只覆盖 FEAT-027 内的 Keenable 搜索接入；不扩展到 Keenable Fetch/MCP/Monitors、其它 Feature、数据库或发布。
- 工作区存在其它未提交/未跟踪文件（`.tmp-*` 等）；本次只修改本工作包允许的文件，不清理、不回退他人改动。

## 2. 必需源与版本（编码前核对）

| 义务源 | 版本 / 指纹 | 链接 |
| --- | --- | --- |
| 需求与 AC | CR-194；STORY-248 AC-01～09 | [CR-194](../PRD/CR-194-搜索接入Keenable引擎.md)、[STORY-248](../Plan/Story/STORY-248-搜索接入Keenable引擎.md#验收标准) |
| 既有搜索基线 | CR-138 / LLD-CR138 / UI-CR138-v1 | [CR-138](../PRD/CR-138-AI联网搜索工具完善.md)、[LLD-CR138](LLD-CR138-AI联网搜索工具完善.md) |
| 页面设计基线 | UI-CR164-v4（已实现基线）；本增量升级为 UI-CR164-v5（搜索子页 Keenable 增量），见 UI-CR194 | [UI-CR164-v4](../UI/文档/UI-CR164-设置能力管理统一重设计.md)、[UI-CR194](../UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md) |
| 滚动规范 | UI-SCROLL-001 / UI-CR049-v1（700ms；仅实际滚动显示目标滑块；不改宽度/布局；嵌套独立；禁止 `--hide-scrollbars` 或静态截图代替） | [UI-CR049-滚动条按需显示](../UI/文档/UI-CR049-滚动条按需显示.md) |
| 技术方案 | LLD-CR194 | [LLD-CR194](LLD-CR194-搜索接入Keenable引擎实现方案.md) |

## 3. 必需义务与验证映射

| 编号 | 义务（CR-194 / AC） | 实现位置 | 验证方法 |
| --- | --- | --- | --- |
| OBL-01 | 注册表 `ALL_ENGINES` 追加 `keenable` 末位；`run_engine` 支持 keenable；回退/`provider`/`source`/`note` 沿用既有循环；新配置默认四引擎，已保存配置保留原启用列表（Keenable 停用区） | `src-tauri/src/commands/search_web.rs` | Rust 单测：`ALL_ENGINES` 含 keenable 且末位；`reserve_engine_test("keenable")` 通过；隔离前端验证停用区渲染 |
| OBL-02 | 认证双档：有 Key `POST {base}/v1/search` + `X-API-Key`；无 Key `POST {base}/v1/search/public` + `X-Keenable-Title: NestCraft`；两者互斥；默认地址 `https://api.keenable.ai`，尾部斜杠规范化；经地址门 | `search_web.rs` `keenable_request`/`keenable_endpoint`/`post_json_with_headers` | Rust 单测断言 URL/头/体；地址门既有单测 + 非法地址拒绝 |
| OBL-03 | 参数映射：`max_results` 1–50；`timeRange→published_after`（`1d/7d/30d/365d/12h/3d/60d/365d/日期`）；`safeSearch`→`moderation`（off 不传）；不传 `market` | `search_web.rs` `keenable_published_after`/`keenable_request` | Rust 单测覆盖每档与边界（大小写、空值、非法值） |
| OBL-04 | 响应解析 `title/url/snippet/published_at` → 统一结果；丢弃空 URL；截断 count；空/不可解析→`invalid-response`；错误分类 auth/quota/transient 与重试一次冷却 60s；错误文本不含密钥；测试无 Key 不跳过 | `search_web.rs` `parse_keenable_results`/`engine_keenable`/`error_detail`/`test_engine` | Rust 单测：解析/丢弃/截断/分类/错误体提取；`test_engine` 读取新配置 |
| OBL-05 | AI 工具 schema 与描述含 `keenable`；能力注册表描述更新；不新增工具名 | `ai_tools.rs`（3 处 enum + 描述）、`capabilities.rs` | 源码静态断言（脚本）+ `cargo check`/`cargo test` 编译；工具清单回归 |
| OBL-06 | 配置读写：`search_config_get` 增 `keenableBase`/`hasKeenableKey`/`allEngines`；`search_config_set` 增 `keenableBaseUrl`/`keenableKey`；None=不改、空串清除、非空写 `secrets/search.json` 的 `search.keenable`；快照不回显明文；旧调用不传保持原值；保存后清空冷却表 | `search_web.rs` `read_config`/`config_save`/`clear_all_cooldowns`，`search_tools.rs` 命令签名 | Rust 单测：冷却清理；源码静态断言命令参数；隔离组件保存 payload 断言；`cargo check` |
| OBL-07 | 搜索页 UI：4 张引擎卡（K 徽章、`API Key / 公共档` 徽标、说明）；状态三态（已停用 / `已启用 · 公共档` 蓝 / `已启用` 绿）；Keenable 配置面板 API 地址 + API Key（密码框、提示与占位）；脏状态/保存含新字段；Tavily 面板与其它页不变 | `SettingsSearch.tsx`、`src/api/index.ts`、`cr164-abilities.css` | 设计验证（原型）+ 软件组件隔离验证（真实组件，mock IPC）：DOM/文案/几何/提交 payload/测试调用；成对截图 |
| OBL-08 | 既有引擎回归：Bing/DDG/Tavily 请求、Tavily 未配置「未配置，将跳过」与测试跳过、排序/启停、参数、保存/还原、2 路并发、就近结果、`web_fetch` 不变 | 既有代码不改；新增分支限 Keenable | 既有 `verify-cr164-software.mjs` 等脚本按历史夹具运行；Rust 既有单测编译/运行；代码审查最终 diff |
| OBL-09 | UI-SCROLL-001：不新增滚动容器；`.cap-scroll`/`.set-nav-list` 700ms 按需显隐保持；Keenable 配置面板展开不破版；浅/深色与 390px 无横向溢出；输入节点/焦点/选区保持；不使用 `--hide-scrollbars` | `cr164-abilities.css` 仅追加 emblem 颜色；不触碰 overflow/宽高 | 设计 + 软件动态验证：初始隐藏→滚动显现→连续→停止 700ms 隐藏；嵌套隔离；输入焦点/选区 |

不包含项：真实 Keenable 联网调用与密钥；真实 Tauri/WebView2 桌面；Keenable Fetch/MCP；发布与便携版；未获授权的其它模块改动。

## 4. 允许修改的文件范围

- 正式代码：`src-tauri/src/commands/search_web.rs`、`src-tauri/src/commands/search_tools.rs`、`src-tauri/src/commands/ai_tools.rs`、`src-tauri/src/commands/capabilities.rs`、`src/modules/settings/SettingsSearch.tsx`、`src/api/index.ts`、`src/modules/settings/cr164-abilities.css`。
- 设计资源：`docs/UI/abilities-cr164/index.html`、`abilities.js`、`abilities.css`；`docs/UI/文档/UI-CR194-FEAT027-搜索接入Keenable.md`、`docs/UI/文档/设计资源索引.html`。
- 文档：`docs/PRD/CR-194-*.md`、`docs/Plan/Story/STORY-248-*.md`、`docs/Plan/Feature/FEAT-027-AI搜索工具.md`、`docs/LLD/LLD-CR194-*.md`、本工作包、`docs/需求汇总.md`、`docs/README.md`、`docs/Test/REPORT-CR194-*.md`。
- 验证：`scripts/verify-cr194-design.mjs`、`scripts/verify-cr194-software.mjs`、`scripts/cr194-search-harness.tsx`（如需）、`docs/Test/cr194-*.json`、`docs/Test/screenshots/cr194-design/`、`docs/Test/screenshots/cr194-software/`、`docs/tmp/cr194-*`。

## 5. 执行顺序（强制）

1. 需求/Story/LLD/工作包（本文档）。
2. 更新 UI 设计原型（v5）→ 运行设计验证脚本取得截图/JSON → 记录 UI-CR194 与设计资源索引（先设计后软件）。
3. 后端实现与单测（`cargo check`/`cargo test` 定向）。
4. 前端实现（`npm run build`）。
5. 隔离组件验证脚本 + 成对截图目视对照。
6. 回写验证报告、需求汇总、README、Feature/Story 状态、设计索引。
