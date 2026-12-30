import { useId, useMemo, useState } from "react";
import { Modal } from "@/components/ui";
import { defaultEffortForModel, defaultPermissionForExecutor, executorModels, findExecutor, findExecutorModel, modelEfforts, modelIdentity, parseModelIdentity, validPermission } from "./executors";
import type { FlowNode, NodeExecutorOverride, NodeRun, OrchestrationExecutor } from "./types";

/** CR-222：失败运行续跑 / 节点重跑时，为本次要重新执行的执行节点改配 CLI、模型与思考等级。 */
export interface RetryTargetRow {
  snapshot: FlowNode;
  current: NodeRun;
}

interface DraftRow {
  nodeId: string;
  title: string;
  nextAttempt: number;
  original: { cli: string; providerId: string; model: string; effort: string; permission: string };
  cli: string;
  providerId: string;
  model: string;
  effort: string;
  permission: string;
}

function normalizePermission(executors: OrchestrationExecutor[], cli: string, permission: string): string {
  const executor = findExecutor(executors, cli);
  if (!executor) return permission;
  return validPermission(executor, permission) || defaultPermissionForExecutor(executor);
}

function draftFrom(executors: OrchestrationExecutor[], row: RetryTargetRow): DraftRow {
  const config = (row.current.config && typeof row.current.config === "object" ? row.current.config : row.snapshot.config) ?? {};
  const cli = typeof config.cli === "string" ? config.cli : "";
  const providerId = typeof config.providerId === "string" ? config.providerId : "";
  const model = typeof config.model === "string" ? config.model : "";
  const effort = typeof config.effort === "string" ? config.effort : "";
  const rawPermission = typeof config.permission === "string" ? config.permission : "";
  const permission = normalizePermission(executors, cli, rawPermission);
  return { nodeId: row.current.nodeId, title: row.current.title || row.snapshot.title, nextAttempt: row.current.attempt + 1, original: { cli, providerId, model, effort, permission: rawPermission }, cli, providerId, model, effort, permission };
}

function rowState(executors: OrchestrationExecutor[], draft: DraftRow) {
  const executor = findExecutor(executors, draft.cli);
  const modelOptions = executorModels(executor);
  const model = findExecutorModel(executor, draft.providerId, draft.model);
  const effortOptions = modelEfforts(model);
  const effortOk = !draft.effort || effortOptions.includes(draft.effort);
  const permissions = executor?.permissions ?? [];
  const permissionOk = !draft.permission || permissions.some(option => option.id === draft.permission);
  const available = !!executor?.available && modelOptions.length > 0;
  return { executor, modelOptions, model, effortOptions, effortOk, permissionOk, available, valid: available && !!model && effortOk && permissionOk };
}

