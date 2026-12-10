import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { build } from 'esbuild';

const root = resolve('.');
const bundle = await build({ entryPoints: ['scripts/cr144-f012-harness.tsx'], bundle: true, format: 'esm', platform: 'browser', target: 'chrome105', outdir: 'docs/tmp/cr144-f012-bundle', write: false, alias: { '@': resolve('src') }, logLevel: 'warning' });
const assets = new Map(bundle.outputFiles.map(file => [`/cr144-f012-harness${extname(file.path)}`, Buffer.from(file.contents)]));
assets.set('/cr144-f012.html', Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/cr144-f012-harness.css"><div id="root"></div><script type="module" src="/cr144-f012-harness.js"></script></html>'));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = resolve(root, `.${path.startsWith('/ui/') ? `/public${path}` : path}`);
    if (!file.startsWith(root + '\\') && !file.startsWith(root + '/')) throw new Error('outside root');
    const body = assets.get(path) ?? await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
}).listen(5185, '127.0.0.1', () => console.log('CR144 F012 isolated preview http://127.0.0.1:5185'));
