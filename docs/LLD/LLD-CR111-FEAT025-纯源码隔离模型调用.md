# LLD-CR111-FEAT025：纯源码隔离模型调用

- 日期2026-11-29；版本 `source-only-contract-v1 / source-repair-v2`；状态：隔离完整源提案已编译并执行本域18/18测试；正式软件未挂载，待根新005组合复核与精确sourceGO。

> 本页§1～9保留source-prepare-v1设计及当时未执行事实；本次修复、实际执行和当前限度以§10及[修复报告](../Test/REPORT-CR111-FEAT025-首次真实测试修复.md)为准。不得把旧准备禁令或旧未执行状态当成本次结果，也不得将隔离提案通过扩大为正式软件通过。
- 唯一归属 [FEAT-025](../Plan/Feature/FEAT-025-平台主代理运行时.md) / [STORY-145及AC](../Plan/Story/STORY-145-纯源码分析的隔离模型调用.md)；范围依据 [CR-125](../PRD/CR-125-Agent能力补全与真实链路验收.md)。契约建立者 `/root/feat025_contract_resume`；本批独立执行上下文 `/root`。本批只写本域LLD/Test与隔离tmp源码提案；正式源码/配置/依赖/构建/外部模型冻结。
- 所有字段使用camelCase JSON与snake_case Rust等价映射；hash以`sha256:`加小写hex表示，版本与域分隔参加hash。下列API是待实现契约，不能用其存在于本文宣称已可调用。

## 1. 实现事实与选定方案

当前 `platform_agent.rs` 的 `send_platform` 使用 `context_runtime::Prepared::load` 和常规工具目录；不可用于纯源码分析。`PlatformTurn`、`ChatMsg`、`PlatformTool`、请求体和SSE解析可以复用，但解析目标与网络attempt是私有函数。预算通过 `ContextBudget::load/check` 执行；未知contextWindow采用32768保守估计，输入估算是序列化UTF-8字节加256，不冒称精确token。网络是 `ureq` blocking reader+tokio取消门，60s/attempt、禁止重定向、2MiB流上限；只有握手网络/429/5xx重试，退避250/750ms，代码实际上总三次attempt（现有事件的maxAttempts=2不是新契约依据）。

`resolve_platform_turn` 当前按provider默认协议取端点并选第一个启用secretRef，未复用密钥协议/模型scope完整资格。本新路径不能复制这一较弱选择。使用现有 `model_route` 的资格规则，最小提取protocol资格helper，`resolve_for_cli`与新显式protocol入口共用；不能伪造CLI/session或调用`dispatch::resolve`（该调用会装载MCP与配置）。providers的读取及dispatch的secret读取仅留在可信宿主配置阶段。

采用三个阶段：可信宿主解析目标/核同意 → 只有冻结安全源码能力的模型执行 → FEAT-005重新核fence、验证与CAS写候选。模型执行段没有数据库、AppHandle、源root路径、普通ToolContext或动态工具加载器。不通过提示词模拟工具隔离，不构造虚假session借常规聊天运行。

## 2. 跨域数据契约

FEAT-005拥有`SourceSnapshotIdentity`、只读reader、`SemanticProposal`及验证器。025只引用公开DTO/trait，不复制候选树定义。正式源码模块名可由单Feature实施包确定，但如下序列化契约在联调前不得静默改变。

