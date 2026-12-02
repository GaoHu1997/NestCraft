/* Independent, offline fixture renderer. No production imports, network, IPC,
 * storage or business writes. The CSS and page structure retain the frozen design. */
(() => {
  if (new URLSearchParams(location.search).get('projection') !== 'contract') return;
  const api = window.evidenceContractDesign;
  if (!api) throw Error('Contract design must be initialized before its fixture loader.');
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const label = value => ({ passed: '通过', failed: '失败', 'not-run': '未运行', unknown: '未知', started: '待决定', blocked: '阻塞', cancelled: '已取消', invalidated: '当前失效', 'not-delivered': '未发生', 'not-accepted': '未验收', 'not-released': '未发布' }[value] ?? value);
  const facts = rows => rows.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('');
  const badge = (text, tone = '') => `<span class="badge ${tone}">${esc(text)}</span>`;
  const button = (id, text, disabled = false, tone = '') => `<button id="${id}" class="${tone}" ${disabled ? 'disabled' : ''}>${esc(text)}</button>`;
  const date = value => { const d = new Date(value); if (!Number.isFinite(d.getTime())) throw Error('Invalid fixture date.'); return new Date(value - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const object = (value, name) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`Invalid ${name}.`); };
  const text = (value, name) => { if (typeof value !== 'string' || !value.length || value.length > 4096) throw Error(`Invalid ${name}.`); };
  const list = (value, name, max = 500) => { if (!Array.isArray(value) || value.length > max) throw Error(`Invalid ${name}.`); };
  const allowedStages = ['designGate', 'artifactDelivery', 'integratedReview'];
  let fixture, localDecision = {};
  function validate(value) {
    object(value, 'fixture');
    const keys = ['schema', 'provenance', 'snapshot', 'stage', 'selectedPlanHash', 'draft', 'newPreparation', 'expiry', 'modal'];
    if (Object.keys(value).some(k => !keys.includes(k)) || value.schema !== 'cr107-native-design-fixture-v1' || value.provenance !== 'isolated-synthetic-git-and-db-real-main-ipc') throw Error('Unsupported fixture schema or provenance.');
    if (JSON.stringify(value).length > 1048576) throw Error('Fixture exceeds the offline display budget.');
    if (!allowedStages.includes(value.stage) || typeof value.newPreparation !== 'boolean' || typeof value.expiry !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.expiry)) throw Error('Invalid fixture selection.');
    if (value.selectedPlanHash !== null) text(value.selectedPlanHash, 'selected plan');
    const s = value.snapshot; object(s, 'snapshot');
    for (const k of ['projectId', 'taskId', 'storyId', 'featureId']) text(s[k], `snapshot ${k}`);
    for (const k of ['packages', 'plans', 'blockers']) list(s[k], k);
    if (typeof s.canOperate !== 'boolean') throw Error('Invalid operation projection.');
    for (const p of s.packages) { object(p, 'package'); text(p.id, 'package id'); if (!Number.isSafeInteger(p.revision)) throw Error('Invalid package revision.'); list(p.blockers, 'package blockers'); }
    function prepared(p) {
      object(p, 'prepared plan'); text(p.planHash, 'plan hash'); object(p.immutablePlan, 'immutable plan');
      const plan = p.immutablePlan; object(plan.request, 'plan request'); object(plan.subject, 'plan subject'); object(plan.taskGuard, 'task guard');
      if (plan.request.projectId !== s.projectId || plan.request.taskId !== s.taskId || !allowedStages.includes(plan.request.stage)) throw Error('Plan does not belong to the fixture scope.');
      if (!Number.isFinite(plan.request.expiresAt)) throw Error('Invalid plan expiry.');
      for (const k of ['sources', 'sourceObligationManifest', 'checks']) list(plan[k], k);
      const ids = new Set();
      for (const o of plan.sourceObligationManifest) { object(o, 'obligation'); text(o.id, 'obligation id'); text(o.owner, 'obligation owner'); if (ids.has(o.id)) throw Error('Duplicate obligation.'); ids.add(o.id); }
      for (const c of plan.checks) { object(c, 'stage check'); for (const k of ['id', 'obligationId', 'methodRef', 'expectedRef']) text(c[k], `check ${k}`); const obligation = plan.sourceObligationManifest.find(o => o.id === c.obligationId); if (!obligation || obligation.owner !== s.storyId) throw Error('Stage check is outside the task obligation scope.'); }
      for (const source of plan.sources) { object(source, 'source'); text(source.relativeUri, 'source URI'); text(source.sourceHash, 'source hash'); text(source.byteHash, 'source byte hash'); if (!Number.isFinite(source.bytes)) throw Error('Invalid source byte count.'); }
    }
    for (const p of s.plans) {
      object(p, 'plan projection'); if (p.plan) prepared(p.plan); else text(p.planHash, 'historical plan hash');
      for (const k of ['runs', 'authorizations', 'blockers', 'importableProofs']) list(p[k], `plan ${k}`);
      for (const a of p.authorizations) { object(a, 'authorization'); text(a.id, 'authorization id'); text(a.decisionRef, 'decision reference'); if (typeof a.current !== 'boolean' || !Number.isFinite(a.expiresAt)) throw Error('Invalid authorization facts.'); }
      for (const r of p.runs) { object(r, 'run assessment'); object(r.run, 'run'); text(r.run.runId, 'run id'); text(r.run.state, 'run state'); if (!Number.isSafeInteger(r.run.revision)) throw Error('Invalid run revision.'); for (const k of ['blockers', 'stageChecks', 'sourceAcVerification']) list(r[k], `run ${k}`); }
      for (const proof of p.importableProofs) { object(proof, 'proof'); text(proof.stageCheckId, 'proof check'); if (typeof proof.available !== 'boolean') throw Error('Invalid proof availability.'); list(proof.originalEvidenceIds, 'original evidence'); list(proof.diagnostics, 'proof diagnostics'); }
    }
    if (value.draft !== null) prepared(value.draft);
    if (value.selectedPlanHash && !s.plans.some(p => (p.plan?.planHash ?? p.planHash) === value.selectedPlanHash)) throw Error('Selected history plan is absent.');
    if (value.modal !== null) {
      object(value.modal, 'modal');
      const keys = ['kind', 'checkId', 'sourceUri', 'sourceText', 'observation', 'reference', 'decision', 'outcome', 'finding', 'consent'];
      if (Object.keys(value.modal).some(k => !keys.includes(k)) || !['confirm', 'check', 'proof', 'source', 'revoke'].includes(value.modal.kind)) throw Error('Invalid fixture modal.');
      for (const [k, v] of Object.entries(value.modal)) if (k !== 'consent' && typeof v !== 'string') throw Error('Invalid modal field.');
      if ('consent' in value.modal && typeof value.modal.consent !== 'boolean') throw Error('Invalid modal consent.');
      const projection = value.newPreparation ? null : value.selectedPlanHash ? s.plans.find(p => hash(p) === value.selectedPlanHash) : s.plans.find(p => p.plan?.immutablePlan.request.stage === value.stage);
      const plan = (value.draft ?? projection?.plan)?.immutablePlan;
      if (['check', 'proof'].includes(value.modal.kind) && (!plan?.checks.some(c => c.id === value.modal.checkId) || (value.modal.kind === 'check' && value.stage !== 'designGate'))) throw Error('Modal check is outside the selected task plan.');
      if (value.modal.kind === 'confirm' && !value.draft) throw Error('Confirmation requires the original prepared draft.');
      if (value.modal.kind === 'source' && (!plan?.sources.some(s => s.relativeUri === value.modal.sourceUri) || typeof value.modal.sourceText !== 'string')) throw Error('Source modal requires explicit frozen URI and text.');
    }
  }
  const hash = p => p.plan?.planHash ?? p.planHash;
  function context() {
    const s = fixture.snapshot, projection = fixture.newPreparation ? null : fixture.selectedPlanHash ? s.plans.find(p => hash(p) === fixture.selectedPlanHash) : s.plans.find(p => p.plan?.immutablePlan.request.stage === fixture.stage);
    const prepared = fixture.draft ?? projection?.plan, plan = prepared?.immutablePlan, run = projection?.runs[0];
    const auth = projection?.authorizations.find(a => a.current && a.expiresAt > Date.now());
    const pkg = s.packages.find(p => p.current) ?? s.packages[0], checks = plan?.checks ?? [], obligations = plan?.sourceObligationManifest ?? [];
    const blockers = [...new Set([...(s.blockers ?? []), ...(projection?.blockers ?? []), ...(pkg?.blockers ?? []), ...(fixture.stage === 'integratedReview' ? [s.unsupportedStages?.integratedReview ?? 'INTEGRATED_BASELINE_UNAVAILABLE'] : [])])];
    const unknown = s.plans.some(p => p.runs.some(r => ['started', 'unknown'].includes(r.run.state)));
    const live = !!plan && (!!fixture.draft || !!projection?.currentInputs) && !blockers.length;
    return { s, projection, prepared, plan, run, auth, pkg, checks, obligations, blockers, unknown, live, canWrite: s.canOperate && live && !!auth && run?.run.state === 'started' };
  }
  function sourceList(c) {
    return (c.plan?.sources ?? []).map((source, i) => `<div class="source-item"><strong>${esc(source.relativeUri)}</strong><span>版本 ${esc(source.sourceHash)} · ${esc(source.bytes)} bytes</span><p>精确字节 ${esc(source.byteHash)}</p><div class="source-actions">${button('snapshot-raw-' + i, '读取冻结正文', !c.s.canOperate || !c.live || !c.auth)}</div></div>`).join('');
  }
  function rows(c, confirming = false) {
    return `<h3 class="ep-scope-title">本任务 · ${esc(c.s.storyId)} · ${c.checks.length} 项${confirming ? '本次授权' : '可签'}</h3>` + c.checks.map((check, i) => {
      const o = c.obligations.find(o => o.id === check.obligationId), fact = c.run?.stageChecks.find(f => f.id === check.id), behavior = c.run?.sourceAcVerification.find(f => f.sourceObligationId === check.obligationId);
      return `<div class="obligation" data-scope="task" data-obligation="${esc(check.obligationId)}"><div><strong>${esc(check.obligationId)}</strong><p>原方法 ${esc(o.behaviorMethodRef ?? '无')} · ${esc(o.applicability === 'required' ? '必需' : o.applicability ?? '必需')} · 阶段方法 ${esc(check.methodRef)}</p></div>${confirming ? badge('本次授权') : button('snapshot-review-' + i, fixture.stage === 'designGate' ? '审查本项' : '查看并导入原证明', fixture.stage === 'designGate' ? !c.canWrite : !c.s.canOperate)}<p class="source-outcome">阶段：${esc(localDecision[check.id] ?? label(fact?.outcome ?? 'not-run'))} · 原 AC：${esc(label(behavior?.outcome ?? 'not-run'))}</p></div>`;
    }).join('') + `<h3 class="ep-scope-title">工作包其他 Story · ${c.obligations.filter(o => o.owner !== c.s.storyId).length} 项 · 仅查看</h3>` + c.obligations.filter(o => o.owner !== c.s.storyId).map(o => `<div class="obligation" data-scope="package" data-obligation="${esc(o.id)}"><div><strong>${esc(o.id)} · ${esc(o.owner)}</strong><p>原方法 ${esc(o.behaviorMethodRef ?? '无')} · ${esc(o.applicability === 'required' ? '必需' : o.applicability)}${o.basisRef ? ' · 依据 ' + esc(o.basisRef) : ''}</p></div>${badge('仅查看')}<p class="source-outcome">不在本任务阶段决定范围，原行为状态未读取。</p></div>`).join('');
  }
  function openModal(c, modal) {
    const d = $('dialog'); if (d.open) d.close();
    const subject = (title, caption, content, footer) => { $('dialog-title').textContent = title; $('dialog-caption').textContent = caption; $('dialog-main').innerHTML = content; $('dialog-footer').innerHTML = footer ?? button('snapshot-close', '关闭'); $('snapshot-close')?.addEventListener('click', () => d.close()); d.showModal(); $('dialog-main').scrollTop = 0; };
    if (modal.kind === 'check') {
      const check = c.checks.find(check => check.id === modal.checkId); if (!check || fixture.stage !== 'designGate') throw Error('Manual fixture check is absent or not manually signable.');
      subject('逐项规格审查', `${check.obligationId} · ${check.methodRef}`, `<div class="review-subject"><strong>${esc(check.obligationId)}</strong><p>本阶段预期：${esc(check.expectedRef)}</p><p>当前输入：${esc(c.plan.inputBindingHash)}</p></div><label class="field">实际观察 / 对应证据<textarea id="snapshot-observation">${esc(modal.observation ?? '')}</textarea></label><label class="field">本项决定依据<textarea id="snapshot-reference">${esc(modal.reference ?? '')}</textarea></label><label class="field">本项决定<select id="snapshot-outcome"><option value="">待决定</option><option value="passed">通过</option><option value="failed">失败 / 阻断 Finding</option><option value="blocked">验证能力或来源不足，阻塞</option><option value="not-run">未执行</option><option value="unknown">未知</option></select></label><label class="field">开放 Finding<textarea id="snapshot-finding">${esc(modal.finding ?? '')}</textarea></label>`, button('snapshot-submit', '提交本项决定', true, 'primary'));
      $('snapshot-outcome').value = modal.outcome ?? '';
      const enable = () => { $('snapshot-submit').disabled = !c.canWrite || !$('snapshot-observation').value.trim() || !$('snapshot-reference').value.trim() || !$('snapshot-outcome').value || ($('snapshot-outcome').value === 'passed' && !!$('snapshot-finding').value.trim()) || ($('snapshot-outcome').value === 'blocked' && !$('snapshot-finding').value.trim()); };
      for (const id of ['snapshot-observation', 'snapshot-reference', 'snapshot-outcome', 'snapshot-finding']) $(id).oninput = enable;
      $('snapshot-submit').onclick = () => { localDecision[check.id] = label($('snapshot-outcome').value === 'blocked' ? 'not-run' : $('snapshot-outcome').value); fixture.modal = null; d.close(); render(); }; enable();
    } else if (modal.kind === 'confirm') {
      if (!fixture.draft) throw Error('Confirmation requires an independent prepared draft.');
      subject('确认独立阶段计划', '只针对当前任务精确范围，不继承实施授权', `<p class="notice">确认当前任务阶段、来源版本、完整工作包义务、当前任务可签方法与期限。其他 Story 仅查看；确认本身不会开始运行。</p><dl class="facts">${facts([['阶段 / 主体', fixture.stage], ['scope / plan', `${c.prepared.evidenceBindingHash} / ${c.prepared.planHash}`], ['权限', '证据命名空间写入；业务写入 false'], ['原任务 guard', `${c.s.taskId} · ${c.s.storyId} · fence ${c.plan.taskGuard.fence}`]])}</dl><h3>完整来源 · ${c.plan.sources.length} 个</h3><div class="source-list" tabindex="0">${sourceList(c)}</div><h3>工作包全集 · ${c.obligations.length} 项</h3><div class="review-subject" tabindex="0">${rows(c, true)}</div><label class="field">独立授权截止时间<input type="datetime-local" value="${esc(date(c.plan.request.expiresAt))}" readonly></label><label class="field">本次独立确认依据<textarea id="snapshot-confirm-reference">${esc(modal.decision ?? '')}</textarea></label><label class="check-label"><input id="snapshot-consent" type="checkbox" ${modal.consent ? 'checked' : ''}><span>我已核对当前阶段、${c.plan.sources.length} 个来源版本、整包 ${c.obligations.length} 项义务，并仅授权 ${esc(c.s.storyId)} 的 ${c.checks.length} 项精确阶段检查。</span></label>`, button('snapshot-confirm', '确认此独立计划', true, 'primary'));
      const enable = () => { $('snapshot-confirm').disabled = !c.s.canOperate || !c.live || !$('snapshot-consent').checked || !$('snapshot-confirm-reference').value.trim(); };
      $('snapshot-consent').onchange = enable; $('snapshot-confirm-reference').oninput = enable; $('snapshot-confirm').onclick = () => d.close(); enable();
    } else if (modal.kind === 'source') {
      if (!c.plan?.sources.some(s => s.relativeUri === modal.sourceUri) || typeof modal.sourceText !== 'string') throw Error('Explicit frozen source text and URI are required.');
      subject('查看冻结来源正文', modal.sourceUri, `<p class="notice">来源已按原授权、任务、当前输入和精确字节核对。正文作为安全文本呈现。</p><pre class="mono">${esc(modal.sourceText)}</pre>`);
    } else if (modal.kind === 'revoke') {
      subject('撤回独立阶段授权', c.auth?.id ?? c.projection?.authorizations[0]?.id ?? '原授权', `<p class="notice warn">撤回原授权后，旧计划不能继续提交。原运行、证明及历史保留；未知结果不重放。</p><label class="field">撤回原因<textarea id="snapshot-revoke-reference">${esc(modal.decision ?? '')}</textarea></label>`, button('snapshot-revoke', '确认撤回授权', true, 'danger'));
      const enable = () => { $('snapshot-revoke').disabled = !c.s.canOperate || !$('snapshot-revoke-reference').value.trim(); }; $('snapshot-revoke-reference').oninput = enable; $('snapshot-revoke').onclick = () => d.close(); enable();
    } else {
      const check = c.checks.find(check => check.id === modal.checkId); if (!check) throw Error('Original proof check is absent.');
      const proof = c.projection?.importableProofs.find(p => p.stageCheckId === check.id);
      subject('原受信证明 · 只读', `${check.obligationId} · ${check.methodRef}`, `<p class="notice">原证明来自已封存验证或主窗口受信评审。本窗口只导入其原 ID 与结果，不签署新的命令或视觉通过。</p><dl class="facts">${facts([['原方法', check.methodRef], ['原证明 ID', proof?.originalEvidenceIds.join('、') ?? '无'], ['原结果', label(proof?.outcome ?? 'not-run')], ['可导入', proof?.available ? '当前证明有效' : '缺少完整原证明']])}</dl>${proof?.diagnostics.length ? `<p class="notice warn">${esc(proof.diagnostics.join('；'))}</p>` : ''}`, button('snapshot-import', '导入当前受信证明', !c.canWrite || !proof?.available, 'primary'));
      $('snapshot-import').onclick = () => d.close();
    }
  }
  function render() {
    const c = context(), s = c.s, stage = fixture.stage;
    $('task-identity').textContent = `${s.featureId} · ${s.taskId} · ${s.storyId}`;
    $('stage-title').textContent = ({ designGate: '设计就绪审查', artifactDelivery: '产物验证', integratedReview: '集成审查' })[stage];
    $('stage-description').textContent = ({ designGate: '审查每项规格是否完整可验证，原行为 AC 另行验证。', artifactDelivery: '引用原执行者已封存候选，独立证据交给原交付门禁重新评估。', integratedReview: '需要真实集成记录、候选验证基线与消费快照。本阶段不执行合并。' })[stage];
    document.querySelectorAll('[data-stage]').forEach(b => b.toggleAttribute('aria-current', b.dataset.stage === stage));
    $('stage-status').textContent = c.run ? label(c.run.run.state) : fixture.draft ? '待确认' : c.auth ? '待审查' : '未准备'; $('stage-status').className = 'badge' + (c.run?.run.state === 'passed' ? ' ok' : '');
    document.querySelector('.ep-package').innerHTML = `<small>${esc(c.pkg?.id ?? '未选择工作包')}${c.pkg ? ' · 修订 ' + c.pkg.revision : ''}</small><strong>${esc(s.featureId)}</strong><p>整包 ${c.plan ? c.obligations.length + ' 项' : '尚未编译'}<br>本任务 ${esc(s.storyId)} · ${c.checks.length} 项可签，其余仅查看</p>`;
    $('notice').innerHTML = (fixture.newPreparation ? '<p class="notice">正在准备新的独立计划。选择当前有效工作包和新的截止时间，重新编译、核对并确认；原计划保留在历史中。未知请求或活动运行不得进入此流程。</p>' : '') + (!s.canOperate ? '<p class="notice warn">当前窗口只读，确认、提交和撤回不可用。</p>' : '') + (c.blockers.length ? `<p class="notice warn">${esc(c.blockers.join('；'))}</p>` : '') + `<div class="actions">${button('snapshot-refresh', '刷新只读状态')}</div>`;
    const artifact = c.plan?.subject.kind === 'sealedArtifactCandidate'; $('subject-badge').textContent = artifact ? '原封存候选' : '需求 / 设计快照';
    $('subject').innerHTML = facts(artifact ? [['候选清单', c.plan.subject.artifacts.manifestHash], ['执行者回执', c.plan.subject.workerReceiptHash], ['原交付绑定', c.plan.subject.deliveryBindingHash], ['消费基线', c.plan.subject.context.consumedBaseline ?? '无']] : [['快照身份', c.plan?.subject.snapshotHash ?? '尚未准备'], ['业务产物修订', '无'], ['执行者回执', '无'], ['消费基线', '无']]);
    $('source-count').textContent = (c.plan?.sources.length ?? 0) + ' 个来源'; $('source-list').innerHTML = sourceList(c);
    $('package-choice').innerHTML = s.packages.length ? s.packages.map(p => `<option value="${esc(p.id + '/' + p.revision)}">${esc(p.id)} · 修订 ${p.revision}${p.current ? '' : ' · 当前失效'}</option>`).join('') : '<option value="">尚无已确认工作包</option>';
    if (c.pkg) $('package-choice').value = c.pkg.id + '/' + c.pkg.revision;
    $('package-choice').disabled = !s.canOperate || !!c.plan; $('plan-expires').disabled = !s.canOperate || !!c.plan; $('plan-expires').value = c.plan ? date(c.plan.request.expiresAt) : fixture.expiry;
    $('auth-status').textContent = c.auth ? '独立授权有效' : '尚无当前授权';
    $('plan-facts').innerHTML = facts([['阶段计划', c.prepared?.planHash ?? '尚未准备'], ['确认范围', `${stage} · 本任务 ${c.checks.length} 项 · 整包 ${c.obligations.length} 项保留`], ['权限边界', `仅阶段证据命名空间 · 只授权 ${s.storyId} · 不写业务源码`], ['期限 / 用量', c.plan ? date(c.plan.request.expiresAt).replace('T', ' ') + ' · 用量未知' : '待单独确认 · 不继承开发授权']]);
    const renew = !!c.projection && !fixture.draft && !c.unknown && (!!c.run || !c.projection.currentInputs || (!c.auth && c.projection.authorizations.length));
    $('actions').innerHTML = button('snapshot-prepare', '准备阶段计划', !s.canOperate || !c.pkg?.current || !!c.blockers.length || c.unknown || !!c.plan) + button('snapshot-open-confirm', '核对并确认计划', !s.canOperate || !fixture.draft || !c.live, 'primary') + button('snapshot-start', stage === 'designGate' ? '开始逐项审查' : '开始复核原证明', !s.canOperate || !c.auth || !!fixture.draft || !c.live || !!c.run || c.unknown, 'primary') + button('snapshot-open-revoke', '撤回独立授权', !s.canOperate || !c.projection?.authorizations.length, 'danger') + (renew ? button('snapshot-new', '准备新的独立计划', !s.canOperate || !!s.blockers.length || !s.packages.some(p => p.current)) : '');
    const passed = c.run?.stageChecks.filter(check => check.outcome === 'passed').length ?? 0;
    $('coverage').textContent = `工作包 ${c.obligations.length} 项 · 本任务 ${c.checks.length} 项 · 已通过 ${passed}`;
    $('method-note').textContent = stage === 'designGate' ? '当前任务逐项审查规格、方法和预期；工作包其他 Story 保留完整清单但仅查看，原行为方法独立保留。' : '仅导入当前任务的原受信证明；其他 Story 只读，命令、人工、视觉和最终差异不在本窗口重新签署。';
    $('obligations').innerHTML = c.plan ? rows(c) : '<p class="muted">准备真实计划后读取完整义务；未读取的清单不被视为零项通过。</p>'; $('settle').disabled = !c.canWrite;
    $('outcome').innerHTML = facts([['本阶段结论', `${label(c.run?.stageConclusion ?? 'not-run')} · ${passed} / ${c.checks.length} 项`], ['原行为 AC', `${c.run?.sourceAcVerification.filter(check => check.outcome === 'passed').length ?? 0} / ${c.run?.sourceAcVerification.length ?? c.checks.length} 项 · ${stage === 'designGate' ? '未运行' : '原证据独立评估'}`], ['工作包全集', `${c.obligations.length} 项 · 其他 ${c.obligations.filter(o => o.owner !== s.storyId).length} 项只读`], ['技术交付', label(c.run?.technicalDeliveryStatus ?? 'not-delivered')], ['Story 验收 / 发布', `${label(c.run?.storyAcceptanceStatus ?? 'not-accepted')} / ${label(c.run?.releaseStatus ?? 'not-released')}`], ['用量', c.run?.usage == null ? '未知 · 本阶段未发起模型调用' : c.run.usage]]);
    $('history').innerHTML = s.plans.map((p, i) => `<li>${button('snapshot-history-' + i, hash(p) + ' · ' + (p.currentInputs ? '当前来源有效' : '当前失效'))}<p>${esc(p.blockers.join('；'))}</p>${p.authorizations.map(a => `<p>授权 ${esc(a.id)} · ${a.current ? '有效' : '已撤回、过期或失效'} · ${esc(a.decisionRef)}</p>`).join('')}${p.runs.map(r => `<p>${esc(r.run.runId)} · ${esc(label(r.run.state))} · 修订 ${r.run.revision} · ${esc(r.blockers.join('；'))}</p>`).join('')}${p.historyTruncated || p.authorizationHistoryTruncated ? '<p class="error">历史超出本次读取上限，截断已明确登记。</p>' : ''}</li>`).join('') || '<li>尚无阶段决定。历史保留原计划、来源、方法、授权和证明绑定。</li>';
    if (s.historyTruncated || s.packagesTruncated) $('history').insertAdjacentHTML('beforeend', '<li class="error">清单超出本次读取上限，未隐藏截断事实。</li>');
    $('snapshot-refresh').onclick = render; $('snapshot-open-confirm').onclick = () => openModal(c, { kind: 'confirm' }); $('snapshot-open-revoke').onclick = () => openModal(c, { kind: 'revoke' });
    $('snapshot-new')?.addEventListener('click', () => { fixture.newPreparation = true; fixture.draft = null; fixture.selectedPlanHash = null; render(); });
    for (let i = 0; i < c.checks.length; i++) $('snapshot-review-' + i)?.addEventListener('click', () => openModal(c, { kind: stage === 'designGate' ? 'check' : 'proof', checkId: c.checks[i].id }));
    for (let i = 0; i < s.plans.length; i++) $('snapshot-history-' + i).onclick = () => { fixture.selectedPlanHash = hash(s.plans[i]); fixture.newPreparation = false; fixture.draft = null; fixture.stage = s.plans[i].plan?.immutablePlan.request.stage ?? fixture.stage; render(); };
    for (let i = 0; i < (c.plan?.sources.length ?? 0); i++) $('snapshot-raw-' + i).onclick = () => { if (fixture.modal?.kind !== 'source' || fixture.modal.sourceUri !== c.plan.sources[i].relativeUri) throw Error('Explicit fixture source text has not been supplied.'); openModal(c, fixture.modal); };
    if (fixture.modal) openModal(c, fixture.modal);
  }
  api.loadSnapshot = value => {
    validate(value); const clone = structuredClone(value);
    const previous = fixture; fixture = clone; localDecision = {};
    try { if ($('dialog').open) $('dialog').close(); render(); }
    catch (error) { fixture = previous; throw error; }
    $('detail').scrollTop = 0;
    return { schema: 'cr107-native-design-fixture-v1', projectId: clone.snapshot.projectId, taskId: clone.snapshot.taskId, stage: clone.stage, source: clone.provenance, whole: context().obligations.length, task: context().checks.length };
  };
  api.snapshotFixtureVersion = 'cr107-native-design-fixture-v1';
})();
