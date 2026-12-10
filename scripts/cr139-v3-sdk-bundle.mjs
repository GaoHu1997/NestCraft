import {build} from 'esbuild';import fs from 'node:fs';import path from 'node:path';
const out='docs/tmp/cr139-v3-sdk-bundle';fs.mkdirSync(out,{recursive:true});
await build({entryPoints:['scripts/cr139-v3-sdk-harness.tsx'],bundle:true,format:'esm',target:'es2022',outfile:out+'/harness.js',alias:{'@':path.resolve('src')},loader:{'.css':'css'},jsx:'automatic',logLevel:'warning',define:{'process.env.NODE_ENV':'"production"'}});
fs.writeFileSync(out+'/index.html','<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="harness.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="harness.js"></script></body></html>');
console.log('生产SettingsSdk隔离夹具已打包；IPC为合成回执');

await build({entryPoints:['scripts/cr139-v3-chat-harness.tsx'],bundle:true,format:'esm',target:'es2022',outfile:out+'/chat.js',alias:{'@':path.resolve('src')},loader:{'.css':'css','.woff':'file','.woff2':'file','.svg':'file','.png':'file'},jsx:'automatic',logLevel:'warning',define:{'process.env.NODE_ENV':'"production"'}});
fs.writeFileSync(out+'/chat.html','<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="chat.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="chat.js"></script></body></html>');
