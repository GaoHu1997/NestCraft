import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { mockIPC } from '@tauri-apps/api/mocks';
import { Reader } from '../src/modules/knowledge/Reader';
import { knowledgeSession, configureKnowledgeCacheBudget } from '../src/modules/knowledge/knowledgeWorkspace';
import { installScrollbarReveal } from '../src/components/scrollbar';
import '../src/theme/tokens.css';
import '../src/theme/base.css';

// BUG-055: real Reader / MarkdownContent / Worker, only IPC data is synthetic.
const query = new URLSearchParams(location.search);
document.documentElement.dataset.theme = query.get('theme') ?? 'light';
const scenario = query.get('scene') ?? 'normal';
const text = (label: string, n = 24) => Array.from({ length: n }, (_, i) => `${label}合成段落 ${i + 1}：仅用于库内导航验证，所有内容均非用户资料。`).join('\n\n');
const source = [
  '# 从引用打开目标文档', '', text('来源', 8), '', '## 普通相对链接', '',
  '[发布流程](./发布流程.md#回滚步骤)', '', '[索引说明](../索引说明.md#构建状态)', '',
  '[接口约定](../接口%20约定.md#字段边界)', '', '[附件说明](../../附件/说明.txt)', '',
  '## 双链与歧义', '', '[[发布流程#回滚步骤|双链发布]]', '', '[[索引说明|选择同名]]', '',
  '[[慢链接|慢速解析]]', '', '[[发布流程|双链首部]]', '',
  '[[新建笔记|显式新建]]', '', '[外部新增](./新增文档.md)', '', '[图片附件](../../附件/图片.png)', '',
  '## 缺失与安全拒绝', '', '[旧版清单](./旧版清单.md)', '', '[无此章节](./发布流程.md#未收录标题)', '',
  '[库外路径](../../../库外/记录.md)', '', '[内部目录](../../.ai-md/private.ai.md)', '',
  '[外部资料](https://example.invalid/guide)', '', '[非法盘符](C:/private/note.md)', '',
  '## 本页定位', '', '[本页章节](#普通相对链接)', '', '[[#普通相对链接|本页双链]]', '',
  '脚注引用[^1]。', '', '```text', '合成超宽代码行 '.repeat(100), '```', '', text('来源末尾', 30), '',
  '[^1]: 合成脚注正文。',
].join('\n');
const files = [
  { id: 'source', path: '项目/指南/入口说明.md', body: source },
  { id: 'release', path: '项目/指南/发布流程.md', body: `# 发布流程\n\n${text('发布前检查')}\n\n## 回滚步骤\n\n目标章节的唯一验证标记 TARGET-ROLLBACK。\n\n${text('恢复后复核')}` },
  { id: 'index', path: '项目/索引说明.md', body: `# 索引说明\n\n${text('构建前', 20)}\n\n## 构建状态\n\n项目索引目标 TARGET-PROJECT。\n\n${text('索引后', 24)}` },
  { id: 'archive', path: '归档/索引说明.md', body: '# 归档索引说明\n\n## 归档状态\n\n归档目标 TARGET-ARCHIVE。' },
  { id: 'api', path: '项目/接口 约定.md', body: '# 接口约定\n\n## 字段边界\n\n编码空格目标 TARGET-ENCODING。' },
  { id: 'control', path: '项目/指南/对照.md', body: '# 对照文档\n\n## 对照章节\n\n后续主动选择 CONTROL-LATEST。' },
  { id: 'attachment', path: '附件/说明.txt', body: '合成普通文本附件 ATTACHMENT-TARGET。' },
  { id: 'image', path: '附件/图片.png', body: '' },
];
const calls: { command: string; args: any }[] = [];
const file = (id: string) => { const value = files.find(item => item.id === id); if (!value) throw new Error(`KB_FILE_MISSING: ${id}`); return value; };
const info = (id: string) => {
  const f = file(id);
  return { noteId: id, title: f.path.split('/').pop()!.replace(/\.md$/, ''), relativeUri: f.path, sizeBytes: id === 'image' ? 2 * 1024 * 1024 : new TextEncoder().encode(f.body).length, kind: id === 'image' ? 'image' : f.path.endsWith('.md') ? 'markdown' : 'text', mime: id === 'image' ? 'image/png' : f.path.endsWith('.md') ? 'text/markdown' : 'text/plain', previewSupported: true, editable: f.path.endsWith('.md'), hash: `hash-${id}` };
};
const entry = (path: string, isDir: boolean, id?: string) => ({ id: id ?? `dir:${path}`, noteId: id ?? `dir:${path}`, relativeUri: path, title: path.split('/').pop(), isDir, sizeBytes: isDir ? '0' : String(info(id!).sizeBytes), sourceRevision: `rev-${id ?? path}`, hasChildren: isDir });
const directories = ['项目', '项目/指南', '归档', '附件'];
const libId = 'bug055-synthetic';
const session = knowledgeSession(libId);
if (scenario === 'draft-target') {
  const f = file('release');
  session.drafts.set('release', { key: 'release', kind: 'markdown', noteId: 'release', parent: '项目/指南', relativeUri: f.path, title: '发布流程', body: f.body + '\n\n未保存草稿 DRAFT-KEEP。', baseTitle: '发布流程', baseBody: f.body, mode: query.get('edit') === '1' ? 'edit' : 'read', expectedHash: 'hash-release', sourceRevision: 'rev-release', saving: false, error: '', conflict: false, recovered: true });
}
mockIPC(async (command, raw) => {
  const args = raw as any ?? {};
  calls.push({ command, args });
  switch (command) {
    case 'plugin:event|listen': return 1;
    case 'plugin:event|unlisten': return null;
    case 'kb_list': return [{ id: libId, name: '演示资料库', enabled: true, sourceKind: 'managed-directory', sourceRef: 'synthetic-only', revision: 1, noteCount: files.length }];
    case 'kb_live_directory_close': return null;
    case 'kb_live_directory_page': {
      const rows = [...directories.map(path => entry(path, true)), ...files.map(f => entry(f.path, false, f.id))].filter(item => item.relativeUri.split('/').slice(0, -1).join('/') === args.parentUri);
      const offset = Number(args.cursor ?? 0), limit = 2;
      return { items: rows.slice(offset, offset + limit), directoryRevision: `dirrev-${args.parentUri}`, nextCursor: offset + limit < rows.length ? String(offset + limit) : null, complete: offset + limit >= rows.length, scanState: 'ready', taskId: null, error: null };
    }
    case 'kb_file_info':
      if (scenario === 'read-error' && args.noteId === 'release') throw new Error('合成目标读取失败');
      return info(args.noteId);
    case 'kb_read_file': return args.noteId === 'image' ? { info: info('image'), base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } : { info: info(args.noteId), text: file(args.noteId).body };
    case 'kb_create_markdown': {
      if (!args.name.endsWith('.md')) throw new Error('测试新建路径必须含md后缀');
      const path = [args.parentRelativeUri, args.name].filter(Boolean).join('/');
      files.push({ id: 'created', path, body: '' });
      return { noteId: 'created', relativeUri: path, title: args.name, content: '', hash: 'hash-created' };
    }
    case 'kb_links_backlinks': return [];
    case 'kb_links_outgoing':
      if (scenario === 'late-index') await new Promise(resolve => setTimeout(resolve, 1000));
      return args.noteId === 'source' ? [
        { rawTarget: '[[发布流程#回滚步骤|双链发布]]', name: '发布流程', heading: '回滚步骤', state: 'resolved', targetPath: file('release').path, targetNoteId: 'release' },
        { rawTarget: '[[发布流程|双链首部]]', name: '发布流程', state: 'resolved', targetPath: file('release').path, targetNoteId: 'release' },
        { rawTarget: '[[索引说明|选择同名]]', name: '索引说明', state: 'ambiguous' },
      ] : [];
    case 'kb_links_resolve':
      if (args.name === '新建笔记') return { state: 'unresolved', candidates: [] };
      if (args.name === '索引说明') return { state: 'ambiguous', candidates: ['index', 'archive'].map(id => ({ noteId: id, path: file(id).path, title: info(id).title })) };
      if (args.name === '慢链接') await new Promise(resolve => setTimeout(resolve, 450));
      return { state: 'resolved', targetPath: file('release').path, targetNoteId: 'release', candidates: [] };
    case 'kb_search_indexed': return { hits: [], coverage: { state: 'ready', incomplete: false }, indexEpoch: '1' };
    default: return null;
  }
});
(window as any).__bug055 = { session, calls, files, scenario, setBudget: configureKnowledgeCacheBudget };
installScrollbarReveal();
function Harness() {
  const [visible, setVisible] = useState(true);
  (window as any).__bug055.setVisible = setVisible;
  return <div style={{ display: 'flex', width: '100%', height: '100%', minHeight: 0 }}><Reader libId={libId} noteId="source" visible={visible}/></div>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
