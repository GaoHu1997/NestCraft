import React from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { ToastProvider } from "../src/components/ui";
import { installScrollbarReveal } from "../src/components/scrollbar";
import { DesignPane } from "../src/modules/projects/Workspace";
import type { DirectoryEntry, DirectoryPage } from "../src/api/editor-performance";
import type { Project } from "../src/api";
import "../src/theme/tokens.css";
import "../src/theme/base.css";
import "../src/theme/workbench.css";

const rootUri = "D:/bug043-fixture";
const project: Project = {
  id: "bug043",
  kind: "code",
  name: "BUG-043 大目录夹具",
  rootUri,
  branch: "main",
  createdAt: "2026-12-03",
  updatedAt: "2026-12-03",
  archived: false,
} as Project;
const calls: Array<{ command: string; relPath?: string; cursor?: string | null; allowMissing?: boolean }> = [];
let failMore = false;
let failWindow = false;
const file = (relative: string, size = 64): DirectoryEntry => ({
  name: relative.split("/").at(-1) ?? relative,
  path: `${rootUri}/${relative}`,
  isDir: false,
  size,
});
const dir = (relative: string): DirectoryEntry => ({
  name: relative.split("/").at(-1) ?? relative,
  path: `${rootUri}/${relative}`,
  isDir: true,
  size: null,
});
const page = (items: DirectoryEntry[], nextCursor: string | null, revision = "r1"): DirectoryPage => ({
  items,
  nextCursor,
  directoryRevision: revision,
  complete: nextCursor === null,
});
const documentMarkdown = (name: string) => [
  `# ${name}`,
  "",
  "设计正文已通过精确路径读取。",
  "",
  ...Array.from({ length: 28 }, (_, index) => [
    `## 验证章节 ${String(index + 1).padStart(2, "0")}`,
    "",
    `这一节用于验证长正文滚动、目录嵌套隔离和读取失败后的状态保留。${"本地设计资料按需读取。".repeat(8)}`,
    "",
    `第二段继续提供足够的滚动高度，确保正文容器在真实窗口中产生实际滚动。${"分页列表不应阻塞当前文档。".repeat(8)}`,
    "",
  ]).flat(),
].join("\n");
const firstPage = [
  dir("docs/PRD/评审记录"),
  file("docs/PRD/PRD-001.md", 800),
  file("docs/PRD/PRD-large.md", 128 * 1024 * 1024),
  ...Array.from({ length: 197 }, (_, index) => file(`docs/PRD/PRD-${String(index + 2).padStart(3, "0")}.md`, 800)),
];
const secondPage = Array.from({ length: 5 }, (_, index) => file(`docs/PRD/PRD-${String(index + 200).padStart(3, "0")}.md`, 900));

