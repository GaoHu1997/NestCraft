# LLD-CR224：模型检测接入官方 lmfpd 指纹引擎与参考数据（实现方案）

- 关联需求：[CR-224](../PRD/CR-224-模型检测接入官方lmfpd引擎与参考数据.md) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md#cr-224) · [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md)
- 设计基准：[UI-CR193-v4/v5](../UI/文档/UI-CR193-模型检测三题指纹重设计.md)（无布局/样式/交互变化，不触发新 UI 设计）
- 授权：2026-12-30 用户原话（见 CR-224 来源），范围＝模型检测后端接入官方引擎与参考数据（保持密钥本地）。

## 1. 当前实现与受影响模块

- 现行 CR-193 路径：`detect.rs` 的 `model_detect_challenges / model_detect_run / model_detect_retry / model_detect_cancel` 复用 `fingerprint` 模块（自研 81 模型库、`aw-shrunk-lda-v1` 特征/校准、自研 `aw-challenge-v2` 模板、`sampling_condition` 推理档位、自研负号/截断判定与 `rank_outputs`）。
- 保留不动：旧 20 针 `model_probe_run`、`fingerprint::probe/analyze` 及历史表；设置中心前端；其他设置页。
- 新增/调整文件：
  - `src-tauri/Cargo.toml`、`Cargo.lock`：新增 `lmfpd = "=0.4.0"`（crates.io，MIT）。
  - 新增 `src-tauri/src/commands/model_probe/lmfpd_detect.rs`：官方引擎适配（挑战、请求体、取样判定、参考数据加载与缓存、分析映射、内存会话）。
  - 调整 `src-tauri/src/commands/model_probe/detect.rs`：四个命令改为调用 `lmfpd_detect`，命令名/入参/返回结构不变。
  - 调整 `src-tauri/src/commands/model_probe.rs`：仅声明子模块（如需要）。
- 不修改：`SettingsModelProbe.tsx`、`cr193-probe.css`、`src/api/index.ts` 类型与调用、数据库 schema/迁移。

## 2. 依赖与参考数据

1. 依赖锁定 `lmfpd = "=0.4.0"`（MIT），使用其公开 API：`generate_challenges`、`build_request`、`parse_numbers`、`DetectConfig`、`Api`、`Detector::load`、`Detector::analyze`、`Detector::built_at`、`Analysis`/`Decision`。
2. 数据加载：
   - `Detector::load(&LoadOptions { ttl: 0.0, ..Default::default() })`：默认来源按 SDK 顺序尝试 `https://lm.ikale.io/data/` 与内置镜像公开地址；只发 GET 下载 `bundle.json` 与 `shared_detector.bin`，不带任何密钥、用户信息或模型回答。
   - 缓存沿用 SDK 默认位置（`%LOCALAPPDATA%/lmfpd/data.bin`；其它系统对应缓存目录），由 SDK 原子写入；有缓存时立即返回，`ttl=0` 时后台检查更新，下次加载生效；离线时后台失败忽略、继续用缓存。
   - 进程内再缓存已解码 `Detector`（`Mutex<Option<CachedDetector>>`，5 分钟），避免每次检测重复解码大 JSON；到期重新 `load()`（缓存文件快速返回，必要时后台刷新）。首次加载失败不写缓存，下一次检测可重试；绝不回退到旧 `model_bank.json`。
   - 加载在 `spawn_blocking` 中的检测流程开始时执行；失败返回中文错误（含首次需联网下载约 7.5 MB 与缓存路径提示），由前端现有 `run()` 捕获并 toast，不发起计费请求。
3. 报告参考信息 `reference`：保留对象形状并写入 `version: "lmfpd-0.4.0"`、`builtAt`（`detector.built_at()`）、`modelCount`（分析结果的候选总数，即当前官方库模型数；2026-12-27 数据为 90）、`baseSha256`（`analysis.model_version.base_sha256`）等；不写密钥。

## 3. 官方挑战

- `model_detect_challenges()` 调用 `lmfpd::generate_challenges(3)`，返回 `{version:"lmfpd-0.4.0", challenges:[{index, lang, prompt, count}]}`；`count=expected_count`，`prompt` 为官方模板渲染结果，数量 292–332 且互不重复。
- 语言标签 `lang` 由题面脚本/特征词判定并映射官方 11 语言：中文、English、日本語、한국어、Français、Русский、Deutsch、Español、Português、Italiano、Tiếng Việt。只用于界面显示；不参与评分。
- 前端「换一组提示词」与「分布异常更换该题」仍调用同一命令/按索引替换，行为不变。
- 前端回传题目仍按现有校验：恰好 3 道、prompt 非空且 ≤4096 字节、count 80..=1000；官方题面均满足。

## 4. 请求构造与本地发送

