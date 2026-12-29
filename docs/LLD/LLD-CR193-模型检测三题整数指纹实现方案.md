# LLD-CR193：模型检测三题整数取样与指纹库概率排序（实现方案）

- 关联需求：[CR-193](../PRD/CR-193-模型检测改为三题整数指纹比对.md) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md) · [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md)
- 设计基准：[UI-CR193-v4](../UI/文档/UI-CR193-模型检测三题指纹重设计.md)（SHA-256 `BFB59786953A43E99C14BAF79ABEACE5D5C5016C33CD1CB2037BFC3E4FFF209B`）
- 授权：2026-12-24 用户明确「授权编码实现」，范围＝UI-CR193-v2 的模型检测页及所需后端取样/比对/历史；随后用户「悬浮弹窗需要在点击位置附近」→ 浮层锚定触发按钮附近（v3），再用户「历史记录删除，不需要了」→ 移除历史记录按钮/下拉/回看与历史写入（v4）。不发布、不替换便携版、不改其他设置页。

## 1. 复用与边界

复用 `src-tauri/src/commands/model_probe/fingerprint/` 既有自研资产（`assets/model_bank.json`，81 个库内身份；`assets/templates.json` 11 种语言模板；数字解析、混合特征、收缩判别与温度校准）。不引入参考仓库的代码、样本库或外部依赖。旧 20 针 `model_probe_run` 等命令保留注册但不再由模型检测页调用；旧 `model_probe_history` 表与记录不删、不改写。

## 2. 后端

- 新增 `src-tauri/src/commands/model_probe/detect.rs`（`pub mod detect`）：
  - `model_detect_challenges()`：调用 `fingerprint::challenges()` 生成三道独立挑战（语言与 292–332 数量随机），返回 `{version, challenges:[{index, lang, prompt, count}]}`；`lang` 只按题面是否含 CJK 展示，不参与排名。
  - `model_detect_run(providerId, modelId, runId?, challenges, channel)`：校验恰好 3 道（题面 1..=4096 字节、数量 80..=1000）；经既有 `probe_selection` 解析已保存供应商配置（密钥、端点、协议、请求头、限制不变），不读取也不展示客户端身份；在 `spawn_blocking` 中调用 `fingerprint::detect(...)`。
  - `model_detect_cancel(runId)`：复用 `fingerprint::cancel`。
- `fingerprint::detect(target, model, reasoning, cancelled, challenges, on_event) -> Value`：按传入三道题目逐题请求（非流式；沿用 429 配额/速率分类、≤3s 重试一次、超时、截断、空输出、负数/小数/科学记数法拒绝、64KB 上限）；逐题产生 `samples[i] = {index, lang, prompt, expectedCount, status, validNumbers, minimumNumbers, minimumValue, durationMs, reasonCode, error, httpStatus, finishReason}`，`status ∈ ok | invalid | failed | anomaly`（有效整数 ≥ `max(80, ⌈0.55N⌉)` 才 ok；有效且最小数字 ≥200 记 anomaly 且不参与评分提示）。事件 `{type:"detect", phase:"start|sample-start|sample-done|progress"}`。
- 判定复用 `analysis::analyze_outputs`：三题有效且非 not_model → `state:"complete"`，返回全部 81 个候选（`modelId, name, family, familyName, rankScore, probability`，probability 为库内温度 softmax 归一化值，合计 1）；1–2 题有效 → `state:"partial"`，仅排序、`probability:null`；三题有效但序列形态检查不通过 → `state:"not_model"`、无候选；全失败/取消 → `failed`/`cancelled`。报告不含密钥、请求头值或响应原文。
- 命令注册：`src-tauri/src/lib.rs` 新增 `model_detect_challenges / model_detect_run / model_detect_cancel`（v4 已删除 `model_detect_history_list`）。

## 3. 数据

v4 起检测不写任何历史表：已移除 `store_report` 入库、`model_detect_history_list` 命令与 `migrate_cr193_model_detect` 建表迁移；旧 20 针 `model_probe_history` 保留不删、不展示。原表设计文档 [DB-CR193](../DB/DB-CR193-模型检测三题指纹历史数据设计.md) 标记为已撤销。

## 4. 前端

