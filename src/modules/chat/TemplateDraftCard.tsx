import { useState } from "react";
import * as orchApi from "@/modules/orchestration/api";
import type { TemplateDraftPreview, TemplatePreviewPayload } from "@/modules/orchestration/types";
import "./template-draft.css";

export function TemplateDraftCard({ preview, projectId }: { preview: TemplateDraftPreview; projectId?: string }) {
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "dismissed">("idle");
  const [message, setMessage] = useState("");
  const save = async () => {
    if (status === "saving") return;
    if (preview.scope === "project" && !projectId) {
      setMessage("缺少当前项目上下文，无法保存为项目模板。");
      return;
    }
    setStatus("saving"); setMessage("");
    try {
      const payload: TemplatePreviewPayload = { name: preview.name, scope: preview.scope, description: preview.description, steps: preview.steps, definition: preview.definition };
      const saved = await orchApi.templateConfirmPreview({ projectId: projectId ?? null, payload, previewHash: preview.previewHash });
      setStatus("saved");
      setMessage(`已保存为${saved.scope === "global" ? "全局模板" : "项目模板"}「${saved.name}」，可在模板管理中查看。`);
    } catch (cause) {
      setStatus("idle");
      setMessage(typeof cause === "string" ? cause : cause instanceof Error ? cause.message : String(cause));
    }
  };
  if (status === "dismissed") return null;
  return <section className="chat-template-draft" aria-label="AI 模板预览" data-preview-hash={preview.previewHash}>
    <header>
      <div><b>模板预览 · {preview.name}</b><span className={`chat-template-scope ${preview.scope}`}>{preview.scope === "global" ? "全局模板" : "项目模板"}</span></div>
      <small>{preview.scopeNotice}</small>
    </header>
    {preview.description && <p className="chat-template-desc">{preview.description}</p>}
    <ol>{preview.steps.map((step, index) => <li key={`${index}:${step}`}>{step}</li>)}</ol>
    {preview.warnings?.length > 0 && <div className="chat-template-warning">{preview.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>}
    {status === "saved" ? <p className="chat-template-saved" role="status">{message}</p> : <>
      {message && <p className="chat-template-error" role="alert">{message}</p>}
      <footer>
        <button type="button" className="primary" disabled={status === "saving"} onClick={() => void save()}>{status === "saving" ? "正在保存…" : preview.scope === "global" ? "确认保存全局模板" : "确认保存项目模板"}</button>
        <button type="button" disabled={status === "saving"} onClick={() => setStatus("dismissed")}>取消</button>
      </footer>
    </>}
  </section>;
}
