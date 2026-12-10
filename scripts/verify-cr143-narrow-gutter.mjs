import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {extname, isAbsolute, join, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const [phase, mode, inputRoot] = process.argv.slice(2);
assert(['before', 'after'].includes(phase));
assert(['overlay', 'normal'].includes(mode));
const output = resolve(process.env.CR143_GUTTER_EVIDENCE ?? join(root, 'docs/Test/cr143-narrow-gutter'), `${phase}-${mode}`);
await mkdir(output, {recursive: true});
const read = file => readFile(isAbsolute(file) ? file : join(root, file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const text = async file => (await read(file)).toString('utf8');
const entry = 'scripts/cr143-run-harness.tsx';
const html = 'scripts/cr143-run-harness.html';
const stylesheetPaths = ['cr143.css', 'cr143-run.css'].map(file => `src/modules/orchestration/${file}`);
const sourceRoot = inputRoot ? resolve(inputRoot) : root;
const styles = new Map();
for (const path of stylesheetPaths) styles.set(path, await read(join(sourceRoot, path)));
const baselineFiles = ['docs/Test/cr143-design/baseline.json', 'docs/Test/cr143-design-v1_1-baseline.json'];
const [parent, increment] = await Promise.all(baselineFiles.map(async file => JSON.parse(await text(file))));
const designResources = new Map([...parent.primaryResources, ...parent.inheritedResources, ...increment.resources].map(row => [row.file, row.sha256]));
const spec = 'docs/UI/文档/UI-CR049-滚动条按需显示.md';
designResources.set(spec, 'a7cfe6449d07a76b0c83c9f3c6db280a3f42eb4afe00deb4d3882af7ea3fbd7c');
for (const [file, expected] of designResources) assert.equal(hash(await read(file)), expected, file);

const bundle = await build({
  absWorkingDir: root, entryPoints: [entry], bundle: true, platform: 'browser', format: 'esm', jsx: 'automatic',
  outdir: '.cr143-narrow-gutter', write: false, metafile: true, logLevel: 'error',
  plugins: [{name: 'freeze-under-test', setup(plugin) {
    plugin.onLoad({filter: /[\\/]cr143(?:-run)?\.css$/}, args => {
      const file = stylesheetPaths.find(path => args.path.endsWith(path.replaceAll('/', sep)));
      if (file) return {contents: styles.get(file), loader: 'css', resolveDir: resolve(args.path, '..')};
    });
  }}],
});
const dependencyPaths = new Set([...Object.keys(bundle.metafile.inputs).map(file => {
  const css = stylesheetPaths.find(path => file.replaceAll('\\', '/').endsWith(path));
  return css ? join(sourceRoot, css) : resolve(root, file);
}), ...[...designResources.keys(), ...baselineFiles, html, 'tsconfig.json', 'package-lock.json', 'public/ui/icon-sprite.svg'].map(file => join(root, file)), import.meta.filename]);
const fingerprint = async () => Object.fromEntries(await Promise.all([...dependencyPaths].sort().map(async file => [file, hash(await read(file))])));
const source = await fingerprint();
for (const [file, contents] of [['verification-source.mjs', await read(import.meta.filename)], ...[entry, html].map(file => [file.split('/').at(-1), null])]) {
  const value = contents ?? await read(join(root, 'scripts', file));
  await writeFile(join(output, file), value);
}
for (const [file, contents] of styles) await writeFile(join(output, file.split('/').at(-1)), contents);

const files = new Map(bundle.outputFiles.map(file => ['/' + file.path.split(/[\\/]/).at(-1), file.contents]));
const staticFiles = new Map([
  ['/fixture.html', await read(html)],
  ['/ui/icon-sprite.svg', await read('public/ui/icon-sprite.svg')],
  ['/docs/UI/brand-assets-v2/favicon.png', await read('docs/UI/brand-assets-v2/favicon.png')],
]);
const uiRoot = join(root, 'docs/UI');
const contentTypes = {'.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon'};
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const ui = path.startsWith('/docs/UI/') && resolve(uiRoot, path.slice(9));
    const body = staticFiles.get(path) ?? files.get(path) ?? (ui && ui.startsWith(uiRoot + sep) ? await read(ui) : null);
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, {'Content-Type':contentTypes[extname(path)] ?? 'application/octet-stream'}).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const playwright = process.env.CR143_PLAYWRIGHT_MODULE ?? join(homedir(), 'AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs');
const {chromium} = await import(existsSync(playwright) ? pathToFileURL(playwright).href : 'playwright');
const args = ['--no-proxy-server', '--disable-background-networking'];
if (mode === 'overlay') args.push('--enable-features=OverlayScrollbar,FluentOverlayScrollbar');
const fixedTime = Date.parse('2026-12-07T18:05:13+08:00');
const projectId = 'cr143-isolated-project';
const rows = [], errors = [], screenshots = [];
const designPath = '/docs/UI/orchestration-cr143/index.html';

function fixture(task) {
  const {snapshot} = task.run;
  const types = {start:'start', execution:'exec', review:'review', decision:'branch', merge:'join', end:'end'};
  const id = 'gutter-flow';
  const flow = {id, projectId, name:task.name, direction:'forward', scope:'code', description:task.description, revision:1, trigger:'manual', nextRuns:[]};
  const definition = {
    schemaVersion:1, direction:'forward', origin:'manual',
    nodes:snapshot.nodes.map((node, index) => ({id:node.id, type:types[node.kind], title:node.title, x:0, y:index * 125,
      config:{cli:node.cli, model:node.model, effort:node.effort, prompt:node.prompt, inputMaterials:node.input, referenceInfo:node.reference, outputName:node.output, source:'review'}})),
    edges:snapshot.edges.map((edge, index) => ({id:`edge-${index}`, from:edge.from, to:edge.to, kind:edge.type === 'return' ? 'return' : 'normal'})),
  };
  const nodes = definition.nodes.map(node => ({
    id:`attempt-${node.id}`, nodeId:node.id, title:node.title, type:node.type, config:node.config, status:'succeeded', attempt:1,
    startedAt:fixedTime, endedAt:fixedTime, input:null, consumed:[], usage:{},
    output:node.type === 'exec' ? '已整理当前范围内的输入资料与结果。' : null,
    artifact:node.type === 'exec' ? {name:node.config.outputName, path:node.config.outputName, createdAt:fixedTime} : null,
  }));
  const current = {id:'gutter-run', projectId, flowId:id, name:task.name, versionId:'v1', versionNo:1, trigger:'manual', status:'succeeded',
    startedAt:fixedTime, endedAt:fixedTime, createdAt:fixedTime, completed:nodes.length, total:nodes.length, definition, nodes, history:[], events:[], edges:{}};
  return {flows:[flow], runs:[current], capturedAt:fixedTime};
}

async function check(name, page, verify) {
  try {
    const detail = await verify();
    rows.push({name, status:'passed', detail});
    console.log(`通过 ${name}`);
  } catch (error) {
    rows.push({name, status:'failed', error:String(error)});
    console.error(`失败 ${name} ${error}`);
    await capture(page, `${name}-failed`).catch(() => undefined);
  }
}

async function capture(page, name, locator) {
  const box = locator ? await locator.boundingBox() : null;
  const data = await page.screenshot({path:join(output, `${name}.png`), ...(box ? {clip:box} : {})});
  screenshots.push({name, sha256:hash(data), clip:box});
  return data;
}

const graph = '.orch-flow-scroll', popover = '.cr143-run-popover', popBody = `${popover} .cr143-run-popover-body`;
const stream = '.cr143-archive-stream', node = '[data-node-id=work]', sessionButton = `${popover} .cr143-run-popover-foot button.primary`;
const rect = (page, selector) => page.locator(selector).evaluate(element => {
  const box = element.getBoundingClientRect(), css = getComputedStyle(element);
  return {x:box.x, y:box.y, width:box.width, height:box.height, clientWidth:element.clientWidth, clientHeight:element.clientHeight,
    scrollWidth:element.scrollWidth, scrollHeight:element.scrollHeight, left:element.scrollLeft, top:element.scrollTop,
    active:element.classList.contains('scrollbar-active'), scale:element.dataset.scale,
    overflowY:css.overflowY, gutter:box.width - element.clientWidth - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth)};
});
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1.1, `${label} ${actual} vs ${expected}`);
const assertGutter = (box, label) => {
  assert.ok(box.scrollHeight > box.clientHeight, `${label} fixture without vertical overflow`);
  near(box.gutter, 10, `${label} gutter`);
};
const details = async page => Object.fromEntries(await Promise.all([graph, node, popover].map(async name => [name, await rect(page, name)])));

