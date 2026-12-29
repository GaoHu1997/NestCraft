import { useId } from "react";
import type { ModelCandidate, SdkState } from "@/api";
import type { ReviewConfig, ReviewMember, ReviewRule } from "./review-types";
import { reviewRuleLabels } from "./review-types";
import { executorLabel, findExecutor, findExecutorModel, modelEfforts, modelIdentity, parseModelIdentity, permissionOptions, validPermission, type ExecutorSelection } from "./executors";
import type { OrchestrationExecutor } from "./types";
import "./review.css";

export interface ReviewInspectorProps {
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  disabled?: boolean;
  models?: ModelCandidate[];
  clis?: SdkState[];
  /** CR-155：来自 orchestration_capabilities 的同源执行器投影。 */
  executors?: OrchestrationExecutor[];
  /** 仅兼容旧保存字段，不再作为生产评审品牌白名单。 */
  reviewClis?: string[];
  compact?: boolean;
  /** 重构前分析等只读模板：成员固定规划模式，不允许改成写入权限。 */
  lockedPermission?: boolean;
}

const legacyModels = (models: ModelCandidate[] | undefined, cli: string) => (models ?? []).filter(model => model.protocol === (cli === "claude" ? "anthropic" : "openai"));
const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);

export function ReviewInspector({ value, onChange, disabled = false, models = [], clis = [], executors = [], compact = false, lockedPermission = false }: ReviewInspectorProps) {
  const prefix = useId();
  const config = value as unknown as Partial<ReviewConfig>;
  const members = Array.isArray(config.members) ? config.members : [];
  const rounds = config.rounds ?? 1;
  const rule = config.rule ?? "all_pass";
  const selectableExecutors = executors.filter(item => item.available && item.models.length > 0 && (!lockedPermission || item.permissions.some(permission => permission.id === "plan")));
  const patch = (changes: Partial<ReviewConfig>) => onChange({ ...value, ...changes });
  const patchMember = (id: string, changes: Partial<ReviewMember>) => patch({ members: members.map(member => member.id === id ? { ...member, ...changes } : member) });
  const addMember = () => {
    const executor = selectableExecutors[0];
    const model = executor?.models[0];
    const legacyCli = clis.find(cli => cli.enabled && cli.installState === "installed")?.id ?? "";
    const cli = executor?.id ?? (lockedPermission ? "" : legacyCli);
    patch({ members: [...members, { id: crypto.randomUUID(), cli, providerId: model?.providerId ?? "", model: model?.modelId ?? "", role: "", effort: model?.defaultEffort ?? "", permission: lockedPermission ? "plan" : executor ? executor.defaultPermission : undefined }] });
  };
  return <div className="orch-review-config" data-testid="review-inspector">
    <fieldset disabled={disabled}>
      <legend>评审成员（{members.length}，至少 2）</legend>
      {members.map((member, index) => {
        const executor = findExecutor(executors, member.cli);
        const available = executor ? (executor.available && executor.models.length > 0) : !!clis.find(cli => cli.id === member.cli && cli.enabled && cli.installState === "installed");
        const candidates = executor?.models ?? legacyModels(models, member.cli);
        const selectedModel = executor ? findExecutorModel(executor, member.providerId, member.model) : candidates.find(model => model.providerId === member.providerId && model.modelId === member.model);
        const effortOptions = modelEfforts(selectedModel);
        const staleEffort = !!member.effort && !effortOptions.includes(member.effort);
        const permissions = permissionOptions(executor);
        const selectedPermission = validPermission(executor, member.permission);
        const stalePermission = !!member.permission && !selectedPermission;
        return <div className="orch-review-member" key={member.id}>
          <span className={`orch-review-logo cli-${member.cli}`} aria-hidden="true">{(executorLabel(executor, member.cli || "?").slice(0, 1) || "?").toUpperCase()}</span>
          <div className="orch-review-member-fields">
            <label>{compact && <span>CLI</span>}<select aria-label={`成员 ${index + 1} CLI`} value={member.cli} onChange={event => patchMember(member.id, { cli: event.target.value })}>
              {!member.cli && <option value="" disabled>请选择 CLI</option>}
              {member.cli && !available && <option value={member.cli} disabled>{executorLabel(executor, member.cli)}（当前不可用）</option>}
              {(executors.length ? selectableExecutors : clis.filter(cli => cli.enabled && cli.installState === "installed").map(cli => ({ id: cli.id, displayName: cli.id, available: true, reason: null, models: legacyModels(models, cli.id), permissions: [], defaultPermission: "" }))).map(item => <option value={item.id} key={item.id}>{item.displayName}</option>)}
            </select></label>
            <label>{compact && <span>模型</span>}<select aria-label={`成员 ${index + 1} 模型`} value={modelKey(member.providerId, member.model)} onChange={event => { const identity = parseModelIdentity(event.target.value); if (identity) patchMember(member.id, { providerId: identity.providerId, model: identity.modelId }); }}>
              {!selectedModel && <option value={modelKey(member.providerId, member.model)} disabled>{member.model ? `${member.model}（不可用）` : "请选择模型"}</option>}
              {candidates.map(model => <option key={`${model.providerId}:${model.modelRowId}`} value={modelIdentity(model)}>{model.providerName} / {model.displayName || model.modelId}</option>)}
            </select></label>
            <label>{compact && <span>思考等级</span>}<select aria-label={`成员 ${index + 1} 思考等级`} value={member.effort ?? ""} aria-invalid={staleEffort} onChange={event => patchMember(member.id, { effort: event.target.value })}>
              {staleEffort && <option value={member.effort} disabled>{member.effort}（不支持）</option>}
              <option value="">默认</option>{effortOptions.map(level => <option key={level} value={level}>{level}</option>)}
            </select></label>
            {lockedPermission ? <label>{compact && <span>权限</span>}<input aria-label={`成员 ${index + 1} 权限`} readOnly value="规划模式 · 只读" /></label> : (permissions.length > 0 || stalePermission) && <label>{compact && <span>权限</span>}<select aria-label={`成员 ${index + 1} 权限`} value={member.permission ?? ""} aria-invalid={stalePermission} onChange={event => patchMember(member.id, { permission: event.target.value })}>
              {stalePermission && <option value={member.permission} disabled>{member.permission}（不支持）</option>}
              <option value="">默认（{executor?.defaultPermission || "未指定"}）</option>{permissions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select></label>}
            <label>{compact && <span>角色提示词</span>}<textarea aria-label={`成员 ${index + 1} 角色提示词`} placeholder="角色 / 提示词" value={member.role} maxLength={16000} rows={3} onChange={event => patchMember(member.id, { role: event.target.value })} /></label>
            {!available && <span className="orch-review-error">{executor?.reason || "执行器未通过会话资格检查，请修复后重试。"}</span>}
            {!selectedModel && <span className="orch-review-error">请在会话能力中选择当前执行器可用的模型，原选择已保留。</span>}
            {staleEffort && <span className="orch-review-error">当前模型不支持所选思考等级，请重新选择。</span>}
            {stalePermission && <span className="orch-review-error">当前执行器不支持所选权限，请重新选择。</span>}
            {!member.role.trim() && <span className="orch-review-error">请填写该成员的评审关注点。</span>}
          </div>
          <button className="orch-review-remove" type="button" aria-label={`移除成员 ${index + 1}`} title="移除" onClick={() => patch({ members: members.filter(item => item.id !== member.id) })}>×</button>
        </div>;
      })}
      <button className="orch-review-button" type="button" onClick={addMember} disabled={disabled || members.length >= 32}>＋ 添加成员</button>
      {members.length < 2 && <div className="orch-review-error" role="alert">运行前至少需要两位评审成员，当前草稿已保留。</div>}
      <div className="orch-review-field"><label htmlFor={`${prefix}-rounds`}>讨论轮数</label><select id={`${prefix}-rounds`} value={rounds} onChange={event => patch({ rounds: Number(event.target.value) })}>{[1, 2, 3].map(round => <option key={round} value={round}>{round} 轮{round === 1 ? "（默认）" : ""}</option>)}</select></div>
      <div className="orch-review-field"><label htmlFor={`${prefix}-rule`}>结论规则</label><select id={`${prefix}-rule`} value={rule} onChange={event => patch({ rule: event.target.value as ReviewRule })}>{Object.entries(reviewRuleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
      {rule === "chair" && <div className="orch-review-field"><label htmlFor={`${prefix}-chair`}>主席成员</label><select id={`${prefix}-chair`} value={config.chairId ?? ""} onChange={event => patch({ chairId: event.target.value || null })}><option value="">请选择主席</option>{members.map((member, index) => <option key={member.id} value={member.id}>{index + 1}. {member.cli} · {member.role || "待配置角色"}</option>)}</select>{!members.some(member => member.id === config.chairId) && <span className="orch-review-error">请选择一位已配置成员。</span>}</div>}
      <div className="orch-review-field"><label htmlFor={`${prefix}-tokens`}>预算上限（tokens）</label><input id={`${prefix}-tokens`} type="number" min={1} step={1} placeholder="未设置" value={config.maxTokens ?? ""} onChange={event => patch({ maxTokens: event.target.value === "" ? null : Number(event.target.value) })} /><span className="orch-review-hint">按返回用量累计，达到上限停止后续讨论并记为「未完成」；本轮并行调用可能超出阈值。</span></div>
      <div className="orch-review-field"><label htmlFor={`${prefix}-cost`}>费用上限</label><input id={`${prefix}-cost`} type="number" min={0.000001} step="any" placeholder="未设置；币种随供应商" value={config.maxCost ?? ""} onChange={event => patch({ maxCost: event.target.value === "" ? null : Number(event.target.value) })} /><span className="orch-review-hint">计量缺失时显示未知并停止后续讨论；不将未知记为零，也不保证单次调用绝不超额。</span></div>
    </fieldset>
    <div className="orch-review-note">调用上限：{members.length} 人 ×（1 次独立评审＋{rounds} 轮讨论）＝{members.length * (rounds + 1)} 次。结论规则合成不额外调用模型。缺席不计赞成。</div>
  </div>;
}
