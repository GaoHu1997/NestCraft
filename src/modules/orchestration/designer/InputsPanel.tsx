import { useState } from "react";
import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowNode, ProjectFile } from "../types";
import { projectFiles } from "../api";
import { getIO, layers, newInput, renameInput, resolve, setIO, type IOInput } from "./model";
import { Badge, Heading, ioLabels, TypeIcon } from "./visual";
import { InputEditor } from "./InputEditor";
import { DesignerDialog } from "./Dialog";

export interface ImportedFile { path: string; name: string; size: number }
export function InputsPanel({ node, definition, disabled, projectId, onChange, onSelect, onImportFile }: { node: FlowNode; definition: FlowDefinition; disabled?: boolean; projectId: string; onChange: (node: FlowNode) => void; onSelect: (id: string, tab?: "inputs" | "prompt" | "outputs", portId?: string) => void; onImportFile?: () => Promise<ImportedFile | null> }) {
  const io = getIO(node);
  const [editing, setEditing] = useState<IOInput | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [chosenFiles, setChosenFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<IOInput | null>(null);
  const localFiles = Array.isArray(node.config.inputFiles) ? node.config.inputFiles.filter((item): item is string => typeof item === "string") : [];
  const names = node.config.inputFileNames && typeof node.config.inputFileNames === "object" ? node.config.inputFileNames as Record<string, string> : {};
  const changeInputs = (inputs: IOInput[]) => onChange(setIO(node, { ...io, inputs }));
  const openFiles = async () => { setFilesOpen(true); setError(""); setChosenFiles([]); setLoading(true); try { setFiles(await projectFiles(projectId)); } catch (cause) { setError(String(cause)); } finally { setLoading(false); } };
  const importLocal = async () => { if (!onImportFile) return; setLoading(true); setError(""); try { const file = await onImportFile(); if (file) { onChange({ ...node, config: { ...node.config, inputFiles: [...new Set([...localFiles, file.path])], inputFileNames: { ...names, [file.path]: file.name } } }); setFilesOpen(false); } } catch (cause) { setError(String(cause)); } finally { setLoading(false); } };
  const applyFiles = () => { onChange({ ...node, config: { ...node.config, inputFiles: [...new Set([...localFiles, ...chosenFiles])] } }); setFilesOpen(false); };
  return <>
    <Heading action={<button type="button" className="add" disabled={disabled} onClick={() => setEditing(newInput("json", io.inputs.length))}><Icon name="plus" />添加输入</button>}>{node.type === "join" ? "汇聚输入" : "上游输入"}</Heading>
    {node.type === "join" && <p className="hint">等待已激活分支完成，未激活分支不参与等待与收集。</p>}
    {io.inputs.map(input => <article key={input.id} data-input-id={input.id} className="input-item"><div className="item-head"><TypeIcon kind={input.kind} /><b>{ioLabels[input.kind]}</b><Badge kind={input.required ? "neutral" : "soft"}>{input.required ? "必需" : "可选"}</Badge><span className="grow" /><button type="button" className="text-link" disabled={disabled} onClick={() => setEditing(structuredClone(input))} aria-label={`配置 ${input.alias}`}>配置 <Icon name="chevronRight" /></button></div><div className="item-main">{input.sources.map((source, index) => { const current = resolve(definition, source); return current ? <button type="button" key={index} className="source-link" onClick={() => onSelect(current.node.id, "outputs", current.port.id)}>{current.node.title}<Icon name="chevronRight" /><strong>{current.port.name}{current.field ? ` · ${current.field.name}` : ""}</strong></button> : <em key={index}>来源已失效，请重新绑定</em>; })}{input.kind === "memory" && <div className="layer-chips">{(input.layers ?? []).map(layer => <Badge key={layer} kind="memory">{layers.find(item => item.id === layer)?.title ?? layer}</Badge>)}<small>按需回读</small></div>}{input.aggregation !== "single" && <small>{input.aggregation === "collect" ? "收集已激活来源" : "按优先级取首个可用"} · {input.sources.length} 项</small>}<div className="alias-line"><code>{`{{${input.alias}}}`}</code><small>{input.required ? "缺失时阻塞" : "缺失时跳过"}</small><button type="button" className="icon danger" disabled={disabled} aria-label={`移除输入 ${input.alias}`} onClick={() => setConfirmRemove(input)}><Icon name="x" /></button></div></div></article>)}
    {!io.inputs.length && <p className="empty">{node.config.io ? "从已连接的上游选择数据、文档或记忆。" : "当前节点沿用原有上游交接。添加输入后可逐项绑定明确来源。"}</p>}
    <Heading>本地文件</Heading>{localFiles.map(path => <div className="file-line" key={path}><Icon name="fileText" /><span title={path}>{names[path] ?? path.split(/[\/]/).pop()}</span><button type="button" className="icon" aria-label={`移除文件 ${names[path] ?? path}`} disabled={disabled} onClick={() => { const nextNames = { ...names }; delete nextNames[path]; onChange({ ...node, config: { ...node.config, inputFiles: localFiles.filter(item => item !== path), inputFileNames: nextNames } }); }}><Icon name="x" /></button></div>)}
    <button type="button" className="drop-zone" disabled={disabled} onClick={() => void openFiles()}><Icon name="upload" />添加本地文件</button><p className="hint">支持本地 UTF-8 文本，每份最多 512 KB。保存后随运行冻结，模板不带入附件。</p>
    <details className="policy"><summary>读取范围与异常处理</summary><p>仅使用本次运行的授权来源。文档、记忆先读索引，有需要时回读原件。跨节点仅交接工作资料，长期记忆沿用原有授权和开关。</p><p>消费时固定上游尝试与产物版本。可选项缺失时记录跳过，读取失败、权限不足或原件不符时暂停核对。</p></details>
    {!!io.inputs.length && <button type="button" className="text-link" onClick={() => setPreview(true)}><Icon name="eye" />检查输入声明</button>}
    {editing && <InputEditor key={editing.id} input={editing} node={node} definition={definition} onClose={() => setEditing(null)} onApply={input => { const original = io.inputs.find(item => item.id === input.id); if (io.inputs.some(item => item.id !== input.id && item.alias === input.alias)) { setError("输入变量名已使用，请改为独立名称。"); return; } const renamed = original && original.alias !== input.alias ? renameInput(node, original.alias, input.alias) : node; onChange(setIO(renamed, { ...io, inputs: original ? io.inputs.map(item => item.id === input.id ? input : item) : [...io.inputs, input] })); setEditing(null); setError(""); }} />}
    {filesOpen && <DesignerDialog title="添加本地文件" onClose={() => { if (!loading) setFilesOpen(false); }} actions={<><button type="button" disabled={loading} onClick={() => setFilesOpen(false)}>取消</button><button type="button" className="primary" disabled={loading || !chosenFiles.length} onClick={applyFiles}>应用到草稿</button></>}>
      <p className="hint">从本机选择文本附件，或引用项目内文件。运行时按本次快照读取。</p><button type="button" className="drop-zone" disabled={loading || !onImportFile} onClick={() => void importLocal()}><Icon name="upload" />{loading ? "读取中…" : "选择本机文件"}</button><h4>项目文件</h4>{loading ? <p className="hint" role="status">正在读取项目文件…</p> : files.map(file => <label key={file.path} className="choice-row"><input type="checkbox" checked={chosenFiles.includes(file.path) || localFiles.includes(file.path)} disabled={localFiles.includes(file.path)} onChange={event => setChosenFiles(event.target.checked ? [...chosenFiles, file.path] : chosenFiles.filter(path => path !== file.path))} /><span title={file.path}>{file.name}</span></label>)}{!loading && !files.length && <p className="hint">没有可引用的文本资料。</p>}{error && <div className="error" role="alert">{error}</div>}
    </DesignerDialog>}
    {confirmRemove && <DesignerDialog title="移除输入绑定？" onClose={() => setConfirmRemove(null)} actions={<><button type="button" onClick={() => setConfirmRemove(null)}>取消</button><button type="button" className="danger-fill" onClick={() => { changeInputs(io.inputs.filter(item => item.id !== confirmRemove.id)); setConfirmRemove(null); }}>移除绑定</button></>}><p>将移除 {`{{${confirmRemove.alias}}}`}。来源文件与历史产物保留，提示词中尚未修复的变量会在保存校验时指出。</p></DesignerDialog>}
    {preview && <DesignerDialog title="输入声明检查" onClose={() => setPreview(false)}><p className="hint">此处检查配置来源。实际交付、版本和读取凭证在运行详情核对。</p>{io.inputs.map(input => <div className="receipt" key={input.id}><span>输入</span><b>{input.alias}</b><span>来源</span><b>{input.sources.map(source => resolve(definition, source)?.path ?? "失效来源").join("、")}</b><span>消费状态</span><b>尚未运行，尚无读取记录</b></div>)}</DesignerDialog>}
    {!filesOpen && error && <div className="error" role="alert">{error}</div>}
  </>;
}
