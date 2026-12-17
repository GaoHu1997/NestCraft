import { useEffect, useId, useMemo, useState } from "react";
import { readRequirementSources, type RequirementNode, type RequirementSources } from "@/api";
import { loadRequirementManifest } from "./requirementLoadCache";
import type { RequirementScope } from "./requirement-orchestration";
import "./requirement-flow.css";

export type RequirementFlowPickerProps = {
  projectId: string;
  value: RequirementScope | null;
  onChange: (value: RequirementScope | null) => void;
  disabled: boolean;
};

export function RequirementFlowPicker({ projectId, value, onChange, disabled }: RequirementFlowPickerProps) {
  const fieldId = useId();
  const [kind, setKind] = useState<RequirementScope["kind"]>(value?.kind ?? "feature");
  const [nodes, setNodes] = useState<RequirementNode[]>([]);
  const [versions, setVersions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => { if (value) setKind(value.kind); }, [value?.kind]);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(null);
    void loadRequirementManifest(projectId).then(raw => {
      if (!current) return;
      const manifest = raw as Omit<RequirementSources, "sources"> & { complete?: boolean; sources: Array<RequirementSources["sources"][number] & { documentHash?: string | null }> };
      if (manifest.complete === false || manifest.sources.some(source => !!source.error)) throw new Error("需求来源未完整读取，请重新核对后选择。");
      const all = manifest.sources.flatMap(source => source.node ? [source.node] : []);
      if (new Set(all.map(node => node.entityId)).size !== all.length) throw new Error("需求编号重复，不能唯一确定关联范围。");
      setNodes(all);
      setVersions(Object.fromEntries(manifest.sources.flatMap(source => source.node && source.documentHash ? [[source.node.entityId, source.documentHash]] : [])));
    }).catch(reason => { if (current) { setNodes([]); setVersions({}); setError(String(reason)); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, revision]);
  const options = useMemo(() => nodes.filter(node => node.kind === kind || kind === "story" && node.kind === "bug"), [nodes, kind]);
  const missing = value?.kind === kind && !options.some(node => node.entityId === value.id);
  return <div className="requirement-flow-picker" aria-busy={loading}>
    <div className="requirement-flow-fields">
      <label htmlFor={`${fieldId}-kind`}>层级<select id={`${fieldId}-kind`} aria-label="需求层级" value={kind} disabled={disabled} onChange={event => { setKind(event.target.value as RequirementScope["kind"]); onChange(null); }}>
        <option value="epic">史诗</option><option value="feature">特性</option><option value="story">用户故事</option>
      </select></label>
      <label htmlFor={`${fieldId}-scope`}>范围（可选）<select id={`${fieldId}-scope`} aria-label="关联需求" value={value?.kind === kind ? value.id : ""} disabled={disabled || loading || !!error} onChange={event => onChange(event.target.value ? { kind, id: event.target.value, ...(versions[event.target.value] ? { version: versions[event.target.value] } : {}) } : null)}>
        <option value="">{loading ? "读取需求…" : "暂不关联"}</option>
        {missing && <option value={value.id}>{value.id}（当前未找到，请重新核对）</option>}
        {options.map(node => <option key={node.entityId} value={node.entityId}>{node.entityId} · {node.title}</option>)}
      </select></label>
    </div>
    {error && <div className="requirement-flow-error" role="alert">无法读取需求：{error}<button type="button" className="btn sm" disabled={disabled} onClick={() => setRevision(prior => prior + 1)}>重试</button></div>}
    {!loading && !error && !options.length && <p className="small muted">该层级暂无需求，可以暂不关联。</p>}
    {missing && !loading && !error && <p className="requirement-flow-error" role="alert">原选择已保留；生成时将由宿主重新核对当前来源。</p>}
  </div>;
}
