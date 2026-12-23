---
id: STORY-180
type: story
title: "Office 含嵌入对象文档降级打开"
parent: FEAT-009
---

# STORY-180：Office 含嵌入对象文档降级打开

- 类型：缺陷修复（校验粒度不足）；所属 [FEAT-009 知识库目录与正文阅读](../Feature/FEAT-009-知识库目录与正文阅读.md)／[CR-142](../../PRD/CR-142-知识库编辑器与Office打开四项修正.md)。
- 来源与确认依据：用户 2026-12-07「docx 打开提示：`UNSUPPORTED_RESTRICTED: 文档包含嵌入对象，当前不支持打开（部件：word/embeddings/oleObject1.bin）`」。同轮用户选择「只读可读 + 嵌入对象占位（推荐）」。**已获正式编码授权**（用户 2026-12-07 原话与范围见 CR-142 §首部，后续「继续」继承）。
- 负责人 / 优先级 / 状态 / 依赖：主代理 / P1 / **验证中** / 依赖 [BUG-022](STORY-014-服务器列表与知识库三栏阅读.md#bug-022office文档受限提示2026-12-01) 的包校验与离线副本设施、[CR-112](../../PRD/CR-112-知识库阅读与Office组件整合.md) 的 Office 阅读编辑契约。
- 目标：作为知识库使用者，我希望含嵌入式对象（如粘贴的 Excel 图表）的 Word 文档能正常打开阅读，以便不因为一个嵌入对象就整份打不开。

## 本次包含

1. **分类器扩展**：`kb_openxml_parts.rs` 新增 OLE 复合文档（CFB）识别与结构校验（头部签名、扇区表、FAT／MiniFAT、目录项），拒绝 VBA 工程流、ActiveX 控件流与外部链接。
2. **关系校验**：按实际类型/关系源/目标联合检查，只有生产支持且有静态替换/一对一恢复方案的对象才放行。受检白名单限旧版Word/Excel惰性流；未知Package/Ole10Native附件、外链或无可靠对象位置映射仍拒绝，详见报告兼容边界。
3. **校验放行**：`kb_preview.rs::check_openxml_package()` 的 `/embeddings/` 分支从「只认 ZIP 嵌入包」改为「ZIP 嵌入包递归检查 + OLE 复合文档结构校验」。
4. **内核副本去活化**：交给 ONLYOFFICE 的副本以格式合法的静态内容替代对象，保留原始对象/关系/位置映射；原件字节不变。不得零填伪造合法 CFB，活动对象不可交内核。保存须一对一核验恢复，无法证明即拒绝覆盖并保稿。
5. **阅读呈现**：文档中对象位置使用格式合法静态文本/形状显示「嵌入式对象 · 暂不支持预览」，隐藏身份只用于严格恢复；不将损坏二进制、内核空白或未实现宿主叠加冒充占位。实际视觉仍需验证。
6. **保存恢复**：签名保存时把原始 OLE 部件字节原样恢复回输出包并核验一致；无法确认一致时拒绝覆盖原件、保留编辑恢复副本。
7. **反例矩阵保持拒绝**：`vbaProject.bin`、`activeX/`、外部更新关系、DDE／OLE 活动外链、加密部件、伪装内容类型、CFB 头部伪造、扇区越界、目录项名含控制字符。
8. **三格式同构**：`word/embeddings/`、`ppt/embeddings/`、`xl/embeddings/` 走同一策略。

## 不包含

OLE 对象交互（不可双击打开、不可就地编辑）、宏执行、ActiveX、外部更新、DDE、加密文档支持、Office 内核替换或升级、文件大小上限变更、权限模型变更、安装版替换与发布。

## 验收标准

- AC-STORY-180-01：含 `word/embeddings/oleObject1.bin`（合法 OLE 复合文档）的 docx 可以只读打开，正文、表格、图片排版正确；不再返回「文档包含嵌入对象，当前不支持打开」。
- AC-STORY-180-02：嵌入对象位置显示「嵌入式对象 · 暂不支持预览」占位；不显示对象内部内容、不显示本地绝对路径、不可点击执行。
- AC-STORY-180-03：打开与阅读全程不访问外部文件、不发网络请求（探针收到零请求）；原件字节 SHA-256 前后一致。
- AC-STORY-180-04：编辑后签名保存，输出包中的 OLE 部件字节与原件逐字一致；重开输出包仍可阅读且占位一致；保存失败时保留恢复副本、不覆盖原件。
- AC-STORY-180-05：反例矩阵仍被拒绝——含 `vbaProject.bin`、`activeX/`、外部更新关系、DDE／OLE 活动外链、加密部件、伪装内容类型的样件全部返回具体受限原因与包内相对部件名。
- AC-STORY-180-06：CFB 结构损坏（头部签名伪造、扇区越界、FAT 循环、目录项名含控制字符）时拒绝打开并说明原因，不崩溃、不进入内核。
- AC-STORY-180-07：pptx／xlsx 同构部件（`ppt/embeddings/oleObject*.bin`、`xl/embeddings/oleObject*.bin`）行为与 docx 一致。
- AC-STORY-180-08：既有 BUG-022 全部 AC（AC-BUG-022-01～12）回归通过，不因本次放行而回退。
- AC-STORY-180-09：打开失败时错误区仍显示具体受限类型与部件名，按钮为「重新打开文档」「下载原件」，不诱导用户关闭保护。

## 方案

- [LLD-CR142 §5](../../LLD/LLD-CR142-知识库四项修正实现方案.md#5-第-3-条含-ole-嵌入对象的文档)。
- 实现位置：`src-tauri/src/commands/kb_openxml_parts.rs`（`ole_container`／`validate_ole`／`ole_relationship`）、`kb_preview.rs`（`check_openxml_package` 分支）、`kb_onlyoffice.rs`（副本去活化与保存恢复）、对应定向测试模块。
- 复用：BUG-022 v4 的「离线副本去活化 + 保存恢复原连接」骨架（`kb_office_chart_links.rs`）；`checkpoint()` 有界读取；既有包完整性检查。

## UI 准入

涉及界面：Office 阅读区中的嵌入对象占位、错误区文案。设计依据 [UI-BUG022-v1](../../UI/文档/UI-BUG022-Office受限部件提示.md) 的 SC-BUG022-01～04 与 UI-CR112-v3 的正常阅读／编辑界面。

本次**新增**「嵌入式对象占位」状态（SC-BUG022-05），在 [UI-CR142-v2](../../UI/文档/UI-CR142-知识库四项修正.md) 中补充，可操作场景见 [knowledge-cr142/index.html](../../UI/knowledge-cr142/index.html) 的「Office 嵌入对象」。

`UI-SCROLL-001` 适用性：Office 正文与错误长内容继续按需显示滚动条（初始隐藏、滚动显示、停止 700ms 隐藏）；占位本身无内部滚动。

## 验证结果

当前冻结源定向原生产模块 **41通过、0失败、4条件忽略**，实际签名输出恢复分支9/9（含native1f真实保存输出正例），真实 x2t DOCX/PPTX/XLSX 静态副本→保存→严格恢复→再准备/重读9次转换及小对象3次转换通过；相关证据和限制见[新签名静态规范化修复](../../Test/REPORT-CR142-STORY180-新签名静态规范化修复.md)与[host-save阶段](../../Test/evidence-cr142/ole180/host-save-normalization/result.json)。旧29/3点阶段及实际1f签名失败均保历史。此前[真实Tauri/ONLYOFFICE原生报告](../../Test/REPORT-CR142-STORY180-原生编辑保存.md)的Word/PPT/Excel三格式签名保存通过属旧视觉源历史，不能覆盖新源码，新候选7f60…Word真实保存复验进行中。独立审查已关闭小对象误拒/伪书签namespace/无关度量掩盖三项；small原96pt×48pt真实PDF图审末行裁剪已修并复验。VIS-STORY180-01仍未整体关闭：新候选Reader同条件视觉与真实签名、PPT/Excel当前仅LABEL的旧静态外观（有效设计900702…已备但源未实施）、全部原生滚动及实际用户样件未验，Story保持验证中。

## 待确认与下一步

- 已获用户明确授权；完成本 Feature 实现、隔离验证及设计对照，未用户验收。
- **未决 U2**：用户实际的 OLE 样件尚未取得。实现阶段需要用户提供该 docx（或经许可的脱敏样件）以复核真实内核渲染与占位外观；只有合成样件时须在验证报告中如实标注覆盖范围。
- 兼容限制：带legacyDrawing的Excel OLE、Word同run混正文及未知对象类继续保守拒绝；不降低安全门禁以承诺所有含OLE文档可读。真实占位视觉和用户样件核对尚未完成。

## BUG-054：Package（Ole10Native）docx 仍被类型校验拒绝（2026-12-21）

- 类型：缺陷（STORY-180 惰性 OLE 兼容边界未覆盖）；归属 FEAT-009／[BUG-054](../../PRD/BUG-054-知识库Package嵌入对象docx打开受限.md)。
- 来源与授权：2026-12-21 用户反馈「知识库仍然存在打不开docx」，报错 `UNSUPPORTED_RESTRICTED: 嵌入对象受限：OLE对象类型未知或不唯一（部件：word/embeddings/oleObject1.bin）`；沿用 CR-142 正式编码授权（STORY-178～181）与 2026-12-20 发布验收修复授权，仅修 STORY-180 范围内的 Package 惰性对象支持，不含执行/编辑嵌入对象、便携版替换或发布。
- 负责人 / 优先级 / 状态：主代理 / P1 / 已实现，定向验证通过，待用户验收（2026-12-21）。
- 本次包含：`kb_openxml_parts.rs::validate_ole` 在根 CLSID 为 OLE Package（`0003000C-0000-0000-C000-000000000046`）、流为 `\x01CompObj`／`\x01Ole10Native`／`\x03ObjInfo`（含既有 SummaryInformation 白名单）且 `\x01Ole10Native` 结构校验通过时，把 Package 对象纳入既有静态占位与逐字恢复流程；仅做结构边界校验，不解包、不执行、不落盘载荷。
- 不包含：嵌入对象双击打开／编辑、宏/ActiveX/外链、UI 新状态、DB 字段、IPC 变更、便携版重建或发布。占位沿用 [UI-CR142-v2](../../UI/文档/UI-CR142-知识库四项修正.md) 的 SC-BUG022-05，无新设计。
- 方案：[LLD-CR142 §5.2](../../LLD/LLD-CR142-知识库四项修正实现方案.md#52-bug-054packageole10native惰性对象)；工作包：[WP-FEAT009-BUG054](../../LLD/WP-FEAT009-BUG054-知识库Package嵌入对象降级打开.md)。

### 验收标准

- AC-STORY-180-BUG054-01：给定知识库中含 `word/embeddings/oleObject1.bin`（根 CLSID 为 Package、流为受检 `\x01Ole10Native` 嵌入包）的 docx，当打开文档时，不再返回「OLE对象类型未知或不唯一」；离线副本正文可读，对象位置显示「嵌入式对象 · 暂不支持预览」静态占位。
- AC-STORY-180-BUG054-02：离线副本不携带原 OLE 部件、OLE 关系与可实例化对象节点；打开前后原件字节与 SHA-256 不变，全程不执行嵌入载荷、不访问外部路径。
- AC-STORY-180-BUG054-03：`prepare` 后把离线副本作为已保存输入交给 `restore`，输出包的 OLE 部件字节与原件逐字一致，原对象节点/关系恢复，输出包通过既有 OpenXML 校验并仍可再次 prepare。
- AC-STORY-180-BUG054-04：反例继续拒绝并返回具体受限原因：非 Word/Excel/Package 的未知对象类型、根 CLSID 不是 Package、`\x01Ole10Native` 缺失、flags 非嵌入（链接）、长度/字符串/临时路径/数据越界、夹带宏/ActiveX/活动链接或未知流/存储。
- AC-STORY-180-BUG054-05：既有旧版 Word/Excel OLE、嵌入 ZIP 包、BUG-022 反例与 STORY-180 既有回归测试不退化。
- AC-STORY-180-BUG054-06：使用合成 Package 样件与用户真实 `产品部术语字典修订.docx` 的本机临时副本验证，记录真实文件路径/哈希与结果；不把用户文件或载荷复制进仓库与正式文档。

### 验证结果

见 [REPORT-BUG054](../../Test/REPORT-BUG054-FEAT009-知识库Package嵌入对象降级打开验证.md)。`bug054` 合成回归 **2 passed / 0 failed / 2 ignored**；`embedded_tests` **35 passed / 0 failed / 6 ignored**；`knowledge::preview` **64 passed / 0 failed / 6 ignored**；用户真实 docx 的 `check`／`prepare`／`restore` 通过且原件 SHA-256 不变；隔离 x2t `open→save→restore→reopen` exit 0、OLE 逐字恢复。真实 Tauri 桌面端用户验收、占位视觉对照、全量 Rust 测试、便携版重建与发布未执行。
