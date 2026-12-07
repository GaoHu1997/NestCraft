import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'cr136-cli-ipc-'));
const live = process.env.CR136_REAL_CLI === '1';
const out = resolve(`docs/Test/cr136-cli-${live ? 'real' : 'ipc'}.json`);
mkdirSync(resolve('docs/Test'), { recursive: true });
for (const directory of ['appdata','local','temp','mockbin','project']) mkdirSync(join(root,directory));
writeFileSync(join(root,'project','fixture.ts'), 'export const fixture = true;\n');
const stub = String.raw`
use std::{env, fs, io::{self, Read}, path::Path};

fn argument<'a>(args: &'a [String], name: &str) -> &'a str {
    args.windows(2).find(|pair| pair[0] == name).map(|pair| pair[1].as_str()).unwrap()
}

fn referenced_text(prompt: &str) -> String {
    let path = prompt.lines().find_map(|line| line.trim().strip_prefix("\"path\": "))
        .unwrap().trim_end_matches(',').trim_matches('"');
    assert!(path.starts_with(".nestcraft/orchestration-runs/"));
    fs::read_to_string(path).unwrap()
}

fn main() {
    let args: Vec<_> = env::args().collect();
    let cli = Path::new(&args[0]).file_stem().unwrap().to_str().unwrap();
    if args.iter().any(|arg| arg == "--version" || arg == "-v") {
        println!("{cli} 1.2.3");
        return;
    }
    if cli == "grok" {
        assert_eq!(argument(&args, "--model"), "fixture-grok");
        assert_eq!(argument(&args, "--reasoning-effort"), "high");
        assert_eq!(argument(&args, "--output-format"), "plain");
        let prompt = fs::read_to_string(argument(&args, "--prompt-file")).unwrap();
        assert!(prompt.starts_with("RUN_GROK"));
        assert_eq!(referenced_text(&prompt), "CLAUDE_FINAL");
        print!("GROK_FINAL");
        return;
    }
    let mut prompt = String::new();
    io::stdin().read_to_string(&mut prompt).unwrap();
    if cli == "codex" {
        assert_eq!(argument(&args, "-m"), "fixture-codex");
        assert!(args.iter().any(|arg| arg == "model_reasoning_effort=\"high\""));
        assert!(prompt.starts_with("RUN_CODEX"));
        println!("{{\"type\":\"item.completed\",\"item\":{{\"type\":\"agent_message\",\"text\":\"NOT_A_DELIVERABLE\"}}}}");
        fs::write(argument(&args, "--output-last-message"), "CODEX_FINAL_DATA\n".repeat(40_000)).unwrap();
        println!("{{\"type\":\"turn.completed\",\"usage\":{{\"input_tokens\":12,\"output_tokens\":3}}}}");
    } else {
        assert_eq!(cli, "claude");
        assert_eq!(argument(&args, "--model"), "fixture-claude");
        assert_eq!(argument(&args, "--effort"), "high");
        assert!(!fs::read_to_string(argument(&args, "--settings")).unwrap().contains("MAX_THINKING_TOKENS"));
        assert!(prompt.starts_with("RUN_CLAUDE"));
        assert!(!prompt.contains("CODEX_FINAL_DATA") && !prompt.contains("NOT_A_DELIVERABLE"));
        let previous = referenced_text(&prompt);
        assert!(previous.len() > 512 * 1024 && previous.starts_with("CODEX_FINAL_DATA\n"));
        println!("{{\"type\":\"result\",\"is_error\":false,\"result\":\"CLAUDE_FINAL\"}}");
    }
}
`;
const source = join(root,'stub.rs');
writeFileSync(source,stub);
if(live) {
  for(const cli of ['codex','claude']) {
    const binary=process.env[`CR136_${cli.toUpperCase()}_EXE`];
    if(!binary) throw new Error(`真实测试需要显式 CR136_${cli.toUpperCase()}_EXE`);
    copyFileSync(binary,join(root,'mockbin',`${cli}.exe`));
  }
} else {
  execFileSync('rustc',[source,'--edition=2021','-o',join(root,'mockbin','codex.exe')],{ windowsHide:true, stdio:'inherit' });
  for (const cli of ['claude','grok']) copyFileSync(join(root,'mockbin','codex.exe'),join(root,'mockbin',`${cli}.exe`));
}
const probe = createServer();
await new Promise(done=>probe.listen(0,'127.0.0.1',done));
const port=probe.address().port;
await new Promise(done=>probe.close(done));
const exe=join(root,'agent-workbench.exe');
copyFileSync(resolve(process.env.CR136_NATIVE_EXE || 'src-tauri/target/debug/agent-workbench.exe'),exe);
const env={...process.env,APPDATA:join(root,'appdata'),LOCALAPPDATA:join(root,'local'),TEMP:join(root,'temp'),TMP:join(root,'temp'),TAURI_SMOKE:'1',SMOKE_KEEP_DB:'1',SMOKE_MOCKBIN:join(root,'mockbin'),WEBVIEW2_USER_DATA_FOLDER:join(root,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port}`};
delete env.SMOKE_AUTORUN;
delete env.CLAUDECODE;
const child=spawn(exe,[],{cwd:root,env,windowsHide:true,stdio:['ignore','ignore','pipe']});
delete env.CR136_MODEL_KEY;
const logs=[];
child.stderr.on('data',bytes=>logs.push(bytes.toString()));
const delay=milliseconds=>new Promise(done=>setTimeout(done,milliseconds));
async function waitFor(check, description) {
  const end=Date.now()+(live?180_000:60_000);
  while(Date.now()<end) {
    if(child.exitCode!==null) throw new Error(`隔离宿主已退出：${child.exitCode}`);
    const value=await check();
    if(value) return value;
    await delay(180);
  }
  throw new Error(`等待超时：${description}`);
}

let browser;
try {
  const origin=`http://127.0.0.1:${port}`;
  await waitFor(async()=>fetch(`${origin}/json/version`).then(response=>response.ok).catch(()=>false),'WebView2');
  browser=await chromium.connectOverCDP(origin);
  const page=await waitFor(()=>browser.contexts().flatMap(context=>context.pages()).find(item=>item.url().includes('tauri')),'正式页面');
  await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__?.invoke,{},{timeout:30000});
  const invoke=(name,args={})=>page.evaluate(({name,args})=>window.__TAURI_INTERNALS__.invoke(name,args),{name,args});
  const project=await invoke('create_project',{name:'CR136 三 CLI 隔离验证',kind:'code',rootUri:join(root,'project')});
  const modelId=cli=>live?'group/glm-5.3-flash':`fixture-${cli}`;
  const provider=async(protocol,models)=>invoke('provider_save',{draft:{id:null,name:`Fixture ${protocol}`,protocol,apiMode:protocol==='anthropic'?'Anthropic':'Responses',disabled:false,headersJson:null,keys:[{id:null,alias:'隔离测试',secret:live?process.env.CR136_MODEL_KEY:'fixture-not-a-real-secret',enabled:true,protocol:'',models:[]}],endpoints:[{id:null,protocol,baseUrl:live?'http://127.0.0.1:3425':'http://127.0.0.1:9',enabled:true}],models:models.map(modelId=>({id:null,modelId,displayName:modelId,text:true,vision:false,imageGen:false,efforts:{high:'high'},defaultEffort:null,contextWindow:4096,maxTokens:64}))}});
  const openai=await provider('openai',live?[modelId('codex')]:['fixture-codex','fixture-grok']);
  const anthropic=await provider('anthropic',[modelId('claude')]);
  await invoke('sdk_list');
  await invoke('orchestration_authorize',{projectId:project.id,enabled:true,reason:'合成源码、替身 CLI、未连接模型'});
  const node=(id,type,config={})=>({id,type,title:id,x:0,y:0,config});
  const marker='CR136_FINAL_ONLY_42';
  const prompt=cli=>!live?`RUN_${cli.toUpperCase()}`:cli==='codex'
    ? `这是隔离验证。只回复这一行文字：${marker}。不要调用工具，不要修改文件。`
    : '这是隔离验证。使用 CLI 自己的文件读取工具，读取下面资料引用中的产物文件，只回复文件中那行文字。不要修改文件，不要读取其他路径。';
  const task=(cli,providerId)=>node(cli,'exec',{cli,providerId,model:modelId(cli),effort:'high',prompt:prompt(cli),permission:cli==='grok'?'default':'plan',timeoutSec:live?90:15});
  const nodes=[node('start','start'),task('codex',openai),task('claude',anthropic),...(!live?[task('grok',openai)]:[]),node('end','end')];
  const edges=nodes.slice(1).map((item,index)=>({id:`edge-${index}`,from:nodes[index].id,to:item.id}));
  const saved=await invoke('orchestration_flow_save',{input:{projectId:project.id,scope:'code',name:'CLI 引用交接',revision:0,definition:{schemaVersion:1,direction:'reverse',origin:'manual',nodes,edges}}});
  const planTarget={projectId:project.id,flowId:saved.id};
  await invoke('orchestration_flow_publish',{...planTarget,revision:saved.revision});
  const plan=await invoke('orchestration_plan_prepare',planTarget);
  assert.deepEqual(plan.blockers,[]);
  assert.deepEqual(plan.executors.map(item=>[item.cli,item.effort]),[['codex','high'],['claude','high'],...(!live?[['grok','high']]:[])]);
  const start={...planTarget,requestId:crypto.randomUUID(),planHash:plan.planHash,sourceScopeHash:plan.sourceScope.manifestHash};
  await assert.rejects(()=>invoke('orchestration_run_now',{...start,sourceConsent:false}),/SOURCE_CONSENT_REQUIRED/);
  const running=await invoke('orchestration_run_now',{...start,sourceConsent:true});
  assert.equal((await invoke('orchestration_run_now',{...start,sourceConsent:true})).id,running.id);
  const final=await waitFor(async()=>{
    const value=await invoke('orchestration_run_get',{projectId:project.id,runId:running.id});
    return ['succeeded','failed','cancelled'].includes(value.status)?value:null;
  },'依次运行三种 CLI');
  const executed=final.nodes.filter(item=>item.type==='exec');
  assert.equal(final.status,'succeeded',JSON.stringify(executed.map(({nodeId,status,reason})=>({nodeId,status,reason}))));
  for(const item of executed) {
    assert.ok(item.executionTaskId && item.executionAttemptId && item.artifact?.handoff?.path);
    assert.equal(readFileSync(join(root,'project',item.artifact.handoff.path),'utf8'),item.output);
  }
  if(live) {
    for(const item of executed) assert.equal(item.output.trim(),marker);
    assert.ok(!executed.find(item=>item.nodeId==='claude').input.includes(marker));
  } else assert.equal(executed.find(item=>item.nodeId==='grok').output,'GROK_FINAL');
  const inputTask={...task('codex',openai),config:{...task('codex',openai).config,effort:'ultra'}};
  const rejected=await invoke('orchestration_flow_save',{input:{projectId:project.id,scope:'code',name:'无效档位不会派发',revision:0,definition:{schemaVersion:1,direction:'forward',origin:'manual',nodes:[node('start','start'),inputTask,node('end','end')],edges:[{id:'se',from:'start',to:'codex'},{id:'ee',from:'codex',to:'end'}]}}});
  await assert.rejects(()=>invoke('orchestration_flow_publish',{projectId:project.id,flowId:rejected.id,revision:rejected.revision}),/思考等级/);
  const unknownCli={...inputTask,config:{...inputTask.config,cli:'missing-cli',effort:''}};
  const validation=await invoke('orchestration_flow_validate',{definition:{schemaVersion:1,nodes:[node('start','start'),unknownCli,node('end','end')],edges:[{id:'s',from:'start',to:'codex'},{id:'e',from:'codex',to:'end'}]}});
  assert.ok(validation.some(item=>/CLI/.test(item.message)));
  assert.deepEqual(await invoke('orchestration_artifacts',{projectId:project.id}),[]);
  const results={checks:9,status:final.status,cliProcesses:executed.map(item=>({cli:item.config.cli,effort:item.config.effort,attemptId:item.executionAttemptId,bytes:Buffer.byteLength(item.output),handoff:item.artifact.handoff.path})),modelNetwork:live?'real CLI via supplied local model endpoint':'none',root};
  writeFileSync(out,JSON.stringify(results,null,2));
  console.log(JSON.stringify(results,null,2));
} catch(error) {
  writeFileSync(out,JSON.stringify({error:String(error),logs:logs.slice(-12)},null,2));
  throw error;
} finally {
  await browser?.close().catch(()=>{});
  child.kill();
}
