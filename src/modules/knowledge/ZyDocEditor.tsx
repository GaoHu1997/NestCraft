import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Editor, Toolbar } from "@wangeditor/editor-for-react";
import type { IDomEditor, IEditorConfig, IToolbarConfig } from "@wangeditor/editor";
import "@wangeditor/editor/dist/css/style.css";
import "./zy-doc.css";
import { exportKnowledgeWord, safeKnowledgeHtml } from "./knowledgeHtmlUtils";

export { exportKnowledgeWord, safeKnowledgeHtml };

const toolbarConfig: Partial<IToolbarConfig> = { excludeKeys: ["fullScreen", "emotion", "|", "lineHeight", "fontFamily"] };
export function ZyDocEditor(props: { body: string; editing: boolean; onChange: (value: string) => void; onFlush: () => void; onComposition: (value: boolean) => void; onUploadImage: (file: File) => Promise<string> }) {
  const latest = useRef(props); latest.current = props;
  const [editor, setEditor] = useState<IDomEditor | null>(null);
  const initial = useRef<string>();
  if (initial.current === undefined) {
    const clean = safeKnowledgeHtml(props.body, true);
    const html = new DOMParser().parseFromString(clean, "text/html");
    html.querySelectorAll("[src],[poster]").forEach(el => {
      for (const attr of ["src", "poster"]) if (/^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(el.getAttribute(attr) ?? "")) el.removeAttribute(attr);
    });
    initial.current = html.body.innerHTML || "<p><br></p>";
  }
  const editorConfig = useMemo<Partial<IEditorConfig>>(() => ({
    placeholder: "开始写作",
    scroll: false,
    MENU_CONF: { uploadImage: {
      maxFileSize: 25 * 1024 * 1024,
      async customUpload(file: File, insertFn: (url: string, alt: string, href: string) => void) {
        const url = await latest.current.onUploadImage(file);
        if (latest.current.editing) insertFn(url, file.name, url);
      },
    }, uploadVideo: { maxFileSize: 25 * 1024 * 1024, async customUpload(file: File, insertFn: (url: string) => void) {
      const url = await latest.current.onUploadImage(file);
      if (latest.current.editing) insertFn(url);
    } } },
    customPaste(editor, event) { event.preventDefault(); editor.insertText(event.clipboardData?.getData("text/plain") ?? ""); return false; },
  }), []);
  useLayoutEffect(() => { if (props.editing) editor?.enable(); else editor?.disable(); }, [props.editing, editor]);
  useEffect(() => () => { editor?.destroy(); }, [editor]);
  return <section className="kb-html-editor" hidden={!props.editing}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) props.onFlush(); }}
    onCompositionStart={() => props.onComposition(true)} onCompositionEnd={() => setTimeout(() => latest.current.onComposition(false), 30)}>
    <div className="kb-format-bar"><Toolbar editor={editor} defaultConfig={toolbarConfig} mode="default" /></div>
    <div className="kb-html-paper"><Editor defaultConfig={editorConfig} defaultHtml={initial.current} mode="default"
      onCreated={setEditor} onChange={instance => { if (latest.current.editing && instance.operations.some(op => op.type !== "set_selection")) latest.current.onChange(instance.getHtml()); }} /></div>
  </section>;
}

export default ZyDocEditor;
