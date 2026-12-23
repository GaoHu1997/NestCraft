# BUG-054：知识库 Package（Ole10Native）嵌入对象 docx 仍被 OLE 类型校验拒绝

- 类型：缺陷（STORY-180 惰性 OLE 兼容边界未覆盖）。
- 状态：已实现，定向验证通过，待用户验收（2026-12-21）。
- 归属：[FEAT-009 知识库目录与正文阅读](../Plan/Feature/FEAT-009-知识库目录与正文阅读.md)／[STORY-180](../Plan/Story/STORY-180-Office含嵌入对象文档降级打开.md)（BUG-054 段）。关联 [CR-142](../PRD/CR-142-知识库编辑器与Office打开四项修正.md) 第 3 条。
- 来源：2026-12-21 用户反馈「知识库仍然存在打不开docx」，并给出 `UNSUPPORTED_RESTRICTED: 嵌入对象受限：OLE对象类型未知或不唯一（部件：word/embeddings/oleObject1.bin）`。
- 授权依据：沿用 CR-142 2026-12-07 正式编码授权（STORY-178～181，含 STORY-180，后续「继续」继承）及 2026-12-20 发布验收修复授权「有问题就处理，授权你直接编码优化，直到满足发布要求，我只要结果」。本次只修复 STORY-180 已承诺的“合法 OLE 惰性对象可只读打开”，不扩展为执行/编辑嵌入对象，不替换便携版、不推送、不发布。
- 优先级：P1。
- 方案：[LLD-CR142 §5.2](../LLD/LLD-CR142-知识库四项修正实现方案.md#52-bug-054packageole10native惰性对象)；工作包：[WP-FEAT009-BUG054](../LLD/WP-FEAT009-BUG054-知识库Package嵌入对象降级打开.md)；验证记录：[REPORT-BUG054](../Test/REPORT-BUG054-FEAT009-知识库Package嵌入对象降级打开验证.md)。

## 1. 复现与现象

- 环境：便携版知识库（FEAT-009）中唯一的 docx：`D:\cofco\文档\work\中粮信托\产品部术语字典修订.docx`（3,190,958 字节）；`word/embeddings/oleObject1.bin` 1,068,032 字节。
- 实际：知识库打开该 docx 返回 `UNSUPPORTED_RESTRICTED: 嵌入对象受限：OLE对象类型未知或不唯一（部件：word/embeddings/oleObject1.bin）`。
- 预期：按 STORY-180 已确认的「只读可读 + 嵌入对象占位」，含合法惰性 OLE 对象的 docx 可以只读打开，正文可读，对象位置显示既有占位。

## 2. 根因

1. `src-tauri/src/commands/kb_openxml_parts.rs::validate_ole` 只把 CFB 根对象分类为「旧版 Word（有 `/WordDocument` 流）」或「旧版 Excel（有 `/Workbook` 或 `/Book` 流）」，两者都不是即返回「OLE对象类型未知或不唯一」。
2. 用户样件的 OLE 是 **OLE Package 对象**：根 CLSID `0003000C-0000-0000-C000-000000000046`，流仅 `\x01CompObj`、`\x01Ole10Native`、`\x03ObjInfo`，没有 `/WordDocument` 或 `/Workbook`；`\x01Ole10Native` 为嵌入的 PDF（flags=2 嵌入，data_size 1,056,210 字节，尾部带 Office 追加的路径元数据）。
3. 该对象在 Word 中为 `<w:object>` 内的 `<o:OLEObject Type="Embed" ProgID="Package" r:id="rId25"/>`，关系为内部 `oleObject`；预览图为 `word/media/image14.emf`（`rId26`，image 关系）。`kb_office_ole.rs::prepare` 的占位/恢复流程按关系与对象节点工作，不区分 Word/Excel 子类型；拒绝发生在 `validate_ole` 类型分类阶段。
4. STORY-180 现有记录把「未知 Package/Ole10Native 附件」列为保守拒绝的兼容边界；本次用户真实样件证明该边界会挡住已承诺的合法惰性 Package 对象，需要补齐受检支持，而不是取消安全门禁。

## 3. 范围与约束

- 仅扩展 `validate_ole`：在根 CLSID 为 Package、流白名单与 `\x01Ole10Native` 结构均通过校验时，把 Package 对象纳入既有「静态占位 + 保存逐字恢复」惰性流程；`prepare`/`restore` 的映射机制不改。
- Package 载荷仍是任意不透明数据（本次为 PDF），只做结构边界校验，不解包、不执行、不写入磁盘、不交给内核；不新增预览/双击打开/编辑嵌入对象。
- 继续拒绝：根 CLSID 不是 Package、`\x01Ole10Native` 缺失、flags 非嵌入（链接）、长度/字符串/临时路径/数据越界、任何未知流或存储（宏、ActiveX、`\x01Ole` 活动链接等）。
- 不修改 Word/Excel OLE、ZIP 嵌入包、外部更新关系等既有策略；不新增数据库字段、IPC 或 UI。
- 有效设计：沿用 [UI-CR142-v2](../UI/文档/UI-CR142-知识库四项修正.md) 的 SC-BUG022-05「嵌入式对象占位」（文案与外观不变，仅让该状态覆盖到 Package 对象）；无新增界面，无需修改 UI 设计稿。
- 不把用户真实文件复制进仓库或文档；真实文件只做本机只读验证并记录路径/哈希与结果。

## 4. 验收标准

单源为 [STORY-180 BUG-054 段](../Plan/Story/STORY-180-Office含嵌入对象文档降级打开.md#bug-054packageole10nativedocx-仍被类型校验拒绝2026-12-21) 的 `AC-STORY-180-BUG054-01～06`，本文件不重复维护。

## 5. 验证结果

见 [REPORT-BUG054](../Test/REPORT-BUG054-FEAT009-知识库Package嵌入对象降级打开验证.md)。摘要：`bug054` 合成回归 **2 passed / 0 failed / 2 ignored**；`embedded_tests` **35 passed / 0 failed / 6 ignored**；`knowledge::preview` **64 passed / 0 failed / 6 ignored**；用户真实 `产品部术语字典修订.docx` 的 `check`／`prepare`／`restore` 通过（原件 SHA-256 前后一致，OLE 部件逐字恢复）；隔离 x2t `open→save→restore→reopen` 通过（exit 0）。真实 Tauri/WebView2 桌面点击、占位视觉对照、全量 Rust 测试、便携版重建/发布未执行，不宣称用户验收通过。

## 6. 历史与边界

2026-12-07 CR-142／STORY-180 已确认「只读可读 + 嵌入对象占位」并授权编码，旧版 Word/Excel OLE 与 ZIP 嵌入包已实现；「未知 Package/Ole10Native 附件仍拒绝」是当时的保守边界。本次用户样件触发的 OLE Package 是该边界内的同一 Story 修复，不改变原需求范围，不修改历史验证结论。
