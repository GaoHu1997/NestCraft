import { useId } from "react";
import type { FlowDefinition, FlowNode, RunDetail } from "./types";
import { currentDeliverableAttempts, deliverableManifestEntries, deliverableStorageLabels, isCurrentDeliverableDetail, readDeliverables, validateDeliverables, type DeliverableDetails, type DeliverableManifestEntry, type DeliverableState } from "./deliverables.ts";

export interface DeliverableEditorProps {
  node: FlowNode;
  onChange: (node: FlowNode) => void;
  disabled: boolean;
}

export function DeliverableEditor({ node, onChange, disabled }: DeliverableEditorProps) {
  const id = useId();
  const value: unknown = node.config.deliverables;
  const raw: unknown[] = Array.isArray(value) ? value : [];
  const rows = readDeliverables(node);
  const invalidList = value !== undefined && !Array.isArray(value);
  const errors = validateDeliverables({ schemaVersion: 1, nodes: [node], edges: [] });
  const save = (deliverables: unknown[]) => { if (!disabled) onChange({ ...node, config: { ...node.config, deliverables } }); };
  const patch = (index: number, field: string, next: string | boolean) => save(raw.map((item: unknown, current) => current !== index ? item : { ...(item !== null && typeof item === "object" && !Array.isArray(item) ? item : {}), [field]: next }));
  return <section className="orch228-deliverable-editor" aria-label="最终交付物配置">
    <h3>最终交付物与位置</h3>
    <p className="orch228-muted">只登记最终交付；上方输出仍可供下游内部交接。这里是预期位置，不代表已经生成。</p>
    <p className="orch228-muted">来源节点：{node.title}</p>
    {rows.map(row => {
      const fieldId = (field: string) => `${id}-${row.index}-${field}`;
      return <div className="orch228-deliverable-config" key={row.key}>
        <div className="orch-field orch228-field"><label htmlFor={fieldId("name")}>产物名称</label><input id={fieldId("name")} aria-label={`产物名称 ${row.index + 1}`} value={row.name} disabled={disabled} required onChange={event => patch(row.index, "name", event.target.value)} /></div>
        <div className="orch228-field-row">
          <div className="orch-field orch228-field"><label htmlFor={fieldId("type")}>产物类型</label><input id={fieldId("type")} aria-label={`产物类型 ${row.index + 1}`} value={row.type} disabled={disabled} required onChange={event => patch(row.index, "type", event.target.value)} /></div>
          <div className="orch-field orch228-field"><label htmlFor={fieldId("storage")}>存放方式</label><select id={fieldId("storage")} aria-label={`存放方式 ${row.index + 1}`} value={row.storage ?? ""} disabled={disabled} onChange={event => patch(row.index, "storage", event.target.value)}>
            {!row.storage && <option value="" disabled>未提供或不受支持，请选择</option>}
            {Object.entries(deliverableStorageLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></div>
        </div>
        <div className="orch-field orch228-field"><label htmlFor={fieldId("location")}>目标位置</label><input id={fieldId("location")} aria-label={`目标位置 ${row.index + 1}`} value={row.location} disabled={disabled} required placeholder="相对文件路径、会话入口或库内实体定位" onChange={event => patch(row.index, "location", event.target.value)} />
          <small className="orch228-muted">{row.storage === "session" ? "会话结果位于本次运行的节点输出，不会因此自动写入文件。" : row.storage === "database" ? "填写平台数据库中的项目、模型或实体定位，不将数据库实体伪装为文件路径。" : row.storage === "managed" ? "填写运行受管范围内的相对位置；不填本机私有绝对路径或向上越界路径。" : "项目文件以项目根目录为基准；不填本机私有绝对路径或向上越界路径。"}</small>
        </div>
        <div className="orch-field orch228-field"><label htmlFor={fieldId("purpose")}>交付属性</label><select id={fieldId("purpose")} aria-label={`交付属性 ${row.index + 1}`} value={row.purpose ?? ""} disabled={disabled} onChange={event => patch(row.index, "purpose", event.target.value)}>
          {!row.purpose && <option value="" disabled>未提供或不受支持，请选择</option>}<option value="final">最终交付</option><option value="internal">内部中间产物</option>
        </select></div>
        <label className="orch228-deliverable-required"><input type="checkbox" checked={row.required === true} aria-label={`必需交付 ${row.index + 1}`} disabled={disabled} onChange={event => patch(row.index, "required", event.target.checked)} /> 必需交付{row.required === null ? "（未明确，请选择）" : ""}</label>
        <button type="button" className="orch228-text-button orch228-danger" disabled={disabled} aria-label={`移除交付物 ${row.index + 1}`} onClick={() => save(raw.filter((_, index) => index !== row.index))}>移除此项</button>
      </div>;
    })}
    {errors.map((error, index) => <p className="orch-error orch228-error" role="alert" key={`${error.code}:${index}`}>{error.message}</p>)}
    <button type="button" className="orch-btn orch228-add-deliverable" disabled={disabled || invalidList || raw.length >= 100} onClick={() => save([...raw, { name: "", type: "", storage: "session", location: "", purpose: "final", required: true }])}>＋ 添加交付物</button>
    {!rows.length && !invalidList && <p className="orch228-muted">本节点未声明最终交付物。</p>}
  </section>;
}

export interface DeliverableManifestProps {
  definition: FlowDefinition;
  run?: RunDetail;
  details?: DeliverableDetails;
  onSelectNode?: (nodeId: string) => void;
  onRetryNode?: (nodeRunId: string) => void;
}

const stateLabels: Record<DeliverableState, string> = {
  expected: "预期交付 · 尚未运行", loading: "正在读取产物回执…", "read-error": "读取失败，生成状态未知",
  recorded: "已记录", "recorded-shared": "已记录（共用节点输出）", generated: "已生成／已归档", "generation-failed": "生成失败", missing: "未生成", "not-applicable": "不适用", unknown: "待核实／无回执",
};

export function DeliverableManifest({ definition, run, details = {}, onSelectNode, onRetryNode }: DeliverableManifestProps) {
  const rows = deliverableManifestEntries(definition, run, details);
  const final = rows.filter(row => row.purpose !== "internal");
  const internal = rows.filter(row => row.purpose === "internal");
  const render = (row: DeliverableManifestEntry) => <article className="orch228-manifest-item" data-manifest-item={row.key} key={row.key}>
    <header><b>{row.name.trim() || "产物名称未提供"}</b><span className={`orch228-badge orch228-${row.state}`} role={row.state === "loading" ? "status" : undefined}>{stateLabels[row.state]}</span></header>
    <p>{row.type.trim() || "类型未提供"} · {row.storage ? deliverableStorageLabels[row.storage] : "存放方式未提供或不受支持"} · {row.required === null ? "必需性未声明" : row.required ? "必需" : "可选"}</p>
    {row.legacy && <p className="orch228-legacy">旧配置／未声明交付物：来自本次节点尝试实际归档的输出或产物，不补造预期位置。</p>}
    {!row.legacy && row.index < 0 && <p className="orch228-muted">实际回执条目，未与预期声明逐项对应。</p>}
    {!row.legacy && !row.purpose && <p className="orch228-muted">交付属性未提供或不受支持，需核对声明。</p>}
    <dl><dt>来源节点</dt><dd>{row.sourceTitle}{row.attempt === undefined ? "" : ` · 第 ${row.attempt} 次尝试`} {onSelectNode && <button type="button" className="orch228-text-button" aria-label={`定位来源节点 ${row.sourceTitle}`} onClick={() => onSelectNode(row.nodeId)}>定位</button>}</dd>
      <dt>预期位置</dt><dd>{row.location.trim() || "未提供"}</dd>
      {run && <><dt>实际位置</dt><dd>{row.actualLocation || "未提供"}</dd></>}
      {row.reason && <><dt>说明</dt><dd role={row.state === "read-error" ? "alert" : undefined}>{row.reason}</dd></>}
    </dl>
    {row.purpose === "internal" && <p>仅用于流程交接，不计入最终交付。</p>}
    {row.state === "read-error" && row.nodeRunId && onRetryNode && <button type="button" className="orch228-text-button" onClick={() => onRetryNode(row.nodeRunId!)}>重试读取</button>}
  </article>;
  const attempts = run ? [...currentDeliverableAttempts(run).values()].filter(node => {
    const source = definition.nodes.find(item => item.id === node.nodeId);
    return source && !readDeliverables(source).length && !["start", "end", "human", "branch"].includes(node.type);
  }) : [];
  const unresolved = attempts.filter(node => !rows.some(row => row.nodeRunId === node.id) && !isCurrentDeliverableDetail(node, details[node.id]) && !(typeof node.output === "string" && node.output.trim()) && !(node.artifact && Object.keys(node.artifact).length));
  return <section className="orch228-result-manifest" aria-label={run ? "本次运行交付物" : "预期产物清单"}>
    <h3>{run ? "本次运行交付物" : "预期产物清单"} <small>{final.length} 项</small></h3>
    <p className="orch228-muted">{run ? "仅按本次运行当前尝试的实际回执展示；缺少回执或位置不能当作已生成。清单状态不改变运行终态。" : "来自各产出节点的最终交付物；保存模板不会生成文件或报告。"}</p>
    {final.map(render)}
    {!final.length && <p className="orch228-note">{run && unresolved.length ? "暂无已核实的最终交付物，节点回执尚未读取或读取未完成。" : internal.length ? "暂无最终交付物；内部中间产物不自动计入最终交付。" : "暂无交付物；流程结束不代表已生成报告。"}</p>}
    {!!internal.length && <details className="orch228-intermediate-manifest"><summary>内部中间产物 · {internal.length} 项</summary>{internal.map(render)}</details>}
    {unresolved.map(node => {
      const detail = details[node.id];
      return <p className={`orch228-receipt-state${detail?.status === "error" ? " orch228-error" : ""}`} role={detail?.status === "error" ? "alert" : "status"} key={node.id}>旧配置／{node.title} · 第 {node.attempt} 次尝试：{detail?.status === "error" ? `产物回执读取失败，生成状态未知。${detail.error || ""}` : detail?.status === "loading" ? "正在读取产物回执…" : "待核实／节点详情尚未读取"}{detail?.status === "error" && onRetryNode && <button type="button" className="orch228-text-button" onClick={() => onRetryNode(node.id)}>重试读取</button>}</p>;
    })}
  </section>;
}