mockIPC(async (command, args: Record<string, unknown>) => {
  if (command === "get_setting") return null;
  if (command === "fs_list_tree") throw new Error("BUG-043: 设计页不得请求整棵 docs 树");
  if (command === "fs_read_file") {
    const path = String(args.path);
    calls.push({ command, relPath: path.slice(rootUri.length + 1) });
    if (path.endsWith("/PRD-large.md")) throw new Error("LEGACY_FILE_TOO_LARGE: 请使用窗口读取接口");
    return documentMarkdown(path.split("/").at(-1) ?? "设计文档");
  }
  if (command === "fs_perf_open_document") {
    const path = String(args.path);
    calls.push({ command, relPath: path.slice(rootUri.length + 1) });
    return { docId: "large-doc", revision: "large-r1", sizeBytes: String(128 * 1024 * 1024), encoding: "utf-8", initialCursor: "0" };
  }
  if (command === "fs_perf_read_window") {
    const cursor = String(args.cursor);
    calls.push({ command, cursor });
    if (cursor === "0") return {
      text: [
        "# 超大设计资料",
        "",
        "第一段仅按窗口读取。",
        "",
        ...Array.from({ length: 60 }, (_, index) => `第一段滚动证据 ${String(index + 1).padStart(2, "0")}：${"本地资料按需读取。".repeat(5)}`),
      ].join("\n"),
      nextCursor: "65536", eof: false, sourceStartByte: "0", sourceEndByte: "65536", canonicalStartByte: "0", canonicalEndByte: "65536", sourceHash: null,
    };
    if (cursor === "65536") return { text: "## 第二段\n\n继续读取成功。", nextCursor: "131072", eof: false, sourceStartByte: "65536", sourceEndByte: "131072", canonicalStartByte: "65536", canonicalEndByte: "131072", sourceHash: null };
    if (cursor === "131072") return { text: "## 第三段\n\n第三段用于验证失败时保留当前窗口。", nextCursor: "196608", eof: false, sourceStartByte: "131072", sourceEndByte: "196608", canonicalStartByte: "131072", canonicalEndByte: "196608", sourceHash: null };
    if (cursor === "196608") {
      if (failWindow) throw new Error("RESPONSE_BUDGET_TOO_SMALL: 合成末段失败");
      return { text: "## 第四段\n\n末段读取成功。", nextCursor: "262144", eof: false, sourceStartByte: "196608", sourceEndByte: "262144", canonicalStartByte: "196608", canonicalEndByte: "262144", sourceHash: null };
    }
    const block = Number(cursor) / 65536;
    if (Number.isInteger(block) && block >= 4 && block <= 33) {
      const ordinal = block + 1;
      const eof = ordinal === 34;
      return {
        text: `## 第 ${ordinal} 段\n\n第 ${ordinal} 段用于验证有界缓存淘汰后的绝对段序。`,
        nextCursor: eof ? null : String((block + 1) * 65536),
        eof,
        sourceStartByte: String(block * 65536),
        sourceEndByte: String((block + 1) * 65536),
        canonicalStartByte: String(block * 65536),
        canonicalEndByte: String((block + 1) * 65536),
        sourceHash: eof ? "sha256:fixture" : null,
      };
    }
    throw new Error("INVALID_CURSOR");
  }
  if (command === "fs_perf_close_document") {
    calls.push({ command });
    return null;
  }
  if (command !== "fs_perf_dir_page") throw new Error(`Unexpected command: ${command}`);
  const relPath = String(args.relPath);
  const cursor = args.cursor == null ? null : String(args.cursor);
  calls.push({ command, relPath, cursor, allowMissing: args.allowMissing === true });
  if (relPath === "docs/PRD") {
    if (!cursor) return page(firstPage, "PRD:200");
    if (failMore) throw new Error("DIRECTORY_BUSY: 合成续页失败");
    if (cursor === "PRD:200") return page(secondPage, null);
    throw new Error("CURSOR_INVALID");
  }
  if (relPath === "docs/PRD/评审记录") return page([file("docs/PRD/评审记录/评审-01.md")], null);
  if (relPath === "docs/UI") return page([], null, "missing");
  if (relPath === "docs/LLD") return page([dir("docs/LLD/ADR"), file("docs/LLD/LLD-001.md")], null);
  if (relPath === "docs/LLD/ADR") return page([file("docs/LLD/ADR/ADR-001.md")], null);
  if (relPath === "docs/DB") return page([file("docs/DB/DB-001.md")], null);
  throw new Error(`Unknown directory: ${relPath}`);
});

installScrollbarReveal();
const deep = new URLSearchParams(location.search).get("deep") === "1";
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    <div style={{ width: "100%", height: "100dvh" }}>
      <DesignPane project={project} focus={deep ? { section: "DB", path: `${rootUri}/docs/DB/deep/DB-001.md` } : null} />
    </div>
  </ToastProvider>,
);
Object.assign(window, {
  bug043: {
    calls,
    failMore: (value: boolean) => { failMore = value; },
    failWindow: (value: boolean) => { failWindow = value; },
  },
});
