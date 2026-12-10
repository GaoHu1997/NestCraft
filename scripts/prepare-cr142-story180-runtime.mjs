// STORY180: copy only installed Office tool/runtime files to an isolated test root; never sessions/user data.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const root=path.resolve('.');
const source=path.resolve(process.argv[2]??'D:/devlop/NestCraft_portable/data/office/onlyoffice/runtime');
const destination=path.resolve(process.argv[3]??'docs/tmp/cr142-story180-desktop');
if(!destination.toLowerCase().startsWith(path.join(root,'docs/tmp/cr142-story180-').toLowerCase()))throw Error('isolation root required');
const out=path.resolve('docs/Test/evidence-cr142/ole180/desktop');fs.mkdirSync(out,{recursive:true});
const runtime=path.join(destination,'data/office/onlyoffice/runtime');
const excluded=new Set(['app_data','logs','temp','local.json','nginx.pid']);
let files=0,bytes=0;const before=[];
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
for(const rel of ['{app}/server/FileConverter/bin/x2t.exe','{app}/server/DocService/docservice.exe','{app}/server/FileConverter/converter.exe','{app}/nginx/nginx.exe','{app}/.nestcraft-ready','{app}/.nestcraft-scroll-adapter.json']){
  const p=path.join(source,rel);before.push({relative:rel,exists:fs.existsSync(p),bytes:fs.existsSync(p)?fs.statSync(p).size:0,sha256:fs.existsSync(p)?hash(p):null});
}
console.log('copy start',destination);
fs.cpSync(source,runtime,{recursive:true,filter:p=>{if(excluded.has(path.basename(p).toLowerCase()))return false;const s=fs.statSync(p);if(s.isFile()){files++;bytes+=s.size;}return true;}});
for(const folder of ['roaming','local','temp','webview'])fs.mkdirSync(path.join(destination,folder),{recursive:true});
const report={at:new Date().toISOString(),source,runtime,destination,files,bytes,excluded:[...excluded],keyFiles:before.map(r=>({...r,copySha256:r.exists?hash(path.join(runtime,r.relative)):null,sourceUnchanged:r.exists?hash(path.join(source,r.relative))===r.sha256:true})),scope:'Runtime tools only; no sessions/library/user document paths read; separate APPDATA/LOCALAPPDATA/TEMP/WebView/db expected by native runner.'};
fs.writeFileSync(path.join(out,'runtime-ready.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
