// BUG-040：通过真实消息映射和 React 呈现核对整轮时长，拒绝排序时间推测。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url), ts=require('typescript'), React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
function load(file,deps={}) {
  const output=ts.transpileModule(readFileSync(file,'utf8'),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(output.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
  const exports={};
  vm.runInNewContext(output.outputText,{exports,require:id=>deps[id]??require(id),console},{filename:file});
  return exports;
}
const presentation=load('src/modules/chat/messagePresentation.ts');
const stubs={
  '@/components/icons':{Icon:()=>null,CliLogo:()=>null},
  '@/components/ui':{renderMarkdown:text=>React.createElement('span',null,text),useToast:()=>()=>{}},
  '@/api':{chatApproveTool:async()=>{}},
  '@tauri-apps/api/core':{convertFileSrc:p=>p},'@/modules/locate':{requestLocate:()=>{}},
  './ThinkingIndicator':{ThinkingIndicator:()=>null},
  './sessionRuntime':{toolDisplayName:name=>name,subagentTaskName:name=>name},
  './AttachmentImages':{AttachmentImages:()=>null,ImageGallery:()=>null},
  './imageSource':{decodeImgSrc:p=>p,imgFallbackPath:p=>p,resolveImgPath:p=>p},
  './messagePresentation':presentation,'./TurnNavigator':{TurnNavigator:()=>null},
  './message-zcode.css':{},'./chatErrors':load('src/modules/chat/chatErrors.ts'),
};
const {MessageList,fromChatMessage,mkMsg}=load('src/modules/chat/MessageList.tsx',stubs);
const checks=[];
function check(name,fn){fn();checks.push(name);}
const seed={id:'u',sessionId:'s',role:'user',content:'检查',metaJson:null,refsJson:null,gitContextJson:null,createdAt:1000};
const render=user=>renderToStaticMarkup(React.createElement(MessageList,{msgs:[user,mkMsg({id:'think',role:'assistant',thinking:'检查中',createdAt:1082}),mkMsg({id:'answer',role:'assistant',content:'已完成',createdAt:1082})]}));
check('82毫秒排序时间不再伪装整轮0秒',()=>{
  assert.match(render(fromChatMessage(seed)),/已工作 · 耗时未记录/);
  assert.doesNotMatch(render(fromChatMessage(seed)),/已工作 0 秒/);
});
check('宿主114703ms持久化映射与最终显示一致',()=>{
  const user=fromChatMessage({...seed,metaJson:JSON.stringify({workDurationMs:114703,workDurationSource:'host_monotonic'})});
  assert.equal(user.workDurationMs,114703);
  const markup=render(user); assert.match(markup,/已工作 1 分 54 秒/); assert.match(markup,/来自宿主单调计时/);
});
check('原生历史来源可见且不会计入子代理耗时',()=>{
  const markup=render(fromChatMessage({...seed,metaJson:JSON.stringify({workDurationMs:114703,workDurationSource:'codex_native_terminal'})}));
  assert.match(markup,/来自原生轮次完成记录/); assert.match(markup,/已工作 1 分 54 秒/);
});
check('实测亚秒与无效值分别处理',()=>{
  for(const duration of [0,82,999]) assert.match(render(fromChatMessage({...seed,metaJson:JSON.stringify({workDurationMs:duration})})),/已工作不到 1 秒/);
  for(const duration of [-1,'114703',null]) assert.match(render(fromChatMessage({...seed,metaJson:JSON.stringify({workDurationMs:duration})})),/耗时未记录/);
});
check('失败和仅工具结果的轮次仍保留固定计时',()=>{
  const user=fromChatMessage({...seed,metaJson:'{"workDurationMs":2300}'});
  const html=renderToStaticMarkup(React.createElement(MessageList,{msgs:[user,mkMsg({id:'error',role:'error',content:'执行失败',createdAt:1001})]}));
  assert.match(html,/已工作 2 秒/); assert.match(html,/执行失败/);
});
console.log(JSON.stringify({passed:checks.length,checks}));