- `src/api/index.ts`：新增 `DetectChallenge / DetectReport / DetectSample / DetectCandidate / DetectEvent` 类型与 `modelDetectChallenges / modelDetectRun / modelDetectCancel`（v4 已删 `DetectHistoryItem` 与 `modelDetectHistoryList`）。
- `src/modules/settings/SettingsModelProbe.tsx` 重写为 UI-CR193-v2/v3：进入即调用 `model_detect_challenges`；「换一组提示词」重新生成整组并清空当前取样/结果；「开始检测/重新检测」带当前三道题目调用 `model_detect_run`，按事件更新三卡状态与取样进度，支持「停止检测」；结果卡按 `state` 渲染第一候选/第 2–5 名/提醒条/全部候选浮层/原题对话框/历史下拉与历史回看；「重试」只替换该题题面并重测，「更换第 N 题并重测」同理；「换一组提示词并重测」换整组后立即重测（v4 已移除历史记录 UI 与读取）。浮层定位：`rootRef` 上的 `useEffect` 在打开时按触发按钮 `getBoundingClientRect()` 计算 `position: fixed` 的 left/top（原题浮层：按钮下方 6px、左缘对齐，放不下翻到按钮上方，视口 8px 夹取；全部候选浮层：按钮上方 6px、右缘对齐，放不下翻下方，视口夹取；历史下拉仍用 CSS 锚定按钮下方右侧）；`resize` 与捕获阶段 `scroll` 时重算；打开前 `visibility:hidden` 防止闪烁；点击外部（原题浮层排除 `[data-cr193-prompt]` 触发按钮自身）或 Esc 关闭。
- `src/modules/settings/cr193-probe.css`：三段定高 122 / 180（单卡 130）/ 226，内容高 544；桌面壳（≥721px）固定，≤720px 流式；浮层（原题对话框、全部候选、历史下拉）不改变卡片尺寸；滚动条沿用全局 `base.css` + `components/scrollbar.ts` 的 UI-SCROLL-001（700ms）。
- `src/modules/settings/index.tsx`：`TABS[probe].sub` 改为「三道整数挑战取样，比对指纹库列出最可能的模型。」

## 5. 验证

- 前端：`tsc --noEmit` 通过、`vite build` 通过；`scripts/verify-cr193-software.mjs`（esbuild 打包真实 `SettingsCenter` + `__ipc` 模拟）**34/34 通过**，覆盖初始待发送、换一组提示词、取样中、已出结果、原题浮层锚定按钮附近、全部候选浮层锚定按钮上方、历史下拉与回看、置信度不足、证据不足、不像语言模型回答、分布异常与单题更换、深色、390×844；`scripts/verify-cr193-design.mjs` 设计稿 55/55。
- 后端：`cargo check --lib` 通过；`cargo test --lib --no-run` 编译通过（含新增 `detect_*` 与 `challenges_must_be_exactly_three_*` 单测）。**本机新链接的测试二进制启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（既有环境问题，旧二进制可运行），新增 Rust 单测未实际执行**；需在 CI 或可运行测试二进制的环境复跑 `cargo test --lib detect`。
- 未验证：真实 Tauri/WebView2、真实供应商三题取样、真实指纹库识别率与用户验收。
- 2026-12-24 · v4（用户「历史记录删除，不需要了」）：移除检测历史写入/读取与表迁移，组件移除历史记录按钮、下拉与回看；新增无历史入口的组件断言，设计稿 55/55、真实组件 34/34。

## CR-201 增量（2026-12-25，仅需求与设计 · 未授权编码）：移除检测目标状态提示行与单题重试

