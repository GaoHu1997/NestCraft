import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const port = 9553;
const outDir = resolve("docs/Test/screenshots/knowledge-files-cr110");
const resultFile = resolve("docs/Test/cr110-exceptions-native.json");
const base = process.env.NESTCRAFT_SCROLL_TEST_BASE;
mkdirSync(join(base, "roaming"), {recursive:true});
mkdirSync(join(base, "local"), {recursive:true});
mkdirSync(outDir, {recursive: true});
if (!existsSync(join(base,"data","office","LibreOffice")) && process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
  cpSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT, join(base, "data", "office", "LibreOffice"), {recursive: true});
}

const exe = join(base, "agent-workbench.exe");
copyFileSync(resolve("src-tauri/target/debug/agent-workbench.exe"), exe);
const proc = spawn(exe, [], {
  cwd: base,
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: join(base, "roaming"),
    LOCALAPPDATA: join(base, "local"),
    TAURI_SMOKE: "1",
    WEBVIEW2_USER_DATA_FOLDER: join(base, "webview2"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
  },
});

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const checks = [];
const files = [];
const errors = [];
let ws;
for (let index = 0; index < 160; index++) {
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = pages.find((item) => item.type === "page");
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl);
      break;
    }
  } catch {}
  await wait(250);
}

if (!ws) {
  proc.kill();
  throw new Error(`无法连接隔离 WebView2：${base}`);
}

await new Promise((done) => ws.addEventListener("open", done, {once: true}));
let serial = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  }
  if (message.method === "Runtime.exceptionThrown") {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
};

const send = (method, params = {}, timeout = 15000) => new Promise((done, fail) => {
  const id = ++serial;
  const timer = setTimeout(() => {
    pending.delete(id);
    fail(new Error(`CDP timeout: ${method}`));
  }, timeout);
  pending.set(id, (message) => {
    clearTimeout(timer);
    message.error ? fail(new Error(message.error.message)) : done(message.result);
  });
  ws.send(JSON.stringify({id, method, params}));
});

const js = async (expression, timeout = 15000) => {
  const response = await send("Runtime.evaluate", {expression, awaitPromise: true, returnByValue: true}, timeout);
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  }
  return response.result.value;
};

const invoke = async (command, args = {}, timeout = 15000) => {
  const result = await js(`(async () => {
    try {
      return {ok: true, value: await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})};
    } catch (error) {
      return {ok: false, error: error instanceof Error ? error.message : String(error)};
    }
  })()`, timeout);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

const check = (name, ok, detail) => {
  checks.push({name, ok: !!ok, ...(detail === undefined ? {} : {detail})});
  console.log(ok ? "PASS" : "FAIL", name, detail === undefined ? "" : detail);
};

const screenshot = async (name) => {
  const image = await send("Page.captureScreenshot", {format: "png", captureBeyondViewport: false});
  const file = join(outDir, `${name}.png`);
  writeFileSync(file, Buffer.from(image.data, "base64"));
  return file;
};

const waitFor = async (expression, timeout = 20000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await js(`Boolean(${expression})`)) return true;
    await wait(200);
  }
  return false;
};

const clickButton = async (text) => js(`(() => {
  const item = [...document.querySelectorAll("button,a,.nav-item")]
    .find(element => element.textContent.trim() === ${JSON.stringify(text)});
  if (!item) return false;
  item.click();
  return true;
})()`);

