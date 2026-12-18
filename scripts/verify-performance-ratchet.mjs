// CR-171 性能棘轮（Performance Ratchet）自动化防退化门禁脚本
// 借鉴 Orca 性能契约治理机制：对首屏分包、动态语言加载、只读连接池覆盖、HTTP 连接池复用、
// 定时器数量与构建主包体积设定「只优不退」的硬门槛，任何逆向退化立即报错阻断。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "target" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some(ext => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const checks = [];
function check(name, cond, detail = "") {
  assert.ok(cond, `[RAT-FAIL] ${name}${detail ? ` — ${detail}` : ""}`);
  checks.push({ name, detail });
}

// 1. 首屏路由级 React.lazy 分包契约
const appTsx = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
for (const modName of ["ProjectHome", "ProjectWorkspace", "KnowledgeHome", "KnowledgeReader", "ServerWorkbench", "SettingsCenter"]) {
  check(
    `App.tsx 保持 ${modName} 按需 lazy 加载`,
    new RegExp(`const\\s+${modName}\\s*=\\s*lazy\\(`).test(appTsx),
  );
}

// 2. 编码区语法包动态按需加载契约（禁止顶层静态全量打包 20+ 语言）
const syntaxTs = fs.readFileSync(path.join(root, "src/modules/editor/syntax.ts"), "utf8");
const staticLangImports = (syntaxTs.match(/^import\s+.*from\s+["']@codemirror\/(lang-|legacy-modes\/mode\/)/gm) || []).length;
check(
  "editor/syntax.ts 零顶层静态语言解析器 import",
  staticLangImports === 0,
  `staticLangImports=${staticLangImports}`,
);

// 3. 前端全局 setInterval 棘轮上限（防止无节制新增常驻轮询）
const feFiles = walkFiles(path.join(root, "src"), [".ts", ".tsx"]);
let intervalCount = 0;
for (const file of feFiles) {
  const rel = path.relative(root, file).replace(/\\/g, "/");
  if (rel.startsWith("src/smoke/")) continue;
  const text = fs.readFileSync(file, "utf8");
  const matches = text.match(/\bsetInterval\s*\(/g);
  if (matches) intervalCount += matches.length;
}
const MAX_SET_INTERVAL = 28;
check(
  `前端生产源码 setInterval 总数 <= ${MAX_SET_INTERVAL}`,
  intervalCount <= MAX_SET_INTERVAL,
  `actual=${intervalCount}`,
);

// 4. 后端 SQLite 迁移门控与只读连接池棘轮下限
const dbRs = fs.readFileSync(path.join(root, "src-tauri/src/db.rs"), "utf8");
const schemaMatch = dbRs.match(/pub\s+const\s+SCHEMA_VERSION:\s*i64\s*=\s*(\d+)/);
const schemaVer = schemaMatch ? Number(schemaMatch[1]) : 0;
check("db.rs SCHEMA_VERSION >= 3 且启用 PRAGMA user_version 门控", schemaVer >= 3 && dbRs.includes("PRAGMA user_version"), `SCHEMA_VERSION=${schemaVer}`);

const rsFiles = walkFiles(path.join(root, "src-tauri/src"), [".rs"]);
let readPoolCalls = 0;
let asyncCommands = 0;
let sharedHttpCalls = 0;
for (const file of rsFiles) {
  const text = fs.readFileSync(file, "utf8");
  readPoolCalls += (text.match(/\bwith_read_conn\s*\(/g) || []).length;
  asyncCommands += (text.match(/#\[tauri::command\]\s*(?:#\[[^\]]+\]\s*)*pub\s+async\s+fn\b/g) || []).length;
  sharedHttpCalls += (text.match(/\bshared_agent\s*\(/g) || []).length;
}
check("后端 db::with_read_conn 只读池使用点 >= 20", readPoolCalls >= 20, `actual=${readPoolCalls}`);
check("后端异步 #[tauri::command] pub async fn >= 140", asyncCommands >= 140, `actual=${asyncCommands}`);
check("后端 http_pool::shared_agent 连接池复用点 >= 5", sharedHttpCalls >= 5, `actual=${sharedHttpCalls}`);

// 5. 生产二进制安全隔离（开发机临时路径模块不得无条件进入 release）
const libRs = fs.readFileSync(path.join(root, "src-tauri/src/lib.rs"), "utf8");
check(
  "lib.rs 对 ipc_goal_temp 保持 #[cfg(debug_assertions)] 隔离",
  /#\[cfg\(debug_assertions\)\][\s\S]{0,200}pub mod ipc_goal_temp;/.test(libRs),
);

// 6. 构建产物首屏主包体积棘轮（src-tauri/dist/assets）
const distAssets = path.join(root, "src-tauri/dist/assets");
if (fs.existsSync(distAssets)) {
  const appJs = fs.readdirSync(distAssets).find(name => /^App-[A-Za-z0-9_-]+\.js$/.test(name));
  if (appJs) {
    const sizeBytes = fs.statSync(path.join(distAssets, appJs)).size;
    const MAX_APP_BYTES = 280 * 1024; // 早期未分包时主包为 4.9MB，棘轮锁死 App 主壳 < 280KiB
    check(
      `前端首屏主壳包 ${appJs} 体积 < 280 KiB`,
      sizeBytes < MAX_APP_BYTES,
      `size=${(sizeBytes / 1024).toFixed(2)} KiB`,
    );
  }
}

console.log(JSON.stringify({ ok: true, passed: checks.length, checks }, null, 2));