- 关联：[CR-201](../PRD/CR-201-工作区默认项目与模型交互调整.md)／[STORY-247 CR-201](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr-201提示行移除与单题重试2026-12-25仅需求设计)／[UI-CR193-v5](../UI/文档/UI-CR193-模型检测三题指纹重设计.md)／[LLD-CR201 §4](LLD-CR201-默认项目与模型交互实现方案.md)。
- **前端** `src/modules/settings/SettingsModelProbe.tsx` + `cr193-probe.css`：移除 `metaText`/`metaLine` 与 `.cr193-cfg-meta` 常规输出（`providerNotice` 改 toast），仅保留配置读取失败告警 `.cr193-cfg-alert[role=alert]`+重试；检测目标卡正常态 100px／错误态 122px，页面 522/544px；单题重试 `retrySingleChallenge(index)` 仅重发该题同题面同数量（不换题），结果卡等待态「正在重试第 N 题…」；分布异常动作改为仅替换该题题面后 `retrySingleChallenge(index)`；「换一组提示词」仍整组换题并清空；不再调用整组 `run(next)` 的重试路径。
- **API/后端**：`src/api/index.ts` 新增 `modelDetectRetry(providerId, modelId, runId, index, challenge, onEvent)`；`detect.rs` 新增 `#[tauri::command] model_detect_retry`（校验 index 0..2、challenge 80..=1000、prompt ≤4096 字节）；`fingerprint/mod.rs` 从 `detect()` 抽出 `sample_challenge`（单题请求/解析/判定）与 `rank_outputs`（三题输出→候选/置信度），`detect` 全量流程复用保持报告逐字段一致；新增有界内存缓存 `DetectCarry`（按 `run_id` 保存挑战与三题 outputs，最多 8 条，不落库），重试只采样指定题并替换对应 output 后重新排名，另两题样本原样保留；`model_detect_cancel` 与 `model_detect_run` 覆盖/取消语义不变；无表/迁移。
- **设计验证**：`node scripts/verify-cr201-design.mjs` 检测部分 B-* 通过（总 70/70、0 页面异常；截图 `11-probe-idle.png`、`13-probe-one-failed.png`、`14-probe-error-alert.png`、`15-probe-retrying-one.png`、`16-probe-retried-complete.png`、`17-probe-anomaly-rerolled.png`、`18-probe-390-dark.png` 等）。
- **未验证/边界**：真实供应商单题重试、Rust 单测运行（本机 0xC0000139 历史限制）、真实桌面与用户验收均待编码后在可运行环境验证；本次未修改任何正式源码。
- **实现结果（2026-12-25，已授权编码并实现 · 隔离验证 86/86 · 待验收）**：
  - `fingerprint/mod.rs`：新增 `sample_challenge`（单题请求/解析/校验/序列统计；`retry_used` 跨题共享一轮只重试一次 429）、`rank_outputs`（三题输出/缺失题→ state/validSamples/candidates/note，口径与既有 detect 一致）、`DetectPieces` 与 `detect_capture`（全量流程；`detect` 保留为 `#[cfg(test)]` 包装回归）；新增内存 `DetectCarry`（`Mutex<HashMap<run_id, DetectCarry>>`，`MAX_DETECT_CARRY=8`，`DETECT_CARRY_SEQ` 记录最近插入，超限淘汰最旧，不落库）、`remember_detect`（`model_detect_run` 完成后保存 challenges/outputs/samples/duration_ms）与 `retry_detect`（缓存缺失/provider/model 不匹配/index≥3 → `检测会话已过期，请重新开始检测。`；只发出指定题单次请求；`sample-start`/`sample-done` 事件 index 为被重试题，`progress` 为当前已存在样本数/有效数；以缓存原样本与新样本重算报告，其他题 `samples` 逐字段保留；`durationMs` 为上次累计 + 本次耗时；`model_detect_cancel` 通过既有 `RunTicket` 语义生效）。与方案差异：缓存由命令层 `model_detect_run` 显式调用 `remember_detect` 写入（而非 `detect` 内部自存），报告 `durationMs` 采用累加口径。
  - `detect.rs`：新增 `#[tauri::command] model_detect_retry(app, provider_id, model_id, run_id, index: i64, challenge, channel)`、`validate_retry_index`（0..=2）、`validate_retry_challenge`（prompt 非空 ≤4096 字节、count 80..=1000）；`model_detect_run` 改为调用 `detect_capture` 并 `remember_detect`，报告字段/行为不变；`lib.rs` 注册 `model_detect_retry`。
  - 前端：`api/index.ts` 新增 `modelDetectRetry`；`SettingsModelProbe.tsx`/`cr193-probe.css` 移除 `metaText`/`metaLine`/`.cr193-cfg-meta` 常规输出，`providerNotice` 改 toast，仅错误态保留 `.cr193-cfg-alert[role=alert]`+重试（文案对齐设计「读取供应商配置失败」）；几何 100/122 与页面 522/544；`retrySingleChallenge(index, override?)`、`rerollSingleAndRetry(index)`、结果等待态「正在重试第 N 题…/说明」；≤720 高度 auto（含 `has-alert`）。
  - 新增 Rust 单测：`fingerprint::tests` 下 `detect_capture_matches_full_detect_report_and_exposes_outputs`、`retry_only_requests_target_challenge_and_preserves_other_samples`、`retry_keeps_partial_ranking_when_other_samples_still_fail`、`retry_rejects_missing_or_mismatched_session`、`detect_carry_keeps_at_most_eight_latest_runs`；`detect::tests` 下 `retry_index_and_single_challenge_validation_rejects_out_of_range`。`cargo test --lib --no-run` 编译通过，**未实际运行**（收口指示/历史 0xC0000139）。
  - 验证：`npx tsc --noEmit` exit 0；`cargo check --lib --offline` exit 0；`node scripts/verify-cr201-model-software.mjs` **86/86、0 页面异常、41 截图**；`npm run build` 未执行；真实 Tauri/供应商/逐像素对照/用户验收未执行。详见 [REPORT-CR201-模型软件实现验证](../Test/REPORT-CR201-模型软件实现验证.md)。

