# WP-CR229-FEAT005：逆向质量合同与汇总执行工作包

- 授权：用户2026-12-30「授权编码」，随后明确「允许」两个独立子代理上下文分别实现；本上下文唯一Feature为FEAT-005／STORY-142，负责CR229-01～07／09中质量合同及汇总责任，不代替FEAT-031接线。
- 采用：CR-229／LLD-CR229／UI-CR229-v1，设计资源SHA-256 DA197462F8B6388F3BAF25E549607C51E4C15C23391CC134C6267918F99AA6A4；UI-SCROLL-001采用UI-CR049-v1，700ms，规范SHA-256 A7CFE6449D07A76B0C83C9F3C6DB280A3F42EB4AFE00DEB4D3882AF7EA3FBD7C。
- 允许文件：reverse_coverage.rs、reverse_synthesis.rs、reverse_reconcile_store.rs、reverse_template.rs及由其包含的自包含质量／汇总模块与测试；本工作包和验证报告。其他Feature文件不改；mod.rs接入由FEAT031负责。
- 现状保护：reverse_reconcile_store.rs、reverse_template.rs已有未提交改动；仅局部修改，其他会话工作不回退。无依赖或数据库Schema变更，复用运行工件与回执。
- 计划：①定义v9动作与标题门；②保守全局归并与无损审计；③已登记树汇总渲染；④定向回归和编译核查。update_plan工具本环境未提供，以本工作包维护进度。
- 验证：动作缺失／重复／未知引用、同surface查询不能替代新增／修改、占位标题不发布、同动作跨端聚合且AC证据不丢、相似不同对象不误并、全局编号与独立文件标题、旧v6行为保持。
- UI范围：只生成符合已确认设计的Markdown，不改阅读器或滚动机制，无新增受影响滚动容器；UI-SCROLL-001软件动态对照由集成验证登记，本模块不把静态生成测试当动态滚动通过。
- 不包含：真实模型调用、生产数据／凭证／私密会话、改历史模板／已有需求、构建或替换便携版、提交／发布。
- 当前进度：v9动作／名称门、保守归组及无损审计、已登记回执汇总已编码；最新纯Rust旧新回归64/64通过（其中CR229新测13项）。早期cargo check --lib --offline通过；最新组合由FEAT031核查，本域不争抢Cargo锁。主crate完整测试、真实模型未由本域验收。

## 已实现接口与行为

- reverse_synthesis 新增 synthesize_candidate_v9／validate_candidate_v9，旧synthesize_candidate与v6入口行为不变。reverse_quality.rs为path子模块，不改mod.rs。新版库存按surface.actions逐动作要求真实对象／操作／入口／结果和证据；每facet完整actionDispositions，缺项／重复／未知引用拒绝。
- 具体业务名称不合格的capability不发布，动作改unresolved并保留分母和原因；同surface其他可确定动作可继续生成，不发布占位E/F/S。不改变正文未知规则披露。
- 新版父项按actor＋规范epicTitle/featureTitle归组，来源businessOutcome/goal的字面差异不再拆同名规范父项，原语义完整保存在aggregation。故事按明确同义动作title＋对象/操作＋规则／已知状态边界归组；规则不同保守分开，同候选语义范围仅一套已知状态时允许空状态补充，多套已知状态集合分开。不按字符相似强并；任意业务同义词、父项同名异义的模型语义判定仍依赖提示及真实质量验证，不能声称宿主证明了全部语义等价。
- 每个Story记录sourceCapabilityIds；宿主核对所有capability唯一分配、证据／surface／规则／状态／错误／恢复／副作用／未知／逻辑六项及各Given/Then完整保留，生成aggregation审计映射。
- actionCoverage保留全部已发现动作，分别列处置率、可证覆盖率、未检查路径数及范围声明，零分母为null。未覆盖动作使validation为partial，不借高评分放行。
- 分片分页可选actionDispositions按actionId合并，重复处置拒绝；旧页不出现新空字段。
- automatic_reconcile仅v9回读实际登记targets及其父链生成requirementSummary，目录／稳定ID锚点和E/F/S一二三级标题一次同树计算；正文标题降为四级，独立源文件不改。汇总失败保留已成功targets并标partial，附requirementSummaryError；旧版回执无新字段。运行时单独.md封存由FEAT031负责。

## 检查与未验证

见 docs/Test/REPORT-CR229-FEAT005.md；本域无新数据库Schema或阅读器样式，不读取真实用户库／资料，不真实模型／打包／提交。滚动规范义务保持，不能用生成Markdown单测代替软件动态视觉。

## 主协调预审反馈（请完成时逐项核对）

1. `prepare_shards` 中应确保逐动作 `evidenceRefs` 不会在能力/Story收集时丢失；仅验证surface归属和object/operation键不够。
2. 同角色同title但权限范围/状态机不同不能因object/operation同名强合并；父链审计不能只核Story标题。保守策略需明确；跨分片同业务父项使用规范epicTitle/featureTitle，而不是仍按goal/businessOutcome字面分散。
3. `validate_candidate_v9` 在清理占位capability后旧合同校验须消费prepared，不能一边去掉占位实体一边用原shards要求完整，导致确定部分也阻断。保留unknowns及动作分母。
4. 汇总需确认回执字符串真正由宿主写入受管工件，不能只有JSON字段没有可读文件。请与FEAT031工作包接口对接。
5. 请输出宿主函数实际生成的合成 `docs/Test/cr229-software-fixture/requirement-summary.md` 和独立Story文件，主协调已准备 `docs/Test/cr229-reader-harness.html`（实际renderMarkdown/既有样式/滚动机制）用于隔离对照。最终报告写清夹具生成命令和测试结果，不把手编Markdown当宿主输出。
6. 主协调聊天发来的正文可能被平台丢弃，请及时在此更新进度和API；FEAT031继承上下文代理已成功接手，读取其WP可互通。

## 预审反馈闭环补充

- 动作evidenceRefs及sideEffects安全并入关联capability，扫描证据补入shard证据表；候选／AC校验使用补齐后的capability，动作原证据不再只留覆盖表。
- 规则与已知状态加入Story归并键，并审计归并边界，新增本人／组织全量及不同状态机反例。该策略偏保守，可能保留需人工确认的同义规则故事，不能将其包装为完整LLM全局规范化。
- 规范父项名称归组、部分无效名称继续生成兄弟项均有测试；父项同名异义缺少可验证语义映射时仍是质量风险，交主协调登记。
- 软件夹具实际生成命令：`docs/Test/generate-cr229-software-fixture.ps1`，直接提取正式create_document／criterion_body／is_standard_content源码编译，并调用正式render_registered_summary。产物在`docs/Test/cr229-software-fixture/`，2 Epic／3 Feature／6 Story及STORY-002独立文件；ID为合成预设，未执行SQLite正式登记，不伪装真实运行。
- 最新隔离测试64/64通过（1.20s），日志`docs/Test/cr229-feat005-tests.log`；diff --check通过，仅既有LF/CRLF提示。动态视觉和完整集成由主协调报告。