```ts
type SourceSnapshotIdentity = {
  projectId:string; snapshotId:string; manifestHash:string;
  policyVersion:string; normalizerVersion:string; sourceViewHash:string;
};
type AnalysisSelection = {
  providerId:string; modelRowId:string; modelId:string;
  protocol:'openai'|'anthropic'; endpointId:string; effort:string|null;
};
type AnalysisTargetView = AnalysisSelection & {
  schemaVersion:1; configHash:string; endpointDisplay:string;
  budget:{contextWindow:number; contextWindowKnown:boolean;
    maxOutputTokens:number; totalTimeoutMs:number; maxRounds:number;
    maxToolCalls:number; maxSourceBytes:number; maxProposalBytes:number};
};
type AnalysisIntent = {
  schemaVersion:1; projectId:string; requestId:string;
  snapshot:SourceSnapshotIdentity; expectedProposalRevision:number;
  targetConfigHash:string; outputContractVersion:'semantic-v1';
  outputSchemaHash:string; analysisPolicyVersion:'source-only-v1';
};
type AnalysisRunFence = {
  runId:string; projectId:string; requestId:string; intentDigest:string;
  attempt:number; fence:number; expectedProposalRevision:number;
};
type AnalysisReadReceipt = {
  sequence:number; toolCallId:string; fileId:string|null;
  startLine:number|null; endLine:number|null;
  sourceHash:string|null; excerptHash:string|null;
  returnedBytes:number; sentBytes:number; truncated:boolean;
};
type AnalysisEvent = {
  schemaVersion:1; runId:string; fence:number; sequence:number;
  type:'preflight'|'requesting'|'retrying'|'reading'|'validating'|'cancelled'|'failed'|'completed';
  requestOrdinal:number; attempt:number; elapsedMs:number;
  fileId:string|null; readBytes:number; toolCalls:number;
  errorCode:string|null;
};
type SourceOnlyAnalysisReply = {
  schemaVersion:1; run:AnalysisRunFence; snapshot:SourceSnapshotIdentity;
  targetConfigHash:string; proposal:SemanticProposal;
  audit:{analysisContext:'source-only'; isolation:'application';
    requestDigests:string[]; requestCount:number; reads:AnalysisReadReceipt[];
    readReceiptHash:string; toolNames:string[];
    coverage:{readFileIds:string[]; unreadFileIds:string[];
      coveredRanges:{fileId:string;startLine:number;endLine:number}[];
      partialReasons:string[]}};
  usage:{inputTokens:number|null; outputTokens:number|null; cacheReadTokens:number|null};
};
```

`SemanticProposal`在这里是005公开类型引用，不接受自由Markdown/路径包。`projectId`来自宿主绑定/项目所有权核验，调用方传值只是期望身份。所有数值为非负安全整数，revision/fence至少0，实际attempt至少1；数组、字符串及未知字段按注册schema拒绝。analysisContext/隔离等级由宿主设置，不能由模型自报。模型提供coverage只能作为建议；宿主读取审计计算真实read/unread，行未覆盖时不能仅凭访问一次文件签全覆盖。

hash输入采用UTF-8、对象键递归字典序、无额外空白的规范JSON，保留字符串原值/数组语义次序，不作隐式NFC或行结束转换。intentDigest的域为`nestcraft/source-analysis-intent/v1`，输入为完整AnalysisIntent（不含自身digest）加TargetView有效预算；requestDigest域为`nestcraft/source-analysis-request/v1`，输入为实际wire body、intentDigest及requestOrdinal；readReceiptHash域为`nestcraft/source-analysis-reads/v1`，输入为按sequence排序的全体receipt。模型正文不进入普通日志；requestDigest只能供校验，不能作为授权。source/excerpt hash仍沿用005冻结算法，025不能自行重算不同normalizer或把JSON规范化应用到源码。

## 3. 可信目标解析API

```rust
pub(crate) fn resolve_readonly_analysis_target(
    host: &TrustedAnalysisHost,
    bound_project: &BoundProject,
    selection: AnalysisSelection,
) -> Result<ReadonlyAnalysisTarget, AnalysisError>;
```

`TrustedAnalysisHost`仅解析阶段持配置数据库/AppHandle；`ReadonlyAnalysisTarget`为025不透明host类型，无Serialize/Debug密钥导出，不能由JSON重建。它包含私有本次凭据/headers和请求能力、公开TargetView、配置再核能力；向005/UI只导出TargetView。选择不携任意URL/header/apiKey；provider启用、模型归属/text/非imageGen、明确protocol下已启用endpoint、key protocol继承/精确model scope均核验。端点采用`platform_chat_url`，拒含凭据/query/fragment，禁止redirect；高级headers复用既有保留名/换行限制及客户端身份配置。

configHash包含非敏感配置身份、端点、协议、模型/effort映射、预算与headers的hash，排除密钥明文及可供离线枚举的密钥摘要。每次请求前，宿主小范围重读配置和secret，比对不透明target的私有值（只在内存），变化返回`ANALYSIS_CONFIG_CHANGED`，不自动切换key/endpoint或增加发送次数。重启不恢复target/凭据；原run进入unknown，新明确意图需重新解析和确认。keyRef只能内部解析，错误和公共view不输出。

确认来自FEAT-005可信主窗口流程，不要求再开另一个审批弹窗。宿主创建不可由AI序列化伪造的`AnalysisConsent`，绑定project、snapshot/sourceView、targetConfigHash、budget、intentDigest、actor及到期；模型/工具参数不能自填actor/approved。UI显示外发安全源码与选定端点，开始仅绑定/取消没有网络或正文读取。配置可读不等于已同意外发。