export function RunRetryDialog({ mode, rows, executors, busy, error, onCancel, onSubmit }: {
  mode: "continue" | "retry" | "resume";
  rows: RetryTargetRow[];
  executors: OrchestrationExecutor[];
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (overrides: NodeExecutorOverride[]) => void | Promise<void>;
}) {
  const prefix = useId();
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>(() => Object.fromEntries(rows.map(row => [row.current.nodeId, draftFrom(executors, row)])));
  const states = useMemo(() => Object.fromEntries(rows.map(row => [row.current.nodeId, rowState(executors, drafts[row.current.nodeId] ?? draftFrom(executors, row))])), [rows, executors, drafts]);
  const invalidCount = rows.filter(row => !states[row.current.nodeId]?.valid).length;
  const anyCandidate = executors.some(executor => executor.available && executor.models.length > 0);
  const actionLabel = mode === "continue" ? "按所选配置续跑" : mode === "retry" ? "按所选配置重跑" : "按所选配置继续";

  const update = (row: RetryTargetRow, patch: Partial<DraftRow>) => {
    setDrafts(previous => {
      const current = previous[row.current.nodeId] ?? draftFrom(executors, row);
      return { ...previous, [row.current.nodeId]: { ...current, ...patch } };
    });
  };
  const changeCli = (row: RetryTargetRow, cli: string) => {
    const current = drafts[row.current.nodeId] ?? draftFrom(executors, row);
    const executor = findExecutor(executors, cli);
    const model = executorModels(executor)[0];
    update(row, {
      cli,
      providerId: model?.providerId ?? "",
      model: model?.modelId ?? "",
      effort: defaultEffortForModel(model),
      permission: normalizePermission(executors, cli, current.permission),
    });
  };
  const changeModel = (row: RetryTargetRow, raw: string) => {
    const current = drafts[row.current.nodeId] ?? draftFrom(executors, row);
    const parsed = parseModelIdentity(raw);
    if (!parsed) return;
    const picked = findExecutorModel(findExecutor(executors, current.cli), parsed.providerId, parsed.modelId);
    if (!picked) return;
    update(row, { providerId: picked.providerId, model: picked.modelId, effort: defaultEffortForModel(picked) });
  };

  const submit = () => {
    if (busy || invalidCount > 0) return;
    const overrides: NodeExecutorOverride[] = [];
    for (const row of rows) {
      const draft = drafts[row.current.nodeId] ?? draftFrom(executors, row);
      const original = draft.original;
      const same = draft.cli === original.cli && draft.providerId === original.providerId && draft.model === original.model && draft.effort === original.effort && draft.permission === original.permission;
      if (same) continue;
      overrides.push({ nodeId: draft.nodeId, cli: draft.cli, providerId: draft.providerId, model: draft.model, effort: draft.effort, permission: draft.permission || null });
    }
    void onSubmit(overrides);
  };

  return <Modal title="重试执行配置" onClose={onCancel} width={640} footer={
    <>
      <button type="button" className="orch-btn" disabled={busy} onClick={onCancel}>取消</button>
      <button type="button" className="orch-btn primary" disabled={busy || invalidCount > 0 || (rows.length > 0 && !anyCandidate)} onClick={submit}>{busy ? "提交中…" : actionLabel}</button>
    </>
  }>
    <div className="cr143-retry-dialog" data-ui-version="UI-CR222-v1">
      <p className="orch-hint">仅为本次需要重新执行的节点选择可用 CLI 与模型；不影响已发布流程、草稿和已成功节点。</p>
      {rows.length === 0 && <p className="orch-hint">本次需要重新执行的节点不使用执行 CLI，将按原配置继续。</p>}
      {rows.length > 0 && !anyCandidate && <p className="orch-error" role="alert">当前没有可用的 CLI 或模型，请先在设置中配置后再重试。</p>}
      {rows.map(row => {
        const draft = drafts[row.current.nodeId] ?? draftFrom(executors, row);
        const state = states[row.current.nodeId];
        const originalLabel = `${draft.original.cli || "未记录"} · ${draft.original.model || "未记录"}${draft.original.effort ? ` · ${draft.original.effort}` : ""}`;
        const modelMissing = !!draft.model && !state.model;
        const modelValue = state.model ? modelIdentity(state.model) : `__stale__:${draft.model}`;
        const effortStale = !!draft.effort && !state.effortOptions.includes(draft.effort);
        const inputId = `${prefix}-${row.current.nodeId}`;
        return <section key={row.current.nodeId} className="cr143-retry-row" data-retry-node={row.current.nodeId} aria-label={`${draft.title} 重试配置`}>
          <header>
            <strong>{draft.title}</strong>
            <small>第 {draft.nextAttempt} 次尝试</small>
            <span className={state.valid ? "orch-hint" : "orch-error"} role={state.valid ? undefined : "alert"}>{state.valid ? `当前生效：${originalLabel}` : "当前不可用，请重新选择 CLI 与模型"}</span>
          </header>
          <div className="cr143-retry-fields">
            <div className="orch-field">
              <label htmlFor={`${inputId}-cli`}>CLI</label>
              <select id={`${inputId}-cli`} value={draft.cli} disabled={busy} onChange={event => changeCli(row, event.target.value)}>
                {!draft.cli && <option value="" disabled>请选择 CLI</option>}
                {!!draft.cli && !state.executor && <option value={draft.cli} disabled>{draft.cli}（当前不可用）</option>}
                {executors.map(executor => <option key={executor.id} value={executor.id} disabled={!executor.available}>{executor.displayName || executor.id}{executor.available ? "" : "（不可用）"}</option>)}
              </select>
            </div>
            <div className="orch-field">
              <label htmlFor={`${inputId}-model`}>模型</label>
              <select id={`${inputId}-model`} value={modelValue} disabled={busy || !state.executor} onChange={event => changeModel(row, event.target.value)}>
                {(!draft.model || modelMissing) && <option value={draft.model ? `__stale__:${draft.model}` : ""} disabled>{draft.model ? `${draft.model}（当前不可用）` : "请选择模型"}</option>}
                {state.modelOptions.map(option => <option key={`${option.providerId}:${option.modelId}`} value={modelIdentity(option)}>{option.displayName || option.modelId}</option>)}
              </select>
            </div>
            <div className="orch-field">
              <label htmlFor={`${inputId}-effort`}>思考等级</label>
              <select id={`${inputId}-effort`} value={effortStale ? `__stale__:${draft.effort}` : draft.effort} disabled={busy || !state.model} onChange={event => update(row, { effort: event.target.value.replace(/^__stale__:/, "") })}>
                {effortStale && <option value={`__stale__:${draft.effort}`} disabled>{draft.effort}（不支持）</option>}
                <option value="">默认</option>
                {state.effortOptions.map(level => <option key={level} value={level}>{level}</option>)}
              </select>
            </div>
          </div>
        </section>;
      })}
      {invalidCount > 0 && <p className="orch-error" role="alert">请为 {invalidCount} 个节点选择可用的 CLI 与模型。</p>}
      {error && <p className="orch-error" role="alert">{error}</p>}
    </div>
  </Modal>;
}
