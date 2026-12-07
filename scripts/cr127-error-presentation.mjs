// CR-127：最终失败状态条的字段解析、脱敏、摘要与静态结构回归。
// 使用真实 chatErrors + MessageList 源码静态渲染；展开交互由浏览器挂载页验证。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');

const load = (file, deps = {}) => {
  const source = readFileSync(file, 'utf8');
  const out = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const diags = (out.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error);
  assert.deepEqual(diags.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [], `${file} 转译无错误`);
  const exports = {};
  vm.runInNewContext(out.outputText, { exports, require: id => deps[id] ?? require(id), console }, { filename: file + '.cjs' });
  return exports;
};

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const chatErrors = load('src/modules/chat/chatErrors.ts');

const stubs = {
  '@/components/icons': { Icon: (p) => React.createElement('i', { className: p?.className }) },
  '@/components/ui': {
    renderMarkdown: (text) => React.createElement('div', { className: 'md' }, text),
    useToast: () => () => {},
  },
  '@tauri-apps/api/core': { convertFileSrc: (p) => p },
  '@/modules/locate': { requestLocate: () => {} },
  './ThinkingIndicator': { ThinkingIndicator: () => null },
  './sessionRuntime': { toolDisplayName: (n) => n },
  './AttachmentImages': { AttachmentImages: () => null, ImageGallery: () => null },
  './imageSource': { decodeImgSrc: (p) => p, imgFallbackPath: (p) => p, resolveImgPath: (p) => p },
  './messagePresentation': {
    changedInputPaths: () => [], classifyTool: () => 'other', formatMessageDuration: () => '',
    presentAgent: () => ({ type: 'general', status: '' }), presentToolInput: () => ({}),
    summarizeTools: () => [], toolFailed: () => false, workDurationMs: () => null,
  },
  './TurnNavigator': { TurnNavigator: () => null },
  './message-zcode.css': {},
  './chatErrors': chatErrors,
};

const { MessageList, mkMsg } = load('src/modules/chat/MessageList.tsx', stubs);
const checks = [];
const check = (name, fn) => { fn(); checks.push(name); };
const render = (msgs) => renderToStaticMarkup(React.createElement(MessageList, { msgs }));

check('摘要中的重试引导改为重新发送，自动重试不被误改', () => {
  const view = chatErrors.presentTerminalError({ content: '模型服务暂时限流，请稍后重试。' });
  assert.equal(view.summary, '模型服务暂时限流，请稍后重新发送。');
  const detail = chatErrors.presentTerminalError({
    content: '请求失败',
    errorDetail: '正在自动重试 2/5 后仍未完成',
  });
  assert.match(detail.detail, /自动重试/);
});

check('从真实错误文本提取 HTTP、类型、路径与 request id', () => {
  const view = chatErrors.presentTerminalError({
    content: '模型服务拒绝了本次请求，请检查模型配置后重新发送。',
    errorDetail: [
      'HTTP 403 permission_error',
      'url: https://user:pass@api.example.test/v1/chat/completions?token=sk-test123456',
      'request id: req_demo_7f3a',
    ].join('\n'),
  });
  assert.equal(view.http, '403');
  assert.equal(view.errorType, 'permission_error');
  assert.equal(view.requestPath, '/v1/chat/completions');
  assert.equal(view.requestId, 'req_demo_7f3a');
});

check('缺失技术字段时不造数，详情回退原始摘要', () => {
  const view = chatErrors.presentTerminalError({ content: 'CLI 本次执行失败，已产生的内容仍会保留。' });
  assert.equal(view.http, null);
  assert.equal(view.errorType, null);
  assert.equal(view.requestPath, null);
  assert.equal(view.requestId, null);
  assert.equal(view.detail, 'CLI 本次执行失败，已产生的内容仍会保留。');
});

check('详情与摘要中的凭据均被脱敏', () => {
  const view = chatErrors.presentTerminalError({
    content: '请求失败',
    errorDetail: 'Authorization: Bearer sk-live-secret123456\napi_key="sk-abc123456789"\nrequest id: req_safe',
  });
  assert.match(view.detail, /\[已隐藏\]/);
  assert.doesNotMatch(view.detail, /live-secret|abc123456789/);
  assert.match(view.detail, /req_safe/);
});

check('停止消息使用停止标题，不冒充请求失败', () => {
  const view = chatErrors.presentTerminalError({ content: '已停止本次生成' });
  assert.equal(view.title, '已停止生成');
  assert.equal(view.summary, '本次生成已停止。');
});

check('终态错误渲染中性状态条、> 详情按钮与 aria 状态，且无重试入口', () => {
  const html = render([
    mkMsg({
      id: 'e1',
      role: 'error',
      content: '模型服务拒绝了本次请求，请检查模型配置后重试。',
      errorDetail: 'HTTP 403 permission_error\nurl: https://api.example.test/v1/chat/completions\nrequest id: req_demo_7f3a',
      isError: true,
    }),
  ]);
  assert.match(html, /chat-error-strip/);
  assert.match(html, /role="alert"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls="[^"]+"/);
  assert.match(html, /aria-label="查看错误详情"/);
  assert.match(html, /&gt;/);
  assert.match(html, /hidden=""/);
  assert.match(html, /HTTP/);
  assert.match(html, /permission_error/);
  assert.match(html, /req_demo_7f3a/);
  assert.doesNotMatch(html, /chat-card error/);
  assert.doesNotMatch(html, /重试/);
  assert.doesNotMatch(html, /刷新/);
});

console.log(`CR-127 定向回归：${checks.length}/${checks.length} 通过`);
for (const c of checks) console.log(' -', c);
