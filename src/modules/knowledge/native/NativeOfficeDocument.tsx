import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type UIEvent,
} from 'react';
import type { KnowledgeFileInfo } from '@/api';
import { DocumentOpenWait } from '../DocumentOpenWait';
import {
  closeNativeOffice,
  readNativeOfficeBytes,
  readXlsxMeta,
  readXlsxWindow,
  editXlsxCell,
  discardXlsxEdits,
  saveXlsx,
  openNativeOfficeSession,
  saveNativeOffice,
  type NativeOfficeView,
  type NativeXlsxCell,
  type NativeXlsxMeta,
  type NativeXlsxValue,
} from './session';
import { openWord, type WordBlock, type WordDocument, type WordFormat, type WordParagraph, type WordStyle, type WordText, type WordTextEdit } from './word';
import { drawNativeSlide, openNativePowerPoint, type NativeOpenPowerPoint, type NativeSlideElement, type NativeSlideFrame } from './powerpoint';
import './native-office.css';

export interface NativeOfficeHandle {
  close(): Promise<boolean>;
}

type Props = {
  openedAt?: number;
  libraryId: string;
  info: KnowledgeFileInfo;
  editing: boolean;
  visible: boolean;
  onCommitted: () => void;
  onExport: () => void;
};

type Phase = 'opening' | 'ready' | 'saving' | 'error';

const FORMAT_LABEL: Record<string, string> = { docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint' };
const SCROLL_HIDE_MS = 700;

function scrollClassOn(event: UIEvent<HTMLElement>) {
  const target = event.currentTarget;
  target.classList.add('scrolling');
  const timers = ((target as HTMLElement & { __knoScrollTimer?: number }).__knoScrollTimer);
  if (timers) window.clearTimeout(timers);
  (target as HTMLElement & { __knoScrollTimer?: number }).__knoScrollTimer = window.setTimeout(() => {
    target.classList.remove('scrolling');
  }, SCROLL_HIDE_MS);
}

function formatCss(format: WordFormat, styles: Map<string, WordStyle>): CSSProperties {
  const merged: WordFormat = {};
  const chain: WordStyle[] = [];
  let styleId = format.styleId;
  for (let depth = 0; styleId && depth < 12; depth += 1) {
    const style = styles.get(styleId);
    if (!style) break;
    chain.unshift(style);
    styleId = style.basedOn;
  }
  for (const style of chain) Object.assign(merged, style.format);
  Object.assign(merged, format);
  return {
    fontWeight: merged.bold ? 700 : undefined,
    fontStyle: merged.italic ? 'italic' : undefined,
    textDecoration: merged.underline ? 'underline' : undefined,
    color: merged.color,
    fontSize: merged.sizePt ? `${merged.sizePt}pt` : undefined,
    fontFamily: merged.font ? `"${merged.font}", "Microsoft YaHei", sans-serif` : undefined,
  };
}

function WordImage({ doc, relationId, alt, width, height }: { doc: WordDocument; relationId: string; alt?: string; width?: number; height?: number }) {
  const host = useRef<HTMLSpanElement | null>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    let alive = true;
    let objectUrl = '';
    const node = host.current;
    if (!node) return;
    const load = () => {
      void doc.media(relationId).then(media => {
        if (!alive || !media) return;
        objectUrl = URL.createObjectURL(new Blob([media.bytes.slice().buffer], { type: media.mime }));
        setUrl(objectUrl);
      }).catch(() => undefined);
    };
    if (typeof IntersectionObserver === 'undefined') load();
    else {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      }, { rootMargin: '600px' });
      observer.observe(node);
      return () => {
        alive = false;
        observer.disconnect();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      };
    }
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [doc, relationId]);
  return <span ref={host} className="kno-word-image">{url
    ? <img src={url} alt={alt ?? '文档图片'} loading="lazy" style={{ width: width ? `${Math.min(width, 720)}px` : undefined, height: 'auto' }} />
    : <span className="kno-word-image-placeholder">图片</span>}</span>;
}

function EditableText({ text, disabled, style, onEdit }: { text: WordText; disabled: boolean; style?: CSSProperties; onEdit: (text: string) => void }) {
  const node = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    if (node.current && node.current.textContent !== text.text) node.current.textContent = text.text;
  }, [text.id, text.text]);
  return <span
    ref={node}
    className={`kno-word-text${disabled ? '' : ' editable'}`}
    style={style}
    contentEditable={!disabled}
    suppressContentEditableWarning
    spellCheck={false}
    role={disabled ? undefined : 'textbox'}
    aria-label={disabled ? undefined : '可编辑文字'}
    onInput={event => {
      if (!disabled) onEdit(event.currentTarget.textContent ?? '');
    }}
  />;
}

