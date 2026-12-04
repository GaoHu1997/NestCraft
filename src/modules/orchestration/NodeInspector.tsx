import { useEffect, useState, type ReactNode } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import { permissionOptions } from "@/modules/settings/cliCapabilities";
import { CronEditor } from "./CronEditor";
import { ReviewInspector } from "./ReviewInspector";
import { projectFiles } from "./api";
import { normalizePrompt, promptHash, type PromptCandidate } from "./prompt-normalize";
import type { FlowDefinition, FlowEdge, FlowNode, ProjectFile, ValidationIssue } from "./types";
import { isParallelBranch, nodeLabels, systemActions, usesExecutionCli } from "./types";
import { executionEfforts } from "./effort";

export function InputFiles({ projectId, value, onChange, disabled }: { projectId: string; value: unknown; onChange: (paths: string[]) => void; disabled: boolean }) {
  const [files, setFiles] = useState<ProjectFile[]>([]), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const paths = Array.isArray(value) ? value.filter((path): path is string => typeof path === "string") : [];
  const [source, setSource] = useState(paths.length ? "files" : "upstream");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const load = async () => { setLoading(true); setError(""); try { setFiles(await projectFiles(projectId)); } catch (e) { setError(String(e)); } finally { setLoading(false); } };
  useEffect(() => { let live = true; setLoading(true); setError(""); void projectFiles(projectId).then(list => { if (live) setFiles(list); }).catch(e => { if (live) setError(String(e)); }).finally(() => { if (live) setLoading(false); }); return () => { live = false; }; }, [projectId]);
  const renderDirectory = (prefix: string): ReactNode => {
    const entries = files.filter(file => file.path.startsWith(prefix));
    const directories = [...new Set(entries.map(file => file.path.slice(prefix.length)).filter(path => path.includes("/")).map(path => path.split("/")[0]))];
    return <>{directories.map(name => { const directory = `${prefix}${name}/`; return <details key={directory} open={!collapsed[directory]} onToggle={e => { const closed = !e.currentTarget.open; setCollapsed(previous => previous[directory] === closed ? previous : { ...previous, [directory]: closed }); }}><summary>{name}</summary><div className="orch-file-children">{renderDirectory(directory)}</div></details>; })}{entries.filter(file => !file.path.slice(prefix.length).includes("/")).map(file => <label className="orch-file-option" key={file.path} title={file.path}><input type="checkbox" disabled={disabled} checked={paths.includes(file.path)} onChange={e => onChange(e.target.checked ? [...paths, file.path] : paths.filter(path => path !== file.path))} /><span>{file.name}</span></label>)}</>;
  };
  return <div className="orch-field"><label htmlFor="orch-input-source">输入</label>
    <select id="orch-input-source" disabled={disabled} value={paths.length ? "files" : source} onChange={e => { setSource(e.target.value); if (e.target.value === "upstream") onChange([]); }}><option value="upstream">上游节点产物</option><option value="files">项目文件引用…</option></select>
    <span className="orch-hint">流程开始时固定全部引用文件的内容快照；原件后续修改不影响本次运行。</span>
    {(source === "files" || paths.length > 0) && <><div className="orch-file-list" role="group" aria-label="可引用项目文件">
      {loading ? <p className="orch-hint" role="status">读取项目文件…</p> : error ? <><p className="orch-error" role="alert">{error}</p><button className="orch-btn" type="button" onClick={() => void load()}>重试</button></> : !files.length ? <p className="orch-hint">没有可读取的文本资料。支持 Markdown、文本、JSON、CSV；原生 Office 转换未接入。</p> : renderDirectory("")}
    </div>
    {!loading && !error && paths.filter(path => !files.some(file => file.path === path)).map(path => <div className="orch-file-missing" key={path}><span>待核实引用：{path}</span><button className="orch-btn" disabled={disabled} onClick={() => onChange(paths.filter(item => item !== path))}>移除</button></div>)}
    <span className="orch-hint">来自本项目授权目录的实际文件；旧办公内存样例不属于磁盘文件。</span></>}
  </div>;
}