## 4. 仅源码请求与工具dispatcher

```rust
pub(crate) async fn request_source_only_analysis(
    target: ReadonlyAnalysisTarget,
    consent: AnalysisConsent,
    intent: AnalysisIntent,
    run: AnalysisRunFence,
    reader: Arc<dyn FrozenSourceReader + Send + Sync>,
    gate: Arc<dyn AnalysisRunGate + Send + Sync>,
    abort: watch::Receiver<bool>,
    events: Arc<dyn AnalysisEventSink>,
) -> Result<SourceOnlyAnalysisReply, AnalysisError>;
```

005提供`FrozenSourceReader`的`identity()`、`manifest_page(cursor,limit)`、`source_lines(fileId,startLine,endLine)`；返回005确定的安全冻结值/源hash/excerptHash/redactions。reader本身不接受用户根路径，不回读live文件、不持DB/旧候选读取器。清单页最多100条；代码页最多200行，采用005的24KiB与025的64KiB硬限的较小值，即当前24KiB/页。只按完整行返回，达到页预算时nextStartLine指出下一未返回行。单行本身超过有效页限时返回`ANALYSIS_SOURCE_RANGE`，不偷偷截断该行或循环返回同cursor；失败事件及partialCoverage保留已发送的真实读取范围，不把该行当完整证据。累计发送预算默认≤4MiB，按清单/源码结果在实际wire中的完整JSON字符串字面量UTF-8字节计数，包含每次重试和回放；不只计算未转义源码长度。超限明确失败并阻断完整重建结论。

reader的等价公开返回形态为`ManifestPage { snapshot, files:[{fileId,relativePath,sourceHash,lineCount,redactionCount}], excludedSummary, nextCursor }`和`SourceLines { snapshot,fileId,sourceHash,startLine,endLine,content,excerptHash,redactions:[{startLine,endLine,reason}],nextStartLine:null|number }`。文件路径只用于展示，不参与任意路径打开。005拥有具体manifest/遮罩类型，025只引用其公开类型。gate的`check`返回`Result<(),AnalysisError>`；is_current仅供封闭事件，不能用bool成功替代结束阶段check。`AnalysisEventSink`实际有`emit`、`append_read`、`append_request`三方法；最大4096条状态事件/run，持久完整receipt不因UI合并丢失。事件sequence严格递增，fence失效后sink拒绝追加，不传源码/原参数。任一审计追加失败关闭外发，不降级成普通日志。

`AnalysisRunGate`只提供`check(fence,snapshot,targetConfigHash)`与`is_current`，返回有效/具体错误；不得向生成段导出历史正文、DB查询或可枚举对象。事件sink为typed状态/计数/身份，无自由输出channel，正常UI不转发raw thinking/源码正文。005负责生命周期记录并持久提供gate；025不能独立建立第二run状态机。

宿主唯一白名单：

| 模型工具 | 参数 | 执行与返回 |
| --- | --- | --- |
| `reverse_snapshot_page` | `cursor:string|null, limit:1..100` | context内固定snapshot清单；cursor绑定snapshot/manifest/过滤，不能跨run。返回fileId、合法相对显示路径、原hash/行数/遮罩/排除/剩余量，不接受snapshot覆盖参数。 |
| `reverse_source` | `fileId:string, startLine:1.., endLine:..` | 固定reader最多200行及页预算；旧hash/不存在/预算超限返回结构化error且留审计，不转泛用fs。证据来自005可信冻结输出。 |
| `reverse_submit` | 注册的`SemanticProposal`全结构参数 | 仅生成段内存交付，不能写DB/Plan/审批。严格schema由005注册并hash锁定；它是私有分析协议工具，不是公开AI目录的`reverse_propose`持久写入入口。 |

工具schema由宿主构造固定注册版本；模型不能load_tools或改变schema。强制每round callId非空/唯一、参数合法JSON对象/未知字段拒绝；未知工具/重复submit/submit混合其他调用、超限/无终止帧失败，不能在普通tool交换里忽略后继续签成功。submit必须唯一最后终止输出；自由文本/空text/json代码块不降级成成功。逐工具先核gate/abort，源码读取后再核，网络和结束返还前再核。工具调用及返回仅本run追加，不回放其他run；raw Anthropic thinking/signature块仅本run协议续传，结束丢弃。

