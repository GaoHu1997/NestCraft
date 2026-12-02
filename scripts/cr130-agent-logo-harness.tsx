// CR-130 FEAT-012：正式消息组件与隔离合成事件；不连接业务、模型或部署数据。
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {MessageList, mkMsg, mergeSubagentCalls, type UiMessage} from "@/modules/chat/MessageList";
import {getRuntime, upsertSubagent, type SubagentRow} from "@/modules/chat/sessionRuntime";
import {installScrollbarReveal} from "@/components/scrollbar";
import "@/theme/tokens.css";
import "@/theme/base.css";
import "@/theme/icons.css";
import "@/modules/chat/chat.css";
import "@/modules/chat/chat-reading-column.css";

installScrollbarReveal();
const sid = "cr130-logo-fixture";
const input = (cli: string) => ({cli, taskName: "抽取随机数", task: "从 1 到 10 选一个随机数。", fixture: Array.from({length: 40}, (_, i) => `合成字段 ${i + 1}：保留原始调用记录。`)});
let count = 0;
function messages() {
  count = 0;
  const list: UiMessage[] = [mkMsg({id: "user", role: "user", content: "请派发三个 CLI 各选一个随机数，只汇报结果。", createdAt: 1})];
  const call = (id: string, name: string, cli: string, output?: Record<string, unknown>, isError = false) => {
    list.push(mkMsg({id: `call-${id}`, role: "tool_use", toolId: id, toolName: name, inputJson: JSON.stringify(input(cli)), createdAt: 2 + count++}));
    if (output) list.push(mkMsg({id: `result-${id}`, role: "tool_result", toolId: id, content: JSON.stringify(output), isError, createdAt: 2 + count++}));
  };
  for (const cli of ["codex", "claude", "grok"]) call(cli, "subagent", cli, {status: "async_launched", agentId: cli, cli});
  call("rejected", "subagent", "claude", {error: "模型配置不合格"}, true);
  call("registered", "subagent", "grok", {status: "async_launched", agentId: "registered", cli: "grok"});
  call("native", "codex_spawn_agent", "grok", {status: "completed", agentId: "native", cli: "codex"});
  call("native-rejected", "codex_spawn_agent", "codex", {status: "failed", cli: "codex"}, true);
  call("unknown", "subagent", "claude");
  list.push(mkMsg({id: "wait", role: "tool_use", toolId: "wait", toolName: "wait_subagent", inputJson: '{"agentIds":["codex"]}', createdAt: 90}));
  list.push(mkMsg({id: "wait-result", role: "tool_result", toolId: "wait", content: "结果已返回", createdAt: 91}));
  list.push(mkMsg({id: "answer", role: "assistant", content: "三个子智能体均已返回结果。", createdAt: 100}));
  return list;
}
function row(cli: string, status: string) {
  upsertSubagent(sid, {id: cli, cli, task: "抽取随机数", taskName: "抽取随机数", status: "running", parentToolCallId: cli, generation: 1});
  return upsertSubagent(sid, {id: cli, cli, task: "抽取随机数", status, output: status === "done" ? "4" : "CLI 已启动后执行结束。", parentToolCallId: cli, generation: 1});
}
const rows = [row("codex", "done"), row("claude", "failed"), row("grok", "stopped")];
const base = messages();
const failures: string[] = [];
const check = (name: string, value: boolean) => { if (!value) failures.push(name); };
const merged = mergeSubagentCalls(base, rows);
check("三项实际 CLI 来自运行事件", merged.filter(m => ["codex", "claude", "grok"].includes(m.toolId ?? "")).length === 0 && merged.filter(m => !!m.actualCli && !m.actualCli.startsWith("native")).length === 4);
check("未启动与未知记录不能借参数显示品牌", merged.filter(m => ["call-rejected", "call-registered", "call-native-rejected", "call-unknown"].includes(m.id)).every(m => !m.actualCli));
check("原生协作固定 Codex，忽略请求目标名称", merged.find(m => m.id === "call-native")?.actualCli === "codex");
check("同名独立调用不被错误合并", merged.filter(m => m.role === "subagent").length === 8);
check("等待与结果保留", merged.some(m => m.id === "wait") && merged.some(m => m.id === "wait-result"));
const round = "reset";
upsertSubagent(sid, {id: round, cli: "codex", status: "running", task: "检查", generation: 1});
const reset = upsertSubagent(sid, {id: round, cli: "grok", status: "failed", task: "检查", generation: 2});
check("新代次启动前失败不继承旧代次标志", !reset.startedCli);
upsertSubagent(sid, {id: "long", cli: "claude", status: "running", task: "检查", generation: 1});
for (let index = 0; index < 220; index++) upsertSubagent(sid, {id: "long", cli: "claude", status: "running", task: "检查", generation: 1, kind: "text", content: `${index}`});
const long = upsertSubagent(sid, {id: "long", cli: "claude", status: "failed", task: "检查", generation: 1});
check("事件裁剪后仍保留已启动身份", long.startedCli === "claude" && !long.events?.some(e => e.kind === "status" && e.status === "运行中"));
const noStart = upsertSubagent(sid, {id: "no-start", cli: "claude", status: "failed", task: "检查", generation: 1});
check("启动前失败通知不证明已启动", !noStart.startedCli);
const receiptMsgs = [
  mkMsg({id:"receipt-call",role:"tool_use",toolId:"receipt",toolName:"subagent",inputJson:JSON.stringify({cli:"grok",taskName:"历史任务"})}),
  mkMsg({id:"receipt-result",role:"tool_result",toolId:"receipt",isError:true,content:JSON.stringify({source:"nestcraft_dispatch",agentId:"receipt-agent",actualCli:"grok",processStarted:true,status:"failed",durationMs:2500,tokens:0,output:"供应商请求失败"})}),
];
const receipt = mergeSubagentCalls(receiptMsgs)[0];
check("已启动后失败的持久宿主回执保留品牌与真实摘要", receipt.actualCli === "grok" && receipt.sourceLabel === "执行失败" && receipt.content === "供应商请求失败" && receipt.agentDuration === "2 秒" && receipt.agentTokens === "0");
check("声称实际执行但无启动证据时不显示品牌", !mergeSubagentCalls([receiptMsgs[0],{...receiptMsgs[1],content:JSON.stringify({source:"nestcraft_dispatch",agentId:"receipt-agent",actualCli:"grok",status:"failed"})}])[0].actualCli);
check("明确未启动的运行帧不作为启动证据", !upsertSubagent(sid,{id:"explicit-no-start",cli:"grok",task:"检查",status:"running",processStarted:false}).startedCli);

function App() {
  const [revision, rerender] = useState(0);
  (window as any).__cr130Logo = {
    failures,
    reload: () => rerender(revision + 1),
    rows: () => getRuntime(sid).subagents,
    merged: () => mergeSubagentCalls(base, rows),
  };
  return <div className="chat-panel" style={{height:"100vh",display:"flex",flexDirection:"column",width:"100%",maxWidth:1188,margin:"0 auto",paddingTop:20}}>
    <MessageList msgs={[...base]} subagents={rows as SubagentRow[]} subagentRevision={revision} visible />
    <textarea aria-label="验证草稿保持" defaultValue="保留草稿与选区" style={{flex:"0 0 58px",margin:"12px 16px",background:"var(--paper)",color:"var(--ink)"}} />
  </div>;
}
createRoot(document.getElementById("root")!).render(<App />);
