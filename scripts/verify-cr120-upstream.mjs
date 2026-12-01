import fs from 'node:fs';import crypto from 'node:crypto';import {pathToFileURL} from 'node:url';
const root='docs/参考/lm-detector';
// 使用固定上游TS算法的独立JS转译，生成同输入跨实现黄金结果。
const ts=await import('typescript');const out='docs/tmp/cr120-upstream';fs.mkdirSync(out,{recursive:true});
for(const [name,rel] of [['fingerprint-core','shared/fingerprint-core.js'],['shared-detector','shared/shared-detector.ts'],['positional','shared/positional.ts'],['detector-codec','shared/detector-codec.ts']]){
 let source=fs.readFileSync(root+'/'+rel,'utf8');let code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
 code=code.replace(/from ['"]\.\/([^'"]+)['"]/g,(_,n)=>`from './${n.replace(/\.js$/,'')}.mjs'`);fs.writeFileSync(`${out}/${name}.mjs`,code);
}
const {decodeDetector}=await import(pathToFileURL(process.cwd()+'/'+out+'/detector-codec.mjs'));const {analyzeSharedOutputs}=await import(pathToFileURL(process.cwd()+'/'+out+'/shared-detector.mjs'));
const bank=JSON.parse(fs.readFileSync(root+'/data/unified_bank.json'));const bytes=fs.readFileSync(root+'/data/shared_detector.bin');const artifact=decodeDetector(new Uint8Array(bytes));const fixtures=JSON.parse(fs.readFileSync('src-tauri/tests/fixtures/cr120-reference-replay.json'));
const golden=fixtures.map(f=>{const a=analyzeSharedOutputs(f.outputs,bank,artifact,{allowPartial:true});return {model:f.model,outputs:f.outputs,top:a.results.slice(0,3).map(x=>({id:x.model,score:x.score,probability:x.probability})),decision:a.decision||'scored',purpose:'reference-replay-not-independent-evaluation'};});fs.writeFileSync('src-tauri/tests/fixtures/cr120-reference-golden.json',JSON.stringify(golden,null,2));console.log(golden.map(g=>({model:g.model,top:g.top})));
