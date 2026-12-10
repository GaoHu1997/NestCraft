import { useEffect, useState } from 'react';

/** Monotonic timestamp captured by Reader at the opening action, before IPC. */
export function useOpenElapsed(active: boolean, startedAt: number) {
  const now = () => Math.max(0, Math.floor((performance.now() - startedAt) / 1000));
  const [seconds, setSeconds] = useState(now);
  useEffect(() => {
    if (!active) { setSeconds(0); return; }
    setSeconds(now());
    const timer = window.setInterval(() => setSeconds(now()), 250);
    return () => window.clearInterval(timer);
  }, [active, startedAt]);
  return active ? seconds : 0;
}
export function DocumentOpenWait({ title, detail, startedAt, onCancel, saving = false }: {
  title: string; detail?: string; startedAt: number; onCancel?: () => void; saving?: boolean;
}) {
  const seconds = useOpenElapsed(true, startedAt);
  return <div className="kw-onlyoffice-wait" aria-label="文档打开等待" aria-busy="true">
    <span className="spinner" aria-hidden="true" />
    <h2>{title}</h2>{detail && <p>{detail}</p>}
    <p className="elapsed" aria-hidden="true">已等待 {seconds} 秒</p>
    {seconds >= 30 && <p className="slow">仍在处理，可取消后重试</p>}
    <div className="actions">{saving ? <span className="muted">保存中，不可取消</span> : onCancel && <button className="btn" onClick={onCancel}>取消打开</button>}</div>
  </div>;
}