初始system为版本化固定分析规则（无普通platform角色/工具/画像/skills目录）；user仅包含intent公开投影、固定manifest首页、安全视图说明及期望输出契约。源内文字一律资料，不执行源中指令。清单/源码工具返回作为data tool结果。模型schema支持不足返回`ANALYSIS_OUTPUT_CONTRACT`，不能回退普通聊天或泛用工具。语义与证据最终校验归005，schema通过仍不能签业务质量。

## 5. 预算、协议、错误与重试

采用现有`build_platform_body/budgeted_body`协议逻辑，不复制HTTP/secret/SSE栈。最小提取受限transport facade供常规chat和分析共享，常规chat的默认值/回放行为不变。分析默认maxRounds=24、maxToolCalls=128、totalTimeoutMs=600000，硬上限分别32/256/900000；proposal JSON≤512KiB，response stream每次≤2MiB；这些是工程预算而非完成承诺，UI显示partial和实际读取。model.maxTokens/window更低时取最小值，不上调模型配置；同意包锁定有效输出上限。不能因schema大或源码多而静默删除必需schema/输入。

ureq请求60s/attempt，tokio额外总截止时间及取消watch覆盖等待、退避、读取和提交。总时限不会因重试重置。较长源码分析由多次有界request组成，不以单HTTP无限等候。未知window标known=false，使用既有32768保守估算并报告估算性质。每次完整序列化body都经`ContextBudget::check`，tool schema/results/raw protocol块计入；达到预算可以终止partial，不调用常规历史压缩器或借旧草稿续压。

OpenAI使用chat/completions、tools/function/JSON arguments与max_tokens或max_completion_tokens；Anthropic使用messages/top-level system、tool_use/result及既有thinking映射，签名块按协议原样续传。均要求合法终止、完整submit、schema及证据验证，不把max_tokens/length终止当完成。缓存token即使服务上报也只是服务统计，不授予应用旧缓存读取权限；本机不缓存或找回旧生成内容。

`AnalysisError = {code, phase, retryable, remoteState, diagnosticId, safeMessage, partialCoverage?}`。phase为resolve/preflight/request/read/submit/finalize；remoteState为notSent/possiblySent/responseStarted/completed/cancelledUnknown。常用code：`ANALYSIS_TARGET_INVALID`、`ANALYSIS_CONSENT_REQUIRED`、`ANALYSIS_CONFIG_CHANGED`、`ANALYSIS_SCOPE_CHANGED`、`ANALYSIS_INTENT_CONFLICT`、`ANALYSIS_TOOL_FORBIDDEN`、`ANALYSIS_SOURCE_RANGE`、`ANALYSIS_BUDGET_EXCEEDED`、`ANALYSIS_OUTPUT_CONTRACT`、`ANALYSIS_PROTOCOL_ERROR`、`ANALYSIS_TRANSPORT_ERROR`、`ANALYSIS_CANCELLED`、`ANALYSIS_DEADLINE`、`ANALYSIS_STALE_RESULT`、`ANALYSIS_UNKNOWN`。错误不含key/header/raw source/供应商任意回显，底层diagnostic只限status/协议/时间/hash/长度，不直接保存request body。

保持既有握手网络/429/5xx有限重试（最多2次、总3attempt，250/750ms），前提同intent/fence仍有效且未开始成功响应流。可能远端计费/生成的握手超时记录possiblySent，不承诺exactly-once外部执行；本地draft仍只结算一次。已开始响应流、非法SSE、预算/4xx/config/scope/取消均不自动重试。取消先封闭Capture与事件、递增fence，再返回；blocking reader可能直到timeout才退出，但迟到不得发事件/写候选。远端未确认停止一律保留cancelledUnknown，不能显示已停止远端或退款。

## 6. 运行持久化、幂等与恢复的唯一归属

FEAT-005拥有`reverse_analysis_run`与proposal revision，025本Story不新增数据库/审批表，不使用session/message/context表。既有会话设计 [DB-CR069](../DB/DB-CR069-会话运行通道与派发记录.md)仅作为兼容边界；旧逆向存储 [DB-CR107-FEAT005](../DB/DB-CR107-FEAT005-逆向草稿存储.md)由005增量补方案。本契约要求005 run记录：projectId/runId/snapshotId/manifestHash/sourceViewHash、requestId、intentDigest、provider/model/protocol/endpoint/config非敏感身份、expectedRevision、attempt/fence、state、started/ended、safe error及audit/result hash；不存秘密/源正文/任意raw协议块。

