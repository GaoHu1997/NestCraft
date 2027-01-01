/** UI-CR231-v1；新增合同显式启用，旧草稿不自动写入默认值。 */
export function CollaborationSettings({ config, onChange }: { config: Record<string, unknown>; onChange: (changes: Record<string, unknown>) => void }) {
  const value = config.collaboration && typeof config.collaboration === "object" ? config.collaboration as Record<string, unknown> : null;
  const patch = (changes: Record<string, unknown>) => onChange({ collaboration: { ...value, ...changes } });
  return <section className="orch-field cr231-settings" data-ui-version="UI-CR231-v1">
    <label className="orch-check"><input type="checkbox" checked={!!value} onChange={event => onChange({ collaboration: event.target.checked ? { version: 1, featureId: "", maxCalls: 64, autoRecovery: false, dynamic: false } : null })} />启用可靠协作 v1</label>
    <span className="orch-hint">仅新运行采用；历史运行保留原合同。</span>
    {value && <>
      <label htmlFor="cr231-feature">本次特性编号<input id="cr231-feature" value={String(value.featureId ?? "")} placeholder="FEAT-031" onChange={event => patch({ featureId: event.target.value })} /></label>
      <label htmlFor="cr231-calls">累计模型调用上限<input id="cr231-calls" type="number" min={1} max={4096} value={Number(value.maxCalls ?? 64)} onChange={event => patch({ maxCalls: Number(event.target.value) })} /></label>
      <label className="orch-check"><input type="checkbox" checked={value.autoRecovery === true} onChange={event => patch({ autoRecovery: event.target.checked })} />预先允许可证明安全的恢复</label>
      <span className="orch-hint">未知效果、撤权或旧进程未停仍阻塞。</span>
      <label className="orch-check"><input type="checkbox" checked={value.dynamic === true} onChange={event => patch({ dynamic: event.target.checked })} />允许协调节点提出后续计划</label>
      <span className="orch-hint">提案由宿主校验；批准前不派发。</span>
    </>}
  </section>;
}
