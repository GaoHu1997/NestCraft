# LLD-CR089：知识库图谱与本地语义实现

- 归属 FEAT-009／[STORY-014 CR-089](../Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#cr-089-图谱与本地语义)；[需求](../PRD/CR-089-知识库图谱与本地语义.md)／[DB](../DB/DB-CR089-知识库语义向量索引.md)／[UI](../UI/文档/UI-CR089-知识库图谱.md)。
- 版本 v1（2026-11-25）；**v2 已实现（2026-11-25，待验收）**。

## 0. 实际实现记录（v2）

- 图谱：`kb_graph.rs`（只读，depth 1-3，节点≤200/边≤400，未启用库报错，未解析用 `missing:<name>` 虚拟节点）；前端 `KnowledgeGraph.tsx` canvas 力导向、无新依赖；Reader 右栏新增「图谱」页签。
- 语义：`kb_semantic.rs` 用 `ort 2.0.0-rc.15`（load-dynamic）+ `tokenizers 0.21` + `ndarray 0.17`；模型 Xenova/bge-small-zh-v1.5 `model_quantized.onnx`（24,010,842B，sha256 15b717c3…）+ tokenizer.json；CLS+L2；int8 存 `kb_embed`；RRF k=60。
- 运行时：`onnxruntime.dll` 1.31.0（17,253,176B，sha256 0c42dc4e…），随模型目录放置；`ensure_model()` 自动设 `ORT_DYLIB_PATH`。**合计约 41.3MB，超出原 30MB 预算**，待用户确认。
- 接线：保存后同进程更新该篇向量（失败只记日志）；`lib.rs` 首启后台逐库建索引（可取消、进度日志）；`ai_tools` 的 `knowledge_search` 改为关键词+语义 RRF，返回 `semantic/degraded`；新增 `knowledge_links`、`knowledge_graph` 两个内置工具（projectId 注入）。
- 首次启动下载（用户选定「不打进安装包」）：`kb_semantic::install` 复用 `updater::accelerated_fetch`（候选源按序尝试、慢源 30 秒/512KiB 切源、单源 600 秒上限、SHA-256 落盘校验），模型走 hf-mirror 与 HF 双候选；onnxruntime.dll 用 `RangeReader`（Read+Seek over HTTP Range）**只取 NuGet 包中那一个条目**，实测 9,842,975 B / 4.3 秒，而非整包 159MB。安装位置为应用数据目录 `semantic-model`，启动时注入 `NESTCRAFT_EMBED_MODEL` 与 `ORT_DYLIB_PATH`。界面为 UI-CR089 SC-M01～M04 四态。
- 未做：Reader 搜索框语义徽标与索引进度 UI；真实 Tauri 端到端；万块性能实测。
- 验证：Rust 24 项（links5/graph7/tools6/semantic6）、图谱组件 19 项、`cargo check`/`npm run build` exit 0，见 [REPORT-CR089](../Test/REPORT-CR089-正式实现与验证.md)。

## 1. 现状与影响面

- 双链索引 `kb_link` 已由 CR-088 提供（解析/反链/改名修复），是图谱的唯一数据来源，**不新增推断**。
- 检索为「切块 + SQLite FTS5 + 中文 bigram」，模块头已声明不引入向量；本轮新增**独立**语义通道，不改变原关键词通道与既有接口语义。
- 不改 AI 授权、MCP 客户端、CR-084 预览与 Office 转换链路。

## 2. 图谱

- 接口 `kb_graph(libraryId, noteId?, depth=1..3, includeAttachments, onlyUnresolved)`：
  - 节点：`knowledge_note_index`（笔记）+ 可选目录清单中的附件；`id/label/path/kind/degree`，不含正文。
  - 边：`kb_link` 中 resolved 边；`onlyUnresolved` 时输出 `missing:<name>` 虚拟目标。
  - 预算：节点 ≤200、边 ≤400，超限 `truncated=true`；只读，库未启用直接报 `KB_LIBRARY_UNAVAILABLE`，不返回空图冒充成功。
- 前端 `KnowledgeGraph`：canvas 自实现力导向（斥力/弹簧/向心/阻尼），无第三方图库；拖拽平移、滚轮 0.3–3x、点选高亮邻接、双击展开、`onOpen` 回跳笔记；加载/空/截断/错误四态；遵循 UI-SCROLL-001。

## 3. 语义层

- **模型**：`bge-small-zh-v1.5`（512 维），int8 量化；ONNX 推理。模型与分词器
  随包或按 `scripts/prepare-semantic-model.mjs` 准备，**不入 git**；缺失返回 `SEMANTIC_MODEL_UNAVAILABLE`。
- **切块**：Markdown 按段落聚合到 200–400 字，块 key 稳定；与检索端一致。
- **向量**：int8 存 `kb_embed.vector`（长度=dim）；查询向量同样 int8；相似度=点积（等价余弦，因均已归一化）。
- **混合召回**：关键词 Top-20 + 语义 Top-20 → **RRF(k=60)** 融合；返回每条命中标注 `source=keyword|semantic|both`。
- **增量**：Markdown 保存成功后，同一事务内删旧行→编码新块写入；编码失败**不回滚正文保存**，仅标记语义待重建（与既有 `index_error` 同思路）。
- **首启后台建索引**：启动后台任务按库扫描，进度与可取消；不阻塞窗口；同一时刻单任务。
- **降级**：模型不可用/推理失败 → 关键词通道照常，结果标记 `semantic: unavailable` 与原因；不得静默冒充语义。

## 4. 内置工具（进程内）

`knowledge_search / knowledge_read / knowledge_links / knowledge_graph / knowledge_list`。统一：
- 校验库 `enabled=1`；带 `projectId` 时必须 `project_library_grant.readAllowed=1`，否则 `KB_ACCESS_DENIED`。
- 预算：read ≤64KiB、search/list ≤20 条、片段 ≤200 字、graph 节点 ≤50、边 ≤100。
- 不返回整篇正文；read 按偏移读文本并处理 UTF-8 边界；可被既有「工具开关」单独停用；调用留审计（可选文件，失败静默）。

## 5. 数据

见 [DB-CR089](../DB/DB-CR089-知识库语义向量索引.md)：`kb_embed` 派生表，`modelVersion` 变化视为失效。

## 6. 预算与目标

| 项 | 目标 |
| --- | --- |
| 安装包增量 | 模型 ≤30MB（int8）；推理运行时另计，优先纯 Rust 后端减少 DLL |
| 首次建索引 | 约 1 万块 CPU 2–4 分钟，后台可取消 |
| 查询延迟 | 语义 ≤30ms、混合 ≤60ms（万级块，暴力点积） |
| 内存 | 常驻 +80–150MB |

## 7. 验证

- 图谱：Rust 单测（depth/筛选/截断/未授权库）+ 真实组件 Playwright（节点边、选中、双击、筛选、空态、深色、390、滚动三态）。
- 语义：`sim("如何申请退款","退款流程是什么") > sim("如何申请退款","服务器磁盘告警")` 具体数值；临时库 `semantic_search("想退货怎么办")` 命中"退款"笔记；降级路径。
- 工具：未授权拒绝、read 截断与多字节边界、graph 截断、list 不返回正文。
- 集成：`npm run build`、`cargo check`，以及定向 `cargo test`。

## 8. 风险与回退

- 中文效果需实测，先做基线（纯关键词）对照，再定是否调权重；模型体积/首启耗时为已声明代价。
- 回退：关闭语义开关或 `DROP TABLE kb_embed` → 自动回落关键词；关闭图谱入口 → 其余阅读功能不受影响。


## BUG-016：启动诊断与修复方向（2026-11-30）

- **初始调查历史**：[现场证据与调用链](../Test/REPORT-BUG016-升级启动卡顿与语义索引内存诊断.md)／[Story与待验标准](../Plan/Story/STORY-014-服务器列表与知识库三栏阅读.md#bug-016升级启动卡顿与语义索引高内存2026-11-30)。随后用户已明确要求“修复一下”，现行代码与实测见下列执行包及最终结果。
- 校正本文历史“首启后台／可取消／不阻塞”表述的适用范围：lib.rs 的自动任务实际每次启动全量重算，局部cancel无外部控制；rebuild_library_embeddings持共享DB锁调用包含整篇推理的upsert；64条×固定512token的推理未设资源预算，常驻Engine无空闲回收。现场主进程约2.75GiB工作集、3.46GiB私有内存，语义写入跨度11分38秒；原§6内存／耗时为目标，不是当前已达标事实。
- 待实施方向：源hash＋模型／分块版本增量判定；读取／推理脱离共享DB锁，独立worker连接短事务提交并复核源版本；token／字节有界批量与线程预算；实测动态padding、小批量、空闲释放；统一个人记忆revision及去重调度。需保护旧有效索引及关键词降级，不通过删库规避。
- 验证先固定设备、夹具与预算；真实GUI首启／重启、IPC等待、峰值／空闲内存及召回回归，不以MCP ping或构建成功代验。具体allocator归因待隔离profile，尚无受控A/B。
- UI／DB：本轮不改界面或持久结构；未来UI变化另行设计准入，revision／调度契约变化先更新相应DB与方案。FEAT-026依赖独立工作包，不在FEAT-009会话跨域实施。

### BUG-016 正式执行包 v1（2026-11-30）

- projectId=NestCraft，featureId=FEAT-009；STORY-014／AC-BUG016-01～05。用户本轮原话“修复一下”，承接刚交付的具体故障及方案，授权正式修复；不包含替换用户exe、迁移用户数据或发布。
- 主代理允许源码：lib.rs、commands/kb_semantic.rs、该模块新增的增量worker与隔离测试资源；必要时knowledge.rs的语义保存接线。保留其他未提交工作。依赖BUG016-MEM在独立FEAT-026上下文负责memory.rs／memory_sync.rs，契约为sync_personal_metadata_at(conn,root)，同步镜像／索引／清理失效向量但不初始化或调用模型；主代理仅在lib接入契约。
- 资源方案：先固定batch≤4、序列仍512（保留模型口径，暂不引入动态padding），ORT节点内线程2、图顺序执行、关闭CPU arena与memory pattern／自旋；推理准入使用try_lock，忙时及时降级而非持DB等待。空闲30秒释放引擎；是否达到150MiB增量仍需实测，不预报成功。
- worker：单任务准入、笔记元信息每页32条；用SafeRoot限量读取（每篇最多8MiB，超限明确跳过语义并保留关键词）并核对FNV源hash，重用200～400字符分块口径；本次以有界整篇替代新增流式分块器，避免改变既有召回口径。临时SQLite表承接批量编码staging，推理不持业务DB锁。只在验证源hash／库根／note登记仍一致后短事务替换向量；未变化且块完整则零推理零重写，空正文删旧向量，缺失与删除清理派生数据。失败不发布半份、不改正文。
- 义务：01增量/完整性、02锁解耦与查询忙降级、03小批量/有界正文与空闲释放、04统一源revision和modelVersion且CAS、05缺模型/取消/恢复/关键词保持；分别以隔离Rust夹具、真实模型合成文本与资源采样验证。不修改UI，UI-SCROLL-001无受影响场景；复用DB-CR089字段，新增派生完整性记录如需要先登记数据契约。不引入依赖。
- 验收设备Windows本机；合成短文/多批长文、不读私人正文。先以私有内存峰值≤768MiB、任务结束后空闲≤256MiB（单独测试进程，非全GUI）作为资源回归门槛；固定512token的召回口径保持。真实GUI完整回归未执行时保持未验证，不以模型单测代替。

### BUG-016 最终隔离验证结论

启动、保存共用单任务去重队列；独立连接不持共享锁推理；临时竞争退避、清理与源版本复核原子化。空闲回收Session和tokenizer，保留进程唯一ORT Environment；首次探针的重建失败已修复并复测通过。最终源码与验证树7文件指纹一致。隔离lib 671通过（最终环境复用小修前）、最终语义专项17通过、资源探针1通过；68块合成文本峰值提交120.50MiB、空闲私有22.83MiB。[完整报告及日志](../Test/REPORT-BUG016-升级启动卡顿与语义索引内存诊断.md#6-正式修复与隔离验证2026-11-30)。完整桌面升级与IPC、自动任务可操作取消／进度仍未验证或未实现，不标完整验收。未替换已运行程序、未改用户数据；UI-SCROLL-001无受影响区域。

## CR-111命名与新增能力继承（2026-11-29）

本文历史“知识图谱”为文档引用图，BGE为相似检索模型；2026-11-29用户明确补充正文实体与关系抽取需求，现行设计见[CR-111](../PRD/CR-111-知识库导航精简与索引图谱联动.md)及FEAT-028／STORY-123。新能力仍仅设计，原“不包含LLM抽取”不再代表新需求边界，历史实现结果保留，不能倒说当前软件已具有实体图谱。
