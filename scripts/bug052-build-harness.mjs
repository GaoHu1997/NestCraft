// 本脚本只打包验证资源，不启动浏览器、不调用npm/cargo、不修改产品源码。
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, "docs/Test/bug052-integration");
await mkdir(out, { recursive: true });
const files = ["src/modules/chat/MessageList.tsx", "src/modules/chat/SubagentPanel.tsx", "src/modules/chat/sessionRuntime.ts", "src/modules/chat/ChatPanel.tsx", "src/api/index.ts", "src-tauri/src/commands/chat.rs", "src-tauri/src/commands/chat_codex_dispatch.rs", "src-tauri/src/commands/codex_child_dispatch.rs", "src-tauri/src/commands/subagent.rs", "docs/LLD/LLD-BUG052-FEAT011-事件与归档契约.md", "docs/UI/文档/UI-CR049-滚动条按需显示.md", "scripts/bug052-fixtures.ts", "scripts/bug052-checks.ts", "scripts/bug052-integration-harness.tsx", "scripts/bug052-chatpanel-harness.tsx", "scripts/bug052-build-harness.mjs"];
const hashes = async () => Object.fromEntries(await Promise.all(files.map(async file => { try { return [file, createHash("sha256").update(await readFile(resolve(root, file))).digest("hex")]; } catch { return [file, "missing"]; } })));
const before = await hashes();
const browserOptions = { absWorkingDir: root, bundle: true, format: "esm", platform: "browser", target: "chrome105", alias: { "@": resolve(root, "src") }, logLevel: "warning",
  plugins: [{ name: "local-static-icon-path", setup(b) { b.onLoad({ filter: /[/\\]components[/\\]icons\.tsx$/ }, async args => ({ contents: (await readFile(args.path, "utf8")).replaceAll("/ui/", "/public/ui/"), loader: "tsx" }));
    b.onLoad({ filter: /[/\\]modules[/\\]chat[/\\]ChatPanel\.tsx$/ }, async args => {
      const source = await readFile(args.path, "utf8");
      const needle = "  const agentRows = curRt?.subagents ?? [], bgRows = curRt?.background ?? [];";
      if (source.split(needle).length !== 2) throw new Error("BUG052 diagnostic hook anchor changed; refusing guessed instrumentation");
      const hook = '  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("preview") === "design") (window as any).__bug052Pipeline = { send: startSend, inspect: () => structuredClone({ currentId: cur?.id, msgs, turns: [...turns.current.values()].map(t => ({ sid: t.sid, msgs: t.msgs, buffer: t.buffer, finished: t.finished, hostTurnId: t.hostTurnId })) }) };\n';
      const publishNeedle = "  const publish = (turn: Turn) => {";
      if (source.split(publishNeedle).length !== 2) throw new Error("BUG052 publish hook anchor changed; refusing instrumentation");
      const observer = publishNeedle + '\n    if (typeof window !== "undefined" && Array.isArray((window as any).__bug052Published)) (window as any).__bug052Published.push(structuredClone({ sid: turn.sid, finished: turn.finished, buffer: turn.buffer, msgs: turn.msgs }));';
      return { contents: source.replace(needle, hook + needle).replace(publishNeedle, observer), loader: "tsx" };
    });
  } }],
};
await build({ ...browserOptions, entryPoints: ["scripts/bug052-integration-harness.tsx"], outfile: resolve(out, "harness.js") });
await build({ ...browserOptions, entryPoints: ["scripts/bug052-chatpanel-harness.tsx"], outfile: resolve(out, "ipc.js"), loader: { ".woff2": "file", ".woff": "file", ".svg": "file", ".png": "file" } });
await writeFile(resolve(out, "index.html"), '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BUG052 isolated integration harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./harness.css"></head><body><div id="root"></div><script type="module" src="./harness.js"></script></body></html>');
await writeFile(resolve(out, "ipc.html"), '<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BUG052 ChatPanel IPC harness</title><link rel="icon" href="data:,"><link rel="stylesheet" href="./ipc.css"></head><body><div id="root"></div><script type="module" src="./ipc.js"></script></body></html>');
const after = await hashes();
const manifest = { builtAt: new Date().toISOString(), kind: "isolated component verification bundle", sourceStableDuringBuild: JSON.stringify(before) === JSON.stringify(after), before, after, iconPathOnly: "/ui/* redirected to /public/ui/* in local bundle because server root is repository", backendRuntime: "not executed", diagnosticInstrumentation: "Only local bundle exposes original ChatPanel.startSend and readonly actual messages/buffer at window.__bug052Pipeline, preview=design only. This bypasses Composer and is not real click evidence. Source file is never written.", visual: "unverified", url: "http://127.0.0.1:8139/docs/Test/bug052-integration/index.html" };
await writeFile(resolve(out, "build-manifest.json"), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ url: manifest.url, sourceStableDuringBuild: manifest.sourceStableDuringBuild }));