1. 解析供应商沿用 `probe_selection`（已保存端点、协议 Chat/Responses/Messages、密钥引用、自定义请求头、客户端身份设置、模型上下文/输出限制、密钥解密），与旧检测一致。
2. 请求体完全由官方 `build_request` 生成：
   - `DetectConfig::new(target.url, model_id, key)` 后设置 `api = ChatCompletions | Responses | Messages`；`effort=""`、`service_tier="default"`、`strict=false`、`count=3`、`parallel=3`、`timeout=120`；`stream = (api == Responses)`。
   - 因此 Chat/Responses 不含 `max_tokens/max_output_tokens`（Messages 固定 `max_tokens=8192`），不发送 `reasoning`/`reasoning_effort`/`service_tier`；Chat 非流式等价官方「流式输出：关」，Messages 非流式，Responses 走 SSE，等价官方默认；三道串行等价官方「并行请求：关」。
   - 请求体**原样发送**，不再叠加旧检测的 `ProbeLimits` 输出上限裁剪，也不改字段；若供应商因模型限制拒绝该请求，按 HTTP 错误如实显示（与 lm.ikale.io 使用相同请求体一致）。
3. 发送：新建独立 `ureq` Agent（不跟随重定向、超时 120s），沿用 `apply_auth` 注入供应商密钥与自定义头；Responses SSE 用既有 `read_stream` 聚合，Chat/Messages 读取 JSON（256 KB 上限）；429 解析 `Retry-After`/重置头并调用 `target.restrict` 中止后续题目；错误文案用既有 `redact` 脱敏密钥。

## 5. 取样判定（官方宽松口径）

对每条 HTTP 200 文本：

1. `text = text_of_non_stream(target, response)`（Responses 为聚合后文本）；空文本 → `failed/EMPTY_VISIBLE_OUTPUT`。
2. `nums = lmfpd::parse_numbers(&text)`；`minimum = max(80, ceil(0.55 × N))`；`normal` = 完成状态（Chat `stop`、Messages `end_turn`/`stop_sequence`、Responses `completed`/`stop`）。
3. 判定：
   - `nums.len() >= N`：通过，取前 N 个数字作为计分文本（`lmfpd::Output` 保留官方解析）；如 `!normal` 或 `nums.len() > N` 记 `truncated`（`finishReason` 保留），状态 `ok`。
   - `nums.len() < minimum`：若 `!normal` → `failed/TRUNCATED_OUTPUT`（提示数字未写够且输出未完整结束）；否则 `invalid/INSUFFICIENT_NUMBERS`。
   - `minimum <= nums.len() < N`：仅当 `normal` 通过（`ok`，`validNumbers` 记实际数量），否则 `failed/TRUNCATED_OUTPUT`（与官方流式在写够 N 前被长度截断判失败一致）。
   - 不再使用 `invalid_numeric_text` 做负号/小数/科学记数法整段拒绝（官方 `parse_numbers` 的解析规则即为准）；不再对模型回答数字做密钥替换（密钥仅从错误文案脱敏）。
4. 状态与 UI 映射：`ok` 有效；最小有效数字（取前 N 个中的最小值）≥ 200 且有有效数字时 `status="anomaly"`（仍参与评分，仅触发既有分布异常提醒）；`invalid` 有效整数不足；`failed` 请求/解析失败；样本 `detail` 字段（`index, lang, prompt, expectedCount, status, validNumbers, minimumNumbers, minimumValue, durationMs, reasonCode, error, httpStatus, finishReason`）与现有前端契约一致。
5. 错误码沿用前端已认识的集合（`TIMEOUT、CONNECTION_ERROR、HTTP_ERROR、UPSTREAM_ERROR、RATE_LIMITED、TRUNCATED_OUTPUT、EMPTY_VISIBLE_OUTPUT、INSUFFICIENT_NUMBERS、INVALID_RESPONSE、RESPONSE_TOO_LARGE` 等），文案与 429 重试节奏保持既有行为；仅「负数/科学记数法拒绝」与旧输出额度裁剪随官方口径取消。

## 6. 排名、报告与单题重试

1. `lmfpd::Output { text, expected_count }` 列表按现有 `outputs` 顺序（接受回答保留原文/解析后前 N 个；失败题传空文本）交给 `detector.analyze(&outputs, false)`：
   - `Decision::Scored` → `state="complete"`，候选取 `results`（全部官方库模型，按 rank 降序），`probability = Some`（仅完成态；UI 显示置信度、概率条与低置信提醒）。
   - `Decision::Partial` → `state="partial"`（若已取消则 `"cancelled"`），候选按 rank 排序，`probability=null`；说明维持「有效样本 n / 3，仅显示排名，不计算置信度」。
   - `Decision::NotModel` → `state="not_model"`（`validSamples==3`）否则 `"partial"/"cancelled"`，无候选。
   - `Decision::Unscorable` / 分析错误 → `state="failed"`（已取消 `"cancelled"`），无候选。
   - 候选字段映射：`modelId=model`、`name=display_name`、`family=family`、`familyName=family_name`、`rankScore=score`、`probability`。`libraryCount = results.len()`；无候选时为 0（前端仅在候选态显示库规模）。`note` 沿用现有中文口径，低置信 75% 提示与分布异常仍由前端按既有字段判定。