function WordParagraphView({ paragraph, doc, disabled, edits, onEdit }: {
  paragraph: WordParagraph;
  doc: WordDocument;
  disabled: boolean;
  edits: Map<string, string>;
  onEdit: (text: WordText, value: string) => void;
}) {
  const paragraphStyle = paragraph.styleId ? doc.styles.get(paragraph.styleId) : undefined;
  const alignment = paragraph.alignment ?? paragraphStyle?.alignment;
  const style: CSSProperties = {
    textAlign: alignment === 'center' ? 'center' : alignment === 'right' || alignment === 'end' ? 'right' : alignment === 'both' ? 'justify' : undefined,
    marginLeft: paragraph.listLevel ? `${paragraph.listLevel * 1.4}em` : undefined,
  };
  let pageBreak = false;
  const children: ReactNode[] = [];
  paragraph.inlines.forEach((inline, index) => {
    if (inline.kind === 'text') {
      children.push(<EditableText key={inline.id} text={inline} style={formatCss(inline.format, doc.styles)} disabled={disabled || !paragraph.editable} onEdit={value => onEdit(inline, value)} />);
    } else if (inline.kind === 'image') {
      children.push(<WordImage key={`${inline.relationshipId}-${index}`} doc={doc} relationId={inline.relationshipId} alt={inline.alt} width={inline.widthPx} height={inline.heightPx} />);
    } else if (inline.kind === 'tab') {
      children.push(<span key={index} className="kno-word-tab" />);
    } else if (inline.kind === 'break') {
      children.push(<br key={index} />);
    } else if (inline.kind === 'pageBreak') {
      pageBreak = true;
    } else {
      children.push(<span key={index} className="kno-word-object" title="对象已保留但不可编辑">对象</span>);
    }
  });
  const touch = paragraph.inlines.some(inline => inline.kind === 'text' && edits.has(inline.id));
  return <>
    <p id={paragraph.id} data-pid={paragraph.id} style={style} className={`kno-word-p${touch ? ' changed' : ''}`}>{children.length ? children : <br />}</p>
    {pageBreak && <div className="kno-page-break" role="separator" aria-label="分页符" />}
  </>;
}

function WordBlocks({ blocks, doc, disabled, edits, onEdit }: {
  blocks: WordBlock[];
  doc: WordDocument;
  disabled: boolean;
  edits: Map<string, string>;
  onEdit: (text: WordText, value: string) => void;
}) {
  return <>{blocks.map((block, index) => {
    if (block.kind === 'paragraph') return <WordParagraphView key={block.id} paragraph={block} doc={doc} disabled={disabled} edits={edits} onEdit={onEdit} />;
    if (block.kind === 'table') {
      const widths = block.widthsTwips.filter(value => value > 0);
      const total = widths.reduce((sum, value) => sum + value, 0);
      return <table key={index} className="kno-word-table"><colgroup>{block.rows[0]?.map((_, cell) => <col key={cell} style={{ width: widths[cell] && total ? `${widths[cell] / total * 100}%` : undefined }} />)}</colgroup><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}><WordBlocks blocks={cell} doc={doc} disabled={disabled} edits={edits} onEdit={onEdit} /></td>)}</tr>)}</tbody></table>;
    }
    return <div key={index} className="kno-word-unsupported">未绘制的 Word 结构：{block.name}</div>;
  })}</>;
}

type WordViewHandle = { save(): Promise<boolean>; discard(): void };

