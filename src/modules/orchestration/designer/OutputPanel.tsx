import { useEffect, useState } from "react";
import { Icon } from "@/components/icons";
import type { FlowDefinition, FlowNode } from "../types";
import {
  getIO,
  layers,
  newPort,
  portUsers,
  setIO,
  type IOField,
  type IOKind,
  type IOPort,
} from "./model";
import { DesignerDialog } from "./Dialog";
import { Badge, Heading, ioLabels, purposes, TypeIcon } from "./visual";

export interface OutputPanelProps {
  node: FlowNode;
  definition: FlowDefinition;
  disabled?: boolean;
  onChange: (node: FlowNode) => void;
  onSelect: (id: string, tab?: "inputs" | "prompt" | "outputs", portId?: string) => void;
  expandedPort?: string;
  onExpandedPortChange?: (id: string) => void;
}

function hostContractCopy(node: FlowNode): string {
  if (node.id === "scan") return "宿主校验入口账本、引用与分页后封存；扫描原件和模型交付保持原样。";
  if (node.id.startsWith("evidence-")) return "宿主核验三域取证分页与完整引用后封存；不把分片摘要当成全量事实。";
  if (node.id === "extract") return "宿主校验候选、父链与覆盖回执后自动登记；登记台账和原始候选分别保留。";
  if (["prd", "lld", "db", "ui"].includes(node.id)) return "宿主写入并回读授权目录中的资料后封存；资料正文不被投影覆盖。";
  if (node.id === "report") return "宿主组装、保存并回读完整报告后发布投影；文件失败时保留正文和失败原因。";
  if (node.id === "score") return "宿主校验节点专用结果并生成只读投影；评分失败或低分不扣留已交付结果。";
  return "宿主校验节点专用交付并封存，原输出与受管文件保持可追溯。";
}

