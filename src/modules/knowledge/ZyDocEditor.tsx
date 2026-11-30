import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { Editor, Toolbar } from "@wangeditor/editor-for-react";
import type { IDomEditor, IEditorConfig, IToolbarConfig } from "@wangeditor/editor";
import "@wangeditor/editor/dist/css/style.css";
import "./zy-doc.css";

function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function storedZip(files: { name: string; data: Uint8Array }[]) {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (value: number) => Uint8Array.of(value & 255, (value >> 8) & 255);
  const u32 = (value: number) => Uint8Array.of(value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >> 24) & 255);
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = [u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(file.data.length), u32(file.data.length), u16(name.length), u16(0), name, file.data];
    const localBytes = local.reduce((sum, part) => sum + part.length, 0);
    const centralHeader = [u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(file.data.length), u32(file.data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name];
    parts.push(...local);
    central.push(...centralHeader);
    offset += localBytes;
  }
  const centralBytes = central.reduce((sum, part) => sum + part.length, 0);
  const end = [u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralBytes), u32(offset), u16(0)];
  const chunks = [...parts, ...central, ...end];
  const out = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const chunk of chunks) { out.set(chunk, cursor); cursor += chunk.length; }
  return out;
}
export function exportKnowledgeWord(title: string, page: HTMLElement | null) {
  const inner = page?.innerHTML || "";
  const html = `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Strict//EN" "http://www.w3.org/TR/html4/strict.dtd">\n<html lang="zh"><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8" /></head><body>${inner}</body></html>`;
  const encoder = new TextEncoder();
  const bytes = storedZip([
    { name: "[Content_Types].xml", data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="htm" ContentType="text/html"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`) },
    { name: "_rels/.rels", data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`) },
    { name: "word/document.xml", data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:altChunk r:id="htmlChunk"/></w:body></w:document>`) },
    { name: "word/_rels/document.xml.rels", data: encoder.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="htmlChunk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="afchunk.htm"/></Relationships>`) },
    { name: "word/afchunk.htm", data: encoder.encode(html) },
  ]);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title || "文档"}.docx`;
  link.click();
  URL.revokeObjectURL(url);
}

const toolbarConfig: Partial<IToolbarConfig> = { excludeKeys: ["fullScreen", "emotion", "|", "lineHeight", "fontFamily"] };
export function safeKnowledgeHtml(body: string, forEditing = false) {
  return DOMPurify.sanitize(body, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "iframe", "object", "embed", "form"], FORBID_ATTR: ["style", "srcset", "background"], ...(forEditing ? {} : { FORBID_TAGS: ["style", "iframe", "object", "embed", "form", "img", "video", "audio", "source"], FORBID_ATTR: ["style", "src", "srcset", "background", "href"] }) });
}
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
