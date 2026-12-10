// CR-148 / FEAT-010: actual ModelPicker JSX and selector-CSS regression checks.
// Node projection only: overlay/store/resize/icons/hooks are isolated, no IPC or browser.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import postcss from 'postcss';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const files = ['src/modules/chat/ModelPicker.tsx', 'src/modules/chat/model-picker.css', 'src/modules/chat/composer-hat.css', 'src/modules/chat/composer-reference.css'];
const sources = Object.fromEntries(await Promise.all(files.map(async p => [p, await readFile(resolve(root, p), 'utf8')])));
const result = { feature: 'FEAT-010', change: 'CR-148', at: new Date().toISOString(), scope: 'Node JSX/DOM projection and CSS contracts; NOT software visual/dynamic acceptance', hashes: Object.fromEntries(files.map(p => [p, createHash('sha256').update(sources[p]).digest('hex')])), checks: [] };
let width = 1280, activeOverlay = null;
const calls = [];
const overlay = { scopeId: 'cr148-test', get activeOverlay() { return activeOverlay; }, registerTrigger() {}, toggle: (...args) => calls.push(['toggle', ...args]), close: (...args) => calls.push(['close', ...args]) };
const hooks = { ...React, useRef: value => ({ current: value }), useState: value => [typeof value === 'function' ? value() : value, () => {}], useMemo: fn => fn(), useEffect() {}, useLayoutEffect() {} };
const stubs = {
  react: hooks,
  '@/components/icons': { Icon: ({ name, size }) => React.createElement('svg', { 'data-icon': name, width: size, 'aria-hidden': true }), CliLogo: ({ id, size }) => React.createElement('svg', { 'data-cli-logo': id, width: size, 'aria-hidden': true }) },
  '@/store/app': { useApp: () => ({ setSettingsOpen: () => {} }) },
  '@/components/pane-resize': { usePaneWidth: () => ({ paneProps: { className: '' }, style: {}, scope: 'cr148-test', pane: 'providers' }), ResizeHandle: () => null },
  './overlay': { useChatOverlay: () => overlay, ChatConfigPopup: ({ children, label }) => React.createElement('section', { 'aria-label': label }, children) },
};
function load(path) {
  const source = sources[path];
  const compiled = ts.transpileModule(source, { fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true });
  assert.equal(compiled.diagnostics?.length ?? 0, 0, `${path}: transpile diagnostics`);
  const module = { exports: {} };
  const localRequire = id => id.endsWith('.css') ? {} : stubs[id] ?? require(id);
  vm.runInNewContext('(function(require,module,exports,window){' + compiled.outputText + '\n})', {}, { filename: path })(localRequire, module, module.exports, { matchMedia: () => ({ matches: width <= 720 }) });
  return module.exports;
}
for (const [id, path] of [['@/modules/settings/cliCapabilities', 'src/modules/settings/cliCapabilities.ts'], ['@/modules/settings/modelCapacity', 'src/modules/settings/modelCapacity.ts']]) {
  sources[path] = await readFile(resolve(root, path), 'utf8');
  stubs[id] = load(path);
}
const { ModelPicker } = load(files[0]);
const model = { providerId: 'fixture', providerName: '合成供应商', modelId: 'fixture-model', modelRowId: 'fixture-row', displayName: '合成模型', protocol: 'openai', efforts: { off: null, high: 'high' }, defaultEffort: 'high', contextWindow: 128000, vision: false };
const base = { cliId: 'codex', providerId: 'fixture', modelId: 'fixture-model', effort: 'high', permissionId: 'auto', cliCandidates: ['codex', 'claude', 'grok'].map(id => ({ id, version: `${id}-test-version` })), models: [model], onChange: patch => calls.push(['change', patch]), onRuntimeChange: target => calls.push(['runtime', target]), onPlatformPermissionChange: id => calls.push(['platform-permission', id]), sendControl: React.createElement('button', { 'aria-label': '发送' }) };
function nodes(tree) { if (!React.isValidElement(tree)) return []; return [tree, ...React.Children.toArray(tree.props.children).flatMap(nodes)]; }
function render(patch = {}) { const tree = ModelPicker({ ...base, ...patch }); return { tree, nodes: nodes(tree), html: renderToStaticMarkup(tree) }; }
function trigger(view, name) { return view.nodes.find(n => n.props['data-chat-overlay-trigger'] === name); }
function check(name, fn) { fn(); result.checks.push({ name, status: 'passed' }); }
try {
  for (const theme of ['light', 'dark']) for (width of [1280, 390]) for (const runner of ['platform', 'codex', 'claude', 'grok']) {
    check(`${theme}/${width}/${runner}: Logo-only DOM, permission caption, accessible labels`, () => {
      const platform = runner === 'platform';
      const view = render({ runner: platform ? 'platform' : 'cli', cliId: platform ? null : runner, models: [{ ...model, protocol: runner === 'claude' ? 'anthropic' : 'openai' }], permissionId: 'full' });
      const cli = trigger(view, 'cli'), perm = trigger(view, 'perm');
      assert.equal(React.Children.count(cli.props.children), 1);
      assert.doesNotMatch(view.html, /chat-runtime-caption/);
      assert.match(cli.props.title, new RegExp(platform ? '栖造 NestCraft' : runner));
      assert.match(cli.props['aria-label'], new RegExp(platform ? '栖造 NestCraft' : runner));
      assert.match(renderToStaticMarkup(perm), /data-icon="shield"/);
      assert.match(renderToStaticMarkup(perm), new RegExp(`<span class="chat-permission-caption">${platform ? '受限' : '完全访问'}</span>`));
      assert.match(perm.props['aria-label'], new RegExp(platform ? '受限' : '完全访问'));
      assert.equal(trigger(view, 'model').props.disabled, undefined);
    });
  }
  check('locked: all triggers disabled; runtime title still names current CLI', () => {
    for (const runner of ['cli', 'platform']) {
      const view = render({ locked: true, runner });
      for (const name of ['cli', 'perm', 'model']) assert.equal(trigger(view, name).props.disabled, true);
      assert.match(trigger(view, 'cli').props.title, /运行快照已锁定/);
      assert.match(trigger(view, 'cli').props.title, runner === 'cli' ? /codex/ : /栖造 NestCraft/);
    }
  });
  check('stale/unknown: runtime and permission state is preserved, unknown permissions disabled', () => {
    const view = render({ cliId: 'unavailable-cli' });
    assert.match(trigger(view, 'cli').props.className, /stale/);
    assert.match(trigger(view, 'cli').props.title, /unavailable-cli（已失效）/);
    assert.equal(trigger(view, 'perm').props.disabled, true);
    assert.match(renderToStaticMarkup(trigger(view, 'perm')), /请选择权限/);
    assert.match(trigger(render({ permissionId: 'invalid' }), 'perm').props.className, /stale/);
    assert.match(renderToStaticMarkup(trigger(render({ runner: 'platform', platformPermission: null }), 'perm')), /请选择权限/);
  });
  check('runtime menu: names, versions, selected mark and callbacks unchanged', () => {
    activeOverlay = 'cli';
    const view = render();
    assert.match(view.html, /栖造 NestCraft/);
    for (const sdk of base.cliCandidates) assert.ok(view.html.includes(sdk.version));
    const selected = view.nodes.find(n => n.type === 'button' && n.props['aria-pressed'] === true);
    assert.match(renderToStaticMarkup(selected), /data-icon="check"/);
    const grok = view.nodes.find(n => n.type === 'button' && n.key?.endsWith('grok'));
    grok.props.onClick();
    assert.equal(JSON.stringify(calls.at(-1)), JSON.stringify(['runtime', { runner: 'cli', cliId: 'grok' }]));
    trigger(view, 'cli').props.onClick({ currentTarget: 'fixture-trigger' });
    assert.deepEqual(calls.at(-1), ['toggle', 'cli', 'fixture-trigger']);
    activeOverlay = null;
  });
  check('permission menu: save CLI/platform semantic IDs, not display names', () => {
    activeOverlay = 'perm';
    for (const runner of ['cli', 'platform']) {
      const view = render({ runner });
      view.nodes.find(n => n.type === 'button' && n.key?.endsWith('full')).props.onClick();
      assert.equal(JSON.stringify(calls.at(-2)), JSON.stringify(runner === 'cli' ? ['change', { permissionId: 'full' }] : ['platform-permission', 'full']));
    }
    activeOverlay = null;
  });
  check('invalid model/effort: send remains disabled, no silent model replacement', () => {
    for (const patch of [{ models: [] }, { effort: 'stale' }, { models: [{ ...model, efforts: { high: '' } }] }]) {
      const view = render(patch);
      assert.equal(view.nodes.find(n => n.props['aria-label'] === '发送').props.disabled, true);
      assert.match(trigger(view, 'model').props.className, /stale/);
    }
    assert.match(trigger(render(), 'model').props['aria-label'], /合成模型 High/);
  });
  check('CSS: unconditioned 28px runtime, auto-width permission, 5px gap and always-visible caption', () => {
    const ast = postcss.parse(sources[files[1]]);
    const rule = ending => ast.nodes.find(n => n.type === 'rule' && n.selector.endsWith(ending));
    const cli = rule('.cli[data-chat-overlay-trigger="cli"]'), perm = rule('.perm[data-chat-overlay-trigger="perm"]'), caption = rule('.chat-permission-caption');
    const decls = r => Object.fromEntries(r.nodes.map(d => [d.prop, d.value]));
    assert.equal(decls(cli).width, '28px'); assert.equal(decls(cli).flex, '0 0 28px');
    assert.equal(decls(perm).width, 'auto'); assert.equal(decls(perm).gap, '5px'); assert.equal(decls(perm).flex, '0 0 auto');
    assert.equal(decls(caption).display, 'inline'); assert.equal(decls(caption)['white-space'], 'nowrap');
    const specificity = selector => (selector.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).length;
    assert.ok(specificity(perm.selector) > specificity('.chat-composer-wrap .chat-composer.chat-composer-workspace .chat-ctl-chip.perm:not(.stale)'));
    assert.ok(specificity(caption.selector) > specificity('.chat-composer-workspace .perm:not(.stale) .chat-permission-caption'));
    for (const r of [cli, perm, caption]) assert.equal(r.nodes.some(d => /overflow|scrollbar|height|color/.test(d.prop)), false);
  });
  result.status = 'passed';
} catch (error) { result.status = 'failed'; result.error = error.stack; process.exitCode = 1; }
const output = resolve(root, 'docs/Test/cr148/feat010-selector-node.json');
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