function Dependencies({ node, definition, disabled, onChange }: {
  node: FlowNode; definition: FlowDefinition; disabled: boolean;
  onChange?: (nodeId: string, upstreamIds: string[]) => void;
}) {
  if (!onChange || node.type === "start") return null;
  const incoming = definition.edges.filter(edge => edge.to === node.id).map(edge => edge.from);
  const options = definition.nodes.filter(item => item.id !== node.id);
  return <div className="orch-field">
    <label htmlFor="orch-depends">前置节点（可多选）</label>
    <select id="orch-depends" multiple size={Math.min(6, Math.max(2, options.length))} disabled={disabled}
      value={incoming} onChange={event => onChange(node.id, Array.from(event.currentTarget.selectedOptions, option => option.value))}>
      {options.map(item => <option key={item.id} value={item.id}>{nodeLabels[item.type]} · {item.title}</option>)}
    </select>
    <span className="orch-hint">合并节点等待全部前置完成；修改前置会使已确认计划失效。分支条件仍在出边设置。</span>
  </div>;
}

export function NodeInspector({ projectId, node, edge, definition, onChange, onEdgeChange, onDependenciesChange, disabled, models, clis, reviewClis, issues, normalizeOnOpen = false }: {
  projectId: string; scope: "code" | "work"; node: FlowNode | null; edge: FlowEdge | null; definition: FlowDefinition;
  onChange: (node: FlowNode) => void; onEdgeChange: (edge: FlowEdge) => void; onDependenciesChange?: (nodeId: string, upstreamIds: string[]) => void; disabled: boolean;
  models: ModelCandidate[]; clis: SdkState[]; reviewClis: string[]; issues: ValidationIssue[];
  normalizeOnOpen?: boolean;
}) {
  const [promptCandidates, setPromptCandidates] = useState<Record<string, PromptCandidate>>({});
  const [promptUndo, setPromptUndo] = useState<Record<string, string>>({});
  const [candidateOpen, setCandidateOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!normalizeOnOpen || !node || disabled) return;
    setPromptCandidates({ [node.id]: normalizePrompt(String(node.config.prompt ?? ""), node.title) });
    setCandidateOpen(node.id);
  }, [normalizeOnOpen, node?.id, disabled]);
  if (edge) return <div className="orch-inspector-body"><h3>连线属性</h3><p className="orch-sub">{definition.nodes.find(node => node.id === edge.from)?.title} → {definition.nodes.find(node => node.id === edge.to)?.title}</p>
    {definition.nodes.find(node => node.id === edge.from)?.type === "branch" ? <div className="orch-field"><label htmlFor="orch-edge-branch">选择条件</label><select id="orch-edge-branch" value={edge.condition ?? ""} disabled={disabled} onChange={e => onEdgeChange({ ...edge, condition: e.target.value || null })}><option value="">请选择</option><option value="true">条件成立</option><option value="false">否则</option></select></div> : <div className="orch-note">上游成功后激活此连线；实际执行仍等待全部激活入边。</div>}
    {issues.filter(issue => issue.focus === edge.id).map((issue, index) => <p className="orch-error" key={`${issue.code}:${index}`}>{issue.message}</p>)}
  </div>;
  if (!node) return <div className="orch-empty"><b>选择节点或连线</b><p>查看并编辑触发方式、任务配置和连接条件。</p></div>;
  const config = node.config, patch = (changes: Record<string, unknown>) => onChange({ ...node, config: { ...config, ...changes } });
  const cli = String(config.cli ?? ""), installed = clis.find(item => item.id === cli && item.enabled && item.installState === "installed");
  const candidates = models.filter(model => model.protocol === (cli === "claude" ? "anthropic" : "openai"));
  const modelKey = JSON.stringify([config.providerId ?? "", config.model ?? ""]);
  const selectedModel = candidates.find(model => model.providerId === config.providerId && model.modelId === config.model);
  const effort = String(config.effort ?? ""), effortOptions = executionEfforts(cli, selectedModel);
  const staleEffort = Boolean(effort && !effortOptions.includes(effort));
  return <div className="orch-inspector-body">
    <h3>基本信息</h3>
    <div className="orch-field"><label htmlFor="orch-node-title">节点名称</label><input id="orch-node-title" value={node.title} disabled={disabled} onChange={e => onChange({ ...node, title: e.target.value })} maxLength={100} />{!node.title.trim() && <span className="orch-error">请输入节点名称。</span>}</div>
    <div className="orch-field"><label htmlFor="orch-node-description">节点说明</label><textarea id="orch-node-description" value={String(config.description ?? "")} disabled={disabled} onChange={event => patch({ description: event.target.value })} rows={2} /><span className="orch-hint">只用于画布摘要和审核；不会替代提示词或执行配置。</span></div>
    {issues.filter(issue => issue.focus === node.id).map((issue, index) => <p className="orch-error" role="alert" key={`${issue.code}:${index}`}>{issue.message}</p>)}
    {node.type === "start" && <CronEditor value={config} onChange={value => onChange({ ...node, config: value })} disabled={disabled} />}
    {node.type === "join" && <div className="orch-field"><label htmlFor="orch-join-mode">汇聚方式</label><select id="orch-join-mode" value={String(config.mode ?? "local")} disabled={disabled} onChange={event => patch({ mode: event.target.value })}><option value="local">本地规则汇总</option><option value="model">模型汇总</option></select><span className="orch-hint">等待全部被激活上游完成。本地汇聚保留全部结果；模型汇总按下方 CLI 与提示词执行。</span></div>}
    {usesExecutionCli(node) && <fieldset className="orch-fields" disabled={disabled}>
      <h3>{node.type === "join" ? "汇总配置" : "执行配置"}</h3>
      <div className="orch-fields-row orch-executor-fields">
      <div className="orch-field"><label htmlFor="orch-cli">CLI</label><select id="orch-cli" value={cli} onChange={e => { const nextCli = e.target.value, next = models.find(model => model.protocol === (nextCli === "claude" ? "anthropic" : "openai")); patch({ cli: nextCli, providerId: next?.providerId ?? "", model: next?.modelId ?? "", effort: "", permission: nextCli === "grok" ? "default" : "plan" }); }}><option value="">请选择 CLI</option>{["claude", "codex", "grok"].map(id => { const sdk = clis.find(item => item.id === id); return <option key={id} value={id} disabled={!sdk?.enabled || sdk.installState !== "installed"}>{id}{!sdk?.enabled || sdk.installState !== "installed" ? "（未安装或未启用）" : ""}</option>; })}</select>{!installed && <span className="orch-error">CLI 未安装或未启用，请到设置 → SDK 与 CLI 修复。</span>}</div>
      <div className="orch-field"><label htmlFor="orch-model">模型</label><select id="orch-model" value={modelKey} onChange={e => { const [providerId, model] = JSON.parse(e.target.value) as [string, string]; patch({ providerId, model, effort: "" }); }}>
        {!selectedModel && <option value={modelKey}>{config.model ? `${String(config.model)}（不可用）` : "请选择模型"}</option>}{candidates.map(model => <option key={`${model.providerId}:${model.modelRowId}`} value={JSON.stringify([model.providerId, model.modelId])}>{model.providerName} / {model.displayName || model.modelId}</option>)}
      </select>{!selectedModel && <span className="orch-error">请选择已配置、协议适用的供应商模型。</span>}</div>
      </div>
      <div className="orch-field"><label htmlFor="orch-effort">思考等级</label><select id="orch-effort" value={effort} aria-invalid={staleEffort} onChange={event => patch({ effort: event.target.value })}>
        {staleEffort && <option value={effort} disabled>{effort}（已失效）</option>}
        <option value="">不指定（由 CLI 决定）</option>{effortOptions.map(level => <option key={level} value={level}>{level}</option>)}
      </select>{staleEffort ? <span className="orch-error">当前模型不支持此档位，请重新选择。</span> : !effortOptions.length && <span className="orch-hint">所选模型没有可配置档位。</span>}</div>
      <p className="orch-hint">上下文由所选 CLI 管理。上游产物按引用交接，CLI 按需读取。</p>
      <div className="orch-field">
        <div className="orch-prompt-label"><label htmlFor="orch-prompt">提示词</label><button type="button" className="orch-normalize-btn" disabled={disabled} onClick={() => { const candidate = normalizePrompt(String(config.prompt ?? ""), node.title); setPromptCandidates(old => ({ ...old, [node.id]: candidate })); setCandidateOpen(node.id); }}>{String(config.prompt ?? "").trim() ? "规范提示词" : "生成提示词"}</button></div>
        <textarea id="orch-prompt" value={String(config.prompt ?? "")} onChange={e => patch({ prompt: e.target.value })} rows={5} />
        {!String(config.prompt ?? "").trim() && <span className="orch-error">请填写此节点需要完成的工作。</span>}
        <span className="orch-hint">规范为本地确定性整理，不调用模型；采用前不改原稿。</span>
        {promptUndo[node.id] !== undefined && <button type="button" className="orch-btn ghost orch-prompt-undo" onClick={() => { patch({ prompt: promptUndo[node.id] }); setPromptUndo(old => { const next = { ...old }; delete next[node.id]; return next; }); setCandidateOpen(null); setPromptCandidates(old => { const next = { ...old }; delete next[node.id]; return next; }); }}>撤销本次规范</button>}
        {candidateOpen === node.id && promptCandidates[node.id] && (() => {
          const candidate = promptCandidates[node.id];
          const stale = promptHash(String(config.prompt ?? "")) !== candidate.originalHash;
          return <div className="orch-prompt-review" role="region" aria-label="提示词候选对照">
            <div className="orch-prompt-review-head"><b>提示词候选</b><span>本地规范 · 未调用模型 · 原稿逐字保留</span></div>
            <div className="orch-prompt-panes">
              <div className="orch-prompt-pane"><span>原稿</span><p>{candidate.original}</p></div>
              <div className="orch-prompt-pane"><span>候选</span><p>{candidate.normalized}</p></div>
            </div>
            {stale && <p className="orch-error">原稿已变化，此候选已过期；请重新规范，不能覆盖当前提示词。</p>}
            <div className="orch-prompt-actions">
              <button type="button" className="orch-btn primary" disabled={disabled || stale} onClick={() => { const before = String(config.prompt ?? ""); patch({ prompt: candidate.normalized }); setPromptUndo(old => ({ ...old, [node.id]: before })); setCandidateOpen(null); }}>采用候选</button>
              <button type="button" className="orch-btn" onClick={() => setCandidateOpen(null)}>保留原稿</button>
              <button type="button" className="orch-btn ghost" disabled={disabled || stale} onClick={() => { const next = normalizePrompt(String(config.prompt ?? ""), node.title); setPromptCandidates(old => ({ ...old, [node.id]: next })); }}>再整理一次</button>
            </div>
          </div>;
        })()}
      </div>
      <details className="orch-execution-advanced"><summary>流程设置（高级）</summary>
      <div className="orch-field"><label htmlFor="orch-node-rationale">AI 选择理由</label><textarea id="orch-node-rationale" value={String(config.rationale ?? "")} onChange={event => patch({ rationale: event.target.value })} rows={2} /></div>
      <InputFiles key={node.id} projectId={projectId} value={config.inputFiles} onChange={paths => patch({ inputFiles: paths })} disabled={disabled} />
      <div className="orch-field"><label htmlFor="orch-permission">权限挡位</label><select id="orch-permission" value={String(config.permission ?? "plan")} onChange={e => patch({ permission: e.target.value })}>{([{ id: "plan", name: "计划 · 只读" }, { id: "default", name: "默认" }, { id: "agent", name: "代理 · 可编辑" }, { id: "auto", name: "自动审核" }, { id: "full", name: "完全访问" }]).map(option => <option key={option.id} value={option.id} disabled={!permissionOptions(cli).some(supported => supported.id === option.id && supported.enabled)}>{option.name}</option>)}</select><span className="orch-hint">沿用所选 CLI 支持的权限挡位，未支持的挡位不可选。</span></div>
      <div className="orch-fields-row"><div className="orch-field"><label htmlFor="orch-timeout">超时（分）</label><input id="orch-timeout" type="number" min={1 / 60} max={1440} step="any" value={Number(config.timeoutSec ?? 1800) / 60} onChange={e => patch({ timeoutSec: Math.round(Number(e.target.value) * 60) })} /></div><div className="orch-field"><label htmlFor="orch-retries">重试次数</label><input id="orch-retries" type="number" min={0} max={3} value={Number(config.retries ?? 0)} onChange={e => patch({ retries: Number(e.target.value) })} /></div></div>
      <label className="orch-check"><input type="checkbox" checked={config.outputDraft === true} onChange={e => patch({ outputDraft: e.target.checked })} />输出存为新 Markdown 草稿</label><p className="orch-output-hint">使用独立文件名，不覆盖输入；评审未通过不会保存成果。</p><label className="orch-check"><input type="checkbox" disabled />原生 Office 转换／导出（未接入）</label>
      </details>
    </fieldset>}
    {node.type === "review" && <><ReviewInspector value={config} onChange={value => onChange({ ...node, config: value })} disabled={disabled} models={models} clis={clis} reviewClis={reviewClis} /><div className="orch-note">评审只读取固定输入和讨论消息。当前已核实隔离的 CLI：{reviewClis.join("、") || "无"}；其余成员不可启动。</div><InputFiles key={node.id} projectId={projectId} value={config.inputFiles} onChange={paths => patch({ inputFiles: paths })} disabled={disabled} /></>}
    {node.type === "branch" && !isParallelBranch(node) && <fieldset className="orch-fields" disabled={disabled}>
      <div className="orch-field"><label htmlFor="orch-source">条件来源</label><select id="orch-source" value={String(config.source ?? "")} onChange={e => patch({ source: e.target.value })}><option value="">请选择上游节点</option>{definition.nodes.filter(item => item.id !== node.id && ["exec", "review"].includes(item.type)).map(item => <option key={item.id} value={item.id}>{item.type === "review" ? "上游评审结论（verdict）" : "上游节点输出字段"} · {item.title}</option>)}</select></div>
      <div className="orch-field"><label htmlFor="orch-expression">条件表达式</label><input id="orch-expression" value={String(config.expression ?? "")} onChange={e => patch({ expression: e.target.value })} placeholder={'verdict == "pass"'} /><span className="orch-hint">真 →「通过」出边；假 → 其它出边</span></div><div className="orch-note">未选中的分支记为「已跳过」，不阻塞下游汇聚。</div>
    </fieldset>}
    {node.type === "join" && <div className="orch-note">等待全部被激活的上游成功。未选中的分支不阻塞；任一激活上游失败或取消时，本节点保持阻塞。</div>}
    {node.type === "system" && <fieldset className="orch-fields" disabled={disabled}><h3>本地动作</h3>
      <div className="orch-field"><label htmlFor="orch-system-action">动作类型</label><select id="orch-system-action" value={String(config.action ?? "checkpoint")} onChange={event => patch({ action: event.target.value })}>{Object.entries(systemActions).map(([value, label]) => <option key={value} value={value} disabled={value === "source_manifest" && definition.direction !== "reverse"}>{label}</option>)}</select></div>
      <div className="orch-field"><label htmlFor="orch-system-output">输出名称</label><input id="orch-system-output" value={String(config.outputLabel ?? "")} onChange={event => patch({ outputLabel: event.target.value })} /></div>
      <InputFiles projectId={projectId} value={config.inputFiles} onChange={paths => patch({ inputFiles: paths })} disabled={disabled} />
      <div className="orch-note">本地动作使用运行开始时冻结的输入和已确认源码清单，不调用模型。失败时阻止后续步骤。</div>
    </fieldset>}
    {node.type === "human" && <fieldset className="orch-fields" disabled={disabled}><h3>人工门配置</h3><div className="orch-field"><label>确认人</label><input value="本机用户" disabled /></div>{[["approvalScope", "核对范围"], ["passRule", "通过规则"], ["checklist", "人工核对清单"]].map(([key, label]) => <div className="orch-field" key={key}><label htmlFor={`orch-human-${key}`}>{label}</label><textarea id={`orch-human-${key}`} value={String(config[key] ?? "")} onChange={event => patch({ [key]: event.target.value })} rows={3} /></div>)}<div className="orch-note">保持等待，直到本机用户填写理由并确认通过或拒绝；运行总时限仍生效。</div></fieldset>}
    {node.type === "end" && <div className="orch-field"><label htmlFor="orch-end">结束状态</label><select id="orch-end" value={String(config.status ?? "succeeded")} disabled={disabled} onChange={e => patch({ status: e.target.value })}><option value="succeeded">成功</option><option value="failed">失败</option><option value="waiting_human">待人工</option></select><span className="orch-hint">待人工时暂停收尾，由本机用户填写理由后确认成功或失败；流程完成不代替需求验收。</span></div>}
    <Dependencies node={node} definition={definition} disabled={disabled || node.type === "branch"} onChange={onDependenciesChange} />
  </div>;
}
