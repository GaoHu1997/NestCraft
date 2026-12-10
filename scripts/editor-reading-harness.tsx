import React from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { EditorView } from "@codemirror/view";
import { CodeArea } from "../src/modules/editor";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { syntaxSamples } from "./editor-syntax-fixtures";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";
import "../src/theme/tab-overflow.css";

const files = new Map<string, string>(location.search.includes("syntax") ? [
  ...syntaxSamples.map(sample => [sample.path, sample.text] as [string, string]),
  ["unknown.xyz", 'unknown syntax = "plain text"\n'],
] : [
  ["PayService.java", "package demo;\n\npublic interface PayService {\n    void pay();\n}\n" + "// 合成阅读样例\n".repeat(80)],
  ...Array.from({ length: 13 }, (_, index): [string, string] => [index === 0 ? "AlipayService.java" : `PayServiceImpl${index}.java`, `package demo;\n\npublic class ${index === 0 ? "AlipayService" : `PayServiceImpl${index}`} implements PayService {\n public void pay() {}\n${index === 0 ? " public void chargeOnce() {}\n" : ""}}\n`]),
  ["Use.java", "package demo;\npublic class Use {\n    PayService service;\n    void run() { new AlipayService().chargeOnce(); }\n}\n"],
  ["Empty.java", "public interface Empty {}\n"],
  ["service.py", "class Service:\n    pass\n"],
  ["Order.cs", "interface IOrder {}\n"],
  ["app.ts", "export interface App {}\n"],
  ["main.rs", "fn main() {}\n"],
  ["main.go", "package main\n"],
  ["pom.xml", "<project/>\n"],
  ["unknown.xyz", "plain\n"],
]);
const calls: string[] = [];
const bytes = (text: string) => new TextEncoder().encode(text).length;
mockIPC(async (cmd, args: any) => {
  calls.push(cmd);
  if (cmd === "get_setting") return null;
  if (cmd === "fs_perf_dir_page" || cmd === "fs_list_tree") {
    const items = [...files].map(([name, body]) => ({ name, path: name, isDir: false, size: bytes(body) }));
    return cmd === "fs_list_tree" ? items : { items, nextCursor: null, directoryRevision: "1", complete: true };
  }
  if (cmd === "fs_read_file") return files.get(args.path) ?? "";
  if (cmd === "fs_perf_open_document") return { docId: args.path, revision: "1", sizeBytes: String(bytes(files.get(args.path) ?? "")), encoding: "utf-8", initialCursor: "0" };
  if (cmd === "fs_perf_read_window") {
    const text = files.get(args.docId) ?? "";
    return { text, nextCursor: null, eof: true, sourceStartByte: "0", sourceEndByte: String(bytes(text)), canonicalStartByte: "0", canonicalEndByte: String(bytes(text)), sourceHash: "mock-hash" };
  }
  if (cmd === "fs_perf_close_document") return;
  throw new Error(`未授权夹具操作：${cmd}`);
});
localStorage.removeItem("cda.singleClickOpen");
installScrollbarReveal();
createRoot(document.getElementById("root")!).render(<ToastProvider><CodeArea rootUri="D:/editor-reading-fixture" projectId="editor-reading-fixture" /></ToastProvider>);
const view = () => EditorView.findFromDOM(document.querySelector(".cm-content") as HTMLElement)!;
Object.assign(window, { reading: {
  view, calls,
  point: (word: string) => view().coordsAtPos(view().state.doc.toString().indexOf(word) + 2),
  select: (word: string) => { view().dispatch({ selection: { anchor: view().state.doc.toString().indexOf(word) + 2 } }); view().focus(); },
} });
