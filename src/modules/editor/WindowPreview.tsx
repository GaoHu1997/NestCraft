import { useEffect, useRef, useState } from "react";
import type { Text } from "@codemirror/state";
import * as perf from "@/api/editor-performance";

const BUFFER_BLOCK = 32768;
const HISTORY_LIMIT = 32;

interface WindowPage {
  ordinal: number;
  text: string;
  range: string;
  nextCursor: string | null;
  eof: boolean;
  bufferStart: number | null;
  bufferEnd: number | null;
}

export function WindowPreview({ rootUri, path, buffer, onClose, showClose = true }: { rootUri: string; path: string; buffer?: Text; onClose: () => void; showClose?: boolean }) {
  const lease = useRef<perf.DocumentInfo | null>(null);
  const history = useRef<WindowPage[]>([]);
  const pageIndex = useRef(-1);
  const sequence = useRef(0);
  const [text, setText] = useState("");
  const [range, setRange] = useState("");
  const [loading, setLoading] = useState(true);
  const [canPrevious, setCanPrevious] = useState(false);
  const [canNext, setCanNext] = useState(false);
  const [position, setPosition] = useState("");
  const [error, setError] = useState("");
  const view = useRef<HTMLPreElement>(null);

  const showPage = (index: number) => {
    const page = history.current[index];
    if (!page) return;
    pageIndex.current = index;
    setText(page.text);
    setRange(page.range);
    setCanPrevious(index > 0);
    setCanNext(index < history.current.length - 1 || page.nextCursor !== null || (buffer !== undefined && page.bufferEnd !== null && page.bufferEnd < buffer.length));
    setPosition(`第 ${page.ordinal} 段`);
    if (view.current) view.current.scrollTop = 0;
  };

  const appendPage = (page: Omit<WindowPage, "ordinal">) => {
    history.current = history.current.slice(0, pageIndex.current + 1);
    const ordinal = (history.current[pageIndex.current]?.ordinal ?? 0) + 1;
    history.current.push({ ...page, ordinal });
    if (history.current.length > HISTORY_LIMIT) history.current.shift();
    pageIndex.current = history.current.length - 1;
    showPage(pageIndex.current);
  };

  const readPage = async () => {
    const seq = sequence.current;
    setLoading(true); setError("");
    try {
      if (pageIndex.current >= 0 && pageIndex.current < history.current.length - 1) {
        showPage(pageIndex.current + 1);
        return;
      }
      if (buffer) {
        const previous = history.current[pageIndex.current];
        const start = previous?.bufferEnd ?? 0;
        let end = Math.min(buffer.length, start + BUFFER_BLOCK);
        if (end < buffer.length) {
          const tail = buffer.sliceString(Math.max(start, end - 1), end).charCodeAt(0);
          if (tail >= 0xd800 && tail <= 0xdbff) end--;
        }
        appendPage({
          text: buffer.sliceString(start, end),
          range: `当前缓冲字符 ${start}–${end} / ${buffer.length}`,
          nextCursor: end < buffer.length ? String(end) : null,
          eof: end === buffer.length,
          bufferStart: start,
          bufferEnd: end,
        });
        return;
      }
      const current = lease.current;
      const previous = history.current[pageIndex.current];
      const cursor = previous?.nextCursor ?? current?.initialCursor ?? null;
      if (!current || cursor === null) return;
      const data = await perf.readWindow(rootUri, current.docId, current.revision, cursor);
      if (seq !== sequence.current) return;
      appendPage({
        text: data.text,
        range: `原件字节 ${data.sourceStartByte}–${data.sourceEndByte} / ${current.sizeBytes}`,
        nextCursor: data.nextCursor,
        eof: data.eof,
        bufferStart: null,
        bufferEnd: null,
      });
    } catch (e) {
      if (seq === sequence.current) {
        setError(`${String(e)}；当前窗口保持不变，可重试或关闭后重新打开。`);
      }
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  };

  const readPrevious = () => {
    setError("");
    showPage(pageIndex.current - 1);
  };

  useEffect(() => {
    const seq = ++sequence.current;
    history.current = [];
    pageIndex.current = -1;
    setText(""); setRange(""); setCanPrevious(false); setCanNext(false); setPosition(""); setError(""); setLoading(true);
    if (buffer) void readPage();
    else void perf.openDocument(rootUri, path).then(info => {
      if (sequence.current !== seq) {
        void perf.closeDocument(rootUri, info.docId).catch(() => {});
        return;
      }
      lease.current = info;
      void readPage();
    }).catch(e => { if (sequence.current === seq) { setError(String(e)); setLoading(false); } });
    return () => { sequence.current++; const old = lease.current; lease.current = null; if (old) void perf.closeDocument(rootUri, old.docId).catch(() => {}); };
  }, [rootUri, path, buffer]);
  return <div className="cda-window"><div className="cda-window-tools"><span>只读窗口 · {buffer ? "当前编辑草稿仍保留" : "大文件按需读取"} · {range}</span><span className="spacer" />{position && <span className="cda-window-position">{position}</span>}{showClose && <button className="btn sm" onClick={onClose}>{buffer ? "返回编辑" : "关闭窗口"}</button>}<button className="btn sm" disabled={loading || !canPrevious} onClick={readPrevious}>上一段</button><button className="btn sm" disabled={loading || !canNext} onClick={() => void readPage()}>下一段</button></div>
    <div className="cda-window-note">当前片段独立渲染；未加载的其余正文不会进入编辑器或 Markdown 解析器。最近 32 段保留为有界缓存。</div>
    {error && <div className="cda-perf-notice error" role="alert">{error}</div>}{loading && <div className="cda-perf-notice" role="status">正在读取窗口…</div>}<pre ref={view} className="cda-window-text" tabIndex={0}>{text}</pre>
  </div>;
}
