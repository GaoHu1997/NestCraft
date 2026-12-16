import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import { ReverseReviewPanel, type ReverseReviewDecisionInput } from "./ReverseReviewPanel";
import type { ReverseReconcileDecision, ReverseReconcilePlan, ReverseReconcileReceipt, ReverseReconcileSnapshot } from "./types";

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function toDecisions(decisions: ReverseReviewDecisionInput[]): ReverseReconcileDecision[] {
  return decisions.map(decision => ({ ...decision }));
}

function validSnapshot(value: ReverseReconcileSnapshot, projectId: string, runId: string): void {
  if (value.projectId !== projectId || value.runId !== runId || !Array.isArray(value.items) || typeof value.reviewHash !== "string") {
    throw new Error("审核快照与当前项目或运行记录不匹配。");
  }
}

export function ReverseReviewHost({ projectId, runId, visible, readOnly = false }: {
  projectId: string;
  runId: string;
  visible: boolean;
  readOnly?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<ReverseReconcileSnapshot | null>(null);
  const [plan, setPlan] = useState<ReverseReconcilePlan | null>(null);
  const [receipt, setReceipt] = useState<ReverseReconcileReceipt | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const epoch = useRef(0);
  const busy = useRef(false);

  const load = useCallback(async (isInitial = false) => {
    const currentEpoch = epoch.current;
    if (isInitial) setLoading(true);
    setError("");
    try {
      const value = await api.reverseReconcileCompare(projectId, runId);
      if (epoch.current !== currentEpoch) return;
      validSnapshot(value, projectId, runId);
      setSnapshot(value);
      setPlan(null);
      setReceipt(null);
      setNotice("");
    } catch (cause) {
      if (epoch.current === currentEpoch) setError(errorText(cause));
      throw cause;
    } finally {
      if (epoch.current === currentEpoch && isInitial) setLoading(false);
    }
  }, [projectId, runId]);

  useEffect(() => {
    const currentEpoch = ++epoch.current;
    setSnapshot(null);
    setPlan(null);
    setReceipt(null);
    setError("");
    setNotice("");
    if (!visible) return;
    setLoading(true);
    void api.reverseReconcileCompare(projectId, runId).then(value => {
      if (epoch.current !== currentEpoch) return;
      validSnapshot(value, projectId, runId);
      setSnapshot(value);
    }).catch(cause => {
      if (epoch.current === currentEpoch) setError(errorText(cause));
    }).finally(() => {
      if (epoch.current === currentEpoch) setLoading(false);
    });
    return () => { if (epoch.current === currentEpoch) epoch.current++; };
  }, [projectId, runId, visible]);

  const save = useCallback(async (decisions: ReverseReviewDecisionInput[]) => {
    if (!snapshot || busy.current) throw new Error("审核快照尚未就绪，或另一个操作仍在执行。");
    const currentEpoch = epoch.current;
    busy.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    setPlan(null);
    setReceipt(null);
    try {
      const value = await api.reverseReconcileSave(projectId, runId, snapshot.reviewHash, toDecisions(decisions));
      if (epoch.current !== currentEpoch) throw new Error("项目或运行记录已切换，旧审核结果已丢弃。");
      validSnapshot(value, projectId, runId);
      setSnapshot(value);
      setNotice("审核决定已保存；候选内容尚未写入需求文件。");
    } catch (cause) {
      if (epoch.current === currentEpoch) setError(errorText(cause));
      throw cause;
    } finally {
      if (epoch.current === currentEpoch) { busy.current = false; setSaving(false); }
    }
  }, [projectId, runId, snapshot]);

  const prepare = useCallback(async (decisions: ReverseReviewDecisionInput[]) => {
    if (!snapshot || busy.current) throw new Error("审核快照尚未就绪，或另一个操作仍在执行。");
    const currentEpoch = epoch.current;
    busy.current = true;
    setPreparing(true);
    setError("");
    setNotice("");
    setPlan(null);
    setReceipt(null);
    try {
      const value = await api.reverseReconcilePrepare(projectId, runId, snapshot.reviewHash, toDecisions(decisions));
      if (epoch.current !== currentEpoch) throw new Error("项目或运行记录已切换，旧预览已丢弃。");
      if (value.projectId !== projectId || value.runId !== runId || value.reviewHash !== snapshot.reviewHash || value.state !== "prepared") {
        throw new Error("宿主返回的接纳计划与当前审核快照不匹配。");
      }
      if (!Array.isArray(value.targets) || value.targets.length === 0) throw new Error("没有生成任何可接纳的实际写入目标，请刷新审核结果并检查逐项决定。");
      setPlan(value);
      setNotice("宿主已生成绑定候选、源码、本地需求与原件哈希的真实写入计划。请核对完整目标正文后再确认。");
    } catch (cause) {
      if (epoch.current === currentEpoch) setError(errorText(cause));
      throw cause;
    } finally {
      if (epoch.current === currentEpoch) { busy.current = false; setPreparing(false); }
    }
  }, [projectId, runId, snapshot]);

  const apply = useCallback(async (prepared: ReverseReconcilePlan) => {
    if (busy.current || !plan || prepared.planId !== plan.planId || prepared.planHash !== plan.planHash) {
      throw new Error("接纳预览已变化或另一个操作仍在执行，请重新生成预览。");
    }
    const currentEpoch = epoch.current;
    busy.current = true;
    setApplying(true);
    setError("");
    setNotice("");
    try {
      const result = await api.reverseReconcileApply(projectId, prepared.planId, prepared.planHash);
      if (epoch.current !== currentEpoch) throw new Error("项目或运行记录已切换，旧接纳回执已丢弃。");
      if (result.projectId !== projectId || result.runId !== runId || result.planId !== prepared.planId || result.planHash !== prepared.planHash) {
        throw new Error("写入回执与当前确认计划不匹配。");
      }
      setReceipt(result);
      if (result.state === "applied") {
        setNotice("宿主确认写入完成。正在重新读取需求树核对结果。");
        try {
          const updated = await api.reverseReconcileCompare(projectId, runId);
          if (epoch.current === currentEpoch) { validSnapshot(updated, projectId, runId); setSnapshot(updated); }
        } catch (cause) {
          if (epoch.current === currentEpoch) setError(`写入已完成，但无法刷新审核结果：${errorText(cause)}`);
        }
      } else {
        setNotice(`写入状态为「${result.state}」，不能视作接纳成功。请核对回执并在可恢复时执行对账。`);
      }
      return result;
    } catch (cause) {
      if (epoch.current === currentEpoch) setError(errorText(cause));
      throw cause;
    } finally {
      if (epoch.current === currentEpoch) { busy.current = false; setApplying(false); }
    }
  }, [projectId, runId, plan]);

  const reconcile = useCallback(async () => {
    if (busy.current) throw new Error("另一个操作仍在执行。");
    if (!receipt || !plan) throw new Error("没有可对账的写入计划。");
    const currentEpoch = epoch.current;
    busy.current = true;
    setReconciling(true);
    setError("");
    setNotice("");
    try {
      const result = await api.reverseReconcile(projectId, plan.planId, plan.planHash);
      if (epoch.current !== currentEpoch) throw new Error("项目或运行记录已切换，旧对账结果已丢弃。");
      if (result.projectId !== projectId || result.runId !== runId || result.planId !== plan.planId || result.planHash !== plan.planHash) {
        throw new Error("对账回执与当前写入计划不匹配。");
      }
      setReceipt(result);
      if (result.state === "applied") {
        setNotice("宿主对账确认所有目标均已落盘。正在重新读取需求树核对结果。");
        const updated = await api.reverseReconcileCompare(projectId, runId);
        if (epoch.current === currentEpoch) { validSnapshot(updated, projectId, runId); setSnapshot(updated); }
      } else {
        setNotice(`对账状态为「${result.state}」，仍有目标未确认完成。`);
      }
      return result;
    } catch (cause) {
      if (epoch.current === currentEpoch) setError(errorText(cause));
      throw cause;
    } finally {
      if (epoch.current === currentEpoch) { busy.current = false; setReconciling(false); }
    }
  }, [projectId, runId, plan, receipt]);

  return <ReverseReviewPanel
    snapshot={snapshot}
    plan={plan}
    receipt={receipt}
    loading={loading}
    error={error}
    notice={notice}
    saving={saving}
    preparing={preparing}
    applying={applying}
    reconciling={reconciling}
    readOnly={readOnly}
    onSaveDecisions={save}
    onPrepareSelection={prepare}
    onApplyPrepared={apply}
    onReconcile={reconcile}
    onRetry={() => { void load(true).catch(() => undefined); }}
  />;
}
