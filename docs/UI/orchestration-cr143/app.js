/* UI-CR143-v4 · reverse-six-step-v4 · 仅合成设计演示。仅合成设计演示；无网络、原生IPC、真实CLI、真实定时器执行。 */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const copy = x => JSON.parse(JSON.stringify(x));
  const params = new URLSearchParams(location.search);
  const scene = params.get('scene') || 'edit';
  // CR-227 / UI-CR227-v1：运行详情节点输出按需读取的演示态（''=已读取；loading=读取中；error=读取失败）。
  let nodeDetailState = params.get('nodeDetail') || '';
  const key = 'nestcraft-ui-cr143-v1:' + (params.get('project') || 'PRJ-1042');
  const projectName = params.get('projectName') || '预约服务';
  const modelCatalog = {Codex:['GPT-5.2 Codex','GPT-5.2'],Claude:['Claude Sonnet 4.5','Claude Opus 4.5'],Grok:['Grok Code']};
  const kindLabels = {start:'开始',end:'结束',execution:'执行',review:'评审',decision:'判断',merge:'汇聚'};
  const symbols = {start:'▶',end:'■',execution:'›_',review:'✓',decision:'◇',merge:'⑂'};
  const stateLabels = {pending:'待执行',running:'运行中',success:'已成功',failed:'失败',blocked:'已阻断',skipped:'已跳过',cancelled:'已取消',rework:'返工中',continued:'携问题结束',partial:'部分完成',incomplete:'材料不完整',stale:'版本失效'};
  const requirements = [
    {id:'EPIC-01',kind:'epic',name:'可预约的社区活动',description:'参与者选择活动时段完成预约；满额拒绝、取消回补，运营可查看占用。'},
    {id:'FEAT-011',kind:'feature',name:'预约主流程',description:'从选择时段到确认预约，覆盖时段容量、幂等请求和取消回补。'},
    {id:'STORY-0104',kind:'story',name:'取消预约与名额回补',description:'用户取消自己的有效预约，释放名额；重复取消保持幂等并留下操作记录。'}
  ];
  // 既有全局模板（正向开发／逆向整理／重构前重大问题分析）：此前因没有模板管理入口被当作内置项，本身就是全局模板。
  const builtinTemplates = [
    {id:'builtin-forward', scope:'global', track:'forward', name:'正向开发', description:'从目标到结果：理解需求、实现任务、验证结果与评审。'},
    {id:'builtin-reverse', scope:'global', track:'reverse', name:'逆向整理', description:'从现有代码梳理业务需求与设计：六步取证、双向评审，显式选用时采用 reverse@7 版本规则。'},
    {id:'builtin-refactor', scope:'global', track:'refactor-assessment', name:'重构前重大问题分析', description:'只读分析当前代码中的重大设计问题与重大缺陷，形成重构输入；不修改代码。'}
  ];
  const trackLabel = {forward:'正向',reverse:'逆向','refactor-assessment':'重构前分析',none:'空白'};
  const scopeLabel = {project:'项目模板',global:'全局模板'};
  const seedTemplates = () => ({
    project: [
      {id:'tpl-project-delivery', scope:'project', track:'forward', name:'需求交付七步', description:'理解需求与设计 → 实现任务 → 验证结果 → 评审与判断，保留不通过退回线。'},
      {id:'tpl-project-reverse', scope:'project', track:'reverse', name:'存量代码整理为需求', description:'六步逆向取证与评审，输出 PRD / LLD / DB / UI 资料。'}
    ],
    // CR-220：模板只有项目／全局两类；正向开发、逆向整理、重构前重大问题分析即全局模板，无独立内置类型或内置起点分组。
    global: [
      ...builtinTemplates.map(b => ({...b, scope:'global'})),
      {id:'tpl-global-onboarding', scope:'global', track:'forward', name:'跨项目接入检查', description:'新项目接入时先核对目标、依赖与验证口径。'}
    ]
  });
  const globalTplKey = 'nestcraft-ui-cr220-global-templates-v1';
  const projectTplKey = 'nestcraft-ui-cr220-project-templates-v1:' + (params.get('project') || 'PRJ-1042');
  const readTpl = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return Array.isArray(v) ? v : fallback; } catch { return fallback; } };
  let templates = params.has('fresh') ? seedTemplates() : {project: readTpl(projectTplKey, seedTemplates().project), global: readTpl(globalTplKey, seedTemplates().global)};
  const allTemplates = () => [...templates.project, ...templates.global];
  const findTemplate = id => allTemplates().find(t => t.id === id) || builtinTemplates.find(t => t.id === id) || null;
  const defaultSchedule = () => ({mode:'manual',frequency:'weekly',time:'09:00',days:[1,2,3,4,5],monthDay:1,interval:2,months:[1,4,7,10],minutes:[0,30],hours:[9,17],timezone:'Asia/Shanghai',missed:'跳过',overlap:'跳过本次',timeout:120,queueLimit:1,parallelism:2});
  const prompt = (name, reverse = false) => `目标：${name}。\n\n输入：${reverse ? '当前项目中所选源码与上游分析结果。' : '已选择的需求、设计与上游输出。'}\n\n执行要求：\n1. 核对本节点的输入资料和参考信息。\n2. 在当前任务范围内完成工作，说明依据与未解决项。\n3. 保留用户已有修改；缺少必要信息时明确说明。\n\n输出：将结果写入本节点指定的输出文件，附简要说明，供下游继续使用。`;
  const reverseVersion = 'reverse-six-step-v4';
  const isSixStep = t => [reverseVersion,'reverse-six-step-v3-r4','reverse-six-step-v2'].includes(t?.templateVersion);
  const isR4 = t => [reverseVersion,'reverse-six-step-v3-r4'].includes(t?.templateVersion);
  const isRefactor = t => t?.templateRef === 'refactor-assessment';
  const evidenceIds = ['evidence-interaction','evidence-service','evidence-integration'];
  const requirementProducers = ['scan',...evidenceIds,'extract'];
  const referenceEnvelope = '仅路径引用：artifactId / relativePath / sha256 / byteLength / schemaVersion / snapshotId / producerAttempt / revision；按业务域分页读取原件，不内联上游正文。';
  const reverseScope = '边界：仅演示合成项目资料，不调用真实 CLI、文件系统或业务工具。源码行为只是取证事实，不自动成为已确认需求；未证实内容标待核验，禁止虚构确认、运行或验收。保护已有需求、设计及用户草稿。逆向仅生成PRD、LLD、DB、UI资料，不生成测试资料；模板自身验证不受影响。';
  function reversePrompt(title, inputText, instructions, outputText) {
    return `目标：${title}。\n\n输入：${inputText}\n\n工作要求：\n${instructions.map((s,i)=>`${i+1}. ${s}`).join('\n')}\n\n输出：${outputText}\n\n${reverseScope}`;
  }
  const producerContract = '若宿主提供JSON完整只读派生视图，按其path/hash分页读全；原件hash绑定不变，视图不是摘要。ID合同：surface/evidence/capability/Epic/Feature/Story/AC/domain ID仅1～120个ASCII字母、数字、下划线或连字符（[A-Za-z0-9_-]），例如scan-S001、scan-V001、evidence-service-C001；禁止点号(dot)、冒号(colon)、空格或中文，仅限制ID，不限制中文标题或源码path。新ID使用生产节点前缀，全局唯一；引用及返工逐字复用已有ID，未知映射不得猜修。refs值仅用真实证据ID；unknown无证据写unknowns，不造surface或虚构引用。分页合同：kind、schemaVersion:1及本合同所有必需数组每页不省（未用为[]），pagination页号连续、totalPages一致，不混用result.json与分页文件；共享元数据仅首页声明或所有声明页完全一致，不逐域替换schema。分页条数由当前节点schema决定，不复制其他节点专属字段；每次Write完整JSON正文目标<=16KiB，适配现有8192输出预算；超限继续新页或分次完整写，不截尾、不减少分母。先保存并校验完整页再下一页，结束前核对全量key、refs、filePaths、page总数。';
  const capabilityPageContract = '能力分片页只输出 capability_shard 合同字段。checkedPaths 与 pathUpdates 是 surface_inventory 的入口账本处置字段，不得输出、复制或拆分到能力分片页；这里只保留 surfaceIds、capabilities、dispositions、evidenceRefs、issueReceipts、unknowns、conflicts、omissions，以及宿主绑定的 nodeId、facet、snapshotId、manifestHash。';
  const scanProfileContract = 'scan profile是同一项目画像：首域提供全局profile，其余域/页省略；禁止逐域改变profile或替换schema，业务domain放surfaces.domainId。新策略entry-map-delta-v1：宿主每域约1.25MiB目标、按更细目录组织域，最多12域/14次调用（含共用2次技术修正），并发2；导航锚点只排序，不删除低排名path或缩减完整域分母。原scan1800秒/run120分钟预算不重置。';
  const scanPathContract = 'entry-map-delta-v1只输出pathUpdates增量，不写checkedPaths；path从完整frozen source index逐字复制，完整sourcePath账本与源码均保留。pathUpdates每路径至多一次，仅报告有实际核查依据的更新；非checked须显式reason，未读完整file不能因读过一个窗口标checked。宿主先核完整分页及所有引用，再对完整域path展开：未更新路径明确status=unresolved、reason=入口扫描未核查此路径正文、空证据数组（宿主evidence:[]，输出字段evidenceRefs:[]），绝不默认checked；空白、测试支撑、低排名及无surface路径均留在分母。旧scanBatchVersion=1且未选择新策略时仍严格要求完整checkedPaths，不套用增量缺省。';
  const scanBatchDesign = 'entry-map-delta-v1：scan只建立入口地图，不在此阶段完整复做capability/Story/AC；完整业务语义与覆盖由后继三槽取证和extract承担，partial+gaps不是语义pass。静态导航锚点只用于定位、不是业务证据，须按实际注册/符号读取源码窗口确认入口，不据目录名或静态锚点虚构surface。128–256KiB正文阅读是首轮规划目标、不是硬限；必要时继续读取，不硬裁surface、不删低排名path。128KiB仍是源码UTF8读取窗口，同一域调用可读多窗口；大文件按400行或16KiB先到切窗，超长行按同源UTF8边界保留行号/字节区间，未完成整file不标checked。工具仅Read/Glob/Grep/Write/Edit，禁止Bash/Python/Node、脚本生成执行、自行安装；工具缺失结构化报告，不扩大权限。持续写完整小页并由宿主核验封存receipt，单次Write目标8KiB；每页保留原必需数组及pathUpdates，即使为空也写[]。宿主先核完整分页/引用再展开完整域路径，确定性重分页，最终仍≤100文件、原文与规范输出各≤8MiB才发布唯一surface_inventory；缺第9/11页继续拒绝，原件raw hash不改。检查点与最终输出分离，domainId/windowId/attempt只在宿主封套；局部窗口或入口地图合同通过不冒充完整语义验收。保留18节点与原预算。';
  const scanProducerContract = producerContract;
  const scanResumeDesign = '新设计待实现 · 检查点绑定project/run/node/snapshot/sourceHash/contractVersion/promptHash/toolPolicyHash/batchId/attempt及页hash。消费只传路径/hash，不内联正文；实际工具目录须与白名单一致，不扩大权限。恢复先停旧writer并核验全部依赖和页原件，只重做未封存子批；同路径hash变化、工具变更或迟到回执均拒绝。单批超时/取消/损坏保留已验证页，累计scan原1800秒及流程120分钟预算不重置、最多2次技术修正共用且不占业务三轮；额度用尽只能停止，不自动另开run或第4次全仓。未完成页不能登记E/F/S或计相似度。';
  const augmentContract = '逆向模式augment-existing：宿主冻结平台已有Epic/Feature/Story/AC与追踪资料基线，绑定projectId/baselineHash/revision；baseline只用于匹配，不代替源码取证。start.config.reverseMode=augment-existing|source-only，reverseAugmentationVersion=1。requirements_baseline含baselineHash及tree/sources/full docs受管引用。先匹配现有业务成果及唯一父链；独立augmentation-plan-001.json等连续分页（小仓可用单augmentation-plan.json，但两种命名不可混用）kind=augmentation_plan，建议每页约10 entries且单次Write目标≤8KiB；entries含key/action(reuse/create/needs_review)/existingEntityId/expectedDocumentHash/reason/evidenceIds/reviewKind(ac_gap|ambiguous)。宿主校验页号/totalPages/entry key全量唯一后合并所有计划页、封存各原件并绑定candidateHash；计划不送strong candidate collector，requirements_candidate仍是自包含强合同。不能猜宿主归一后candidateHash，由宿主可信填入绑定。已有E/F缺Story只create Story；匹配已有条目reuse，真正遗漏才create；歧义/冲突needs_review不得自动登记。已有Story缺AC只输出补充建议，不覆盖原Story、不改确认/验收/状态。零新增是合法结果，输出coverage与复用回执，不强造E/F/S；needs_review不能算已覆盖或成功。登记前重验baselineHash，漂移技术阻断；保留原件、用户修改和历史运行。source-only仅依据冻结源码生成候选，不读平台需求基线作为模型输入，不做增补复用、不生成额外augmentation plan；两模式均不读取生产或私密数据。';
  function makeReverseTask(name, source, n, reverseMode = 'augment-existing') {
    const setup=(id,kind,title,inputText,instructions,outputText,extra={})=>({...n(id,kind,title),input:inputText,reference:referenceEnvelope,output:outputText,inputMode:'ancestors',prompt:reversePrompt(title,inputText,instructions,outputText),...extra});
    const scan=setup('scan','execution','① 画像与入口账本','宿主已冻结的生产源码白名单与snapshotId；排除范围',[
      '冻结由宿主完成，不重新扫描工作树；只整理项目画像与入口地图，识别角色/动作/入口线索，不在scan阶段完整推导capability/Story/AC。',
      '按业务域生成分页入口地图；interaction/service/integration是同一业务域的三维取证槽，不是三个Epic。按实际注册/符号窗口确认入口；新增入口追加同代账本，不删分母、不硬裁surface。',
      '不读取凭证、生产或私密数据；未知与未读显式留unknowns/omissions及unresolved，不将入口地图完成写成业务全覆盖。无UI或存储须有不适用依据。',
      '输出kind:"surface_inventory"、schemaVersion:1；surfaces:[{id,title,domainId,facet,description,evidenceRefs}]，facet仅interaction/service/integration；evidenceRefs:[{id,path,startLine,endLine}]；pathUpdates:[{path,status,reason,evidenceRefs}]，status仅checked/unsupported/excluded_with_reason/unresolved；unknowns:[]、omissions:[]、issueReceipts:[]。所有原必需数组与pathUpdates每页均保留，新策略不写checkedPaths；profile沿原共享元数据合同。',
      scanProfileContract,
      scanPathContract,
      scanProducerContract,
      scanBatchDesign,
      scanResumeDesign,
      augmentContract
    ],'entry-map-delta-v1：surface_inventory/schemaVersion:1，原必需数组+pathUpdates；完整分页/引用校验后宿主展开全域未核路径为unresolved，不默认checked；保留原件raw hash与完整分母');
    scan.batchDesign='entry-map-delta-v1';
    const evidence=[['interaction','交互取证','角色输入、页面动作、主流程、取消、空态、错误、无权限及恢复'],['service','服务取证','API/IPC/CLI/任务入口、校验、权限、状态迁移、写入副作用、重试及恢复'],['integration','数据与集成取证','实体、字段、约束、持久化、请求与事件契约；远端未知不猜测']].map(([slot,title,scope])=>setup('evidence-'+slot,'execution',title,'入口账本及本槽业务域分页清单；'+referenceEnvelope,[
      `按每个业务域分页取证${scope}；逐surface记录covered/partial/not-applicable/unknown与证据。`,
      '只产能力事实、证据、遗漏与冲突，不构造独立Epic；三槽并行，保留唯一surfaceId及来源版本。',
      '部分、失败及未读页不得伪装全量完成；续跑校验snapshot/revision/hash，原件不覆盖，未受影响分页仅在依赖hash一致时复用。',
      `${producerContract}\n\n${capabilityPageContract}`
    ],'evidence-'+slot+'/domain-pages.json',{evidenceSlot:slot,reverseFacet:slot,reverseContract:'capability-evidence:v1',ArtifactSource:'managed-run-artifact'}));
    const extract=setup('extract','execution','② 统一归并与宿主登记','三槽全部有效分页原件、入口账本、问题清单；'+referenceEnvelope,[
      '完整消费三槽有效分页，按业务成果统一归并E/F/S/AC；跨端重复能力唯一父链，技术层不是Epic，AC须可观察且有源码证据。',
      '分页保存候选，保留事实、推断、未知、遗漏、冲突及stable key，不内联上游全文，不覆盖用户资料。',
      '模型仅输出requirements_candidate合同JSON；宿主子阶段先执行schema/父链/引用/证据/覆盖强校验，再转换登记合同并登记、回读真实编号及回执。',
      '强校验失败或登记回读不一致立即技术阻断，不进入语义评审、不占三轮业务额度；模型不自行写需求文件或调用登记工具。',
      '评审问题按producer定向回补scan/三取证槽/extract；每轮保留原件、候选revision与变更记录。',
      '输出kind:"requirements_candidate"；epics:[]、features:[]、stories:[]、acceptanceCriteria:[]、coverage:[]、evidenceRefs:[]、unknowns:[]、conflicts:[]、omissions:[]、issueReceipts:[]；每个Story有结构化AC、surface与真实证据，coverage逐项处置全部surface。',
      producerContract,
      augmentContract
    ],'.nestcraft-output/page-001.json等requirements_candidate分页；宿主校验与登记回读回执',{hostStages:['requirements-check','register-readback']});
    const review=(id,title,inputText,stage,returnTarget)=>setup(id,'review',title,inputText,[
      '按参与者逐一独立复核；允许同一种 CLI 配置多名评审，分别保存模型、角色提示词、结论与证据。',
      'artifact-readonly受限工具仅list/read本run白名单受管原件；不是普通文件只读权限，不提供shell/写入/联网/任意MCP；旧no-tools模式不迁移。'+referenceEnvelope,
      '按Feature子树需求→源码、完整入口账本源码→需求做双向复核，再跨域查重；必需分页记录读取范围及hash。材料不可读、hash失效、未验分区或技术错误标incomplete并阻断，不算语义通过或否决、不消耗业务轮次。',
      stage==='requirements'?'核对业务覆盖、E/F/S父链、AC可验证性、证据完整性以及需求页登记一致性；augment-existing逐项核冻结T0基线、augmentation plan及reused/created/needsReview回执与candidate源码。必需材料不可读为incomplete，仍仅list/read本run固定白名单、不读取任意path。':'核对 PRD/LLD/DB/UI资料相互一致、与 E/F/S/AC 对应，并确认适用与不适用依据。',
      `每名参与者必须通过才算本轮通过；不通过定向返回${returnTarget}，不得以多数通过代替。`,
      '本阶段最多评审3轮，含首轮；第1/2轮失败修订后重审。第3轮仍失败，保留各评审意见、未解决问题、影响与下一步后继续，不标通过。',
      '阶段最多3轮含首轮；讨论轮次独立。每次评审尝试沿用一轮独立评审加一轮讨论（review.rounds=1）；maxReturns=2只限制阶段退回次数，不控制内部讨论。',
      '逐条问题以字符串记录，包含 targetNodeId=<实际节点id>、issueId、producer、surface/entity、问题、依据和补充要求；需求问题目标为scan/evidence-interaction/evidence-service/evidence-integration/extract之一，资料问题目标为prd/lld/db/ui之一；测试资料不属于逆向生成或回补范围。',
      '需求评审与资料评审轮数独立计数，不共享返工额度；不因进入下阶段而清空前阶段问题。'
    ],stage==='requirements'?'需求评审逐人逐轮结论.json；需求遗留问题.md':'资料评审逐人逐轮结论.json；资料遗留问题.md',{
      reviewStage:stage,reviewRule:'全员通过',discussionRounds:1,
      reviewers:[
        {cli:'Claude',model:modelCatalog.Claude[0],prompt:stage==='requirements'?'独立审查需求业务边界、E/F/S拆分及AC可验性。逐项引用代码证据和需求页登记位置，输出通过或不通过及需修订项，不代签用户确认。':'独立审查PRD与UI场景是否覆盖需求和AC；逐项列问题、资料分类、目标节点、证据、影响与通过/不通过结论。'},
        {cli:'Codex',model:modelCatalog.Codex[0],prompt:stage==='requirements'?'独立审查源码证据、父链、遗漏及需求登记一致性。区分事实和推断，给出逐项依据与通过/不通过结论；不能因其他评审通过而跟票。':'独立审查LLD、DB的契约、适用性及AC映射，核对四类资料一致性；不要求逆向生成测试资料。输出通过/不通过及定向补充位置，不修改无关资料。'}
      ]
    });
    const gate=(id,title,stage,reviewNode,returnTo)=>setup(id,'decision',title,'本阶段每名评审的逐轮结论与未解决问题',[
      '所有参与者通过：继续到下一步骤。',
      '未全员通过且尚未到本阶段上限：沿退回线定向补充，再重新评审。',
      '达到本阶段第3轮仍未全员通过：保留问题、证据、影响与处理责任，继续后续步骤；不能标成评审通过。'
    ],'本阶段判断与问题移交记录',{reviewStage:stage,reviewNode,returnTo,maxRounds:3,maxReturns:2,onReturnLimit:'continue',reworkTargets:stage==='documents'?['prd','lld','db','ui']:copy(requirementProducers),onExhausted:'保留问题并继续',targetedReturns:stage==='documents'?['prd','lld','db','ui']:null});
    const fork=setup('documents-fork','merge','④ 并行生成追踪资料','需求登记与需求评审问题清单',['同时派发四类资料节点；保留前阶段问题，不串行等待同级资料。'],'四路并行资料任务',{subtitle:'PRD / LLD / DB / UI · 并行'});
    const categories=[
      ['prd','PRD','范围、业务规则、权限、边界、未决项和确认依据；引用Story的AC，避免重复维护。'],
      ['lld','LLD','模块、流程、接口契约、错误处理、实现边界及验证方式；区分现状事实与建议。'],
      ['db','DB','数据实体、字段、约束、权限及迁移；明确新增、复用或不适用及依据，不能伪造已建数据库。'],
      ['ui','UI','页面、导航、交互及正常/空/错误/无权限等状态；标明回填来源和设计缺口，保留有效设计。适用UI-SCROLL-001 v1/700ms，不禁滚动、不变宽、不丢草稿。']
    ];
    const docs=categories.map(([id,label,detail])=>setup(id,'execution',`${label}资料`, '已登记 E/F/S/AC、代码证据索引、需求阶段遗留问题；本分类资料评审意见（如有）',[
      `负责${label}资料：${detail}`,
      '从同一已校验candidate revision按Feature分批保存正文；与其它三路并行，记录关联Story/AC、来源版本、冲突与待补充项。候选变化使受影响资料／评审证据失效，依赖hash一致才能复用。',
      '评审退回时仅处理分配给本分类的问题；无关分类保留原产物与版本，不进行无差别重写。',
      '来源只读；仅输出严格 host JSON，顶层字段为 documents、notApplicable，字段内容遵守宿主提供的schema；适用资料与不适用依据分别归入对应字段，不添加Markdown围栏、frontmatter或自由文本尾注。',
      '由宿主校验JSON后登记资料；本节点不写资料文件、不调用MCP或假工具、不声称已实际登记。',
      '需求阶段未通过的内容继续标待核验，不因生成追踪资料而将其改成已确认或已完成。'
    ],`host JSON：documents / notApplicable（${label}）`,{documentCategory:id}));
    const merge=setup('documents-merge','merge','四类资料汇聚','四路资料与AC映射、需求阶段遗留问题',[
      '等待PRD、LLD、DB、UI全部返回；不适用项也须返回依据。',
      '按来源版本汇聚四类资料，核对AC映射、冲突及缺失；保留前阶段问题。定向补充后复用未修改分支。'
    ],'追踪资料清单.json；跨资料问题清单.md',{subtitle:'等待四路完成 · 定向补充后复用其他资料'});
    const summary=setup('summary','execution','⑥ 结果汇总并结束','需求页登记、四类追踪资料、两阶段逐人逐轮结论与遗留问题',[
      '汇总项目画像、E/F/S/AC登记、PRD/LLD/DB/UI链接及证据覆盖。',
      '分别列出需求阶段与资料阶段轮数、逐人结论、通过或第3轮失败继续状态；不得把流程结束写成全员通过。',
      '合并但不丢弃两阶段未解决问题，列编号、来源、影响、责任分类、下一步与待核验内容。',
      '说明只是合成设计演示；未运行真实CLI、未写真实需求页、未开发或验证正式软件。'
    ],'逆向结果汇总.md；两阶段遗留问题.json');
    const start=n('start','start','开始');start.templateVersion=4;start.config={reverseMode,reverseAugmentationVersion:1,scanBatchVersion:1,scanInventoryStrategy:'entry-map-delta-v1'};
    const nodes=[start,scan,...evidence,extract,review('requirements-review','③ 多 CLI 需求评审','E/F/S/AC、取证清单与需求页登记','requirements','取证与需求登记节点'),gate('requirements-gate','需求评审是否全员通过','requirements','requirements-review','extract'),fork,...docs,merge,review('documents-review','⑤ 多 CLI 资料评审','四类资料汇聚清单、AC映射及两阶段问题','documents','存在问题的资料分类'),gate('documents-gate','资料评审是否全员通过','documents','documents-review','prd'),summary,n('end','end','结束')];
    const edge=(from,to,label='',type='normal')=>({from,to,label,type});
    const edges=[edge('start','scan'),...evidence.flatMap(e=>[edge('scan',e.id),edge(e.id,'extract')]),edge('extract','requirements-review'),edge('requirements-review','requirements-gate'),edge('requirements-gate','documents-fork','全员通过／第3轮携问题继续'),...requirementProducers.map(id=>edge('requirements-gate',id,'未满3轮 · 按责任回补','return')),...docs.flatMap(d=>[edge('documents-fork',d.id),edge(d.id,'documents-merge')]),edge('documents-merge','documents-review'),edge('documents-review','documents-gate'),edge('documents-gate','summary','全员通过／第3轮携问题继续'),...docs.map(d=>edge('documents-gate',d.id,`未满3轮 · 仅补${d.title}`,'return')),edge('summary','end')];
    return {id:`task-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,name,description:'三槽分域分页取证、统一归并与宿主校验登记；六阶段双向评审，资料仅PRD/LLD/DB/UI。',template:'reverse',templateRef:'reverse',templateVersion:reverseVersion,reverseMode,reverseAugmentationVersion:1,scanBatchVersion:1,source,nodes,edges,schedule:defaultSchedule(),enabled:false,revision:1,run:null,runs:[]};
  }
    function makeTask(template = 'forward', name = '预约主流程交付', source = null, reverseMode = 'augment-existing') {
    if (template === 'refactor-assessment') return window.RefactorAssessment.create({id:`task-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,name,schedule:defaultSchedule(),enabled:false,revision:1,run:null,runs:[],source:null},function(id,kind,title){return {id,kind,title,cli:kind==='review'?'Claude':'Codex',model:kind==='review'?modelCatalog.Claude[0]:modelCatalog.Codex[0],effort:'默认',permission:'只读',retry:0,reviewers:kind==='review'?[{cli:'Claude',model:modelCatalog.Claude[0],prompt:''},{cli:'Codex',model:modelCatalog.Codex[0],prompt:''}]:[],returnTo:'merge',maxReturns:2,reviewRule:'全员通过',discussionRounds:1};});
    const reverse = template === 'reverse';
    const blank = !template || template === 'blank' || template === 'none';
    const n = (id,kind,title) => ({id,kind,title,cli:kind === 'review' ? 'Claude' : 'Codex',model:kind === 'review' ? modelCatalog.Claude[0] : modelCatalog.Codex[0],effort:'默认',prompt:prompt(title,reverse)+(source?`\n\n关联需求：${source.name}。\n本次范围：${source.description||source.name}\n只处理当前选择，不扩大到其它需求。`:''),input:source ? source.name : reverse ? '项目源码 · 所选目录' : '当前项目资料',reference:'项目设计与约定',output:`${title}.md`,permission:reverse?'只读':'工作区写入',retry:0,reviewers:kind === 'review' ? [{cli:'Claude',model:modelCatalog.Claude[0],prompt:'复核实现正确性与需求覆盖。'},{cli:'Codex',model:modelCatalog.Codex[0],prompt:'独立复核边界情况、验证记录与遗漏。'}] : [],returnTo:'work',maxReturns:3,reviewRule:'全员通过',discussionRounds:1});
    if (reverse) return makeReverseTask(name,source,n,reverseMode);
    const nodes = blank ? [n('start','start','开始'),n('end','end','结束')] : [n('start','start','开始'),n('prepare','execution',reverse?'梳理项目结构':'理解需求与设计'),n('work','execution',reverse?'提取业务能力':'实现任务'),n('verify','execution',reverse?'归并需求与设计':'验证结果'),n('review','review','评审结果'),n('decision','decision','评审是否通过'),n('end','end','结束')];
    const edges = nodes.slice(0,-1).map((node,i) => ({from:node.id,to:nodes[i+1].id,label:node.kind === 'decision'?'通过':'',type:'normal'}));
    if (!blank) edges.push({from:'decision',to:'work',label:'不通过 · 返回修改',type:'return'});
    return {id:`task-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,name,description:blank?'无模板 · 空白起点，可自由添加节点与连接。':source?`依据「${source.name}」生成，可继续调整流程。`:reverse?'从现有代码整理业务需求与设计。':'按当前目标完成工作，并复核输出结果。',template:blank?'none':template,templateRef:blank?'none':template,source,nodes,edges,schedule:defaultSchedule(),enabled:false,revision:1,run:null,runs:[]};
  }
  let taskA = makeTask('forward');
  let taskB = makeTask('reverse','现有项目需求整理');
  let taskC = makeTask('blank','每日资料整理');
  taskC.schedule.mode='cron'; taskC.schedule.frequency='daily';
  const custom = {id:'collect',kind:'execution',title:'整理资料',cli:'Claude',model:modelCatalog.Claude[0],effort:'默认',prompt:prompt('整理当日资料并归纳可复用结论'),input:'用户指定的资料目录',reference:'资料整理规则',output:'当日资料摘要.md',permission:'工作区写入',retry:0,reviewers:[]};
  taskC.nodes.splice(1,0,custom);taskC.edges=[{from:'start',to:'collect',type:'normal'},{from:'collect',to:'end',type:'normal'}];
  let tasks = [taskA, taskB, taskC];
  let storageError = false;
  let loadedSaved = false;
  if (!params.has('fresh')) {
    try {const saved = JSON.parse(localStorage.getItem(key) || 'null');if(saved?.version === 1 && Array.isArray(saved.tasks) && saved.tasks.length){tasks=saved.tasks;loadedSaved=true;}} catch {storageError=true;}
  }
  // CR-220：为用户演示历史运行记录列表（合成夹具，全部倒序）。
  function makeHistoryRun(t,{id,status,start,end=null,attempt=1,version=1,trigger='manual'}){
    const nodes=copy(t.nodes),statuses={};
    const activeId=(nodes.find(n=>n.kind==='execution'&&n.id!=='prepare')||nodes.find(n=>n.kind==='execution')||nodes[0])?.id;
    let reached=false;
    for(const n of nodes){
      if(status==='success')statuses[n.id]='success';
      else if(status==='running'){if(n.id===activeId){statuses[n.id]='running';reached=true;}else statuses[n.id]=reached?'pending':'success';}
      else if(status==='failed'){if(n.id===activeId){statuses[n.id]='failed';reached=true;}else statuses[n.id]=reached?'skipped':'success';}
      else if(status==='cancelled'){if(n.id===activeId){statuses[n.id]='cancelled';reached=true;}else statuses[n.id]=reached?'cancelled':'success';}
      else if(status==='rework'){statuses[n.id]=n.id===activeId?'rework':'success';}
      else statuses[n.id]=reached?'pending':'success';
    }
    return {id,status,fixture:status,start,end,attempt,trigger,version,snapshot:{nodes,edges:copy(t.edges),schedule:copy(t.schedule),revision:version,templateVersion:t.templateVersion},statuses};
  }
  function seedDemoRuns(list){
    const a=list[0],b=list[1],c=list[2];
    if(a){a.runs=[
      makeHistoryRun(a,{id:'run-a-10',status:'running',start:'2026-12-29T14:32:00+08:00',attempt:1,version:2}),
      makeHistoryRun(a,{id:'run-a-09',status:'failed',start:'2026-12-29T13:10:12+08:00',end:'2026-12-29T13:11:36+08:00',attempt:2,version:2}),
      makeHistoryRun(a,{id:'run-a-08',status:'success',start:'2026-12-29T11:45:03+08:00',end:'2026-12-29T11:47:21+08:00',attempt:1,version:2}),
      makeHistoryRun(a,{id:'run-a-07',status:'cancelled',start:'2026-12-29T10:20:00+08:00',end:'2026-12-29T10:20:35+08:00',attempt:1,version:1}),
      makeHistoryRun(a,{id:'run-a-06',status:'failed',start:'2026-12-28T17:05:40+08:00',end:'2026-12-28T17:06:22+08:00',attempt:1,version:1}),
      makeHistoryRun(a,{id:'run-a-05',status:'success',start:'2026-12-28T15:30:10+08:00',end:'2026-12-28T15:32:05+08:00',attempt:1,version:1}),
      makeHistoryRun(a,{id:'run-a-04',status:'success',start:'2026-12-28T11:12:00+08:00',end:'2026-12-28T11:14:10+08:00',attempt:1,version:1}),
      makeHistoryRun(a,{id:'run-a-03',status:'rework',start:'2026-12-27T16:40:00+08:00',end:'2026-12-27T16:43:00+08:00',attempt:2,version:1,trigger:'cron'}),
      makeHistoryRun(a,{id:'run-a-02',status:'success',start:'2026-12-27T09:05:00+08:00',end:'2026-12-27T09:07:12+08:00',attempt:1,version:1}),
      makeHistoryRun(a,{id:'run-a-01',status:'success',start:'2026-12-26T18:22:00+08:00',end:'2026-12-26T18:24:15+08:00',attempt:1,version:1})
    ];a.run=a.runs[0];}
    if(b){b.runs=[
      makeHistoryRun(b,{id:'run-b-02',status:'success',start:'2026-12-28T10:05:00+08:00',end:'2026-12-28T10:45:00+08:00',attempt:1,version:2}),
      makeHistoryRun(b,{id:'run-b-01',status:'failed',start:'2026-12-27T16:20:00+08:00',end:'2026-12-27T16:26:00+08:00',attempt:1,version:1})
    ];b.run=b.runs[0];}
    if(c){c.runs=[];c.run=null;}
  }
  if(!loadedSaved)seedDemoRuns(tasks);
  const state={selected:tasks[0]?.id,view:'edit',page:scene==='requirements'?'requirements':scene==='templates'?'templates':'tasks',node:null,zoom:1,scroll:[0,0],save:storageError?'error':'saved',scenario:scene,template:'',requirement:requirements[1].id,sourceKind:'feature',search:'',runFixture:'running',runDetail:null,tplMenu:null,previousFocus:null,aiOpen:false,aiDraft:null,aiHistory:[],aiPrompt:'',aiScope:'project',menuTask:null};
  if(scene==='run-list')state.view='run';
  if(scene==='empty') tasks=[];
  const task = () => state.templateEditor?.flow || tasks.find(t => t.id===state.selected);
  const node = () => task()?.nodes.find(n => n.id===state.node);
  document.documentElement.dataset.theme=params.get('theme')==='dark'?'dark':'light';
  $('#projectName').textContent=projectName;
  let saveTimer, toastTimer;
  function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,2600);}
  function saveMark(){const el=$('#saveStatus');if(!el)return;el.classList.toggle('error',state.save==='error');el.innerHTML=state.save==='saving'?'保存中…':state.save==='error'?'保存失败 <button class="text-button" data-action="retry-save">重试</button>':'✓ 已自动保存';}
  function changed(){if(state.templateEditor){state.templateEditor.dirty=true;const el=$('#templateFlowStatus');if(el){el.textContent='流程有未保存修改';el.classList.remove('error');}return;}if(task()){task().revision++;if(task().enabled){task().enabled=false;toast('定时配置已修改，重新启用后生效');}}state.save='saving';saveMark();clearTimeout(saveTimer);saveTimer=setTimeout(persist,250);}
  function persist(){try{if(state.scenario==='save-error')throw Error('演示保存失败');localStorage.setItem(key,JSON.stringify({version:1,tasks}));localStorage.setItem(globalTplKey,JSON.stringify(templates.global));localStorage.setItem(projectTplKey,JSON.stringify(templates.project));state.save='saved';}catch{state.save='error';}saveMark();return state.save==='saved';}
  function optionList(values, value){return values.map(x=>`<option value="${esc(x)}" ${x===value?'selected':''}>${esc(x)}</option>`).join('');}
  function field(label,control,help=''){return `<div class="field"><label>${label}</label>${control}${help?`<small>${help}</small>`:''}</div>`;}
  function input(name,value,attrs=''){return `<input data-field="${name}" aria-label="${name==='title'?'节点名称':name==='output'?'输出结果':esc(name)}" value="${esc(value)}" ${attrs}>`;}
  function select(name,values,value,label=''){return `<select data-field="${name}" aria-label="${esc(label||name)}">${optionList(values,value)}</select>`;}
  function textArea(name,value,label){return `<textarea data-field="${name}" aria-label="${esc(label)}">${esc(value)}</textarea>`;}
  function scheduleText(s){if(s.mode==='manual')return '手动执行';const dayNames=['周日','周一','周二','周三','周四','周五','周六'];return ({daily:'每天',weekly:`每周 ${s.days.map(x=>dayNames[x]).join('、')}`,monthly:`每月 ${s.monthDay} 日`,interval:`每 ${s.interval} 小时`,custom:`${s.months.join('、')} 月指定星期`}[s.frequency]||'定时')+(s.frequency==='interval'?'':s.frequency==='custom'?` · ${s.hours.join('、')} 时 ${s.minutes.join('、')} 分`:` ${s.time}`);}
  function cron(s){const [h,m]=s.time.split(':').map(Number);return s.frequency==='daily'?`${m} ${h} * * *`:s.frequency==='weekly'?`${m} ${h} * * ${s.days.join(',')}`:s.frequency==='monthly'?`${m} ${h} ${s.monthDay} * *`:s.frequency==='interval'?`0 */${s.interval} * * *`:`${s.minutes.join(',')} ${s.hours.join(',')} * ${s.months.join(',')} ${s.days.join(',')}`;}
  function previewTimes(s){
    if(s.mode!=='cron')return [];
    const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:s.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const results=[];const threshold=Date.now();let time=Math.floor(threshold/3600000)*3600000;const [h,m]=s.time.split(':').map(Number);
    // 按小时枚举并过滤分钟；不按分钟遍历多年日期，避免编辑器卡顿。
    for(let i=0;i<24*366*5 && results.length<5;i++,time+=3600000){
      const parts=Object.fromEntries(formatter.formatToParts(time).map(x=>[x.type,x.value]));
      const hh=+parts.hour,dd=+parts.day,mo=+parts.month;const wd=new Date(`${parts.year}-${parts.month}-${parts.day}T12:00:00Z`).getUTCDay();
      const match=s.frequency==='interval'?hh%s.interval===0:s.frequency==='custom'?s.months.includes(mo)&&s.days.includes(wd)&&s.hours.includes(hh):hh===h&&(s.frequency==='daily'||s.frequency==='weekly'&&s.days.includes(wd)||s.frequency==='monthly'&&dd===+s.monthDay);
      if(match){const mins=s.frequency==='interval'?[0]:s.frequency==='custom'?[...s.minutes].sort((a,b)=>a-b):[m];for(const minute of mins){if(time+minute*60000<=threshold||results.length>=5)continue;results.push(`${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${String(minute).padStart(2,'0')}`);}}
    }
    return results;
  }
  const reverseFixtures=['requirements-round-3','documents-round-3','both-round-3'];
  const r4Fixtures=['shards-progress','shards-partial','shards-failed','material-unreadable','stale-revision','resume'];
  const refactorFixtures=['complete','zero','partial','blocked'];
  const refactorFixtureLabels={complete:'报告 · 设计决策与回归约束',zero:'报告 · 已核范围零发现',partial:'报告 · 部分覆盖',blocked:'基线 · 无可读代码，阻塞'};
  const refactorCopy={
    complete:`合成报告 · 完成（演示）\n\n快照：演示工作树 r7（含本地变更） · 覆盖：预约、取消、恢复三条核心链路\n\n一、设计决策\nD-01｜先处理｜终态由多个入口分别决定。取消确认后，迟到的成功回调仍能改写终态，恢复时再次呈现成功。\n证据：demo/cancel.ts:18 cancel → 写入取消；demo/finish.ts:42 finish → 覆盖终态；demo/resume.ts:27 restore → 读取展示。合成静态推演，未运行。\n待核反证：任务 ID 校验是否覆盖本轮？即使有，是否校验取消确认后的有效期？\n重构要决定：谁有权确认终态、哪些迟到结果必须拒绝、恢复只读取哪种终态。仅统一文案不能消除冲突。\n验收：取消确认后收到迟到成功，重启前后都保持取消；未取消的正常完成仍展示成功。\n\n二、重大回归约束\nL-01｜局部持久化条件不完整，特定失败会覆盖有效历史。即使根因只是局部条件，也须保护原记录。\n验收：写入失败后历史仍可恢复；正常保存仍生效。\n\n三、未核范围\n支付回调的外部重试语义尚未核实，不计入已证实发现，也不代表无问题。`,
    zero:`合成报告 · 零发现（演示）\n\n快照：演示工作树 r7（含本地变更） · 覆盖：本次约定的预约创建链路已核完\n\n一、设计决策：无已证实项。\n二、重大回归约束：无已证实项。\n\n本次已核范围内未发现达到门槛的重大设计问题或重大缺陷。不推断未约定范围也无问题。\n说明：未将命名、格式或局部写法计入；这只是合成样例，不是实际代码审查结果。`,
    partial:`合成报告 · 部分覆盖（演示）\n\n已核：预约创建主链路；重大设计问题分支已返回。\n未核：取消后的恢复（缺陷分支不可读）；因此不能给出该链路的完整设计结论。\n\n未发现达到门槛的已证实项仅适用于已核范围，不能写成全项目零发现，也不以数量判定通过。\n继续核实需要：该链路的恢复入口、状态写入者和失败记录。`,
    blocked:`未生成结论 · 阻塞（演示）\n\n原因：约定范围内无可读源码，基线无法建立。\n已核范围：无有效覆盖。设计问题与重大缺陷分支未启动。\n下一步：提供可读的代码范围或重新选择目标；不要用空清单当成零发现。`
  };
  function refactorResult(n,run){if(isRefactor(task())&&task().templateVersion>=2)return RefactorAssessment.result(n,run);if(isRefactor(task()))return `【只读 · 仅合成演示】\n\n${refactorCopy[run?.fixture]||refactorCopy.complete}\n\n节点：${n.title}\n快照：演示工作树 r7；不读取实际代码，未修改项目文件或需求。`;return reverseResult(n,task().run);}
  function takeRefactorSnapshot(t,fixture){
    const statuses={};const nodes=t.nodes;
    if(fixture==='blocked'){nodes.forEach(n=>statuses[n.id]=n.id==='baseline'?'failed':n.id==='start'?'success':'skipped');t.run={id:`run-${Date.now()}`,snapshot:{nodes:copy(nodes),edges:copy(t.edges),schedule:copy(t.schedule),revision:t.revision},statuses,status:'blocked',fixture,start:new Date().toISOString(),attempt:1,missing:false};}
    else{nodes.forEach(n=>statuses[n.id]=fixture==='partial'&&['defects','decision'].includes(n.id)?'partial':'success');if(fixture==='partial')statuses.decision='continued';t.run={id:`run-${Date.now()}`,snapshot:{nodes:copy(nodes),edges:copy(t.edges),schedule:copy(t.schedule),revision:t.revision},statuses,status:fixture==='partial'?'partial':'success',fixture,start:new Date().toISOString(),attempt:fixture==='partial'?3:1,missing:false};}
    if(t.templateVersion>=2&&fixture==='blocked'){statuses.report='success';statuses.end='success';t.run.status='partial';}
    t.runs??=[];t.runs.unshift(t.run);state.view='run';state.runDetail=t.run.id;state.node=null;state.runFixture=fixture;
  }
  const fixtureLabels={'shards-progress':'分片进度','shards-partial':'部分完成','shards-failed':'取证失败','material-unreadable':'材料不可读','stale-revision':'旧版本失效','resume':'同基线恢复'};
  function r4Evidence(run,n){if(!isR4(task()))return '';const f=run?.fixture||'shards-progress';const rows=[['interaction','交互取证','预约域 2/3页','running'],['service','服务取证','预约域 3/3页','success'],['integration','数据与集成取证','预约域 1/2页','running']];if(f==='shards-partial')rows[0]=['interaction','交互取证','预约域 2/3页 · 1页待核验','partial'];if(f==='shards-failed')rows[0]=['interaction','交互取证','第3页失败 · 保留2页原件','failed'];if(run?.reviewStages||['material-unreadable','stale-revision'].includes(f))rows.forEach(r=>{r[2]='预约域 全部分页已归并';r[3]='success';});const shown=n?.evidenceSlot?rows.filter(r=>r[0]===n.evidenceSlot):rows;return `<section class="reverse-review-result r4-evidence"><b>R4 · 业务域分页账本（合成）</b><p>snapshot DEMO-S1 · candidate r2 · 输入仅路径＋hash</p>${shown.map(([id,title,pages,status])=>`<p><b>${title}</b><br>${pages} · ${stateLabels[status]}<br><code>evidence-${id}/booking/page-02.json</code><br>sha256: ${'a'.repeat(64)} · revision 2</p>`).join('')}<p>同域三维取证，不是三个Epic；部分／失败不是覆盖完成。</p>${n?.reverseFacet?`<p>reverseFacet: ${esc(n.reverseFacet)}<br>reverseContract: ${esc(n.reverseContract)}<br>ArtifactSource: ${esc(n.ArtifactSource)}</p>`:''}${n?.hostStages?'<p><b>宿主子阶段</b><br>requirements-check：schema／父链／证据／覆盖强校验<br>register-readback：登记与真实编号回读；不一致技术阻断</p>':''}${n?.kind==='review'?'<p><b>受限工具：artifact-readonly</b><br>仅list/read本run白名单原件；不是普通文件权限。无shell、联网、写入、任意MCP。缺必需页即incomplete，不占业务轮。</p>':''}${f==='material-unreadable'?'<p class="inline-error">incomplete：必需材料第3页不可读；评审未开始，业务轮次0/3，修复读取后重试。</p>':f==='stale-revision'?'<p class="inline-error">版本失效：路径相同但hash／revision已变化；旧证据不可复用，下游暂停。</p>':f==='resume'?'<p>恢复：仍绑定DEMO-S1／r2；已做2页、待做1页；无写入副作用，依赖hash一致的页复用。旧尝试只读保留。</p>':''}</section>`;}
  const scanBatchFixtures={
    ready:{label:'未启动',done:0,text:'完整路径账本已固定，等待业务域1；不预记已读。'},
    running:{label:'域级扫描中',done:1,text:'业务域1已验证，正在处理业务域2的多个读取窗口；工作页不能作为最终inventory。'},
    interrupted:{label:'中断待恢复',done:1,text:'业务域2有读取窗口未完成；保留业务域1原件与receipt，下游保持阻断。'},
    resumed:{label:'同基线恢复',done:1,text:'旧writer已停止，复核已封存业务域后只续做未完成窗口；累计预算不重置。'},
    stale:{label:'版本失效',done:1,text:'sourceHash或prompt/toolPolicy已变化；拒绝复用旧页，保留历史原件。'},
    tools:{label:'工具能力不匹配',done:0,text:'所需只读／受管写入工具不在目录中；启动前阻断，不生成或运行脚本，不扩大权限。'},
    budget:{label:'累计预算耗尽',done:1,text:'scan累计1800秒已耗尽；保存检查点后停止，不能借恢复重新计时。'},
    cancelled:{label:'已取消',done:1,text:'当前业务域writer已停止，迟到回执拒绝；已封存域页保留只读。'},
    complete:{label:'全局合并通过',done:3,text:'3个域和全部60条合成路径逐项核对完成，发布唯一inventory后才派发三槽。'},
    empty:{label:'无可用源码',done:0,text:'冻结清单为空，明确阻断；不生成空壳E/F/S，不计相似度。'}
  };
  let scanBatchState=params.get('batchState')||'interrupted';
  if(!scanBatchFixtures[scanBatchState])scanBatchState='interrupted';
  function scanBatchPanel(){const f=scanBatchFixtures[scanBatchState];return `<section class="reverse-review-result" aria-label="扫描批次检查点"><b>域级扫描检查点 · 设计演示</b><p>${scanBatchState==='empty'?'仅空清单／0域的合成演示':'仅60条路径／3域的合成演示'}；不是末轮真实运行，也不发模型请求。</p>${field('演示检查点状态',`<select id="scanBatchState" aria-label="演示检查点状态">${Object.entries(scanBatchFixtures).map(([id,x])=>`<option value="${id}" ${id===scanBatchState?'selected':''}>${esc(x.label)}</option>`).join('')}</select>`)}<p role="status">${esc(f.text)}</p><dl class="info-grid"><dt>已验证业务域</dt><dd>${f.done} / ${scanBatchState==='empty'?'0（无可执行输入）':'3'}</dd><dt>读取边界</dt><dd>128KiB读取窗口；同域调用处理多窗口</dd><dt>工具</dt><dd>Read / Glob / Grep / Write / Edit；无shell</dd><dt>检查点</dt><dd>DEMO-S1 · sourceHash / promptHash / toolPolicyHash</dd><dt>引用</dt><dd>memory/00-scan/batches/B001/受管receiptRef · 路径＋hash</dd><dt>累计预算</dt><dd>${scanBatchState==='budget'?'1800 / 1800秒':['ready','tools','empty'].includes(scanBatchState)?'演示0 / 1800秒':'演示600 / 1800秒'} · 恢复不重置</dd></dl><p>技术修正最多2次共用额度；8MiB总输出限制保留。哈希、版本、旧writer和未封存范围逐项复核后才可恢复。</p><button data-action="demo-scan-resume" ${scanBatchState!=='interrupted'?'disabled':''}>演示恢复未完成批次</button><p class="note">按钮只切换合成检查点；正式恢复、持久化与全仓复测均未实现／未执行。</p></section>`;}
  function reverseReviewStages(fixture){return ['requirements','documents'].map(stage=>{const failed=fixture==='both-round-3'||fixture===stage+'-round-3';return {stage,title:stage==='requirements'?'需求评审':'资料评审',round:failed?3:1,passed:!failed,participants:[{cli:'Claude',conclusion:'通过'},{cli:'Codex',conclusion:failed?'不通过':'通过'}],issues:failed?[{id:stage==='requirements'?'DEMO-REQ-01':'DEMO-DOC-01',category:stage==='requirements'?'需求取证':'UI',text:stage==='requirements'?'取消预约的并发边界证据不足，登记为待核验。':'UI错误状态与需求场景映射存在缺口，需要定向补充。',next:stage==='requirements'?'补充取消幂等及并发证据后复核。':'由UI分类补充错误状态，并更新对应AC映射。'}]:[]};});}
  function reverseReviewEvidence(run,n){const stages=run?.reviewStages?.filter(s=>!n?.reviewStage||s.stage===n.reviewStage)||[];return stages.map(s=>`<div class="reverse-review-result"><b>${s.title} · 第${s.round}轮 / 最多3轮（含首轮）</b><p>${s.participants.map(p=>`${p.cli}：${p.conclusion}`).join('；')}</p><p>${s.passed?'全员通过':'未全员通过 · 已达上限，保留问题继续，未标通过'}</p>${s.issues.map(i=>`<p>${esc(i.id)} · ${esc(i.category)}：${esc(i.text)}<br>下一步：${esc(i.next)}</p>`).join('')}</div>`).join('');}
  function reverseResult(n,run){const stages=run.reviewStages||[],issues=stages.flatMap(s=>s.issues);return `合成演示 · ${n.title}\n\n${n.id==='scan'?'项目画像：预约服务示例。索引范围：预约接口、取消逻辑、时段容量和界面入口；源码路径与执行均为合成。':n.id==='extract'?'需求页合成登记：EPIC-01 → FEAT-011 → STORY-0104；AC-DEMO-01：重复取消保持幂等并释放一次名额。需求、证据与确认状态分别登记，不写真实需求数据。':n.documentCategory?`${n.title}：关联 STORY-0104 / AC-DEMO-01，输入来自同一需求登记版本。记录已覆盖状态、待核验项及证据；未执行测试保持未执行。`:n.id==='summary'?'六步流程结束。需求登记、四类资料和两阶段结论分别保留。流程结束不等于评审通过或用户验收。':'本阶段结果与代码证据、需求和AC映射一同保存。'}\n\n两阶段独立评审：\n${stages.map(s=>`${s.title}：第${s.round}轮，${s.passed?'全员通过':'未全员通过；保留问题后继续'}`).join('\n')}\n\n遗留问题（跨阶段保留）：\n${issues.length?issues.map(i=>`${i.id} [${i.category}] ${i.text}\n下一步：${i.next}`).join('\n'):'本合成状态没有遗留问题；真实质量未经验证。'}\n\n以上不是实际CLI产物，未运行工具或修改业务数据。`;}
  function takeSnapshot(fixture='running'){
    const t=task();if(isRefactor(t)){takeRefactorSnapshot(t,refactorFixtures.includes(fixture)?fixture:'complete');return;}const nodes=copy(t.nodes);const work=nodes.filter(n=>['execution','review'].includes(n.kind));const active=work[Math.min(2,work.length-1)]?.id;let reached=false;
    const statuses={};for(const n of nodes){if(fixture==='success')statuses[n.id]='success';else if(n.id===active){statuses[n.id]=fixture==='failed'?'failed':fixture==='cancelled'?'cancelled':'running';reached=true;}else statuses[n.id]=reached?'pending':'success';}
    if(fixture==='rework'){nodes.forEach(n=>statuses[n.id]=n.kind==='end'?'pending':'success');const target=nodes.find(n=>n.kind==='decision')?.returnTo;statuses[target||active]='rework';}
    if(fixture==='failed'||fixture==='cancelled')nodes.filter(n=>statuses[n.id]==='pending').forEach(n=>statuses[n.id]=fixture==='cancelled'?'cancelled':'skipped');
    if(isSixStep(t)&&reverseFixtures.includes(fixture))nodes.forEach(n=>statuses[n.id]='success');
    t.runs??=[];t.run={id:`run-${Date.now()}`,snapshot:{nodes,edges:copy(t.edges),schedule:copy(t.schedule),revision:t.revision},statuses,status:fixture,start:new Date().toISOString(),attempt:fixture==='rework'?2:1,missing:state.scenario==='missing-session'};
    if(isR4(t)&&r4Fixtures.includes(fixture)){Object.keys(statuses).forEach(id=>statuses[id]='pending');statuses.start=statuses.scan='success';statuses['evidence-service']='success';statuses['evidence-interaction']=fixture==='shards-failed'?'failed':fixture==='shards-partial'?'partial':'running';statuses['evidence-integration']='running';t.run.status=fixture==='shards-failed'?'failed':fixture==='shards-partial'?'partial':'running';if(['material-unreadable','stale-revision'].includes(fixture)){evidenceIds.forEach(id=>statuses[id]='success');statuses.extract='success';statuses['requirements-review']=fixture==='stale-revision'?'stale':'incomplete';t.run.status='incomplete';}if(fixture==='resume')t.run.attempt=2;}
    if(isSixStep(t)){t.run.fixture=fixture;t.run.snapshot.templateVersion=t.templateVersion;if(reverseFixtures.includes(fixture)){t.run.reviewStages=reverseReviewStages(fixture);t.run.status='continued';t.run.reviewStages.filter(s=>!s.passed).forEach(s=>{statuses[s.stage+'-review']='failed';statuses[s.stage+'-gate']='continued';});}}
    t.runs.unshift(t.run);state.view='run';state.runDetail=t.run.id;state.node=null;state.runFixture=fixture;
  }
  if(scene==='reverse'||scene.startsWith('reverse-')){const current=tasks.find(isR4)||taskB;if(!tasks.includes(current))tasks.unshift(current);state.selected=current.id;const fixture=scene.slice('reverse-'.length);if(scene==='reverse-mode-invalid')current.nodes.find(n=>n.id==='start').config.reverseMode='unsupported';if([...reverseFixtures,...r4Fixtures].includes(fixture))takeSnapshot(fixture);if(scene==='reverse-old-version'){current.templateVersion='reverse-six-step-v2';current.nodes=current.nodes.filter(n=>!n.evidenceSlot);current.edges=current.edges.filter(e=>!evidenceIds.includes(e.from)&&!evidenceIds.includes(e.to)&&!(e.type==='return'&&e.from==='requirements-gate'&&e.to!=='extract'));current.edges.push({from:'scan',to:'extract',type:'normal'});current.nodes.find(n=>n.id==='start').templateVersion=2;}}
  if(['run','rework','failed','success','cancelled','missing-session'].includes(scene)){takeSnapshot(['rework','failed','success','cancelled'].includes(scene)?scene:'running');}
  if(scene.startsWith('retry-')){
    const fixture=scene==='retry-cancelled'?'cancelled':'failed';takeSnapshot(fixture);
    const current=task().run, target=current.snapshot.nodes.find(n=>n.kind==='execution');
    current.statuses[target.id]=scene==='retry-blocked'?'blocked':fixture;
    if(scene==='retry-disabled')current.status='running';
    state.node=target.id;
  }
  if(['requirement-ready','requirement-blocked'].includes(scene)){
    const source=copy(requirements[1]);source.storyIds=['STORY-0104'];source.planningStoryIds=['STORY-0104'];source.eligibleStoryIds=scene==='requirement-ready'?['STORY-0104']:[];
    source.executionBlockers=scene==='requirement-blocked'?[{storyId:'STORY-0104',title:'取消预约与名额回补',reasons:['缺少可执行场景与界面设计，补齐后才能运行。']}]:[];source.excluded=[];
    const created=makeTask('forward',source.name+' · 编排',source);tasks.unshift(created);state.selected=created.id;
  }
  if(params.get('source')){const src={id:params.get('source'),kind:params.get('sourceKind')||'story',name:params.get('sourceName')||params.get('source'),description:params.get('sourceDescription')||''};const created=makeTask('forward',`${src.name} · 编排`,src);tasks.unshift(created);state.selected=created.id;changed();}
  function captureCanvas(){const el=$('.graph-scroll');if(el)state.scroll=[el.scrollLeft,el.scrollTop];}
  function render(){
    $$('.appbar nav button').forEach(el=>el.classList.toggle('active',el.dataset.action===(state.page==='requirements'?'requirements':'tasks')));
    $('#drawerHost').innerHTML='';$('#popoverHost').innerHTML='';
    if(state.templateEditor){
      $('#app').innerHTML=`<div class="workspace template-flow-mode">${railNav('templates')}<main class="template-flow-main">${TemplateFlowDesign.header(state.templateEditor)}${canvasShell(task(),null)}</main></div>`;
      renderGraph();return;
    }
    if(state.page==='session'){renderSession();return;}
    if(state.page==='requirements'){renderRequirements();return;}
    const refactorScene=scene==='refactor'?'complete':scene.startsWith('refactor-')?scene.slice('refactor-'.length):null;if(refactorScene&&!isRefactor(task())){const created=makeTask('refactor-assessment','重构前重大问题分析');tasks.unshift(created);state.selected=created.id;}
    const t=task();if(refactorScene&&refactorFixtures.includes(refactorScene))takeRefactorSnapshot(t,refactorScene);
    $('#app').innerHTML=`<div class="workspace${state.page==='templates'?' templates-mode':''}">${railNav(state.page)}${state.page==='templates'?renderTemplatesPane():`<aside class="task-sidebar" aria-label="编排任务列表"><div class="sidebar-head"><h2>编排</h2><button class="primary" data-action="new">＋ 新建</button></div><div class="search"><input id="searchTasks" aria-label="搜索任务" placeholder="搜索任务" value="${esc(state.search)}"></div><div class="task-list">${tasks.map(x=>taskRowHtml(x,t)).join('')}</div><div class="sidebar-foot">所有任务统一在这里管理</div></aside><main class="main">${t?taskHeader(t):''}${state.scenario==='loading'?'<div class="empty" role="status"><div class="loading-indicator"></div>正在读取任务…</div>':state.scenario==='error'?'<div class="empty" role="alert"><h2>暂时无法读取任务</h2><p>已有草稿已保留，请重试。</p><button data-action="retry-load">重试</button></div>':t?((state.view==='run'&&!selectedRun(t))?runListView(t):canvasShell(t,selectedRun(t))):'<div class="empty"><span class="empty-mark">⑂</span><h2>把目标变成一条流程</h2><p>点击左上方「新建」，默认从无模板的空白起点开始。</p></div>'}</main>`}</div>${state.aiOpen?aiPanelHtml():''}`;
    saveMark();if(t&&!['loading','error'].includes(state.scenario)&&state.page==='tasks')renderGraph();fitTitleWidths();
    if(scene==='task-menu'&&!state.menuInit){state.menuInit=true;const btn=$(`[data-task-menu="${tasks[1]?.id||tasks[0]?.id}"]`);if(btn)openTaskMenu(btn.dataset.taskMenu,btn);}
  }
  function railNav(active){
    const tplIcon=`<svg class="cr220-tpl-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.6 7.4 L10.2 3.2 L20.2 6.8 L17.4 14.5"/><rect x="4.8" y="8.2" width="12.2" height="12.2" rx="0.6"/><path d="M10.9 10.7 L14.3 14.3 L10.9 17.9 L7.5 14.3 Z"/></svg>`;
    const item=(id,icon,label,title,iconHtml)=>`<button type="button" data-action="${id==='templates'?'go-templates':'go-tasks'}" class="${active===id?'active':''}" aria-current="${active===id?'page':'false'}" title="${title}" aria-label="${title}"><i aria-hidden="true">${iconHtml||icon}</i><b>${label}</b></button>`;
    return `<nav class="rail" aria-label="任务区菜单">${item('tasks','⑂','编排','任务编排')}${item('templates','▤','模板','模板管理',tplIcon)}</nav>`;
  }
  // CR-220：任务行以最新运行按开始时间倒序识别状态；选中底色由整行容器承载，⋯ 在行内右侧悬浮显示。
  function sortedRuns(t){const list=(t?.runs?.length?t.runs:(t?.run?[t.run]:[])).slice();return list.sort((a,b)=>new Date(b.start||0)-new Date(a.start||0));}
  function latestRun(t){return sortedRuns(t)[0]||null;}
  function hasActiveRun(t){return sortedRuns(t).some(r=>['running','rework'].includes(r?.status));}
  function selectedRun(t){if(!t||state.view!=='run'||!state.runDetail)return null;const list=t.runs||[];return list.find(r=>r.id===state.runDetail)||(t.run?.id===state.runDetail?t.run:null);}
  // CR-220：顶部任务名称宽度按实际文本宽度测量，不设固定最小占位；状态标记紧随名称 8px。
  let titleSizer=null;
  function fitTitleWidths(){
    const el=$('.task-header .title-input[data-autosize-title]');if(!el)return;
    if(!titleSizer){titleSizer=document.createElement('span');titleSizer.className='title-input title-sizer';titleSizer.setAttribute('aria-hidden','true');titleSizer.style.cssText='position:absolute;left:-9999px;top:0;visibility:hidden;display:inline-block;white-space:pre;pointer-events:none;border:0;padding:0;margin:0;width:auto;max-width:none;';document.body.appendChild(titleSizer);}
    const cs=getComputedStyle(el);
    titleSizer.style.fontFamily=cs.fontFamily;titleSizer.style.fontSize=cs.fontSize;titleSizer.style.fontWeight=cs.fontWeight;titleSizer.style.letterSpacing=cs.letterSpacing;titleSizer.style.lineHeight=cs.lineHeight;
    titleSizer.textContent=el.value||'';
    const textW=titleSizer.getBoundingClientRect().width;
    const row=el.closest('.title-row');const rowW=row?row.clientWidth:800;
    const badge=row?.querySelector('[data-run-badge]'),action=row?.querySelector('.primary-action,[data-action="stop"]');
    const reserved=(badge?badge.offsetWidth+8:0)+(action?action.offsetWidth+8:0)+24;
    const maxW=Math.max(60,Math.min(rowW-reserved,640));
    const w=Math.min(Math.max(24,Math.ceil(textW)+6),maxW);
    el.style.setProperty('width',w+'px','important');
  }
  function taskRowHtml(x,t){
    const latest=latestRun(x);
    const status=latest?.status==='running'?'running':latest?.status==='success'?'success':latest?.status==='failed'?'failed':'';
    return `<div class="task-row-wrap ${x.id===t?.id?'active':''}" ${state.search&&!x.name.includes(state.search)?'hidden':''}><button type="button" class="task-row ${x.id===t?.id?'active':''}" data-task="${esc(x.id)}" title="${esc(x.name)}"><span class="dot ${status}"></span><span class="name">${esc(x.name)}</span>${x.schedule.mode==='cron'?'<span class="tiny" title="定时任务">◷</span>':''}</button><button type="button" class="task-more" data-task-menu="${esc(x.id)}" aria-label="任务操作：${esc(x.name)}" aria-haspopup="menu" aria-expanded="false">⋯</button></div>`;
  }
  function openTaskMenu(id,btn){
    state.menuTask=id;
    const t=tasks.find(x=>x.id===id);if(!t)return;
    const r=btn.getBoundingClientRect();
    const width=196, left=Math.min(Math.max(8,r.right-width+8),innerWidth-width-8);
    const top=Math.min(r.bottom+4,innerHeight-190);
    $('#popoverHost').innerHTML=`<div class="task-menu" role="menu" aria-label="任务操作" style="left:${left}px;top:${top}px"><button type="button" role="menuitem" data-task-op="copy-id" data-task-for="${esc(id)}"><span aria-hidden="true">#</span>复制任务 ID</button><button type="button" role="menuitem" data-task-op="copy" data-task-for="${esc(id)}"><span aria-hidden="true">⧉</span>复制任务</button><button type="button" role="menuitem" data-task-op="as-template" data-task-for="${esc(id)}"><span aria-hidden="true"><svg class="cr220-tpl-icon sm" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7.6 7.4 L10.2 3.2 L20.2 6.8 L17.4 14.5"/><rect x="4.8" y="8.2" width="12.2" height="12.2" rx="0.6"/><path d="M10.9 10.7 L14.3 14.3 L10.9 17.9 L7.5 14.3 Z"/></svg></span>创建为模板</button><hr><button type="button" role="menuitem" class="danger" data-task-op="delete" data-task-for="${esc(id)}"><span aria-hidden="true">✕</span>删除任务</button></div>`;
    btn.setAttribute('aria-expanded','true');
    $('.task-menu [role="menuitem"]')?.focus({preventScroll:true});
  }
  function closeTaskMenu(){
    if(!state.menuTask)return;
    const id=state.menuTask;state.menuTask=null;$('#popoverHost').innerHTML='';
    const btn=$(`[data-task-menu="${id}"]`);if(btn){btn.setAttribute('aria-expanded','false');btn.focus?.({preventScroll:true});}
  }
  function templateSteps(tpl){
    if(tpl.nodes?.length)return tpl.nodes.map(n=>n.title);
    return ({
      forward:['开始','理解需求与设计','实现任务','验证结果','评审结果','评审是否通过','结束'],
      reverse:['开始','画像与入口账本','交互取证','服务取证','数据与集成取证','统一归并与宿主登记','需求评审','评审是否通过','并行生成 PRD / LLD / DB / UI','资料汇聚','资料评审','资料评审是否通过','结果汇总并结束','结束'],
      'refactor-assessment':['开始','锁定当前代码与核心链路','重大设计问题分析','重大缺陷分析','按根因合并与补证','独立证据复核','判断','重构设计输入报告','结束']
    }[tpl.track||'forward']||['开始','理解需求与设计','实现任务','验证结果','评审结果','评审是否通过','结束']);
  }
  function renderTemplatesPane(){
    // CR-220：单列表格，类型仅为项目／全局；操作列 ⋯ 悬浮显示。
    const rows=[...templates.project,...templates.global];
    const row=tpl=>`<div class="tpl-line" role="row" data-tpl="${esc(tpl.id)}" data-tpl-scope="${esc(tpl.scope)}"><div class="tpl-name" role="cell"><b title="${esc(tpl.name)}">${esc(tpl.name)}</b></div><span class="tpl-type-cell" role="cell"><span class="tpl-scope-tag ${tpl.scope==='global'?'global':'project'}">${tpl.scope==='global'?'全局':'项目'}</span></span><div class="tpl-desc" role="cell" title="${esc(tpl.description||'')}">${esc(tpl.description||'暂无说明')}</div><div class="tpl-actions" role="cell"><button type="button" class="tpl-more" data-tpl-menu="${esc(tpl.id)}" aria-label="模板操作：${esc(tpl.name)}" aria-haspopup="menu" aria-expanded="false">⋯</button></div></div>`;
    return `<section class="templates" aria-label="模板管理"><div class="templates-head"><div><h1>模板管理</h1><p>项目模板只在本项目可见、可用、可管理；全局模板所有项目共享，任一项目可管理同一份，修改影响后续选择，不回写已创建的任务。</p></div><span class="spacer"></span>${state.aiOpen?'':`<button type="button" data-action="open-ai">✦ 让 AI 创建模板</button>`}<button type="button" class="primary" data-action="new-template">＋ 新建模板</button></div><div class="tpl-table tpl-flat" role="table" aria-label="模板列表"><div class="tpl-line head" role="row"><span role="columnheader">模板名称</span><span role="columnheader">模板类型</span><span role="columnheader">模板描述</span><span role="columnheader" class="tpl-ops-head">操作</span></div>${rows.length?rows.map(row).join(''):'<div class="tpl-empty">还没有模板。可以新建、从任务「创建为模板」，或让 AI 起草。</div>'}</div></section>`;
  }
  function openTemplateMenu(id,btn){
    if(state.tplMenu&&state.tplMenu!==id){const prev=$(`[data-tpl-menu="${state.tplMenu}"]`);prev?.setAttribute('aria-expanded','false');}
    state.tplMenu=id;
    const tpl=findTemplate(id);if(!tpl)return;
    const r=btn.getBoundingClientRect();
    const width=178,left=Math.min(Math.max(8,r.right-width+8),innerWidth-width-8);
    const top=Math.min(r.bottom+4,innerHeight-190);
    $('#popoverHost').innerHTML=`<div class="task-menu tpl-menu" role="menu" aria-label="模板操作" style="left:${left}px;top:${top}px"><button type="button" role="menuitem" data-tpl-view="${esc(id)}"><span aria-hidden="true">◉</span>查看模板</button><button type="button" role="menuitem" data-tpl-edit="${esc(id)}"><span aria-hidden="true">✎</span>编辑模板</button><button type="button" role="menuitem" data-tpl-copy="${esc(id)}"><span aria-hidden="true">⧉</span>复制模板</button><hr><button type="button" role="menuitem" class="danger" data-tpl-delete="${esc(id)}"><span aria-hidden="true">✕</span>删除模板</button></div>`;
    btn.setAttribute('aria-expanded','true');
    $('.tpl-menu [role="menuitem"]')?.focus({preventScroll:true});
  }
  function closeTemplateMenu(){
    if(!state.tplMenu)return;
    const id=state.tplMenu;state.tplMenu=null;$('#popoverHost').innerHTML='';
    const btn=$(`[data-tpl-menu="${id}"]`);if(btn){btn.setAttribute('aria-expanded','false');btn.focus?.({preventScroll:true});}
  }
  function openTemplateView(id){
    const tpl=findTemplate(id);if(!tpl)return;
    const scopeText=tpl.scope==='global'?'全局模板 · 所有项目共享，有权限者可管理':'项目模板 · 仅 '+projectName+' 可见、可用';
    const steps=templateSteps(tpl);
    openModal('查看模板',`<div class="tpl-view"><dl class="info-grid"><dt>模板名称</dt><dd>${esc(tpl.name)}</dd><dt>模板类型</dt><dd>${esc(scopeText)}</dd><dt>起点类型</dt><dd>${esc(trackLabel[tpl.track]||'正向')}</dd><dt>模板描述</dt><dd>${esc(tpl.description||'暂无说明')}</dd></dl><h3 class="tpl-view-steps-title">流程步骤（只读）</h3><ol class="tpl-steps">${steps.map(s=>`<li>${esc(s)}</li>`).join('')}</ol><p class="note">只读查看，不创建或运行任务，也不改写模板。</p></div>`,'<button type="button" data-action="close-modal">关闭</button>');
  }
  function aiPanelHtml(){
    const draft=state.aiDraft;
    const steps=draft?.steps||[];
    const scope=draft?.scope||state.aiScope;
    return `<aside class="ai-panel" role="complementary" aria-label="AI 侧栏"><header><span aria-hidden="true">✦</span><h2>AI 助手</h2><span class="badge">设计演示</span><span class="spacer"></span><button type="button" class="icon-button" data-action="close-ai" aria-label="关闭 AI 侧栏">×</button></header><div class="ai-body">${state.aiHistory.length?state.aiHistory.map(m=>`<div class="ai-msg ${m.role}">${esc(m.text)}</div>`).join(''):`<div class="ai-hint">在 AI 侧栏直接描述想要的流程，比如「把需求评审、实现、走查串成一条交付模板」。AI 通过统一的模板创建工具起草，先给你预览，确认后才保存为模板，不会创建或运行任务。</div>`}${draft?`<section class="ai-draft" aria-label="AI 模板预览"><h3>模板预览 · ${esc(draft.name)}</h3><span class="draft-scope"><span class="tpl-scope-tag ${scope}">${scope==='global'?'全局模板':'项目模板'}</span><span>${scope==='global'?'保存后所有项目可见、可用，有权限者可管理':'仅 '+esc(projectName)+' 可见、可用'}</span></span><div class="draft-desc">${esc(draft.description)}</div><ol>${steps.map(s=>`<li>${esc(s)}</li>`).join('')}</ol>${scope==='global'?'<div class="draft-warn">跨项目影响：保存为全局模板后，其他项目也能看到并使用它。只包含通用配置，项目专属资源不会随模板共享。</div>':''}<div class="draft-foot"><button type="button" class="primary" data-action="ai-save">确认保存模板</button><button type="button" data-action="ai-cancel">取消</button></div></section>`:''}</div><div class="ai-scope" role="radiogroup" aria-label="保存范围">${['project','global'].map(v=>`<label class="${state.aiScope===v?'selected':''}"><input type="radio" name="aiScope" value="${v}" ${state.aiScope===v?'checked':''}>${v==='project'?'保存到当前项目':'保存为全局模板'}</label>`).join('')}</div><div class="ai-foot"><textarea id="aiPrompt" aria-label="描述想要的模板" placeholder="描述你想要的流程或模板…">${esc(state.aiPrompt)}</textarea><button type="button" class="primary" data-action="ai-send">发送</button></div></aside>`;
  }
  async function copyText(text,label){
    try{await navigator.clipboard.writeText(text);toast(label);}catch{openModal(label,`<input class="field-input" aria-label="${esc(label)}" readonly value="${esc(text)}">`,'<button type="button" data-action="close-modal">关闭</button>');$('#modal input')?.select();}
  }
  async function handleTaskOp(op,id){
    state.menuTask=null;$('#popoverHost').innerHTML='';
    const t=tasks.find(x=>x.id===id);if(!t)return;
    if(op==='copy-id')await copyText(t.id,'任务 ID 已复制 · 设计演示');
    else if(op==='copy')duplicateTask(id);
    else if(op==='as-template')openTemplateDialog({mode:'from-task',taskId:id});
    else if(op==='delete')askDeleteTask(id);
  }
  function askDeleteTask(id){
    const t=tasks.find(x=>x.id===id);if(!t)return;
    const running=hasActiveRun(t);
    openModal('删除任务',`<p>删除任务「${esc(t.name)}」？</p><p class="note" style="margin-top:10px">${running?'该任务正在运行：删除后不再继续，原有运行记录一并移除。':'该任务的节点、连线与运行记录将被移除，其他任务不受影响。'}</p>`,`<button type="button" data-action="close-modal">取消</button><button type="button" class="danger" data-action="confirm-delete-task" data-task-for="${esc(id)}">删除任务</button>`);
  }
  function deleteTask(id){
    const i=tasks.findIndex(x=>x.id===id);if(i<0){closeModal();return;}
    tasks.splice(i,1);
    if(state.selected===id){state.selected=tasks[Math.min(i,tasks.length-1)]?.id||null;state.node=null;state.scroll=[0,0];state.view='edit';state.runDetail=null;}
    closeModal();changed();render();toast('任务已删除 · 其他任务不受影响 · 设计演示');
  }
  function duplicateTask(id){
    const src=tasks.find(x=>x.id===id);if(!src)return;
    const dup=copy(src);
    dup.id=`task-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
    dup.name=`${src.name} 副本`;
    dup.run=null;dup.runs=[];dup.revision=1;dup.enabled=false;dup.schedule=defaultSchedule();
    delete dup.templateId;
    tasks.unshift(dup);state.selected=dup.id;state.view='edit';state.runDetail=null;state.node=null;state.scroll=[0,0];
    changed();render();toast('已复制为独立任务 · 不带运行记录与定时 · 设计演示');
  }
  function openTemplateFlow(mode,id){
    const tpl=findTemplate(id);if(!tpl)return;
    const flow=makeTask(tpl.track||'forward',tpl.name);
    if(tpl.nodes?.length){flow.nodes=copy(tpl.nodes);flow.edges=copy(tpl.edges||[]);}
    if(tpl.flowMeta)Object.assign(flow,copy(tpl.flowMeta));
    flow.name=mode==='copy'?`${tpl.name} · 副本`:tpl.name;flow.description=tpl.description||'';
    flow.schedule=defaultSchedule();flow.enabled=false;flow.run=null;flow.runs=[];flow.source=null;
    TemplateFlowDesign.seed(flow);
    state.templateEditor={mode,sourceId:id,scope:mode==='copy'?'project':tpl.scope,flow,dirty:mode==='copy',error:'',previous:{page:state.page,view:state.view,scroll:state.scroll,node:state.node}};
    state.view='edit';state.node=null;state.scroll=[0,0];state.zoom=1;state.tplMenu=null;state.aiOpen=false;render();
  }
  function exitTemplateFlow(){const editor=state.templateEditor;if(!editor)return;const previous=editor.previous;state.templateEditor=null;Object.assign(state,previous,{page:'templates'});render();$(`[data-tpl-menu="${editor.sourceId}"]`)?.focus({preventScroll:true});}
  function leaveTemplateFlow(){
    if(!state.templateEditor)return;
    if(!state.templateEditor.dirty){exitTemplateFlow();return;}
    openModal('放弃未保存的流程修改？','<p>当前模板工作副本尚未保存。放弃后原模板保持不变，复制草稿不会生成副本。</p>','<button type="button" data-action="close-modal">继续编辑</button><button type="button" class="danger" data-action="discard-template-flow">放弃修改</button>');
  }
  function commitTemplateFlow(){
    const editor=state.templateEditor;if(!editor)return;
    const flow=editor.flow;
    flow.nodes.forEach(n=>(n.deliverables||[]).forEach(d=>d.location=d.location.trim()));
    const disconnected=flow.nodes.find(n=>n.kind!=='start'&&!flow.edges.some(e=>e.to===n.id&&e.type!=='return'));
    const error=!flow.name.trim()?'请填写模板名称。':TemplateFlowDesign.validate(flow)||(disconnected?`节点「${disconnected.title}」尚未连接，请配置上游依赖。`:'')||(!flow.nodes.some(n=>n.kind==='start')||!flow.nodes.some(n=>n.kind==='end')?'流程须保留开始与结束节点。':invalidCycle(flow.edges)?'流程依赖存在循环，请调整后保存。':'');
    const duplicate=templates[editor.scope].some(t=>t.id!==(editor.mode==='edit'?editor.sourceId:'')&&t.name===flow.name.trim());
    const failure=error||(duplicate?'该范围内已有同名模板，请在模板设置中更名。':'');
    if(failure){editor.error=failure;const status=$('#templateFlowStatus');status.textContent=failure;status.classList.add('error');status.setAttribute('role','alert');if(!flow.name.trim()||duplicate){$('.tpl-flow-settings').open=true;$('#flowTemplateName').focus();}return;}
    const meta={template:flow.template,templateRef:flow.templateRef,templateVersion:flow.templateVersion};
    const rec={id:editor.mode==='edit'?editor.sourceId:`tpl-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,name:flow.name.trim(),description:flow.description,scope:editor.scope,track:flow.templateRef||'forward',nodes:copy(flow.nodes),edges:copy(flow.edges),flowMeta:meta};
    const next=copy(templates);const index=next[editor.scope].findIndex(t=>t.id===rec.id);
    if(index>=0)next[editor.scope][index]=rec;else next[editor.scope].push(rec);
    try{
      if(scene==='template-save-error')throw Error('合成存储失败');
      localStorage.setItem(editor.scope==='global'?globalTplKey:projectTplKey,JSON.stringify(next[editor.scope]));
    }catch{editor.error='保存失败，流程修改已保留，请重试。';$('#templateFlowStatus').textContent=editor.error;$('#templateFlowStatus').classList.add('error');$('#templateFlowStatus').setAttribute('role','alert');return;}
    templates=next;exitTemplateFlow();toast(editor.mode==='copy'?'已保存独立流程副本 · 原模板不变 · 设计演示':'已保存模板流程 · 已有任务与运行不变 · 设计演示');
  }
  function openTemplateDialog(opts){
    if(['edit','copy'].includes(opts.mode)){openTemplateFlow(opts.mode,opts.id);return;}
    const {mode,id,taskId}=opts;
    let tpl=null,base=null,src=null;
    if(mode==='edit'){tpl=findTemplate(id);if(!tpl)return;}
    if(mode==='copy'){base=findTemplate(id);if(!base)return;}
    if(mode==='from-task'){src=tasks.find(x=>x.id===taskId);if(!src)return;}
    const name=mode==='edit'?tpl.name:mode==='copy'?`${base.name} · 副本`:mode==='from-task'?`${src.name} · 模板`:'新模板';
    const desc=mode==='edit'?(tpl.description||''):mode==='copy'?(base.description||''):mode==='from-task'?`由任务「${src.name}」创建，仅保留节点、连线与脱敏提示词。`:'';
    const scope=mode==='edit'?(tpl.scope==='global'?'global':'project'):'project';
    const track=mode==='edit'?(tpl.track||'forward'):mode==='copy'?(base.track||'forward'):mode==='from-task'?(src.templateRef||'forward'):'forward';
    const scopeField=mode==='edit'?`<p class="note">适用范围：${scopeLabel[scope]}。${scope==='global'?'任一项目都管理同一份，修改名称或说明后其他项目看到同一份更新。':'仅当前项目可见、可用。'}</p>`:`<div class="field"><label>适用范围</label><div class="scope-choice">${[['project','项目模板'],['global','全局模板']].map(([v,l])=>`<label><input type="radio" name="tplScope" value="${v}" ${v==='project'?'checked':''}>${l}</label>`).join('')}</div><small class="scope-lock">项目模板仅当前项目可见、可用；选全局模板则任一项目可见、可用，有权限者可管理。</small></div>`;
    const trackField=mode==='new'?`<div class="field"><label for="tplTrack">起点</label><select id="tplTrack"><option value="none">空白起点（只有开始与结束）</option><option value="forward">正向开发</option><option value="reverse">逆向整理</option><option value="refactor-assessment">重构前重大问题分析</option></select></div>`:mode==='from-task'?`<p class="note">起点：沿用任务「${esc(src.name)}」的 ${src.nodes.length} 个节点与连线。不包含任务身份、运行记录、日志、产物、审批、凭证或已启用的定时；套用后是独立副本。</p>`:mode==='copy'?`<p class="note">起点：${esc(trackLabel[track]||'正向')} · 复制被选模板的节点、连线与脱敏提示词；不包含任务身份、运行记录、日志、产物、审批、凭证或已启用的定时。原模板保持不变。</p>`:`<p class="note">起点：${esc(trackLabel[track]||'正向')}</p>`;
    openModal(mode==='edit'?'编辑模板':mode==='copy'?'复制模板':'新建模板',`${field('模板名称',`<input id="tplName" aria-label="模板名称" maxlength="60" value="${esc(name)}">`)}${field('说明（可选）',`<textarea id="tplDesc" aria-label="模板说明" style="min-height:72px" maxlength="300">${esc(desc)}</textarea>`)}${scopeField}${trackField}<p id="tplError" class="inline-error" role="alert"></p>`,`<button type="button" data-action="close-modal">取消</button><button type="button" class="primary" data-action="save-template" data-mode="${mode}" data-tpl-id="${mode==='edit'?esc(tpl.id):''}" data-copy-from="${mode==='copy'?esc(base.id):''}" data-task-id="${mode==='from-task'?esc(src.id):''}" data-track="${esc(track)}">${mode==='edit'?'保存模板':mode==='copy'?'保存副本':'保存模板'}</button>`);
    $('#tplName')?.select();
  }
  function saveTemplateDialog(btn){
    const mode=btn.dataset.mode,name=$('#tplName').value.trim(),desc=$('#tplDesc').value.trim();
    if(!name){$('#tplError').textContent='请填写模板名称';$('#tplName').focus();return;}
    if(mode==='edit'){
      const tpl=findTemplate(btn.dataset.tplId);if(!tpl)return;
      tpl.name=name;tpl.description=desc;
      closeModal();persist();render();toast(`已更新${scopeLabel[tpl.scope]} · 已创建的任务保持不变 · 设计演示`);return;
    }
    const scope=(document.querySelector('input[name="tplScope"]:checked')?.value==='global')?'global':'project';
    const rec={id:`tpl-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,scope,name,description:desc,track:btn.dataset.track||'forward'};
    if(mode==='new'){rec.track=$('#tplTrack')?.value||'none';}
    if(mode==='copy'){
      const base=findTemplate(btn.dataset.copyFrom);
      if(base){rec.track=base.track||'forward';if(base.nodes?.length){rec.nodes=copy(base.nodes);rec.edges=copy(base.edges||[]);}rec.copiedFrom=base.id;}
    }
    if(mode==='from-task'){
      const src=tasks.find(x=>x.id===btn.dataset.taskId);
      if(src){rec.track=src.templateRef||'forward';rec.nodes=copy(src.nodes);rec.edges=copy(src.edges);rec.sourceTaskName=src.name;}
    }
    templates[scope].push(rec);
    closeModal();persist();render();toast(mode==='copy'?`已创建${scopeLabel[scope]}副本「${name}」 · 原模板保持不变 · 设计演示`:`已保存${scopeLabel[scope]}「${name}」 · 设计演示`);
  }
  function askDeleteTemplate(id){
    const tpl=findTemplate(id);if(!tpl)return;
    const used=tasks.filter(x=>x.templateId===id);
    const blocking=used.filter(x=>x.enabled||hasActiveRun(x));
    if(blocking.length){
      openModal('暂不能删除模板',`<p>以下任务正在运行或启用了定时，请先停止并关闭定时后再删除模板：</p><p class="note" style="margin-top:10px">${blocking.map(x=>esc(x.name)).join('、')}</p>`,'<button type="button" data-action="close-modal">知道了</button>');return;
    }
    openModal('删除模板',`<p>删除${scopeLabel[tpl.scope]}「${esc(tpl.name)}」？</p><p class="note" style="margin-top:10px">${tpl.scope==='global'?'删除后其他项目的模板管理与新建下拉都不再提供它。':'删除后本项目的模板管理与新建下拉都不再提供它。'}已有 ${used.length} 个任务继续保留原配置，不受影响。</p>`,`<button type="button" data-action="close-modal">取消</button><button type="button" class="danger" data-action="confirm-delete-template" data-tpl-for="${esc(id)}">删除模板</button>`);
  }
  function deleteTemplate(id){
    for(const s of ['project','global']){const i=templates[s].findIndex(x=>x.id===id);if(i>=0){templates[s].splice(i,1);break;}}
    closeModal();persist();render();toast('模板已删除 · 已有任务不受影响 · 设计演示');
  }
  function buildAiDraft(text,scope){
    const review=/评审|复核|走查/.test(text);
    const name=review?'多阶段评审交付模板':/发布|部署|上线/.test(text)?'发布前检查模板':/文档|资料|知识/.test(text)?'资料整理与归档模板':'自定义流程模板';
    const steps=['收集输入与约束',`执行：${text.length>20?text.slice(0,20)+'…':text}`,review?'多角色评审并判断是否通过':'验证结果是否满足要求','汇总输出与未解决项'];
    const base=makeTask('forward',name);
    const nodes=base.nodes;
    const set=(id,title)=>{const n=nodes.find(x=>x.id===id);if(n){n.title=title;n.prompt=prompt(title);}};
    set('prepare',steps[0]);set('work',steps[1]);set('verify',steps[2]);set('review',steps[3]);
    return {name,description:`由 AI 根据描述起草：${text}`,scope,steps,nodes,edges:base.edges};
  }
  function aiSend(preset){
    const text=(typeof preset==='string'?preset:($('#aiPrompt')?.value||'')).trim();
    if(!text){toast('请先描述你想要的模板');$('#aiPrompt')?.focus();return;}
    const scope=state.aiScope;
    state.aiDraft=buildAiDraft(text,scope);
    state.aiPrompt='';
    state.aiHistory.push({role:'user',text},{role:'agent',text:`我用模板创建工具起草了一份${scopeLabel[scope]}，请核对名称、范围和步骤。确认后才会保存为模板，不会创建或运行任务。`});
    render();$('#aiPrompt')?.focus();
  }
  function aiCancel(){
    if(!state.aiDraft)return;
    state.aiDraft=null;state.aiHistory.push({role:'agent',text:'已取消，本次没有保存任何模板。'});
    render();
  }
  function aiSave(){
    const d=state.aiDraft;if(!d)return;
    const rec={id:`tpl-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,scope:d.scope,name:d.name,description:d.description,track:'forward',nodes:d.nodes,edges:d.edges,fromAi:true};
    templates[d.scope].push(rec);
    state.aiDraft=null;
    state.aiHistory.push({role:'agent',text:`已保存为${scopeLabel[d.scope]}「${d.name}」，可在模板管理和新建任务的下拉中找到。没有创建或运行任务。`});
    persist();render();toast(`已保存${scopeLabel[d.scope]} · 未创建或运行任务 · 设计演示`);
  }
  function fmtRunTime(iso){if(!iso)return '—';try{return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(iso));}catch{return '—';}}
  function fmtDuration(run){if(!run.start||!run.end)return ['running','rework'].includes(run.status)?'进行中':'—';const s=Math.max(0,Math.round((new Date(run.end)-new Date(run.start))/1000));return s>=60?`${Math.floor(s/60)} 分 ${s%60} 秒`:`${s} 秒`;}
  function runProgress(run){const total=run.snapshot?.nodes?.length||0;const done=Object.values(run.statuses||{}).filter(s=>s==='success').length;return `${done} / ${total}`;}
  function runSeq(t,run){const runs=sortedRuns(t);const i=runs.findIndex(r=>r.id===run.id);return i>=0?runs.length-i:1;}
  function runLabel(t,run){return `运行 ${runSeq(t,run)} · ${fmtRunTime(run.start)}`;}
  function taskHeader(t){
    const run=selectedRun(t);
    const latest=latestRun(t);
    const badgeRun=state.view==='run'?(run||latest):latest;
    const badgeText=badgeRun?esc(isRefactor(t)?({success:'分析完成',partial:'部分覆盖',blocked:'分析阻塞'}[badgeRun.status]||stateLabels[badgeRun.status]||'运行中'):stateLabels[badgeRun.status]||'运行中'):'';
    return `<header class="task-header"><div class="title-row"><input class="title-input" aria-label="任务名称" data-autosize-title value="${esc(t.name)}" ${run?'disabled':''} ${run?'':'data-task-field="name"'}>${badgeRun?`<span class="badge ${esc(badgeRun.status)}" data-run-badge>${badgeText}</span>`:''}<span class="spacer"></span>${run&&['running','rework'].includes(run.status)?'<button data-action="stop">停止</button>':`<button class="primary primary-action" data-action="run" ${t.source?.executionBlockers?.length?'disabled aria-describedby="requirementBlocked"':''}>${t.schedule.mode==='manual'?'▶ 运行':t.enabled?'暂停定时':'启用定时'}</button>`}</div><div class="task-description">${run?`<span>开始于 ${new Date(run.start).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'})}</span><span>·</span><span>${esc(scheduleText(run.snapshot.schedule))}</span><span>·</span><span>第 ${run.attempt} 次尝试</span>`:`<input aria-label="任务说明" style="width:${Math.min(46,Math.max(12,t.description.length+1))}em" data-task-field="description" value="${esc(t.description)}"><span>· ${esc(scheduleText(t.schedule))}</span>`}</div><div class="viewbar"><button class="${state.view==='edit'?'active':''}" data-view="edit">流程</button><button class="${state.view==='run'?'active':''}" data-view="run">运行记录</button><span class="save-status" id="saveStatus"></span></div></header>`;
  }
  // CR-220：运行记录标签先展示全部历史运行列表（倒序），点击「详情」进入既有运行流程图页。
  function runListView(t){
    const runs=sortedRuns(t);
    if(!runs.length)return '<section class="run-list-view" aria-label="运行记录列表"><div class="empty"><span class="empty-mark">▷</span><h2>还没有运行记录</h2><p>配置好流程后，点击「运行」。定时任务会在触发后留下记录。</p></div></section>';
    const rows=runs.map((r,i)=>{
      const status=r.status;
      const label=isRefactor(t)?({success:'分析完成',partial:'部分覆盖',blocked:'分析阻塞'}[status]||stateLabels[status]||status):(stateLabels[status]||status||'待执行');
      const trigger=r.trigger==='cron'?'定时触发':'手动触发';
      return `<div class="run-line" role="row" data-run-row="${esc(r.id)}" data-run-status="${esc(status)}"><div class="run-name" role="cell"><b>运行 ${runs.length-i}</b><small>v${r.snapshot?.revision??r.version??1} · ${trigger}${r.attempt>1?` · 第 ${r.attempt} 次尝试`:''}</small></div><span class="run-state" role="cell"><i class="dot ${esc(status)}"></i>${esc(label)}</span><span class="run-time" role="cell">${esc(fmtRunTime(r.start))}</span><span class="run-duration" role="cell">${esc(fmtDuration(r))}</span><span class="run-progress" role="cell">${esc(runProgress(r))} 节点</span><span class="run-actions" role="cell"><button type="button" class="run-detail-btn" data-run-detail="${esc(r.id)}" aria-label="查看运行 ${runs.length-i} 详情">详情</button></span></div>`;
    }).join('');
    return `<section class="run-list-view" aria-label="运行记录列表"><div class="run-list-head"><div><h2>运行记录</h2><p>共 ${runs.length} 条 · 按开始时间倒序</p></div><span class="spacer"></span></div><div class="run-list" role="table" aria-label="运行记录"><div class="run-line head" role="row"><span role="columnheader">运行</span><span role="columnheader">状态</span><span role="columnheader">开始时间</span><span role="columnheader">耗时</span><span role="columnheader">节点进度</span><span role="columnheader" class="run-ops-head">操作</span></div>${rows}</div></section>`;
  }
  function canvasShell(t, run){
    return `<section class="canvas-shell" aria-label="${run?'运行流程图':'流程编辑画布'}">${!run&&t.source?.executionBlockers?.length?'<div class="alert error" id="requirementBlocked" role="alert">关联需求暂未满足执行条件，草稿可继续修改。<span class="spacer"></span><button data-action="show-requirement-source">查看开始节点</button></div>':''}${state.scenario==='unavailable'?'<div class="alert error" role="alert">所选 CLI 暂不可用。<span class="spacer"></span><button data-action="fix-cli">查看节点配置</button></div>':''}${run&&run.status==='failed'?'<div class="alert error">节点执行失败，下游已停止。点击红色节点查看原因。<span class="spacer"></span><button class="primary" data-action="continue-run">从失败节点续跑</button><button data-action="rerun">重新运行</button></div>':''}${isSixStep(t)&&!isR4(t)?'<div class="alert">旧版本只读基线 · 不自动升级、不覆盖草稿或旧运行；新建实例采用v3。</div>':''}${run&&!isRefactor(t)&&['incomplete','partial'].includes(run.status)?'<div class="alert error">材料／取证未完整：保持技术阻断，不标评审通过，不消耗三轮业务额度。点击责任节点查看分页与版本。</div>':''}${run&&!isRefactor(t)&&run.status==='continued'?'<div class="alert" role="status">两阶段评审已按各自轮数结算：存在第3轮仍未通过的评审，问题已保留并继续汇总；流程结束不代表评审通过。点击评审、判断或汇总节点查看。</div>':''}${run&&run.status==='rework'?`<div class="alert">${isSixStep(t)?'评审未通过，正在沿退回线定向补充。当前阶段第2轮 · 每阶段最多3轮（含首轮），上限后保留问题继续。':'评审未通过，正在沿退回线修改。第 2 次尝试 · 最多 3 次返工。'}</div>`:''}${run&&isRefactor(t)?`<div class="alert" role="status"><b>${esc(refactorFixtureLabels[run.fixture]||'重构分析')}</b> · 合成演示，未读取真实代码；报告是否可用于重构设计需另行确认。</div>`:''}${run?`<div class="run-detail-crumb"><button type="button" class="run-back" data-action="back-run-list">← 返回运行记录</button><span class="run-crumb-sep">/</span><span class="run-crumb-title">${esc(runLabel(t,run))}</span></div>`:''}<div class="canvas-top">${run?`<div class="legend">${['pending','running','success','failed','rework'].map(s=>`<span><i class="dot ${s}"></i>${stateLabels[s]}</span>`).join('')}</div>`:'<small>点击节点配置 · 点击连线 ＋ 添加</small>'}<div class="canvas-tools">${run?`<select id="runFixture" aria-label="演示运行状态">${optionList(['running','rework','failed','success','cancelled',...(isSixStep(t)?reverseFixtures:[]),...(isR4(t)?r4Fixtures:[]),...(isRefactor(t)?refactorFixtures:[])],state.runFixture).replace(/>(shards-progress|shards-partial|shards-failed|material-unreadable|stale-revision|resume)</g,(_,id)=>'>演示：'+fixtureLabels[id]+'<').replace('>requirements-round-3<','>演示：需求第3轮未通过<').replace('>documents-round-3<','>演示：资料第3轮未通过<').replace('>both-round-3<','>演示：两阶段第3轮未通过<').replace('>running<','>演示：运行中<').replace('>rework<','>演示：返工<').replace('>failed<','>演示：失败<').replace('>success<','>演示：成功<').replace('>cancelled<','>演示：取消<').replace(/>(complete|zero|partial|blocked)</g,(_,id)=>'>演示：'+refactorFixtureLabels[id]+'<')}</select>`:''}<button data-action="zoom-out" aria-label="缩小画布">−</button><span id="zoomLabel" class="muted">${Math.round(state.zoom*100)}%</span><button data-action="zoom-in" aria-label="放大画布">＋</button><button data-action="fit">适应</button></div></div><div class="graph-scroll" tabindex="0"><div class="graph-world" id="graph"></div></div><div class="canvas-bottom"><span>${run?'点击节点查看配置和会话':isSixStep(t)?'两阶段独立评审 · 每阶段最多3轮（含首轮）· 第3轮未通过保留问题继续':'模板内容均可修改，节点可自由添加'}</span><span>${run?`本次运行使用 v${run.snapshot.revision}`:t.nodes.length+' 个节点'}</span></div></section>`;
  }
  function layout(nodes,edges){const levels={};nodes.forEach(n=>levels[n.id]=0);for(let i=0;i<nodes.length;i++){let updated=false;for(const e of edges.filter(e=>e.type!=='return')){if(levels[e.to]<=levels[e.from]){levels[e.to]=levels[e.from]+1;updated=true;}}if(!updated)break;}
    const groups={};nodes.forEach(n=>(groups[levels[n.id]]??=[]).push(n));const columns=Math.max(1,...Object.values(groups).map(x=>x.length));const width=Math.max(700,columns*310+200)+(nodes.some(n=>n.documentCategory)?200:0);const positions={};let y=20;Object.keys(groups).sort((a,b)=>a-b).forEach(level=>{const row=groups[level];row.forEach((n,i)=>{const terminal=['start','end'].includes(n.kind);const w=terminal?148:258;positions[n.id]={x:width/2+(i-(row.length-1)/2)*310-w/2,y,w,h:terminal?44:86};});y+=Math.max(...row.map(n=>['start','end'].includes(n.kind)?44:86))+53;});return {width,height:y+15,positions};}
  function renderGraph(){const g=$('#graph');if(!g)return;const t=task();const run=state.view==='run'?selectedRun(t):null;const data=run?.snapshot||t;const box=layout(data.nodes,data.edges);g.style.width=box.width*state.zoom+'px';g.style.height=box.height*state.zoom+'px';
    let paths='';let returnLane=0;for(const e of data.edges){const a=box.positions[e.from],b=box.positions[e.to];if(!a||!b)continue;const decision=data.nodes.find(n=>n.id===e.from)?.kind==='decision';const color=e.type==='return'?'return':decision?'passed':'';let d;if(e.type==='return'){const x=isSixStep(t)?box.width-25-(returnLane++)*25:Math.max(a.x+a.w,b.x+b.w)+65;d=isSixStep(t)?`M ${a.x+a.w} ${a.y+a.h/2} H ${x} V ${b.y-18-returnLane*3} H ${b.x+b.w/2} V ${b.y}`:`M ${a.x+a.w} ${a.y+a.h/2} H ${x} V ${b.y+b.h/2} H ${b.x+b.w}`;paths+=`<text class="edge-label return" x="${x+9}" y="${a.y-15}" transform="rotate(-90 ${x+9} ${a.y-15})">${esc(isSixStep(t)?e.label:'不通过 · 返回修改')}</text>`;}else{const ax=a.x+a.w/2,bx=b.x+b.w/2,mid=(a.y+a.h+b.y)/2;d=`M ${ax} ${a.y+a.h} V ${mid} H ${bx} V ${b.y}`;if(e.label)paths+=`<text class="edge-label ${color}" x="${bx+13}" y="${mid+4}">${esc(e.label)}</text>`;}paths+=`<path class="edge ${color}" d="${d}" marker-end="url(#arrow-${color||'normal'})"/>`;}
    g.innerHTML=`<div style="position:relative;width:${box.width}px;height:${box.height}px;transform:scale(${state.zoom});transform-origin:top left"><svg viewBox="0 0 ${box.width} ${box.height}" aria-label="节点依赖与评审退回连线"><defs>${[['normal','#bbc5d2'],['return','#ce9135'],['passed','#36a080']].map(([id,c])=>`<marker id="arrow-${id}" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7" fill="${c}"/></marker>`).join('')}</defs>${paths}</svg>${isSixStep(t)?[['scan','阶段一 · 冻结画像 → 三槽取证 → 归并登记 → 需求评审'],['documents-fork','阶段二 · 追踪资料并行生成与评审']].map(([id,title])=>box.positions[id]?`<div class="reverse-stage" style="top:${box.positions[id].y-27}px;left:${box.positions[id].x-75}px">${title}</div>`:'').join(''):''}${data.nodes.map(n=>{const p=box.positions[n.id],status=run?.statuses[n.id];return `<button class="node ${n.kind} ${['start','end'].includes(n.kind)?'terminal':''} ${status||''} ${state.node===n.id?'selected':''}" data-node="${n.id}" style="left:${p.x}px;top:${p.y}px" aria-label="${esc(n.title)}${status?'，'+stateLabels[status]:''}"><span class="node-top"><span class="node-symbol"><span>${symbols[n.kind]}</span></span><span class="node-title">${esc(n.title)}</span>${status?`<span class="node-state">${stateLabels[status]}</span>`:''}</span>${['start','end'].includes(n.kind)?'':`<span class="node-sub">${n.kind==='decision'?(isSixStep(t)?`全员通过继续 · 最多${n.maxRounds}轮含首轮`:`通过继续 · 不通过返回${data.nodes.find(x=>x.id===n.returnTo)?.title||'上游'}`):n.kind==='merge'?esc(n.subtitle||'等待所有上游完成'):isR4(t)&&n.evidenceSlot?'业务域分页 · 三维并行取证':isR4(t)&&n.id==='extract'?'归并 → 宿主强校验 → 登记回读':isR4(t)&&n.kind==='review'?'artifact-readonly · list / read':`${esc(n.cli)} · ${esc(n.model)}`}</span>`}</button>`;}).join('')}${run?'':data.edges.filter(e=>e.type!=='return').map(e=>{const a=box.positions[e.from],b=box.positions[e.to];return `<button class="insert" style="left:${b.x+b.w/2-10.5}px;top:${(a.y+a.h+b.y)/2-10.5}px" data-insert-from="${e.from}" data-insert-to="${e.to}" aria-label="在${esc(data.nodes.find(n=>n.id===e.from)?.title)}后添加节点">＋</button>`;}).join('')}</div>`;
    const scroll=$('.graph-scroll');scroll.scrollLeft=state.scroll[0]||Math.max(0,(box.width*state.zoom-scroll.clientWidth)/2);scroll.scrollTop=state.scroll[1];
  }
  function openModal(title,body,foot){state.previousFocus=document.activeElement;$('#modal').innerHTML=`<div class="modal-head"><h2 id="modalTitle">${title}</h2><button class="icon-button" data-action="close-modal" aria-label="关闭弹窗">×</button></div><div class="modal-body">${body}</div><div class="modal-foot">${foot}</div>`;if(!$('#modal').open)$('#modal').showModal();}
  function closeModal(){$('#modal').close();state.previousFocus?.focus?.({preventScroll:true});}
  /* UI-CR222-v1：取消运行/节点时长上限；失败重试可逐节点改配 CLI、模型、思考等级（仅合成演示）。 */
  let retryDraft=null;
  const retryEffortLevels=['','低','中','高'];
  function openRetryDialog(kind){
    const t=task(),snapshot=t.run?.snapshot||t,onlyId=state.node;
    const nodes=snapshot.nodes.filter(n=>['execution','review'].includes(n.kind)&&(kind==='continue'||n.id===onlyId));
    retryDraft={kind,nodeId:onlyId,rows:nodes.map(n=>{const cli=Object.keys(modelCatalog).includes(n.cli)?n.cli:'Codex';const models=modelCatalog[cli];return {nodeId:n.id,title:n.title,cli,model:models.includes(n.model)?n.model:models[0],effort:retryEffortLevels.includes(n.effort||'')?n.effort||'':'',wasAvailable:Object.keys(modelCatalog).includes(n.cli)&&modelCatalog[n.cli].includes(n.model)};})};
    const rows=retryDraft.rows.map(r=>`<div class="field" data-retry-row="${esc(r.nodeId)}"><label>${esc(r.title)} · 第 ${(t.run?.attempt||1)+1} 次尝试</label>${r.wasAvailable?'':'<p class="inline-error" role="alert">当前不可用，请重新选择 CLI 与模型。</p>'}<div class="field-row">${field('CLI',`<select data-retry-cli="${esc(r.nodeId)}" aria-label="${esc(r.title)} CLI">${Object.keys(modelCatalog).map(c=>`<option value="${esc(c)}" ${c===r.cli?'selected':''}>${esc(c)}</option>`).join('')}</select>`)}${field('模型',`<select data-retry-model="${esc(r.nodeId)}" aria-label="${esc(r.title)} 模型">${optionList(modelCatalog[r.cli],r.model)}</select>`)}${field('思考等级',`<select data-retry-effort="${esc(r.nodeId)}" aria-label="${esc(r.title)} 思考等级">${optionList(retryEffortLevels,r.effort)}</select>`)}</div></div>`).join('');
    const label=kind==='continue'?'按所选配置续跑':kind==='retry'?'按所选配置重跑':'按所选配置继续';
    openModal('重试执行配置',`<p class="note">仅为本次需要重新执行的节点选择可用 CLI 与模型；不影响已发布流程和成功节点。${rows?'':'当前没有需要改配的执行节点，将按原配置继续。'}</p>${rows}`, `<button type="button" data-action="close-modal">取消</button><button type="button" class="primary" data-action="retry-submit">${label}</button>`);
  }
  function submitRetryDialog(){
    if(!retryDraft)return;const t=task(),snapshot=t.run?.snapshot||t;
    retryDraft.rows.forEach(r=>{for(const list of [t.nodes,snapshot.nodes]){const n=list.find(x=>x.id===r.nodeId);if(n){n.cli=r.cli;n.model=r.model;n.effort=r.effort;}}});
    const changed=retryDraft.rows.map(r=>`${r.title} → ${r.cli} · ${r.model}${r.effort?' · '+r.effort:''}`).join('；');
    const kind=retryDraft.kind;retryDraft=null;closeModal();persist();render();
    toast(kind==='continue'?`设计演示：保留成功节点，按所选配置续跑${changed?'（'+changed+'）':''}`:kind==='retry'?`设计演示：按所选配置重跑当前节点${changed?'（'+changed+'）':''}`:`设计演示：按所选配置从当前节点继续${changed?'（'+changed+'）':''}`);
  }
  function sourcePicker(){const list=requirements.filter(r=>r.kind===state.sourceKind);return `<div class="field-row">${field('层级',`<select id="sourceKind" aria-label="需求层级"><option value="epic" ${state.sourceKind==='epic'?'selected':''}>史诗</option><option value="feature" ${state.sourceKind==='feature'?'selected':''}>特性</option><option value="story" ${state.sourceKind==='story'?'selected':''}>用户故事</option></select>`)}${field('范围（可选）',`<select id="sourceItem" aria-label="关联需求"><option value="">暂不关联</option>${list.map(r=>`<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select>`)}</div>`;}
  function templateSelectOptions(){
    const o=(v,l)=>`<option value="${esc(v)}">${esc(l)}</option>`;
    const p=templates.project.map(t=>o(t.id,t.name)).join('');
    const g=templates.global.map(t=>o(t.id,t.name)).join('');
    return `<option value="">无模板</option>${p?`<optgroup label="项目模板 · ${esc(projectName)}">${p}</optgroup>`:''}${g?`<optgroup label="全局模板">${g}</optgroup>`:''}`;
  }
  function selectionInfo(value){
    if(!value) return {track:'none',scope:'none',name:'无模板'};
    const tpl=findTemplate(value);
    if(!tpl) return {track:'none',scope:'none',name:'无模板'};
    return {track:tpl.track||'none',scope:tpl.scope,name:tpl.name,tpl};
  }
  function selectionDescription(value){
    if(!value) return '从空白开始：只有开始与结束节点，不预填业务流程。';
    const info=selectionInfo(value);
    if(info.tpl?.nodes?.length) return `${scopeLabel[info.scope]||'模板'} · 复用已保存的节点、连接与脱敏提示词；不继承运行记录或已启用的定时。`;
    return info.tpl?.description||'';
  }
  function newTaskModal(){state.template='';state.reverseMode='augment-existing';openModal('新建编排',`${field('任务名称','<input id="newTaskName" aria-label="新任务名称" value="新任务" maxlength="100">')}<div class="field new-select"><label for="newTemplate">流程模板</label><select id="newTemplate" aria-label="流程模板">${templateSelectOptions()}</select><small id="templateDescription">${selectionDescription('')}</small></div><div id="sourcePicker" hidden>${sourcePicker()}</div><div id="reverseModePicker" hidden>${reverseModeField("newReverseMode",state.reverseMode)}<p class="note">默认基于平台已有史诗／特性／用户故事增补遗漏，保留原件；纯源码模式不读取需求基线。</p></div><p class="note">默认无模板，从空白开始。模板只是起点；节点、提示词和输入输出都可以继续修改，CLI 与模型在节点中选择。</p><p id="createError" class="inline-error" role="alert"></p>`,`<button data-action="close-modal">取消</button><button class="primary" data-action="create">创建流程</button>`);$('#newTaskName').select();}
  function createTask(){const name=$('#newTaskName').value.trim();if(!name){$('#createError').textContent='请输入任务名称';return;}const info=selectionInfo(state.template);const selected=state.template==='builtin-forward'?requirements.find(r=>r.id===$('#sourceItem')?.value):null;if(selected&&['generation-error','no-planner'].includes(state.scenario)){$('#createError').textContent=state.scenario==='no-planner'?'暂无可用规划能力，可稍后重试或选择空白模板。':'流程生成失败，已保留你的选择。请重试或选择空白模板。';return;}
    const create=()=>{const t=makeTask(info.track,name,selected,state.reverseMode);if(info.tpl){t.templateId=info.tpl.id;t.templateName=info.tpl.name;t.templateScope=info.tpl.scope;if(info.tpl.nodes?.length){t.nodes=copy(info.tpl.nodes);t.edges=copy(info.tpl.edges||[]);}if(info.tpl.flowMeta)Object.assign(t,copy(info.tpl.flowMeta));t.description=info.tpl.description||t.description;}tasks.unshift(t);state.selected=t.id;state.view='edit';state.scroll=[0,0];closeModal();changed();render();if(selected)toast('已根据所选需求生成流程 · 设计演示');else if(info.tpl)toast(`已从${scopeLabel[info.scope]}「${info.tpl.name}」创建 · 设计演示`);};
    if(selected){$('#createError').textContent='正在生成流程与提示词 · 演示';$('#modal [data-action="create"]').disabled=true;setTimeout(create,450);}else create();
  }
  function requirementSourceFields(t){
    if(!t.source)return '';
    const src=t.source,ids=src.planningStoryIds||src.storyIds||[src.id],blockers=src.executionBlockers||[],excluded=src.excluded||[];
    return `<details class="requirement-source" open><summary>关联需求范围</summary><dl class="info-grid"><dt>需求层级</dt><dd>${esc({epic:'史诗',feature:'特性',story:'用户故事'}[src.kind]||'需求')}</dd><dt>当前选择</dt><dd>${esc(src.name)} <small>${esc(src.id)}</small></dd><dt>规划成员</dt><dd>${ids.map(esc).join('、')}</dd></dl>${blockers.length?`<p class="note">流程草稿可以继续修改。以下条件补齐后才能运行：</p><ul class="requirement-blockers">${blockers.map(b=>`<li><b>${esc(b.title||b.storyId)}</b><ul>${(b.reasons||['尚未满足执行条件。']).map(r=>`<li>${esc(r)}</li>`).join('')}</ul></li>`).join('')}</ul>`:'<p class="note">当前未发现执行阻断。运行前仍会重新核对范围、版本、设计和执行能力。</p>'}${excluded.length?`<p class="note">本次未纳入执行</p><ul>${excluded.map(b=>`<li>${esc(b.title||b.storyId||b.id)}：${esc((b.reasons||[]).join('；'))}</li>`).join('')}</ul>`:''}</details>`;
  }
  function reverseModeField(id,value){const valid=['augment-existing','source-only'].includes(value);return `${field('逆向目标',`<select id="${id}" aria-label="逆向目标"><option value="" ${!valid?'selected':''}>${valid?'请选择':'请选择有效逆向目标'}</option><option value="augment-existing" ${value==='augment-existing'?'selected':''}>增补已有需求（默认）</option><option value="source-only" ${value==='source-only'?'selected':''}>仅源码逆向</option></select>`)}${!valid?'<p class="inline-error">当前逆向目标缺失或不受支持；请选择后再运行。</p>':''}`;}
  function reverseStartFields(){const start=task().nodes.find(n=>n.id==='start'),mode=start.config?.reverseMode;if(start.config?.reverseAugmentationVersion!==1)return '';const valid=['augment-existing','source-only'].includes(mode);return `<section class="reverse-review-result">${reverseModeField('reverseMode',mode)}${valid?`<p>${mode==='source-only'?'仅冻结源码作为输入；不读平台需求基线、不生成增补计划。':'启动时冻结已有史诗／特性／用户故事／AC及资料基线；优先复用，确认遗漏才新增。'}</p><p class="note">保留用户原件与历史运行；更改仅影响新run。</p>`:''}</section>`;}
  const augmentFixtures={mixed:'复用与新增',zero:'零新增',ac:'已有Story缺AC',ambiguous:'匹配待审',drift:'基线漂移'};
  let augmentState=params.get('augmentState')||'mixed';if(!augmentFixtures[augmentState])augmentState='mixed';
  function augmentationPanel(){const mode=task().nodes.find(n=>n.id==='start').config?.reverseMode;if(mode!=='augment-existing')return `<section class="reverse-review-result"><b>仅源码逆向</b><p>不读取平台需求基线，不生成增补计划；候选仍需完整源码证据与宿主强校验。</p></section>`;const rows=augmentState==='zero'?[['reuse','EPIC-01 / FEAT-011 / STORY-0104','已有需求覆盖，新增0项']]:augmentState==='ac'?[['reuse','STORY-0104','原Story保留'],['needs_review','STORY-0104 · ac_gap','仅补AC建议，待人工审核，不覆盖原件']]:augmentState==='ambiguous'?[['needs_review','FEAT-011 · ambiguous','两个可能父项，不能自动登记']]:[['reuse','EPIC-01 / FEAT-011','复用现有业务成果与唯一父链'],['create','新增Story · 取消预约与名额回补','已有E/F下只新增缺失Story']];return `<section class="reverse-review-result" aria-label="需求增补映射"><b>需求增补映射 · 合成演示</b>${field('演示增补状态',`<select id="augmentState" aria-label="演示增补状态">${Object.entries(augmentFixtures).map(([v,l])=>`<option value="${v}" ${augmentState===v?'selected':''}>${l}</option>`).join('')}</select>`)}<dl class="info-grid"><dt>已有基线</dt><dd>T0 · revision 7 · requirements_baseline</dd><dt>受管引用</dt><dd>baselineRef · 路径＋hash（演示）</dd><dt>处理概览</dt><dd>${augmentState==='drift'?'登记阻断':augmentState==='zero'?'已覆盖3 / 新增0 / 待审0':augmentState==='ac'?'已覆盖1 / 新增0 / 待审1':augmentState==='ambiguous'?'已覆盖0 / 新增0 / 待审1':'已覆盖2 / 新增1 / 待审0'}</dd></dl>${augmentState==='drift'?'<p class="inline-error">基线已漂移：T0与当前版本不一致，登记前阻断；重新冻结并复核，原件保留。不是评审语义否决，不占业务轮次。</p>':rows.map(([action,id,reason])=>`<p><b>${action}</b> · ${esc(id)}<br>${esc(reason)}<br><small>合成源码证据：booking/cancel.ts:12–28</small></p>`).join('')}<p class="note">独立映射计划不替代需求候选；candidateHash由宿主可信绑定。待审不计覆盖，零新增可以成功但仍需全量核对；不改已有确认、状态或验收记录。</p></section>`;}
  function scheduleFields(s){return `<div class="field"><label>执行方式</label><div class="radio-group"><label><input type="radio" name="trigger" value="manual" ${s.mode==='manual'?'checked':''}>手动执行</label><label><input type="radio" name="trigger" value="cron" ${s.mode==='cron'?'checked':''}>定时执行</label></div></div><div id="scheduleFields" ${s.mode==='manual'?'hidden':''}>${field('重复频率',`<select data-schedule="frequency" aria-label="重复频率">${[['daily','每天'],['weekly','每周'],['monthly','每月'],['interval','每隔数小时'],['custom','自定义组合']].map(([v,l])=>`<option value="${v}" ${s.frequency===v?'selected':''}>${l}</option>`).join('')}</select>`)}${s.frequency==='weekly'||s.frequency==='custom'?`<div class="field"><label>星期</label><div class="weekdays">${[1,2,3,4,5,6,0].map((x,i)=>`<label><input type="checkbox" data-weekday="${x}" ${s.days.includes(x)?'checked':''}>${['一','二','三','四','五','六','日'][i]}</label>`).join('')}</div></div>`:''}${s.frequency==='monthly'?field('每月几号',`<input type="number" data-schedule="monthDay" aria-label="每月几号" min="1" max="31" value="${s.monthDay}">`,'不存在的日期自动跳过。'):''}${s.frequency==='interval'?field('每隔几小时',`<select data-schedule="interval" aria-label="间隔小时">${optionList(['1','2','3','4','6','8','12'],String(s.interval))}</select>`):s.frequency==='custom'?`<div class="field-row">${field('月份',`<select multiple data-schedule-multi="months" aria-label="月份" size="4">${Array.from({length:12},(_,i)=>`<option value="${i+1}" ${s.months.includes(i+1)?'selected':''}>${i+1} 月</option>`).join('')}</select>`)}${field('小时',`<select multiple data-schedule-multi="hours" aria-label="小时" size="4">${Array.from({length:24},(_,i)=>`<option value="${i}" ${s.hours.includes(i)?'selected':''}>${i} 时</option>`).join('')}</select>`)}</div>${field('分钟',`<select multiple data-schedule-multi="minutes" aria-label="分钟" size="4">${Array.from({length:60},(_,i)=>`<option value="${i}" ${s.minutes.includes(i)?'selected':''}>${i} 分</option>`).join('')}</select>`,'按住 Ctrl 或 Command 可选择多项。')}`:field('执行时间',`<input type="time" data-schedule="time" aria-label="执行时间" value="${s.time}">`)}${field('时区',`<select data-schedule="timezone" aria-label="时区">${optionList(['Asia/Shanghai','Europe/Paris','UTC'],s.timezone)}</select>`)}<div class="note">仅在应用运行期间触发。</div><div class="section-title">接下来 5 次运行 <span>按所选时区</span></div><div id="nextRuns"></div><details><summary>生成的 cron 表达式</summary><div id="cronValue" class="readonly-code"></div></details><details><summary>运行策略</summary>${field('错过运行',`<select data-schedule="missed" aria-label="错过运行">${optionList(['跳过','补跑一次'],s.missed)}</select>`)}${field('运行重叠',`<select data-schedule="overlap" aria-label="运行重叠">${optionList(['跳过本次','排队'],s.overlap==='排队一次'?'排队':s.overlap)}</select>`)}<div id="scheduleQueue" ${['排队','排队一次'].includes(s.overlap)?'':'hidden'}>${field('排队上限',`<input type="number" data-schedule="queueLimit" min="1" max="100" value="${s.queueLimit??1}" aria-label="排队上限">`)}</div>${field('项目并发槽',`<input type="number" data-schedule="parallelism" min="1" max="8" value="${s.parallelism??2}" aria-label="项目并发槽">`,'超过槽数的就绪节点等待执行；节点执行不设时长上限。')}</details></div>`;}
  function updateSchedulePreview(){const s=task().schedule;if(!$('#nextRuns'))return;const valid=s.time&&s.days.length&&s.monthDay>=1&&s.monthDay<=31&&s.months.length&&s.hours.length&&s.minutes.length;$('#cronValue').textContent=cron(s);$('#nextRuns').innerHTML=valid?`<ol class="next-runs">${previewTimes(s).map((x,i)=>`<li><span>${i+1}</span>${x}</li>`).join('')}</ol>`:'<p class="inline-error">请补全日期、星期与时间。</p>';}
  function cliFields(n,index=null){const attr=index===null?'data-field':`data-reviewer="${index}" data-review-field`;return `<div class="field-row">${field('CLI',`<select ${attr}="cli" aria-label="${index===null?'CLI':'评审 CLI '+(index+1)}">${optionList(Object.keys(modelCatalog),n.cli)}</select>`)}${field('模型',`<select ${attr}="model" aria-label="${index===null?'模型':'评审模型 '+(index+1)}">${optionList(modelCatalog[n.cli]||[],n.model)}</select>`)}</div>`;}
  function reverseTextFields(n){return `<div class="field"><label>提示词</label>${textArea('prompt',n.prompt,'提示词')}<small>当前模板正文，可编辑并自动保存；仅合成演示。</small></div>${field('输入资料',textArea('input',n.input,'输入资料'))}${field('参考信息',textArea('reference',n.reference,'参考信息'))}${field('输出结果',input('output',n.output))}`;}
  function reverseDecisionFields(n){const t=task(),review=t.nodes.find(x=>x.id===n.reviewNode),next=t.edges.find(e=>e.from===n.id&&e.type!=='return');return `<p class="note">${n.reviewStage==='requirements'?'阶段一 · 需求评审':'阶段二 · 资料评审'}独立计数。阶段最多3轮含首轮；讨论轮次独立。阶段退回最多2次，不控制内部讨论。全员通过继续；未通过且未满上限沿退回线补充；第3轮仍未通过时保留问题继续，不记为通过。</p>${field('判断依据',`<input readonly value="${esc(review?.title)} · ${esc(review?.reviewRule||'全员通过')}">`)}${field('通过或耗尽后继续',`<input readonly value="${esc(t.nodes.find(x=>x.id===next?.to)?.title)}">`)}${n.reviewStage==='documents'?field('定向补充的资料分类',`<select id="reverseReturnTargets" aria-label="定向补充资料分类" multiple size="4">${t.nodes.filter(x=>x.documentCategory).map(x=>`<option value="${x.id}" ${n.targetedReturns.includes(x.id)?'selected':''}>${esc(x.title)}</option>`).join('')}</select>`,'仅将问题发送给对应分类；其它分类保留原产物。'):field('未通过时返回',`<select data-field="returnTo" aria-label="不通过时返回">${t.nodes.filter(x=>(isR4(t)?requirementProducers:['scan','extract']).includes(x.id)).map(x=>`<option value="${x.id}" ${x.id===n.returnTo?'selected':''}>${esc(x.title)}</option>`).join('')}</select>`)}${field('本阶段最多评审轮数（含首轮）',`<input type="number" min="1" max="3" data-field="maxRounds" aria-label="本阶段最多评审轮数" value="${n.maxRounds}">`)}${field('达到上限仍未通过',`<input readonly value="保留问题并继续，不标通过">`)}${reverseTextFields(n)}`;}
  function openDrawer(id){captureCanvas();state.node=id;const n=node();if(!n)return;$('#popoverHost').innerHTML='';
    const config=state.templateEditor&&n.kind==='start'?'<p class="note">模板编辑不运行流程，也不启用定时；套用为任务后再配置运行策略。</p>':isRefactor(task())&&['start','end','decision','merge'].includes(n.kind)?window.RefactorAssessment.config(n):isSixStep(task())&&n.kind==='decision'?reverseDecisionFields(n):n.kind==='start'?(isSixStep(task())?'<p class="note">新版六步逆向 · 阶段一：扫描→取证登记E/F/S/AC→多CLI需求评审。阶段二：并行PRD/LLD/DB/UI→汇聚→多CLI资料评审→结果汇总。各阶段独立最多3轮（含首轮），第3轮失败保留问题继续。新建实例采用本版，已有草稿不自动迁移。</p>':'')+(isR4(task())?reverseStartFields():'')+requirementSourceFields(task())+scheduleFields(task().schedule):n.kind==='end'?'<p class="note">所有抵达此处的节点完成后，本次运行结束。业务结果是否接纳，在对应页面处理。</p>':n.kind==='decision'?`${field('判断依据','<input value="上游评审结论" readonly>')}${field('通过后',`<select data-field="passTo" aria-label="通过后前往">${task().nodes.filter(x=>x.id!==n.id&&x.kind!=='start').map(x=>`<option value="${x.id}" ${task().edges.some(e=>e.from===n.id&&e.to===x.id&&e.type!=='return')?'selected':''}>${esc(x.title)}</option>`).join('')}</select>`)}${field('不通过时返回',`<select data-field="returnTo" aria-label="不通过时返回">${task().nodes.filter(x=>!['start','end','decision','review'].includes(x.kind)).map(x=>`<option value="${x.id}" ${x.id===n.returnTo?'selected':''}>${esc(x.title)}</option>`).join('')}</select>`)}${field('最多返工次数',`<input data-field="maxReturns" type="number" min="1" max="99" value="${n.maxReturns}" aria-label="最多返工次数">`)}<p class="note">通过和退回路径在图上可见。耗尽返工次数后停止，不再自动重试。</p>`:n.kind==='merge'?'<p class="note">'+(isSixStep(task())?(n.id==='documents-fork'?'四路资料同时开始，分别生成后统一汇聚。':'等待所有分类资料完成；定向补充时保留未受影响分类。'):'等待所有上游完成，再继续执行下游。')+'</p>'+(isSixStep(task())?reverseTextFields(n):''):`${cliFields(n)}${field('思考等级',select('effort',['默认','低','中','高'],n.effort,'思考等级'))}${n.kind==='review'?`<details><summary>参与评审的 CLI（${n.reviewers.length}）</summary>${n.reviewers.map((r,i)=>`<div class="reviewer">${cliFields(r,i)}${field("角色提示词",`<textarea data-reviewer="${i}" data-review-field="prompt" aria-label="评审角色提示词 ${i+1}">${esc(r.prompt||"复核结果与证据。")}</textarea>`)}${i>1?`<button class="text-button danger" data-remove-reviewer="${i}">移除</button>`:''}</div>`).join('')}<button data-action="add-reviewer">＋ 添加评审 CLI</button>${field("结论规则",select("reviewRule",isSixStep(task())?["全员通过"]:["全员通过","多数通过","主席裁决"],n.reviewRule||"全员通过","结论规则"))}${field("讨论轮数",`<input type="number" min="1" max="3" data-field="discussionRounds" value="${n.discussionRounds||1}" aria-label="讨论轮数">`)}${isSixStep(task())?'<p class="note">同一种CLI可重复添加，每名评审单独计结论；全员通过才通过。阶段最多3轮含首轮；讨论轮次独立。阶段最多退回2次，耗尽后保留问题继续；每次评审尝试默认一轮独立评审加一轮讨论。</p>':''}</details>`:''}<div class="field"><div class="prompt-label"><label>提示词</label><button class="text-button" data-action="prompt-template">选择提示词模板</button></div>${textArea('prompt',n.prompt,'提示词')}<small>已填入模板内容，可直接修改。</small></div><div class="section-title">资料与结果</div>${field('输入资料',textArea('input',n.input,'输入资料'))}${field('参考信息',textArea('reference',n.reference,'参考信息'))}${field('输出结果',input('output',n.output,'aria-description="输出文件名称"'))}<details><summary>执行范围与重试</summary>${isR4(task())&&n.kind==='review'?'<p class="note">artifact-readonly：仅list/read受管材料；文件权限不能扩大工具边界，禁止shell/写入/网络/任意MCP。</p>':''}${isR4(task())&&n.kind==='review'?field('评审工具边界','<input readonly value="artifact-readonly · list / read">'):isRefactor(task())?field('文件权限','<input readonly value="只读 · 不写源码或需求">'):field('文件权限',select('permission',['只读','工作区写入'],n.permission,'文件权限'))}${field('失败重试次数',`<input type="number" min="0" max="3" data-field="retry" value="${n.retry}" aria-label="失败重试次数">`)}</details>`;
    $('#drawerHost').innerHTML=`<div class="scrim" data-action="close-drawer"></div><aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle"${isRefactor(task())?' data-readonly-template="refactor-assessment"':''}><header class="drawer-head"><div><small>${kindLabels[n.kind]}节点</small><h2 id="drawerTitle">${esc(n.title)}</h2></div><button class="icon-button" data-action="close-drawer" aria-label="关闭节点配置">×</button></header><div class="drawer-body">${!['start','end'].includes(n.kind)?field('节点名称',input('title',n.title)):''}${isR4(task())&&n.id==='scan'&&n.batchDesign?scanBatchPanel():''}${isR4(task())&&n.id==='extract'?augmentationPanel():''}${isR4(task())&&!['start','end'].includes(n.kind)?r4Evidence(null,n):''}${config}${!['start','end','decision'].includes(n.kind)?`<details><summary>节点依赖与并行</summary>${field('等待这些节点完成',`<select id="dependencies" aria-label="上游节点" multiple size="5">${task().nodes.filter(x=>x.id!==id&&x.kind!=='end').map(x=>`<option value="${x.id}" ${task().edges.some(e=>e.from===x.id&&e.to===id&&e.type!=='return')?'selected':''}>${esc(x.title)}</option>`).join('')}</select>`,'选择同一个上游的节点可并行执行。')}<p class="inline-error" id="dependencyError"></p></details>`:''}<p class="inline-error" id="nodeError" role="alert"></p></div><footer class="drawer-foot">${!['start','end'].includes(n.kind)?'<button class="text-button danger" data-action="delete-node">删除节点</button>':'<small>流程结构节点</small>'}<button class="primary" data-action="close-drawer">完成</button></footer></aside>`;
    const drawerBody=$('.drawer-body');
    if(['execution','review'].includes(n.kind))drawerBody.insertAdjacentHTML('beforeend',TemplateFlowDesign.outputFields(n));
    if(n.kind==='end'||['summary','report'].includes(n.id))drawerBody.insertAdjacentHTML('beforeend',TemplateFlowDesign.manifest(task()));
    if(n.kind==='start'&&!state.templateEditor)updateSchedulePreview();$('.drawer [data-action="close-drawer"]').focus({preventScroll:true});
  }
  function invalidCycle(edges){const normal=edges.filter(e=>e.type!=='return'),visiting=new Set(),done=new Set();function visit(id){if(visiting.has(id))return true;if(done.has(id))return false;visiting.add(id);if(normal.filter(e=>e.from===id).some(e=>visit(e.to)))return true;visiting.delete(id);done.add(id);return false;}return task().nodes.some(n=>visit(n.id));}
  function closeDrawer(){const n=node();if(n&&!['start','end','decision','merge'].includes(n.kind)&&(!n.title.trim()||!n.prompt.trim())){$('#nodeError').textContent='请填写节点名称和提示词。';return;}$('#drawerHost').innerHTML='';render();$(`[data-node="${state.node}"]`)?.focus({preventScroll:true});}
  function addNodeModal(from,to){state.insert={from,to};openModal('添加节点',`<div class="add-options">${[['execution','执行','选择 CLI 完成任务'],['review','评审＋判断','评审后明确通过与退回'],['merge','汇聚','等待所有上游完成']].map(([kind,label,desc])=>`<button data-add-kind="${kind}"><b>${label}</b><small>${desc}</small></button>`).join('')}</div>`,`<button data-action="close-modal">取消</button>`);}
  function insertNode(kind){const t=task(),{from,to}=state.insert;const id='node-'+Date.now();const base=makeTask().nodes.find(n=>n.kind===(kind==='merge'?'execution':kind));const n={...copy(base),id,kind,title:kind==='merge'?'汇聚结果':kind==='review'?'评审结果':'新的执行任务'};if(isRefactor(t))n.permission='只读';n.prompt=prompt(n.title);n.returnTo=from==='start'?t.nodes.find(x=>x.kind==='execution')?.id:from;n.output=n.title+'.md';t.nodes.splice(t.nodes.findIndex(x=>x.id===to),0,n);t.edges=t.edges.filter(e=>!(e.from===from&&e.to===to&&e.type!=='return'));t.edges.push({from,to:id,type:'normal'});
    if(kind==='review'){const decision={id:id+'-decision',kind:'decision',title:'评审是否通过',returnTo:n.returnTo||id,maxReturns:isRefactor(t)?2:3};t.nodes.splice(t.nodes.findIndex(x=>x.id===to),0,decision);t.edges.push({from:id,to:decision.id,type:'normal'},{from:decision.id,to,type:'normal',label:'通过'},{from:decision.id,to:decision.returnTo,type:'return',label:isRefactor(t)?'仅缺证 · 最多退回 2 次':'不通过 · 返回修改'});}else t.edges.push({from:id,to,type:'normal'});
    changed();closeModal();render();openDrawer(id);
  }
  function deleteNode(){const t=task(),id=state.node;const deleted=new Set([id]);if(node()?.kind==='review'){t.edges.filter(e=>e.from===id&&t.nodes.find(n=>n.id===e.to)?.kind==='decision').forEach(e=>deleted.add(e.to));}const before=t.edges.filter(e=>!deleted.has(e.from)&&deleted.has(e.to)&&e.type!=='return');const after=t.edges.filter(e=>deleted.has(e.from)&&!deleted.has(e.to)&&e.type!=='return');const replacement=before.find(e=>t.nodes.find(n=>n.id===e.from)?.kind==='execution')?.from||t.nodes.find(n=>!deleted.has(n.id)&&n.kind==='execution')?.id;
    t.nodes=t.nodes.filter(n=>!deleted.has(n.id));t.edges=t.edges.filter(e=>!deleted.has(e.from)&&!deleted.has(e.to));for(const a of before)for(const b of after)if(a.from!==b.to&&!t.edges.some(e=>e.from===a.from&&e.to===b.to))t.edges.push({from:a.from,to:b.to,type:'normal'});t.nodes.filter(n=>n.kind==='decision'&&deleted.has(n.returnTo)).forEach(n=>{n.returnTo=replacement;t.edges.push({from:n.id,to:replacement,type:'return'});});state.node=null;changed();render();}
  function baseNodePopover(id){state.node=id;const t=task(),n=t.run.snapshot.nodes.find(x=>x.id===id),status=t.run.statuses[id];const rect=$(`[data-node="${id}"]`).getBoundingClientRect();const width=Math.min(350,innerWidth-24);let left=rect.right+14;if(left+width>innerWidth-12)left=Math.max(12,rect.left-width-14);const top=Math.max(65,Math.min(rect.top,innerHeight-560));const hasSession=['execution','review'].includes(n.kind)&&!['pending','skipped','cancelled','incomplete','stale'].includes(status)&&!t.run.missing;
    $('#popoverHost').innerHTML=`<aside class="popover" style="left:${left}px;top:${top}px;max-height:calc(100dvh - ${top+16}px)" role="dialog" aria-labelledby="popoverTitle"><header class="popover-head"><b id="popoverTitle">${esc(n.title)}</b><span class="badge ${status}">${stateLabels[status]}</span><span class="spacer"></span><button class="icon-button" data-action="close-popover" aria-label="关闭节点信息">×</button></header><div class="popover-body">${isSixStep(t)?reverseReviewEvidence(t.run,n):''}${isR4(t)?r4Evidence(t.run,n):''}${isR4(t)&&n.id==='extract'?augmentationPanel():''}${['execution','review'].includes(n.kind)?`<dl class="info-grid"><dt>CLI</dt><dd>${esc(n.cli)}</dd><dt>模型</dt><dd>${esc(n.model)}</dd><dt>思考等级</dt><dd>${esc(n.effort)}</dd><dt>本次尝试</dt><dd>第 ${t.run.attempt} 次</dd><dt>输入资料</dt><dd>${esc(n.input)}</dd><dt>参考信息</dt><dd>${esc(n.reference)}</dd></dl><div class="section-title">提示词</div><div class="prompt-preview">${esc(n.prompt)}</div><div class="section-title">输出结果</div>${nodeDetailState==='loading'?'<p class="muted" role="status">正在读取节点输出…</p>':nodeDetailState==='error'?'<p class="inline-error" role="alert">节点输出读取失败：读取超时。<button class="text-button" data-action="retry-node-detail">重试</button></p>':status==='success'||isSixStep(t)&&n.reviewStage&&t.run.reviewStages?`<div class="file-card"><b>${esc(n.output)}</b><p>来源：${esc(n.title)} · 第 ${t.run.attempt} 次尝试</p><p>已生成 · ${new Date(t.run.start).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</p><button class="text-button" data-action="view-result">查看结果</button></div>`:`<p class="muted">${status==='failed'?'本次未生成结果。CLI 连接中断，可查看会话中的失败信息。':'尚未生成结果。'}</p>`}`:n.kind==='start'?`<p>${esc(scheduleText(t.run.snapshot.schedule))}</p><p class="muted">时区：${esc(t.run.snapshot.schedule.timezone)}</p>`:n.kind==='decision'?(isSixStep(t)?`<p>全员通过：继续到下一阶段。</p><p>未通过且未满${n.maxRounds}轮：定向返回${esc((n.targetedReturns||[n.returnTo]).map(id=>t.run.snapshot.nodes.find(x=>x.id===id)?.title||id).join('、'))}。</p><p class="note">本阶段最多${n.maxRounds}轮（含首轮），即最多${n.maxReturns}次退回；上限后保留问题继续，不标通过。</p>`:`<p>通过：继续执行后续节点。</p><p>不通过：返回「${esc(t.run.snapshot.nodes.find(x=>x.id===n.returnTo)?.title)}」。</p><p class="muted">最多返工 ${n.maxReturns} 次。</p>`):'<p>流程完成后结束本次运行。</p>'}${['failed','blocked','cancelled'].includes(status)&&!['retry-history','retry-readonly'].includes(state.scenario)?`<div class="node-retry-actions"><button data-action="retry-node" ${['running','rework'].includes(t.run.status)?'disabled':''}>重跑当前节点</button><button data-action="resume-node" ${['running','rework'].includes(t.run.status)?'disabled':''}>从该节点继续</button></div>`:''}</div><footer class="popover-foot">${nodeDetailState==='loading'?'<small>正在读取节点详情…</small>':nodeDetailState==='error'?'<small>节点详情读取失败</small><button class="text-button" data-action="retry-node-detail">重试</button>':`<small>${hasSession?'此为本次运行的配置快照':t.run.missing?'未记录中间过程':'此节点暂无 CLI 会话'}</small>${hasSession?'<button class="primary" data-action="session">查看会话 ↗</button>':''}`}</footer></aside>`;$('.popover [data-action="close-popover"]').focus({preventScroll:true});}
  function showNodePopover(id){
    baseNodePopover(id);
    const t=task(),run=t.run,flow=run?.snapshot,n=flow?.nodes.find(x=>x.id===id);
    if(n?.deliverables?.length){
      $('.popover-body .file-card')?.remove();
      $('.popover-body')?.insertAdjacentHTML('beforeend',TemplateFlowDesign.manifest(flow,run));
    }else if(n&&(n.kind==='end'||['summary','report'].includes(n.id)))$('.popover-body')?.insertAdjacentHTML('beforeend',TemplateFlowDesign.manifest(flow,run));
  }
  function renderSession(){const t=task(),n=t.run?.snapshot.nodes.find(x=>x.id===state.node);if(!n){state.page='tasks';render();return;}$('#app').innerHTML=`<section class="session-page"><header class="session-head"><button data-action="back-session">← 返回编排</button><div><h1>${esc(n.title)} · CLI 会话</h1><small>${esc(t.name)} / ${esc(n.cli)} · ${esc(n.model)} · 第 ${t.run.attempt} 次尝试</small></div><span class="spacer"></span><span class="badge">只读</span></header><div class="session-body"><article class="message user"><h3>任务指令 <small>本次启动时的提示词</small></h3><p>${esc(n.prompt)}</p></article><article class="message"><h3>${esc(n.cli)} <small>合成会话记录</small></h3><p>我会先核对输入资料，再完成当前节点的工作，并将结果写入指定文件。</p></article><article class="message"><div class="tool-call">✓ 读取输入资料<br><small>${esc(n.input)}</small></div></article><article class="message"><h3>${esc(n.cli)}</h3><p>已核对当前任务的范围与上游输出。\n\n1. 资料中的目标和约束完整。\n2. 本次只处理当前节点负责的内容。\n3. 需要补充的事项将随结果一并列出。</p></article><article class="message"><div class="tool-call">${t.run.status==='failed'?'! CLI 连接中断 · 本次执行已停止':'✓ 整理本次节点结果'}<br><small>${esc(n.output)}</small></div></article><article class="message"><h3>${esc(n.cli)}</h3><p>${t.run.status==='failed'?'连接中断后未继续执行，没有新的输出结果。':t.run.status==='rework'?'已收到评审退回意见，正在修订指定内容。本次继续原任务，不更改范围。':'结果包含本次处理的内容、依据与未解决事项。后续节点将读取这份文件继续工作。'}</p></article><p class="note">以上消息是设计演示。真实会话只展示实际记录；未记录过程时只显示已有最终结果。</p></div><footer class="session-foot">节点会话由本次运行管理，可返回流程图继续查看。</footer></section>`;}
  function openSession(){captureCanvas();history.pushState({cr143Session:true,node:state.node},'',`${location.pathname}${location.search}#session-${encodeURIComponent(state.node)}`);state.page='session';render();}
  function renderRequirements(){const r=requirements.find(x=>x.id===state.requirement)||requirements[1];$('#app').innerHTML=`<section class="requirements"><div class="req-actions"><h1>需求</h1><span class="spacer"></span><small>预约服务 · 演示资料</small></div><div class="req-layout"><nav class="req-nav" aria-label="需求目录">${requirements.map(x=>`<button data-requirement="${x.id}" class="${r.id===x.id?'active':''}">${x.kind==='epic'?'史诗':x.kind==='feature'?'　特性':'　　用户故事'}<br><b>${esc(x.name)}</b></button>`).join('')}</nav><article class="req-content"><div class="req-actions"><h2>${esc(r.name)}</h2><span class="spacer"></span><button class="primary" data-action="dispatch">派发</button></div><p>${esc(r.description)}</p><h3>本次范围</h3><p>只根据当前选中的${r.kind==='epic'?'史诗':r.kind==='feature'?'特性':'用户故事'}及其有效子项生成流程。节点和提示词可以继续修改。</p><h3>预期结果</h3><p>实现选定目标，保留原有行为，并提供可复核的验证记录。</p><h3>验收要求</h3><p>正常、失败和边界情况有明确结果；存在未决项时保持待确认，不扩展本次范围。</p></article></div></section>`;}
  function runTask(){if(state.templateEditor)return;const t=task();if(isR4(t)&&t.nodes.find(n=>n.id==='start').config?.reverseAugmentationVersion===1&&!['augment-existing','source-only'].includes(t.nodes.find(n=>n.id==='start').config.reverseMode)){toast('请选择有效逆向目标后再运行');openDrawer('start');return;}if(t.source?.executionBlockers?.length){toast('关联需求暂未满足执行条件，请查看开始节点。');openDrawer('start');return;}if(!persist()){toast('草稿尚未保存，重试成功后才能继续');return;}if(state.scenario==='unavailable'){toast('CLI 暂不可用，请检查节点配置');openDrawer(t.nodes.find(n=>n.kind==='execution').id);return;}const invalid=t.nodes.find(n=>['execution','review'].includes(n.kind)&&(!n.prompt?.trim()||!modelCatalog[n.cli]?.includes(n.model)));if(invalid){toast('请补全节点提示词或模型');openDrawer(invalid.id);return;}const disconnected=t.nodes.some(n=>n.kind!=='start'&&!t.edges.some(e=>e.to===n.id&&e.type!=='return'));if(disconnected||invalidCycle(t.edges)){toast('请检查节点依赖，存在未连接节点或循环');return;}if(!t.nodes.some(n=>['execution','review'].includes(n.kind))){toast('请先添加一个执行节点');return;}if(t.schedule.mode==='cron'){if(!t.schedule.days.length||!t.schedule.time||t.schedule.monthDay<1||t.schedule.monthDay>31||!t.schedule.months.length||!t.schedule.hours.length||!t.schedule.minutes.length){toast('请补全定时配置');openDrawer('start');return;}t.enabled=!t.enabled;persist();render();toast(t.enabled?'定时已启用 · 仅设计演示，不会真实触发':'已暂停定时 · 演示');return;}takeSnapshot();persist();render();toast('运行已创建 · 仅设计演示');}
  document.addEventListener('click',async e=>{
    const el=e.target.closest('button,a,[data-action]');
    if(!e.target.closest('.task-menu')&&!e.target.closest('.task-more'))closeTaskMenu();
    if(!e.target.closest('.tpl-menu')&&!e.target.closest('.tpl-more'))closeTemplateMenu();
    if(!el)return;
    if(el.dataset.action==='retry-result-manifest'){task().run.manifestReadState='';showNodePopover(state.node);return;}
    if(el.dataset.deliverableSource){state.view==='run'?showNodePopover(el.dataset.deliverableSource):openDrawer(el.dataset.deliverableSource);return;}
    if(el.dataset.action==='commit-template-flow'){commitTemplateFlow();return;}
    if(el.dataset.action==='discard-template-flow'){closeModal();exitTemplateFlow();return;}
    if(state.templateEditor&&(['leave-template-flow','go-tasks','go-templates','requirements','tasks','toggle-ai','open-ai'].includes(el.dataset.action))){leaveTemplateFlow();return;}
    if(el.dataset.action==='add-deliverable'){node().deliverables??=[];node().deliverables.push({name:'',type:'报告',storage:'session',location:'',required:true});changed();openDrawer(state.node);return;}
    if(el.hasAttribute('data-remove-deliverable')){node().deliverables.splice(+el.dataset.removeDeliverable,1);changed();openDrawer(state.node);return;}
    if(el.dataset.taskMenu){openTaskMenu(el.dataset.taskMenu,el);return;}
    if(el.dataset.taskOp){await handleTaskOp(el.dataset.taskOp,el.dataset.taskFor);return;}
    if(el.dataset.tplMenu){openTemplateMenu(el.dataset.tplMenu,el);return;}
    if(el.dataset.tplView){state.tplMenu=null;$('#popoverHost').innerHTML='';openTemplateView(el.dataset.tplView);return;}
    if(el.dataset.tplEdit){state.tplMenu=null;$('#popoverHost').innerHTML='';openTemplateDialog({mode:'edit',id:el.dataset.tplEdit});return;}
    if(el.dataset.tplDelete){state.tplMenu=null;$('#popoverHost').innerHTML='';askDeleteTemplate(el.dataset.tplDelete);return;}
    if(el.dataset.tplCopy){state.tplMenu=null;$('#popoverHost').innerHTML='';openTemplateDialog({mode:'copy',id:el.dataset.tplCopy});return;}
    if(el.dataset.runDetail){const t=task();const r=sortedRuns(t).find(x=>x.id===el.dataset.runDetail);if(!r||!t)return;t.run=r;state.runDetail=r.id;state.view='run';state.node=null;state.scroll=[0,0];render();return;}
    if(el.dataset.task){captureCanvas();state.selected=el.dataset.task;state.node=null;state.scroll=[0,0];state.view='edit';state.runDetail=null;render();return;}
    if(el.dataset.view){captureCanvas();state.view=el.dataset.view;state.runDetail=null;state.node=null;state.scroll=[0,0];render();return;}
    if(el.dataset.node){state.view==='run'?showNodePopover(el.dataset.node):openDrawer(el.dataset.node);return;}
    if(el.dataset.insertFrom){captureCanvas();if(task()?.schedule.mode==='cron'){toast('演示：请切回手动执行后再添加节点');return;}addNodeModal(el.dataset.insertFrom,el.dataset.insertTo);return;}
    if(el.dataset.addKind){insertNode(el.dataset.addKind);return;}
    if(el.dataset.template){state.template=el.dataset.template;$$('[data-template]').forEach(x=>x.classList.toggle('selected',x===el));$('#sourcePicker').hidden=state.template!=='forward';$('#reverseModePicker').hidden=state.template!=='reverse';return;}
    if(el.dataset.requirement){state.requirement=el.dataset.requirement;render();return;}
    if(el.dataset.removeReviewer){node().reviewers.splice(+el.dataset.removeReviewer,1);changed();openDrawer(state.node);return;}
    const a=el.dataset.action;if(!a)return;
    if(a==='new')newTaskModal();
    else if(a==='theme'){document.documentElement.dataset.theme=document.documentElement.dataset.theme==='dark'?'light':'dark';}
    else if(a==='requirements'||a==='tasks'){state.page=a==='requirements'?'requirements':'tasks';render();}
    else if(a==='go-tasks'){state.page='tasks';state.menuTask=null;render();}
    else if(a==='go-templates'){state.page='templates';state.menuTask=null;$('#popoverHost').innerHTML='';render();}
    else if(a==='toggle-ai'){state.aiOpen=!state.aiOpen;render();$('#aiPrompt')?.focus();}
    else if(a==='open-ai'){state.aiOpen=true;render();$('#aiPrompt')?.focus();}
    else if(a==='close-ai'){state.aiOpen=false;render();}
    else if(a==='new-template'){openTemplateDialog({mode:'new'});}
    else if(a==='save-template'){saveTemplateDialog(el);}
    else if(a==='confirm-delete-template'){deleteTemplate(el.dataset.tplFor);}
    else if(a==='confirm-delete-task'){deleteTask(el.dataset.taskFor);}
    else if(a==='ai-send'){aiSend();}
    else if(a==='ai-cancel'){aiCancel();}
    else if(a==='ai-save'){aiSave();}
    else if(a==='back-run-list'){const t=task();state.view='run';state.runDetail=null;state.node=null;state.scroll=[0,0];const latest=latestRun(t);if(latest)t.run=latest;render();}
    else if(a==='close-modal')closeModal();
    else if(a==='create')createTask();
    else if(a==='demo-scan-resume'){if(scanBatchState==='interrupted'){scanBatchState='resumed';openDrawer('scan');toast('已切换同基线恢复演示；未运行真实任务');}}
    else if(a==='close-drawer')closeDrawer();
    else if(a==='delete-node')deleteNode();
    else if(a==='copy-id'){try{await navigator.clipboard.writeText(task().id);toast('任务编码已复制');}catch{openModal('任务编码',`<input class="field-input" aria-label="任务编码" readonly value="${esc(task().id)}">`,'<button data-action="close-modal">关闭</button>');$('#modal input').select();}}
    else if(a==='retry-save'){state.scenario='edit';persist();toast(state.save==='saved'?'草稿已保存':'保存失败，请检查浏览器存储');}
    else if(a==='retry-load'){state.scenario='edit';render();}
    else if(a==='run'||a==='rerun')runTask();
    else if(a==='continue-run')openRetryDialog('continue');
    else if(a==='stop'){task().run.status='cancelled';Object.keys(task().run.statuses).forEach(id=>{if(['running','pending','rework'].includes(task().run.statuses[id]))task().run.statuses[id]='cancelled';});persist();render();}
    else if(a==='zoom-in'||a==='zoom-out'||a==='fit'){captureCanvas();state.zoom=a==='fit'?Math.min(1,($('.graph-scroll').clientWidth-32)/layout((state.view==='run'?task().run.snapshot:task()).nodes,(state.view==='run'?task().run.snapshot:task()).edges).width):Math.max(.4,Math.min(1.5,state.zoom+(a==='zoom-in'?.1:-.1)));$('#zoomLabel').textContent=Math.round(state.zoom*100)+'%';renderGraph();}
    else if(a==='close-popover'){$('#popoverHost').innerHTML='';$(`[data-node="${state.node}"]`)?.focus({preventScroll:true});}
    else if(a==='session')openSession();
    else if(a==='retry-node-detail'){nodeDetailState='loading';showNodePopover(state.node);}
    else if(a==='back-session'){if(history.state?.cr143Session)history.back();else{state.page='tasks';render();}}
    else if(a==='show-requirement-source')openDrawer('start');
    else if(a==='fix-cli')openDrawer(task().nodes.find(n=>n.kind==='execution').id);
    else if(a==='add-reviewer'){node().reviewers.push({cli:'Codex',model:modelCatalog.Codex[0],prompt:'从指定角度复核结果。'});changed();openDrawer(state.node);}
    else if(a==='prompt-template'){openModal('提示词模板',`<p class="note">选择后会替换当前节点提示词，可以继续编辑。</p><div class="add-options" style="margin-top:14px"><button data-action="apply-prompt" data-prompt-kind="execute">执行任务 <small>目标、输入、约束与结果</small></button><button data-action="apply-prompt" data-prompt-kind="review">复核结果 <small>问题、依据与通过结论</small></button></div>`,'<button data-action="close-modal">保留当前内容</button>');}
    else if(a==='apply-prompt'){const n=node();n.prompt=el.dataset.promptKind==='review'?`复核目标：${n.title}。\n读取输入资料与本次结果，逐项核对要求。\n输出：通过或不通过，说明问题、依据和需要返回修改的位置。\n不修改被评审内容，不代替用户接纳业务结果。`:prompt(n.title);changed();closeModal();$('[data-field="prompt"]').value=n.prompt;}
    else if(a==='dispatch'){const r=requirements.find(x=>x.id===state.requirement);const t=makeTask('forward',r.name+' · 编排',r);tasks.unshift(t);state.selected=t.id;state.page='tasks';state.view='edit';state.node=null;state.scroll=[0,0];changed();render();toast('已根据当前需求生成流程 · 设计演示');}
    else if(a==='retry-node'||a==='resume-node')openRetryDialog(a==='retry-node'?'retry':'resume');
    else if(a==='retry-submit')submitRetryDialog();
    else if(a==='view-result'){const n=task().run.snapshot.nodes.find(x=>x.id===state.node);openModal('输出结果',`<h3>${esc(n.output)}</h3><p class="muted">来源节点：${esc(n.title)}</p><div class="prompt-preview" style="margin-top:15px">${esc(isSixStep(task())?reverseResult(n,task().run):isRefactor(task())?refactorResult(n,task().run):'本节点工作结果\n\n已完成范围内的资料整理，记录执行依据与未解决事项。\n\n此文件内容为设计演示，不对应真实CLI产物。')}</div>`,`<button data-action="close-modal">关闭</button>`);}
  });
  document.addEventListener('input',e=>{const el=e.target;
    if(el.dataset.templateField&&state.templateEditor){if(el.dataset.templateField!=='scope')state.templateEditor.flow[el.dataset.templateField]=el.value;else state.templateEditor.scope=el.value;changed();const name=$('.tpl-flow-name');if(name)name.textContent=task().name;const warning=$('#templateFlowGlobalWarning');if(warning)warning.hidden=state.templateEditor.scope!=='global';const badge=$('#templateFlowScopeBadge');if(badge){badge.textContent=state.templateEditor.scope==='global'?'全局':'项目';badge.className='tpl-scope-tag '+state.templateEditor.scope;}return;}
    if(el.dataset.deliverableField){const d=node()?.deliverables?.[+el.dataset.deliverableIndex];if(d){d[el.dataset.deliverableField]=el.type==='checkbox'?el.checked:el.value;changed();}return;}
    if(el.id==='searchTasks'){state.search=el.value;$$('.task-row').forEach(x=>x.hidden=!x.title.includes(el.value));}
    if(el.dataset.refactor==='maxReturns'){if(!/^[0-2]$/.test(el.value)){$('#nodeError').textContent='补证退回次数须为 0～2 的整数。';return;}const current=task();const gate=current.nodes.find(n=>n.id==='decision');gate.maxReturns=Number(el.value);current.edges.filter(e=>e.from==='decision'&&e.type==='return').forEach(e=>e.label=gate.maxReturns?'仅缺证 · 最多退回 '+gate.maxReturns+' 次':'仅缺证时隔离');changed();return;}
    if(el.dataset.taskField){task()[el.dataset.taskField]=el.value;const row=$(`[data-task="${task().id}"] .name`);if(el.dataset.taskField==='name'){if(row)row.textContent=el.value;fitTitleWidths();}changed();}
    if(el.dataset.reviewer!==undefined&&el.tagName==='TEXTAREA'){node().reviewers[+el.dataset.reviewer][el.dataset.reviewField]=el.value;changed();}
    if(el.dataset.field&&!['SELECT'].includes(el.tagName)){const n=node();if(!n)return;const k=el.dataset.field;n[k]=el.type==='number'?Number(el.value):el.value;if(isSixStep(task())&&k==='maxRounds'){const rounds=Math.max(1,Math.min(3,Number(el.value)||3));n[k]=rounds;el.value=rounds;const gate=n.kind==='decision'?n:null;if(gate){gate.maxRounds=rounds;gate.maxReturns=rounds-1;task().edges.filter(x=>x.from===gate.id).forEach(x=>x.label=x.type==='return'?`未通过且未满${rounds}轮 · 定向补充`:`全员通过／第${rounds}轮携问题继续`);}}changed();}
  });
  document.addEventListener('change',e=>{const el=e.target;
    if(el.id==='newTemplate'){const info=selectionInfo(el.value);state.template=el.value;$('#templateDescription').textContent=selectionDescription(el.value);$('#sourcePicker').hidden=info.track!=='forward';$('#reverseModePicker').hidden=info.track!=='reverse';return;}
    if(el.name==='aiScope'){state.aiScope=el.value;if(state.aiDraft){state.aiDraft=null;state.aiHistory.push({role:'agent',text:'保存范围已更改，刚才的预览已失效。请重新发送描述，核对新的预览后再确认保存。'});}render();return;}
    if(el.id==='newReverseMode'){state.reverseMode=el.value;return;}
    if(el.id==='reverseMode'){const start=task().nodes.find(n=>n.id==='start');start.config??={};if(el.value)start.config.reverseMode=el.value;else delete start.config.reverseMode;changed();openDrawer('start');return;}
    if(el.id==='augmentState'){augmentState=el.value;openDrawer('extract');return;}
    if(el.id==='scanBatchState'){scanBatchState=el.value;openDrawer('scan');return;}
    if(el.id==='sourceKind'){state.sourceKind=el.value;$('#sourcePicker').innerHTML=sourcePicker();return;}
    if(el.id==='runFixture'){takeSnapshot(el.value);persist();render();return;}
    if(el.name==='trigger'){task().schedule.mode=el.value;changed();openDrawer('start');return;}
    if(el.dataset.retryCli){const r=retryDraft?.rows.find(x=>x.nodeId===el.dataset.retryCli);if(r){r.cli=el.value;r.model=modelCatalog[r.cli][0];r.effort='';r.wasAvailable=true;openRetryDialog(retryDraft.kind);}return;}
    if(el.dataset.retryModel){const r=retryDraft?.rows.find(x=>x.nodeId===el.dataset.retryModel);if(r){r.model=el.value;r.effort='';r.wasAvailable=true;}return;}
    if(el.dataset.retryEffort){const r=retryDraft?.rows.find(x=>x.nodeId===el.dataset.retryEffort);if(r){r.effort=el.value;}return;}
    if(el.dataset.schedule){const k=el.dataset.schedule;task().schedule[k]=['interval','monthDay','timeout','queueLimit','parallelism'].includes(k)?Number(el.value):el.value;changed();if(k==='frequency')openDrawer('start');else {if(k==='overlap'&&$('#scheduleQueue'))$('#scheduleQueue').hidden=el.value!=='排队';updateSchedulePreview();}return;}
    if(el.dataset.scheduleMulti){task().schedule[el.dataset.scheduleMulti]=[...el.selectedOptions].map(x=>+x.value);changed();updateSchedulePreview();return;}
    if(el.dataset.weekday!==undefined){task().schedule.days=$$('[data-weekday]:checked').map(x=>+x.dataset.weekday);changed();updateSchedulePreview();return;}
    if(el.dataset.reviewer!==undefined){const r=node().reviewers[+el.dataset.reviewer];r[el.dataset.reviewField]=el.value;if(el.dataset.reviewField==='cli'){r.model=modelCatalog[r.cli][0];el.closest('.field-row').querySelector('[data-review-field="model"]').innerHTML=optionList(modelCatalog[r.cli],r.model);}if(+el.dataset.reviewer===0&&el.dataset.reviewField!=='prompt'){node().cli=r.cli;node().model=r.model;}changed();return;}
    if(el.id==='reverseReturnTargets'){const n=node(),ids=[...el.selectedOptions].map(x=>x.value);if(!ids.length){$('#nodeError').textContent='至少保留一个定向补充分类。';[...el.options].forEach(o=>o.selected=n.targetedReturns.includes(o.value));return;}n.targetedReturns=ids;n.reworkTargets=copy(ids);n.returnTo=ids[0];task().edges=task().edges.filter(x=>!(x.from===n.id&&x.type==='return'));ids.forEach(id=>task().edges.push({from:n.id,to:id,type:'return',label:`未满${n.maxRounds}轮 · 仅补${task().nodes.find(x=>x.id===id).title}`}));$('#nodeError').textContent='';changed();return;}
    if(el.id==='dependencies'){const candidates=task().edges.filter(x=>!(x.to===state.node&&x.type!=='return'));const ids=[...el.selectedOptions].map(x=>x.value);ids.forEach(id=>candidates.push({from:id,to:state.node,type:'normal'}));if(invalidCycle(candidates)){$('#dependencyError').textContent='该依赖会形成循环，请重新选择。';[...el.options].forEach(o=>o.selected=task().edges.some(x=>x.from===o.value&&x.to===state.node&&x.type!=='return'));return;}task().edges=candidates;$('#dependencyError').textContent='';changed();return;}
    if(el.dataset.field&&el.tagName==='SELECT'){const n=node(),k=el.dataset.field;if(k==='passTo'){const edges=task().edges.filter(x=>!(x.from===n.id&&x.type!=='return'));edges.push({from:n.id,to:el.value,type:'normal',label:'通过'});if(invalidCycle(edges)){$('#nodeError').textContent='通过路径不能形成循环，请选择后续节点。';el.value=task().edges.find(x=>x.from===n.id&&x.type!=='return')?.to;return;}task().edges=edges;}else{n[k]=el.value;if(k==='cli'){n.model=modelCatalog[n.cli][0];$('[data-field="model"]').innerHTML=optionList(modelCatalog[n.cli],n.model);}if(n.kind==='review'&&['cli','model'].includes(k))n.reviewers[0]={...n.reviewers[0],cli:n.cli,model:n.model};if(k==='returnTo'){if(isSixStep(task()))n.reworkTargets=[el.value];task().edges=task().edges.filter(x=>!(x.from===n.id&&x.type==='return'));task().edges.push({from:n.id,to:el.value,type:'return',label:'不通过 · 返回修改'});}}changed();}
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#modal').open){if(state.menuTask)closeTaskMenu();else if(state.tplMenu)closeTemplateMenu();else if($('.drawer'))closeDrawer();else $('#popoverHost').innerHTML='';}if(e.key==='Tab'&&$('.drawer')&&!$('#modal').open){const focusable=$$('button,input,select,textarea,summary', $('.drawer')).filter(x=>!x.disabled&&x.getClientRects().length);const first=focusable[0],last=focusable.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});
  window.addEventListener('popstate',()=>{state.page=history.state?.cr143Session?'session':'tasks';if(history.state?.node)state.node=history.state.node;render();if(state.page==='tasks'&&state.node&&state.view==='run')showNodePopover(state.node);});
  window.addEventListener('beforeunload',e=>{if(state.templateEditor?.dirty){e.preventDefault();e.returnValue='';return;}if(state.save==='saving')persist();});
  window.CR143=Object.freeze({version:'UI-CR143-v4+reverse-six-step-v4+scan-domain-windows-v2+augment-existing-v1+plan-pages-v1+mode-missing-state+refactor-assessment-v1',getState:()=>copy({tasks,state,scanBatchState,templates,builtinTemplates}),cron,previewTimes});
  render();
  if(['template-loading','template-load-error','template-no-permission','template-saving'].includes(scene)){
    if(scene==='template-saving'){
      openTemplateFlow('edit','builtin-refactor');
      $$('.template-flow-main button,.template-flow-main input,.template-flow-main select,.template-flow-main textarea').forEach(el=>el.disabled=true);
      $('[data-action="commit-template-flow"]').textContent='保存中…';
      $('#templateFlowStatus').textContent='正在保存完整流程，请勿离开…';
    }else{
      state.page='templates';render();
      $('.templates').innerHTML=`<div class="templates-head"><h1>模板流程</h1></div><p class="note" role="${scene==='template-load-error'?'alert':'status'}">${scene==='template-loading'?'正在读取模板流程…':scene==='template-load-error'?'模板流程读取失败，未创建空白草稿。':'无权管理此模板，不能保存或转存到其它范围。'}</p><button data-action="go-templates">返回模板管理</button>${scene==='template-load-error'?'<button data-action="go-templates">重试</button>':''}`;
    }
  }
  if(['template-edit','template-copy','template-result','template-result-empty','template-result-missing','template-save-error','template-recovered'].includes(scene)){
    openTemplateFlow(scene==='template-copy'?'copy':'edit','builtin-refactor');
    if(scene==='template-recovered'){
      state.templateEditor.dirty=true;
      task().description='已恢复当前应用会话中未保存的流程工作副本。';
      $('#templateFlowStatus').textContent='已恢复当前应用会话中的未保存草稿，请核对后显式保存。';
    }
    if(params.get('deliverableFixture')==='database')task().nodes.find(n=>n.id==='report').deliverables=[{name:'订单（orders）',type:'库内模型',storage:'database',location:'应用模型库 → 当前项目 → 订单（orders）',purpose:'final',required:true}];
    if(params.get('deliverableFixture')==='long')task().nodes.find(n=>n.id==='report').deliverables=Array.from({length:12},(_,i)=>({name:`分析报告 ${i+1}`,type:'报告',storage:'session',location:'本次运行 → 重构设计输入报告 → 输出结果 → '+('覆盖范围与设计约束/'.repeat(6))+(i+1),purpose:'final',required:true}));
    if(scene==='template-result-empty')task().nodes.forEach(n=>n.deliverables=[]);
    if(scene==='template-result-missing')task().nodes.find(n=>n.id==='report').deliverables[0].location='';
    if(scene.startsWith('template-result'))openDrawer('end');
  }
  if(scene==='run-result-generated'||scene==='run-result-missing'){
    const demo=makeTask('refactor-assessment','结果产物展示 · 合成演示');TemplateFlowDesign.seed(demo);
    const run=makeHistoryRun(demo,{id:'run-result-demo',status:'success',start:'2026-12-30T10:00:00+08:00',end:'2026-12-30T10:10:00+08:00'});
    const receiptState=params.get('receipt')||'generated';
    run.deliverableReceipts=scene==='run-result-generated'?{'report:0':{status:receiptState,location:receiptState==='generated'?'本次运行 → 重构设计输入报告 → 输出结果':'',reason:receiptState==='failed'?'报告生成失败，保留来源节点与声明。':receiptState==='not-applicable'?'本次无适用数据，宿主回执明确跳过。':receiptState==='missing'?'本次尝试未产出必需报告。':''}}:{};
    run.manifestReadState=params.get('manifestState')||'';
    demo.runs=[run];demo.run=run;tasks.unshift(demo);state.selected=demo.id;state.view='run';state.runDetail=run.id;state.page='tasks';render();$('[data-node="end"]')?.scrollIntoView({block:'center'});showNodePopover('end');
  }
  if(scene==='reverse-create'){newTaskModal();state.template='builtin-reverse';$('#newTemplate').value='builtin-reverse';$('#templateDescription').textContent=selectionDescription('builtin-reverse');$('#sourcePicker').hidden=true;$('#reverseModePicker').hidden=false;}
  if(scene==='ai-draft'){state.aiOpen=true;aiSend('把需求评审、实现、走查串成一条可复用的交付模板');}
  if(scene==='schedule')openDrawer('start');
  // 设计定位参数仅选择合成节点，不执行工具或读真实资料。
  const focusNode=({'reverse-augment':'start','reverse-mode-invalid':'start','reverse-augment-plan':'extract','reverse-scan-batches':'scan','reverse-extract-config':'extract','reverse-review-config':'requirements-review','reverse-shards-progress':'evidence-interaction','reverse-shards-partial':'evidence-interaction','reverse-shards-failed':'evidence-interaction','reverse-material-unreadable':'requirements-review','reverse-stale-revision':'requirements-review','reverse-resume':'evidence-interaction','reverse-both-round-3':'summary'})[scene]||params.get('node');if(focusNode&&task()?.nodes.some(n=>n.id===focusNode)){const target=$(`[data-node="${focusNode}"]`);target?.scrollIntoView?.({block:'center',inline:'center'});state.view==='run'?showNodePopover(focusNode):openDrawer(focusNode);}
  if(scene.startsWith('retry-'))showNodePopover(state.node);
  // CR-227：运行详情节点输出按需读取的加载态／失败态（合成演示，定位到成功运行的执行节点）。
  if(scene==='run-node-loading'||scene==='run-node-error'){
    const demoTask=task(),demoRun=demoTask?.runs?.find(r=>r.status==='success')||demoTask?.runs?.[0];
    if(demoRun){demoTask.run=demoRun;state.runDetail=demoRun.id;state.view='run';state.node=null;nodeDetailState=scene==='run-node-loading'?'loading':'error';render();showNodePopover('work');}
  }
})();