## 稳定性与取样失败修复（2026-12-28，用户明确「授权针对模型检测的正式代码修复」）

- 关联：[FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md)；本轮仅修复后端取样与解析链路，不改 UI 布局/视觉/文案、不改数据库表结构、不打包或替换便携版。
- 根因（依据便携版 `workbench.db` 历史采样证据与代码审计）：
  1. 输出预算过小（`(count * 3 + 32) * (1 | 2)` 仅约 908–2056 tokens），且 `is_reasoning_model` / `normalize_model_name` 仅 `split_once('/')` 并漏掉 `kimi-k3`、`deepseek-v4*`、`claude-*-5*` 等思考模型；切到 `Responses` 时 `sampling_condition` 仅严格按 `format` 查找导致不发低思考档位，思考 token 耗尽输出额度造成 `TRUNCATED_OUTPUT` / `EMPTY_VISIBLE_OUTPUT`。
  2. `request_sample` 硬超时 45s 过短，且 `read_stream` 把流式读超时吞成 `"流读取失败"` 并被映射成 `INVALID_RESPONSE`。
  3. `redact(text, key)` 对极短/纯数字占位密钥无条件替换，且在 `parse_numbers` 之前调用，破坏本地代理（短占位 key）的整数序列特征。
  4. `invalid_numeric_text` 扫描整段原始回复，模型开头复述范围如 `"1-355"` 时会误判为负数并清空有效样本。
- 选定修复方案（允许修改文件：`src-tauri/src/commands/model_probe.rs`、`src-tauri/src/commands/model_probe/fingerprint/mod.rs`、`src-tauri/src/commands/model_probe/fingerprint/features.rs`）：
  1. **预算与模型识别**：`normalize_model_name` / `is_reasoning_model` 改为 `rsplit_once('/')` 剥离多级前缀，补充默认思考模型匹配；`sample_body` 保底输出预算提升为普通 `4096`、推理 `6144`（兼顾 `reference_max` 与既有 `< 8192` 边界，仍由 `target.limits.apply` 按模型自身 `max_output` / `context_window` 裁剪）。
  2. **采样条件与参数降级**：`sampling_condition` 在目标 `format` 无精确行时，允许回退参考同模型其他 `format` 的 `reasoning_effort`（不伪造 `compatible`）；`sample_challenge`（CR-193 路径）若携带 `reasoning_effort`/`reasoning` 收到 `HTTP 400 UNSUPPORTED_PARAMETER`，自动去除该字段原地重试一次。
  3. **超时与流式超时准确分类**：`request_sample` 总超时从 `45s` 提升至 `120s`；`read_stream` 区分 `io::ErrorKind::TimedOut`，让 Responses 读流超时明确返回 `TIMEOUT`；429 明确速率限制等待上限放宽至 `<= 10s`（可随时取消）。
  4. **脱敏保护与范围误杀修复**：`redact` 仅对 `trimmed.len() >= 8` 脱敏，数字正文脱敏额外跳过纯数字短占位 key；`features::primary_number_span` 提取主数字段，对含有效数字主段的回复仅检查主数字段（含前导独立负号与尾部科学记数法），避免复述 `"1-355"` 误杀。
  5. **可诊断错误文案**：`TRUNCATED_OUTPUT` / `EMPTY_VISIBLE_OUTPUT` 当 `usage.reasoning_tokens > 0` 时在单题 `error` 中附带思考消耗与输出上限，便于定位。
- 兼容与回退：保持旧 20 针 `fingerprint::probe`、所有既定 IPC 命令签名、报告 JSON 结构与前端契约不变；若需回退直接还原上述 3 个 Rust 文件即可。
- 验证记录（2026-12-28）：
  - `cargo check --lib --offline`（`src-tauri`）：**通过**（exit 0，修改文件 0 新增告警）。
  - `cargo check --lib --tests --offline`（`src-tauri`，含新增 4 组定向单测）：**通过**（exit 0）。
  - `cargo test --lib model_probe --offline`：**未执行完成**（本机测试二进制编译/链接在 300s 超时终止，未跑出运行时断言，待 CI 或可链接环境复跑）。
  - 真实 Tauri/WebView2 桌面与真实供应商在线三题取样、便携版重建替换与用户验收均**未执行**。
