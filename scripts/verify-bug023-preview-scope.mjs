// 执行真实预览夹具的目录命令，验证第三参数资料域契约；不安装浏览器mock或访问磁盘资料。
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import ts from 'typescript';
globalThis.window={location:{search:'?preview=design'}};
const source=readFileSync('src/smoke/design-preview.ts','utf8')
 .replace('import { PROJECT_ICON_IDS, KB_ICON_IDS, ICON_COLORS } from "@/components/icon-tiles";', 'const PROJECT_ICON_IDS=[], KB_ICON_IDS=[], ICON_COLORS=[];')+'\nexport {createFixture};';
const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {createFixture}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const fixture=createFixture(), projects=await fixture.dispatch('list_projects',{}), rootUri=projects[0].rootUri;
const call=(args)=>fixture.dispatch('fs_list_tree',{rootUri,maxDepth:20,...args});
const checks=[];
async function test(name,run){await run();checks.push({name,pass:true});}
await test('缺省范围保持全树',async()=>{const rows=await call({});assert(rows.some(x=>!x.path.startsWith(rootUri+'/docs/')));});
await test('设计资料仅docs范围',async()=>{const rows=await call({relPath:'docs'});assert(rows.length>0);assert(rows.every(x=>x.path.startsWith(rootUri+'/docs/')));});
await test('模型资料仅docs/DB范围',async()=>{const rows=await call({relPath:'docs/DB'});assert(rows.length>0);assert(rows.every(x=>x.path.startsWith(rootUri+'/docs/DB/')));});
await test('缺失资料域为空',async()=>assert.deepEqual(await call({relPath:'docs/missing'}),[]));
await test('父路径明确拒绝',async()=>assert.rejects(call({relPath:'docs/../src'}),/拒绝跨目录路径/));
await test('绝对资料域明确拒绝',async()=>assert.rejects(call({relPath:rootUri+'/docs'}),/相对路径/));
await test('文件不能作为资料域',async()=>{const file=(await call({relPath:'docs'})).find(x=>!x.isDir);assert(file);await assert.rejects(call({relPath:file.path.slice(rootUri.length+1)}),/不是目录/);});
await test('零深度返回空',async()=>assert.deepEqual(await call({relPath:'docs',maxDepth:0}),[]));
writeFileSync('docs/Test/bug023-fix/preview-scope.json',JSON.stringify({at:new Date().toISOString(),checks},null,2));
console.log(JSON.stringify({passed:checks.length,total:checks.length}));
delete globalThis.window;
