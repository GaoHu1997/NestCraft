# RESEARCH-024：源码读取机制对照与逆向调整方案

- 日期：2026-12-03，Asia/Shanghai。
- 来源：用户指出逆向源码读取存在问题，要求查看“zcode/codex是怎么读取源码的，给出调整方案”。
- 归属：CR-032／FEAT-005／STORY-142；关联STORY-019。本次为只读调研和方案设计，不构成正式编码授权。
- 研究对象：ZCode、Codex、DSH、pi、omp、MiMo-Code的公开读取／搜索／输出与工具错误机制；另核对本机PI-Desktop，避免将其与pi内核混同。用户补充“看看各自是什么方案读取代码，看看是工具好还是rg好”。结论不扩张为所有桌面客户端、插件或历史版本的实现。
- 方式：实读固定版本源码、上游测试及当前主线相关文件；未启动参照应用、未运行其测试、未调用模型。上游测试在本文中仅作为已存在的规格证据，不写成本次测试通过。

## 1. 结论及建议

当前问题不应该仅靠把200改成400或2000解决。应将纯源码逆向中的文件读取调整为：**先定位、按需读；读取行数是请求目标，返回量由输出预算决定；返回实际范围、文件末尾和续读位置；普通工具错误回给模型；同批独立调用逐项结算。**

本次捕获的`src/api/index.ts`第1～400行共16947字节，低于现有24576字节正文页上限；调整后应直接返回这400行，而不是仍按固定200行拆成两次模型交互。29行文件请求60行则返回到第29行和EOF。

**“工具还是rg”不是同一层的选择。** Read负责取正文，Grep/Search负责定位，rg或原生库负责执行搜索，Shell负责执行命令。多个参考项目把rg封装成搜索工具；另有项目直接嵌入其生态的Rust搜索组件。对本项目，普通编码检索可优先rg；纯源码逆向保留快照内搜索／读取接口，近期搜索直接复用冻结内存与已有regex依赖，不为调用rg另建磁盘副本。没有同条件性能测试，不对这些项目作速度排名。

