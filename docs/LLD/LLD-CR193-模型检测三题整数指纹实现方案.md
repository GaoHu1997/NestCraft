# LLD-CR193：模型检测三题整数取样与指纹库概率排序（实现方案）

- 关联需求：[CR-193](../PRD/CR-193-模型检测改为三题整数指纹比对.md) · [STORY-247](../Plan/Story/STORY-247-模型检测三题整数指纹重设计.md) · [FEAT-014](../Plan/Feature/FEAT-014-供应商模型与能力适配.md)
- 设计基准：[UI-CR193-v3](../UI/文档/UI-CR193-模型检测三题指纹重设计.md)（SHA-256 `EE71D7BDC8E12A5805C642F3402F639BCEDE1C18CC689502C68E030BD637DD83`）
- 授权：2026-12-24 用户明确「授权编码实现」，范围＝UI-CR193-v2 的模型检测页及所需后端取样/比对/历史；随后用户「悬浮弹窗需要在点击位置附近」→ 原题浮层与全部候选浮层改为锚定触发按钮附近（UI-CR193-v3）。不发布、不替换便携版、不改其他设置页。

## 1. 复用与边界

复用 `src-tauri/src/commands/model_probe/fingerprint/` 既有自研资产（`assets/model_bank.json`，81 个库内身份；`assets/templates.json` 11 种语言模板；数字解析、混合特征、收缩判别与温度校准）。不引入参考仓库的代码、样本库或外部依赖。旧 20 针 `model_probe_run` 等命令保留注册但不再由模型检测页调用；旧 `model_probe_history` 表与记录不删、不改写。

## 2. 后端

- 新增 `src-tauri/src/commands/model_probe/detect.rs`（`pub mod detect`）：
  - `model_detect_challenges()`：调用 `fingerprint::challenges()` 生成三道独立挑战（语言与 292–332 数量随机），返回 `{version, challenges:[{index, lang, prompt, count}]}`；`lang` 只按题面是否含 CJK 展示，不参与排名。
  - `model_detect_run(providerId, modelId, runId?, challenges, channel)`：校验恰好 3 道（题面 1..=4096 字节、数量 80..=1000）；经既有 `probe_selection` 解析已保存供应商配置（密钥、端点、协议、请求头、限制不变），不读取也不展示客户端身份；在 `spawn_blocking` 中调用 `fingerprint::detect(...)`。
  - `model_detect_cancel(runId)`：复用 `fingerprint::cancel`。
  - `model_detect_history_list()`：读取 `model_detect_history` 最近 10 条（含完整报告 JSON）。
- `fingerprint::detect(target, model, reasoning, cancelled, challenges, on_event) -> Value`：按传入三道题目逐题请求（非流式；沿用 429 配额/速率分类、≤3s 重试一次、超时、截断、空输出、负数/小数/科学记数法拒绝、64KB 上限）；逐题产生 `samples[i] = {index, lang, prompt, expectedCount, status, validNumbers, minimumNumbers, minimumValue, durationMs, reasonCode, error, httpStatus, finishReason}`，`status ∈ ok | invalid | failed | anomaly`（有效整数 ≥ `max(80, ⌈0.55N⌉)` 才 ok；有效且最小数字 ≥200 记 anomaly 且不参与评分提示）。事件 `{type:"detect", phase:"start|sample-start|sample-done|progress"}`。
- 判定复用 `analysis::analyze_outputs`：三题有效且非 not_model → `state:"complete"`，返回全部 81 个候选（`modelId, name, family, familyName, rankScore, probability`，probability 为库内温度 softmax 归一化值，合计 1）；1–2 题有效 → `state:"partial"`，仅排序、`probability:null`；三题有效但序列形态检查不通过 → `state:"not_model"`、无候选；全失败/取消 → `failed`/`cancelled`。报告不含密钥、请求头值或响应原文。
- 命令注册：`src-tauri/src/lib.rs` 新增 `model_detect_challenges / model_detect_run / model_detect_cancel / model_detect_history_list`。

## 3. 数据

新增迁移 `migrate_cr193_model_detect`（`db.rs`），表 `model_detect_history`：`id, providerId, providerName, modelId, modelDisplayName, protocol, state, topName, topProbability, validSamples, durationMs, resultJson, createdAt`，索引 `createdAt DESC`；每次检测插入后保留最近 10 条（与旧表同策略）。详见 [DB-CR193](../DB/DB-CR193-模型检测三题指纹历史数据设计.md)。

## 4. 前端

- `src/api/index.ts`：新增 `DetectChallenge / DetectReport / DetectSample / DetectCandidate / DetectEvent / DetectHistoryItem` 类型与 `modelDetectChallenges / modelDetectRun / modelDetectCancel / modelDetectHistoryList`。
- `src/modules/settings/SettingsModelProbe.tsx` 重写为 UI-CR193-v2/v3：进入即调用 `model_detect_challenges`；「换一组提示词」重新生成整组并清空当前取样/结果；「开始检测/重新检测」带当前三道题目调用 `model_detect_run`，按事件更新三卡状态与取样进度，支持「停止检测」；结果卡按 `state` 渲染第一候选/第 2–5 名/提醒条/全部候选浮层/原题对话框/历史下拉与历史回看；「重试」只替换该题题面并重测，「更换第 N 题并重测」同理；「换一组提示词并重测」换整组后立即重测。历史记录只读 `model_detect_history`。浮层定位：`rootRef` 上的 `useEffect` 在打开时按触发按钮 `getBoundingClientRect()` 计算 `position: fixed` 的 left/top（原题浮层：按钮下方 6px、左缘对齐，放不下翻到按钮上方，视口 8px 夹取；全部候选浮层：按钮上方 6px、右缘对齐，放不下翻下方，视口夹取；历史下拉仍用 CSS 锚定按钮下方右侧）；`resize` 与捕获阶段 `scroll` 时重算；打开前 `visibility:hidden` 防止闪烁；点击外部（原题浮层排除 `[data-cr193-prompt]` 触发按钮自身）或 Esc 关闭。
- `src/modules/settings/cr193-probe.css`：三段定高 122 / 180（单卡 130）/ 226，内容高 544；桌面壳（≥721px）固定，≤720px 流式；浮层（原题对话框、全部候选、历史下拉）不改变卡片尺寸；滚动条沿用全局 `base.css` + `components/scrollbar.ts` 的 UI-SCROLL-001（700ms）。
- `src/modules/settings/index.tsx`：`TABS[probe].sub` 改为「三道整数挑战取样，比对指纹库列出最可能的模型。」

## 5. 验证

- 前端：`tsc --noEmit` 通过、`vite build` 通过；`scripts/verify-cr193-software.mjs`（esbuild 打包真实 `SettingsCenter` + `__ipc` 模拟）**38/38 通过**，覆盖初始待发送、换一组提示词、取样中、已出结果、原题浮层锚定按钮附近、全部候选浮层锚定按钮上方、历史下拉与回看、置信度不足、证据不足、不像语言模型回答、分布异常与单题更换、深色、390×844；`scripts/verify-cr193-design.mjs` 设计稿 63/63。
- 后端：`cargo check --lib` 通过；`cargo test --lib --no-run` 编译通过（含新增 `detect_*` 与 `challenges_must_be_exactly_three_*` 单测）。**本机新链接的测试二进制启动即 `0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND`（既有环境问题，旧二进制可运行），新增 Rust 单测未实际执行**；需在 CI 或可运行测试二进制的环境复跑 `cargo test --lib detect`。
- 未验证：真实 Tauri/WebView2、真实供应商三题取样、真实指纹库识别率与用户验收。
