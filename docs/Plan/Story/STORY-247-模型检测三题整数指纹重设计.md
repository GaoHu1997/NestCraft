---
id: STORY-247
type: story
title: "模型检测三题整数指纹重设计"
parent: FEAT-014
---

# STORY-247：模型检测三题整数指纹重设计

- 类型：用户故事
- 所属 Feature / PRD：[FEAT-014 供应商模型与能力适配](../Feature/FEAT-014-供应商模型与能力适配.md) / [CR-193](../../PRD/CR-193-模型检测改为三题整数指纹比对.md)
- 来源与确认依据：2026-12-24 用户指令「设置->模型检测，按照 https://github.com/Ikaleio/dubias 这个方案重新设计模型检测；不要现在的 20 针检测；改成参考的三个问题，然后从指纹库列出概率高的模型；先给我设计图，直接在对话中回显这个图片」；同日追加反馈「客户端身份不要，三道挑战需要可以刷新更换提示词。另外这些不要应为数据的变化造成卡片的放大/缩小」「授权编码实现」「悬浮弹窗需要在点击位置附近」。
- 负责人 / 优先级 / 状态 / 依赖：主代理 / 高 / **已授权编码并实现 · 技术验证部分通过，待验收**（2026-12-24 用户「授权编码实现」）/ 后端三题取样与指纹库比对已实现。
- 目标：作为在设置里核对模型的人，我希望用三道整数挑战把当前渠道的模型与指纹库比对，直接看到最可能的候选模型及其库内概率，以便判断我用的模型是否与预期一致。
- 本次包含：模型检测页改为「检测目标 → 三道挑战 → 指纹库候选」三段卡片与九个状态的 UI（UI-CR193-v4，含去掉客户端身份、换一组提示词、全部卡片定高、浮层锚定点击按钮附近、移除历史记录）；后端三题挑战生成、逐题取样、数字解析、复用内置指纹库与校准输出全量候选与库内概率；（不写检测历史）；真实组件与设计验证。
- 本次不包含：指纹库采集/扩充（沿用现有 81 身份库）、手动粘贴模式、分词器探测、历史记录（v4 已移除）与旧 20 针历史迁移展示、发布与替换便携版。
- 验收标准：设计层 [AC-CR193-01～10](../../PRD/CR-193-模型检测改为三题整数指纹比对.md#3-验收标准)；编码阶段追加 AC-CR193-11。
- 方案：[UI-CR193-v4 设计说明](../../UI/文档/UI-CR193-模型检测三题指纹重设计.md) · [LLD-CR193](../../LLD/LLD-CR193-模型检测三题整数指纹实现方案.md) · [DB-CR193（已撤销）](../../DB/DB-CR193-模型检测三题指纹历史数据设计.md)。
- UI 准入（涉及界面时）：场景 SC-193-01～08（空闲、取样中、已出结果、置信度不足、证据不足、不像语言模型回答、样本分布异常、配置读取失败）+ 原题浮层锚定、全部候选浮层锚定、换一组提示词、深色与 390 窄屏；可视设计资源 [docs/UI/probe-cr193/index.html](../../UI/probe-cr193/index.html)，版本 UI-CR193-v4，SHA-256 `BFB59786953A43E99C14BAF79ABEACE5D5C5016C33CD1CB2037BFC3E4FFF209B`；覆盖核对与准入记录见 UI 设计 §3/§5；确认/执行授权：2026-12-24 用户「授权编码实现」（设计稿先于软件，SHA-256 见上）；先设计后软件：UI-CR193-v1→v2 设计稿与验证先行，随后落地 `SettingsModelProbe.tsx` 与后端；对照验证：`scripts/verify-cr193-software.mjs` 用真实组件按相同视口/主题/夹具验证固定几何与各状态，软件截图见 `docs/Test/screenshots/cr193-software/`（真实 Tauri 桌面与设计逐像素对照未执行）。
- 实现位置：`src/modules/settings/SettingsModelProbe.tsx`（重写）、`src/modules/settings/cr193-probe.css`（新）、`src/modules/settings/index.tsx`（页头说明）、`src/api/index.ts`（`modelDetectChallenges / modelDetectRun / modelDetectCancel` 与类型；历史 API 已移除）、`src-tauri/src/commands/model_probe/detect.rs`（新）、`src-tauri/src/commands/model_probe/fingerprint/mod.rs`（`detect`）、`src-tauri/src/commands/model_probe.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/db.rs`（v4 已撤销历史表迁移）。
- 验证结果：设计稿 **55/55 通过**（[cr193-design-results.json](../../Test/cr193-design-results.json)）；真实组件（esbuild + Playwright，`__ipc` 模拟）**34/34 通过**（[cr193-software-results.json](../../Test/cr193-software-results.json)，截图 `docs/Test/screenshots/cr193-software/`），覆盖初始待发送、换一组提示词、取样中、已出结果、原题浮层锚定按钮附近、全部候选浮层锚定按钮上方、置信度不足、证据不足、不像语言模型回答、分布异常与单题更换、深色、390×844 及固定几何 122/180·130/226/544；`tsc --noEmit` 0、`vite build` 通过、`cargo check --lib` 通过、新增 Rust 单测编译通过但本机 0xC0000139 **未执行**。详见 [REPORT-CR193](../../Test/REPORT-CR193-模型检测三题指纹实现验证.md)。
- 验收结论及依据：**待验收**（实现完成、前端组件与设计验证通过；Rust 新增单测未执行、真实 Tauri/供应商/指纹库识别率未验证，需用户验收）。
- 阻塞、遗留事项和下一步：真实供应商三题取样与真实指纹库识别率需在可联网/可运行 Rust 测试的环境验收；Q1（指纹库是否扩充）与 Q3（手动粘贴模式）如需要另立增量；未发布、未替换便携版。
- 2026-12-24 · v4（用户「历史记录删除，不需要了」）：移除历史记录按钮/下拉/回看与检测历史写入；设计稿 55/55、真实组件 34/34；无新增后端表。

<a id="cr-201提示行移除与单题重试2026-12-25仅需求设计"></a>

## CR-201：模型检测移除状态提示行与单题重试（2026-12-25，已授权编码并实现 · 隔离验证 86/86 · 待验收）

- 来源：用户 2026-12-25 原文「2. 模型检测中，供应商选择下面不要，挑战中/2 道有效，1 道未通过 等一系列提示。三道挑战中，一个失败了，点击重试，我只想重试这个挑战，导致了全部重试」。复用 FEAT-014／STORY-247，不新建业务层级。
- 本次包含：
  1. 检测目标卡移除底部常规状态提示行（`.cfg-meta`：先选择供应商/正在发送挑战…/1 道有效，2 道未通过/三道挑战均已取样完成/已更换提示词… 等，包含原 `SettingsModelProbe.tsx` 的 `metaText`／`metaLine` 输出）；配置读取失败告警（`role=alert` + 重试）保留；挑战卡头「x / 3 有效」与结果卡「有效样本 x / 3」保留。检测目标卡正常态高度 122 → 100px，错误态 122px；页面 522/544px；其他卡片定高不变。
  2. 单题重试：点击失败/无效挑战的「重试」只重发该题（同题面同数量），不改题、不清空或重跑其他两题；重试期间仅该卡取样中，结果卡显示「正在重试第 N 题…」等待态；完成后自动重算结果（三题有效出置信度，否则保持部分排名）。分布异常「更换第 N 题并重测」仅替换该题题面并只重试该题；「换一组提示词」仍整组替换并清空。
- 设计：[UI-CR193-v5](../../UI/文档/UI-CR193-模型检测三题指纹重设计.md)；可操作原型 `仿真原型UI.html?design=probe-cr193`（新增 `scene=one-failed`，`renderConfig` 无状态行、`startSingleRetry` 演示单题重试）。
- 方案：[LLD-CR193 CR-201 增量](../../LLD/LLD-CR193-模型检测三题整数指纹实现方案.md)（单题重试接口契约与前端合并策略）；无数据模型/迁移变更。
- 验收标准（单源）：[AC-CR201-08～12](../../PRD/CR-201-工作区默认项目与模型交互调整.md#32-验收标准部分-b)。
- 状态：**已授权编码并实现 · 隔离验证 86/86 · 待验收**（2026-12-25 用户回复「授权编码」）。实现位置：`src/modules/settings/SettingsModelProbe.tsx`（移除 `metaText`/`metaLine` 与 `.cr193-cfg-meta` 常规输出、`providerNotice` 改 toast、错误仅保留 `.cr193-cfg-alert[role=alert]`+重试、单题重试 `retrySingleChallenge`、分布异常 `rerollSingleAndRetry`、「换一组提示词」整组回归）、`src/modules/settings/cr193-probe.css`（100/122、522/544 与 `has-alert`、`.cr193-cfg-alert`、≤720 自适应）、`src/api/index.ts`（`modelDetectRetry`）、`src-tauri/src/commands/model_probe/detect.rs`（`model_detect_retry` 命令 + `validate_retry_index`/`validate_retry_challenge` + `model_detect_run` 缓存）、`src-tauri/src/commands/model_probe/fingerprint/mod.rs`（抽出 `sample_challenge`/`rank_outputs`/`detect_capture`、新增有界内存 `DetectCarry`（≤8）与 `retry_detect`、`remember_detect`）、`src-tauri/src/lib.rs`（注册 `model_detect_retry`）。
- 验证结果（本包）：`node scripts/verify-cr201-model-software.mjs` **86/86 checks、0 页面脚本异常、41 截图**（`docs/Test/cr201-model-software-results.json`、`docs/Test/screenshots/cr201-model-software/`）：常规状态无状态提示行；错误态告警+重试且几何 122/544；正常几何 100/180·130/226/522；`one-failed` 单题重试仅第 2 题取样中、第 1/3 题逐项不变、等待态文案、完成后仅第 2 题有效并恢复置信度；重试仍失败维持部分排名；分布异常只换并重试第 2 题；换一组提示词整组回归；1440×900 浅/深、390×844 无溢出；候选浮层 `UI-SCROLL-001` 动态三态。`npx tsc --noEmit` exit 0；`cargo check --lib --offline` exit 0；`cargo test --lib --offline --no-run` 编译通过（含新增 `retry_*`/`detect_carry_*`/`retry_index_and_single_challenge_*` 单测，Executable 已生成）。详见 [REPORT-CR201-模型软件实现验证](../../Test/REPORT-CR201-模型软件实现验证.md)。
- 未验证边界：Rust 新增单测未实际运行（用户 2026-12-25 收口指示停止长测试等待；本机历史 `0xC0000139` 风险）；`npm run build`（Vite 构建）未执行；真实 Tauri/WebView2、真实 SQLite、真实供应商单题重试与取消、逐像素视觉对照与用户验收均未执行。设计对照差异：重试中该卡沿用既有「正在发送题目并等待作答… + 停止」而非原型的「已接收 N 个整数」（后端无逐字计数事件）；未做逐像素/图像 diff。**待验收**，不代表用户已验收；未 commit/push/打包/替换便携版。
- 2026-12-28 · 模型检测后端取样稳定性修复（用户「授权针对模型检测的正式代码修复」）：按 [LLD-CR193 稳定性修复节](../../LLD/LLD-CR193-模型检测三题整数指纹实现方案.md#稳定性与取样失败修复2026-12-28用户明确授权针对模型检测的正式代码修复) 修复输出预算过小（普通 4096 / 推理 6144）、多级前缀与思考模型识别、Responses 采样档位回退及 400 不支持推理参数自动降级重试、超时提升至 120s 与流式读超时准确归类 `TIMEOUT`、短占位密钥脱敏误伤、前导范围复述 `"1-355"` 误杀及思考耗尽可诊断提示。`cargo check --lib --offline` 与 `cargo check --lib --tests --offline` 通过（exit 0）；`cargo test --lib model_probe --offline` 本机 300s 编译链接超时未完成运行；真实桌面/供应商取样与便携版替换未执行，保持**待验收**。

<a id="cr-224"></a>

## CR-224：模型检测后端接入官方 lmfpd 引擎与参考数据（2026-12-30，已授权编码 · 实现与验证中）

- 来源与确认依据：用户 2026-12-30 原文「我在 https://lm.ikale.io/ 这个平台上测试的指纹，跟在设置->模型检测中测试的结果完全不一样，实在不行，直接用他的接口，但是密钥不要给他，他的文档有写 https://lm.ikale.io/docs/web 你找一个合适的方式接入」。复用 FEAT-014／STORY-247，不新建业务层级；授权范围＝后端接入官方 `lmfpd` 引擎与参考数据，密钥保持本地。
- 本次包含：① 依赖 `lmfpd = 0.4.0`（MIT）；② 官方 `generate_challenges(3)` 出题与 11 语言标签；③ 官方 `build_request` 请求体 + 本机供应商配置/密钥直接发送（不经过第三方代理）；④ 官方参考数据/检测器下载缓存与 `Detector::analyze` 排名/校准；⑤ 官方宽松取样判定（接受写够数量即截断、取消负数/科学记数法整段拒绝）；⑥ 既有报告契约、单题重试内存会话、取消与 429 行为保持；⑦ 旧 20 针与前端界面不动。
- 设计：无界面布局/样式/交互/前端文案变更（语言标签按现行设计「中文 / English 等」动态展示官方 11 语言）；后端方案见 [LLD-CR224](../../LLD/LLD-CR224-模型检测接入官方lmfpd引擎实现方案.md)；DB 不适用（不落库、无迁移）。
- 验收标准（单源）：[AC-CR224-01～09](../../PRD/CR-224-模型检测接入官方lmfpd引擎与参考数据.md#4-验收标准)。
- 实现位置：`src-tauri/Cargo.toml`、`src-tauri/src/commands/model_probe/detect.rs`、新增 `src-tauri/src/commands/model_probe/lmfpd_detect.rs`、`src-tauri/src/commands/model_probe.rs`（模块声明）。
- 状态：**已授权编码已实现 · 技术验证部分通过 · 待验收**（2026-12-30）。验证：`cargo check --lib --offline` exit 0；`npx tsc --noEmit` exit 0；官方 SDK 0.4.0 冒烟加载 `built_at=2026-12-27T08:59:18.383Z` 参考数据（90 模型）并完成挑战/请求体/分析；`cargo check --lib --tests` 因无关既有 `fs_ops.rs:438/439` 测试编译错误未通过，临时副本中新增 `lmfpd_detect` 单测编译通过但本机测试二进制 `0xC0000139` 未执行。真实供应商端到端、lm.ikale.io 同模型并排对照、桌面与用户验收未执行，见 [REPORT-CR224](../../Test/REPORT-CR224-模型检测接入官方lmfpd引擎验证.md)。

<a id="cr226"></a>

## CR-226：候选悬浮全名、移除全部候选、元信息换位与近 20 次历史记录（2026-12-30，已授权编码并实现 · 待验收）

- 来源与确认依据：用户 2026-12-30 原文「2. 模型检测：检测结果，名称过长会显示 ... 但是鼠标悬浮没有显示全名…右侧的查看全部 n 个候选模型也不用… 3. 模型检测：还是需要历史记录，记录近20次的检测记录，点击记录后，回显到现在的显示区，有效样本 3 / 3 · 用时 58.6s 移动到 挑战 3 / 3 有效 的位置，历史记录的按钮放到他的位置」；问答确认：候选保持「第一候选 + 其余到第 5 名」，历史记录持久保存到应用数据库并仅保留最近 20 条，点击记录整次检测全部回显，同时授权按设计修改正式软件。复用 FEAT-014／STORY-247。
- 本次包含：① 移除「查看全部 N 个候选」按钮与全部候选浮层，保留第一候选 + 第 2–5 名（最多 4 行）+ 其余汇总行（候选不足 5 个不补位、无剩余不显示汇总），结果卡 226px 定高不变；② 第一候选名/候选行模型名/家族/历史行名称加原生 `title` 完整文本，悬浮显示全名；③ 「有效样本 X / 3」及 `· 用时 T`（complete/not_model）或 `· 仅排名`（其它已结束状态）/取样中当前有效数移到三道挑战标题右侧「换一组提示词」左边，取代「X / 3 有效」；④ 指纹库候选标题行右侧改放「历史记录」按钮（待检测空态亦渲染结果标题行与按钮，运行中禁用，回看态激活样式）；⑤ 后端持久化历史记录到应用数据库 `model_detect_history`（复用 CR-193 v1 同名表结构，`SCHEMA_VERSION` 7→8 幂等补建，仅保留最近 20 条，单题重试/更换题重测按同一次 runId 更新原记录）；⑥ 历史记录浮层（最近 20 条摘要、倒序、当前回看高亮、加载/空/失败可重试、锚定历史按钮附近、UI-SCROLL-001 700ms、不改卡片尺寸）、点击记录整次回显（三道挑战 + 指纹库候选 + 有效样本/用时）、回看只读、信息条与「退出回看」、「换一组提示词」/重新检测退出回看。
- 本次不包含：候选补位到第 6–7 行、恢复全部候选浮层、独立历史页面/搜索/删除/清空、旧 20 针 `model_probe_history` 展示或迁移、检测算法/挑战题面/指纹库/置信度口径变更、卡片定高变更。
- 设计：[UI-CR226-v1](../../UI/文档/UI-CR226-设置导航名称与模型检测结果及历史记录设计.md)（原型 `docs/UI/probe-cr193/index.html`，`?design=probe-cr193`；新增 `hist=open|empty|error|loading|view`、`hi=0..7`、`scene=longname`）；方案：[LLD-CR226](../../LLD/LLD-CR226-设置导航名称与模型检测结果及历史记录调整实现方案.md)；数据：[DB-CR226](../../DB/DB-CR226-模型检测历史记录数据设计.md)。
- 验收标准（单源）：[AC-CR226-03～14](../../PRD/CR-226-设置导航名称与模型检测结果及历史记录调整.md)。
- 实现位置：`src/modules/settings/SettingsModelProbe.tsx`、`src/modules/settings/cr193-probe.css`、`src/api/index.ts`、`src-tauri/src/db.rs`、`src-tauri/src/commands/model_probe/detect.rs`、`src-tauri/src/lib.rs`。
- 验证结果：设计验证 `node scripts/verify-cr226-design.mjs` **68/68、0 页面异常、23 图**（[REPORT-CR226-设计验证](../../Test/REPORT-CR226-设计验证.md)）；软件隔离验证 `node scripts/verify-cr226-software.mjs` **42/42、0 页面异常、17 图**（[REPORT-CR226-软件实现验证](../../Test/REPORT-CR226-软件实现验证.md)／`docs/Test/cr226-software-results.json`），覆盖元信息换位、无全部候选浮层、`title` 全名与真实省略、历史浮层 20 条上限/加载/空/失败重试/锚定/UI-SCROLL-001 三态、点击整次回显与只读、退出回看、重新匹配按钮（可用/禁用/匹配中/成功/失败/不重发挑战/同记录更新/回看只读）、单题重试更新同一条历史记录（同 id、createdAt 不变、state/valid/duration 更新）、深浅主题与 390 窄屏；CR-201 回归：`node scripts/verify-cr201-model-software.mjs` **87/87、0 页面异常、41 图**，`node scripts/verify-cr201-design.mjs` **71/71、0 页面异常、29 图**；`tsc --noEmit` exit 0、`npm run build` 成功（1m21s）；`cargo check --lib --offline` 在追加重新匹配前通过（1m16s），追加后被并行未提交的 `src/commands/orchestration/scope.rs:413` 类型错误阻断（仅 1 处、非本次文件，未报本次新增代码错误）。**未验证**：`cargo check --lib --tests --offline` 被既有无关 `src/commands/fs_ops.rs:440/441` 类型错误阻断，`detect.rs` 新增 2 项历史单测未运行；真实 SQLite v7→v8 迁移/重启持久化、真实 Tauri/WebView2 原生 `title` 悬浮外观、真实供应商与用户验收未执行。已知差异：窄屏软件沿用既有顶部横向导航条（设计稿 390 下隐藏左栏）；详见验证报告 §4。
- 状态：已授权编码并实现 · 待验收（未发布、未替换便携版）。变更：撤销 CR-193 v4「不写检测历史」在当前版本上的结论，恢复持久化近 20 次只读回看；旧 20 针历史仍不展示。
- 2026-12-30 追加「重新匹配」按钮（用户「增加一个匹配按钮…初步想放到指纹库候选这里」；问答确认：保留自动匹配 + 手动重算、指纹库候选标题行「历史记录」左侧、主导样阶段结束就可用、同时授权按设计修改正式软件）：无报告时显示「匹配」禁用，已有报告且主导样结束且 ≥1 道有效样本时显示「重新匹配」可用，取样中/单题重试中禁用，历史回看态只读禁用（title 说明）；点击调用新增后端 `model_detect_match` → `lmfpd_detect::rematch_detect`，只读内存检测会话 `DETECT_CARRY` 中该 run 的已缓存 outputs/samples 重新 `rank_outputs`，**不调用 `sample_challenge`、不向供应商发送请求**，不改变题面/有效整数/runId；匹配中按钮「匹配中…」禁用、结果区不进入等待态、卡片定高不变；成功后按结果提示并写回同一条历史记录（同 id/createdAt），会话过期或无有效样本时提示错误并保持原结果与历史。验证：设计 68/68（23 图，新增 `11b-match-busy-light.png`、`12b-match-busy-param-light.png`）、软件 42/42（17 图，新增 `03b-match-busy-light-1440.png`；检查 `model_detect_match` 调用 runId 一致、run 次数与题面不变、历史仍 1 条、匹配中/失败/回看只读/重试中禁用），CR-201 回归仍 87/87 与 71/71；`tsc --noEmit` exit 0、`npm run build` 成功。未验证：`rematch_detect` 的 Rust 运行时与真实供应商端到端（库/测试目标被上述无关编译错误阻断），真实桌面与用户验收未执行。
