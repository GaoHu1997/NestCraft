import { useEffect, useRef, useState } from "react";
import { Modal } from "@/components/ui";
import { serverHostKeyProbe, serverHostKeyRevoke, serverHostKeyTrust, type HostKeyChallenge } from "@/api";
import { errText } from "./serverErrors";

type IdentityProbeState = { phase: "loading" } | { phase: "error"; message: string };

export function HostKeyTrustDialog({ challenge, probeState, onClose, onTrusted, onRefresh, onRetry }: {
  challenge?: HostKeyChallenge | null;
  probeState?: IdentityProbeState | null;
  onClose: () => void;
  onTrusted?: () => void;
  onRefresh: (challenge: HostKeyChallenge) => void;
  onRetry?: () => void;
}) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localProbe, setLocalProbe] = useState<IdentityProbeState | null>(null);
  const alive = useRef(true);
  const operation = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; operation.current += 1; };
  }, []);
  useEffect(() => {
    if (!challenge) return;
    const expire = () => {
      setChecked(false);
      setLocalProbe({ phase: "error", message: "SSH 身份确认请求已过期，请重新探测" });
    };
    const remaining = challenge.expiresAt - Date.now();
    if (remaining <= 0) { expire(); return; }
    const timer = window.setTimeout(expire, remaining);
    return () => window.clearTimeout(timer);
  }, [challenge?.challengeId, challenge?.expiresAt]);
  const displayedProbe = probeState ?? localProbe;
  const changed = challenge?.status === "changed";
  const close = () => { operation.current += 1; onClose(); };
  const refresh = async () => {
    if (busy || !challenge) return;
    const seq = ++operation.current;
    setChecked(false); setBusy(true); setError(null); setLocalProbe({ phase: "loading" });
    try {
      const next = await serverHostKeyProbe({ ...challenge.target });
      if (!alive.current || seq !== operation.current) return;
      setLocalProbe(null);
      onRefresh(next);
    } catch (cause) {
      if (alive.current && seq === operation.current) setLocalProbe({ phase: "error", message: errText(cause) });
    } finally {
      if (alive.current && seq === operation.current) setBusy(false);
    }
  };
  const accept = async () => {
    if (busy || !checked || !challenge || !onTrusted || displayedProbe) return;
    if (challenge.expiresAt <= Date.now()) {
      setChecked(false);
      setLocalProbe({ phase: "error", message: "SSH 身份确认请求已过期，请重新探测" });
      return;
    }
    const seq = ++operation.current;
    setBusy(true); setError(null);
    try {
      if (changed) {
        await serverHostKeyRevoke(challenge.target.host, challenge.target.port, challenge.target.username, challenge.previousFingerprint ?? "");
        if (!alive.current || seq !== operation.current) return;
        setChecked(false); setLocalProbe({ phase: "loading" });
        const next = await serverHostKeyProbe({ host: challenge.target.host, port: challenge.target.port, username: challenge.target.username });
        if (!alive.current || seq !== operation.current) return;
        setLocalProbe(null);
        onRefresh(next);
      } else {
        await serverHostKeyTrust(challenge.challengeId, challenge.fingerprint);
        if (!alive.current || seq !== operation.current) return;
        onTrusted();
      }
    } catch (cause) {
      if (!alive.current || seq !== operation.current) return;
      const message = errText(cause);
      if (changed || /重新探测|过期/.test(message)) {
        setChecked(false);
        setLocalProbe({ phase: "error", message });
      } else setError(message);
    } finally { if (alive.current && seq === operation.current) setBusy(false); }
  };
  const footer = <>
    <button className="btn" onClick={close}>取消</button>
    {displayedProbe?.phase === "error" && <button className="btn" onClick={() => { if (probeState) onRetry?.(); else void refresh(); }} disabled={busy || (probeState ? !onRetry : !challenge)}>重试</button>}
    {challenge && !displayedProbe && <button className={`btn ${changed ? "danger" : "primary"}`} onClick={() => void accept()} disabled={!checked || busy}>{busy ? "处理中…" : changed ? "撤销旧信任" : "信任并继续"}</button>}
  </>;
  return <div className="srv-dialog srv-trust-dialog"><Modal title="确认主机身份" onClose={close} width={520} footer={footer}>
    <div className="srv-trust-content">
      <>
        {displayedProbe?.phase === "loading" ? <p>正在读取主机指纹…</p> : displayedProbe?.phase === "error" ? <p className="srv-trust-error" role="alert">{displayedProbe.message}</p> : challenge ? <>
          {changed ? <p className="srv-trust-warning">主机指纹已变化，连接已阻止。请先核实变更原因。</p> : <p>首次连接此主机。请通过可信渠道核对下列指纹后再确认。</p>}
          <dl><dt>主机</dt><dd>{challenge.target.username}@{challenge.target.host}:{challenge.target.port}</dd>{challenge.previousFingerprint && <><dt>原指纹</dt><dd>{challenge.previousFingerprint}</dd></>}<dt>当前指纹</dt><dd>{challenge.fingerprint}</dd></dl>
          <label><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} /><span>{changed ? "已通过可信渠道核对指纹，确认需要撤销旧信任" : "已通过可信渠道核对指纹"}</span></label>
          {error && <p className="srv-trust-error" role="alert">{error}</p>}
        </> : null}
      </>
    </div>
  </Modal></div>;
}
