/* UI-CR120-v1：只在当前设计资源中使用的确定性场景，不请求模型。 */
window.CR120 = (() => {
  const { esc, store, D } = UI;
  const base = { schemaVersion: 2, consistency: 'unknown', claimedFamily: 'openai', executionState: 'complete', attributionState: 'ranked', validSamples: 3,
    reference: { version: 'fp-20261201', modelCount: 78, sourceTier: 'C', collectedAt: '2026-12-01' }, reasonCodes: ['REJECTION_UNVALIDATED'],
    note: '仅库内排名，库外识别与身份归因尚未独立验证。', candidates: [{ name: 'gpt-6.2-sol', family: 'openai', rankScore: 2.18, probability: .83 }, { name: 'gpt-6.2-astra', family: 'openai', rankScore: 1.35, probability: .14 }] };
  const fixtures = {
    ranked: base,
    partial: { ...base, executionState: 'partial', validSamples: 2, note: '样本不足：2 / 3 条有效；仅展示部分排名，无校准概率。', reasonCodes: ['INSUFFICIENT_NUMBERS'], candidates: base.candidates.map(x => ({ ...x, probability: null })) },
    http: { ...base, executionState: 'failed', attributionState: 'unavailable', validSamples: 0, candidates: [], reasonCodes: ['UNSUPPORTED_PARAMETER'], note: '接口拒绝采样参数，未生成候选；请核对接口兼容性。' },
    empty: { ...base, executionState: 'failed', attributionState: 'unavailable', validSamples: 0, candidates: [], reasonCodes: ['EMPTY_VISIBLE_OUTPUT'], note: '接口没有返回可见数字，无法归因。' },
    baseline: { ...base, attributionState: 'unavailable', candidates: [], reasonCodes: ['ARTIFACT_MISMATCH'], note: '参考数据版本校验失败，已停止归因。' },
    ambiguous: { ...base, attributionState: 'ambiguous', note: '多条样本的首选候选不一致，无法接受身份归因。', reasonCodes: ['SAMPLE_DISAGREEMENT'] },
    cancelled: { ...base, executionState: 'cancelled', validSamples: 1, candidates: [], note: '指纹采样已停止；其余探针结果已保留。', reasonCodes: ['CANCELLED'] },
    legacy: { consistency: 'unknown', claimedFamily: 'openai', candidates: [], note: '历史旧版记录' }
  };
  function line(attr) {
    if (attr.schemaVersion !== 2) return '<p class="c95-result-text" aria-label="指纹归因"><b>指纹归因：</b>旧版未校准，仅保留历史结果；请重新检测。</p>';
    const top = attr.candidates?.[0], probability = top?.probability;
    const rest = (attr.candidates || []).slice(1,3).map((x,i) => `#${i+2} ${x.name}${x.probability != null ? ' '+(x.probability*100).toFixed(1)+'%' : ''}`).join('、');
    return `<p class="c95-result-text" aria-label="指纹归因"><b>指纹归因：</b>${top ? `库内首选 <span class="mono">${esc(top.name)}</span>${probability != null ? `（库内概率 ${(probability * 100).toFixed(1)}%）` : ''}；` : ''}${esc(attr.note)}${rest ? ` 其余库内候选 ${esc(rest)}。` : ''} <span class="caption">有效样本 ${attr.validSamples} / 3 · 参考 ${esc(attr.reference.version)} · 来源 ${esc(attr.reference.sourceTier)}（未独立核实）</span></p>`;
  }
  const param = new URLSearchParams(location.search).get('cr120');
  if (param) setTimeout(() => {
    const provider = D.settings.providers.find(p => p.enabled && p.models?.length);
    const p = store.probe || (store.probe = {});
    Object.assign(p, { providerId: provider?.id || '', modelId: provider?.models[0]?.id || '', phase: param === 'running' ? 'running' : 'done', done: param === 'running' ? 19 : 20, probes: Array.from({ length: param === 'running' ? 19 : 20 }, (_, i) => ({ status: i === 19 ? 'na' : 'pass', note: i === 19 ? '合成场景，仅用于设计评审' : '合成通过', ms: 80 })), result: param === 'running' ? null : { score: 100, grade: 'S', verdict: '真实', channel: '聚合中转', summary: '合成设计样例；不代表真实模型检测。', duration: '12.0s', attribution: fixtures[param] || base } });
    Screens.openSettings('probe');
    if (param === 'running') {
      const button = document.createElement('button'); button.className = 'btn sm'; button.textContent = '停止指纹采样';
      button.onclick = () => { button.disabled = true; button.textContent = '正在停止…'; setTimeout(() => { p.phase = 'done'; p.result = { score: 100, grade: 'S', verdict: '真实', channel: '聚合中转', duration: '12.0s', summary: '合成停止状态', attribution: fixtures.cancelled }; Screens.refreshSettings(); }, 250); };
      document.querySelector('.probe-pick')?.append(button);
    }
  }, 80);
  return { version: 'UI-CR120-v1.1', line, fixtures };
})();