const WordView = forwardRef<WordViewHandle, {
  view: NativeOfficeView;
  doc: WordDocument;
  editing: boolean;
  onDirty: () => void;
  onSaved: (view: NativeOfficeView, bytes: Uint8Array, doc: WordDocument) => void;
  onError: (message: string) => void;
}>(function WordView({ view, doc, editing, onDirty, onSaved, onError }, ref) {
  const [edits, setEdits] = useState<Map<string, string>>(new Map());
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const [saving, setSaving] = useState(false);
  const disabled = !editing || !!doc.readOnlyReason;

  useEffect(() => {
    setEdits(new Map());
  }, [doc]);

  const onEdit = useCallback((text: WordText, value: string) => {
    if (disabled) return;
    const map = new Map(editsRef.current);
    if (value === text.text) map.delete(text.id);
    else map.set(text.id, value);
    editsRef.current = map;
    setEdits(map);
    if (map.size) onDirty();
  }, [disabled, onDirty]);

  useImperativeHandle(ref, () => ({
    async save() {
      if (!editing) return true;
      const current = editsRef.current;
      if (!current.size) return true;
      if (saving) throw new Error('Word 正在保存');
      const anchors = new Map<string, WordText>();
      const collect = (blocks: WordBlock[]) => {
        for (const block of blocks) {
          if (block.kind === 'paragraph') {
            for (const inline of block.inlines) if (inline.kind === 'text') anchors.set(inline.id, inline);
          } else if (block.kind === 'table') {
            for (const row of block.rows) for (const cell of row) collect(cell);
          }
        }
      };
      collect(doc.blocks);
      const changes: WordTextEdit[] = [];
      for (const [id, after] of current) {
        const text = anchors.get(id);
        if (!text || text.text === after) continue;
        changes.push({ id, before: text.text, after });
      }
      if (!changes.length) return true;
      setSaving(true);
      try {
        const bytes = await doc.save(changes);
        const next = await saveNativeOffice(view, bytes);
        const reopened = await openWord(bytes);
        editsRef.current = new Map();
        setEdits(new Map());
        onSaved(next, bytes, reopened);
        return true;
      } catch (error) {
        onError(String(error));
        throw error;
      } finally {
        setSaving(false);
      }
    },
    discard() {
      editsRef.current = new Map();
      setEdits(new Map());
    },
  }));

  const page = doc.page;
  const width = page.widthTwips ? Math.max(560, Math.min(1000, page.widthTwips / 15)) : 816;
  const paragraphItems = useMemo(() => {
    const items: { id: string; text: string }[] = [];
    const walk = (blocks: WordBlock[]) => {
      for (const block of blocks) {
        if (block.kind === 'paragraph') {
          const text = block.inlines.map(inline => inline.kind === 'text' ? inline.text : inline.kind === 'tab' ? '\t' : inline.kind === 'break' ? '\n' : '').join('').trim();
          if (text) items.push({ id: block.id, text });
        } else if (block.kind === 'table') {
          for (const row of block.rows) for (const cell of row) walk(cell);
        }
      }
    };
    walk(doc.blocks);
    return items;
  }, [doc]);
  return <div className="kno-work kno-word">
    <aside className="kno-side" aria-label="段落目录"><div className="kno-side-head">段落 {paragraphItems.length}</div><div className="kno-side-list" data-scroll onScroll={scrollClassOn}>{paragraphItems.map((item, index) => <button key={item.id} type="button" className="kno-nav-row" onClick={() => document.getElementById(item.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}><span className="kno-ordinal">{String(index + 1).padStart(2, '0')}</span><span>{item.text.slice(0, 42)}</span></button>)}</div></aside>
    <div className="kno-canvas" data-scroll onScroll={scrollClassOn}>
      <article className="kno-paper" style={{ width }}>
        <header className="kno-paper-meta"><span>{view.fileName}</span><span>{doc.readOnlyReason ?? (editing ? '编辑普通文字' : '阅读')}</span></header>
        <WordBlocks blocks={doc.blocks} doc={doc} disabled={disabled} edits={edits} onEdit={onEdit} />
        <footer className="kno-paper-footer">{FORMAT_LABEL.docx} · 保留原包结构与样式</footer>
      </article>
    </div>
  </div>;
});

type PptViewHandle = { save(): Promise<boolean>; discard(): void };

function SlideThumb({
  doc,
  index,
  title,
  active,
  enabled,
  revision,
  loadImage,
  onSelect,
}: {
  doc: NativeOpenPowerPoint;
  index: number;
  title: string;
  active: boolean;
  enabled: boolean;
  revision: number;
  loadImage: (part: string) => Promise<CanvasImageSource>;
  onSelect: () => void;
}) {
  const host = useRef<HTMLButtonElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = host.current;
    if (!node || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: '240px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    setReady(false);
    setFailed(false);
  }, [doc, index]);

  useEffect(() => {
    if (!enabled || !near) return;
    let alive = true;
    void (async () => {
      try {
        const frame = await doc.renderSlide(index);
        const parts = [...new Set(frame.elements.map(element => element.imagePart).filter((value): value is string => !!value))];
        const images = new Map<string, CanvasImageSource>();
        await Promise.all(parts.map(async part => images.set(part, await loadImage(part))));
        if (!alive) return;
        const target = canvas.current;
        const box = target?.parentElement;
        if (!target || !box) return;
        const cssWidth = Math.max(80, Math.round(box.clientWidth));
        const cssHeight = Math.max(45, Math.round(box.clientHeight));
        const dpr = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
        target.width = Math.round(cssWidth * dpr);
        target.height = Math.round(cssHeight * dpr);
        const context = target.getContext('2d');
        if (!context) return;
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        await drawNativeSlide(context, frame, { width: cssWidth, height: cssHeight, images });
        if (alive) setReady(true);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [doc, index, enabled, near, loadImage, active ? revision : 0]);

  return <button
    ref={host}
    type="button"
    className={`kno-nav-row kno-slide-row${active ? ' selected' : ''}`}
    aria-current={active}
    onClick={onSelect}
  >
    <span className="kno-slide-frame">
      <canvas ref={canvas} aria-hidden="true" />
      {!ready && (failed
        ? <span className="kno-slide-frame-state">无法预览</span>
        : near && <span className="kno-slide-frame-state" aria-hidden="true"><span className="kno-slide-spinner" /></span>)}
      <span className="kno-slide-number">{String(index + 1).padStart(2, '0')}</span>
    </span>
    <span className="kno-slide-caption">{title || `幻灯片 ${index + 1}`}</span>
  </button>;
}

function slideText(element: NativeSlideElement) {
  return element.paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join('')).join('\n');
}

const PptView = forwardRef<PptViewHandle, {
  view: NativeOfficeView;
  doc: NativeOpenPowerPoint;
  editing: boolean;
  onDirty: () => void;
  onSaved: (view: NativeOfficeView, bytes: Uint8Array, doc: NativeOpenPowerPoint) => void;
  onError: (message: string) => void;
  onRendered: (ms: number) => void;
}>(function PptView({ view, doc, editing, onDirty, onSaved, onError, onRendered }, ref) {
  const [index, setIndex] = useState(0);
  const [frame, setFrame] = useState<NativeSlideFrame | null>(null);
  const [titles, setTitles] = useState<string[]>(() => [...doc.slideTitles]);
  const [selected, setSelected] = useState<NativeSlideElement | null>(null);
  const [textDraft, setTextDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorLocal, setErrorLocal] = useState('');
  const [width, setWidth] = useState(900);
  const [thumbRevision, setThumbRevision] = useState(0);
  const dirtyRef = useRef(false);
  const stage = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const imagesRef = useRef(new Map<string, CanvasImageSource>());
  const renderStarted = useRef(0);
  const reportedRender = useRef(false);
  const sequence = useRef(0);
  const disabled = !editing;

  const mark = () => {
    dirtyRef.current = true;
    setThumbRevision(value => value + 1);
    onDirty();
  };

  const ensureImage = useCallback(async (part: string) => {
    const existing = imagesRef.current.get(part);
    if (existing) return existing;
    const bytes = await doc.readImage(part);
    const bitmap = await createImageBitmap(new Blob([bytes.slice().buffer]));
    imagesRef.current.set(part, bitmap);
    return bitmap;
  }, [doc]);

  const render = useCallback(async (slideIndex: number) => {
    const serial = ++sequence.current;
    setBusy(true);
    setErrorLocal('');
    renderStarted.current = performance.now();
    try {
      const next = await doc.renderSlide(slideIndex);
      if (serial !== sequence.current) return;
      const parts = [...new Set(next.elements.map(element => element.imagePart).filter((value): value is string => !!value))];
      await Promise.all(parts.map(part => ensureImage(part)));
      if (serial !== sequence.current) return;
      setFrame(next);
      setTitles([...doc.slideTitles]);
      setSelected(null);
    } catch (error) {
      if (serial === sequence.current) setErrorLocal(String(error));
    } finally {
      if (serial === sequence.current) setBusy(false);
    }
  }, [doc, ensureImage]);

  useEffect(() => { void render(index); }, [index, render]);

  useEffect(() => () => {
    for (const image of imagesRef.current.values()) {
      if ('close' in image && typeof image.close === 'function') image.close();
    }
    imagesRef.current.clear();
  }, [doc]);

  useLayoutEffect(() => {
    if (!frame || !canvas.current || !stage.current) return;
    const ratio = frame.widthEmu && frame.heightEmu ? frame.heightEmu / frame.widthEmu : 9 / 16;
    const nextWidth = Math.max(280, Math.min(1120, stage.current.clientWidth));
    setWidth(nextWidth);
    const target = canvas.current;
    const cssHeight = Math.max(1, Math.round(nextWidth * ratio));
    const dpr = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
    target.width = Math.round(nextWidth * dpr);
    target.height = Math.round(cssHeight * dpr);
    const context = target.getContext('2d');
    if (!context) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    void drawNativeSlide(context, frame, { width: nextWidth, height: cssHeight, images: imagesRef.current }).then(() => {
      if (index === 0 && !reportedRender.current) {
        reportedRender.current = true;
        onRendered(performance.now() - renderStarted.current);
      }
    }).catch(error => setErrorLocal(String(error)));
  }, [frame, width, index, onRendered]);

  useEffect(() => {
    if (!frame || !stage.current) return;
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width ?? 0;
      setWidth(current => Math.max(280, Math.min(1120, next)) || current);
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [frame]);

  const selectAt = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!frame) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * frame.widthEmu;
    const y = (event.clientY - rect.top) / rect.height * frame.heightEmu;
    const matches = frame.elements.filter(element => element.origin === 'slide'
      && x >= element.x && x <= element.x + element.width && y >= element.y && y <= element.y + element.height)
      .sort((left, right) => (left.kind === 'picture' ? 0 : 1) - (right.kind === 'picture' ? 0 : 1));
    const next = matches[matches.length - 1] ?? null;
    setSelected(next);
    setTextDraft(next ? slideText(next) : '');
  };

  const commitText = async () => {
    if (!frame || !selected || !editing || !selected.editableText) return;
    const expected = slideText(selected);
    if (textDraft === expected) return;
    setBusy(true);
    try {
      await doc.replaceText(index, selected.id, expected, textDraft);
      mark();
      await render(index);
    } catch (error) {
      setErrorLocal(String(error));
      onError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const move = async (dx: number, dy: number, dw: number, dh: number) => {
    if (!frame || !selected || !editing || !selected.editableBounds || !selected.origin) return;
    const updated = { x: selected.x + dx, y: selected.y + dy, width: selected.width + dw, height: selected.height + dh };
    if (updated.width <= 0 || updated.height <= 0) return;
    setBusy(true);
    try {
      await doc.moveShape(index, selected.id, { x: selected.x, y: selected.y, width: selected.width, height: selected.height }, updated);
      mark();
      await render(index);
    } catch (error) {
      setErrorLocal(String(error));
      onError(String(error));
    } finally {
      setBusy(false);
    }
  };

  useImperativeHandle(ref, () => ({
    async save() {
      if (!dirtyRef.current) return true;
      setBusy(true);
      try {
        const bytes = await doc.save();
        const next = await saveNativeOffice(view, bytes);
        const reopened = await openNativePowerPoint(bytes);
        dirtyRef.current = false;
        onSaved(next, bytes, reopened);
        return true;
      } catch (error) {
        onError(String(error));
        throw error;
      } finally {
        setBusy(false);
      }
    },
    discard() {
      dirtyRef.current = false;
    },
  }));

  const scale = frame ? width / frame.widthEmu : 0;
  const overlay = selected && frame && editing && selected.editableText
    ? {
      left: selected.textBox.x * scale,
      top: selected.textBox.y * scale,
      width: Math.max(30, selected.textBox.width * scale),
      minHeight: Math.max(24, selected.textBox.height * scale),
      fontSize: Math.max(10, (selected.paragraphs[0]?.runs[0]?.fontSize ?? 18) * 96 / 72 * scale),
    }
    : null;
  return <div className="kno-work kno-ppt">
    <aside className="kno-side" aria-label="幻灯片目录">
      <div className="kno-side-head">幻灯片 {titles.length}</div>
      <div className="kno-side-list" data-scroll onScroll={scrollClassOn}>
        {titles.map((title, slideIndex) => <SlideThumb
          key={slideIndex}
          doc={doc}
          index={slideIndex}
          title={title}
          active={slideIndex === index}
          enabled={frame !== null}
          revision={thumbRevision}
          loadImage={ensureImage}
          onSelect={() => setIndex(slideIndex)}
        />)}
      </div>
    </aside>
    <div className="kno-canvas" data-scroll onScroll={scrollClassOn}>
      <div ref={stage} className="kno-slide-stage">
        <canvas
          ref={canvas}
          className={`kno-slide-canvas${busy ? ' busy' : ''}`}
          style={frame ? { width, height: Math.max(1, Math.round(width * (frame.heightEmu / frame.widthEmu))) } : undefined}
          onClick={selectAt}
          aria-label="幻灯片画布"
        />
        {overlay && <textarea
          className="kno-slide-text-edit"
          style={overlay}
          value={textDraft}
          autoFocus
          onChange={event => setTextDraft(event.target.value)}
          onBlur={() => void commitText()}
          onKeyDown={event => {
            if (event.key === 'Escape') { if (selected) setTextDraft(slideText(selected)); event.currentTarget.blur(); }
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void commitText(); }
          }}
        />}
        {frame && <span className="kno-slide-badge">{index + 1} / {titles.length}</span>}
      </div>
      {frame && (selected || frame.warnings.length > 0 || errorLocal) && <div className="kno-slide-toolbar" role="group" aria-label="幻灯片对象操作">
        {selected && <span className="kno-slide-object">{selected.name || '形状'} · {selected.editableText ? '可编辑文字' : selected.editableBounds ? '可移动/缩放' : '只读对象'}</span>}
        {selected?.editableBounds && editing && <div className="kno-move-grid">
          <button type="button" disabled={busy} onClick={() => void move(-91440, 0, 0, 0)}>左移</button>
          <button type="button" disabled={busy} onClick={() => void move(91440, 0, 0, 0)}>右移</button>
          <button type="button" disabled={busy} onClick={() => void move(0, -91440, 0, 0)}>上移</button>
          <button type="button" disabled={busy} onClick={() => void move(0, 91440, 0, 0)}>下移</button>
          <button type="button" disabled={busy} onClick={() => void move(0, 0, 91440, 0)}>加宽</button>
          <button type="button" disabled={busy} onClick={() => void move(0, 0, -91440, 0)}>缩窄</button>
          <button type="button" disabled={busy} onClick={() => void move(0, 0, 0, 91440)}>增高</button>
          <button type="button" disabled={busy} onClick={() => void move(0, 0, 0, -91440)}>降低</button>
        </div>}
        {frame.warnings.length > 0 && <span className="kno-warning">当前页未完整绘制：{frame.warnings.join('、')}</span>}
        {errorLocal && <span className="kno-error" role="alert">{errorLocal}</span>}
      </div>}
      {errorLocal && !frame && <p className="kno-error" role="alert">{errorLocal}</p>}
      <p className="kno-slide-hint">{editing ? '点击选择形状或文字；双击画布上的文字可改动单一普通文本对象。' : '阅读模式。母版与版式只读显示。'}</p>
    </div>
  </div>;
});

const ROW_HEIGHT = 28;
const COLUMN_WIDTH = 110;
const HEAD_WIDTH = 56;
const WINDOW_ROWS = 80;
const WINDOW_COLUMNS = 20;

function columnName(index: number) {
  let value = index;
  let output = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    output = String.fromCharCode(65 + remainder) + output;
    value = Math.floor((value - 1) / 26);
  }
  return output;
}

function cellDisplay(cell?: NativeXlsxCell) {
  if (!cell) return '';
  if (cell.formula) return `=${cell.formula}`;
  if (cell.kind === 'b') return cell.value === '1' ? 'TRUE' : 'FALSE';
  return cell.value;
}

function XlsxView({ view, meta, editing, revision, onDirty, onError }: {
  view: NativeOfficeView;
  meta: NativeXlsxMeta;
  editing: boolean;
  revision: number;
  onDirty: () => void;
  onError: (message: string) => void;
}) {
  const [sheet, setSheet] = useState(Math.max(0, Math.min(meta.sheets.length - 1, meta.active)));
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [cells, setCells] = useState<Map<string, NativeXlsxCell>>(new Map());
  const [selected, setSelected] = useState('A1');
  const [draft, setDraft] = useState('');
  const [dirtyLocal, setDirtyLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorLocal, setErrorLocal] = useState('');
  const request = useRef(0);
  const lastSelected = useRef(selected);
  const info = meta.sheets[sheet];
  const rows = Math.max(1, info?.rowCount ?? 1);
  const columns = Math.max(1, info?.columnCount ?? 1);
  const top = Math.max(1, Math.min(rows, Math.floor(scroll.top / (ROW_HEIGHT * 40)) * 40 + 1));
  const left = Math.max(1, Math.min(columns, Math.floor(scroll.left / (COLUMN_WIDTH * 10)) * 10 + 1));
  const height = Math.min(WINDOW_ROWS, rows - top + 1);
  const width = Math.min(WINDOW_COLUMNS, columns - left + 1);
  const editable = editing && !meta.readOnlyReason && !info?.hidden;

  useEffect(() => {
    setSheet(Math.max(0, Math.min(meta.sheets.length - 1, meta.active)));
    setCells(new Map());
    setSelected('A1');
    setDirtyLocal(false);
    setScroll({ top: 0, left: 0 });
  }, [meta, revision]);

  useEffect(() => {
    const serial = ++request.current;
    setBusy(true);
    setErrorLocal('');
    void readXlsxWindow(view, sheet, top, left, height, width).then(list => {
      if (serial !== request.current) return;
      setCells(new Map(list.map(cell => [cell.address, cell])));
      const current = selected;
      const match = list.find(cell => cell.address === current);
      if (match) setDraft(cellDisplay(match));
    }).catch(error => {
      if (serial === request.current) {
        setErrorLocal(String(error));
        onError(String(error));
      }
    }).finally(() => {
      if (serial === request.current) setBusy(false);
    });
  }, [view, sheet, top, left, height, width, revision, onError]);

  useEffect(() => {
    const cell = cells.get(selected);
    if (cell) setDraft(cellDisplay(cell));
    else if (lastSelected.current !== selected) setDraft('');
    lastSelected.current = selected;
  }, [selected, cells]);

  const commit = async (value = draft) => {
    if (!editable) return;
    let payload: NativeXlsxValue;
    const trimmed = value;
    if (trimmed.startsWith('=')) payload = { kind: 'formula', value: trimmed.slice(1) };
    else if (trimmed === 'TRUE' || trimmed === 'FALSE') payload = { kind: 'bool', value: trimmed === 'TRUE' };
    else if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) payload = { kind: 'number', value: trimmed };
    else payload = { kind: 'text', value: trimmed };
    setBusy(true);
    try {
      const next = await editXlsxCell(view, sheet, selected, payload);
      setCells(current => new Map(current).set(selected, next));
      setDirtyLocal(true);
      onDirty();
    } catch (error) {
      setErrorLocal(String(error));
      onError(String(error));
    } finally {
      setBusy(false);
    }
  };

  const totalWidth = HEAD_WIDTH + columns * COLUMN_WIDTH;
  const totalHeight = ROW_HEIGHT + rows * ROW_HEIGHT;
  const selectedCell = cells.get(selected);
  return <section className="kno-sheet" aria-label="Excel 工作表">
    <div className="kno-formula">
      <input className="kno-cell-name" value={selected} aria-label="当前单元格" onChange={event => {
        const value = event.target.value.toUpperCase();
        if (/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(value)) setSelected(value);
      }} />
      <span className="kno-fx">ƒx</span>
      <input className="kno-formula-input" value={draft} readOnly={!editable} aria-label="单元格内容或公式" onChange={event => setDraft(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void commit(); }
        if (event.key === 'Escape') { setDraft(cellDisplay(selectedCell)); event.currentTarget.blur(); }
      }} onBlur={() => { if (editable && draft !== cellDisplay(selectedCell)) void commit(); }} />
    </div>
    <div className="kno-sheet-scroll" data-scroll onScroll={event => {
      scrollClassOn(event);
      const target = event.currentTarget;
      setScroll({ top: target.scrollTop, left: target.scrollLeft });
    }}>
      <div className="kno-sheet-space" style={{ width: totalWidth, height: totalHeight }}>
        <table className="kno-sheet-table" style={{ left: HEAD_WIDTH + (left - 1) * COLUMN_WIDTH, top: ROW_HEIGHT + (top - 1) * ROW_HEIGHT }}>
          <thead><tr><th className="kno-sheet-corner" />{Array.from({ length: width }, (_, index) => <th key={index} style={{ width: COLUMN_WIDTH, minWidth: COLUMN_WIDTH }}>{columnName(left + index)}</th>)}</tr></thead>
          <tbody>{Array.from({ length: height }, (_, rowIndex) => {
            const row = top + rowIndex;
            return <tr key={row}><th className="kno-row-head">{row}</th>{Array.from({ length: width }, (_, columnIndex) => {
              const address = `${columnName(left + columnIndex)}${row}`;
              const cell = cells.get(address);
              return <td key={address} className={selected === address ? 'selected' : ''} onClick={() => setSelected(address)}><button type="button" title={cellDisplay(cell)}>{cellDisplay(cell)}</button></td>;
            })}</tr>;
          })}</tbody>
        </table>
      </div>
    </div>
    <div className="kno-sheet-tabs" aria-label="工作表">{meta.sheets.map((item, index) => <button key={item.name} type="button" disabled={item.hidden} aria-pressed={index === sheet} className={index === sheet ? 'selected' : ''} onClick={() => { setSheet(index); setSelected('A1'); setScroll({ top: 0, left: 0 }); }}>{item.name}{item.hidden ? ' · 隐藏' : ''}</button>)}<span className="spacer" /><span className="kno-sheet-state">{meta.readOnlyReason ?? (dirtyLocal ? '有未保存修改' : '未修改')}{busy ? ' · 读取中' : ''}</span></div>
    {errorLocal && <p className="kno-error" role="alert">{errorLocal}</p>}
  </section>;
}

