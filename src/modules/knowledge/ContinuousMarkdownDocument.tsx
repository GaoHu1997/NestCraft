import { useEffect, useRef, useState } from 'react';
import { openFileView } from '@/api/knowledge-file-view';
import { kbPreviewRead, kbPreviewClose } from '@/api/knowledge-preview';
import { MarkdownContent } from './MarkdownContent';

type Props = React.ComponentProps<typeof MarkdownContent> & { libraryId: string; noteId: string; visible: boolean };
/** Large originals use revision-bound byte ranges; only the active reader retains the full source. */
export function ContinuousMarkdownDocument({ libraryId, noteId, visible, ...props }: Omit<Props, 'source'>) {
  const [source, setSource] = useState<string | null>(null), [error, setError] = useState(''), [loaded, setLoaded] = useState(0), [attempt, setAttempt] = useState(0);
  const epoch = useRef(0);
  useEffect(() => {
    const serial = ++epoch.current, requestId = crypto.randomUUID();
    let active = true;
    setSource(null); setError(''); setLoaded(0);
    if (!visible) return;
    void (async () => {
      const pieces: string[] = [];
      try {
        const view = await openFileView(libraryId, noteId, requestId);
        const size = Number(view.sizeBytes);
        if (!Number.isSafeInteger(size) || size < 0) throw new Error('文档字节范围无法精确表示');
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let offset = 0;
        while (offset < size) {
          if (!active || epoch.current !== serial) return;
          const range = await kbPreviewRead(libraryId, view.previewId, view.sourceRevision, offset, Math.min(256 * 1024, size - offset));
          const bytes = Uint8Array.from(atob(range.base64), c => c.charCodeAt(0));
          if (range.offset !== String(offset) || !bytes.length || offset + bytes.length > size) throw new Error('文档字节范围不一致，未显示混合版本');
          pieces.push(decoder.decode(bytes, { stream: true })); offset += bytes.length;
          if (active) setLoaded(offset);
        }
        pieces.push(decoder.decode());
        if (active && epoch.current === serial) {
          const text = pieces.join('');
          if (text.includes('\0')) throw new Error('文档含二进制内容，无法作为Markdown排版');
          setSource(text);
        }
      } catch (failure) { if (active && epoch.current === serial) setError(String(failure)); }
      finally { pieces.length = 0; await kbPreviewClose(libraryId, requestId).catch(() => {}); }
    })();
    return () => { active = false; epoch.current++; void kbPreviewClose(libraryId, requestId).catch(() => {}); };
  }, [libraryId, noteId, visible, attempt]);
  if (error) return <div role="alert"><p>文档读取失败：{error}</p><button className="btn" onClick={() => setAttempt(n => n + 1)}>重试</button></div>;
  if (source === null) return <div role="status">正在读取完整 Markdown… {Math.round(loaded / 1024)} KiB</div>;
  return <MarkdownContent {...props} compact={false} source={source} />;
}
