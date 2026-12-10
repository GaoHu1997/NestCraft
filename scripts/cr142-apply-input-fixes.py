from pathlib import Path
p=Path('src/modules/knowledge/MarkdownInlineEditor.tsx')
s=p.read_text(encoding='utf-8').replace('type MarkType, ','')
s=s.replace("import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';", "import { undoInputRule } from 'prosemirror-inputrules';\nimport { markdownInputRules, markdownDividerOnEnter } from './markdownInputRules';")
a=s.index('/**\n * 行内标记快捷输入')
b=s.index('export function MarkdownInlineEditor',a)
s=s[:a]+s[b:]
s=s.replace("const [slash, setSlash] = useState<number | null>(null);", "const [slash, setSlash] = useState<number | null>(null);\n  const [format, setFormat] = useState('p');")
s=s.replace("'Mod-z': undo,", "'Mod-z': chainCommands(undoInputRule, undo), 'Backspace': chainCommands(undoInputRule, baseKeymap.Backspace),")
s=s.replace("'Enter': chainCommands(splitListItem(n.list_item), baseKeymap.Enter)", "'Enter': chainCommands(markdownDividerOnEnter, splitListItem(n.list_item), baseKeymap.Enter)")
a=s.index('        if (!text.includes(')
b=s.index('        return true;',a)+len('        return true;')
s=s[:a]+'''        if (state.selection.$from.parent.type.spec.code) { editor.dispatch(state.tr.insertText(text).scrollIntoView()); return true; }
        // Parse marked Markdown even when it consists of a single block. A pasted
        // block has no identity in the source document: never retain its origin.
        if (/^(?:#{1,6} |>|[-+*] |\\d+\\. |\\[[ xX]\\] |```|---(?:$|\\s))/m.test(text)) {
          try {
            const parsed = importMarkdown(text);
            if (!parsed.hasProtected) {
              const detach = (node: PMNode): PMNode => node.isText ? node : node.type.create({ ...node.attrs, origin: null }, Fragment.fromArray(Array.from({ length: node.childCount }, (_, index) => detach(node.child(index)))), node.marks);
              const nodes: PMNode[] = [];
              parsed.doc.forEach(node => nodes.push(detach(node)));
              const tr = state.tr.replaceSelection(Slice.maxOpen(Fragment.fromArray(nodes)));
              tr.doc.check(); editor.dispatch(tr.scrollIntoView()); return true;
            }
          } catch { /* Keep literal text if this structure cannot be inserted here. */ }
        }
        if (!text.includes('\\n')) { editor.dispatch(state.tr.insertText(text).scrollIntoView()); return true; }
        editor.dispatch(state.tr.replaceSelection(Slice.maxOpen(Fragment.fromArray(text.split('\\n').map(line => n.paragraph.create(null, line ? schema.text(line) : null))))).scrollIntoView());
        return true;''' + s[b:]
s=s.replace('        instance.updateState(next);','''        instance.updateState(next);
        const parent = next.selection.$from.parent;
        setFormat(parent.type === n.heading ? String(parent.attrs.level) : 'p');''')
s=s.replace('value="" onChange=', 'value={format} onChange=')
s=s.replace('<option value="" disabled>正文</option><option value="p">正文段落</option><option value="1">标题 1</option><option value="2">标题 2</option><option value="3">标题 3</option>', '<option value="p">正文</option>{[1,2,3,4,5,6].map(level => <option key={level} value={level}>标题 {level}</option>)}')
s=s.replace("{tool('撤销', '↶', undo)}", "{tool('撤销', '↶', chainCommands(undoInputRule, undo))}")
p.write_text(s,encoding='utf-8')
# Original CFB validation cannot accept process-unproven placeholders.
p=Path('src-tauri/src/commands/kb_openxml_parts.rs');s=p.read_text(encoding='utf-8')
s=s.replace('    // 去活化占位：交给内核的副本里该部件是等长全零，内核不会实例化它。\n    // 原始 CFB 必有签名，因此全零只可能来自本进程生成的占位。\n    if !bytes.is_empty() && bytes.iter().all(|byte| *byte == 0) { return Ok(()); }\n','')
p.write_text(s,encoding='utf-8')
