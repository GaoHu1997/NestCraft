import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import vm from 'node:vm';

// 真实 React 组件＋合成 IPC；此服务不启动浏览器、不连接真实后端。
const root = resolve(import.meta.dirname, '..');
const local = join(root, 'docs/tmp/cr232-implementation-20261231/verification');
const port = Number(process.env.CR232_VERIFY_PORT || 14532);
const context = vm.createContext({});
vm.runInContext(await readFile(join(root, 'docs/UI/orchestration-cr232/v4/io-model.js'), 'utf8'), context);
const fixtures = { ordinary: context.FlowIO.fixture(), collaboration: context.FlowIO.fixture(true) };
const bundle = await build({
  absWorkingDir: root, entryPoints: ['scripts/cr232-verification-harness.tsx'],
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
  alias: { '@': join(root, 'src') }, outdir: local, logLevel: 'error',
});
const assets = new Map(bundle.outputFiles.map(file => ['/' + file.path.split(/[\\/]/).at(-1), file.contents]));
const skeleton = await readFile(join(root, 'scripts/cr232-verification.html'), 'utf8');
const injected = '<script>window.__CR232_FIXTURES__=' + JSON.stringify(fixtures).replaceAll('<', '\u003c') + '</script>';
const html = skeleton.replace('<!--fixtures-->', injected);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    if (path === '/favicon.ico') { response.writeHead(204).end(); return; }
    let body = path === '/' || path === '/fixture' ? html : assets.get(path);
    if (!body) {
      const file = resolve(root, '.' + path);
      if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
      body = await readFile(file).catch(() => null);
      if (!body && path.startsWith('/ui/')) body = await readFile(resolve(root, 'public', '.' + path)).catch(() => null);
    }
    if (!body) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': path === '/' || path === '/fixture' ? types['.html'] : types[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
  } catch (error) { response.writeHead(500).end(String(error)); }
});
await new Promise((done, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', done); });
await mkdir(local, { recursive: true });
const status = { pid: process.pid, origin: 'http://127.0.0.1:' + port, startedAt: new Date().toISOString(), scope: '真实组件，隔离合成 IPC，不含真实运行与浏览器自动化' };
await writeFile(join(local, 'server.json'), JSON.stringify(status, null, 2));
console.log(JSON.stringify(status));
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop); process.on('SIGTERM', stop);
