import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { DOMSerializer, Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import { EditorState, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, chainCommands, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { keymap } from 'prosemirror-keymap';
import { history, undo, redo } from 'prosemirror-history';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { goToNextCell, TableView, tableEditing } from 'prosemirror-tables';
import { importMarkdown, markdownSchema as schema } from './markdownEditing';
import { safeMarkdownDataImage } from './markdownImages';
import { allocateHeadingIds } from './performanceModel';
import type { TocEntry } from './TocPanel';
import 'prosemirror-view/style/prosemirror.css';
import './inline-document.css';

const { nodes: n, marks: m } = schema;
const retainedEditors = new WeakMap<object, { original: ReturnType<typeof importMarkdown>; state: EditorState }>();
function textBlockChanged(before: PMNode, after: PMNode) {
  const start = before.content.findDiffStart(after.content);
  const end = before.content.findDiffEnd(after.content);
  if (start === null || !end) return false;
  const a = before.resolve(start), b = after.resolve(start);
  return a.parent.isTextblock && a.parent.type !== n.protected && a.parent.sameMarkup(b.parent)
    && a.start() === b.start() && end.a <= a.end() && end.b <= b.end();
}
const para = () => n.paragraph.create();
const insert = (name: string): Command => (state, dispatch) => {
  const node = name === 'table' ? n.table.create(null, [true, false].map(header => n.table_row.create(null, Array.from({ length: 2 }, () => (header ? n.table_header : n.table_cell).create(null, para())))))
    : name === 'code' ? n.code_block.create()
    : name === 'divider' ? n.horizontal_rule.create()
    : name === 'task' ? n.bullet_list.create(null, n.list_item.create({ checked: false }, para())) : null;
  if (!node) return false;
  dispatch?.(state.tr.replaceSelectionWith(node).scrollIntoView()); return true;
};

export function MarkdownInlineEditor(props: {
  resolveImage?: (source: string) => Promise<string>;
  initialBody: string; editing: boolean; identity: object;
  onChange: (body: string) => void; onFlush: () => void; onComposition: (value: boolean) => void;
  registerFlush?: (flush: (() => boolean) | null) => void;
  onPending?: () => void;
  onToc: (toc: TocEntry[]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const callbacks = useRef(props); callbacks.current = props;
  const [error, setError] = useState('');
  const [menu, setMenu] = useState(false);
  const [slash, setSlash] = useState<number | null>(null);
  const checkpoint = useRef<() => boolean>(() => true);
  const lastToc = useRef<TocEntry[]>([]);
  const toc = () => {
    const headers = Array.from(host.current?.querySelectorAll<HTMLElement>('.ProseMirror h1,.ProseMirror h2,.ProseMirror h3,.ProseMirror h4,.ProseMirror h5,.ProseMirror h6') ?? []);
    const ids = allocateHeadingIds(headers.map(header => header.textContent ?? ''));
    const next = headers.map((header, i) => { if (header.id !== ids[i]) header.id = ids[i]; return { text: header.textContent ?? '', level: Number(header.tagName.slice(1)), id: ids[i] }; });
    if (next.length === lastToc.current.length && next.every((entry, i) => entry.id === lastToc.current[i].id && entry.level === lastToc.current[i].level && entry.text === lastToc.current[i].text)) return;
    lastToc.current = next;
    callbacks.current.onToc(next);
  };
  useLayoutEffect(() => {
    if (!host.current) return;
    const identity = callbacks.current.identity;
    const retained = retainedEditors.get(identity);
    const doc = (() => { try { return retained?.original ?? importMarkdown(callbacks.current.initialBody); } catch { setError('无法安全载入排版编辑，原件保留。可切回阅读。'); return null; } })();
    if (!doc) return;
    let pending = false, composing = false, timer = 0;
    const serialize = () => {
      window.clearTimeout(timer); timer = 0;
      if (!pending) return true;
      if (composing) return false;
      try {
        const source = doc.serialize(instance.state.doc);
        pending = false;
        callbacks.current.onChange(source);
        setError('');
        if (callbacks.current.editing) toc();
        return true;
      } catch {
        setError('当前修改无法安全导出，编辑内容仍保留。');
        return false;
      }
    };
    const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(serialize, 180); };
    const instance = new EditorView(host.current, {
      state: retained?.state ?? EditorState.create({ doc: doc.doc, plugins: [history(), keymap({
        'Mod-z': undo, 'Mod-y': redo, 'Mod-Shift-z': redo, 'Mod-b': toggleMark(m.strong), 'Mod-i': toggleMark(m.em),
        'Enter': chainCommands(splitListItem(n.list_item), baseKeymap.Enter),
        'Tab': chainCommands(goToNextCell(1), sinkListItem(n.list_item)), 'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(n.list_item)),
      }), keymap(baseKeymap), tableEditing()] }),
      editable: () => callbacks.current.editing,
      nodeViews: { table: node => new TableView(node, 145), image: node => {
        const dom = document.createElement('span'); dom.contentEditable = 'false';
        dom.className = 'kb-md-image-token'; dom.textContent = `图片 · ${node.attrs.alt || node.attrs.url}`;
        let active = true;
        void (async () => {
          try {
            const src = safeMarkdownDataImage(node.attrs.url) ?? await callbacks.current.resolveImage?.(node.attrs.url);
            if (!active) return;
            if (!src || !safeMarkdownDataImage(src)) throw new Error('unsupported');
            const image = document.createElement('img'); image.alt = node.attrs.alt; image.className = 'kb-md-inline-image';
            image.onerror = () => { if (active) { dom.className = 'kb-md-image-failure'; dom.textContent = `图片暂不可读取 · ${node.attrs.alt || ''} · ${node.attrs.url}`; } };
            image.src = src; dom.className = ''; dom.replaceChildren(image);
          } catch { if (active) { dom.className = 'kb-md-image-failure'; dom.textContent = `图片暂不可读取 · ${node.attrs.alt || ''} · ${node.attrs.url}`; } }
        })();
        return { dom, destroy() { active = false; } };
      } },
      attributes: { role: 'textbox', 'aria-label': '编辑正文', 'aria-multiline': 'true', spellcheck: 'false' },
      clipboardSerializer: DOMSerializer.fromSchema(schema),
      handlePaste(editor, event) {
        const text = event.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n');
        if (!callbacks.current.editing || !text) return true;
        const { state } = editor;
        if (!text.includes('\n') || state.selection.$from.parent.type.spec.code) editor.dispatch(state.tr.insertText(text).scrollIntoView());
        else editor.dispatch(state.tr.replaceSelection(Slice.maxOpen(Fragment.fromArray(text.split('\n').map(line => n.paragraph.create(null, line ? schema.text(line) : null))))).scrollIntoView());
        return true;
      },
      handleDOMEvents: {
        compositionstart() { composing = true; callbacks.current.onComposition(true); return false; },
        compositionend(editor) { window.setTimeout(() => { if (!editor.isDestroyed) { composing = false; serialize(); callbacks.current.onComposition(false); } }, 30); return false; },
        click(editor, event) {
          if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'checkbox') return false;
          event.preventDefault();
          if (!callbacks.current.editing) return true;
          const $pos = editor.state.doc.resolve(editor.posAtDOM(event.target.closest('li')!, 0));
          for (let depth = $pos.depth; depth > 0; depth--) {
            const node = $pos.node(depth);
            if (node.type === n.list_item) { editor.dispatch(editor.state.tr.setNodeMarkup($pos.before(depth), undefined, { ...node.attrs, checked: !node.attrs.checked })); break; }
          }
          return true;
        },
        keyup(editor, event) {
          if (event.key === '/' && !event.isComposing && callbacks.current.editing && editor.state.selection.empty) {
            const from = editor.state.selection.from;
            if (editor.state.doc.textBetween(Math.max(0, from - 1), from) === '/') { setSlash(from - 1); setMenu(true); }
          }
          if (event.key === 'Escape') { setMenu(false); setSlash(null); }
          return false;
        },
      },
      dispatchTransaction(transaction) {
        if (transaction.docChanged && !callbacks.current.editing) return;
        const next = instance.state.apply(transaction);
        const changed = next.doc !== instance.state.doc;
        if (changed && doc.hasProtected && !textBlockChanged(instance.state.doc, next.doc) && !doc.retainsProtected(next.doc)) {
          setError('此操作会修改受保护的语法块，已保留原内容。');
          instance.updateState(instance.state); return;
        }
        instance.updateState(next);
        retainedEditors.set(identity, { original: doc, state: next });
        if (changed) { pending = true; callbacks.current.onPending?.(); if (!composing) schedule(); }
      },
    });
    view.current = instance; checkpoint.current = serialize;
    callbacks.current.registerFlush?.(serialize);
    if (callbacks.current.editing) toc();
    return () => {
      if (composing) { composing = false; callbacks.current.onComposition(false); }
      serialize();
      callbacks.current.registerFlush?.(null);
      retainedEditors.set(identity, { original: doc, state: instance.state }); instance.destroy(); view.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    view.current?.setProps({ editable: () => props.editing });
    if (props.editing) { lastToc.current = []; toc(); }
    else { setMenu(false); setSlash(null); }
  }, [props.editing]);
  const run = (command: Command) => {
    const editor = view.current;
    if (!props.editing || !editor || editor.composing) return;
    command(editor.state, editor.dispatch, editor); editor.focus();
  };
  const keep = (event: MouseEvent) => event.preventDefault();
  const tool = (label: string, content: React.ReactNode, command: Command) => <button type="button" aria-label={label} title={label} onMouseDown={keep} onClick={() => run(command)}>{content}</button>;
  return <section hidden={!props.editing} className="kb-md-editor" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && checkpoint.current()) props.onFlush(); }}>
    <div className="kb-format-bar" role="toolbar" aria-label="正文格式">
      <select aria-label="段落格式" value="" onChange={event => run(event.target.value === 'p' ? setBlockType(n.paragraph) : setBlockType(n.heading, { level: +event.target.value }))}>
        <option value="" disabled>正文</option><option value="p">正文段落</option><option value="1">标题 1</option><option value="2">标题 2</option><option value="3">标题 3</option>
      </select><span className="kb-format-divider" />
      {tool('加粗', <b>B</b>, toggleMark(m.strong))}{tool('斜体', <i>I</i>, toggleMark(m.em))}{tool('删除线', <s>S</s>, toggleMark(m.strike))}
      <span className="kb-format-divider" />
      {tool('无序列表', '☷', wrapInList(n.bullet_list))}{tool('有序列表', '1.', wrapInList(n.ordered_list))}{tool('引用', '❞', wrapIn(n.blockquote))}
      <span className="kb-format-insert"><button type="button" aria-label="插入内容" aria-expanded={menu} onMouseDown={keep} onClick={() => { setSlash(null); setMenu(!menu); }}>＋ 插入</button>
        {menu && <span className="kb-format-menu">{[['heading','标题'],['list','列表'],['task','待办事项'],['quote','引用'],['table','表格'],['code','代码块'],['divider','分隔线']].map(([id,label]) => <button key={id} type="button" onMouseDown={keep} onClick={() => {
          const editor = view.current;
          if (editor && slash !== null && editor.state.doc.textBetween(slash, slash + 1) === '/') editor.dispatch(editor.state.tr.replaceWith(slash, slash + 1, Fragment.empty));
          setMenu(false); setSlash(null); run(id === 'heading' ? setBlockType(n.heading, { level: 2 }) : id === 'list' ? wrapInList(n.bullet_list) : id === 'quote' ? wrapIn(n.blockquote) : insert(id));
        }}>{label}</button>)}</span>}
      </span>
      <span className="spacer" />{tool('撤销', '↶', undo)}{tool('重做', '↷', redo)}
    </div>
    {error && <div className="kw-save-error" role="alert">{error}</div>}
    <div ref={host} className="kb-md-paper" />
  </section>;
}
