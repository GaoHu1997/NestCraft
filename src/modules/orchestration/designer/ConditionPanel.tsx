import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowEdge } from "../types";
import { conditionLabel, encodeCondition, parseCondition, resolve, sources, type ConditionSpec, type SourceRef } from "./model";
import { Heading } from "./visual";

const refKey = (ref: SourceRef | undefined) => ref ? [ref.nodeId, ref.portId, ref.fieldId ?? ""].join("|") : "";
export function ConditionPanel({ edge, definition, disabled, onChange, onSelect, onMoreSettings }: { edge: FlowEdge; definition: FlowDefinition; disabled?: boolean; onChange: (edge: FlowEdge) => void; onSelect: (id: string, tab?: "inputs" | "prompt" | "outputs", portId?: string) => void; onMoreSettings: (id: string) => void }) {
  const from = definition.nodes.find(node => node.id === edge.from);
  const to = definition.nodes.find(node => node.id === edge.to);
  if (!from || !to) return <p className="error">连线端点已失效，请删除连线后重新连接。</p>;
  const condition = parseCondition(edge);
  const isGateway = from.type === "branch" && from.config.mode !== "parallel";
  if (!isGateway) return <><div className="route"><b>{from.title}</b><Icon name="arrowRight" /><b>{to.title}</b></div><p className="hint">上游成功后启动下游。需要传递的资料在下游输入中选择，执行连线不会自动绑定所有正文。</p><button type="button" className="text-link" onClick={() => onSelect(to.id, "inputs")}>打开下游配置 <Icon name="arrowRight" /></button></>;
  if (!condition) return <><div className="route"><b>{from.title}</b><Icon name="arrowRight" /><b>{to.title}</b></div><Heading>{edge.kind === "return" ? "评审退回路径" : "现有条件路径"}</Heading><div className="formula"><code>{conditionLabel(definition, edge)}</code></div><p className="hint">此路径沿用已保存的判断与返工规则。修改来源、责任节点或退回次数后，保存整个流程才会生效。</p><button type="button" className="contract" onClick={() => onMoreSettings(from.id)}>设置判断和退回规则 <Icon name="chevronRight" /></button></>;
  const update = (change: Partial<ConditionSpec>) => onChange({ ...edge, condition: encodeCondition({ ...condition, ...change }) });
  const candidates = sources(definition, from.id).filter(item => item.field && ["string", "number", "boolean"].includes(item.type));
  const current = condition.source ? resolve(definition, condition.source) : null;
  const type = current?.type;
  const ops = type === "number" ? { eq: "等于", ne: "不等于", gte: "大于或等于" } : type === "string" ? { eq: "等于", ne: "不等于", contains: "包含" } : { eq: "等于", ne: "不等于" };
  const invalid = current && current.type !== condition.expectedType;
  const routes = definition.edges.filter(item => item.from === from.id && item.id !== edge.id);
  return <><div className="route">{edge.kind === "return" && <span className="return-mark">退回</span>}<b>{from.title}</b><Icon name="arrowRight" /><b>{to.title}</b></div>
    {edge.kind === "return"
      ? <p className="hint">这条退回线读取同一上游字段；未通过时回到目标责任节点，达到次数上限后沿非退回默认路径继续。默认路径不能设在退回线上。</p>
      : <><label className="check line-switch"><input type="checkbox" disabled={disabled} checked={condition.fallback === true} onChange={event => update({ fallback: event.target.checked })} />设为默认分支</label>{condition.fallback && <p className="hint">所有已配置条件均未命中时进入这条路径；来源缺失或读取异常会暂停判断。</p>}</>}
    {(!condition.fallback || edge.kind === "return") ? <>
    <label>上游 JSON 字段<select aria-label="条件字段" disabled={disabled} value={refKey(condition.source)} onChange={event => { const candidate = candidates.find(item => refKey(item.ref) === event.target.value); if (candidate) update({ source: candidate.ref, expectedType: candidate.type as ConditionSpec["expectedType"], value: candidate.type === "boolean" ? "false" : "", op: "eq" }); }}><option value="">选择上游标量字段</option>{condition.source && !candidates.some(item => refKey(item.ref) === refKey(condition.source)) && <option value={refKey(condition.source)}>来源已失效，请重新选择</option>}{candidates.map(item => <option key={refKey(item.ref)} value={refKey(item.ref)}>{item.node.title} / {item.port.alias}.{item.field!.name} · {item.type}</option>)}</select></label>
    {invalid && <button type="button" className="add" disabled={disabled} onClick={() => update({ expectedType: current.type as ConditionSpec["expectedType"], value: current.type === "boolean" ? "false" : "", op: "eq" })}>按新类型重设条件</button>}
    <div className="fields"><label>比较方式<select aria-label="比较方式" disabled={disabled} value={condition.op ?? "eq"} onChange={event => update({ op: event.target.value as ConditionSpec["op"] })}>{Object.entries(ops).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>条件值{type === "boolean" ? <select aria-label="条件值" disabled={disabled} value={condition.value ?? "false"} onChange={event => update({ value: event.target.value })}><option value="false">false</option><option value="true">true</option></select> : <input aria-label="条件值" disabled={disabled} value={condition.value ?? ""} onChange={event => update({ value: event.target.value })} />}</label></div>
    <h4>条件预览</h4><div className="formula"><code>{conditionLabel(definition, edge)}</code></div>{current && <button type="button" className="text-link" onClick={() => onSelect(current.node.id, "outputs", current.port.id)}><Icon name="code" />查看来源字段</button>}<p className="hint">字段缺失或类型变化时暂停判断。依据文档或记忆分流前，先让上游输出相应 JSON 字段。</p></> : null}
    <Heading>同一网关的其他路径</Heading>{routes.map(route => <button type="button" key={route.id} className="route-choice" onClick={() => onSelect(route.id)}><b>{definition.nodes.find(node => node.id === route.to)?.title ?? "失效节点"}</b><small>{conditionLabel(definition, route)}</small><Icon name="chevronRight" /></button>)}<p className="hint">按画布连线的声明顺序匹配第一条条件，默认路径作为兜底。</p>
  </>;
}