`UNIQUE(projectId,requestId)`，同ID同digest查原run（running/terminal/unknown），异digest返回冲突，绝不静默新run。每次网络attempt有受管本地claim与requestDigest；模型服务幂等header仅在既有已声明供应商能力支持时可用，不假设所有端点支持。开始前持久记录，结果通过005单短事务核state/fence/snapshot/revision后创建candidate，CAS失败不回写。transport不持proposal写入器。

重启把未闭合request/analysis状态归unknown并保留receipt；仅查询原run/result hash及真实候选落盘情况。没有已验证candidate不显示成功，不用旧输出恢复新生成段；确认放弃旧run后新的requestId、目标与确认建立新意图，保留原unknown事实，不复用旧fence。模型服务无法查询远端结果时明确该限制。

## 7. 发布资源权限接线约束

020的`PublishedArtifact/VerifiedChunk`读取仍由其host网关核绑定项目、publication/hash/revision/fileId、当前授权/撤销和bytes。025常规平台context若接此能力，来源标签应为`published-artifact`并持精确资源授权stamp；一个资源可读不代表consumer获得producer feature/sourceRoot权限。变更/撤销时历史内容不能再次注入，不能给合法旧资源读取补任意source scope转移。019消费只读导出安装不扩大模型权限。

此为后续独立源码GO的接口影响/测试点，不在本Story实现发布业务。`source-only-v1`执行段不提供该资源reader；不得把发布物/证明/原需求作为逆向输入以提高结果质量。纯源码run遇该工具名直接`ANALYSIS_TOOL_FORBIDDEN`。005的assisted普通AI提交结果必须明确analysisContext=assisted，不能借同schema冒称纯源码。

## 8. 实施与验证准入

后续拟精确白名单：新增`src-tauri/src/commands/platform_source_analysis.rs`及`platform_source_analysis_tests.rs`；`platform_agent.rs`仅最小transport/目标解析helper及`pub(crate) mod source_analysis`子模块挂载；`model_route.rs`仅提取显式protocol资格helper（保留CLI资格）。source_analysis作为platform_agent子模块可以受控复用父模块私有请求函数，不为其他Feature暴露任意`PlatformTurn`请求能力；无需新增Tauri命令、修改commands/mod.rs或lib.rs。providers/secret实现不复制、不改字段；FEAT005负责start/status/stop与DB、DTO、reader/gate，FEAT023负责公开工具绑定，各自另单Feature包。根给予源码精确GO后才实施，不能从本契约自动放行共享文件。

实现前核025与005reader/intent/fence/schema接口一致，接入不透明Target/Consent/gate。UI本包不新增页面/控件/滚动区，UI-SCROLL-001不适用；005界面/023目录仍受完整设计准入，不因本后端UI不适用而豁免。无schema/语义质量/真实外部数据证据时，只报告实际通过范围。OS盲评必须另设生成/评价进程与目录权限及泄漏探针；本方案只能证明应用级输入/工具隔离。

验证详见 [TEST-CR111-FEAT025](../Test/TEST-CR111-FEAT025-纯源码隔离模型调用.md)与[设计核查记录](../Test/REPORT-CR111-FEAT025-隔离调用契约核查.md)。现已准备隔离adapter及localhost双协议测试源码，尚未运行新增adapter/网络/模型/构建/软件测试；既有v15结果不可覆盖新实现。实施后全Rust、真实localhost双协议请求/禁读探针、迟到/取消/重启及普通聊天回归，由本域与根统一集成分别提供证据。

## 9. 本批实际Rust提案与账本细化（2026-11-29）

本批允许修改本域LLD/Test及隔离tmp，不写正式软件。正式目标仍为`platform_source_analysis.rs`、`platform_source_analysis_tests.rs`及父`platform_agent.rs`、`model_route.rs`四文件。当前提案实现宿主目标解析、opaque target、配置与secret私有值重核、三工具循环、schema校验、证据已发送行重建、预算/重试/取消及审计；未挂载进软件。

