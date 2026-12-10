from pathlib import Path
p=Path('src/modules/knowledge/knowledge-workbench.css');s=p.read_text(encoding='utf-8')
s+='\n/* UI-CR142-v2: only this stable phase node is announced, never the ticking clock. */\n.kw-open-announcement {position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;}\n.knowledge-workspace .kw-metadata-wait {position:relative;min-height:420px;height:calc(100vh - 200px);}\n@media(max-width:640px) {.knowledge-workspace .kw-onlyoffice-wait h2 {font-size:15.5px;} .knowledge-workspace .kw-onlyoffice {min-height:420px;height:calc(100vh - 190px);} .knowledge-workspace .kw-onlyoffice-frame {min-height:360px;}}\n'
p.write_text(s,encoding='utf-8')
p=Path('src/modules/knowledge/OnlyOfficeDocument.tsx');s=p.read_text(encoding='utf-8');s=s.replace(": cancelled ? 'cancelled'", ": cancelled ? 'cancelled'\n    : busy && !session && !preparing ? 'starting'")
p.write_text(s,encoding='utf-8')
p=Path('src/modules/knowledge/MarkdownInlineEditor.tsx');s=p.read_text(encoding='utf-8');s=s.replace("        if (state.selection.$from.parent.type.spec.code)", "        const insideCell = Array.from({ length: state.selection.$from.depth }, (_, index) => state.selection.$from.node(index + 1)).some(node => node.type === n.table_cell || node.type === n.table_header);\n        if (insideCell || state.selection.$from.parent.type.spec.code)")
p.write_text(s,encoding='utf-8')
p=Path('src/modules/knowledge/Reader.tsx');s=p.read_text(encoding='utf-8');s=s.replace("startedAt: performance.now() });\n  const [noteLoading", "startedAt: performance.now(), pending: true });\n  const [noteLoading")
s=s.replace("if (openingAction.current.noteId !== node.noteId) openingAction.current = { noteId: node.noteId, startedAt: performance.now() };", "if (!openingAction.current.pending || openingAction.current.noteId !== node.noteId) openingAction.current = { noteId: node.noteId, startedAt: performance.now(), pending: true };\n    openingAction.current.pending = false;")
s=s.replace("openingAction.current = { noteId: key, startedAt: performance.now() };", "openingAction.current = { noteId: key, startedAt: performance.now(), pending: true };")
p.write_text(s,encoding='utf-8')
p=Path('docs/UI/knowledge-cr142/index.html');s=p.read_text(encoding='utf-8').replace("document.documentElement.dataset.designVersion = 'UI-CR142-v1'", "document.documentElement.dataset.designVersion = 'UI-CR142-v2'");p.write_text(s,encoding='utf-8')
