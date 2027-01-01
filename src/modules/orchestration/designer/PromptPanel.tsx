import { useRef, useState } from "react";
import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowNode, OrchestrationExecutor } from "../types";
import { defaultEffortForModel, defaultPermissionForExecutor, selectionState } from "../executors";
import { buildPromptSuggestion, getIO, portUsers } from "./model";
import { DesignerDialog } from "./Dialog";
import { Badge, Heading, purposes, TypeIcon } from "./visual";

export function PromptPanel({ node, definition, executors, disabled, onChange, onSelect, onMoreSettings }: { node: FlowNode; definition: FlowDefinition; executors: OrchestrationExecutor[]; disabled?: boolean; onChange: (node: FlowNode) => void; onSelect: (id: string, tab?: "inputs" | "prompt" | "outputs", portId?: string) => void; onMoreSettings: (id: string) => void }) {
  const prompt = String(node.config.prompt ?? "");
  const io = getIO(node);
  const text = useRef<HTMLTextAreaElement>(null);
  const [candidate, setCandidate] = useState<{ original: string; value: string } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const planner = node.config.coordinationRole === "planner";
  const config = definition.nodes.find(item => item.type === "start")?.config.collaboration as { dynamic?: boolean } | null | undefined;
  const execution = node.type === "exec" || node.type === "join" && node.config.mode === "model";
  const state = selectionState(executors, { cli: String(node.config.cli ?? ""), model: String(node.config.model ?? ""), providerId: String(node.config.providerId ?? ""), effort: String(node.config.effort ?? ""), permission: String(node.config.permission ?? "") });
  const patch = (change: Record<string, unknown>) => onChange({ ...node, config: { ...node.config, ...change } });
  const setRole = (checked: boolean) => {
    if (checked && io.outputs.length) return setConflict(true);
    if (checked && (!state.available || !["codex", "claude", "grok"].includes(state.executor?.id ?? ""))) return setError("请先选择已授权且可用的 CLI 执行器。");
    const next = { ...node.config }; if (checked) next.coordinationRole = "planner"; else delete next.coordinationRole;
    onChange({ ...node, config: next }); setError("");
  };
  const insert = (alias: string) => { const element = text.current; if (!element) return; element.setRangeText(`{{${alias}}}`, element.selectionStart, element.selectionEnd, "end"); const position = element.selectionStart; patch({ prompt: element.value }); requestAnimationFrame(() => { text.current?.focus(); text.current?.setSelectionRange(position, position); }); };
  return <>
    {node.type === "exec" && (config?.dynamic || planner) && <section className={`co-role ${planner ? "selected" : ""}`}><label className="co-rule"><input type="checkbox" aria-label="协调后续计划" checked={planner} disabled={disabled || !config?.dynamic && !planner} onChange={event => setRole(event.target.checked)} /><span><b>协调后续计划</b><small>{planner ? "只提交计划提案。批准前不派发新增步骤。" : "协调节点只返回提案，不产生业务文档或分流字段。"}</small></span></label></section>}
    <Heading action={<button type="button" className="add" disabled={disabled || !prompt.trim()} onClick={() => setCandidate({ original: prompt, value: buildPromptSuggestion(node, definition) })}><Icon name="sparkles" />一键优化</button>}>任务提示词</Heading>
    <textarea ref={text} className="fd-prompt scroll" aria-label="节点提示词" disabled={disabled} value={prompt} placeholder="描述任务目标和期望结果…" onChange={event => patch({ prompt: event.target.value })} />
    <div className="tokens">{io.inputs.map(input => <button type="button" key={input.id} disabled={disabled} onClick={() => insert(input.alias)} title="插入变量">{`{{${input.alias}}}`}</button>)}</div>
    <Heading>输出约定</Heading>{planner ? <button type="button" className="contract" onClick={() => onSelect(node.id, "outputs")}><TypeIcon kind="planner" /><span>后续计划提案</span><Badge kind="handoff">需人工批准</Badge><Icon name="chevronRight" /></button> : io.outputs.length ? io.outputs.map(port => <button type="button" className="contract" key={port.id} onClick={() => onSelect(node.id, "outputs", port.id)}><TypeIcon kind={port.kind} /><span>{port.name}</span><Badge kind={port.purpose}>{purposes[port.purpose]}</Badge><Icon name="chevronRight" /></button>) : <p className="hint">可在输出页声明产物。未声明时沿用现有任务输出协议。</p>}
    <Heading>执行设置</Heading>{execution ? <>
      <div className="fields"><label>执行器<select aria-label="执行器" value={String(node.config.cli ?? "")} disabled={disabled} onChange={event => patch({ cli: event.target.value })}><option value="">选择执行器</option>{state.staleCli && <option value={String(node.config.cli)}>已保存执行器：{String(node.config.cli)}（待核实）</option>}{executors.map(executor => <option value={executor.id} key={executor.id} disabled={!executor.available}>{executor.displayName}{!executor.available ? " · 不可用" : ""}</option>)}</select></label><label>思考等级<select aria-label="思考等级" value={String(node.config.effort ?? "")} disabled={disabled} onChange={event => patch({ effort: event.target.value })}><option value="">项目默认</option>{state.staleEffort && <option value={String(node.config.effort)}>{String(node.config.effort)}（待核实）</option>}{state.effortOptions.map(level => <option key={level} value={level}>{level}</option>)}</select></label></div>
      <label>模型<select aria-label="执行模型" value={`${String(node.config.providerId ?? "")}|${String(node.config.model ?? "")}`} disabled={disabled} onChange={event => { const next = state.modelOptions.find(model => `${model.providerId}|${model.modelId}` === event.target.value); if (next) patch({ providerId: next.providerId, model: next.modelId, effort: defaultEffortForModel(next) }); }}><option value="|">选择模型</option>{state.staleModel && <option value={`${String(node.config.providerId ?? "")}|${String(node.config.model ?? "")}`}>{String(node.config.model || "已保存模型")}（待核实）</option>}{state.modelOptions.map(model => <option key={`${model.providerId}|${model.modelId}`} value={`${model.providerId}|${model.modelId}`}>{model.displayName} · {model.providerName}</option>)}</select></label>
      {(state.staleCli || state.staleModel || state.staleEffort || !state.available) && <p className="hint">{state.reason || "已保存的执行组合需要重新核对，原值已保留。"}</p>}
    </> : <p className="hint">{node.type === "review" ? "评审成员、模型、轮次和通过规则在更多设置中配置。" : "此节点按本地规则执行，专业配置可在更多设置中修改。"}</p>}
    {error && <div className="error" role="alert">{error}</div>}
    {candidate && <DesignerDialog title="一键优化提示词" className="optimize-dialog" onClose={() => setCandidate(null)} actions={<><button type="button" onClick={() => setCandidate(null)}>保留原文</button><button type="button" className="primary" disabled={disabled || prompt !== candidate.original} onClick={() => { patch({ prompt: candidate.value }); setCandidate(null); }}>采纳到草稿</button></>}>
      <p className="hint">本地建议 · 根据当前输入和输出整理，可在采纳前编辑。保存流程后生效。</p><div className="compare"><section><h4>原文</h4><pre className="scroll">{candidate.original}</pre></section><section><h4>优化建议</h4><textarea aria-label="优化建议" className="scroll" value={candidate.value} onChange={event => setCandidate({ ...candidate, value: event.target.value })} /></section></div>{prompt !== candidate.original && <p className="error">原文已变化，请保留当前原文后重新生成建议。</p>}
    </DesignerDialog>}
    {conflict && <DesignerDialog title="已有业务输出，无法直接切换" onClose={() => setConflict(false)} actions={<><button type="button" onClick={() => setConflict(false)}>返回</button><button type="button" className="primary" onClick={() => { setConflict(false); onSelect(node.id, "outputs"); }}>查看输出与引用</button></>}>
      <p>「{node.title}」已有 {io.outputs.length} 项业务输出，共 {io.outputs.reduce((count, port) => count + portUsers(definition, node.id, port.id).length, 0)} 处引用。协调节点只能提交计划提案。</p><div className="co-impacts">{io.outputs.map(port => <div key={port.id}><TypeIcon kind={port.kind} /><b>{port.name}</b><small>{portUsers(definition, node.id, port.id).length} 处引用</small></div>)}</div><p className="hint">从左侧拖入一个新的 AI 执行节点，单独安排计划协调。已有输出和连线均已保留。</p>
    </DesignerDialog>}
  </>;
}
