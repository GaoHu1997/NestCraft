import { useEffect, useState } from "react";
import { cronPreview } from "./api";
import { flowDateTime } from "./types";

export function CronEditor({ value, onChange, disabled }: { value: Record<string, unknown>; onChange: (value: Record<string, unknown>) => void; disabled: boolean }) {
  const trigger = String(value.trigger ?? "manual"), expression = String(value.cron ?? "0 9 * * 1-5");
  const [preview, setPreview] = useState<{ times: number[]; timezone: string; note: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const patch = (change: Record<string, unknown>) => onChange({ ...value, ...change });
  useEffect(() => {
    if (trigger !== "cron") return;
    let live = true;
    setLoading(true); setError(""); setPreview(null);
    const timer = window.setTimeout(() => { void cronPreview(expression).then(result => { if (live) setPreview(result); }).catch(e => { if (live) setError(String(e)); }).finally(() => { if (live) setLoading(false); }); }, 240);
    return () => { live = false; clearTimeout(timer); };
  }, [trigger, expression]);
  return <fieldset className="orch-fields" disabled={disabled}>
    <div className="orch-field"><label>触发方式</label><div className="orch-radio">{[["cron", "cron 定时"], ["manual", "手动"]].map(([key, label]) => <button key={key} type="button" className={trigger === key ? "on" : ""} aria-pressed={trigger === key} onClick={() => patch({ trigger: key, cron: expression })}>{label}</button>)}</div></div>
    {trigger === "cron" && <>
      <div className="orch-field"><label htmlFor="orch-cron">cron 表达式</label><input id="orch-cron" value={expression} aria-invalid={!!error} onChange={e => patch({ cron: e.target.value })} placeholder="0 18 * * 5" spellCheck={false} /><span className="orch-hint">5 字段：分 时 日 月 周，例如 0 18 * * 5 = 每周五 18:00</span>{error && <span className="orch-error" role="alert">{error}</span>}</div>
      <div className="orch-field"><label>未来 5 次运行（{preview?.timezone ?? "本机时区"}）</label>{loading ? <p className="orch-hint" role="status">计算时间…</p> : preview && <><ol className="orch-preview">{preview.times.map(time => <li key={time}>{flowDateTime(time)}</li>)}</ol>{!preview.times.length && <p className="orch-hint">表达式合法，但搜索范围内没有匹配日期。不存在的日期会跳过。</p>}</>}</div>
    </>}
    <div className="orch-field"><label htmlFor="orch-catchup">错过运行补偿</label><select id="orch-catchup" value={String(value.catchUp ?? "skip")} onChange={e => patch({ catchUp: e.target.value })}><option value="skip">跳过（默认）</option><option value="once">补跑一次</option></select></div>
    <div className="orch-field"><label htmlFor="orch-overlap">重叠处理</label><select id="orch-overlap" value={String(value.overlap ?? "skip")} onChange={e => patch({ overlap: e.target.value })}><option value="skip">运行中跳过本次</option><option value="queue">排队</option></select></div>
    {value.overlap === "queue" && <div className="orch-field"><label htmlFor="orch-queue">排队上限</label><input id="orch-queue" type="number" min={1} max={100} value={Number(value.queueLimit ?? 1)} onChange={e => patch({ queueLimit: Number(e.target.value) })} /></div>}
    <div className="orch-field"><label htmlFor="orch-total-time">单次运行时长上限（分）</label><input id="orch-total-time" type="number" min={1} max={1440} value={Number(value.maxRunMinutes ?? 120)} onChange={e => patch({ maxRunMinutes: Number(e.target.value) })} /></div>
    <div className="orch-field"><label htmlFor="orch-parallel">项目并发槽</label><input id="orch-parallel" type="number" min={1} max={8} value={Number(value.parallelism ?? 2)} onChange={e => patch({ parallelism: Number(e.target.value) })} /><span className="orch-hint">就绪节点超过槽数时显示等待执行槽；单节点超时在执行节点设置。</span></div>
    <div className="orch-note warn">当前阶段仅「应用运行期间」触发；关闭应用后不会按时执行（独立 runner 未实现）。</div>
  </fieldset>;
}
