import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import type { ModelCandidate, ModelRouteGroup, ModelRoutingStrategy, ModelRouteSpeed } from "@/api";
import { useToast } from "@/components/ui";
import { SettingsConfirm } from "./SettingsDialog";

const RULES: { id: ModelRoutingStrategy; label: string; help: string }[] = [
  { id: "order", label: "顺序", help: "每次从首个可用模型开始，失败后按顺序切换。" },
  { id: "rotate", label: "轮流", help: "每次请求轮到下一个可用模型，失败后继续顺延。" },
  { id: "speed", label: "速度（流速）", help: "近期成功输出 token/s 优先；未知流速通过自然请求采样。" },
];
const empty = (): ModelRouteGroup => ({ id: `route-${crypto.randomUUID()}`, name: "", enabled: true, strategy: "order", members: [] });
const identity = (m: {providerId: string; modelId: string}) => `${m.providerId}\0${m.modelId}`;
type AvailableModel = ModelCandidate & { valid: boolean };

export function SettingsModelRouting() {
  const toast = useToast();
  const [groups, setGroups] = useState<ModelRouteGroup[]>([]);
  const [models, setModels] = useState<AvailableModel[]>([]);
  const [speeds, setSpeeds] = useState<ModelRouteSpeed[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ModelRouteGroup | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<ModelRouteGroup | null>(null);
  const lock = useRef(false), sequence = useRef(0), alive = useRef(true);
  const load = useCallback(async () => {
    const serial = ++sequence.current; setLoading(true);
    try {
      const [config, candidates, providers, samples] = await Promise.all([api.modelRoutingList(), api.modelCandidates(), api.providerList(), api.modelRoutingSpeeds()]);
      if (!alive.current || serial !== sequence.current) return;
      const real = candidates.filter(c => c.providerId !== "__route_groups__");
      const next = providers.flatMap(p => p.models.filter(m => m.text && !m.imageGen).map(m => {
        const candidate = real.find(c => c.providerId === p.id && c.modelId === m.modelId);
        return { ...m, providerId: p.id, providerName: p.name, protocol: candidate?.protocol ?? p.protocol, modelRowId: m.id, valid: Boolean(candidate) };
      }));
      setGroups(config.groups); setModels(next); setSpeeds(samples);
    } catch (e) { if (alive.current && serial === sequence.current) setError(String(e)); }
    finally { if (alive.current && serial === sequence.current) setLoading(false); }
  }, []);
  useEffect(() => {
    alive.current = true; void load();
    const changed = () => { void load(); };
    window.addEventListener("app:settings-changed", changed);
    return () => { alive.current = false; sequence.current++; window.removeEventListener("app:settings-changed", changed); };
  }, [load]);
  const byIdentity = useMemo(() => new Map(models.map(m => [identity(m), m])), [models]);
  const speedByIdentity = useMemo(() => new Map(speeds.map(s => [identity(s), s])), [speeds]);
  const begin = (group?: ModelRouteGroup) => { if (lock.current) return; setError(""); setChoice(""); setDraft(group ? structuredClone(group) : empty()); };
  const update = (patch: Partial<ModelRouteGroup>) => { setError(""); setDraft(current => current ? { ...current, ...patch } : current); };
  const move = (index: number, offset: number) => {
    if (!draft || lock.current) return;
    const next = [...draft.members], target = index + offset;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]]; update({members: next});
  };
  const mutate = async (operation: () => Promise<api.ModelRouteConfig>, success: () => void) => {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { const config = await operation(); if (!alive.current) return; setGroups(config.groups); success(); }
    catch (e) { if (alive.current) setError(`操作失败，草稿已保留：${String(e)}`); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const save = () => {
    if (!draft || lock.current) return;
    const name = draft.name.trim();
    if (!name) return setError("请填写路由组名称");
    if (groups.some(g => g.id !== draft.id && g.name.trim().toLowerCase() === name.toLowerCase())) return setError("路由组名称不能重复");
    if (!draft.members.length) return setError("请至少添加一个模型");
    void mutate(() => api.modelRoutingSave({ ...draft, name }), () => { setDraft(null); toast("路由组已保存"); });
  };
  const editor = () => {
    if (!draft) return null;
    const available = models.filter(m => !draft.members.some(member => identity(member) === identity(m)));
    return <div className="routing-editor">
      <div className="routing-fields">
        <label className="routing-field"><span>组名称</span><input className="input" value={draft.name} maxLength={80} aria-label="路由组名称" disabled={busy} onChange={e => update({ name: e.target.value })} /></label>
        <label className="routing-field"><span>路由规则</span><select className="select" value={draft.strategy} aria-label="路由规则" disabled={busy} onChange={e => update({ strategy: e.target.value as ModelRoutingStrategy })}>{RULES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
      </div>
      <p className="routing-note">{RULES.find(r => r.id === draft.strategy)?.help}</p>
      <div className="routing-add"><select className="select" value={choice} aria-label="添加已配置模型" disabled={busy || !available.length} onChange={e => setChoice(e.target.value)}><option value="">选择模型管理中已配置的模型</option>{available.map(m => <option key={identity(m)} value={identity(m)} disabled={!m.valid}>{m.providerName} · {m.displayName}{m.valid ? "" : "（不可用）"}</option>)}</select><button type="button" className="btn" disabled={busy || !choice || draft.members.length >= 32} onClick={() => {
        const model = available.find(m => identity(m) === choice && m.valid);
        if (model) { update({members: [...draft.members, {providerId: model.providerId, modelId: model.modelId}]}); setChoice(""); }
      }}>添加模型</button></div>
      <div className="routing-members" role="list" aria-label="路由组成员">
        {draft.members.map((member, index) => {
          const model = byIdentity.get(identity(member)), speed = speedByIdentity.get(identity(member));
          const fresh = speed && Date.now() - speed.measuredAt < 600000;
          return <div className="routing-member" role="listitem" key={identity(member)}><span>{index + 1}</span><span className="routing-member-info"><b>{model ? `${model.providerName} · ${model.displayName}` : member.modelId}</b><small>{model?.valid ? fresh ? `流速 ${speed.tokensPerSecond.toFixed(1)} token/s` : "流速未知" : "已失效，请检查模型管理"}</small></span><span className="routing-member-actions"><button type="button" className="btn" aria-label={`上移模型 ${index + 1}`} disabled={busy || index === 0} onClick={() => move(index, -1)}>↑</button><button type="button" className="btn" aria-label={`下移模型 ${index + 1}`} disabled={busy || index === draft.members.length - 1} onClick={() => move(index, 1)}>↓</button><button type="button" className="btn" aria-label={`移除模型 ${index + 1}`} disabled={busy} onClick={() => update({members: draft.members.filter((_, i) => i !== index)})}>×</button></span></div>;
        })}
        {!draft.members.length && <div className="set-empty">尚未添加模型</div>}
      </div>
      {error && <p className="routing-error" role="alert">{error}</p>}
      <div className="routing-actions"><button type="button" className="btn" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>取消</button><button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? "保存中…" : "保存路由组"}</button></div>
    </div>;
  };
  return <div className="routing-page">
    <p className="routing-note">保留完整上下文，仅在尚未输出时自动切换；容量不足的模型会跳过。</p>
    {loading && <p className="routing-note" role="status">读取模型路由…</p>}
    {error && !draft && <div className="routing-error" role="alert">{error}<button type="button" className="btn sm" onClick={() => {setError(""); void load();}}>重试</button></div>}
    {!loading && !error && !groups.length && !draft && <div className="set-empty"><b>尚无路由组</b><p>把已配置的模型加入一个组，按规则自动选择。</p></div>}
    {groups.map(group => <section className="routing-card" key={group.id} aria-label={`路由组 ${group.name}`}><div className="routing-head"><button type="button" className="routing-title" disabled={busy} aria-label={`编辑路由组 ${group.name}`} onClick={() => begin(group)}><b>{group.name}</b><small>{RULES.find(r => r.id === group.strategy)?.label} · {group.members.length} 个模型</small></button><button type="button" className="switch" role="switch" aria-checked={group.enabled} aria-label={`启用路由组 ${group.name}`} disabled={busy} onClick={() => void mutate(() => api.modelRoutingSave({...group, enabled: !group.enabled}), () => { if (draft?.id === group.id) update({enabled: !group.enabled}); })} /><button type="button" className="set-icon-btn" aria-label={`删除路由组 ${group.name}`} disabled={busy} onClick={() => setRemove(group)}>×</button></div>{draft?.id === group.id && editor()}</section>)}
    {draft && !groups.some(g => g.id === draft.id) && <section className="routing-card"><div className="routing-head"><b>新建路由组</b></div>{editor()}</section>}
    <button type="button" className="link-btn" disabled={busy || loading || groups.length >= 64} onClick={() => begin()}>＋ 新增路由组</button>
    {remove && <SettingsConfirm title="删除路由组" message={`确认删除「${remove.name}」？已绑定会话将无法继续使用该组。`} busy={busy} onCancel={() => setRemove(null)} onOk={() => void mutate(() => api.modelRoutingDelete(remove.id), () => { if (draft?.id === remove.id) setDraft(null); setRemove(null); })} />}
  </div>;
}
