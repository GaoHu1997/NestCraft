# LLD-CR226：设置导航名称与模型检测结果及历史记录实现方案

- 关联需求：[CR-226](../PRD/CR-226-设置导航名称与模型检测结果及历史记录调整.md)（AC-CR226-01～14）· [STORY-023](../Plan/Story/STORY-023-设置中心弹框与菜单重组.md#cr226) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr226)。
- 设计：[UI-CR226-v1](../UI/文档/UI-CR226-设置导航名称与模型检测结果及历史记录设计.md) · 数据：[DB-CR226](../DB/DB-CR226-模型检测历史记录数据设计.md)。
- 状态：**已授权编码并实现 · 待验收**（2026-12-30 用户选择「同时授权按设计修改正式软件」）。

## 1. 当前实现与受影响模块

| 模块 | 现状 | 本次变更 |
| --- | --- | --- |
| `src/modules/settings/index.tsx` | `TABS` 中 `general` 标签「通用」、`plugins` 标签「插件」；关闭确认文案「通用页有 N 项更改尚未保存」 | 标签改为「通用设置」「插件管理」；关闭确认文案同步「通用设置」；id、顺序、图标不变 |
| `src/modules/knowledge/OnlyOfficeDocument.tsx`、`src/components/CommandPalette.tsx`、`src/modules/editor/navigation/goto.ts` | 引用「设置 → 插件」 | 文案统一「设置 → 插件管理」 |
| `src/modules/settings/SettingsModelProbe.tsx` | UI-CR193-v5：候选第 2–5 名 + 「查看全部 N 个候选」按钮/全部候选浮层；候选/第一候选无 `title`；`有效样本/用时` 在指纹库候选标题行右侧；无历史记录 | 移除全部候选浮层与状态；候选行/第一候选/家族加 `title`；`有效样本/用时` 移到三道挑战标题行；指纹库候选标题行右侧工具区放「重新匹配」+「历史记录」按钮与历史浮层；回看态只读、退出回看、信息条；空态也渲染结果标题行与按钮；新增 `matching` 状态与 `rematch()`（调用 `api.modelDetectMatch`，只用当前样本重算、不重新发送挑战） |
| `src/modules/settings/cr193-probe.css` | 含 `.cr193-cand-pop` / `.cr193-cand-toggle` / `.cr193-res-meta` 等 | 删除旧候选浮层与 `res-meta` 样式；新增 `.cr193-res-tools` / `.cr193-match-btn` / `.cr193-hist-btn` / `.cr193-hist-pop` / `.cr193-hist-row` 等；媒体查询同步；继承 UI-SCROLL-001 |
| `src/api/index.ts` | `modelDetectChallenges / Run / Cancel / Retry` | 新增 `modelDetectMatch(providerId, modelId, runId, providerName, modelDisplayName, protocol)`、`DetectHistoryItem`、`DetectHistoryRecord`、`modelDetectHistoryList(limit=20)`、`modelDetectHistoryGet(id)` |
| `src-tauri/src/db.rs` | `SCHEMA_VERSION = 7`；无 `model_detect_history` 迁移（v4 已移除） | `SCHEMA_VERSION` 7→8；新增幂等 `migrate_cr226_model_detect_history`（`CREATE TABLE IF NOT EXISTS model_detect_history` 与索引，结构与 CR-193 v1 一致，兼容已存在同名表的旧库）；在 `migrate()` 调用 |
| `src-tauri/src/commands/model_probe/detect.rs` | `model_detect_run/retry/cancel/challenges`；`finish_report` 不写库 | 新增 `store_history`（按 `mdt_<run_key>` 插入或更新 + 保留最近 20 条剪枝）、`model_detect_history_list(limit?)`、`model_detect_history_get(id)`、`model_detect_match`（重新匹配：只用会话缓存样本重算并按同一 runId 更新历史）；`run`/`retry` 返回报告前后写入历史（失败只 `eprintln` 不阻断返回） |
| `src-tauri/src/commands/model_probe/lmfpd_detect.rs` | `detect_capture / retry_detect / remember_detect`；内存会话 `DetectCarry`（≤8） | 新增 `rematch_detect(run_id, provider_id, model_id)`：只读会话缓存 outputs/samples 调 `rank_outputs`，不调用 `sample_challenge`、不发送网络请求；会话过期/不匹配或无有效样本返回固定中文错误 |
| `src-tauri/src/lib.rs` | 注册 `model_detect_*` | 注册 `model_detect_match`、`model_detect_history_list`、`model_detect_history_get` |

不改：挑战生成/取样/指纹库比对算法、报告字段语义、单题重试内存会话（`DetectCarry` ≤8 不落库）、旧 20 针 `model_probe_history` 及其读取命令（保留不展示）、UI-CR193 其余状态与卡片定高、设置中心壳、其它设置页。

## 2. 前端方案

### 2.1 名称与引导文案

- `TABS`：`{ id: "general", label: "通用设置", ... }`、`{ id: "plugins", label: "插件管理", ... }`；页头 `<h2>` 取所选标签，自然同步。`confirmClose` 说明改为「通用设置有 N 项更改尚未保存，关闭后不会写入。」。
- 引导文案改为「前往设置 → 插件管理」「插件已统一移至「设置 → 插件管理」管理」「请在「设置 → 插件管理」安装并配置对应语言插件」「打开设置 → 插件管理（多语言 LSP 与文档引擎）」。

### 2.2 模型检测：候选与悬浮全名

- 删除 `candOpen` 状态、外部点击/Esc/定位中的全部候选逻辑、`.cr193-cand-pop` JSX 与 `.cr193-cand-toggle` 按钮。
- 候选仍渲染 `candidates.slice(1, 5)`；`restText` 仅在 `hiddenRest > 0` 时渲染（否则不渲染空行），卡片 `226px` 定高不变。
- `title`：`.cr193-hero-name`→`top.name`；`.cr193-hero-family`→`familyLabel(top.familyName)`；候选行 `.cr193-nm`→`c.name`；`.cr193-fm`→`familyLabel(c.familyName)`；历史行名称/目标同理。

### 2.3 显示数据源与回看态

- 新增状态：`historyOpen`、`historyList: DetectHistoryItem[] | null`、`historyState: "idle"|"loading"|"ready"|"error"`、`historyError`、`historyView: { id: string; createdAt: number; report: DetectReport } | null`、`historyLoadingId`。
- `shownReport = historyView ? historyView.report : report`；`historyMode = historyView !== null`。挑战卡片（`cards`）、`validCards`、`candidates`、`hasCandidates`、`top`、`withConfidence`、`lowConfidence`、`restText` 等继续基于 `shownReport` 计算，天然随回显切换。
- 回看态下 `retrying` 视为 false；`retrySingleChallenge` / `rerollSingleAndRetry` 入口加 `if (historyMode) return;`；`run()`、`refreshPrompts()`、`refreshAndRetry()` 开始时清除 `historyView`/`historyOpen`；`run()` 完成/失败与重试完成后若历史浮层打开则刷新列表（或统一在 `openHistory()` 每次打开时重新拉取，并在运行/重试结束且浮层打开时重新拉取）。
- `metaLine`：`retrying ? 有效样本 ${retryValid} / 3 : shownReport ? 有效样本 ${validSamples} / 3 · (state complete|not_model ? 用时 fmtDuration(durationMs) : 仅排名) : running ? 有效样本 ${runtimeValid} / 3 : 有效样本 0 / 3`，渲染在 `.cr193-sec-tools` 的「换一组提示词」之前，替换旧 `.cr193-sec-meta` 的「X / 3 有效」。
- 结果卡结构：`.cr193-res-head` 始终渲染（标题「指纹库候选」+ `resNoteTitle` + 右侧历史按钮），`resNoteTitle`：`retrying`→「正在重试第 N 题，完成后自动比对」；`historyView`→「历史记录回看」；无 `shownReport` 且非运行→「尚未检测」；运行中→「取样完成后自动比对」；`!hasCandidates`→「未给出排名」；否则「按库内相对概率从高到低」。
- 历史按钮：`className="btn sm cr193-hist-btn"` + 时钟图标 SVG `aria-hidden`；`data-cr193-hist="1"`、`aria-haspopup="dialog"`、`aria-expanded={historyOpen}`、`disabled={running && !historyView}`；回看态加 `.active`。
- 提醒条：`historyMode` 时警告条不渲染，改为信息条 `.cr193-res-banner--info` `role="status"`：文本 `${fmtDateTime(historyView.createdAt)} · ${report.providerName} · ${report.modelDisplayName || report.modelId}`（`title` 同文本），按钮「退出回看」→ `setHistoryView(null)`；非回看态保持现有告警条（含异常「更换第 N 题并重测」）。`not_model` 状态块的「换一组提示词并重测」在 `historyMode` 时不渲染。
- `ChalStat` 新增 `readOnly` 属性：`invalid`/`failed` 时 `readOnly` 不渲染「重试」按钮；其余状态不变。

### 2.4 历史记录交互

- 打开：`openHistory()` → `setHistoryOpen(true)`、`setHistoryState("loading")`、`api.modelDetectHistoryList(20)`；成功 `setHistoryList(list)`、`historyState = list.length ? "ready" : "empty"`；失败 `historyState="error"`、`historyError=errMsg(e)`。浮层关闭时保持上次列表，下一次打开重新读取。
- 行点击：`pickHistory(item)` → 置 `historyLoadingId`，`api.modelDetectHistoryGet(item.id)` → `setHistoryView({id, createdAt, report})`，`setHistoryOpen(false)`；失败 `toast(errMsg(e) || "读取检测记录失败", "err")`；结束时清 `historyLoadingId`。读取中行按钮禁用。
- 浮层定位：复用 `position` effect，新增 `historyOpen` 依赖：`.cr193-hist-pop` 以 `[data-cr193-hist]` 为锚，`align="right"`（下方 6px、上方兜底、视口 8px 夹取、`visibility: visible`）；外部点击：`historyOpen` 且点击不在 `.cr193-hist-pop` 与 `[data-cr193-hist]` 内关闭；Esc 关闭 `promptOpen`、`historyOpen`；滚动/缩放重新定位。
- 浮层标记：`data-scrollbar` + `data-cr193-hist-pop`；`max-height: min(272px, calc(100vh - 24px))`；`overflow:auto`。全局按需滚动条（`components/scrollbar.ts`）负责 700ms 显隐。
- 文案格式：`fmtDateTime(ms)` → `YYYY-MM-DD HH:mm`（本地时间）；行摘要时间 `MM-DD HH:mm`；候选名称：`state === "not_model" ? "不像语言模型回答" : topName || "未给出排名"`；置信度仅 `state === "complete" && topProbability != null` 用 `topPctText`；元信息：`${validSamples} / 3` + (`complete`/`not_model` → ` · 用时 ${fmtDuration(durationMs)}` : ` · 仅排名`)。
- 新增渲染的固定长高度与结果卡定高：`.cr193-hist-pop` 为 `position: fixed` 浮层，不参与卡片布局。

### 2.5 重新匹配按钮（2026-12-30 追加）

- 状态：`matching: boolean`；派生 `canRematch = Boolean(report) && (report?.validSamples ?? 0) >= 1 && !running && !historyMode && !matching`。
- 位置与文案：指纹库候选标题行右侧 `.cr193-res-tools` 内，匹配按钮在历史记录左侧；文案 `matching ? "匹配中…" : (report || historyView) ? "重新匹配" : "匹配"`；`disabled={!canRematch}`；回看态 `title="历史记录回看为只读"`。
- `rematch()`：取本次 `report`（非回看），校验有有效样本、`runId.current` 非空；调用 `api.modelDetectMatch(report.providerId, report.modelId, runId.current, report.providerName, report.modelDisplayName, report.protocol)`；成功后 `setReport(next)` 并按状态 toast（第一候选/不像语言模型回答/仅排名）；失败 `toast(errMsg(e) || "重新匹配失败", "err")` 保持原结果；`finally` 复位 `matching`。
- 不重新发送挑战：后端只读 `DETECT_CARRY` 中该 run 的已缓存输出与样本；前端不调用 `modelDetectRun/Retry`，不修改 `challenges`、`runtimeSamples` 与 `runId`。

## 3. 后端方案

### 3.1 数据库迁移（DB-CR226）

- `db.rs`：`SCHEMA_VERSION: i64 = 8`（注释记录 CR-226：7→8 让既有 v7 库补建 `model_detect_history`）。
- `migrate()` 内调用 `migrate_cr226_model_detect_history(conn)?`（放在 `migrate_cr078` 之后）：`CREATE TABLE IF NOT EXISTS model_detect_history (...)` 与 `idx_model_detect_history_created`；对已存在旧表（CR-193 v1 曾创建、v4 起未删除）幂等保留，结构与本次使用一致。
- 表结构、列含义、保留策略见 [DB-CR226](../DB/DB-CR226-模型检测历史记录数据设计.md)。

### 3.2 写入（`detect.rs`）

- `store_history(report: &Value, history_id: &str, update: bool) -> Result<(), String>`：
  - 取 `report` 的 `providerId / providerName / modelId / modelDisplayName / protocol / state / validSamples / durationMs / candidates[0].name / candidates[0].probability / createdAt`。
  - `resultJson` = 报告 JSON 附 `historyId`（不包含密钥、请求头或原始响应；`finish_report` 本身已排除）。
  - 在单个 `unchecked_transaction()` 中：`update=false` 走 `INSERT ... ON CONFLICT(id) DO UPDATE SET ...`（保留原 `createdAt`）；`update=true` 先 `UPDATE ... WHERE id=?`，影响 0 行则 `INSERT`（覆盖初次写入失败的情况）；随后 `DELETE FROM model_detect_history WHERE id NOT IN (SELECT id FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT 20)`；提交事务。
- `model_detect_run`：`let run_key = run_id.unwrap_or_else(|| new_id("detect")); let history_id = format!("mdt_{run_key}");` 在 `spawn_blocking` 返回报告后调用 `store_history(&report, &history_id, false)`；失败仅 `eprintln!`（不含报告正文与密钥），仍返回报告。
- `model_detect_retry`：`let history_id = format!("mdt_{run_id}");` 返回报告后 `store_history(&report, &history_id, true)`；失败同样不阻断返回。
- 报告/历史不含密钥：沿用 `finish_report` 白名单字段；不写 `channel`、请求体或响应原文。

### 3.3 查询命令（`detect.rs` + `lib.rs`）

```rust
#[tauri::command]
pub fn model_detect_history_list(limit: Option<i64>) -> Result<Vec<Value>, String>;
// SELECT id, providerId, providerName, modelId, modelDisplayName, state, topName, topProbability, validSamples, durationMs, createdAt
// FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT ?1   // limit 默认 20，夹取 1..=20
// 每项：{ id, providerId, providerName, modelId, modelDisplayName, state, topName, topProbability, validSamples, durationMs, createdAt }

#[tauri::command]
pub fn model_detect_history_get(id: String) -> Result<Value, String>;
// 空 id → Err("检测记录不存在")；查无 → Err("检测记录不存在或已被清理")；resultJson 解析失败 → Err("检测记录内容无法读取")
// 成功：{ id, createdAt, report }（report 为保存的完整 DetectReport 结构）
```

- 错误信息为固定中文文案，不回显原始数据库错误或报告正文。
- `lib.rs` invoke_handler 注册两个新命令（与 `model_detect_*` 相邻）。

### 3.4 重新匹配命令（2026-12-30 追加）

```rust
// lmfpd_detect.rs
pub(super) fn rematch_detect(run_id: &str, provider_id: &str, model_id: &str) -> Result<Value, String>;

// detect.rs — 注册到 lib.rs invoke_handler
#[tauri::command]
pub fn model_detect_match(
    provider_id: String, model_id: String, run_id: String,
    provider_name: String, model_display: String, protocol: String,
) -> Result<Value, String>;
```

- 流程：`load_detector()`（复用已加载/已缓存的官方参考数据）→ 读取 `DETECT_CARRY[run_id]` 并校验 provider/model 与会话存在 → 取已缓存 `outputs`/`samples` → `valid < 1` 报错 → `rank_outputs(&detector, &outputs, &samples, false)` → 组装报告片段 → `finish_report` 合并供应商/模型快照 → `store_history(&full, &format!("mdt_{run_id}"), true)` 更新同一条历史（失败只记日志）→ 返回完整报告（与 `model_detect_run/retry` 同构）。
- 约束：不调用 `sample_challenge`/`Target`，不读取密钥、不发起网络请求；`durationMs` 沿用会话累计耗时（不增加）；不改变 `DETECT_CARRY` 里的样本与题面；会话过期、provider/model 不匹配、无有效样本均返回固定中文错误，不泄露内部状态。
- 历史回看/其它 run 不影响：回看态前端禁用按钮；命令只接受 `run_id` 对应的内存会话。

### 3.5 兼容性与回退

- 新表/沿用旧表，不改旧表列；回退应用版本时旧代码忽略该表即可。迁移只 `CREATE TABLE IF NOT EXISTS`，不删任何历史数据。
- 旧库若存在 CR-193 v1 留下的行：列表与回显均按同一 `resultJson` 报告结构读取；旧行时间更早，排在 20 条窗口内自然保留，超出由后续写入剪枝。
- 旧 20 针 `model_probe_history` 保持只读兼容，不展示、不删除。
- 前端新增 API 为增量命令；若后端旧版本缺命令，前端列表读取失败显示「历史记录读取失败」并允许重试，不影响检测主流程。

## 4. 实现步骤与并行边界

1. 设计稿与验证先行：`docs/UI/probe-cr193/index.html`（UI-CR226-v1）+ 同步设置页原型左栏名 → `scripts/verify-cr226-design.mjs` 截图与断言。
2. 前端：`index.tsx` 标签与确认文案、三处引导文案 → `SettingsModelProbe.tsx` + `cr193-probe.css` → `api/index.ts` 类型与命令。
3. 后端：`db.rs` 迁移与版本 → `detect.rs` 写入/查询/注册 → `lib.rs` 注册。
4. 验证：`node scripts/verify-cr226-software.mjs`（esbuild + Playwright/Edge，真实 `SettingsCenter`/`SettingsModelProbe`，合成 `__ipc` 覆盖历史列表/详情与各状态）、更新受影响的 `verify-cr201-design.mjs` 与 `verify-cr201-model-software.mjs` 模型检测断言、`npx tsc --noEmit`、`npm run build`、`cargo check --lib --offline`。
5. 文档回填：需求汇总、README、设计资源索引、验证报告、Story 状态与实现位置。

## 5. 验证方法与边界

- 设计验证：`scripts/verify-cr226-design.mjs` 覆盖导航名、候选、title、元信息位置、重新匹配（可用/禁用/匹配中/只读/点击流转）、历史列表/空/错误/加载、点击回显、只读、退出回看、锚定与 UI-SCROLL-001 三态、深浅主题、1440/1100/390；**实际 68/68、0 页面异常、23 图**，截图目录 `docs/Test/screenshots/cr226-design/`。
- 软件隔离验证：`scripts/verify-cr226-software.mjs` 以真实组件 + 合成 `__ipc` 验证与设计同条件行为（含 `model_detect_match` 合回执、匹配中/成功/失败、重试期间禁用、回看态禁用、同记录更新），含 20 条历史与 UI-SCROLL-001；**实际 42/42、0 页面异常、17 图**；CR-201 回归 `verify-cr201-model-software.mjs` 87/87、`verify-cr201-design.mjs` 71/71；不连接真实 SQLite/供应商。
- 后端验证：Rust 单测新增 `store_history` 保留/更新/剪枝/查询逻辑（内存 SQLite 或独立测试表）；实际：添加历史/重新匹配前 `cargo check --lib --offline` 通过（exit 0）；添加重新匹配后 `cargo check --lib --offline` 与 `cargo check --lib --tests --offline` 均因既有无关文件错误未通过（测试目标 `src/commands/fs_ops.rs:440/441` 类型不匹配；库目标随后被并行未提交改动 `src/commands/orchestration/scope.rs:413` 类型不匹配阻断，仅报该 1 处错误，未报本次新增代码错误），故历史/重新匹配 Rust 单测**未运行**，`rematch_detect` 仅完成前端合成回执验证与类型检查覆盖。
- 未验证边界：真实 Tauri/WebView2 桌面原生 title 悬浮提示外观、真实 SQLite 迁移与重启持久化、真实供应商检测/重新匹配（不重发请求的端到端）与用户验收，如实记录在验证报告。