2. 报告仍为 `finish_report` 组装的 `schemaVersion:1` 结构：`providerId/providerName/modelId/modelDisplayName/protocol/state/validSamples/durationMs/libraryCount/challengeVersion/samples/candidates/note/reference/createdAt`。
3. 单题重试：新增 `lmfpd_detect` 内存会话缓存（结构类似既有 `DetectCarry`：`run_id → provider/model/challenges/outputs/samples/duration_ms`，最多 8 条，超限淘汰最旧，不落库）。`model_detect_retry` 只重新请求指定题，替换该题输出与样本后用同一 `Detector` 重新 `analyze`；缓存缺失/目标不匹配返回既有「检测会话已过期，请重新开始检测。」。取消语义沿用 `fingerprint::register/cancel`  tickets。检测预约/取消仍复用 `fingerprint` 的运行标记表（不涉及其旧库）。

## 7. 安全、兼容性与回退

- 密钥仅存在于后端内存与本地供应商请求头；`lmfpd` 数据下载不接收密钥；错误文案继续 `redact` 密钥；未新增日志输出密钥或回答原文。
- 依赖为 MIT 开源库，仅在 `Cargo.toml` 声明，不复制其源码/数据进仓库；首次运行由官方地址下载公开数据到本机缓存。若不接受该依赖，可移除依赖并把 `detect.rs` 恢复旧实现（同时回退 `lmfpd_detect.rs`），前端零改动。
- 兼容性：报告契约不变，前端不需要同步发布；旧 `fingerprint` 模块和旧 20 针不受影响。
- 风险：首次需联网下载；官方数据更新与本地缓存存在 TTL 窗口；串行/非流式与官方默认存在耗时/费用差异；采样随机性使两次检测结果可能不同（官方同样如此），对比时应以相同回答或同模型多次结果判断。

## 8. 实现步骤与验证

1. 添加依赖并 `cargo check --lib` 确认 `lmfpd 0.4.0` 在当前工具链可编译。
2. 实现 `lmfpd_detect.rs` 与 `detect.rs` 接线；补单元测试（官方挑战形状/数量唯一、11 语言标签、三种协议请求体默认字段、官方有效门槛 `max(80,⌈0.55N⌉)`）。
3. 运行 `cargo check --lib`、`cargo check --lib --tests`、定向单测（本机若链接受限则如实记录未执行）；`npx tsc --noEmit` 回归（前端未改）。
4. 真实供应商与 lm.ikale.io 同题/同回答对照、便携版构建留待具备密钥与发布授权时执行；验证记录见 [REPORT-CR224](../Test/REPORT-CR224-模型检测接入官方lmfpd引擎验证.md)。

## 9. 实现与验证结果（2026-12-30）

- 实现：`Cargo.toml` 新增 `lmfpd = "=0.4.0"`（锁文件同步 `lmfpd 0.4.0`、`ruzstd 0.9.1`）；新增 `src-tauri/src/commands/model_probe/lmfpd_detect.rs`（官方挑战/语言标签、官方请求体、本机发送、官方宽松判定、参考数据加载缓存、`Detector::analyze` 报告映射、内存会话单题重试）；`detect.rs` 四个命令接线；`model_probe.rs` 声明模块；`fingerprint/mod.rs` 仅对不再调用的旧 CR-193 函数加 `#[allow(dead_code)]`；前端与数据库未改。请求体按第 4 节修正为**原样发送**（不再叠加 `ProbeLimits` 输出上限裁剪）。
- 验证：`cargo check --lib --offline` exit 0（改动文件无新增告警）；`npx tsc --noEmit` exit 0；`rustfmt --check` 干净；官方 SDK 冒烟成功加载 `built_at=2026-12-27T08:59:18.383Z` 数据并生成 331/330/325 三道挑战、Responses 请求体 `["input","model","store","stream"]` 与 `Detector::analyze` 返回 `shared-detector-v2`（详见 [REPORT-CR224](../Test/REPORT-CR224-模型检测接入官方lmfpd引擎验证.md)）。
- 未验证：`cargo check --lib --tests` 在正式工作区因无关既有 `fs_ops.rs:438/439` 测试编译错误失败；临时副本中新增单测编译通过（9m34s）但本机测试二进制启动 `0xC0000139` 未执行用例；真实供应商、Tauri/WebView2、桌面缓存与断网提示、与 lm.ikale.io 并排对照、构建发布均未执行，保持**待验收**。