export function OutputPanel({
  node,
  definition,
  disabled,
  onChange,
  onSelect,
  expandedPort,
  onExpandedPortChange,
}: OutputPanelProps) {
  const io = getIO(node);
  const hostProjection = io.version === 1 && io.inputMode === "host" && io.outputMode === "host";
  const locked = Boolean(disabled || hostProjection);
  const [selected, setSelected] = useState(expandedPort ?? io.outputs[0]?.id ?? "");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<IOPort | null>(null);

  useEffect(() => {
    if (expandedPort) setSelected(expandedPort);
  }, [expandedPort]);

  const port = io.outputs.find(item => item.id === selected) ?? io.outputs[0];
  const review = node.type === "review";
  const choose = (id: string) => {
    setSelected(id);
    onExpandedPortChange?.(id);
  };
  const patch = (change: Partial<IOPort>) => {
    if (hostProjection || !port) return;
    onChange(setIO(node, {
      ...io,
      outputs: io.outputs.map(item => item.id === port.id ? { ...item, ...change } : item),
    }));
  };
  const updateField = (id: string, change: Partial<IOField>) => {
    if (!port) return;
    patch({ fields: (port.fields ?? []).map(field => field.id === id ? { ...field, ...change } : field) });
  };

  if (node.config.coordinationRole === "planner") {
    const config = definition.nodes.find(item => item.type === "start")?.config.collaboration as {
      featureId?: string;
      maxCalls?: number;
    } | undefined;
    return <>
      <Heading action={<Badge kind="handoff">需人工批准</Badge>}>固定输出</Heading>
      <section className="co-proposal">
        <div className="co-source">
          <TypeIcon kind="planner" />
          <div><b>后续计划提案</b><small>JSON · PlanPatchV1</small></div>
        </div>
        <p>只提交一份提案，不用作分支判断或最终交付。</p>
      </section>
      <Heading>提案内容</Heading>
      <dl className="co-grid">
        <dt>范围</dt>
        <dd>{config?.featureId || "待填写特性编号"} · 本次运行</dd>
        <dt>变更说明</dt>
        <dd>目标、理由、拟调整的步骤</dd>
        <dt>调用预留</dt>
        <dd>从本次运行的 {config?.maxCalls ?? "—"} 次上限中扣除</dd>
      </dl>
      <Heading>可提出的调整</Heading>
      <div className="co-permission">
        <b>追加执行步骤</b>
        <p className="hint">仅限普通顺序路径，沿用已授权节点的执行器、模型、权限和资料范围。</p>
        <b>修订尚未开始的执行节点</b>
        <p className="hint">只调整名称和提示词，保留所有人工确认步骤。</p>
      </div>
      <div className="co-foot">
        <Icon name="shieldCheck" />
        <span>由运行详情审批，仅修改当次计划。拒绝后沿用原计划，流程定义不变。</span>
      </div>
      <button type="button" className="text-link" onClick={() => onSelect(node.id, "prompt")}>
        编辑协调提示词 <Icon name="chevronRight" />
      </button>
    </>;
  }

  const users = port ? portUsers(definition, node.id, port.id) : [];
  const add = (kind: IOKind) => {
    if (hostProjection) return;
    let item = newPort(kind, io.outputs.length);
    if (review && kind === "json") {
      item = {
        ...item,
        fields: [{ id: crypto.randomUUID(), name: "verdict", type: "string", required: true }],
      };
    }
    onChange(setIO(node, { ...io, outputs: [...io.outputs, item] }));
    choose(item.id);
    setAdding(false);
  };

  return <>
    {hostProjection && <>
      <div className="host-mode-banner">
        <Icon name="shieldCheck" />
        <span>
          <b>宿主输出投影</b>
          <small>模型与宿主专用结果先完成校验、封存；下游只消费这次运行的不可变投影。</small>
        </span>
        <Badge kind="final">原输出不改写</Badge>
      </div>
      <div className="projection-flow" aria-label="宿主输出投影关系">
        <div><span>模型原始交付</span><b>节点专用合同</b><small>保留原文、报告或回执</small></div>
        <Icon name="arrowRight" />
        <div className="projected"><span>宿主校验封存</span><b>{node.title}</b><small>hash · 版本 · 回读回执</small></div>
        <Icon name="arrowRight" />
        <div><span>运行产物投影</span><b>{port?.name || "已声明端口"}</b><small>供下游输入与条件读取</small></div>
      </div>
    </>}

    <Heading action={
      <button type="button" className="add" disabled={locked} onClick={() => setAdding(true)}>
        <Icon name="plus" />添加输出
      </button>
    }>
      输出产物 <Badge>{io.outputs.length}</Badge>
    </Heading>
    <div className="port-list">
      {io.outputs.map(item => <button
        type="button"
        key={item.id}
        className="port-choice"
        aria-pressed={item.id === port?.id}
        onClick={() => choose(item.id)}
      >
        <TypeIcon kind={item.kind} />
        <b>{item.name || "未命名输出"}</b>
        {hostProjection && <Badge kind="final">宿主投影</Badge>}
        <Badge kind={item.purpose}>{purposes[item.purpose]}</Badge>
        <Icon name="chevronRight" />
      </button>)}
    </div>
    {!port && <p className="empty">{node.config.io ? "尚未声明输出产物。" : "当前节点沿用原有输出协议。添加后可声明多个文档、JSON 或运行记忆。"}</p>}
    {port && <section className="port-detail" data-port-id={port.id}>
      {hostProjection && <div className="host-port-source">
        <span>来源</span><b>宿主从已校验原件与回执派生</b>
        <span>下游</span><b>输入绑定、网关条件与结束交付清单</b>
      </div>}
      <div className="fields">
        <label>输出名称<input aria-label="输出名称" value={port.name} disabled={locked} onChange={event => patch({ name: event.target.value })} /></label>
        <label>引用名<input aria-label="输出引用名" value={port.alias} disabled={locked} onChange={event => patch({ alias: event.target.value })} /></label>
      </div>
      <div className="fields purpose">
        <label>用途{
          port.kind === "memory"
            ? <span className="scope">本次运行 · 节点交接</span>
            : <select aria-label="输出用途" value={port.purpose} disabled={locked} onChange={event => patch({ purpose: event.target.value as IOPort["purpose"] })}>
              <option value="intermediate">中间产物</option>
              <option value="final">最终交付</option>
            </select>
        }</label>
        <label className="check">
          <input type="checkbox" checked={port.required} disabled={locked} onChange={event => patch({ required: event.target.checked })} />
          必须产出
        </label>
      </div>
      {port.kind === "json" && <div className="schema">
        <div className="schema-row labels"><span>字段名</span><span>类型</span><span>必填</span><span /></div>
        {(port.fields ?? []).map((field, index) => <div className="schema-row" key={field.id}>
          <input aria-label={`字段 ${index + 1} 名称`} value={field.name} disabled={locked} onChange={event => updateField(field.id, { name: event.target.value })} />
          <select aria-label={`字段 ${index + 1} 类型`} disabled={locked} value={field.type} onChange={event => updateField(field.id, { type: event.target.value as IOField["type"] })}>
            {["string", "boolean", "number", "object", "array"].map(type => <option value={type} key={type}>{type}</option>)}
          </select>
          <input type="checkbox" aria-label={`字段 ${index + 1} 必填`} checked={field.required} disabled={locked} onChange={event => updateField(field.id, { required: event.target.checked })} />
          <button type="button" className="icon danger" aria-label={`删除字段 ${field.name}`} disabled={locked} onClick={() => patch({ fields: (port.fields ?? []).filter(item => item.id !== field.id) })}>
            <Icon name="x" />
          </button>
        </div>)}
        <button type="button" className="text-link" disabled={locked} onClick={() => patch({
          fields: [...(port.fields ?? []), {
            id: crypto.randomUUID(),
            name: review ? "passed" : `field_${(port.fields?.length ?? 0) + 1}`,
            type: review ? "boolean" : "string",
            required: true,
          }],
        })}>
          <Icon name="plus" />添加字段
        </button>
        <p className="hint">
          {hostProjection
            ? "字段含义和类型由宿主已封存回执派生，可用于下游替换变量与类型化条件；模型不能自报成功。"
            : review
              ? "评审节点可发布 verdict、passed、summary、issues、votes 及计数等宿主汇总字段。"
              : "下游可按字段绑定输入或配置类型化条件。"}
        </p>
      </div>}
      {port.kind === "document" && <>
        <div className="fields">
          <label>文档格式<select aria-label="文档格式" disabled={locked} value={port.format ?? "Markdown"} onChange={event => {
            const format = event.target.value as IOPort["format"];
            const suffix = { Markdown: ".md", DOCX: ".docx", PDF: ".pdf", HTML: ".html" }[format ?? "Markdown"];
            const path = (port.path || "output.md").replace(/\.[^./\\]+$/, "") + suffix;
            patch({ format, path });
          }}>
            {(review ? ["Markdown", "HTML"] : ["Markdown", "DOCX", "PDF", "HTML"]).map(format => <option key={format}>{format}</option>)}
          </select></label>
          <label>保存范围<select aria-label="保存范围" value={port.location ?? "run"} disabled={locked} onChange={event => patch({ location: event.target.value as IOPort["location"] })}>
            <option value="run">本次运行</option>
            <option value="project">项目授权目录</option>
          </select></label>
        </div>
        <label>预期相对路径<input aria-label="预期相对路径" disabled={locked} value={port.path ?? ""} onChange={event => patch({ path: event.target.value })} /></label>
        <p className="hint">
          {hostProjection
            ? "只有宿主写入与回读均成功后才可被下游消费；投影不会覆盖原文件。"
            : review
              ? "评审节点由宿主汇总成员意见与结论，支持 Markdown 或 HTML；不会覆盖已有文件。"
              : "实际文件由宿主按本次运行的版本保存；不会因修改声明覆盖已有文件。"}
        </p>
      </>}
      {port.kind === "memory" && <>
        <h4>{hostProjection ? "投影的记忆层" : "写入的记忆层"}</h4>
        <div className="layer-grid">
          {layers.map(layer => <label key={layer.id} className={`layer ${(port.layers ?? []).includes(layer.id) ? "chosen" : ""}`}>
            <input type="checkbox" disabled={locked} checked={(port.layers ?? []).includes(layer.id)} onChange={event => patch({
              layers: event.target.checked
                ? [...(port.layers ?? []), layer.id]
                : (port.layers ?? []).filter(id => id !== layer.id),
            })} />
            <span>{layer.title}<small>{layer.detail}</small></span>
          </label>)}
        </div>
        <p className="hint">仅交接所选层的索引、原件引用和封存回执。下游按需选取，不自动晋升为长期记忆。</p>
      </>}
      <Heading action={<Badge>{users.length} 处</Badge>}>使用位置</Heading>
      {users.length
        ? users.map((user, index) => <button
          type="button"
          className="consumer"
          key={index}
          onClick={() => onSelect(user.edgeId || user.nodeId || node.id, user.edgeId ? undefined : "inputs")}
        >
          <span>{user.label}</span>
          <Icon name="chevronRight" />
        </button>)
        : <p className="hint">尚无下游引用。</p>}
      <button type="button" className="text-link danger" disabled={locked} onClick={() => setRemoving(port)}>
        <Icon name="trash" />删除此输出
      </button>
      {hostProjection && <div className="host-lock">
        <Icon name="lock" />
        <span>{hostContractCopy(node)}</span>
      </div>}
    </section>}
    {adding && <DesignerDialog title="添加输出产物" onClose={() => setAdding(false)}>
      <p className="hint">同一节点可同时产出多项资料，每项有独立的引用和用途。</p>
      <div className="port-list">
        {Object.entries(ioLabels).map(([kind, label]) => <button type="button" className="port-choice" key={kind} onClick={() => add(kind as IOKind)}>
          <TypeIcon kind={kind} /><b>{label}</b><Icon name="plus" />
        </button>)}
      </div>
    </DesignerDialog>}
    {removing && <DesignerDialog
      title="删除此输出声明？"
      onClose={() => setRemoving(null)}
      actions={<>
        <button type="button" onClick={() => setRemoving(null)}>取消</button>
        <button type="button" className="danger-fill" onClick={() => {
          onChange(setIO(node, { ...io, outputs: io.outputs.filter(item => item.id !== removing.id) }));
          setRemoving(null);
        }}>删除声明</button>
      </>}
    >
      <p>将删除「{removing.name}」的输出声明，已有文件与历史产物保留。</p>
      <div className="co-impacts">
        {portUsers(definition, node.id, removing.id).map((user, index) => <div key={index}>
          <Icon name="link" /><span>{user.label}</span>
        </div>)}
      </div>
      <p className="hint">
        {portUsers(definition, node.id, removing.id).length
          ? "存在下游引用；保存前需要重新绑定，或撤销恢复。"
          : "此输出当前未被下游引用。"}
      </p>
    </DesignerDialog>}
  </>;
}
