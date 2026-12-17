import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

function loadModule(path) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module, exports: module.exports });
  return module.exports;
}
const sourcesModule = loadModule('src/modules/projects/requirementSources.ts');
const mapModule = loadModule('src/modules/projects/requirementMindmap.ts');
const path = 'src/modules/projects/RequirementsReading.tsx';
const text = readFileSync(path, 'utf8');
const parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = new Map();
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) declarations.set(node.name.text, node);
  ts.forEachChild(node, visit);
}
visit(parsed);
const declaration = name => declarations.get(name).getText(parsed);
const compiled = ts.transpileModule(`module.exports = function(env) {
  const {project, sources, reads, mode, api} = env;
  const useMemo = fn => fn(), useCallback = fn => fn;
  const alive = env.alive ?? {current:true}, rootSequence = env.rootSequence ?? {current:0}, generations = {current:new Map()}, cache = {current:{}};
  const publish = (key, read) => cache.current[key] = read;
  const renderMarkdown = async text => text;
  const idFor = source => source.key;
  const onReload = () => {}, dispatching = false, onDispatch = () => {};
  const ReadingHtml = ({html}) => React.createElement('div', {className:'req-markdown', dangerouslySetInnerHTML:{__html:html}});
  const ${declaration('kindNames')};
  const ${declaration('vision')};
  const ${declaration('displayRoot')};
  const ${declaration('displaySources')};
  const ${declaration('load')};
  const ${declaration('PREVIEW_HEADING')};
  const ${declaration('document')};
  return {vision, displayRoot, displaySources, load, document, cache};
}`, { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
vm.runInNewContext(compiled, { module, React, splitReadingFrontMatter: sourcesModule.splitReadingFrontMatter });
let checks = 0;
function check(label, value) { assert.ok(value, label); checks++; }
const project = {id:'P1',name:'项目名称',rootUri:'/fixture'};
function setup(options = {}) {
  const calls = [];
  const api = {
    fsListDir: async (...args) => { calls.push(['list', ...args]); if (options.listError) throw new Error('permission denied'); return options.missing ? [] : [{name:'README.md',path:'/fixture/README.md',isDir:false}]; },
    fsReadFile: async (...args) => { calls.push(['read', ...args]); if (options.readError) throw new Error('read failed'); if (options.pending) return options.pending; return options.body ?? '# README标题\n\n原始内容'; },
  };
  const env = { project:options.project ?? project, sources:options.sources ?? [], reads:{}, mode:'document', api, alive:{current:true}, rootSequence:{current:0} };
  return {env,calls,view:module.exports(env)};
}
for (const missing of [false,true]) {
  const fixture = setup({missing});
  const {displayRoot} = fixture.view;
  check('无 Vision 使用项目名称且不创建实体', displayRoot.title === project.name && displayRoot.node === null && displayRoot.entityId === null && displayRoot.kind === 'project');
  await fixture.view.load(displayRoot);
  const result = fixture.view.cache.current[displayRoot.key];
  check('README 缺失返回空正文，存在时保留原文', result.state === 'ready' && result.text === (missing ? '' : '# README标题\n\n原始内容'));
  check('始终使用项目权限范围读取', fixture.calls.every(call => call[1] === project.rootUri));
  check('缺文件不调用读取', fixture.calls.filter(call => call[0] === 'read').length === (missing ? 0 : 1));
  fixture.env.reads[displayRoot.key] = result;
  for (const mode of ['document','preview']) {
    fixture.env.mode = mode;
    const html = renderToStaticMarkup(module.exports(fixture.env).document(displayRoot));
    check(`${mode} 根标题为项目名且不显示 Vision/元数据`, html.includes(project.name) && !html.includes('Vision') && !html.includes('未登记状态') && !html.includes('req-entity-meta'));
    check(`${mode} 无 README 时不显示正文占位`, missing ? !html.includes('没有 Markdown 正文') && !html.includes('原始内容') : html.includes('原始内容'));
  }
}
for (const kind of ['listError','readError']) {
  const f = setup({[kind]:true}); await f.view.load(f.view.displayRoot);
  check(`${kind} 不当作缺文件`, f.view.cache.current[f.view.displayRoot.key].state === 'error');
}
const realVision = {key:'vision',kind:'vision',entityId:'VISION-1',title:'真实愿景',node:null};
const real = setup({sources:[realVision]});
check('真实 Vision 优先且不创建项目替身', real.view.vision === realVision && real.view.displayRoot === null && real.view.displaySources.length === 1);
const firstRoot = setup().view.displayRoot;
const movedRoot = setup({project:{...project,rootUri:'/moved'}}).view.displayRoot;
check('项目路径隔离根身份', firstRoot.key !== movedRoot.key);
const markdownReadme = '---\ntitle: README原始元数据\n---\n# 正文\n\n内容';
const fullReadme = setup({body:markdownReadme});
await fullReadme.view.load(fullReadme.view.displayRoot);
check('README原始内容不按需求front matter裁剪', fullReadme.view.cache.current[fullReadme.view.displayRoot.key].html === markdownReadme);
const emptyReadme = setup({body:''});
await emptyReadme.view.load(emptyReadme.view.displayRoot);
emptyReadme.env.reads[emptyReadme.view.displayRoot.key] = emptyReadme.view.cache.current[emptyReadme.view.displayRoot.key];
check('空README不生成正文占位', !renderToStaticMarkup(module.exports(emptyReadme.env).document(emptyReadme.view.displayRoot)).includes('没有 Markdown 正文'));
for (const invalidation of ['unmounted','revision']) {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const stale = setup({pending});
  const loading = stale.view.load(stale.view.displayRoot);
  await Promise.resolve();
  if (invalidation === 'unmounted') stale.env.alive.current = false;
  else stale.env.rootSequence.current++;
  finish('# 旧请求内容'); await loading;
  check(`${invalidation} 旧请求不得发布正文`, stale.view.cache.current[stale.view.displayRoot.key].state === 'loading');
}
const root = firstRoot;
const epic = {key:'epic',kind:'epic',entityId:'EPIC-1',title:'目标',node:{parentId:null}};
const feature = {key:'feature',kind:'feature',entityId:'FEAT-1',title:'能力',node:{parentId:'EPIC-1'}};
const story = {key:'story',kind:'story',entityId:'STORY-1',title:'场景',node:{parentId:'FEAT-1'}};
const raw = [root,epic,feature,story];
const before = JSON.stringify(raw);
const rows = sourcesModule.orderReadingSources(raw);
check('阅读树层级 项目→Epic→Feature→Story', JSON.stringify(rows.map(r => r.depth)) === '[0,1,2,3]');
check('读取投影不修改源数据', JSON.stringify(raw) === before);
const nodes = mapModule.mindmapSource(raw);
const layout = mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},nodes,new Set());
check('导图四节点与三连线', layout.nodes.length === 4 && layout.edges.length === 3);
check('导图项目根不是 Vision', layout.nodes.some(n => n.kind === 'project') && !layout.nodes.some(n => n.kind === 'vision'));
check('导图折叠项目根保留根节点', mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},nodes,new Set([root.key])).nodes.length === 1);
check('派生导图不修改源数据', JSON.stringify(raw) === before);
const orphaned = [...nodes, {id:'ORPHAN',kind:'story',parentId:'MISSING',title:'孤立故事'}, {id:'file',kind:'file',parentId:null,title:'普通文档'}];
const orphanLayout = mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},orphaned,new Set());
check('导图保留孤立故事与普通文档', orphanLayout.nodes.some(n => n.id === 'ORPHAN' && n.broken) && orphanLayout.nodes.some(n => n.id === 'file'));
const cycle = [{id:root.key,kind:'project',parentId:null,title:project.name}, {id:'F-CYCLE',kind:'feature',parentId:'S-CYCLE',title:'循环特性'}, {id:'S-CYCLE',kind:'story',parentId:'F-CYCLE',title:'循环故事'}];
const cycleLayout = mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},cycle,new Set());
check('不可达循环分量保留一次', cycleLayout.nodes.length === 3 && new Set(cycleLayout.nodes.map(n => n.id)).size === 3);
check('循环分量关系异常有标识', cycleLayout.nodes.some(n => n.broken));
const brokenVision = [{id:'V',kind:'vision',parentId:null,title:'真实愿景'}, {id:'E-MISSING',kind:'epic',parentId:'MISSING',title:'缺失父项'}];
check('真实Vision下缺父Epic不丢失', mapModule.layoutMindmap(brokenVision[0],brokenVision,new Set()).nodes.some(n => n.id === 'E-MISSING' && n.broken));
check('正常折叠后代不被异常兜底展开', mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},nodes,new Set(['EPIC-1'])).nodes.length === 2);
function prototypeFunctions(path, names, env) {
  const sourceText = readFileSync(path,'utf8');
  const ast = ts.createSourceFile(path,sourceText,ts.ScriptTarget.Latest,true);
  const functions = new Map();
  function collect(node) {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text,node.getText(ast));
    ts.forEachChild(node,collect);
  }
  collect(ast);
  const m = {exports:{}};
  vm.runInNewContext(names.map(name => functions.get(name)).join('\n') + `\nmodule.exports={${names.join(',')}};`, {module:m,...env});
  return m.exports;
}
const prototypeRoot = {id:'project-root',kind:'project',displayRoot:true,title:'项目名称'};
const prototypeEpic = {id:'E',kind:'epic',parent:'MISSING-VISION',title:'Epic标题'};
const prototypeFeature = {id:'F',kind:'feature',parent:'E',title:'Feature标题'};
const prototypeData = {vision:prototypeRoot,all:[prototypeRoot,prototypeEpic,prototypeFeature]};
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const workspacePrototype = prototypeFunctions('docs/UI/workbench-v4/requirements-workspace.js',['displayParent','ordered','treeRows','previewTocHtml'],{
  esc,icon:()=>'',button:(action,label,extra='')=>`<button data-act="${action}" ${extra}>${label}</button>`,kindNames:{project:'项目',epic:'Epic',feature:'Feature'},key:(p,n)=>n.id,
});
const prototypeBefore = JSON.stringify(prototypeData);
const ordered = workspacePrototype.ordered(prototypeData.all);
check('原型缺失Vision父项Epic统一归项目根', JSON.stringify(ordered.map(row => row.depth)) === '[0,1,2]');
const prototypeToc = workspacePrototype.previewTocHtml({},prototypeData);
check('原型预览目录包含缺父Epic和其Feature', prototypeToc.includes('Epic标题') && prototypeToc.includes('Feature标题'));
const prototypeTree = workspacePrototype.treeRows({}, {query:'',collapsed:new Set(['project-root'])}, prototypeData.all);
check('原型折叠项目根隐藏Epic及后代', !prototypeTree.includes('Epic标题') && !prototypeTree.includes('Feature标题'));
const prototypeMap = prototypeFunctions('docs/UI/workbench-v4/requirements-mindmap.js',['textWidth','rawChildrenOf','childrenOf','layout','outlineHtml'],{
  esc,icon:()=>'',KIND_ORDER:{project:0,vision:0,epic:1,feature:2,story:3},KIND_LABEL:{project:'项目',vision:'Vision',epic:'Epic',feature:'Feature',story:'Story'},H_GAP:58,V_GAP:16,NODE_H:46,stateOf:()=>({collapsed:new Set(),selected:null}),
});
const protoLayout = prototypeMap.layout(prototypeData.vision,node=>prototypeMap.childrenOf(prototypeData,node,new Set()));
check('原型导图正常节点数量',protoLayout.nodes.length === 3);
check('原型导图布局不修改原始实体',JSON.stringify(prototypeData) === prototypeBefore);
const cyclicData = {vision:prototypeRoot,all:[prototypeRoot,{id:'E',kind:'epic',parent:'F',title:'循环Epic'},{id:'F',kind:'feature',parent:'E',title:'循环Feature'}]};
const outline = prototypeMap.outlineHtml({id:'P1'},{},cyclicData);
check('原型可达循环目录不递归溢出且无重复', (outline.match(/循环Epic/g) ?? []).length === 1 && (outline.match(/循环Feature/g) ?? []).length === 1);
const disconnectedData = {vision:prototypeRoot,all:[prototypeRoot,{id:'F',kind:'feature',parent:'S',title:'独立循环特性'},{id:'S',kind:'story',parent:'F',title:'独立循环故事'}]};
check('原型不可达循环完整呈现', prototypeMap.layout(prototypeRoot,node=>prototypeMap.childrenOf(disconnectedData,node,new Set())).nodes.length === 3);
check('原型正常折叠不被兜底展开', prototypeMap.layout(prototypeRoot,node=>prototypeMap.childrenOf(prototypeData,node,new Set(['E']))).nodes.length === 2);
const descendantFirstCycle = [cycle[0],{id:'T',kind:'story',parentId:'F',title:'先出现的后代'},{id:'F',kind:'feature',parentId:'S',title:'循环祖先'},{id:'S',kind:'story',parentId:'F',title:'循环祖先二'}];
const descendantFirstLayout = mapModule.layoutMindmap({id:root.key,kind:'project',title:project.name},descendantFirstCycle,new Set(['F']));
check('正式后代先出现时折叠祖先仍隐藏后代', descendantFirstLayout.nodes.length === 2 && !descendantFirstLayout.nodes.some(n=>n.id === 'T'));
const protoDescendantFirst = {vision:prototypeRoot,all:[prototypeRoot,...descendantFirstCycle.slice(1).map(n=>({...n,parent:n.parentId}))]};
const protoDescendantFirstLayout = prototypeMap.layout(prototypeRoot,node=>prototypeMap.childrenOf(protoDescendantFirst,node,new Set(['F'])));
check('原型后代先出现时折叠祖先仍隐藏后代', protoDescendantFirstLayout.nodes.length === 2 && !protoDescendantFirstLayout.nodes.some(n=>n.id === 'T'));
console.log(`CR-066 AC-39 投影、README读取、渲染与导图逻辑 ${checks}/${checks} 通过；不是浏览器交互或视觉验收。`);