async function activate(page, selector, dx, dy) {
  const area = page.locator(selector);
  await area.hover({position:{x:8,y:12}});
  const before = await rect(page, selector);
  await page.mouse.wheel(dx, dy);
  await page.waitForFunction(({selector, top, left}) => {
    const element = document.querySelector(selector);
    return element?.classList.contains('scrollbar-active') && (element.scrollTop !== top || element.scrollLeft !== left);
  }, {selector, top:before.top, left:before.left});
}

async function dynamic(page, selector, name, dx, dy, parentSelector) {
  const area = page.locator(selector);
  await page.waitForFunction(value => !document.querySelector(value)?.classList.contains('scrollbar-active'), selector);
  const sample = {initial:await rect(page, selector)};
  await capture(page, `${name}-initial`, area);
  await area.hover({position:{x:8,y:12}});
  sample.hover = await rect(page, selector);
  assert.equal(sample.hover.active,false);
  await capture(page, `${name}-hover`, area);
  await activate(page, selector, dx, dy);
  sample.active = await rect(page, selector);
  assert.ok(sample.active.top !== sample.initial.top || sample.active.left !== sample.initial.left);
  if (parentSelector) assert.equal((await rect(page, parentSelector)).active,false,`${name} 未滚动的画布应保持隐藏`);
  await capture(page, `${name}-active`, area);
  await activate(page, selector, dx, dy);
  sample.continuous = await rect(page, selector);
  assert.ok(sample.continuous.top !== sample.active.top || sample.continuous.left !== sample.active.left);
  await capture(page, `${name}-continuous`, area);
  await page.waitForTimeout(790);
  sample.stopped = await rect(page, selector);
  const stopped = await capture(page, `${name}-stopped`, area);
  assert.equal(sample.stopped.active,false);
  assert.equal(sample.stopped.top,sample.continuous.top);
  assert.equal(sample.stopped.left,sample.continuous.left);
  for (const [label, value] of Object.entries(sample)) {
    assertGutter(value, `${name} ${label}`);
    assert.equal(value.clientWidth,sample.initial.clientWidth);
    near(value.width,sample.initial.width, `${name} ${label} outer width`);
  }
  assert.ok(stopped.byteLength > 0);
  return sample;
}

