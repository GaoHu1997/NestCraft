// BUG052 FEAT011：抽取真实ChatPanel函数，使用真实runtime；无GUI、CLI或真实会话。
// node scripts/verify-bug052-f011-chatpanel.cjs
const ts = require("typescript");
const esbuild = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "..");
const files = ["src/modules/chat/ChatPanel.tsx", "src/api/index.ts", "src/modules/chat/sessionRuntime.ts", "src/modules/chat/MessageList.tsx"];
const hashes = () => Object.fromEntries(files.map(file => [file, crypto.createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex")]));
const before = hashes();
const configFile = ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
const roots = [path.join(root, files[0]), path.join(root, files[1]), ...parsed.fileNames.filter(file => file.endsWith(".d.ts"))];
const program = ts.createProgram(roots, { ...parsed.options, noEmit: true });
const normalize = file => path.resolve(file).split(path.sep).join("/");
const own = new Set(roots.slice(0, 2).map(normalize));
const diagnostics = ts.getPreEmitDiagnostics(program).filter(diagnostic => diagnostic.file && own.has(normalize(diagnostic.file.fileName)));
if (diagnostics.length) console.log(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: () => root, getCanonicalFileName: file => file, getNewLine: () => "\n",
}));
assert.equal(diagnostics.length, 0, "API/ChatPanel定向类型诊断必须为0；并非全仓类型检查");
console.log("FEAT011 targeted diagnostics: 0");
const file = ts.createSourceFile("ChatPanel.tsx", fs.readFileSync(path.join(root, files[0]), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const pieces = {};
function visit(node) {
  if (ts.isVariableDeclaration(node) && ["flush", "onEvent"].includes(node.name.getText(file))) pieces[node.name.getText(file)] = "const " + node.getText(file) + ";";
  if (ts.isFunctionDeclaration(node) && node.name?.text === "hydrateNativeSubagent") pieces.hydrate = node.getText(file);
  ts.forEachChild(node, visit);
}
visit(file);
assert.equal(Object.keys(pieces).length, 3, "抽取锚点变化时拒绝猜测或用重写函数代验");
const bundle = esbuild.buildSync({
  absWorkingDir: root, entryPoints: ["src/modules/chat/sessionRuntime.ts"],
  bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
}).outputFiles[0].text;
const runtimeModule = { exports: {} };
vm.runInNewContext(bundle, { module: runtimeModule, exports: runtimeModule.exports, require, Date, Map, Set, console });
const rt = runtimeModule.exports;
// 只桩UI/统计/持久IO副作用；消息函数及runtime来自冻结产品源。
const script = ts.transpileModule(`
const request={sid:'synthetic',scope:'test',model:'fixture',text:'test'};const generation=1;const props={};const plan={};const turns={current:new Map()};
const turn={sid:request.sid,generation,request,buffer:null,streamTail:null,streamRows:0,firstRow:0,thinkStarted:null,thinkMs:null,msgs:[],finished:false,accepted:true,timer:null,hostTurnId:'t1'};turns.current.set(request.sid,turn);
const publish=()=>{},bumpRt=()=>{},markFirstDelta=()=>{},noteLiveDelta=()=>{},noteLiveToolArgs=()=>{},recordToolUse=()=>{},recordToolResult=()=>{},projectPlan=()=>{},applyWorkTiming=()=>{},refreshSessionStats=()=>{},toast=()=>{};
const liveStatsFor=()=>({event:()=>{}}),isCurrentTurn=()=>true,toolDisplayName=x=>x,mkMsg=x=>({content:'',thinking:null,...x});
const getRuntime=rt.getRuntime,upsertSubagent=rt.upsertSubagent,hydrateSubagent=rt.hydrateSubagent;
const finalize=()=>{flush(turn);turn.finished=true;for(const message of turn.msgs)message.streaming=false;};
${pieces.flush}
${pieces.onEvent}
${pieces.hydrate}
globalThis.subject={turn,onEvent,flush,hydrateNativeSubagent};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
const context = { rt, console, Date, Map, Set, Object, Number, JSON, window: { clearTimeout: () => {}, setTimeout: () => 1 } };
vm.runInNewContext(script, context);
const { turn, onEvent, flush, hydrateNativeSubagent } = context.subject;
const results = [];
const check = (name, test) => { test(); results.push({ name, passed: true }); console.log("PASS", name); };
const delta = (id, sequence, text) => onEvent({ type: "delta", turnId: "t1", messageId: id, messageSequence: sequence, delta: text });
const reset = () => { turn.finished = false; turn.msgs = []; turn.buffer = null; turn.streamTail = null; };
delta("m1", 0, "A"); delta("m1", 0, "B"); delta("m2", 1, "C"); flush(turn);
check("same-ID merge / different-ID same-role boundary", () => {
  assert.equal(turn.msgs[0].content, "AB"); assert.equal(turn.msgs[1].content, "C");
  assert.equal(turn.msgs[1].id, "m2"); assert.equal(turn.msgs[1].messageSequence, 1);
});
onEvent({ type: "thinking", turnId: "t1", messageId: "think", messageSequence: 2, delta: "thought" });
onEvent({ type: "toolUse", turnId: "t1", messageId: "tu", messageSequence: 3, toolId: "tool", name: "Read", inputJson: "{}" });
onEvent({ type: "toolUpdate", turnId: "t1", messageId: "tu", messageSequence: 3, toolId: "tool", content: "partial" });
onEvent({ type: "toolResult", turnId: "t1", messageId: "tr", messageSequence: 4, toolId: "tool", content: "result", isError: false });
check("thinking/tool identity and in-place update", () => {
  assert.equal(turn.msgs.find(message => message.id === "think").thinking, "thought");
  assert.equal(turn.msgs.find(message => message.id === "tu").toolOutput, "partial");
  assert.equal(turn.msgs.find(message => message.id === "tr").turnId, "t1");
});
onEvent({ type: "subagent", id: "opaque-child", task: "fixture", status: "running", generation: 1, turnId: "t1", parentToolCallId: "tool", originTurnId: "origin", originToolCallId: "spawn", messageSequence: 5 });
check("live card stable ID and ancestry", () => {
  const card = turn.msgs.find(message => message.id === "subagent-opaque-child-1");
  assert.equal(card.turnId, "t1"); assert.equal(card.parentToolCallId, "tool"); assert.equal(card.originToolCallId, "spawn");
});
delta("final", 6, "final"); delta("final", 6, " tail");
onEvent({ type: "hostSummary", turnId: "t1", messageId: "host", messageSequence: 7, content: "warning" });
onEvent({ type: "done", turnId: "t1", finalMessageId: "final", finalSource: "model" });
check("done flushes / selects original final / host remains host", () => {
  assert.equal(turn.msgs.find(message => message.id === "final").content, "final tail");
  assert.equal(turn.msgs.filter(message => message.isFinal === true).length, 1);
  assert.equal(turn.msgs.find(message => message.id === "final").finalSource, "model");
  assert.equal(turn.msgs.find(message => message.id === "host").sourceLabel, "host");
});
reset(); delta("intermediate", 0, "progress"); onEvent({ type: "done", turnId: "t1", finalMessageId: null });
check("explicit null never promotes intermediate", () => assert.equal(turn.msgs[0].isFinal, false));
reset(); onEvent({ type: "delta", delta: "platform final" }); onEvent({ type: "done" });
check("legacy platform delta/done preserves missing-final semantics without snapshot", () => assert.equal(turn.msgs[0].isFinal, undefined));
const snapshot = {
  id: "subagent-cold-1", createdAt: 100, role: "system",
  metaJson: JSON.stringify({ kind: "nativeSubagent", producerId: "cold", producerTask: "fixture", turnId: "cold-turn", generation: 1, parentToolCallId: "cold-call", status: "done", output: "finish", events: [
    { kind: "text", content: "child text", messageId: "child-text", sequence: 1, eventId: "e1" },
    { kind: "tool_use", toolName: "Read", toolCallId: "r", sequence: 2, eventId: "e2" },
    { kind: "tool_result", content: "out", toolCallId: "r", sequence: 3, eventId: "e3" },
  ] }),
};
hydrateNativeSubagent("cold-session", snapshot);
check("cold snapshot hydrates normalized events once", () => {
  const child = rt.getRuntime("cold-session").subagents[0]; assert.equal(child.hydrated, true);
  for (const kind of ["text", "tool", "result"]) assert.equal(child.events.filter(event => event.kind === kind).length, 1);
});
rt.upsertSubagent("cold-session", { id: "cold", task: "fixture", turnId: "cold-turn", generation: 1, status: "done", output: "real live" });
hydrateNativeSubagent("cold-session", snapshot);
check("true live takes precedence over persisted snapshot", () => assert.equal(rt.getRuntime("cold-session").subagents[0].output, "real live"));
reset(); onEvent({ type: "delta", delta: "platform final" }); onEvent({ type: "hostSummary", turnId: "t1", content: "host receipt" }); onEvent({ type: "done" });
check("legacy platform delta -> hostSummary -> done preserves final compatibility", () => {
  assert.equal(turn.msgs.length, 2); assert.equal(turn.msgs[0].content, "platform final");
  for (const message of turn.msgs) { assert.equal(message.isFinal, undefined); assert.equal(message.finalSource, undefined); }
  assert.equal(turn.msgs[1].sourceLabel, "host");
});
const after = hashes();
assert.deepEqual(after, before, "验证期间冻结产品源码不得变化");
console.log(JSON.stringify({
  scope: "Actual extracted ChatPanel functions with real sessionRuntime; side-effect stubs; no GUI, CLI, real data or visual acceptance", passed: results.length,
  targetedDiagnostics: diagnostics.length, sourceStableDuringTest: true, sourceHashes: before, results,
}, null, 2));
