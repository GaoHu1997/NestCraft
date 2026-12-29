/* UI-CR214-v1 · 仅提供编排设计样例，不读取工作树或发起执行。 */
window.RefactorAssessment = (() => {
  'use strict';
  const id = 'refactor-assessment';
  const title = '重构前重大问题分析';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const boundary = '只读授权范围内的当前代码和已有材料。仅在会话返回结果，不改源码、不写需求树、不执行项目脚本、重构或有副作用的操作。';
  const evidence = '逐项列出文件路径、符号与行号，沿可达触发链对照预期（注明依据）和实际行为，说明影响范围与严重后果；核对已有保护、恢复机制及反证。静态推演不冒充实测。';
  const scope = '只关注足以影响重构决策的重大问题。排除风格、命名、写法、一般重复和小优化。禁止为了凑数夸大或虚构问题。';
  const coverage = '分列已核范围、未核范围及原因；没有有效核查条件时标阻塞，不能以未核代替零发现。基线变化时作废受影响证据和结论，重新核对后才可引用。';

  function config(n) {
    const field = (label, control, help = '') => `<div class="field"><label>${label}</label>${control}${help ? `<small>${help}</small>` : ''}</div>`;
    const textArea = (key, value, label) => `<textarea data-field="${key}" aria-label="${label}">${esc(value)}</textarea>`;
    if (n.kind === 'start') return '<p class="note" role="status">手动运行 · 定时默认关闭。只读分析当前项目授权范围内的工作树，不改源码、不写需求、不执行重构。仅在本次会话中返回报告。</p><p class="note">运行前核对模板设置；草稿与历史运行相互独立。演示不读取真实代码。</p>';
    if (n.kind === 'end') return '<p class="note" role="status">交付分析报告和覆盖结论，不自动派发任务、执行重构或登记需求。流程结束不代表报告验收或重构设计已确认。</p>';
    if (n.kind === 'decision') return `<p class="note">仅可补的关键证据缺口退回补证并重新独立复核；最多两次，耗尽后隔离缺证项、保留已证实项继续。发现数量不作为通过条件。</p>${field('退回目标','<input readonly value="按根因合并与补证">')}${field('最多退回次数',`<input type="number" data-refactor="maxReturns" min="0" max="2" value="${n.maxReturns}" aria-label="最多退回次数">`,'仅控制定向补证，不包含第一次复核；0 表示缺证项直接隔离；不改变其他模板的返工上限。')}${field('证据不足时','<input readonly value="隔离缺证项；反证成立则排除；无有效核查则阻塞">')}${field('提示词',textArea('prompt',n.prompt,'提示词'))}<p class="note">流程判断证据是否足以支持结论，不等于用户验收。修订提示词不改变上限与路由。</p>`;
    const tools = n.kind === 'merge' ? '' : n.kind === 'review'
      ? `<details><summary>参与独立复核的角色</summary>${n.reviewers.map((r,i)=>`<div class="reviewer">${field(`复核角色 ${i+1} 的提示词`,`<textarea data-reviewer="${i}" data-review-field="prompt" aria-label="复核角色 ${i+1} 的提示词">${esc(r.prompt)}</textarea>`)}</div>`).join('')}<p class="note">保留独立核实证据的职责；角色配置不改变只读范围。历史模板的 CLI 与模型字段仍由通用编辑器管理。</p></details>` : '';
    return `${tools}${n.kind === 'review' ? '' : '<p class="note">只读边界固定，不可改成工作区写入。</p>'}${field('提示词',textArea('prompt',n.prompt,'提示词'),n.kind === 'review' ? '有证据才保留，多角色提示词可分别修改。' : '可修改工作指令，不扩大只读权限。')}${field('输入资料',textArea('input',n.input,'输入资料'))}${field('参考信息',textArea('reference',n.reference,'参考信息'))}${field('输出结果',`<input data-field="output" aria-label="输出结果" value="${esc(n.output)}">`,'仅作为会话结果名称，不自动写入工作树或需求树。')}`;
  }

  function create(task, makeNode) {
    function node(key, kind, name, input, instructions, output, reference = evidence) {
      const n = makeNode(key, kind, name);
      return {...n, input, reference, output, permission:'只读',
        prompt:[boundary, instructions, scope, reference, coverage, `返回：${output}。`].join('\n\n')};
    }
    const start = node('start', 'start', '开始', '当前项目及用户允许核查的目录、核心业务目标',
      '仅手动启动。核对项目与授权范围，不擅自扩大范围；若没有可读代码，说明阻塞原因。', '分析范围与排除项', '用户指定的范围和限制');
    const baseline = node('baseline', 'execution', '锁定当前代码与核心链路', '分析范围与排除项、当前工作树（含本地变更）',
      '记录项目、选定范围、当前版本与工作树变更指纹，覆盖已暂存和未暂存变更、授权范围内相关未跟踪源码。不能用提交版本代替工作树。为两条分支提供相同的基线标识与核查范围。\n按业务目标定位核心入口，追踪调用关系、状态归属、持久化或外部副作用，注明失败、重试与恢复路径、关键不变量和已有保护。',
      '工作树基线与核心链路清单', '入口注册、调用方、接口约定、既有测试与变更摘要');
    const design = node('design', 'execution', '重大设计问题分析', '工作树基线与核心链路清单、同一基线代码',
      '沿核心链路对照职责、依赖方向、状态所有权与事务边界。只保留能证明会造成跨模块不一致、无法可靠恢复或关键变更必须多处协同的结构性约束。\n给出受影响模块与具体变化场景，说明现有隔离为何不足、局部修补为何不能解决，以及必须改变和必须保留的边界。文件大或调用多本身不是证据。',
      '结构性根因候选、证据链与未核范围');
    const defects = node('defects', 'execution', '重大缺陷分析', '工作树基线与核心链路清单、同一基线代码',
      '从正常入口追踪到副作用及失败恢复，逐一检查边界输入、并发交错、重试、部分成功与中断恢复。给出可达前提和操作顺序，核对校验、幂等、回滚、补偿与现有测试是否足以阻止后果。\n只保留能导致核心流程失效、严重错算、数据丢失或损坏的具体缺陷。重大但局部可修复的缺陷只提出防回归约束，不推论需要整体重写。',
      '重大缺陷候选、触发路径与未核范围');
    const merge = node('merge', 'execution', '按根因合并与补证', '同一基线、两路分析结果或明确的失败／未核状态；退回时另附缺证项编号与缺口',
      '等待两路给出结果或明确的失败／未核状态。部分结果只在已核范围内出报告，失败分支不计零发现。按根因而非文件、现象或分支去重，保留各条触发链与影响，给每个根因稳定编号。区分结构性边界与重大局部缺陷，剔除轻微项和被保护机制否定的推测。\n退回时只对指定缺口回查同一基线，保留其余已复核结果。逐项说明新增依据、仍缺材料或排除原因，交独立复核。',
      '根因清单、原始证据索引、反证及待补证项');
    const review = node('review', 'review', '独立证据复核', '根因清单、原始证据索引、两路覆盖记录与同一基线代码',
      '不采信上游结论本身。独立回读原件，复原触发链，主动找可推翻结论的保护或替代路径。核对严重性、同根因归并、结构性与局部影响的分类。\n逐项判为已证实、排除或缺证，注明理由和精确缺口。仅缺证可请求定向补证；无有效范围则阻塞。按证据和覆盖作判断，不按发现数量投票。',
      '逐项复核结论、缺口及覆盖状态');
    review.reviewers[0].prompt = '只读独立追踪每条触发链，核对引用、预期依据、实际后果及已有保护，提出反证。';
    review.reviewers[1].prompt = '只读独立核查根因、影响范围、严重性与覆盖；反驳不必要的重构，标明未核范围。';
    const decision = node('decision', 'decision', '证据是否充分', '逐项复核结论、覆盖状态及已退回次数',
      '仅缺证项退回合并与补证，随后重新独立复核，最多退回 2 次。耗尽后隔离仍缺证项，保留已证实项继续报告。反证成立则排除，不因零发现退回；无有效核查则阻塞。',
      '可报告根因、隔离项、未核范围或定向补证指令', '只依据证据与覆盖状态，不按问题数量判定。');
    Object.assign(decision, {reviewNode:'review', returnTo:'merge', maxReturns:2});
    const report = node('report', 'execution', '重构设计输入报告', '复核后的根因、各条触发链、已核与未核范围、隔离项',
      '只将已证实根因列入正文。按严重影响、优先级与前置依赖排序，引用证据，说明优先级依据、必须改变的设计边界、必须保留的行为及可验收场景（给定条件、操作、预期结果，含失败恢复）。重大局部缺陷单列防回归约束，不作为整体重写理由。\n单列未核范围、隔离项、原因和补证建议。仅全部约定范围核完且无重大问题时报告零发现；部分覆盖只陈述已核结论。',
      '重构设计输入报告（会话内只读结果）');
    const end = node('end', 'end', '结束', '重构设计输入报告与覆盖状态',
      '交付报告及局限，不自动派发、不执行重构。结束不代表验收通过。', '分析结束状态与报告引用', '沿用报告覆盖结论，不扩大适用范围。');
    const nodes = [start, baseline, design, defects, merge, review, decision, report, end];
    const edge = (from, to, label = '', type = 'normal') => ({from:from.id, to:to.id, label, type});
    const edges = [edge(start,baseline), edge(baseline,design), edge(baseline,defects), edge(design,merge), edge(defects,merge),
      edge(merge,review), edge(review,decision), edge(decision,merge,'仅缺证 · 最多退回 2 次','return'),
      edge(decision,report,'证据充分或隔离后继续'), edge(report,end)];
    return {...task, template:id, templateRef:id, templateVersion:1, nodes, edges,
      description:'只读分析当前代码中的重大设计问题与重大缺陷，形成重构设计输入。'};
  }
  return Object.freeze({id, title, create, config});
})();
