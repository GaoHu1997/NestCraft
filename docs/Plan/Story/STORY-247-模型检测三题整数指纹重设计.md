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
- 本次包含：模型检测页改为「检测目标 → 三道挑战 → 指纹库候选」三段卡片与九个状态的 UI（UI-CR193-v3，含去掉客户端身份、换一组提示词、全部卡片定高、浮层锚定点击按钮附近）；后端三题挑战生成、逐题取样、数字解析、复用内置指纹库与校准输出全量候选与库内概率；`model_detect_history` 历史表；真实组件与设计验证。
- 本次不包含：指纹库采集/扩充（沿用现有 81 身份库）、手动粘贴模式、分词器探测、旧 20 针历史迁移展示、发布与替换便携版。
- 验收标准：设计层 [AC-CR193-01～10](../../PRD/CR-193-模型检测改为三题整数指纹比对.md#3-验收标准)；编码阶段追加 AC-CR193-11。
- 方案：[UI-CR193-v2 设计说明](../../UI/文档/UI-CR193-模型检测三题指纹重设计.md) · [LLD-CR193](../../LLD/LLD-CR193-模型检测三题整数指纹实现方案.md) · [DB-CR193](../../DB/DB-CR193-模型检测三题指纹历史数据设计.md)。
- UI 准入（涉及界面时）：场景 SC-193-01～09（空闲、取样中、已出结果、置信度不足、证据不足、不像语言模型回答、样本分布异常、历史回看、配置读取失败）+ 原题对话框、全部候选浮层、换一组提示词、深色与 390 窄屏；可视设计资源 [docs/UI/probe-cr193/index.html](../../UI/probe-cr193/index.html)，版本 UI-CR193-v3，SHA-256 `EE71D7BDC8E12A5805C642F3402F639BCEDE1C18CC689502C68E030BD637DD83`；覆盖核对与准入记录见 UI 设计 §3/§5；确认/执行授权：2026-12-24 用户「授权编码实现」（设计稿先于软件，SHA-256 见上）；先设计后软件：UI-CR193-v1→v2 设计稿与验证先行，随后落地 `SettingsModelProbe.tsx` 与后端；对照验证：`scripts/verify-cr193-software.mjs` 用真实组件按相同视口/主题/夹具验证固定几何与各状态，软件截图见 `docs/Test/screenshots/cr193-software/`（真实 Tauri 桌面与设计逐像素对照未执行）。
- 实现位置：`src/modules/settings/SettingsModelProbe.tsx`（重写）、`src/modules/settings/cr193-probe.css`（新）、`src/modules/settings/index.tsx`（页头说明）、`src/api/index.ts`（`modelDetect*` 与类型）、`src-tauri/src/commands/model_probe/detect.rs`（新）、`src-tauri/src/commands/model_probe/fingerprint/mod.rs`（`detect`）、`src-tauri/src/commands/model_probe.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/db.rs`（`model_detect_history`）。
- 验证结果：设计稿 **63/63 通过**（[cr193-design-results.json](../../Test/cr193-design-results.json)）；真实组件（esbuild + Playwright，`__ipc` 模拟）**38/38 通过**（[cr193-software-results.json](../../Test/cr193-software-results.json)，截图 `docs/Test/screenshots/cr193-software/`），覆盖初始待发送、换一组提示词、取样中、已出结果、原题浮层锚定按钮附近、全部候选浮层锚定按钮上方、历史下拉与回看、置信度不足、证据不足、不像语言模型回答、分布异常与单题更换、深色、390×844 及固定几何 122/180·130/226/544；`tsc --noEmit` 0、`vite build` 通过、`cargo check --lib` 通过、新增 Rust 单测编译通过但本机 0xC0000139 **未执行**。详见 [REPORT-CR193](../../Test/REPORT-CR193-模型检测三题指纹实现验证.md)。
- 验收结论及依据：**待验收**（实现完成、前端组件与设计验证通过；Rust 新增单测未执行、真实 Tauri/供应商/指纹库识别率未验证，需用户验收）。
- 阻塞、遗留事项和下一步：真实供应商三题取样与真实指纹库识别率需在可联网/可运行 Rust 测试的环境验收；Q1（指纹库是否扩充）与 Q3（手动粘贴模式）如需要另立增量；未发布、未替换便携版。