const clickFile = async (title) => {
  for (let top = 0; top <= 12000; top += 300) {
    const clicked = await js(`(() => {
      const viewport = document.querySelector(".kp-tree-viewport");
      if (!viewport) return false;
      viewport.scrollTop = ${top};
      viewport.dispatchEvent(new Event("scroll", {bubbles: true}));
      return false;
    })()`);
    void clicked;
    await wait(80);
    const found = await js(`(() => {
      const button = [...document.querySelectorAll(".kp-tree-label")]
        .find(element => element.textContent.trim() === ${JSON.stringify(title)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (found) return true;
  }
  return false;
};


let blocker,release;
try{
 await send('Runtime.enable');await send('Page.enable');await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,60000);
 const id=await invoke('kb_create_library',{name:'本地文件异常状态-'+Date.now()});const library=(await invoke('kb_list')).find(l=>l.id===id);const root=library.sourceRef;
 writeFileSync(join(root,'空表.csv'),' \r\n');writeFileSync(join(root,'坏表.csv'),'名称,备注\n"未闭合引号,中文');
 writeFileSync(join(root,'占用.yaml'),'NestCraft 本地原文');
 // Guard fixture only: the encrypted Word FIB flag, not a genuinely encrypted document.
 const doc=readFileSync(resolve('docs/tmp/knowledge-attachments/fixtures/NestCraft-产品白皮书.doc'));const fib=doc.indexOf(Buffer.from([0xec,0xa5]));if(fib<0)throw new Error('Word FIB不存在');doc.writeUInt16LE(doc.readUInt16LE(fib+10)|0x100,fib+10);writeFileSync(join(root,'加密状态.doc'),doc);
 const task=await invoke('kb_scan_start',{libraryId:id,parentId:''});for(let i=0;i<100;i++){if((await invoke('kb_task_status',{libraryId:id,taskId:task.id})).phase==='completed')break;await wait(100)}
 await send('Page.reload');await waitFor(`[...document.querySelectorAll('.nav-item')].some(n=>n.textContent.includes('知识库'))`,60000);await js(`[...document.querySelectorAll('.nav-item')].find(n=>n.textContent.includes('知识库')).click()`);await waitFor('document.querySelector(".kb-card")');await js(`(()=>{const c=[...document.querySelectorAll('.kb-card')].find(n=>n.textContent.includes('本地文件异常状态'));[...c.querySelectorAll('button')].find(b=>b.textContent.trim()==='进入').click()})()`);await waitFor('document.querySelector(".kb-reader")');
 for(const [name,expected] of [['空表.csv','表格为空'],['坏表.csv','无法解析表格'],['加密状态.doc','文件已加密']]){await clickFile(name);check(name+' 实际预期状态',await waitFor(`document.querySelector('.kw-scroll')?.innerText.includes(${JSON.stringify(expected)})&&!document.querySelector('.kf-table td')`));await screenshot(name.replaceAll('.','-'))}
 const script=join(base,'file-lock.ps1'),ready=join(base,'lock-ready');release=join(base,'lock-release');
 writeFileSync(script,'param($Target,$Ready,$Release)\n$h=[System.IO.File]::Open($Target,[System.IO.FileMode]::Open,[System.IO.FileAccess]::Read,[System.IO.FileShare]::None)\ntry {[System.IO.File]::WriteAllText($Ready,"ready");while(-not [System.IO.File]::Exists($Release)){Start-Sleep -Milliseconds 100}}finally{$h.Dispose()}');
 blocker=spawn('powershell',['-NoProfile','-NonInteractive','-File',script,join(root,'占用.yaml'),ready,release],{windowsHide:true,stdio:'ignore'});
 for(let i=0;i<100&&!existsSync(ready);i++)await wait(100);if(!existsSync(ready))throw new Error('独占读取锁未就绪');
 await clickFile('占用.yaml');check('占用时明确读取错误没有旧内容',await waitFor(`document.querySelector('.kw-scroll')?.innerText.includes('无法显示原件')&&!document.querySelector('.kf-source')&&!document.querySelector('.kp-pdf-page canvas')`));await screenshot('source-access-error');
 writeFileSync(release,'release');await wait(400);await clickFile('占用.yaml');check('解除占用恢复实际原文',await waitFor(`document.querySelector('.kf-source')?.textContent==='NestCraft 本地原文'`));await screenshot('source-access-restored');
 check('无桌面JS异常',errors.length===0,errors);
}catch(e){check('exception',false,String(e));await screenshot('exception-failure').catch(()=>{})}finally{if(release)writeFileSync(release,'release');blocker?.kill();writeFileSync(resultFile,JSON.stringify({date:new Date().toISOString(),scope:'real IPC; synthetic encrypted-flag guard, not actual ciphertext; real exclusive source lock',checks,errors},null,2));ws?.close();proc.kill()}
if(checks.some(c=>!c.ok))process.exitCode=1;
