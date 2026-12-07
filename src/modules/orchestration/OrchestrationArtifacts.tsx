import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "@/api";
import { fsReadFile } from "@/api";
import { Modal } from "@/components/ui";
import { artifacts } from "./api";
import type { Artifact } from "./types";
import "./orchestration.css";

const artifactTime = (time: number) => {
  const date = new Date(time), pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 独立磁盘草稿，与原办公会话内仿真成果分别标明来源。 */
export function OrchestrationArtifacts({ project, active }: { project: Project; active: boolean }) {
  const [rows, setRows] = useState<Artifact[]>([]), [error, setError] = useState(""), [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<{ path: string; text: string } | null>(null), [opening, setOpening] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const load = useCallback(async () => { setLoading(true); setError(""); try { setRows(await artifacts(project.id)); } catch (e) { setError(String(e)); } finally { setLoading(false); } }, [project.id]);
  useEffect(() => { if (active) void load(); }, [active, load]);
  const open = async (item: Artifact, button: HTMLButtonElement) => { trigger.current = button; setOpening(true); setError(""); try { setPreview({ path: item.path, text: await fsReadFile(project.rootUri, item.path) }); } catch (e) { setError(String(e)); } finally { setOpening(false); } };
  const close = () => { setPreview(null); requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); };
  return <section className="orch-artifacts" aria-label="流程成果草稿">
    <div className="orch-artifact-section"><div className="orch-artifact-heading"><h2>流程成果草稿</h2><button className="orch-btn" onClick={() => void load()} disabled={loading}>刷新</button></div>
      <p className="orch-hint">本项目流程生成的新 Markdown 草稿；原件不覆盖。原生 Office 转换／导出未接入。</p>
      {error && <p className="orch-error" role="alert">{error}</p>}
      {loading ? <p className="orch-hint" role="status">读取草稿…</p> : rows.length ? rows.map(item => <div className="orch-artifact-row" key={`${item.runId}:${item.nodeRunId}:${item.path}`}><span className="orch-pill">草稿</span><span className="orch-artifact-path">{item.path}</span><span className="orch-hint">{artifactTime(item.createdAt)}</span><button className="orch-btn" disabled={opening} onClick={event => void open(item, event.currentTarget)}>查看正文</button></div>) : !error && <p className="orch-hint">尚无流程成果草稿。</p>}
    </div>
    {preview && <Modal title="流程成果草稿" onClose={close} width={800} footer={<button className="orch-btn" onClick={close}>关闭</button>}><div className="orch-dialog-content"><p className="orch-hint">{preview.path}</p><pre className="orch-artifact-preview">{preview.text}</pre></div></Modal>}
  </section>;
}
