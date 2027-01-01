import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import { CronEditor } from "./CronEditor";
import { CollaborationSettings } from "./CollaborationSettings";
import { DeliverableEditor, DeliverableManifest } from "./Deliverables.tsx";
import { isDeliverableResultNode } from "./deliverables.ts";
import { NodeTerminalConfig } from "./NodeTerminalConfig";
import { ReviewInspector } from "./ReviewInspector";
import { projectFiles } from "./api";
import { executorLabel, findExecutor, findExecutorModel, modelIdentity, parseModelIdentity, selectionState } from "./executors";
import { reworkTargetOptions, upstreamNodes } from "./flow-edit";
import { readRequirementSource, RequirementSourceDetails } from "./requirement-source";
import { normalizePrompt, promptHash, type PromptCandidate } from "./prompt-normalize";
import type { ReviewMember } from "./review-types";
import type { FlowDefinition, FlowEdge, FlowNode, ProjectFile, ValidationIssue } from "./types";
import { isParallelBranch, isRefactorAssessmentFlow, isReverseAugmentationStart, reverseAugmentationVersion, reverseModeFor, reworkTargetIds, systemActions, usesExecutionCli } from "./types";

export function InputFiles({ projectId, value, onChange, disabled }: { projectId: string; value: unknown; onChange: (paths: string[]) => void; disabled: boolean }) {
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const paths = Array.isArray(value) ? value.filter((path): path is string => typeof path === "string") : [];
  const [source, setSource] = useState(paths.length ? "files" : "upstream");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const sequence = useRef(0);
  const load = async () => {
    const request = ++sequence.current;
    setLoading(true); setError("");
    try {
      const result = await projectFiles(projectId);
      if (request === sequence.current) setFiles(result);
    } catch (cause) {
      if (request === sequence.current) setError(String(cause));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  };
  useEffect(() => { void load(); return () => { sequence.current++; }; }, [projectId]);
  const renderDirectory = (prefix: string): ReactNode => {
    const entries = files.filter(file => file.path.startsWith(prefix));
    const directories = [...new Set(entries.map(file => file.path.slice(prefix.length)).filter(path => path.includes("/")).map(path => path.split("/")[0]))];
    return <>{directories.map(name => {
      const directory = `${prefix}${name}/`;
      return <details key={directory} open={!collapsed[directory]} onToggle={event => {
        const closed = !event.currentTarget.open;
        setCollapsed(previous => previous[directory] === closed ? previous : { ...previous, [directory]: closed });
      }}><summary>{name}</summary><div className="orch-file-children">{renderDirectory(directory)}</div></details>;
    })}{entries.filter(file => !file.path.slice(prefix.length).includes("/")).map(file => <label className="orch-file-option" key={file.path} title={file.path}>
      <input type="checkbox" disabled={disabled} checked={paths.includes(file.path)} onChange={event => onChange(event.target.checked ? [...paths, file.path] : paths.filter(path => path !== file.path))} /><span>{file.name}</span>
    </label>)}</>;
  };
  return <div className="orch-field"><label htmlFor="orch-input-source">输入资料引用</label>
    <select id="orch-input-source" disabled={disabled} value={paths.length ? "files" : source} onChange={event => { setSource(event.target.value); if (event.target.value === "upstream") onChange([]); }}>
      <option value="upstream">上游节点结果</option><option value="files">项目文件引用…</option>
    </select>
    <span className="orch-hint">运行前固定引用文件的内容，原件后续修改不影响本次快照。</span>
    {(source === "files" || paths.length > 0) && <><div className="orch-file-list" role="group" aria-label="可引用项目文件">
      {loading ? <p className="orch-hint" role="status">读取项目文件…</p> : error ? <><p className="orch-error" role="alert">{error}</p><button className="orch-btn" type="button" onClick={() => void load()}>重试</button></> : !files.length ? <p className="orch-hint">没有可读取的文本资料。支持 Markdown、文本、JSON、CSV；原生 Office 转换未接入。</p> : renderDirectory("")}
    </div>
      {!loading && !error && paths.filter(path => !files.some(file => file.path === path)).map(path => <div className="orch-file-missing" key={path}><span>待核实引用：{path}</span><button type="button" className="orch-btn" disabled={disabled} onClick={() => onChange(paths.filter(item => item !== path))}>移除</button></div>)}
    </>}
  </div>;
}

function Dependencies({ node, definition, disabled, onChange }: {
  node: FlowNode; definition: FlowDefinition; disabled: boolean;
  onChange?: (nodeId: string, upstreamIds: string[]) => void;
}) {
  if (!onChange || ["start", "end"].includes(node.type) || node.type === "branch" && !isParallelBranch(node)) return null;
  const incoming = definition.edges.filter(edge => edge.to === node.id && edge.kind !== "return").map(edge => edge.from);
  const options = definition.nodes.filter(item => item.id !== node.id && item.type !== "end");
  return <details className="orch-node-dependencies"><summary>节点依赖与并行</summary>
    <div className="orch-field"><label htmlFor="orch-depends">等待这些节点完成</label>
      <select id="orch-depends" aria-label="上游节点" multiple size={Math.min(5, Math.max(2, options.length))} disabled={disabled} value={incoming}
        onChange={event => onChange(node.id, Array.from(event.currentTarget.selectedOptions, option => option.value))}>
        {options.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
      <span className="orch-hint">选择同一个上游的节点可并行执行；普通依赖不能形成循环。</span>
    </div>
  </details>;
}

function promptTemplate(title: string, review: boolean): string {
  return review
    ? `复核目标：${title}。\n\n读取输入资料与本次结果，逐项核对要求。\n输出通过或不通过，说明问题、依据和需要返回修改的位置。\n不修改被评审内容，不代替用户接纳业务结果。`
    : `目标：${title}。\n\n输入：已选择的资料与上游结果。\n\n执行要求：\n1. 核对本节点的输入资料和参考信息。\n2. 在当前任务范围内完成工作，说明依据与未解决项。\n3. 保留用户已有修改；缺少必要信息时明确说明。\n\n输出：将结果写入本节点指定的输出文件，附简要说明。`;
}

function PromptEditor({ node, disabled, normalizeOnOpen, onChange }: { node: FlowNode; disabled: boolean; normalizeOnOpen: boolean; onChange: (prompt: string) => void }) {
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [candidate, setCandidate] = useState<PromptCandidate | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const prompt = String(node.config.prompt ?? "");
  useEffect(() => { if (normalizeOnOpen && !disabled) setCandidate(normalizePrompt(prompt, node.title)); }, [normalizeOnOpen, node.id]);
  useEffect(() => { if (templatesOpen) dialog.current?.showModal(); else dialog.current?.close(); }, [templatesOpen]);
  const adopt = (next: string) => { setUndo(prompt); onChange(next); setCandidate(null); setTemplatesOpen(false); };
  const stale = !!candidate && promptHash(prompt) !== candidate.originalHash;
  return <>
    <div className="orch-field orch-node-prompt"><div className="orch-prompt-label"><label htmlFor="orch-prompt">提示词</label>
      <button type="button" className="orch-normalize-btn" disabled={disabled} onClick={() => setTemplatesOpen(true)}>选择提示词模板</button></div>
      <textarea id="orch-prompt" value={prompt} disabled={disabled} onChange={event => onChange(event.target.value)} rows={7} />
      <span className={prompt.trim() ? "orch-hint" : "orch-error"}>{prompt.trim() ? "已填入模板内容，可直接修改。" : "请填写此节点需要完成的工作。"}</span>
    </div>
    <dialog ref={dialog} className="orch-cr143-prompt-dialog" aria-label="提示词模板" onCancel={event => { event.preventDefault(); setTemplatesOpen(false); }}>
      <header><h2>提示词模板</h2><button type="button" aria-label="关闭提示词模板" onClick={() => setTemplatesOpen(false)}>×</button></header>
      <div><p className="orch-note">选择后会替换当前节点提示词，可以继续编辑。</p>
        <button type="button" disabled={disabled} onClick={() => adopt(promptTemplate(node.title, false))}><b>执行任务</b><small>目标、输入、约束与结果</small></button>
        <button type="button" disabled={disabled} onClick={() => adopt(promptTemplate(node.title, true))}><b>复核结果</b><small>问题、依据与通过结论</small></button>
      </div><footer><button type="button" className="orch-btn" onClick={() => setTemplatesOpen(false)}>保留当前内容</button></footer>
    </dialog>
    {(normalizeOnOpen || candidate || undo !== null) && <details className="orch-node-normalize" open={candidate ? true : undefined}><summary>提示词整理</summary>
      <button type="button" className="orch-btn" disabled={disabled} onClick={() => setCandidate(normalizePrompt(prompt, node.title))}>规范提示词</button>
      <p className="orch-hint">本地整理不调用模型，采用前保留当前内容。</p>
      {candidate && <div className="orch-prompt-review" role="region" aria-label="提示词候选对照">
        <div className="orch-prompt-panes"><div className="orch-prompt-pane"><span>原稿</span><p>{candidate.original}</p></div><div className="orch-prompt-pane"><span>候选</span><p>{candidate.normalized}</p></div></div>
        {stale && <p className="orch-error">原稿已变化，请重新整理。</p>}
        <div className="orch-actions"><button type="button" className="orch-btn primary" disabled={disabled || stale} onClick={() => adopt(candidate.normalized)}>采用候选</button><button type="button" className="orch-btn" onClick={() => setCandidate(null)}>保留原稿</button></div>
      </div>}
      {undo !== null && <button type="button" className="orch-btn" disabled={disabled} onClick={() => { onChange(undo); setUndo(null); }}>撤销本次替换</button>}
    </details>}
  </>;
}

interface Props {
  projectId: string; scope: "code" | "work"; node: FlowNode | null; edge: FlowEdge | null; definition: FlowDefinition;
  onChange: (node: FlowNode) => void; onEdgeChange: (edge: FlowEdge) => void;
  onDependenciesChange?: (nodeId: string, upstreamIds: string[]) => void;
  onDecisionPathsChange?: (nodeId: string, passTo: string, returnTo: string) => void;
  onSelectNode?: (nodeId: string) => void;
  templateMode?: boolean;
  disabled: boolean; models?: ModelCandidate[]; clis?: SdkState[]; executors?: import("./types").OrchestrationExecutor[]; capabilitiesLoading?: boolean; reviewClis?: string[]; issues: ValidationIssue[]; normalizeOnOpen?: boolean;
}

export function NodeInspector({ projectId, node, edge, definition, onChange, onEdgeChange, onDependenciesChange, onDecisionPathsChange, onSelectNode, templateMode = false, disabled, models = [], clis = [], executors = [], capabilitiesLoading = false, reviewClis = [], issues, normalizeOnOpen = false }: Props) {
  if (edge) return <div className="orch-inspector-body">
    <p className="orch-sub">{definition.nodes.find(item => item.id === edge.from)?.title} → {definition.nodes.find(item => item.id === edge.to)?.title}</p>
    <p className="orch-note">{edge.kind === "return" ? "评审不通过时沿此线退回，目标和次数在判断节点配置。" : edge.condition === "true" ? "判断通过时继续到后继节点。" : edge.condition === "false" ? "判断不通过时进入此路径。" : "上游完成后激活此连线，等待全部前置结果。"}</p>
    {issues.filter(issue => issue.focus === edge.id).map((issue, index) => <p className="orch-error" role="alert" key={`${issue.code}:${index}`}>{issue.message}</p>)}
  </div>;
  if (!node) return <div className="orch-empty"><b>选择节点或连线</b><p>查看并编辑触发方式、任务配置和连接条件。</p></div>;
  const config = node.config;
  const readOnlyAnalysis = isRefactorAssessmentFlow(definition);
  const assessmentV2 = readOnlyAnalysis && definition.nodes.find(item => item.type === "start")?.config.templateId === "refactor-assessment@2";
  const supplementDecision = assessmentV2 && node.id === "decision";
  const patch = (changes: Record<string, unknown>) => onChange({ ...node, config: { ...config, ...changes } });
  const members = Array.isArray(config.members) ? config.members as ReviewMember[] : [];
  const primary = node.type === "review" ? members[0] : undefined;
  const executor = primary ?? config;
  const cli = String(executor.cli ?? "");
  const selection = selectionState(executors, { cli, providerId: String(executor.providerId ?? ""), model: String(executor.model ?? ""), effort: String(executor.effort ?? ""), permission: String(executor.permission ?? config.permission ?? "") });
  const candidates = selection.modelOptions;
  const modelKey = JSON.stringify([executor.providerId ?? "", executor.model ?? ""]);
  const selectedModel = selection.model;
  const effort = String(executor.effort ?? "");
  const effortOptions = selection.effortOptions;
  const staleEffort = selection.staleEffort;
  const patchExecutor = (changes: Record<string, unknown>) => {
    if (primary) patch({ ...changes, members: members.map((member, index) => index === 0 ? { ...member, ...changes } : member) });
    else patch(changes);
  };
  const executionNode = usesExecutionCli(node) || node.type === "review";
  const incoming = new Set(node.type === "branch" ? upstreamNodes(definition, node.id).map(item => item.id) : []);
  const conditionSources = definition.nodes.filter(item => incoming.has(item.id) && ["review", "exec"].includes(item.type));
  const singleReview = conditionSources.length === 1 && conditionSources[0].type === "review" && config.source === conditionSources[0].id;
  const passTo = definition.edges.find(item => item.from === node.id && item.condition === "true")?.to ?? "";
  const returnTo = definition.edges.find(item => item.from === node.id && item.kind === "return")?.to ?? "";
  const continueAfterLimit = config.onReturnLimit === "continue";
  const directedRework = Array.isArray(config.reworkTargets);
  const reworkOptions = directedRework ? reworkTargetOptions(definition, node, returnTo) : [];
  const resultNotConnected = config.resultAction === "register-requirements" ? "逆向需求登记尚未接通。"
    : config.resultAction === "write-design-documents" ? "逆向资料登记尚未接通。" : "";
  const permission = String(executor.permission ?? config.permission ?? "");
  const permissions = selection.permissionOptions;
  const requirementSource = node.type === "start" ? readRequirementSource(config.requirementSource) : null;
  const supportsReverseAugmentation = isReverseAugmentationStart(node);
  const reverseMode = supportsReverseAugmentation ? reverseModeFor(config) : undefined;
  const invalidReverseMode = supportsReverseAugmentation && reverseMode === undefined;
  const availableExecutorList = executors.filter(item => item.available && item.models.length > 0 && (!readOnlyAnalysis || item.permissions.some(permission => permission.id === "plan")));
  const hasAnyCandidate = availableExecutorList.length > 0 || (!executors.length && clis.some(item => item.enabled && item.installState === "installed"));
  const selectorDisabled = disabled || capabilitiesLoading || !hasAnyCandidate;

  return <div className="orch-inspector-body"><fieldset className="orch-node-fields" disabled={disabled}>
    {executionNode && (capabilitiesLoading
      ? <p className="cr155-inline-loading" role="status">正在读取 AI 会话中的执行器和模型配置…</p>
      : !hasAnyCandidate
        ? <p className="cr155-inline-empty" role="status">{readOnlyAnalysis ? "没有支持规划模式（只读）的可用执行器；请先在设置中配置。" : "暂无可发送组合；请重新读取普通会话能力。"}</p>
        : <p className="cr155-inline-note">{readOnlyAnalysis ? "重构前分析模板固定使用规划模式，只读取冻结源码，不写项目文件。" : "沿用 AI 会话中的执行器和模型配置。"}</p>)}
    {!["start", "end"].includes(node.type) && <div className="orch-field"><label htmlFor="orch-node-title">节点名称</label><input id="orch-node-title" value={node.title} onChange={event => onChange({ ...node, title: event.target.value })} maxLength={100} />{!node.title.trim() && <span className="orch-error">请输入节点名称。</span>}</div>}
    {issues.filter(issue => issue.focus === node.id).map((issue, index) => <p className="orch-error" role="alert" key={`${issue.code}:${index}`}>{issue.message}</p>)}
    {resultNotConnected && <p className="orch-note" role="status">{resultNotConnected}可以编辑并保存草稿，暂不能运行或启用定时。</p>}
    {requirementSource && <RequirementSourceDetails source={requirementSource} />}
    {supportsReverseAugmentation && <div className="orch-field"><label htmlFor="orch-reverse-mode">逆向目标</label><select id="orch-reverse-mode" value={reverseMode ?? ""} aria-invalid={invalidReverseMode} onChange={event => patch({ reverseMode: event.target.value, reverseAugmentationVersion })}>
      <option value="">{invalidReverseMode ? "请选择有效逆向目标" : "请选择"}</option><option value="augment-existing">增补已有需求（默认）</option><option value="source-only">仅源码逆向</option>
    </select>{invalidReverseMode ? <span className="orch-error" role="alert">当前逆向目标缺失或不受支持；请选择后再运行。</span> : <><span className="orch-hint">{reverseMode === "source-only" ? "仅冻结源码作为输入；不读平台需求基线、不生成增补计划。" : "启动时冻结已有史诗／特性／用户故事／AC及资料基线；优先复用，确认遗漏才新增。"}</span>
      <p className="orch-note">保留用户原件与历史运行；更改仅影响新run。</p></>}</div>}
    {node.type === "start" && (templateMode ? <p className="orch-note orch228-template-note">仅编辑模板草稿，不创建任务、不运行流程、不启用定时。</p> : <CronEditor value={config} onChange={value => onChange({ ...node, config: value })} disabled={disabled} />)}
    {node.type === "start" && <CollaborationSettings config={config} onChange={patch} />}
    {node.type === "exec" && definition.nodes.some(item => item.type === "start" && (item.config.collaboration as Record<string, unknown> | undefined)?.dynamic === true) && <div className="orch-field"><label className="orch-check"><input type="checkbox" checked={config.coordinationRole === "planner"} onChange={event => patch({ coordinationRole: event.target.checked ? "planner" : null })} />协调后续计划</label><span className="orch-hint">只提出局部计划；保留人工门，CLI 与模型继承已授权节点。</span></div>}
    {node.type === "join" && <div className="orch-field"><label htmlFor="orch-join-mode">汇聚方式</label><select id="orch-join-mode" value={String(config.mode ?? "local")} onChange={event => patch({ mode: event.target.value })}><option value="local">等待全部上游完成</option><option value="model">模型汇总</option></select><span className="orch-hint">等待全部被激活的上游完成，再继续执行下游。</span></div>}
    {executionNode && <>
      <div className="orch-fields-row orch-executor-fields">
        <div className="orch-field"><label htmlFor="orch-cli">CLI</label><select id="orch-cli" disabled={selectorDisabled} value={cli} onChange={event => patchExecutor({ cli: event.target.value })}>
          {cli && !selection.available && (executors.length > 0 || !clis.some(item => item.id === cli)) && <option value={cli} disabled>{executorLabel(selection.executor, cli)}（当前不可用）</option>}
          {!cli && <option value="" disabled>请选择 CLI</option>}
          {availableExecutorList.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}
          {!executors.length && clis.map(item => <option key={item.id} value={item.id} disabled={!item.enabled || item.installState !== "installed"}>{item.id}</option>)}
        </select>{(selection.reason || selection.staleCli) && <span className="orch-error" role="alert">{selection.reason || "当前 CLI 不可用，原选择已保留，请选择可用 CLI。"}</span>}</div>
        <div className="orch-field"><label htmlFor="orch-model">模型</label><select id="orch-model" disabled={selectorDisabled} value={modelKey} onChange={event => { const [providerId, model] = JSON.parse(event.target.value) as [string, string]; patchExecutor({ providerId, model }); }}>
          {!selectedModel && <option value={modelKey} disabled>{executor.model ? `${String(executor.model)}（不可用）` : "请选择模型"}</option>}
          {candidates.map(model => <option key={`${model.providerId}:${model.modelRowId}`} value={JSON.stringify([model.providerId, model.modelId])}>{model.providerName} / {model.displayName || model.modelId}</option>)}
        </select>{selection.staleModel && <span className="orch-error">当前模型不可用，原选择已保留，请选择可用模型。</span>}</div>
      </div>
      <div className="orch-field"><label htmlFor="orch-effort">思考等级</label><select id="orch-effort" disabled={selectorDisabled} value={effort} aria-invalid={staleEffort} onChange={event => patchExecutor({ effort: event.target.value })}>
        {staleEffort && <option value={effort} disabled>{effort}（不支持）</option>}
        <option value="">默认</option>{effortOptions.map(level => <option key={level} value={level}>{level}</option>)}
      </select>{staleEffort && <span className="orch-error">当前 CLI 或模型不支持所选等级，请重新选择。</span>}</div>
      {node.type === "review" && <details className="orch-node-reviewers"><summary>参与评审的 CLI（{members.length}）</summary><ReviewInspector value={config} onChange={value => onChange({ ...node, config: value })} disabled={selectorDisabled} models={models} clis={clis} executors={executors} reviewClis={reviewClis} compact lockedPermission={readOnlyAnalysis} /></details>}
      <PromptEditor node={node} disabled={disabled} normalizeOnOpen={normalizeOnOpen} onChange={prompt => patch({ prompt })} />
      <h3 className="orch-node-section-title">资料与结果</h3>
      <div className="orch-field"><label htmlFor="orch-node-input">输入资料</label><textarea id="orch-node-input" rows={2} value={String(config.input ?? "")} onChange={event => patch({ input: event.target.value })} /></div>
      <div className="orch-field"><label htmlFor="orch-node-reference">参考信息</label><textarea id="orch-node-reference" rows={2} value={String(config.reference ?? "")} onChange={event => patch({ reference: event.target.value })} /></div>
      <div className="orch-field"><label htmlFor="orch-node-output">输出结果</label><input id="orch-node-output" aria-description="输出文件或结果名称" value={String(config.outputLabel ?? "")} onChange={event => patch({ outputLabel: event.target.value })} /></div>
      <DeliverableEditor node={node} onChange={onChange} disabled={disabled} />
      <details className="orch-execution-advanced"><summary>执行范围与重试</summary>
        <InputFiles projectId={projectId} value={config.inputFiles} onChange={paths => patch({ inputFiles: paths })} disabled={disabled} />
        {usesExecutionCli(node) && <><div className="orch-field"><label htmlFor="orch-permission">文件权限</label>{readOnlyAnalysis ? <><input id="orch-permission" readOnly value="规划模式 · 只读" /><span className="orch-hint">此模板固定只读，只能读取冻结源码，不能写入项目或需求。</span></> : <><select id="orch-permission" disabled={selectorDisabled} value={permission} aria-invalid={selection.stalePermission} onChange={event => patchExecutor({ permission: event.target.value })}>
          {!permissions.some(item => item.id === permission) && <option value={permission} disabled>{permission}（不支持）</option>}
          {permissions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>{selection.stalePermission && <span className="orch-error">当前执行器不支持所选权限，请选择可用范围。</span>}</>}</div>
          {node.type === "exec" && !readOnlyAnalysis && <NodeTerminalConfig projectId={projectId} node={node} definition={definition} permission={permission} disabled={disabled} onPatch={patch} />}
          {/* CR-222：节点执行不设时长上限，不再提供「超时（分钟）」；保留失败重试次数。 */}
          <div className="orch-fields-row"><div className="orch-field"><label htmlFor="orch-retries">失败重试次数</label><input id="orch-retries" type="number" min={0} max={3} value={Number(config.retries ?? 0)} onChange={event => patch({ retries: Number(event.target.value) })} /></div></div>
          {readOnlyAnalysis ? <p className="orch-note">分析结果只在本次运行中返回，不生成项目 Markdown 草稿，也不写入需求树。</p> : <><label className="orch-check"><input type="checkbox" checked={config.outputDraft === true} onChange={event => patch({ outputDraft: event.target.checked })} />输出存为新 Markdown 草稿</label>
          <p className="orch-hint">使用独立文件，不覆盖输入；未接纳的结果保持草稿状态。</p></>}
        </>}
        <div className="orch-field"><label htmlFor="orch-node-description">节点说明</label><textarea id="orch-node-description" rows={2} value={String(config.description ?? "")} onChange={event => patch({ description: event.target.value })} /></div>
        <div className="orch-field"><label htmlFor="orch-node-rationale">选择理由</label><textarea id="orch-node-rationale" rows={2} value={String(config.rationale ?? "")} onChange={event => patch({ rationale: event.target.value })} /></div>
      </details>
    </>}
    {supplementDecision && <><div className="orch-field"><label htmlFor="orch-supplement-source">判断依据</label><input id="orch-supplement-source" readOnly value="宿主定向补充决策（非分数门槛）" /></div><p className="orch-note">无可补材料、无新进展或已达三版则结束；仅授权冻结路径内的具体缺口最多补充两次。低分与未评分均不阻断报告。</p></>}
    {node.type === "branch" && !isParallelBranch(node) && !supplementDecision && <>
      <div className="orch-field"><label htmlFor="orch-source">判断依据</label>{singleReview ? <input id="orch-source" readOnly value="上游评审结论" /> : <select id="orch-source" value={String(config.source ?? "")} onChange={event => patch({ source: event.target.value })}><option value="">请选择上游评审结论</option>{conditionSources.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>}{returnTo && !conditionSources.some(item => item.id === config.source && item.type === "review") && <span className="orch-error">退回判断必须使用上游评审结论。</span>}</div>
      <div className="orch-field"><label htmlFor="orch-pass-to">{continueAfterLimit ? "通过或耗尽后继续" : "通过后"}</label><select id="orch-pass-to" value={passTo} aria-label="通过后前往" onChange={event => onDecisionPathsChange?.(node.id, event.target.value, returnTo)}><option value="" disabled>请选择后继节点</option>{definition.nodes.filter(item => item.id !== node.id && item.type !== "start" && !incoming.has(item.id)).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
      <div className="orch-field"><label htmlFor="orch-return-to">{directedRework ? "无法定位责任时返回" : "不通过时返回"}</label><select id="orch-return-to" value={returnTo} onChange={event => onDecisionPathsChange?.(node.id, passTo, event.target.value)}><option value="" disabled>请选择退回节点</option>{definition.nodes.filter(item => incoming.has(item.id) && (!["start", "end", "branch", "review"].includes(item.type) || directedRework && isParallelBranch(item))).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></div>
      {directedRework && <div className="orch-field"><label htmlFor="orch-rework-targets">回补目标</label><select id="orch-rework-targets" multiple size={Math.min(5, Math.max(2, reworkOptions.length))} value={reworkTargetIds(node)} onChange={event => patch({ reworkTargets: Array.from(event.target.selectedOptions, option => option.value) })}>{reworkOptions.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select><span className="orch-hint">仅回补问题指定的目标，其它目标保留原产物。</span></div>}
      <div className="orch-field"><label htmlFor="orch-max-returns">最多返工次数</label><input id="orch-max-returns" type="number" min={0} step={1} value={Number(config.maxReturns ?? 3)} onChange={event => patch({ maxReturns: Number(event.target.value) })} />{(!Number.isInteger(Number(config.maxReturns ?? 3)) || Number(config.maxReturns ?? 3) < 0) && <span className="orch-error">返工次数必须是非负整数。</span>}</div>
      <p className="orch-note">{continueAfterLimit ? `本阶段最多 ${Number(config.maxReturns ?? 3) + 1} 轮（含首轮），与内部讨论独立计数。耗尽仍不通过时保留问题并继续，不标为通过。` : "通过和退回路径在图上可见。耗尽返工次数后停止，不再自动重试。"}</p>
      {(config.expression !== 'verdict == "pass"' || !singleReview) && <details><summary>判断表达式</summary><div className="orch-field"><label htmlFor="orch-expression">比较条件</label><input id="orch-expression" value={String(config.expression ?? 'verdict == "pass"')} onChange={event => patch({ expression: event.target.value })} /></div></details>}
    </>}
    {node.type === "system" && <><div className="orch-field"><label htmlFor="orch-system-action">动作类型</label><select id="orch-system-action" value={String(config.action ?? "checkpoint")} onChange={event => patch({ action: event.target.value })}>{Object.entries(systemActions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div><div className="orch-field"><label htmlFor="orch-system-output">输出结果</label><input id="orch-system-output" value={String(config.outputLabel ?? "")} onChange={event => patch({ outputLabel: event.target.value })} /></div><InputFiles projectId={projectId} value={config.inputFiles} onChange={paths => patch({ inputFiles: paths })} disabled={disabled} /><p className="orch-note">本地动作使用本次运行固定的输入，不调用模型。</p></>}
    {node.type === "human" && <><div className="orch-field"><label>确认人</label><input value="本机用户" disabled /></div>{[["approvalScope", "核对范围"], ["passRule", "通过规则"], ["checklist", "人工核对清单"]].map(([key, label]) => <div className="orch-field" key={key}><label htmlFor={`orch-human-${key}`}>{label}</label><textarea id={`orch-human-${key}`} value={String(config[key] ?? "")} onChange={event => patch({ [key]: event.target.value })} rows={3} /></div>)}<p className="orch-note">等待本机用户填写理由并决定；运行总时限仍生效。</p></>}
    {node.type === "end" && (readOnlyAnalysis ? <p className="orch-note">交付分析报告和覆盖结论，不自动派发任务、执行重构或登记需求。流程结束不代表报告验收或重构设计已确认。</p> : <><p className="orch-note">所有抵达此处的节点完成后，本次运行结束。业务结果是否接纳，在对应页面处理。</p><details><summary>结束方式</summary><div className="orch-field"><label htmlFor="orch-end">结束状态</label><select id="orch-end" value={String(config.status ?? "succeeded")} onChange={event => patch({ status: event.target.value })}><option value="succeeded">成功</option><option value="failed">失败</option><option value="waiting_human">待人工</option></select><span className="orch-hint">历史人工收尾可保留，新增模板默认自动结束。</span></div></details></>)}
    <Dependencies node={node} definition={definition} disabled={disabled} onChange={onDependenciesChange} />
  </fieldset>
    {isDeliverableResultNode(node) && <DeliverableManifest definition={definition} onSelectNode={onSelectNode} />}
  </div>;
}