export const NativeOfficeDocument = forwardRef<NativeOfficeHandle, Props>(function NativeOfficeDocument({ openedAt, libraryId, info, editing, visible, onCommitted, onExport }, ref) {
  const [phase, setPhase] = useState<Phase>('opening');
  const [view, setView] = useState<NativeOfficeView | null>(null);
  const [wordDoc, setWordDoc] = useState<WordDocument | null>(null);
  const [pptDoc, setPptDoc] = useState<NativeOpenPowerPoint | null>(null);
  const [xlsxMeta, setXlsxMeta] = useState<NativeXlsxMeta | null>(null);
  const [xlsxRevision, setXlsxRevision] = useState(0);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [mobilePane, setMobilePane] = useState<'none' | 'side'>('none');
  const [openMs, setOpenMs] = useState<number | null>(null);
  const [renderMs, setRenderMs] = useState<number | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const sessionRef = useRef<NativeOfficeView | null>(null);
  const wordRef = useRef<WordViewHandle | null>(null);
  const pptRef = useRef<PptViewHandle | null>(null);
  const phaseRef = useRef<Phase>('opening');
  const dirtyRef = useRef(false);
  const generation = useRef(0);
  phaseRef.current = phase;
  dirtyRef.current = dirty;
  const startedAt = useRef(openedAt ?? performance.now());
  const saving = phase === 'saving';

  useEffect(() => {
    startedAt.current = openedAt ?? performance.now();
  }, [openedAt, info.noteId, editing]);

  useEffect(() => {
    if (!visible) return;
    const serial = ++generation.current;
    let alive = true;
    setPhase('opening');
    setError('');
    setDirty(false);
    setOpenMs(null);
    setRenderMs(null);
    setWordDoc(null);
    setPptDoc(null);
    setXlsxMeta(null);
    setMobilePane('none');
    const begin = performance.now();
    const open = async () => {
      const next = await openNativeOfficeSession(libraryId, info.noteId, editing);
      if (!alive || serial !== generation.current) {
        await closeNativeOffice(next, true).catch(() => undefined);
        return;
      }
      sessionRef.current = next;
      try {
        if (next.format === 'xlsx') {
          const meta = await readXlsxMeta(next);
          if (!alive || serial !== generation.current) return;
          setXlsxMeta(meta);
        } else {
          const bytes = await readNativeOfficeBytes(next);
          if (!alive || serial !== generation.current) return;
          if (next.format === 'docx') setWordDoc(await openWord(bytes));
          else setPptDoc(await openNativePowerPoint(bytes));
        }
        if (!alive || serial !== generation.current) return;
        setView(next);
        setPhase('ready');
        setOpenMs(performance.now() - begin);
      } catch (failure) {
        await closeNativeOffice(next, true).catch(() => undefined);
        sessionRef.current = null;
        if (alive && serial === generation.current) {
          setError(String(failure));
          setPhase('error');
        }
      }
    };
    void open();
    return () => {
      alive = false;
      generation.current += 1;
      const active = sessionRef.current;
      sessionRef.current = null;
      if (active) void closeNativeOffice(active, false).catch(() => undefined);
    };
  }, [visible, editing, libraryId, info.noteId, reloadToken]);

  const applyView = useCallback((next: NativeOfficeView) => {
    sessionRef.current = next;
    setView(next);
    setDirty(false);
    dirtyRef.current = false;
  }, []);

  const save = useCallback(async () => {
    const active = sessionRef.current;
    if (!active || !active.editing) return false;
    if (!dirtyRef.current) return true;
    if (phaseRef.current === 'saving') return false;
    setPhase('saving');
    setError('');
    try {
      if (active.format === 'xlsx') {
        const next = await saveXlsx(active);
        applyView(next);
        setXlsxRevision(value => value + 1);
        onCommitted();
      } else if (active.format === 'docx') {
        if (!wordRef.current) throw new Error('Word 编辑器尚未就绪');
        await wordRef.current.save();
      } else {
        if (!pptRef.current) throw new Error('PowerPoint 编辑器尚未就绪');
        await pptRef.current.save();
      }
      setPhase('ready');
      return true;
    } catch (failure) {
      setError(String(failure));
      setPhase('ready');
      return false;
    }
  }, [applyView, onCommitted]);
  const saveRef = useRef(save);
  saveRef.current = save;

  useImperativeHandle(ref, () => ({
    async close() {
      if (phaseRef.current === 'saving') return false;
      if (dirtyRef.current && !(await saveRef.current())) return false;
      const active = sessionRef.current;
      if (active) {
        try {
          await closeNativeOffice(active, false);
        } catch (failure) {
          setError(String(failure));
          return false;
        }
        sessionRef.current = null;
        setView(null);
      }
      return true;
    },
  }));

  const discard = async () => {
    const active = sessionRef.current;
    if (!active || !dirty) return;
    try {
      if (active.format === 'xlsx') {
        const next = await discardXlsxEdits(active);
        applyView(next);
        setXlsxRevision(value => value + 1);
      } else if (active.format === 'docx') wordRef.current?.discard();
      else pptRef.current?.discard();
      setDirty(false);
      dirtyRef.current = false;
      setError('');
    } catch (failure) {
      setError(String(failure));
    }
  };

  const retry = () => {
    setError('');
    const active = sessionRef.current;
    sessionRef.current = null;
    setView(null);
    if (active) void closeNativeOffice(active, true).catch(() => undefined);
    setOpenMs(null);
    setRenderMs(null);
    setReloadToken(value => value + 1);
  };

  const markDirty = useCallback(() => {
    setDirty(true);
    dirtyRef.current = true;
    setError('');
  }, []);

  const capturedError = useCallback((message: string) => setError(message), []);
  const wordSaved = useCallback((next: NativeOfficeView, _bytes: Uint8Array, doc: WordDocument) => {
    applyView(next);
    setWordDoc(doc);
    onCommitted();
  }, [applyView, onCommitted]);
  const pptSaved = useCallback((next: NativeOfficeView, _bytes: Uint8Array, doc: NativeOpenPowerPoint) => {
    applyView(next);
    setPptDoc(doc);
    onCommitted();
  }, [applyView, onCommitted]);
  const pptRendered = useCallback((ms: number) => {
    setRenderMs(ms);
    if (view?.format === 'pptx') {
      (window as Window & { __CR150_NATIVE_LAST__?: unknown }).__CR150_NATIVE_LAST__ = {
        format: view.format,
        openMs,
        firstRenderMs: ms,
        at: Date.now(),
      };
    }
  }, [openMs, view?.format]);

  const waiting = phase === 'opening' || phase === 'saving';
  return <section className={`kno-root${mobilePane === 'side' ? ' mobile-pane-side' : ''}`} data-format={view?.format ?? ''} data-open-ms={openMs ?? ''} data-render-ms={renderMs ?? ''} aria-label="知识库内置 Office">
    <div className="kno-bar">
      <b>{FORMAT_LABEL[view?.format ?? ''] ?? 'Office'}</b>
      <span className="kno-meta">{info.title}</span>
      <span className="spacer" />
      {openMs !== null && <span className="kno-meta" title="从点击到首屏内容可交互">首开 {Math.round(openMs)} ms{renderMs !== null ? ` · 首屏 ${Math.round(renderMs)} ms` : ''}</span>}
      {view?.warning && <span className="kno-warning" title={view.warning}>惰性对象已离线化</span>}
      {dirty && <span className="kno-dirty">未保存</span>}
      {(view?.format === 'docx' || view?.format === 'pptx') && <button type="button" className="btn sm kno-mobile-toggle" aria-pressed={mobilePane === 'side'} onClick={() => setMobilePane(pane => pane === 'side' ? 'none' : 'side')}>{view.format === 'pptx' ? '幻灯片' : '目录'}</button>}
      <button type="button" className="btn sm" disabled={!dirty || saving || !view?.editing} onClick={() => void discard()}>放弃</button>
      <button type="button" className="btn sm primary" disabled={!dirty || saving || !view?.editing} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
      <button type="button" className="btn sm" disabled={saving} onClick={onExport}>下载原件</button>
    </div>
    {mobilePane !== 'none' && <button type="button" className="kno-mobile-backdrop" aria-label="关闭面板" onClick={() => setMobilePane('none')} />}
    {error && <div className="kno-notice" role="alert"><b>{view?.editing ? '保存或读取失败' : '无法打开文档'}</b><span>{error}</span><button type="button" className="btn sm" onClick={retry}>重新打开</button><button type="button" className="btn sm" onClick={() => setError('')}>保留当前内容</button></div>}
    <div className="kno-body">
      {phase === 'error' && !view ? <div className="kno-empty"><h2>无法打开文档</h2><p>{error}</p><button className="btn primary" type="button" onClick={retry}>重试</button><button className="btn" type="button" onClick={onExport}>下载原件</button></div>
        : !view ? <div className="kno-empty"><h2>正在准备内置编辑器…</h2></div>
          : view.format === 'xlsx' && xlsxMeta ? <XlsxView view={view} meta={xlsxMeta} editing={view.editing} revision={xlsxRevision} onDirty={markDirty} onError={capturedError} />
            : view.format === 'docx' && wordDoc ? <WordView ref={wordRef} view={view} doc={wordDoc} editing={view.editing} onDirty={markDirty} onSaved={wordSaved} onError={capturedError} />
              : view.format === 'pptx' && pptDoc ? <PptView ref={pptRef} view={view} doc={pptDoc} editing={view.editing} onDirty={markDirty} onSaved={pptSaved} onError={capturedError} onRendered={pptRendered} />
                : <div className="kno-empty"><h2>正在绘制首屏…</h2></div>}
      {waiting && <DocumentOpenWait title={saving ? '正在保存并校验版本…' : '正在读取文档…'} detail={saving ? '保存期间不能关闭或切换文档。' : '从授权会话读取文件并建立内置编辑基线。'} startedAt={startedAt.current} saving={saving} />}
    </div>
  </section>;
});
