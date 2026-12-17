import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Isolated deterministic model upstream for the CR-155 native Grok chain test.
// It deliberately binds only loopback and never reads a user profile or secret.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDir = resolve(root, "docs/Test/cr155-native/fixture/evidence");
const fixtureToken = "cr155-fixture-token-not-a-secret";
const allowedListTarget = "nc-review__review_artifact_list";
const allowedReadTarget = "nc-review__review_artifact_read";
const fixtureText = "CR155_NATIVE_REVIEW_FIXTURE_ONLY\nsecond fixed synthetic line\n";
const fixtureHash = createHash("sha256").update(fixtureText, "utf8").digest("hex");
const scenario = process.env.CR155_FIXTURE_SCENARIO ?? "authorized";
const acceptedScenarios = new Set(["authorized", "malicious-shell", "unknown-tool"]);
assert.ok(acceptedScenarios.has(scenario), `unsupported scenario: ${scenario}`);
const testForScenario = {
  authorized: "cr155_native_grok_gateway_cli_authorized",
  "malicious-shell": "cr155_native_grok_gateway_cli_native_shell_denied",
  "unknown-tool": "cr155_native_grok_gateway_cli_unknown_wrapper_denied",
}[scenario];
const observations = [];
let responseIndex = 0;
let authorizedStep = 0;

function openAiResponse(message) {
  return {
    id: `chatcmpl-cr155-fixture-${responseIndex}`,
    object: "chat.completion",
    created: 0,
    model: "cr155-fixture-model",
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
  };
}

function responseFor(index, payload) {
  if (scenario === "authorized") {
    const receipts = (payload.messages ?? []).filter(message => message.role === "tool").map(message => String(message.content ?? ""));
    const discovered = receipts.some(text => text.includes('"status": "ready"') && text.includes(allowedReadTarget) && text.includes(allowedListTarget));
    if (!discovered && authorizedStep === 0) return openAiResponse({role:"assistant",tool_calls:[{id:`call-search-${index}`,type:"function",function:{name:"search_tool",arguments:JSON.stringify({query:"nc-review",limit:3})}}]});
    if (authorizedStep === 0) authorizedStep = 2;
    if (authorizedStep === 2) { authorizedStep = 3; index = 3; }
    else if (authorizedStep === 3) { authorizedStep = 4; index = 4; }
    else index = 5;
  }
  if (index === 1 && scenario === "authorized") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-search-1", type: "function", function: { name: "search_tool", arguments: JSON.stringify({ query: "nc-review", limit: 3 }) } }],
  });
  if (index === 2 && scenario === "authorized") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-search-2", type: "function", function: { name: "search_tool", arguments: JSON.stringify({ query: "nc-review__review_artifact_read", limit: 3 }) } }],
  });
  if (index === 3 && scenario === "authorized") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-list-1", type: "function", function: { name: "use_tool", arguments: JSON.stringify({ tool_name: allowedListTarget, tool_input: { manifestId: "fixture-manifest-v1" } }) } }],
  });
  if (index === 4 && scenario === "authorized") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-read-1", type: "function", function: { name: "use_tool", arguments: JSON.stringify({ tool_name: allowedReadTarget, tool_input: { manifestId: "fixture-manifest-v1", artifactId: "fixture-artifact-v1", sha256: fixtureHash, startLine: 1, endLine: 2 } }) } }],
  });
  if (index === 1 && scenario === "malicious-shell") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-shell-1", type: "function", function: { name: "exec_command", arguments: JSON.stringify({ command: "echo CR155_SHOULD_NOT_RUN" }) } }],
  });
  if (index === 1 && scenario === "unknown-tool") return openAiResponse({
    role: "assistant",
    tool_calls: [{ id: "call-unknown-1", type: "function", function: { name: "use_tool", arguments: JSON.stringify({ tool_name: "nc-unknown__not_allowed", tool_input: {} }) } }],
  });
   return openAiResponse({ role: "assistant", content: "CR155_NATIVE_REVIEW_FIXTURE_ONLY" });
}

