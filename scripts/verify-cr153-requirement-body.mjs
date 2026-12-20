import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const path = 'src/modules/projects/RequirementsReading.tsx';
const text = readFileSync(path, 'utf8');
const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
let toolbar;
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declarations.set(node.name.text, node);
  if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.getText(source) === 'className' && attr.initializer?.getText(source) === '"req-toolbar"')) toolbar = node.getText(source);
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(toolbar);
const splitText = readFileSync('src/modules/projects/requirementSources.ts', 'utf8');
const splitModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(splitText, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { module: splitModule, exports: splitModule.exports });
const splitReadingFrontMatter = splitModule.exports.splitReadingFrontMatter;
const code = `module.exports = function(env) {
  const {mode, reads, current, dispatching, onDispatch, onEdit} = env;
  const idFor = source => source.key;
  const onReload = () => {};
  const load = () => {};
  const Icon = () => null;
  const ReadingHtml = ({html}) => React.createElement('div', {className:'req-markdown', dangerouslySetInnerHTML:{__html:html}});
  const showTree = true, isMap = false, isPreview = mode === 'preview';
  const treePane = {visible:true}, tocPane = {visible:true}, restoreRest = null;
  const appCtx = null;
  const project = { id: 'demo-proj', name: '演示项目' };
  const ${declarations.get('kindNames').getText(source)};
  const ${declarations.get('PREVIEW_HEADING').getText(source)};
  const ${declarations.get('document').getText(source)};
  return {document, toolbar: ${toolbar}};
}`;
const compiled = ts.transpileModule(code, { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, React, require, splitReadingFrontMatter });
let checks = 0;
function check(label, actual, expected) { assert.deepEqual(actual, expected, label); checks++; }
function make(kind, state = 'ready', body = '# 源文档标题\n\n原始正文') {
  const source = {key:'selected', kind, entityId:'DEMO-ID', sourceUri:'/demo/source.md', title:'索引标题', node:{kind, status:'completed'}, warning:null, error:null};
  const text = `---\nid: DEMO-ID\nstatus: completed\n---\n${body}`;
  const split = splitReadingFrontMatter(text);
  const reads = {selected:{state, text, body: split.body, metadata: split.metadata, html:body ? '<h1>源文档标题</h1><p>原始正文</p>' : '', error:'模拟读取错误'}};
  const dispatches = [];
  const env = {mode:'document', reads, current:source, dispatching:false, onDispatch:(...args) => dispatches.push(args), onEdit:() => {}};
  return {source, reads, env, dispatches};
}
function buttons(element) {
  if (!React.isValidElement(element)) return [];
  return [...(element.type === 'button' ? [element] : []), ...React.Children.toArray(element.props.children).flatMap(buttons)];
}
for (const kind of ['epic','feature','story']) {
  const f = make(kind);
  const result = module.exports(f.env);
  const html = renderToStaticMarkup(result.document(f.source));
  check(`${kind} 保留源正文标题`, html.includes('<h1>源文档标题</h1>'), true);
  check(`${kind} 无生成标题`, html.includes('索引标题'), false);
  for (const extra of ['req-entity-meta','项目源文件：','源文件元数据','requirement-flow-title','<button']) check(`${kind} 正文不包含 ${extra}`, html.includes(extra), false);
  const toolbarButtons = buttons(result.toolbar);
  const dispatch = toolbarButtons.find(button => button.props.children === '派发');
  check(`${kind} 派发在正文外`, Boolean(dispatch), true);
  check(`${kind} 读取完成可派发`, dispatch.props.disabled, false);
  dispatch.props.onClick();
  check(`${kind} 派发保留节点及完整原文`, f.dispatches[0], [f.source.node, f.reads.selected.text]);
  f.env.dispatching = true;
  check(`${kind} 派发中禁用`, buttons(module.exports(f.env).toolbar).find(button => button.props.children === '生成中…').props.disabled, true);
  for (const state of ['loading','error']) {
    const pending = make(kind, state);
    const view = module.exports(pending.env);
    const html = renderToStaticMarkup(view.document(pending.source));
    check(`${kind} ${state} 显示状态`, html.includes(state === 'error' ? '读取文档失败' : '读取文档中…'), true);
    check(`${kind} ${state} 禁止派发`, buttons(view.toolbar).find(button => button.props.children === '派发').props.disabled, true);
  }
  const empty = make(kind, 'ready', '');
  check(`${kind} 只有front matter不当正文`, renderToStaticMarkup(module.exports(empty.env).document(empty.source)).includes('没有 Markdown 正文'), true);
  f.env.mode = 'preview';
  const preview = renderToStaticMarkup(module.exports(f.env).document(f.source));
  check(`${kind} 全文保留实体标题`, preview.includes('索引标题'), true);
  check(`${kind} 全文保留元数据`, preview.includes('源文件元数据'), true);
  check(`${kind} 全文不新增派发`, buttons(module.exports(f.env).toolbar).some(button => button.props.children === '派发'), false);
}
const vision = make('vision');
check('Vision 展示不受影响', renderToStaticMarkup(module.exports(vision.env).document(vision.source)).includes('req-entity-meta'), true);
check('普通无front matter文档保持原文', splitReadingFrontMatter('普通正文').body, '普通正文');
check('CRLF front matter 隔离', splitReadingFrontMatter('---\r\nid: example\r\n---\r\n# 标题').body, '# 标题');
console.log(`CR-153 源码渲染分支与派发回调检查 ${checks}/${checks} 通过；未验证浏览器布局或动态滚动。`);
