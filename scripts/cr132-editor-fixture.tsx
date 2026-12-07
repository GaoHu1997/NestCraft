import React from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { EditorView } from "@codemirror/view";
import { CodeArea } from "../src/modules/editor";
import type { SaveStatus } from "../src/api/editor-performance";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";
import "../src/theme/tab-overflow.css";

const files = new Map([
  ["connection.ts", "export interface ConnectionParams {\n  instanceName: string;\n  dbName: string;\n  queryLimit: string;\n}\n"],
  ["README.md", "# 连接配置\n\n项目的连接参数定义与使用说明。\n"],
  ["database.ts", "export const databaseName = 'demo';\n"],
  ["package.json", '{ "name": "demo" }\n'],
  ["long.txt", "行内容\n".repeat(500)],
  ["binary.png", ""],
  ["window.txt", "只读窗口样例\n"],
  ...Array.from({ length: 12 }, (_, i): [string, string] => [`module-${i}.ts`, "export {};\n"]),
]);
const writes = new Map<string, { status: SaveStatus; path: string; text: string; hash: string }>();
const byteLength = (text: string) => new TextEncoder().encode(text).length;
let failSave = false;
let hold: Promise<void> | undefined;
let releaseHold: (() => void) | undefined;
const calls: string[] = [];
mockIPC(async (cmd, args: any) => {
  if (cmd === "get_setting") return null;
  if (cmd === "fs_perf_dir_page") return { items: [...files].map(([name, body]) => ({ name, path: name, isDir: false, size: byteLength(body) })), nextCursor: null, directoryRevision: "1", complete: true };
  if (cmd === "fs_perf_open_document") return { docId: args.path, revision: "1", sizeBytes: String(args.path === "window.txt" ? 1073741824 : byteLength(files.get(args.path) ?? "")), encoding: "utf-8", initialCursor: "0" };
  if (cmd === "fs_perf_read_window") {
    const text = files.get(args.docId) ?? "";
    return { text, nextCursor: null, eof: true, sourceStartByte: "0", sourceEndByte: String(byteLength(text)), canonicalStartByte: "0", canonicalEndByte: String(byteLength(text)), sourceHash: "mock-hash" };
  }
  if (cmd === "fs_perf_close_document") return;
  if (cmd === "fs_list_tree") return [];
  if (!cmd.startsWith("fs_perf_save_")) throw new Error(`Unexpected fixture command: ${cmd}`);
  calls.push(cmd);
  if (cmd === "fs_perf_save_begin_v2") {
    if (hold) await hold;
    if (failSave) throw "BASELINE_CHANGED";
    const status: SaveStatus = { requestId: args.requestId, submittedRevision: args.submittedRevision, phase: "staging", nextSeq: 0, writtenBytes: "0", sourceHash: null, sourceBytes: null, committedRevision: null, cancelTooLate: false, needsRecovery: false, error: null };
    writes.set(args.requestId, { status, path: args.path, text: "", hash: args.submittedHash });
    return { ...status };
  }
  if (cmd === "fs_perf_save_release_v2") { writes.delete(args.requestId); return; }
  const write = writes.get(args.requestId);
  if (!write) throw "SAVE_NOT_FOUND";
  if (cmd === "fs_perf_save_append_v2") {
    write.text += args.text;
    write.status.nextSeq++;
    write.status.writtenBytes = String(byteLength(write.text));
  } else if (cmd === "fs_perf_save_seal_v2") {
    write.status.phase = "sealed";
  } else if (cmd === "fs_perf_save_commit_v2") {
    files.set(write.path, write.text);
    Object.assign(write.status, { phase: "committed", committedRevision: write.status.submittedRevision, sourceHash: write.hash, sourceBytes: write.status.writtenBytes });
  }
  return { ...write.status };
});

localStorage.removeItem("cda.singleClickOpen");
installScrollbarReveal();
createRoot(document.getElementById("root")!).render(<ToastProvider><CodeArea rootUri="D:/cr132-fixture" projectId="cr132-fixture" /></ToastProvider>);
const view = () => EditorView.findFromDOM(document.querySelector(".cm-content") as HTMLElement)!;
Object.assign(window, { cr132: {
  view, calls,
  edit: (text: string) => view().dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" }),
  failSave: (value: boolean) => { failSave = value; },
  holdSave: () => { hold = new Promise<void>(resolve => { releaseHold = resolve; }); },
  releaseSave: () => { releaseHold?.(); hold = undefined; },
} });
