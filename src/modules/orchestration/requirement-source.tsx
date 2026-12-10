export interface RequirementBlocker { id: string; title: string; reasons: string[] }
export interface FlowRequirementSource { kind: string; id: string; name: string; members: string[]; blockers: RequirementBlocker[]; excluded: RequirementBlocker[] }

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" ? value : "";
function blockers(value: unknown): RequirementBlocker[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => { const source = record(item), id = text(source.storyId) || text(source.id); return { id, title: text(source.title) || id || "关联需求", reasons: strings(source.reasons).length ? strings(source.reasons) : ["尚未满足执行条件。"] }; });
}
export function readRequirementSource(value: unknown): FlowRequirementSource | null {
  if (value == null) return null;
  const source = record(value), scope = record(source.scope);
  const invalid = !Object.keys(source).length || !text(scope.id) || !text(scope.kind);
  const id = text(scope.id), name = text(scope.name) || text(scope.title) || text(source.name) || text(source.title) || id;
  return { kind: text(scope.kind), id, name, members: strings(source.planningStoryIds ?? source.storyIds), blockers: invalid ? [{ id, title: "关联需求", reasons: ["来源记录不完整，请在需求页面重新核对后生成流程。"] }] : blockers(source.executionBlockers), excluded: blockers(source.excluded) };
}
export function RequirementSourceDetails({ source }: { source: FlowRequirementSource }) {
  return <details className="orch-requirement-source" open><summary>关联需求范围</summary>
    <dl className="orch-source-info"><dt>需求层级</dt><dd>{{ epic: "史诗", feature: "特性", story: "用户故事" }[source.kind] ?? "需求"}</dd><dt>当前选择</dt><dd>{source.name}{source.name !== source.id && <small> {source.id}</small>}</dd><dt>规划成员</dt><dd>{source.members.join("、") || "暂无规划成员"}</dd></dl>
    {source.blockers.length ? <><p className="orch-note">流程草稿可以继续修改。以下条件补齐后才能运行：</p><ul className="orch-requirement-blockers">{source.blockers.map((blocker, index) => <li key={`${blocker.id}:${index}`}><b>{blocker.title}</b><ul>{blocker.reasons.map((reason, reasonIndex) => <li key={reasonIndex}>{reason}</li>)}</ul></li>)}</ul></> : <p className="orch-note">当前未发现执行阻断。运行前仍会重新核对范围、版本、设计和执行能力。</p>}
    {!!source.excluded.length && <><p className="orch-note">本次未纳入执行</p><ul>{source.excluded.map((item, index) => <li key={`${item.id}:${index}`}>{item.title}：{item.reasons.join("；")}</li>)}</ul></>}
  </details>;
}
