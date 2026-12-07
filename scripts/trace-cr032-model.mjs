import { createServer, request } from 'node:http';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const port=Number(process.argv[2]??37883);
const out=resolve('docs/Test/cr032-repair/model-trace',`${Date.now()}-${port}`);mkdirSync(out,{recursive:true});
let sequence=0;
createServer((incoming,outgoing)=>{
  const id=String(++sequence).padStart(3,'0');
  const requestChunks=[];
  incoming.on('data',chunk=>requestChunks.push(chunk));
  incoming.on('end',()=>{
    const body=Buffer.concat(requestChunks);
    writeFileSync(join(out,`${id}-request.json`),body);
    const upstream=request({hostname:'127.0.0.1',port:3425,path:incoming.url,method:incoming.method,headers:{...incoming.headers,host:'127.0.0.1:3425'}},response=>{
      outgoing.writeHead(response.statusCode,response.headers);
      const responseChunks=[];
      response.on('data',chunk=>{responseChunks.push(chunk);appendFileSync(join(out,`${id}-response.sse`),chunk);outgoing.write(chunk);});
      response.on('end',()=>{writeFileSync(join(out,`${id}-response.sse`),Buffer.concat(responseChunks));outgoing.end();console.log(`${id} status=${response.statusCode} bytes=${responseChunks.reduce((sum,chunk)=>sum+chunk.length,0)}`);});
      response.on('error',()=>outgoing.destroy());
    });
    upstream.on('error',error=>{writeFileSync(join(out,`${id}-error.txt`),error.message);if(!outgoing.headersSent)outgoing.writeHead(502);outgoing.end();});
    outgoing.on('close',()=>{if(!outgoing.writableEnded)upstream.destroy();});
    upstream.end(body);
  });
}).listen(port,'127.0.0.1',()=>console.log(`只记录原始载荷，不变更请求或响应：127.0.0.1:${port} → 3425`));
