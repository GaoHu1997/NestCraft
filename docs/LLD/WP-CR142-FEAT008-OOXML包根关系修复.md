# WP-CR142-FEAT008：OOXML 包根内部关系解析修复

- 身份：`projectId=AI_Delelovelop`、`featureId=FEAT-008`，执行者 `cr142-parser008`；仅本 Feature 的确定性解析上游缺陷。
- 授权：[CR-142](../PRD/CR-142-知识库编辑器与Office打开四项修正.md) 用户明确「word/ppt/pdf/excle也需要，授权编码」。本修复是四格式自动卡片承诺的必要依赖，不扩权限、外发、模型、平台或用户界面。
- 归属：[FEAT-008](../Plan/Feature/FEAT-008-项目知识授权与只读检索.md)／STORY-036 的 CR-117 多格式 canonical 解析；契约复用[解析与代际方案](LLD-FEAT-008-本地知识索引与按需检索.md)。跨域消费者 FEAT-045/STORY-179 由 lead 协调，不修改其卡片源码。
- 允许写：`src-tauri/src/commands/kb_parser.rs`、`kb_parser_tests.rs`、本包专属脚本/报告。不得写 Reader、CardGraph、lib、共享 PRD/Story/索引。不提交、推送、发布、替换便携版、迁移或读取真实知识库。

## 1. 已复现事实

现行 `target()` 将所有前导 `/` 当外部绝对路径拒绝。合法 openpyxl 合成 XLSX 的内部 worksheet Relationship 使用 `/xl/worksheets/sheet1.xml`（包根相对 URI），真实原生索引因此记录 `coverage=failed` 和 `RESTRICTED: 外部或绝对部件路径`，后续卡片仅得到 metadata 并报 `KB_CARD_SOURCE_PENDING`。其他四格式正文/卡片已成功。证据：[真实 XLSX 与只读数据库诊断](../Test/cr142-feat045/native/2026-12-07T15-45-36-321Z/xlsx-failure-readonly.json)。不改夹具关系以绕过正式缺陷。

## 2. 最小方案与边界（编码前）

1. `TargetMode=External` 保持跳过、不访问网络或文件；内部关系仅映射到已经安全读取的 ZIP 部件集合。
2. 内部 target 允许单个前导 `/`，从包根开始规范化；普通相对 target 从关系源部件的父目录解析。结果仍是不含前导 `/` 的 ZIP 内部部件名，绝不作为 Windows/OS 文件路径打开。
3. 继续拒绝 `//` UNC、冒号/协议/盘符、反斜杠、NUL、空白/空 target、根路径或归一化为空的 target、真正 `..` 根越界、无效重复分隔符。允许不越界的相对 `../` 和 `./`；不解码百分号来扩安全含义。
4. 不修改 ZIP 路径/重复条目、CRC、展开预算、取消、XML DTD/namespace 或公式不执行规则。包根与相对关系均通过同一个 `target()` 入口；PPTX 同构关系也获同一修正。
5. 先新增现有合法 openpyxl 文件调用真实 `parse()` 的红测，再最小修改 target；补直接相对/根路径矩阵、恶意 target 与外部关系跳过反例，跑全部既有 parser 测试。

## 3. 解析版本与旧失败复用

已读 `kb_snapshot.rs` 788～797：结构化文件每次构建先执行生产 `parser::parse()` 得到 coverage，再用 sourceHash/size、parser/chunker/encoding/context/options 和 **coverage** 查复用。旧 failed 文件修复后解析为 text_ready，因此不命中旧 failed 复用键，会创建新的 parse/body；无需改 snapshot 的全库 `canonical-text-pdf-ooxml-v2`，避免强制将所有历史好代变未知版本。本次不变 canonical 的正文/locator/分片规则，只修合法关系识别范围。parser 模块未消费的 VERSION 不为形式而更改。

此验证已由 lead/cards-native 在原隔离失败 smoke 库、原件SHA/size/stat不变条件下重启修复候选并重 index 实际通过：generation1→2，原XLSX failed→text_ready/新parse，旧4卡ID保留、总5卡/5权威文件/5完成回执done。[恢复汇总](../Test/cr142-feat045/native/2026-12-07T16-34-58-009Z/recovery-summary.json)与原生7/7结果见专属报告；不是仅新库成功，不推广为所有历史用户库升级。不会自动操作用户真实库。

## 4. UI / DB / 验证方法

- UI 不适用：没有新可见控件、文案、样式或交互，不修改设计与滚动容器。UI-SCROLL-001原约束保持，解析测试不代替滚动验收。
- DB 不新增表/字段/迁移；使用既有 coverage 与 parseGeneration 的代际发布/复用契约。
- 定向执行器直接加载原生产 `kb_parser.rs` 与其完整测试，切片依赖取 `kb_index.rs` 原纯函数整段，使用既有固定库 rlib；不替换 target、XML/ZIP/PDF 或 chunker 算法。保存 red/green 各源 SHA、编译/测试日志、退出码。
- 整仓/原生更新由 lead 统一构建，避免额外全仓 Cargo 争锁。最终专属报告记录实际结果、冻结 SHA 与尚待整链证据。

## 5. 状态

最小修复与定向回归已完成、两源保持冻结：红测17项11通过/6失败，最终绿测17/17、exit0，包含全部11项既有parser回归和未修改的原openpyxl文件真实parse。新候选已统一构建，新库五格式与旧失败smoke库重index更新链分别原生7/7通过；原件不变、coverage/parse代更新及卡片保留已核对。实际命令、源hash、diff与原生证据见[专属报告](../Test/REPORT-CR142-FEAT008-OOXML包根关系验证.md)。仅补两份专属文档，未改source/用户库；未用户验收/发布，不标整个CR142完成。