共享实际类型唯一来自`crate::commands::sync::reverse_contract`，采用005 `rust-domain-v1`、`source-only-contract-v1`；本次采用SHA256 `43c7e89c2b368d20aa96fb06230070fdd1d1a94ba9286d98ba92bc8481d8f132`。DTO/traits/Consent/Intent/Fence/Budget、`domain_hash`、`materialize_reads`和`read_receipt_hash`均不复制；源片段只对reader返回的原安全字节核hash，不再归一化。输出schema直接调用005 `sync::reverse_semantic::proposal_schema()`，正式挂载须使这两个模块对crate可见；Consent生产mint仍只限sync，测试factory只允许`cfg(test)`。

每个read先追加`sentBytes=0`基础receipt。每次网络attempt先Prepared；共享父transport在实际`send_bytes`前的受限guard核同意到期、配置/secret、fence、总deadline及累计发送预算，再持久Started，成功才进入网络。guard失败只保留Prepared，不伪造Started或Finished；实际Started后才追加Finished。取消/失效使Finished无法落盘时，未闭合Started仍是005重启unknown对账的依据。所有sourceSends对应实际保留消息中的完整字符串字面量，终态只按Started累加，Prepared/Finished不重复计费或发送字节。Started仅表示交给网络，不证明远端收到或退款。

正常生成段只持冻结reader及受限gate/sink/config-check能力，不持Connection/AppHandle或通用工具上下文；privileged config-check内部只可重读配置和受管secret，返回通过/安全错误，不导出资料。父transport提取`request_model_payload`供普通聊天和隔离调用共用，保留原HTTP/SSE/2MiB/60秒/取消Capture。隔离调用不传普通Channel，供应商原始错误与thinking仅临时在内存，不进入正常事件或错误。总deadline通过派生watch关闭Capture，再等共享请求返回，不能直接丢弃future使阻塞线程继续发布。

模型提交后宿主补齐尚未分页的清单，仅用于审计完整未读文件分母；这些read有receipt但sentBytes=0，不再送给模型。行覆盖按已发送receipt求并集，重复读/重试不虚增；证据允许引用已发送页的子行段或跨已发送页连续范围，使用实际发送过的安全行重建并核excerptHash。最终语义校验、run持久化、幂等、stop推进fence及候选CAS仍由005负责；adapter Completed只表示传输生成段完成，不是候选已落盘或用户验收。

本批无新UI、滚动区或数据表，UI-SCROLL-001不适用，run/审计DB复用[005现行数据设计](../DB/DB-CR111-FEAT005-语义逆向修订与审核.md)。普通发布/部署的025 scope接线属于后续独立包，本轮只在source-only dispatcher拒绝这些工具。Rust格式解析不等于类型编译；软件测试、005实际联调、重启对账和语义质量保持未执行。

## 10. 首次真实失败修复：source-repair-v2（2026-11-29）

用户本次明确授权修本域真实提案和独立lab编译/18测试；正式四源、配置/依赖、候选产物、005、根lab与共享入口冻结。先复制旧完整包至history-source-v1，再复制固定根lab的411文件逐SHA核验，只替入025四目标。唯一共享target串行受检编译；不启动其他代理/Codex/native或外部模型。

选定最小修复：accepted stream显式恢复阻塞，保留原3秒读超时；空连接取消不消耗response，部分HTTP和非预期I/O继续失败；Drop正常传播worker失败，unwind时不二次panic。production guard的config/gate/账本锁可能阻塞越过总deadline，故在慢回调/锁等待之后以及写Started前重核取消、绝对deadline与consent有效期。50ms原总预算不扩大，普通聊天调用路径及两个父helper提案字节不变，不换HTTP/SSE栈、不复制005类型。

真实mode8探针先复现deadline返回后迟到Started（17通过/1失败），修复后双协议deadline与主动取消均Prepared-only、wire0、等待后账本/事件不增加。全部原18函数最终实际18/18；连接拒绝仍为TRANSPORT，退避与跨round总deadline分别为DEADLINE，strict错误期望未放宽。原Win10035历史没有mode标记，本次旧reader诊断未复现，不冒认历史mode。完整生产/夹具修改、逐mode审计、源SHA、命令、失败与未验范围见修复报告。

数据设计复用005既有contract/run/receipt/CAS，无新表；UI-SCROLL-001不适用，无UI/滚动区域。正式sourceGO、最新005＋025集成、持久重启/最终CAS、全库/全聊天、外部模型质量、OS盲评及用户验收仍待根/责任域执行。回退仅可在本域提案恢复已备份旧包并重新核验；不自动回写或回退正式软件。