async function openSoftware(page, theme, flags = 'long=1&longtool=1') {
  await page.goto(`${origin}/fixture.html?scene=success&theme=${theme}&${flags}`, {waitUntil:'domcontentloaded'});
  await page.locator(node).waitFor();
}

let browser;
let version;
try {
  const executablePath = process.env.CR143_CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  browser = await chromium.launch({executablePath, headless:true, ignoreDefaultArgs:['--hide-scrollbars'], args});
  version = browser.version();
  const context = await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1, locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await context.route('**/*', route => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(fixedTime);
  await page.goto(`${origin}${designPath}?scene=run&fresh=1`, {waitUntil:'domcontentloaded'});
  await page.waitForFunction(() => window.CR143?.getState().tasks.length);
  const data = fixture(await page.evaluate(() => window.CR143.getState().tasks[0]));
  await page.addInitScript(value => { window.__CR143_FIXTURE__ = value; }, data);

  for (const theme of ['light','dark']) {
    await check(`${theme}-session-dual-return-and-width`, page, async () => {
      await openSoftware(page, theme);
      await page.getByRole('button',{name:'缩小画布'}).click();
      await page.locator(`${graph}[data-scale="90"]`).waitFor();
      await page.locator(node).click();
      await page.locator(popBody).waitFor();
      await page.locator(graph).evaluate(element => {element.scrollLeft = 157; element.scrollTop = 130;});
      await page.waitForFunction(selector => document.querySelector(selector)?.scrollTop > 0,graph);
      await page.locator(sessionButton).waitFor();
      const initial = await details(page);
      const popInitial = await rect(page,popBody);
      const response = {initial,popInitial,returns:[]};
      // 先走真实返回路径，再统一断言，保留修前实际观测。
      for (const action of ['button','browser']) {
        await page.locator(sessionButton).click();
        await page.locator(stream).waitFor();
        const visible = await rect(page,stream);
        const bubble = await rect(page,`${stream} .chat-bubble-user`);
        assert.equal(await page.locator(graph).isVisible(),false);
        const frozen = await page.evaluate(() => history.state.cr143NodeSession.viewport);
        if (action === 'button') await page.locator('.cr143-session-head button').click();
        else await page.evaluate(() => history.back());
        await page.locator(popover).waitFor();
        await page.waitForFunction(selector => document.activeElement === document.querySelector(`${selector} [aria-label="关闭节点信息"]`),popover);
        const after = await details(page);
        response.returns.push({action,visible,bubble,frozen,after});
        await capture(page,`${theme}-return-${action}`);
      }
      await writeFile(join(output,`${theme}-viewport.json`),JSON.stringify(response,null,2)+'\n');
      assertGutter(initial[graph],`${theme} graph`);
      if (popInitial.scrollHeight > popInitial.clientHeight) assertGutter(popInitial,`${theme} popover`);
      for (const row of response.returns) {
        assertGutter(row.visible,`${theme} archive`);
        near(row.bubble.width,348,`${theme} archive prompt width`);
        assert.equal(row.after[graph].clientWidth,initial[graph].clientWidth);
        assert.equal(row.frozen.viewportWidth,initial[graph].clientWidth);
        assert.equal(row.after[graph].scale,'90');
        assert.ok(row.frozen.left > 0 && row.frozen.top > 0);
        for (const key of ['width','height','top','left']) near(row.after[graph][key],initial[graph][key],`${theme} ${row.action} graph ${key}`);
        for (const selector of [node,popover]) for (const key of ['x','y','width','height']) near(row.after[selector][key],initial[selector][key],`${theme} ${row.action} ${selector} ${key}`);
      }
      return response;
    });
  }

  if (phase === 'after') {
    for (const theme of ['light','dark']) {
      await check(`${theme}-dynamic-graph-popover-archive`,page,async () => {
        await openSoftware(page,theme);
        const graphFrames = await dynamic(page,graph,`${theme}-graph`,10,35);
        await page.locator(node).click();
        await page.locator(popBody).waitFor();
        const popFrames = await dynamic(page,popBody,`${theme}-popover`,0,23,graph);
        await page.locator(sessionButton).click();
        await page.locator(stream).waitFor();
        const archiveFrames = await dynamic(page,stream,`${theme}-archive`,0,36);
        const nested = page.locator(`${stream} .cr143-archive-tool details`).first();
        await nested.locator('summary').click();
        const nestedResult = `${stream} .cr143-archive-tool details pre[aria-label="实际工具结果"]`;
        const pre = nested.locator('pre[aria-label="实际工具结果"]');
        await pre.waitFor();
        await pre.scrollIntoViewIfNeeded();
        // 展开和定位本身可造成合法外层滚动，待其实际停止再单独移动日志。
        await page.waitForTimeout(790);
        await page.waitForFunction(selector => !document.querySelector(selector)?.classList.contains('scrollbar-active'),stream);
        const nestedMeasure = await pre.evaluate(element => ({max:element.scrollHeight - element.clientHeight, top:element.scrollTop}));
        assert.ok(nestedMeasure.max > 0);
        const parentBefore = await rect(page,stream);
        await pre.evaluate(element => element.scrollBy(0,38));
        await page.waitForFunction(selector => document.querySelector(selector)?.classList.contains('scrollbar-active'),nestedResult);
        assert.ok(await pre.evaluate(element => element.scrollTop > 0));
        const parentAfter = await rect(page,stream);
        assert.equal(parentAfter.top,parentBefore.top,`${theme} 嵌套日志不滚动会话正文`);
        assert.equal(parentAfter.left,parentBefore.left,`${theme} 嵌套日志不横移会话正文`);
        assert.equal(parentAfter.active,false,`${theme} 嵌套日志不唤醒会话正文轨道`);
        await capture(page,`${theme}-nested-active`,page.locator(stream));
        return {graphFrames,popFrames,archiveFrames,nestedMeasure};
      });
    }
    await check('desktop-return-and-empty-gutter',page,async () => {
      await page.setViewportSize({width:1440,height:900});
      await openSoftware(page,'light','messages=final');
      await page.locator(node).click();
      const before = await details(page);
      await page.locator(sessionButton).click();
      await page.locator(stream).waitFor();
      const short = await rect(page,stream);
      assert.equal(short.scrollHeight,short.clientHeight);
      near(short.gutter,0,'短会话无额外占位');
      await page.locator('.cr143-session-head button').click();
      await page.locator(popover).waitFor();
      const after = await details(page);
      near(after[graph].clientWidth,before[graph].clientWidth,'桌面可用宽度');
      near(after[node].x,before[node].x,'桌面节点 x');
      await page.getByRole('button',{name:'关闭节点信息'}).click();
      await page.locator('[data-node-id=start]').click();
      await page.locator(popBody).waitFor();
      const shortPopover = await rect(page,popBody);
      assert.equal(shortPopover.scrollHeight,shortPopover.clientHeight);
      near(shortPopover.gutter,0,'短浮层无额外占位');
      return {before,after,short,shortPopover};
    });
  }
} catch (error) {
  errors.push(String(error));
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}

const sourceStable = JSON.stringify(await fingerprint()) === JSON.stringify(source);
const results = {phase,mode,version,args,projectId,featureId:'FEAT-031',designVersion:increment.version,parentDesign:parent.version,
  fixture:'有效设计数据、可信主运行组件、合成Tauri IPC和归档消息',sourceStable,source,rows,errors,screenshots};
await writeFile(join(output,'results.json'),JSON.stringify(results,null,2)+'\n');
console.log(JSON.stringify({phase,mode,passed:rows.filter(row => row.status === 'passed').length,total:rows.length,errors,sourceStable}));
process.exitCode = errors.length || !sourceStable || rows.some(row => row.status === 'failed') ? 1 : 0;