具体接口、实施顺序和验证点以[LLD-CR032](../LLD/LLD-CR032-双向变更与高保真逆向.md#source-read-v2)为唯一方案正文。新增四项的源码证据和对照见本文§8～11。

## 2. 来源及版本

| 对象 | 固定版本与联网核对 | 本次结论边界 |
| --- | --- | --- |
| ZCode | zai-org/ZCode，`a4b4445141eb7d3b3e99eada9292775383bfc44e`；本地HEAD和本次`git ls-remote HEAD`一致 | 实读Read／Grep／文件范围读取及执行器；不推断未读插件的行为 |
| Codex固定发行源码 | openai/codex，`rust-v0.172.0`，解引用提交`3d86e43b075adeba2193ec5c22ac92f55afd82e6` | 核对CLI公开实现，不把旧教程里的独立read_file接口套用该版本 |
| Codex本次观察到的主线 | `a8d2c1cada8ed316602f7714d517b2dab3534a2e` | 另取6份相关文件核对；部分文件有变动，但本文采用的输出预算及普通错误回传机制仍存在；不把固定版冒称主线 |

两项目根LICENSE均为Apache-2.0。本次仅借鉴机制，没有移植源码、运行上游应用或引入依赖；本地参考归档和完整来源／文件hash登记在既有参考索引，不在正式LLD中引用参考目录。

## 3. ZCode怎样读取源码

### 3.1 读取接口是“路径＋起始行＋数量”

`Read`接受`file_path`以及可选的`offset`、`limit`；模型不必预先算出严格有效的结束行。结果保存`startLine`、`numLines`、`totalLines`、实际内容及截断信息，模型看到带行号正文。

- 输入及输出：[read.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/contracts/src/tools/read.ts:69)。
- 读取调用：[read-text.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read-text.ts:42)。
- 底层选择行区间：[text-range-reader.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/adapters/src/fs/text-range-reader.ts:196)。

底层按实际存在的行切片；读取数量超过剩余行数时自然到EOF，不把“想读60行但只有29行”升级为整次任务失败。起始位置超过EOF时，模型会收到文件实际行数和范围提示；对应源码及既有用例见[read-text.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read-text.ts:87)、[read-tool-contract.test.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/tests/read-tool-contract.test.ts:635)。

### 3.2 不应把说明中的2000行当作实际硬上限

工具说明标称默认最多2000行，但实际Read处理通路并未将它作为硬拒绝条件；已有用例明确要求在字节和token预算允许时读出2005行。附件预读另外使用2000行，不能混同为所有Read调用的强制限制。

证据：[read.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read.ts:69)、[read-tool-contract.test.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/tests/read-tool-contract.test.ts:206)。因此不建议将本项目改成“硬上限2000行”并称为对齐该实现。

### 3.3 真正的输出控制包含字节和token预算

常量声明整文件读取门槛256KiB、输出25000 tokens。未提供`limit`时文件读取会应用字节门槛；显式范围读取不应用同一个整文件字节门槛，但输出仍检查token数量。

初始整文件读取超token预算时尝试生成部分视图，标注实际展示行、总行数及下一页参数；显式范围仍超预算时会给出可恢复错误，提示缩小范围或搜索，并非所有超量请求都会自动成功截页。极长单行还有字符级部分视图的分支，不能直接搬进本项目要求整行hash证据的通路。

证据：[read.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/contracts/src/tools/read.ts:19)、[read-text.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read-text.ts:136)、[read-text.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read-text.ts:187)。

### 3.4 先搜索定位，错误也形成模型可见结果

`Grep`支持匹配文件、匹配行、计数、上下文和结果偏移，减少整仓盲读。Read还记录已读视图和文件版本；相同未变且完整可用的读取可返回未变化提示，部分视图不会被当成完整文件缓存。

执行器捕获单次工具异常，形成失败结果；批次中每个结果都有自己的toolCallId和错误标志。普通工具失败不再默认跳过后续调度组；显式终止／取消是另一条控制路径。

证据：[grep.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/contracts/src/tools/grep.ts:45)、[read.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/read.ts:209)、[call-runner.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/executor/call-runner.ts:801)、[batch-runner.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/executor/batch-runner.ts:139)、[tool-result.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/runtime/helpers/tool-result.ts:89)。

## 4. Codex怎样读取源码

### 4.1 核对的CLI通过命令工具提供搜索和读取能力

该固定版本的工具处理器树包含`exec_command`及其会话续接能力，未发现独立的内置`read_file`处理器。不能将其他部署注入的工具或旧版本路径当成这份CLI的实际读取接口。

命令工具允许在工作目录中运行搜索和文本读取命令；基础指令明确优先`rg`／`rg --files`。在此机制下可以先搜索符号／文件，再用相应Shell命令输出目标区间，或直接读取已知文件；不存在要求每次必须搜索的额外手续。

证据：[default.md](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/protocol/src/prompts/base_instructions/default.md:264)、[shell_spec.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/core/src/tools/handlers/shell_spec.rs:9)、[exec_command.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs:139)。

### 4.2 限制主要体现在输出预算和明确的截断标识

`exec_command`声明`max_output_tokens`，核对版本默认10000 tokens，大请求可能被策略收紧。输出通路会标识截断、原始token估计和总行数；这不同于“请求读取超过200行，工具就报错终止”。

其通用输出截断可能保留头尾、丢弃中间。该做法适合命令输出预览，但本项目不能将这种不连续文本当成完整连续源码区间或伪造excerptHash。

证据：[shell_spec.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/core/src/tools/handlers/shell_spec.rs:39)、[lib.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/utils/output-truncation/src/lib.rs:26)。

### 4.3 普通工具错误和终止错误分开

命令执行出错可转换为`RespondToModel`，工具调度通路把普通错误包装成对应调用的返回结果；只有Fatal分支直接终止。模型有机会调整命令或读取范围。

固定版证据：[exec_command.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs:264)、[parallel.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-tree/codex-rs/core/src/tools/parallel.rs:176)。本次主线核对也保留相关分支：[exec_command.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-head-a8d2c1c/codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs:344)、[parallel.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/codex-head-a8d2c1c/codex-rs/core/src/tools/parallel.rs:176)。

## 5. 对当前平台的逐项判断

| 项目 | 当前纯源码逆向 | 调整结论 |
| --- | --- | --- |
| 文件定位 | 清单分页、fileId；缺源码内容搜索；读取依赖模型先翻到所在清单页 | 提供快照内搜索；允许已知相对路径直接解析到快照文件，不要求先翻全清单 |
| 读取参数 | 精确startLine／endLine，隐藏200行限制 | 增加offset／limit便利参数，结束位置超EOF正常收敛；保留旧参数适配 |
| 输出量 | 行数超限直接拒绝，尽管400行仅16947字节 | 取消200行硬拒绝；按实际完整行字节／上下文预算截页，返回实际范围和续读位置 |
| 错误 | 多种范围错误同码，并从循环直接返回 | 按调用返回可恢复错误；真正快照／权限／完整性失败才终止 |
| 同批结果 | 首个失败使后续合法读取不执行 | 逐项结果对应toolCallId；普通错误不截断整批 |
| 上下文 | 清单、历史读取随对话累积 | 精简初始总览、搜索导航、当前上下文范围去重；压缩后允许重新取回正文 |
| 证据 | 已有快照、源码／片段hash、已发送读取回执 | 保留这些机制；只对实际返回且已发送的完整行出具引用，不把搜索摘要或失败视为已读 |

本项目通用聊天的`fs_read`会读取实时文件，单文件最多1MiB，当前没有行偏移参数。不能直接把它拿来替换纯源码逆向，否则会失去冻结输入的一致性；也不能把通用`fs_grep`直接接到代码副本磁盘并认为天然满足盲评约束。参见[ai_tools.rs](D:/github/AI_Delelovelop/src-tauri/src/commands/ai_tools.rs:2277)。

## 6. 选项、风险及选择

1. **只把200改大**：改动小，但更大文件、EOF、单行过长和失败恢复问题仍在。不可作为根因修复方案。
2. **直接开放命令工具读整个目录**：使用灵活，但会改变纯源码逆向的能力范围，可能读到文档、历史或其他文件；不同Shell也会引入兼容和输出一致性问题。本次不选。
3. **受控快照内搜索＋按预算读取＋工具错误恢复**：需要调整读取契约和执行循环，但复用现有快照、证据和审核，不引入新框架；能直接解决已复现问题。**选用此方案作为待确认建议。**

不照抄参数任意纠正、字符级截断、全局未变化存根或头尾拼接；这些行为在本项目的确定性证据和当前上下文要求下要单独约束。

## 7. 交付及尚未实施的内容

- 现行方案正文更新到[LLD-CR032](../LLD/LLD-CR032-双向变更与高保真逆向.md#source-read-v2)，包括接口、错误分类、兼容、证据、实施顺序和验证矩阵。
- Feature、Story与导航登记本次调研，不改变既有确认、完成或验收状态；本次方案为待确认／未实施。
- 上游源码、版本及hash只作为调研证据；没有执行上游测试或模型复测，不把阅读测试文件写成通过测试。
- 本方案未实施，仍无可评分的新逆向产物；源码读取链路修复也不自动意味着语义相似度达到90／95／98%。正向基准不完整、冻结覆盖和语义层级质量仍按原报告分别处理。

## 8. 扩大调研的对象与来源

`dsh`按既有参考关系核对DeepSeek Harness内核；`omp`按oh-my-pi核对；`xiaomimimo`核对公开MiMo-Code CLI，不用宣传页推断闭源桌面部分。`pi`同时核对公开coding agent与本机PI-Desktop，二者分开列结论。本轮没有运行这些应用、安装依赖或调用其模型。

| 对象 | 来源与本轮固定提交 | 许可与证据边界 |
| --- | --- | --- |
| DSH内核 | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness/tree/841f76d3c51966375ebed9b25512ebce4ac02079)，`841f76d3c51966375ebed9b25512ebce4ac02079` | 本轮浅层稀疏取得源码，根MIT；读fs工具及执行管线，不以桌面壳替代内核 |
| pi coding agent | [earendil-works/pi](https://github.com/earendil-works/pi/tree/9a2a1dec10098e4fa6aa4e542c58a7a1e91feefa)，`9a2a1dec10098e4fa6aa4e542c58a7a1e91feefa` | 本轮固定公开源码，根MIT；与本机PI-Desktop分开 |
| omp | [can1357/oh-my-pi](https://github.com/can1357/oh-my-pi/tree/b28e2104d02b69fca858746c2e1284beba543099)，`b28e2104d02b69fca858746c2e1284beba543099` | 本轮另取固定源码，根MIT；第三方组件另核许可。不用旧v19目录或父仓库HEAD冒充本次版本 |
| MiMo-Code | [XiaomiMiMo/MiMo-Code](https://github.com/XiaomiMiMo/MiMo-Code/tree/a2ad358ac6612a567240e143124b32978f31ebd6)，`a2ad358ac6612a567240e143124b32978f31ebd6` | 复用本机干净固定仓库，根MIT；不声称是最新桌面内部实现 |
| PI-Desktop（补充） | [vastsa/PI-Desktop](https://github.com/vastsa/PI-Desktop/tree/5c150c50d924e090943cb8eaf1c5db8f5d73514d)，`5c150c50d924e090943cb8eaf1c5db8f5d73514d` | 本机既有源码，所读文件干净；根LGPL-3.0。只读机制，未移植，不声称最新 |

原ZCode／Codex的15份实读证据保留；新增41份源码／许可文件另存`expanded-source-evidence.json`，逐文件记版本、路径、字节数与SHA-256。来源登记在本地参考索引；没有将参考实现复制进正式源码。

## 9. 新增项目各自怎样读取代码

### 9.1 DSH：专用Read，专用Grep底层调用rg

- `read(file_path, offset?, limit?)`，offset从1起。默认及可接受最大行数由同一配置决定，默认2000；**显式limit超过配置会返回参数错误**。指导明确优先read而非cat／sed／head／tail：[read.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs/src/read.ts:54)。
- 正文默认50KiB，单行默认2000字符；10MiB及以上或大小未知文件流式读取，窗口外仍扫描以取得精确总行数。结束位置自然到EOF；起始越EOF抛带实际行数的错误。正常分页／字节截断给续读offset：[read-render.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs/src/read-render.ts:10)、[read-render.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs/src/read-render.ts:101)、[read-render.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs/src/read-render.ts:172)。
- `grep`以argv直接调用打包的`@vscode/ripgrep`，解析`rg --json`；默认保留250个匹配，长命中行另裁预览。参数、路径、解析与预算由工具负责：[grep.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs-search/src/grep.ts:1)、[grep.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/fs/tool-fs-search/src/grep.ts:106)。
- 参数／执行错误在pipeline中转调用结果，批调度逐项结算，取消及调度失败另处理：[pipeline.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/core/tools/src/pipeline.ts:301)、[batch.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/dsh-core/packages/core/tools/src/batch.ts:54)。不能把其字符级截断原样用于完整源码证据。

### 9.2 pi：Read取正文，Bash与可选Grep并存

- 默认coding工具组是read／bash／edit／write；另有read／grep／find／ls只读组，不能说“pi默认一定暴露Grep”：[index.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/coding-agent/src/core/tools/index.ts:164)。
- `read(path, offset?, limit?)`以1为行起点。正常整数范围可流式选择，输出按2000行或50KiB先到者截断，给下一offset；请求400行不会仅因超过200而失败。结束超EOF正常收敛，起始越EOF报带总行数错误：[read.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/coding-agent/src/core/tools/read.ts:297)、[truncate.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/coding-agent/src/core/tools/truncate.ts:1)。
- `grep`工具找到本地rg并启动进程，支持literal／regex、glob、上下文，默认100个匹配，长命中行预览500字符：[grep.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/coding-agent/src/core/tools/grep.ts:19)、[grep.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/coding-agent/src/core/tools/grep.ts:130)。
- 单工具异常包装成`isError: true`，顺序／并行批次形成对应toolCallId的结果：[agent-loop.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/agent/src/agent-loop.ts:540)、[agent-loop.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-core/packages/agent/src/agent-loop.ts:824)。超长单行会提示Shell后备，不适合原样用于本项目纯源码证据通路。

### 9.3 omp：专用工具、Rust原生搜索与范围选择器

- 当前核对版把范围写在路径中，如`{"path":"foo.ts:1-400"}`，支持多范围、尾部范围和`:raw`：[read.md](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/prompts/tools/read.md:3)。默认读取设置300行，常规最大行数常量3000、基础字节预算50KiB；显式范围另有随行数扩展预算，不能概括为“所有读取最多50KiB”：[settings.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/tools/settings.ts:298)、[streaming-output.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/tools/streaming-output.ts:13)、[read.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/tools/read.ts:1700)。
- 裸代码路径可能先给声明摘要；普通范围可加块边界／上下文和hashline锚点，`:raw`跳过显示变换。摘要、锚点、折叠不能替代完整行及excerptHash。越EOF范围可提示跳过；多路径读取普通错误局部记录，取消重抛：[read.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/tools/read.ts:1335)、[read.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/coding-agent/src/tools/read.ts:1769)。
- `grep`由JS进入N-API及`omp_xfs::grep`，不逐次拼Shell调用rg.exe；原生层复用grep-regex／grep-searcher等组件，常规正则用Rust regex，部分扩展用PCRE2：[grep.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/crates/natives/src/grep.rs:1)、[Cargo.toml](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/crates/xfs/Cargo.toml:18)、[engine.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/crates/xfs/src/grep/engine.rs:1)。
- 目录搜索有确定性排序与预算，**大于4MiB文件仅搜前4MiB**，不宜照搬为完整仓库覆盖保证：[mod.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/crates/xfs/src/grep/mod.rs:14)。异常转对应toolResult错误：[agent-loop.ts](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/omp-current/packages/agent/src/agent-loop.ts:3892)。值得借鉴的是分层，不是为本次缺陷引入整套原生运行时。

### 9.4 MiMo-Code：流式Read，Grep／Glob封装rg

- `read(file_path, offset?, limit?)`默认2000行、50KiB，单行超过2000字符裁剪；流式遍历。limit是选择数量，不是隐藏200行式硬拒绝；显式400行能进入正常读取。结束超EOF正常结束，起始超EOF报带行数错误；输出显示范围与续读offset：[read.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/read.ts:16)、[read.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/read.ts:193)、[read.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/read.ts:242)。字节预算提前break时，不把当时扫描计数当精确总行数。
- Grep／Glob通过Ripgrep服务调用rg，搜索采用`--json`、文件枚举采用`--files`；工具侧排序裁剪。Grep最多显示100条命中，Glob最多100个路径：[grep.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/grep.ts:64)、[glob.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/glob.ts:51)、[ripgrep.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/file/ripgrep.ts:200)。
- 通用工具输出截断可另存全文，并提示grep／read续查；它与Read自身窗口是两个机制：[truncate.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/truncate.ts:29)。所读文本回放执行路径将单调用失败变为tool-error，继续后续循环：[processor.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/session/processor.ts:1399)。
- Read可能自动加载路径关联指令；这种通用编码便利不能原样用于无docs逆向，本项目不得顺带将AGENTS／文档拼进生成上下文：[read.ts](D:/github/AI_Delelovelop/docs/参考/MiMo-Code/packages/cli/src/tool/read.ts:177)。

### 9.5 PI-Desktop：Grep接口，后台优先系统rg并有回退

- Rust宿主自己的Read，offset为**0起点**。默认2000行，请求数量钳制到4000；正文128KiB、单行16384字符；超预算返回已取窗口及续读位置，起始越EOF返回空内容与提示：[mod.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-desktop/crates/host-core/src/tools/mod.rs:484)、[mod.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-desktop/crates/host-core/src/tools/mod.rs:1127)。
- Grep是稳定模型接口，后台尝试系统rg并解析JSON，缺失／启动失败／错误退出时回退进程内搜索：[grep_rg.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-desktop/crates/host-core/src/tools/grep_rg.rs:1)、[mod.rs](D:/github/AI_Delelovelop/docs/参考/ipc-source-read-20261203/pi-desktop/crates/host-core/src/tools/mod.rs:1637)。其注释中的性能数字是上游作者记录，不是本轮实测。

### 9.6 ZCode补核：实现独立Grep，不等于总暴露独立Grep

独立Grep说明搜索基于ripgrep；但当前固定版默认启用embedded-search分支，Bash可用时注销模型可见的独立Glob／Grep，改走命令入口的内嵌搜索。Read仍是专用工具。不能以“六家都强制独立Grep”概括：[grep.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/tool/handlers/grep.ts:25)、[capability.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/embedded-search/capability.ts:1)、[embedded-search-branch.ts](D:/github/AI_Delelovelop/docs/参考/ZCode/apps/zcode-cli/packages/core/src/runtime/methods/embedded-search-branch.ts:25)。

## 10. 到底选专用工具，还是rg

### 10.1 逐项对照

| 对象／核对版本 | 正文读取入口 | 搜索入口／后台 | 可借鉴点与边界 |
| --- | --- | --- | --- |
| ZCode | Read＋offset／limit | 独立Grep或默认Bash内嵌搜索 | 预算、续读、错误回传；不能只看未暴露的工具定义 |
| Codex CLI | exec_command等命令工具 | rg／rg --files等命令 | 自由组合与输出预算；头尾截断不等于连续源码证据 |
| DSH | read＋offset／limit | grep工具→打包rg | JSON结果与逐调用错误；仍有配置行数上限 |
| pi coding agent | read＋offset／limit | 默认Bash可搜索，可选grep→rg | 正文窗口与匹配预览分开；默认组不必包含Grep |
| omp | read＋路径范围／raw／摘要 | grep→N-API→Rust搜索库 | 原生引擎与界面分层；摘要、裁行及大文件前缀限制须显式标识 |
| MiMo-Code | read＋offset／limit | grep／glob→rg服务 | 流式、较大窗口、续读；自动加载指令不适用纯源码盲测 |
| PI-Desktop | 宿主Read（offset从0起） | Grep→系统rg优先→进程内回退 | 模型接口不随搜索引擎变化；参数起点不能混用 |

表中事实对应§3、4、9的源码链接。没有同条件运行、相同文件集、相同输出与上下文预算的性能数据，因此不按项目排名速度，也不据工具个数判断质量。

### 10.2 三层职责与本项目选择

1. **模型接口层**：Read拿正文；Search/Grep定位文件及命中。好接口让模型少算参数，知道剩余内容，并能从普通失败中恢复。
2. **执行引擎层**：rg进程、Rust搜索库或现有regex各是实现方式；专用工具可以调用rg。rg本身不负责模型上下文、冻结身份、回执、续读和证据。
3. **命令层**：Shell让模型自由组合命令，适合通用开发和排查；它的灵活性不自动解决纯源码冻结输入及证据一致性。

**本项目的近期选择：专用搜索／读取接口＋现有内存冻结视图＋已有regex。** 不是重新实现正则引擎，也不新增复杂框架。依据是[FrozenSourceFile](D:/github/AI_Delelovelop/src-tauri/src/commands/reverse_source.rs:21)已经持有正文，当前总快照上限4MiB、单文件128KiB，且[Cargo.toml](D:/github/AI_Delelovelop/src-tauri/Cargo.toml:35)已有regex／globset／ignore。为这份内存输入落盘、启动rg再验hash会增加链路，不能未经实测声称更快。

普通编码场景可优先用rg定位大仓库，再精读目标范围；未来若冻结源码规模扩大，先在相同冻结内容、匹配语义、排序、覆盖及结果预算下比较内存搜索与rg后端，再决定是否引入。后台替换不应改变模型接口。搜索引擎选择不会自动修复当前200行拒绝及整轮错误传播。

## 11. 对原调整方案的增补与验证要求

- **P0先闭合已复现缺陷**：移除上下两层200行硬拒绝；400行16947字节应一次返回；超预算按完整行截页。短文件到EOF，普通参数错误回模型，同批后续合法调用继续。批次前JSON／schema检查也须逐项化，不能只在读取循环捕获。
- **P1补定位能力**：增加快照内路径／关键词搜索，允许已知路径直接读；先用已有regex搜索内存正文。结果排序稳定，返回实际匹配、截断与覆盖范围；预览不当成已读正文证据。冻结时建立可重建行偏移索引，减少续读重复从头切分。
- **P2再优化上下文与规模**：先量化实际线载荷、重复发送、读取／搜索／序列化耗时、模型HTTP耗时和本地阶段；预算按实际请求核算。去重必须尊重当前模型上下文，被压缩移出的正文允许再读。不照搬裸代码声明摘要、隐藏裁行或自动加载文档。
- 不把搜索得到的零命中说成全仓不存在：只代表本轮实际搜索覆盖。现有512文件／128KiB单文件／4MiB总冻结限制、被排除关键后端及A基准缺口独立列明，不能因本次工具修订就消失。
- 接口层验收先于模型评分：400行、29行读60行、空文件／越EOF、字节截页与续读、长单行、一错两对、单项schema错误、literal／regex搜索、路径直读、当前上下文重取、实际发送证据逐项检查。细节见现行LLD§7。
- 90／95／98仅是用户指定的语义验收门槛，不是这些参考项目的实测得分。读取链路通过后，还须修复独立A基准、固定分层分母、再用B的纯源码产物盲评；当前相似度仍不可计算。

本次交付为静态源码研究与待确认方案。未执行正式源码修复、模型复测、构建、上游测试、提交或推送。

<a id="source-memory-research"></a>

## 12. 持久代码库索引的 GitHub 补充核查

2026-12-03 核对固定版本的公开实现。对比侧重源码定位、证据按需加载、增量复用与冷启动代价。三种场景的通用方案及取舍见 [LLD-CR093-AI搜索工具.md](../LLD/LLD-CR093-AI搜索工具.md#codebase-memory)。冻结快照接入见 [LLD-CR032-双向变更与高保真逆向.md](../LLD/LLD-CR032-双向变更与高保真逆向.md#source-memory-design)。

| 项目与版本 | 源码行为 | 对本项目的取舍 |
| --- | --- | --- |
| [DeusData/codebase-memory-mcp `3b2f1f15`](https://github.com/DeusData/codebase-memory-mcp/tree/3b2f1f15d2d75965f73461ea2f17121f75b62122)，MIT | SQLite 持久化节点、边和 FTS。索引流程有按文件哈希核对、增量处理和暂存代，首次构建存在内存图再写 SQLite 的路径。工具契约将结构搜索和按符号取片段分开。证据见 [store.c](https://github.com/DeusData/codebase-memory-mcp/blob/3b2f1f15d2d75965f73461ea2f17121f75b62122/src/store/store.c#L378)、[pipeline.c](https://github.com/DeusData/codebase-memory-mcp/blob/3b2f1f15d2d75965f73461ea2f17121f75b62122/src/pipeline/pipeline.c#L3310)、[README.md](https://github.com/DeusData/codebase-memory-mcp/blob/3b2f1f15d2d75965f73461ea2f17121f75b62122/README.md#L952)。 | 借鉴固定索引身份、差量更新、搜索和读取分离。其全量内存图与跨文档范围不满足本项目的首期目标。 |
| [Sourcegraph Zoekt `d3b208e5`](https://github.com/sourcegraph/zoekt/tree/d3b208e5cdb0eb319522b29b777a8bd14905731d)，Apache-2.0 | 倒排缩小搜索候选，按候选偏移取对应内容。在 Windows 实现中对分片做 mmap，再按范围返回视图。证据见 [hititer.go](https://github.com/sourcegraph/zoekt/blob/d3b208e5cdb0eb319522b29b777a8bd14905731d/index/hititer.go#L115)、[read.go](https://github.com/sourcegraph/zoekt/blob/d3b208e5cdb0eb319522b29b777a8bd14905731d/index/read.go#L575)、[indexfile_windows.go](https://github.com/sourcegraph/zoekt/blob/d3b208e5cdb0eb319522b29b777a8bd14905731d/index/indexfile_windows.go#L12)。 | 借鉴候选过滤和内容按位置访问。现有 Rust 检索依赖足以进入同条件试验，应用内存和 OS 页缓存需分别计量。 |
| [Aider `5dc9490b`](https://github.com/Aider-AI/aider/tree/5dc9490bb35f9729ef2c95d00a19ccd30c26339c)，Apache-2.0 | 语法标签缓存按文件 mtime 复用，定义与引用图通过 PageRank 排序，在上下文预算内选择仓库地图。证据见 [repomap.py](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/repomap.py#L233) 和 [repomap.py](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/repomap.py#L525)。 | 借鉴小地图帮助模型定位。当前冻结权限与证据校验仍以内容哈希为准，mtime 作为提示，地图作为导航。 |

本轮为静态核查，三个项目不做速度排名。对主机内存、首建磁盘、增量成本和查询延迟的判断均由本项目后续同语料验证。


<a id="codebase-memory-cost"></a>

## 13. Codebase Memory 的本地成本与收益（2026-12-03）

**建议暂不把完整 Codebase Memory 随应用分发，也暂不默认给每个仓库建索引。** 高频跨文件开发或多轮项目问答反复全仓找代码时，可优先评估按项目启用的轻量索引。现有按路径和行号实时读取继续服务已知位置，纯源码逆向是否需要索引取决于搜索在实跑中占用多少时间。

样本取当前工作树中 Git 已跟踪的 514 个 Rust、TS、JS 和 CSS 源文件，共 10.10 MiB。排除了常见测试、基准文件和非 UTF-8 文件。用 Rust 原生逐文件扫描对照 SQLite FTS5 三字索引，索引只找候选文件，再打开当前源码确认匹配。双方按相同文件与行顺序返回最多 200 个匹配行，七条查询的结果和摘要全部一致。去除预热轮，每条各 21 次。计时包括文件读取和取结果，桌面权限校验、模型、进程启动及真实冷盘均未纳入。

| 查询 | 原生实时扫描中位数 | 索引查询中位数 | 观察 |
| --- | ---: | ---: | --- |
| `reverse_analysis_start`（3 行） | 245 ms | 1.6 ms | 稀有符号定位节省约 0.24 秒 |
| `LIVE_SOURCE_POLICY_VERSION`（10 行） | 247 ms | 1.7 ms | 同上 |
| `sourceHash`（106 行） | 266 ms | 18.1 ms | 需要扫描较多候选，仍少约 0.25 秒 |
| `project_id`（达到 200 行上限） | 11.4 ms | 12.2 ms | 快速扫满上限时，索引收益有限 |
| `Result<`（达到 200 行上限） | 6.4 ms | 9.5 ms | 原生扫描更快 |
| 七条合并样本 P95 | 431 ms | 18 ms | 只代表该查询集。第一轮独立对照为 258 ms 与 15 ms |

当前 Release 主程序为 58.26 MiB，仓库环境没有可用于前后比较的 NSIS 产物。现有依赖已包含 SQLite（编译时支持 FTS5）和 Tantivy。用现有组件做轻量索引，新增依赖或随包索引文件为 0。正式压缩包的增量由实际适配代码和构建决定，暂无实测。完整上游项目编入多语言语法和图谱处理，且使用内存优先的构建流程。公开发布元数据的 TLS 请求未能完成，因此未核实其 Windows 包体或应用运行内存。轻量原型数据不可用于估算完整上游。

轻量原型首次建库约 2.57 秒，峰值私有提交量比启动后多约 9.7 MiB。连续查询结束时，扣除双方各自基线，索引比同实现的实时扫描增加约 0.8 MiB 私有提交量。索引文件为 25.52 MiB，约是本次源码的 2.53 倍，存于本机缓存。其他词元设计、多个工作树和旧代保留会改变磁盘占用。内存来自隔离进程，桌面进程树与现有 Tantivy 写入参数的开销仍待正式接入测量。

按每次完整搜索少约 0.13～0.25 秒粗算，同一份索引约需 10～20 次这样的查询，才能在累计本地时间上抵销 2.57 秒的首次建库。多轮代码搜索更容易获益，已知路径读取与有大量早期命中的查询收益低。此次采用字面搜索并保持结果相同，因此模型上下文大小、token 用量、语义准确率及端到端回答耗时均没有实测改善。若后续实跑发现本地搜索反复占明显时间，优先评估项目按需启用、限定缓存并让首查立即返回的轻量实现。
