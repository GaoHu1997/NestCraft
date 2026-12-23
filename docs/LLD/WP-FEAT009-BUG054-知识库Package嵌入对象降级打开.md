# WP-FEAT009-BUG054：知识库 Package 嵌入对象降级打开（单特性执行工作包）

- projectId：`NestCraft@D:\github\AI_Delelovelop`；featureId：`FEAT-009`（本次唯一 Feature，不实现其它 Feature）。
- 工作层级：正式实现（STORY-180 兼容边界缺陷修复）＋同批需求／方案／验证记录。
- Story / AC：STORY-180「BUG-054」段 `AC-STORY-180-BUG054-01～06`，继承 AC-STORY-180-01～09 的安全与恢复边界。
- 授权：沿用 CR-142 2026-12-07 正式编码授权（STORY-178～181，含 STORY-180，后续「继续」继承）与 2026-12-20 发布验收修复授权；2026-12-21 用户反馈「知识库仍然存在打不开docx」及报错 `UNSUPPORTED_RESTRICTED: 嵌入对象受限：OLE对象类型未知或不唯一（部件：word/embeddings/oleObject1.bin）`。不包含 git push、发版、替换便携版、执行嵌入对象。
- 来源与需求：[BUG-054](../PRD/BUG-054-知识库Package嵌入对象docx打开受限.md)；有效设计：沿用 [UI-CR142-v2](../UI/文档/UI-CR142-知识库四项修正.md) SC-BUG022-05（无视觉变更）；方案：[LLD-CR142 §5.2](LLD-CR142-知识库四项修正实现方案.md#52-bug-054packageole10native惰性对象)。
- 起始基线：`main@a34348d` + 工作区已有未提交改动（其它 Feature/文档/发布材料均非本包所有，不修改、不回退）。`kb_openxml_parts.rs` 与 `kb_preview.rs`、`kb_office_ole.rs` 起始与 HEAD 一致。

## 允许修改／新增文件

- `src-tauri/src/commands/kb_openxml_parts.rs`：Package 分类与 `\x01Ole10Native` 有界结构校验（仅此生产文件）。
- `src-tauri/src/commands/kb_openxml_embedded_tests.rs` 与／或 `src-tauri/src/commands/kb_office_ole_tests.rs`：合成 Package CFB 夹具、反例矩阵、prepare/restore 回归；真实样件本地验证为 `#[ignore]` 环境变量测试。
- `docs/PRD/BUG-054-*.md`、`docs/Plan/Story/STORY-180-*.md`（BUG-054 段）、`docs/LLD/LLD-CR142-知识库四项修正实现方案.md`（§5.2）、本工作包、`docs/Test/REPORT-BUG054-*.md`、必要的 `docs/README.md`／`docs/需求汇总.md` 状态行。
- 不改：`kb_office_ole.rs` 占位/恢复协议、前端/UI 资源、IPC、DB、依赖、构建产物、便携版；不提交或推送代码。临时诊断脚本/载荷仅放 `docs/tmp/` 并在交付前清理。

## 义务清单（编码前）

| 编号 | 义务与基准源 | 实现／验证 |
| --- | --- | --- |
| AC-01 | 含受检 Package `word/embeddings/oleObject1.bin` 的 docx 只读打开；占位沿用 SC-BUG022-05 文案；正文可读 | `validate_ole` Package 分支；`kb_preview::check_openxml_package`；合成 docx + 用户真实 docx `check`/`prepare` |
| AC-02 | 离线副本移除 OLE 部件/关系/可实例化节点；原件字节与 SHA-256 不变；不执行载荷 | 复用 `prepare`；检查离线副本无 `embeddings`、含占位文案、无 `ProgID="Package"`；原件前后 hash 比对 |
| AC-03 | prepare→restore 输出 OLE 字节逐字一致、对象节点/关系恢复、输出包通过 check 并可再次 prepare | Rust 回归测试；用户真实 docx 临时副本 prepare→restore→check→prepare |
| AC-04 | 反例继续拒绝：未知 CLSID/类型、Ole10Native 缺失、flags≠2、长度/字符串/临时路径/数据越界、宏/ActiveX/活动链接/未知流 | 新增 Rust 单测矩阵，断言错误原因包含 `OLE包对象`/`OLE对象类型未知或不唯一` 等具体原因 |
| AC-05 | 既有 Word/Excel OLE、ZIP 嵌入包、BUG-022 反例回归不退化 | 运行 `kb_openxml_embedded_tests` 与 `kb_office_ole_tests` 定向全部测试 |
| AC-06 | 记录真实文件路径/哈希与结果；不把用户文件或载荷复制进仓库与正式文档 | 验证报告写路径/大小/SHA-256 与执行命令；真实载荷诊断副本仅 `docs/tmp/` 并在交付前删除 |
| UI／DB／权限 | 无新界面、无新 DB 字段、无权限/IPC 变更 | 不适用；沿用 UI-CR142-v2 占位；无滚动区域新增（`UI-SCROLL-001` 不适用，仅静态占位） |

## 执行顺序与验证门槛

1. 先登记 BUG-054／STORY-180 增补 AC／LLD §5.2／本工作包（先需求设计，后代码）。
2. 修改 `kb_openxml_parts.rs`：Package 分类 + `\x01Ole10Native` 严格结构校验；不降低既有安全门禁。
3. 增补合成 CFB Package 测试夹具与反例矩阵、prepare/restore 往返测试；`cargo test` 定向运行 `kb_openxml_embedded_tests`（含 `ole_tests`）。
4. 以用户真实 docx 的临时副本运行 `check`/`prepare`/`restore` 本地验证（测试用 `#[ignore]` + 环境变量，不复制用户文件进仓库），记录原件 hash 前后一致与输出包校验。
5. 更新 BUG-054／STORY-180／验证报告／导航状态；最终 diff 审查仅含本包文件。未验证项（真实 Tauri 桌面端、真实 OnlyOffice 内核转换、便携版重建、用户验收）如实保留。

## 实际执行结果

- 已完成：先登记 BUG-054／STORY-180 增补 AC／LLD §5.2／本工作包，再修改 `kb_openxml_parts.rs`（Package 分类 + `validate_package_native` 有界校验）并新增合成反例/三格式 roundtrip/真实样件环境变量测试。
- 验证：`cargo test --lib --no-run` exit 0；`bug054` **2 passed / 0 failed / 2 ignored**；`embedded_tests` **35 passed / 0 failed / 6 ignored**；`knowledge::preview` **64 passed / 0 failed / 6 ignored**；真实 `产品部术语字典修订.docx` `check→prepare→restore→check→prepare` 通过；隔离 x2t `open→save→restore→reopen` 通过（exit 0）。原件 SHA-256 `52FCFD80…BC5E83` 前后一致。
- 证据：[REPORT-BUG054](../Test/REPORT-BUG054-FEAT009-知识库Package嵌入对象降级打开验证.md)、`docs/Test/evidence-cr142/bug054-*.log`／`.json`。
- 未执行／未授权：真实 Tauri/WebView2 桌面点击、占位视觉对照、全量 Rust 测试、便携版重建/替换、git push／发布、用户验收。状态：已实现，定向验证通过，待用户验收。