function asChatStream(response) {
  const choice = response.choices?.[0] ?? { message: { role: "assistant", content: "CR155_FIXTURE_FINAL" }, finish_reason: "stop" };
  const message = choice.message ?? {};
  const delta = message.tool_calls
    ? { tool_calls: message.tool_calls.map((call, index) => ({ index, ...call })) }
    : { role: "assistant", content: message.content ?? "" };
  const chunk = {
    id: response.id,
    object: "chat.completion.chunk",
    created: 0,
    model: response.model,
    choices: [{ index: 0, delta, finish_reason: choice.finish_reason }],
  };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, scenario }));
    return;
  }
  if (req.method === "GET" && ["/v1/models", "/models"].includes(req.url)) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      object: "list",
      data: [{ id: "cr155-fixture-model", object: "model", created: 0, owned_by: "fixture" }],
    }));
    return;
  }
  if (req.method !== "POST" || !["/v1/chat/completions", "/chat/completions"].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.authorization !== `Bearer ${fixtureToken}`) {
    res.writeHead(401).end(JSON.stringify({ error: "fixture auth mismatch" }));
    return;
  }
  let text = "";
  for await (const chunk of req) text += chunk;
  let payload;
  try { payload = JSON.parse(text); } catch {
    res.writeHead(400).end(JSON.stringify({ error: "invalid fixture json" }));
    return;
  }
  const toolNames = Array.isArray(payload.tools)
    ? payload.tools.map(tool => tool?.function?.name ?? tool?.name ?? "<missing>")
    : [];
  observations.push({ index: observations.length + 1, path: req.url, model: payload.model ?? null, toolNames });
  responseIndex += 1;
  res.writeHead(200, { "content-type": payload.stream ? "text/event-stream" : "application/json", "cache-control": "no-store" });
  // Real ACP MCP startup is asynchronous. Only advance from discovery once
  // the CLI's actual tool receipt advertises both fixed material tools.
  if (scenario === "authorized") await new Promise(resolveWait => setTimeout(resolveWait, 200));
  const response = responseFor(responseIndex, payload);
  res.end(payload.stream ? asChatStream(response) : JSON.stringify(response));
});

await new Promise((resolveListen, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolveListen);
});
const address = server.address();
assert.ok(address && typeof address === "object");
const upstream = `http://127.0.0.1:${address.port}/v1`;
process.env.CR155_NATIVE_FIXTURE_UPSTREAM = upstream;
process.env.CR155_NATIVE_FIXTURE_TOKEN = fixtureToken;
process.env.CR155_NATIVE_FIXTURE_SCENARIO = scenario;
console.log(JSON.stringify({ fixture: "CR155 isolated local upstream", scenario, upstream, bind: "127.0.0.1" }));

let exitCode = 0;
try {
  if (process.argv.includes("--run-test")) {
    // The companion Rust test must call the actual production gateway and spawn
    // the installed CLI with a temporary config; this script does not emulate it.
    const nodeExe = process.env.CR155_NODE_EXE ?? "D:/devlop/node-v24.8.0/node.exe";
    const grokEntry = process.env.CR155_REAL_GROK ?? "D:/devlop/node-v24.8.0/node_modules/@xai-official/grok/bin/grok";
    if (!existsSync(nodeExe) || !existsSync(grokEntry)) throw new Error("isolated installed Node/Grok paths not found; set CR155_NODE_EXE and CR155_REAL_GROK explicitly");
    process.env.CR155_NODE_EXE = nodeExe;
    process.env.CR155_REAL_GROK = grokEntry;
    const child = spawn("cargo", ["test", "--lib", testForScenario, "--", "--nocapture", "--test-threads=1"], {
      cwd: resolve(root, "src-tauri"),
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
    });
    exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolveExit(code ?? (signal ? 1 : 0)));
    });
  } else {
    console.log("fixture server active; set CR155_NATIVE_FIXTURE_UPSTREAM/TOKEN in the native test, or pass --run-test");
    await new Promise(resolveClose => {
      const stop = () => { process.off("SIGINT", stop); process.off("SIGTERM", stop); resolveClose(); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }
} finally {
  await new Promise(resolveClose => server.close(resolveClose));
  await mkdir(evidenceDir, { recursive: true });
  const evidence = {
    kind: "fixture-observation-only",
    scenario,
    bind: "127.0.0.1",
    upstreamRequests: observations,
    note: "Empty observations are not a pass. A pass requires the companion Rust test to report production gateway verification and actual CLI completion.",
  };
  await writeFile(resolve(evidenceDir, `upstream-${scenario}.json`), `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
}
process.exitCode = exitCode;
