import { useMemo, useState } from "react";
import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowNode } from "../types";
import { layers, resolve, sources, type IOInput, type IOKind, type SourceRef } from "./model";
import { DesignerDialog } from "./Dialog";
import { Badge, Heading, ioLabels, TypeIcon } from "./visual";

const keyOf = (source: SourceRef) => [source.nodeId, source.portId, source.fieldId || ""].join("|");
export function InputEditor({ input, node, definition, onApply, onClose }: { input: IOInput; node: FlowNode; definition: FlowDefinition; onApply: (input: IOInput) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<IOInput>(() => structuredClone(input));
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const available = useMemo(() => sources(definition, node.id).filter(source => source.port.kind === draft.kind), [definition, node.id, draft.kind]);
  const choices = available.filter(source => `${source.node.title} ${source.port.name} ${source.path}`.toLowerCase().includes(search.toLowerCase()));
  const commonLayers = layers.filter(layer => draft.sources.length > 0 && draft.sources.every(source => resolve(definition, source)?.port.layers?.includes(layer.id)));
  const update = (change: Partial<IOInput>) => { setDraft(value => ({ ...value, ...change })); setError(""); };
  const toggle = (source: SourceRef, checked: boolean) => {
    const next = checked ? draft.aggregation === "single" ? [source] : [...draft.sources, source] : draft.sources.filter(item => keyOf(item) !== keyOf(source));
    update({ sources: next, expectedTypes: next.map(item => resolve(definition, item)?.type ?? ""), ...(draft.kind === "memory" ? { layers: (draft.layers ?? []).filter(layer => next.every(item => resolve(definition, item)?.port.layers?.includes(layer))) } : {}) });
  };
  const move = (index: number, delta: number) => { const next = [...draft.sources]; [next[index], next[index + delta]] = [next[index + delta], next[index]]; update({ sources: next, expectedTypes: next.map(item => resolve(definition, item)?.type ?? "") }); };
  const apply = () => {
    if (!/^[A-Za-z_]\w*$/.test(draft.alias)) return setError("输入变量名应以字母或下划线开头，只含字母、数字和下划线。");
    if (!draft.sources.length) return setError("请选择至少一个有效上游来源。");
    if (draft.aggregation === "single" && draft.sources.length !== 1) return setError("单一来源只能选择一项。");
    if (draft.sources.some(source => !available.some(candidate => keyOf(candidate.ref) === keyOf(source)))) return setError("存在失效或不属于可达上游的来源，请重新选择。");
    if (draft.kind === "memory" && !draft.layers?.length) return setError("至少选择一个各来源共同声明的记忆层；没有共同层时请分开配置输入。");
    onApply(draft);
  };
  return <DesignerDialog title="绑定上游输入" className="binding-dialog" onClose={onClose} actions={<><button type="button" onClick={onClose}>取消</button><button type="button" className="primary" onClick={apply}>应用到草稿</button></>}>
    <div className="fields"><label>输入变量名<input autoFocus aria-label="输入变量名" value={draft.alias} onChange={event => update({ alias: event.target.value })} /></label><label>输入类型<select aria-label="输入类型" value={draft.kind} onChange={event => update({ kind: event.target.value as IOKind, sources: [], expectedTypes: [], layers: [] })}>{Object.entries(ioLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label></div>
    <div className="fields"><label>来源规则<select aria-label="来源规则" value={draft.aggregation} onChange={event => update({ aggregation: event.target.value as IOInput["aggregation"] })}><option value="single">单一来源</option><option value="collect">收集已激活来源</option><option value="first">按顺序取首个可用</option></select></label><label className="check"><input type="checkbox" checked={draft.required} onChange={event => update({ required: event.target.checked })} />必需输入</label></div>
    <Heading action={<Badge>{available.length} 项</Badge>}>可达上游来源</Heading>
    <label className="search"><Icon name="search" /><input aria-label="搜索输入来源" placeholder="搜索节点、产物或字段" value={search} onChange={event => setSearch(event.target.value)} /></label>
    <div className="source-list scroll">{choices.map(candidate => { const checked = draft.sources.some(source => keyOf(source) === keyOf(candidate.ref)); return <button type="button" className="source-option" key={keyOf(candidate.ref)} aria-pressed={checked} onClick={() => toggle(candidate.ref, !checked)}><span className="source-check">{checked ? <Icon name="check" /> : ""}</span><TypeIcon kind={candidate.port.kind} /><span><b>{candidate.node.title} / {candidate.port.name}{candidate.field ? ` · ${candidate.field.name}` : ""}</b><small>{candidate.path} · {candidate.type}</small></span></button>; })}{!choices.length && <p className="empty">没有匹配的上游输出。先连接执行路径，并在上游声明对应产物。</p>}</div>
    {!!draft.sources.length && <><Heading>读取顺序</Heading>{draft.sources.map((source, index) => { const item = resolve(definition, source); return <div className="priority" key={keyOf(source)}><b>{index + 1}</b><span>{item?.path ?? "失效来源，请移除"}</span><button type="button" className="icon" aria-label={`上移来源 ${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><Icon name="arrowUp" /></button><button type="button" className="icon" aria-label={`下移来源 ${index + 1}`} disabled={index === draft.sources.length - 1} onClick={() => move(index, 1)}><Icon name="arrowDown" /></button><button type="button" className="icon danger" aria-label={`移除来源 ${index + 1}`} onClick={() => toggle(source, false)}><Icon name="x" /></button></div>; })}</>}
    {draft.kind === "memory" && <><Heading>读取的记忆层</Heading><div className="layer-grid">{commonLayers.map(layer => <label key={layer.id} className={`layer ${(draft.layers ?? []).includes(layer.id) ? "chosen" : ""}`}><input type="checkbox" checked={(draft.layers ?? []).includes(layer.id)} onChange={event => update({ layers: event.target.checked ? [...(draft.layers ?? []), layer.id] : (draft.layers ?? []).filter(id => id !== layer.id) })} /><span>{layer.title}<small>{layer.detail}</small></span></label>)}</div>{!commonLayers.length && <p className="hint">所选来源没有共同声明的记忆层，请分开配置输入。</p>}</>}
    <p className="hint">按声明顺序读取已激活来源，保留出处和版本。应用只修改草稿，保存流程后生效。</p>
    {error && <div className="error" role="alert">{error}</div>}
  </DesignerDialog>;
}
