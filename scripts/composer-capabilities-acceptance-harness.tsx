// FEAT-010 / CR166 Composer lifecycle acceptance: actual React component, in-memory API only.
import React, { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import * as api from "@/api";
import { installDesignPreview } from "@/smoke/design-preview";
import { ChatOverlayProvider } from "@/modules/chat/overlay";
import { Composer } from "@/modules/chat/Composer";

type Deferred = { resolve: (value: unknown) => void; reject: (reason: Error) => void; command: string; args: unknown };
type Batch = { id: number; deferred: Deferred[] };
const batches: Batch[] = [];
let activeBatch: Batch | null = null;
let currentSession = "session-a";
let currentScope = "scope-a";
let draft = "草稿 A：必须在能力刷新与浮层开合后保持";

await installDesignPreview();
const internals = window.__TAURI_INTERNALS__ as { invoke: (command: string, args?: any, options?: any) => Promise<any> };
const originalInvoke = internals.invoke.bind(internals);
internals.invoke = (command, args = {}, options) => {
  if (!["skill_list", "mcp_list", "tool_list", "search_config_get", "search_session_scope_get"].includes(command)) return originalInvoke(command, args, options);
  if (command === "skill_list") {
    activeBatch = { id: batches.length + 1, deferred: [] };
    batches.push(activeBatch);
  }
  if (!activeBatch) throw new Error(`unexpected capability command before skill_list: ${command}`);
  return new Promise((resolve, reject) => activeBatch!.deferred.push({ resolve, reject, command, args }));
};

function resolveBatch(id: number, label: string, rejectTools = false) {
  const batch = batches.find(item => item.id === id);
  if (!batch) throw new Error(`batch ${id} not found`);
  for (const request of batch.deferred) {
    if (rejectTools && request.command === "tool_list") request.reject(new Error("synthetic tool list failure"));
    else if (request.command === "skill_list") request.resolve([{ id: `${label}-skill`, name: `${label}-skill`, description: "synthetic", enabled: true }]);
    else if (request.command === "mcp_list") request.resolve([{ id: `${label}-mcp`, name: `${label}-mcp`, transport: "stdio", command: "fixture", args: [], env: {}, url: null, enabled: true, authStatus: "authenticated", authMode: "none", tools: [] }]);
    else if (request.command === "tool_list") request.resolve([{ id: `${label}-tool`, name: `${label}-tool`, description: "synthetic", enabled: true, risk: "low", builtin: true }]);
    else if (request.command === "search_config_get") request.resolve({ engines: [label], timeout: 10, maxResults: 10, cacheTtl: 5, market: "zh-CN", safeSearch: "moderate", webFetch: false, tavilyBase: "https://fixture.invalid", hasTavilyKey: false, allEngines: [], platforms: [] });
    else if (request.command === "search_session_scope_get") request.resolve({ projectRoot: `/synthetic/${label}`, extraDirs: [`/synthetic/${label}-extra`], permissionMode: "default" });
  }
}

function App() {
  const [identity, setIdentity] = useState({ scopeKey: currentScope, sessionId: currentSession });
  const [value, setValue] = useState(draft);
  (window as any).__composerAcceptance = {
    batches: () => batches.map(batch => ({ id: batch.id, requests: batch.deferred.map(({ command, args }) => ({ command, args })) })),
    resolveBatch,
    setIdentity: (scopeKey: string, sessionId: string) => {
      currentScope = scopeKey;
      currentSession = sessionId;
      setIdentity({ scopeKey, sessionId });
    },
    setDraft: (next: string) => { draft = next; setValue(next); },
    value: () => value,
  };
  const body = <ChatOverlayProvider><div style={{ width: 468, minHeight: 520 }}>
    <Composer scopeKey={identity.scopeKey} sessionId={identity.sessionId} sessions={[]} value={value} streaming={false}
      onChange={next => { draft = next; setValue(next); }} onSend={async () => true} onStop={() => {}} />
  </div></ChatOverlayProvider>;
  return new URLSearchParams(location.search).get("strict") === "0" ? body : <StrictMode>{body}</StrictMode>;
}

createRoot(document.getElementById("root")!).render(<App />);
