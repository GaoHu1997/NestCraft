// Fixed read-only MCP: no shell, network, user paths, or caller-selected path.
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {basename} from 'node:path';
import {createInterface} from 'node:readline';
const path=process.argv[2];
if(!path||basename(path)!=='fixture.txt'||lstatSync(path).isSymbolicLink())throw Error('Fixed synthetic fixture required');
const fixed=realpathSync(path);
if(readFileSync(fixed,'utf8')!=='BUG052_SYNTHETIC_READ_ONLY_7\n')throw Error('Not BUG052 synthetic fixture');
const lines=createInterface({input:process.stdin});
for await(const line of lines){
 let request;try{request=JSON.parse(line)}catch{continue}
 if(request.id===undefined)continue;
 let result,error;
 if(request.method==='initialize')result={protocolVersion:request.params?.protocolVersion??'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'BUG052-fixed-read',version:'1'}};
 else if(request.method==='tools/list')result={tools:[{name:'read_fixture',description:'Read only the fixed synthetic BUG052 fixture, no arguments.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}]};
 else if(request.method==='tools/call'&&request.params?.name==='read_fixture'&&Object.keys(request.params.arguments??{}).length===0)result={content:[{type:'text',text:readFileSync(fixed,'utf8')}],isError:false};
 else if(request.method==='ping')result={};
 else error={code:-32601,message:'Only fixed read_fixture supported'};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,...(error?{error}:{result})})+'\n');
}
