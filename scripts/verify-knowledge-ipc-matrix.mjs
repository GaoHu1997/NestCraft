import {execFileSync, spawn} from "node:child_process";
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {basename, join, resolve} from "node:path";

const port = 9527;
const outDir = resolve("docs/Test/screenshots/knowledge-ipc");
const resultFile = resolve("docs/Test/knowledge-ipc-matrix.json");
const base = mkdtempSync(join(tmpdir(), "nestcraft-knowledge-ipc-"));
mkdirSync(join(base, "roaming"));
mkdirSync(join(base, "local"));
mkdirSync(outDir, {recursive: true});
if (process.env.NESTCRAFT_TEST_OFFICE_ROOT && existsSync(process.env.NESTCRAFT_TEST_OFFICE_ROOT)) {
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

const write = (name, content) => writeFileSync(join(root, name), content, "utf8");
const copy = (name, source) => copyFileSync(resolve(source), join(root, name));
const requestId = () => crypto.randomUUID();

let root;
let libraryId;
try {
  await send("Runtime.enable");
  await send("Page.enable");
  await wait(1800);
  check("真实 Tauri IPC 已加载", await js("!!window.__TAURI_INTERNALS__ && !window.__DESIGN_PREVIEW__"));

  libraryId = await invoke("kb_create_library", {name: "知识格式IPC矩阵"});
  const libraries = await invoke("kb_list");
  const library = libraries.find((item) => item.id === libraryId);
  root = library?.sourceRef;
  check("隔离知识库已创建", !!root && library?.sourceKind === "managed-directory", root);
  if (!root) throw new Error("知识库源目录不可用");

  write("01 Markdown.md", "# Markdown IPC\n\n- 中文正文\n- 可编辑原件\n");
  write("02 Rich text.html", "<!doctype html><html><body><h1>富文本 IPC</h1><p>可编辑 HTML 原件</p></body></html>");
  write("03 Plain.txt", "纯文本 IPC\nUTF-8 中文\n");
  write("03 Alias.text", "TEXT 别名 IPC\n");
  write("03 Trace.log", "2026-11-27 INFO knowledge ipc\n");
  write("04 Structured.json", JSON.stringify({type: "generic-json", operation: "read-only"}, null, 2));
  write("05 Table.csv", "类别,状态,说明\n文本,通过,CSV 只读\n图片,通过,二进制预览\n");
  write("20 Mind.mind.json", JSON.stringify({
    version: 1,
    kind: "mind",
    data: {
      root: {
        data: {uid: requestId(), text: "知识库 IPC 脑图", expand: true},
        children: [{data: {uid: requestId(), text: "格式矩阵", expand: true}, children: []}],
      },
      layout: "mindMap",
      color: "blue",
    },
  }));
  write("21 Flow.flow.json", JSON.stringify({
    version: 1,
    kind: "flow",
    data: {
      nodes: [
        {id: "start", type: "ellipse", x: 160, y: 140, text: {x: 160, y: 140, value: "开始"}},
        {id: "check", type: "diamond", x: 360, y: 140, text: {x: 360, y: 140, value: "IPC 验证"}},
      ],
      edges: [{
        id: "edge", type: "polyline", sourceNodeId: "start", targetNodeId: "check",
        text: {x: 260, y: 120, value: "测试"},
        startPoint: {x: 200, y: 140}, endPoint: {x: 310, y: 140},
        pointsList: [{x: 200, y: 140}, {x: 310, y: 140}],
        sourceAnchorId: "start_3", targetAnchorId: "check_2",
      }],
    },
  }));
  write("33 Static.rtf", "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\f0 Knowledge IPC RTF\\par}");
  write("50 Vector.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#eef4ff"/><text x="22" y="66" fill="#2457d6" font-size="20">SVG 附件原件</text></svg>');
  write("70 Unknown.bin", Buffer.from([0x00, 0x01, 0x02, 0x4e, 0x50, 0x43]));

  copy("30 Document.docx", "src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-产品白皮书.docx");
  copy("31 Table.xlsx", "src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-能力地图.xlsx");
  copy("32 Slides.pptx", "src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-产品介绍.pptx");
  copy("40 PDF.pdf", "src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-平台介绍.pdf");
  copy("60 Legacy.doc", "src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-产品白皮书.docx");
  copy("61 Template.dot", "src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-产品白皮书.docx");
  copy("62 Legacy.xls", "src-tauri/seed/knowledge/nestcraft-kb/01-产品与定位/NestCraft-能力地图.xlsx");
  copy("63 Legacy.ppt", "src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-产品介绍.pptx");
  copy("64 Slideshow.pps", "src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-产品介绍.pptx");
  copy("65 Template.pot", "src-tauri/seed/knowledge/nestcraft-kb/07-参考资料/NestCraft-产品介绍.pptx");
  copy("52 Icon.ico", "src-tauri/icons/icon.ico");

  const canvasImages = await js(`(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 240;
    const context = canvas.getContext("2d");
    context.fillStyle = "#eef4ff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#2457d6";
    context.font = "bold 34px Arial";
    context.fillText("NestCraft IPC", 46, 105);
    context.font = "20px Arial";
    context.fillText("图片原件预览", 46, 145);
    return {
      png: canvas.toDataURL("image/png").split(",")[1],
      jpeg: canvas.toDataURL("image/jpeg", 0.88).split(",")[1],
      webp: canvas.toDataURL("image/webp", 0.88).split(",")[1],
    };
  })()`);
  writeFileSync(join(root, "10 Image.png"), Buffer.from(canvasImages.png, "base64"));
  writeFileSync(join(root, "11 Image.jpg"), Buffer.from(canvasImages.jpeg, "base64"));
  copy("12 Image.jpeg", join(root, "11 Image.jpg"));
  writeFileSync(join(root, "13 Image.webp"), Buffer.from(canvasImages.webp, "base64"));
  const systemDrawing = `
    Add-Type -AssemblyName System.Drawing
    $bitmap = New-Object System.Drawing.Bitmap 480,240
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.Clear([System.Drawing.Color]::FromArgb(238,244,255))
    $font = New-Object System.Drawing.Font "Arial",24
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(36,87,214))
    $graphics.DrawString("NestCraft IPC Image", $font, $brush, 42, 88)
    $bitmap.Save("${join(root, "14 Image.gif").replaceAll("'", "''")}", [System.Drawing.Imaging.ImageFormat]::Gif)
    $bitmap.Save("${join(root, "51 Bitmap.bmp").replaceAll("'", "''")}", [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bitmap.Save("${join(root, "53 Scan.tif").replaceAll("'", "''")}", [System.Drawing.Imaging.ImageFormat]::Tiff)
    copy "${join(root, "53 Scan.tif").replaceAll("'", "''")}" "${join(root, "54 Scan.tiff").replaceAll("'", "''")}"
    $graphics.Dispose()
    $bitmap.Dispose()
  `;
  execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", systemDrawing], {windowsHide: true});

  await invoke("kb_scan", {id: libraryId});
  const officeBefore = await invoke("kb_office_state", {}, 30000);
  check("Office 转换组件准备前状态", true, officeBefore);
  if (!officeBefore.installed) {
    try {
      const prepared = await invoke("kb_office_prepare", {}, 900000);
      check("Office 转换组件准备", true, prepared);
    } catch (error) {
      check("Office 转换组件准备", false, String(error));
    }
  } else {
    check("Office 转换组件准备", true, "已安装");
  }
  const officeAfter = await invoke("kb_office_state", {}, 30000);
  check("Office 转换组件状态", officeAfter.installed, officeAfter);

  await send("Page.reload");
  await wait(1800);
  check("进入知识库导航", await js(`(() => {
    const item = [...document.querySelectorAll(".nav-item")].find(element => element.textContent.includes("知识库"));
    if (!item) return false;
    item.click();
    return true;
  })()`));
  await wait(1200);
  check("打开隔离知识库", await clickButton("进入"));
  await wait(1300);
  check("知识库工作区已加载", await waitFor('document.querySelector(".kb-reader")', 10000));
  await js(`(() => {
    const button = [...document.querySelectorAll("button")].find(item => item.textContent.trim() === "刷新目录");
    button?.click();
  })()`);
  await wait(1800);

  const entries = [];
  let cursor = null;
  for (let pageIndex = 0; pageIndex < 20; pageIndex++) {
    const listed = await invoke("kb_list_children", {
      libraryId,
      parentId: "",
      cursor,
      limit: 100,
      requestId: requestId(),
    });
    entries.push(...listed.items.filter((item) => !item.isDir));
    if (listed.complete || !listed.nextCursor) break;
    cursor = listed.nextCursor;
  }
  check("目录盘点返回全部样件", entries.length >= 27, `entries=${entries.length}`);

  const definitions = [
    ["01 Markdown.md", "markdown-md", "markdown", "text/markdown", true, "document"],
    ["02 Rich text.html", "richtext-html", "html", "text/html", true, "document"],
    ["03 Plain.txt", "text-txt", "text", "text/plain", false, "source"],
    ["03 Alias.text", "text-alias", "text", "text/plain", false, "source"],
    ["03 Trace.log", "text-log", "text", "text/plain", false, "source"],
    ["04 Structured.json", "text-json", "text", "application/json", false, "source"],
    ["05 Table.csv", "text-csv", "text", "text/csv", false, "source"],
    ["10 Image.png", "image-png", "image", "image/png", false, "image"],
    ["11 Image.jpg", "image-jpg", "image", "image/jpeg", false, "image"],
    ["12 Image.jpeg", "image-jpeg", "image", "image/jpeg", false, "image"],
    ["13 Image.webp", "image-webp", "image", "image/webp", false, "image"],
    ["14 Image.gif", "image-gif", "image", "image/gif", false, "image"],
    ["20 Mind.mind.json", "diagram-mind", "diagram", "application/json", true, "diagram"],
    ["21 Flow.flow.json", "diagram-flow", "diagram", "application/json", true, "diagram"],
    ["30 Document.docx", "office-docx", "attachment", "application/msword", false, "paged"],
    ["31 Table.xlsx", "office-xlsx", "attachment", "application/vnd.ms-excel", false, "paged"],
    ["32 Slides.pptx", "office-pptx", "attachment", "application/vnd.ms-powerpoint", false, "paged"],
    ["33 Static.rtf", "office-rtf", "attachment", "application/msword", false, "paged"],
    ["40 PDF.pdf", "document-pdf", "pdf", "application/pdf", false, "paged"],
    ["50 Vector.svg", "attachment-svg", "attachment", "application/octet-stream", false, "attachment"],
    ["51 Bitmap.bmp", "attachment-bmp", "attachment", "application/octet-stream", false, "attachment"],
    ["52 Icon.ico", "attachment-ico", "attachment", "application/octet-stream", false, "attachment"],
    ["53 Scan.tif", "attachment-tif", "attachment", "application/octet-stream", false, "attachment"],
    ["54 Scan.tiff", "attachment-tiff", "attachment", "application/octet-stream", false, "attachment"],
    ["60 Legacy.doc", "legacy-doc", "attachment", "application/msword", false, "restricted"],
    ["61 Template.dot", "legacy-dot", "attachment", "application/msword", false, "unsupported-preview"],
    ["62 Legacy.xls", "legacy-xls", "attachment", "application/vnd.ms-excel", false, "restricted"],
    ["63 Legacy.ppt", "legacy-ppt", "attachment", "application/vnd.ms-powerpoint", false, "restricted"],
    ["64 Slideshow.pps", "legacy-pps", "attachment", "application/vnd.ms-powerpoint", false, "restricted"],
    ["65 Template.pot", "legacy-pot", "attachment", "application/vnd.ms-powerpoint", false, "restricted"],
    ["70 Unknown.bin", "attachment-unknown", "attachment", "application/octet-stream", false, "attachment"],
  ];

  for (const [title, slug, expectedKind, expectedMime, expectedEditable, uiKind] of definitions) {
    const entry = entries.find((item) => item.title === title);
    if (!entry) {
      check(`${title} 出现在目录`, false);
      continue;
    }
    const info = await invoke("kb_file_info", {id: libraryId, noteId: entry.noteId}, 30000);
    const data = await invoke("kb_read_file", {id: libraryId, noteId: entry.noteId}, 30000);
    const infoOk = info.kind === expectedKind && info.mime === expectedMime && info.editable === expectedEditable;
    const payloadOk = ["markdown", "html", "text", "diagram"].includes(expectedKind)
      ? typeof data.text === "string"
      : ["image"].includes(expectedKind)
        ? typeof data.base64 === "string"
        : data.text == null && data.base64 == null;
    check(`${title} IPC 元信息`, infoOk, {kind: info.kind, mime: info.mime, editable: info.editable, sizeBytes: info.sizeBytes});
    check(`${title} IPC 读取`, payloadOk, {text: typeof data.text === "string" ? data.text.length : null, base64: typeof data.base64 === "string" ? data.base64.length : null});

    let preview = null;
    let previewError = null;
    if (uiKind === "paged" || uiKind === "restricted" || uiKind === "unsupported-preview") {
      for (let attempt = 0; attempt < 6; attempt++) {
        const previewRequest = requestId();
        preview = null;
        previewError = null;
        try {
          preview = await invoke("kb_preview_open", {libraryId, noteId: entry.noteId, requestId: previewRequest}, 180000);
          const range = await invoke("kb_preview_read", {
            libraryId,
            previewId: preview.previewId,
            sourceRevision: preview.sourceRevision,
            offset: "0",
            length: Math.min(4096, Number(preview.sizeBytes)),
          }, 30000);
          preview.rangeBytes = atob(range.base64).length;
          await invoke("kb_preview_close", {libraryId, requestId: previewRequest}, 30000);
          break;
        } catch (error) {
          previewError = String(error);
          await invoke("kb_preview_close", {libraryId, requestId: previewRequest}, 30000).catch(() => undefined);
          if (!/BUSY_RETRY/.test(previewError) || attempt === 5) break;
          await clickFile("01 Markdown.md");
          await wait(2500);
        }
      }
    }
    if (uiKind === "paged") {
      check(`${title} 预览 IPC`, !!preview && preview.rangeBytes > 0, preview || previewError);
    } else if (uiKind === "restricted") {
      check(`${title} 旧版 Office 拒绝`, /UNSUPPORTED_RESTRICTED/.test(previewError || ""), previewError);
    } else if (uiKind === "unsupported-preview") {
      check(`${title} 预览格式拒绝`, /UNSUPPORTED: 此格式不支持预览/.test(previewError || ""), previewError);
    }

    const clicked = await clickFile(title);
    check(`${title} 可从界面打开`, clicked);
    if (!clicked) continue;
    let readyExpression = 'document.querySelector(".kb-reader")';
    if (uiKind === "source") readyExpression = 'document.querySelector(".kw-source")';
    if (uiKind === "image") readyExpression = 'document.querySelector(".kw-image img")';
    if (uiKind === "diagram") readyExpression = 'document.querySelector(".kd-canvas")';
    if (uiKind === "attachment" || uiKind === "unsupported-preview") readyExpression = 'document.querySelector(".kw-original")';
    if (uiKind === "document") readyExpression = 'document.querySelector(".zy-view-body")';
    if (uiKind === "paged") readyExpression = `(() => {
      const alert = document.querySelector('.kp-preview-state[role="alert"]');
      if (alert) return false;
      if (document.querySelector(".kp-page-loading")) return false;
      const canvas = document.querySelector(".kp-pdf-page canvas");
      if (!canvas || !canvas.width || !canvas.height) return false;
      const textLayer = document.querySelector(".kp-pdf-page .textLayer");
      if (textLayer?.textContent?.trim()) return true;
      try {
        const sample = document.createElement("canvas");
        sample.width = 48; sample.height = 48;
        const context = sample.getContext("2d", {willReadFrequently: true});
        context.drawImage(canvas, 0, 0, sample.width, sample.height);
        const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index + 3] > 0 &&
              (pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245)) {
            return true;
          }
        }
      } catch {}
      return false;
    })()`;
    if (uiKind === "restricted") readyExpression = 'document.querySelector(".kp-preview-state[role=\\"alert\\"]")';
    const ready = await waitFor(`(${readyExpression}) && document.body.textContent.includes(${JSON.stringify(title)})`, 120000);
    const shot = ready ? await screenshot(slug) : null;
    check(`${title} 界面呈现`, ready, shot);
    files.push({title, relativeUri: entry.relativeUri, noteId: entry.noteId, info: data.info, textLength: data.text?.length ?? null, imageBytes: data.base64?.length ?? null, preview, previewError, screenshot: shot});
    if (["paged", "restricted", "unsupported-preview"].includes(uiKind)) {
      await clickFile("01 Markdown.md");
      await wait(1200);
    }
  }

  const md = files.find((item) => item.title === "01 Markdown.md");
  if (md) {
    const saved = await invoke("kb_save_markdown", {
      id: libraryId,
      noteId: md.noteId,
      expectedHash: md.info.hash,
      content: "# Markdown IPC\n\n编辑保存 IPC 已通过。\n",
    }, 30000);
    check("Markdown 保存 IPC", saved.content.includes("编辑保存 IPC 已通过"), saved.hash);
  }
  const html = files.find((item) => item.title === "02 Rich text.html");
  if (html) {
    const saved = await invoke("kb_save_richtext", {
      id: libraryId,
      noteId: html.noteId,
      expectedHash: html.info.hash,
      content: "<h1>富文本 IPC</h1><p>编辑保存 IPC 已通过。</p>",
    }, 30000);
    check("富文本保存 IPC", saved.content.includes("编辑保存 IPC 已通过"), saved.hash);
  }
  for (const title of ["20 Mind.mind.json", "21 Flow.flow.json"]) {
    const file = files.find((item) => item.title === title);
    if (!file) continue;
    const current = JSON.parse(readFileSync(join(root, title), "utf8"));
    const next = structuredClone(current);
    if (current.kind === "mind") next.data.root.data.text = "知识库 IPC 脑图（已保存）";
    if (current.kind === "flow") next.data.nodes[0].text.value = "开始（已保存）";
    const saved = await invoke("kb_save_diagram", {
      id: libraryId,
      noteId: file.noteId,
      relativeUri: file.relativeUri,
      expectedHash: file.info.hash,
      content: JSON.stringify(next),
    }, 30000);
    check(`${title} 原件保存 IPC`, JSON.parse(saved.content).kind === current.kind, saved.hash);
  }

  check("IPC 测试未捕获 JS 异常", errors.length === 0, errors);
} catch (error) {
  check("测试套件异常", false, String(error));
} finally {
  writeFileSync(resultFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    environment: "Windows / isolated Tauri WebView2 app-data profile",
    libraryId,
    sourceRoot: root ? "isolated managed knowledge directory" : null,
    checks,
    files,
    errors,
  }, null, 2));
  ws?.close();
  proc.kill();
}

if (checks.some((item) => !item.ok)) process.exitCode = 1;
