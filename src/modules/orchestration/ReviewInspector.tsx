import { useId } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import type { ReviewConfig, ReviewMember, ReviewRule } from "./review-types";
import { reviewRuleLabels } from "./review-types";
import "./review.css";

export interface ReviewInspectorProps {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  disabled?: boolean;
  models: ModelCandidate[];
  clis: SdkState[];
  reviewClis?: string[];
}

function matchesCli(model: ModelCandidate, cli: string): boolean {
  return model.protocol === (cli === "claude" ? "anthropic" : "openai");
}
const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);

export function ReviewInspector({ value, onChange, disabled = false, models, clis, reviewClis = ["claude", "codex"] }: ReviewInspectorProps) {
  const prefix = useId();
  const config = value as unknown as Partial<ReviewConfig>;
  const members = Array.isArray(config.members) ? config.members : [];
  const rounds = config.rounds ?? 1;
  const rule = config.rule ?? "all_pass";
  const patch = (changes: Partial<ReviewConfig>) => onChange({ ...value, ...changes });
  const patchMember = (id: string, changes: Partial<ReviewMember>) => patch({ members: members.map(member => member.id === id ? { ...member, ...changes } : member) });
  const addMember = () => {
    const cli = clis.find(cli => cli.enabled && cli.installState === "installed" && reviewClis.includes(cli.id))?.id ?? reviewClis[0] ?? "claude";
    const model = models.find(model => matchesCli(model, cli));
    patch({ members: [...members, { id: crypto.randomUUID(), cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", role: "", effort: model?.defaultEffort ?? "" }] });
  };
  return <div className="orch-review-config" data-testid="review-inspector">
    <fieldset disabled={disabled}>
      <legend>评审成员（{members.length}，至少 2）</legend>
      {members.map((member, index) => {
        const available = clis.find(cli => cli.id === member.cli);
        const candidates = models.filter(model => matchesCli(model, member.cli));
        const selectedModel = candidates.find(model => model.providerId === member.providerId && model.modelId === member.model);
        return <div className="orch-review-member" key={member.id}>
          <span className={`orch-review-logo cli-${member.cli}`} aria-hidden="true">{member.cli.slice(0, 1).toUpperCase()}</span>
          <div className="orch-review-member-fields">
            <select aria-label={`成员 ${index + 1} CLI`} value={member.cli} onChange={event => {
              const cli = event.target.value;
              const model = models.find(candidate => matchesCli(candidate, cli));
              patchMember(member.id, { cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", effort: model?.defaultEffort ?? "" });
            }}>
              {["claude", "codex", "grok"].map(cli => {
                const sdk = clis.find(item => item.id === cli);
                const unavailable = !sdk?.enabled || sdk.installState !== "installed";
                const isolated = reviewClis.includes(cli);
                return <option value={cli} key={cli} disabled={unavailable || !isolated}>{cli}{unavailable ? "（未安装或未启用）" : !isolated ? "（评审隔离未接入）" : ""}</option>;
              })}
            </select>
            <select aria-label={`成员 ${index + 1} 模型`} value={modelKey(member.providerId, member.model)} onChange={event => {
              const [providerId, model] = JSON.parse(event.target.value) as [string, string];
              const candidate = candidates.find(item => item.providerId === providerId && item.modelId === model);
              patchMember(member.id, { providerId, model, effort: candidate?.defaultEffort ?? "" });
            }}>
              {!selectedModel && <option value={modelKey(member.providerId, member.model)} disabled>{member.model ? `${member.model}（不可用）` : "请选择模型"}</option>}
              {candidates.map(model => <option key={`${model.providerId}:${model.modelRowId}`} value={modelKey(model.providerId, model.modelId)}>{model.providerName} / {model.displayName || model.modelId}</option>)}
            </select>
            <input aria-label={`成员 ${index + 1} 角色提示词`} placeholder="角色 / 提示词" value={member.role} maxLength={16000} onChange={event => patchMember(member.id, { role: event.target.value })} />
            {(!available?.enabled || available.installState !== "installed") && <span className="orch-review-error">CLI 未安装或未启用，请到设置 → SDK 管理修复。</span>}
            {!selectedModel && <span className="orch-review-error">请在设置 → 模型配置可用的供应商与模型。</span>}
            {!member.role.trim() && <span className="orch-review-error">请填写该成员的评审关注点。</span>}
            {!reviewClis.includes(member.cli) && <span className="orch-review-error">此 CLI 的评审工具隔离尚未接入，无法启动此成员；可选择已支持的 CLI。</span>}
          </div>
          <button className="orch-review-remove" type="button" aria-label={`移除成员 ${index + 1}`} title="移除" onClick={() => patch({ members: members.filter(item => item.id !== member.id) })}>×</button>
        </div>;
      })}
      <button className="orch-review-button" type="button" onClick={addMember} disabled={disabled || members.length >= 32}>＋ 添加成员</button>
      {members.length < 2 && <div className="orch-review-error" role="alert">至少需要两位成员，无法保存。</div>}
      <div className="orch-review-field"><label htmlFor={`${prefix}-rounds`}>讨论轮数</label><select id={`${prefix}-rounds`} value={rounds} onChange={event => patch({ rounds: Number(event.target.value) })}>{[1, 2, 3].map(round => <option key={round} value={round}>{round} 轮{round === 1 ? "（默认）" : ""}</option>)}</select></div>
      <div className="orch-review-field"><label htmlFor={`${prefix}-rule`}>结论规则</label><select id={`${prefix}-rule`} value={rule} onChange={event => patch({ rule: event.target.value as ReviewRule })}>{Object.entries(reviewRuleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      {rule === "chair" && <div className="orch-review-field"><label htmlFor={`${prefix}-chair`}>主席成员</label><select id={`${prefix}-chair`} value={config.chairId ?? ""} onChange={event => patch({ chairId: event.target.value || null })}><option value="">请选择主席</option>{members.map((member, index) => <option key={member.id} value={member.id}>{index + 1}. {member.cli} · {member.role || "待配置角色"}</option>)}</select>{!members.some(member => member.id === config.chairId) && <span className="orch-review-error">请选择一位已配置成员。</span>}</div>}
      <div className="orch-review-field"><label htmlFor={`${prefix}-tokens`}>预算上限（tokens）</label><input id={`${prefix}-tokens`} type="number" min={1} step={1} placeholder="未设置" value={config.maxTokens ?? ""} onChange={event => patch({ maxTokens: event.target.value === "" ? null : Number(event.target.value) })} /><span className="orch-review-hint">按返回用量累计，达到上限停止后续讨论并记为「未完成」；本轮并行调用可能超出阈值。</span></div>
      <div className="orch-review-field"><label htmlFor={`${prefix}-cost`}>费用上限</label><input id={`${prefix}-cost`} type="number" min={0.000001} step="any" placeholder="未设置；币种随供应商" value={config.maxCost ?? ""} onChange={event => patch({ maxCost: event.target.value === "" ? null : Number(event.target.value) })} /><span className="orch-review-hint">计量缺失时显示未知并停止后续讨论；不将未知记为零，也不保证单次调用绝不超额。</span></div>
    </fieldset>
    <div className="orch-review-note">调用上限：{members.length} 人 ×（1 次独立评审＋{rounds} 轮讨论）＝{members.length * (rounds + 1)} 次。结论规则合成不额外调用模型。缺席不计赞成。</div>
  </div>;
}
