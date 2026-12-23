// CR-170 正式软件真实组件、Java 注解/工具类跳转与插件显式配置验证：
// 1) Java 语法索引与偏移对齐：@Annotation 点在 @ 符号上精准对齐、深层 (>12 层) Maven 多模块包路径 import 注解与工具类精准跳转、ToolUtils.format() 限定调用不被同文件同名方法截胡；
// 2) Java 插件安装后「待配置」(needs_config) 严格不默认使用 ~/.m2：编码区底部状态条展示琥珀色待配置提示 + 「配置插件」主按钮，点击第三方注解清晰提示待配置而非误报未安装；
// 3) 设置 → 插件：可配置插件卡片展示「配置参数 / 配置」按钮，详情抽屉「插件参数配置」初始不暗填默认路径，校验拦截低版本 JDK 8，保存自定义 JDK 21 + 非 .m2 Maven 仓库后即时切换已就绪；
// 4) 配置生效后 Ctrl+左键 点击第三方注解 (@Slf4j，点在 @ 上) 与工具类 (StrUtil.isBlank) 精准跳入自定义仓库 JAR 反编译只读页签，项目内 Windows 单斜杠 file:/ 路径不重复开页签；
// 5) 浅色/深色/窄屏成对截图 + UI-SCROLL-001 (700ms) 动态滚动显隐校验。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'file:///C:/Users/gaohu/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const root = process.cwd();
const outDir = path.resolve('docs/tmp/cr170-software-build');
const shotDir = path.resolve('docs/Test/screenshots/cr170-software');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(shotDir, { recursive: true });

const checks = [];
const errors = [];
const check = (name, ok) => {
  if (!ok) throw new Error('FAIL: ' + name);
  checks.push(name);
};

const harness = `
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { setupInvoke } from '@/api';
import { ToastProvider } from '@/components/ui';
import { CodeArea } from '@/modules/editor/index.tsx';
import { buildIndexFromTexts } from '@/modules/editor/navigation/symbols.ts';
import { adjustNavOffsetForAnnotation, lspPositionOfOffset } from '@/modules/editor/navigation/lspClient.ts';
import { SettingsCenter } from '@/modules/settings/index.tsx';
import '@/theme/tokens.css';
import '@/theme/base.css';
import '@/theme/cr051.css';
import '@/theme/cr051-v6.css';
import '@/modules/settings/settings.css';
import '@/modules/settings/cr085-abilities.css';
import '@/modules/settings/cr118-routing.css';
import '@/modules/settings/cr168-unified.css';
import '@/components/pane-resize.css';
import { installScrollbarReveal } from '@/components/scrollbar.ts';

setupInvoke();
installScrollbarReveal();

window.__cr170Core = { buildIndexFromTexts, adjustNavOffsetForAnnotation, lspPositionOfOffset };

function Harness() {
  const [settings, setSettings] = useState({ open: false, tab: 'plugins', plugin: null, openConfig: false });
  useEffect(() => {
    const onOpen = (e) => {
      const d = e.detail || {};
      setSettings({ open: true, tab: d.tab || 'plugins', plugin: d.plugin || null, openConfig: Boolean(d.openConfig) });
    };
    window.addEventListener('app:open-settings', onOpen);
    return () => window.removeEventListener('app:open-settings', onOpen);
  }, []);
  window.__openPlugins = (plugin = null, openConfig = false) => setSettings({ open: true, tab: 'plugins', plugin, openConfig });
  window.__closeSettings = () => setSettings((s) => ({ ...s, open: false }));
  return (
    <ToastProvider>
      <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <CodeArea rootUri="D:/java-enterprise" projectId="proj-java" visible={true} />
        {settings.open && (
          <SettingsCenter
            initialTab={settings.tab}
            initialPlugin={settings.plugin}
            initialOpenConfig={settings.openConfig}
            onOpenTab={(tab) => setSettings((s) => ({ ...s, tab }))}
            onClose={() => setSettings((s) => ({ ...s, open: false }))}
          />
        )}
      </div>
    </ToastProvider>
  );
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
fs.writeFileSync(path.join(outDir, 'harness.tsx'), harness, 'utf8');

const tauriStubs = {
  '@tauri-apps/api/core': `export async function invoke(cmd, args){ return window.__cr170IPC(cmd, args); }`,
  '@tauri-apps/api/event': `export async function listen(name, cb){ return window.__cr170Listen(name, cb); }`,
  '@tauri-apps/api/app': `export async function getVersion(){ return '0.0.13'; }`,
};

const stubPlugin = {
  name: 'cr170-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\/api\/(core|event|app)$/ }, args => ({ path: args.path, namespace: 'cr170-tauri' }));
    build.onLoad({ filter: /.*/, namespace: 'cr170-tauri' }, args => ({ contents: tauriStubs[args.path], loader: 'js', resolveDir: root }));
    build.onResolve({ filter: /^\.\/Settings(General|Models|ModelRouting|ModelProbe|Sdk|Skill|Mcp|Tool|Search)$/ }, args => ({ path: args.path, namespace: 'cr170-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'cr170-stub' }, args => ({ contents: `export function ${args.path.slice(2)}(){ return null; }`, loader: 'js' }));
  },
};

await esbuild.build({
  entryPoints: [path.join(outDir, 'harness.tsx')],
  bundle: true,
  outdir: outDir,
  format: 'esm',
  jsx: 'automatic',
  loader: { '.css': 'css', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
  assetNames: '[name]',
  plugins: [stubPlugin],
  define: { 'process.env.NODE_ENV': '"development"' },
});

fs.writeFileSync(
  path.join(outDir, 'index.html'),
  '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><title>CR-170 software verify</title><link rel="stylesheet" href="harness.css"></head><body><div id="root"></div><script type="module" src="harness.js"></script></body></html>',
  'utf8',
);
fs.mkdirSync(path.join(outDir, 'ui'), { recursive: true });
fs.copyFileSync(path.resolve('public/ui/icon-sprite.svg'), path.join(outDir, 'ui/icon-sprite.svg'));

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  let filePath = path.join(outDir, rel);
  if (!fs.existsSync(filePath)) filePath = path.join(root, 'public', rel);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else if (rel === 'favicon.ico') {
    res.writeHead(204);
    res.end();
  } else {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

const edgePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
assert.ok(edgePath, 'Edge executable required');

const browser = await chromium.launch({ executablePath: edgePath, headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', msg => { if (msg.type() === 'error') errors.push('console: ' + msg.text()); });

await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = { mock: true };
  window.__cr170Listeners = {};
  window.__cr170Listen = async (name, cb) => {
    (window.__cr170Listeners[name] ||= []).push(cb);
    return () => {};
  };

  const javaControllerSrc = [
    'package com.acme.order;',
    'import lombok.extern.slf4j.Slf4j;',
    'import cn.hutool.core.util.StrUtil;',
    'import com.acme.common.anno.AuditLog;',
    'import com.acme.common.util.MoneyUtils;',
    '',
    '@Slf4j',
    'public class OrderController {',
    '  @AuditLog("create")',
    '  public String create(String raw) {',
    '    if (StrUtil.isBlank(raw)) return MoneyUtils.formatCent(0L);',
    '    return formatCent(100L);',
    '  }',
    '  private String formatCent(long v) { return String.valueOf(v); }',
    '}',
  ].join('\n');

  const auditLogSrc = [
    'package com.acme.common.anno;',
    'import java.lang.annotation.*;',
    '@Retention(RetentionPolicy.RUNTIME)',
    'public @interface AuditLog {',
    '  String value() default "";',
    '}',
  ].join('\n');

  const moneyUtilsSrc = [
    'package com.acme.common.util;',
    'public final class MoneyUtils {',
    '  private MoneyUtils() {}',
    '  public static String formatCent(long cent) {',
    '    return String.format("%.2f", cent / 100.0);',
    '  }',
    '}',
  ].join('\n');

  const slf4jDecompiled = [
    '// Fernflower 反编译只读 · D:/custom_mvn_repo/org/projectlombok/lombok/1.18.34/lombok-1.18.34.jar',
    'package lombok.extern.slf4j;',
    'import java.lang.annotation.*;',
    '@Retention(RetentionPolicy.SOURCE)',
    '@Target({ElementType.TYPE})',
    'public @interface Slf4j {',
    '  String topic() default "";',
    '}',
  ].join('\n');

  const strUtilDecompiled = [
    '// JAR 源码只读 · D:/custom_mvn_repo/cn/hutool/hutool-core/5.8.28/hutool-core-5.8.28-sources.jar',
    'package cn.hutool.core.util;',
    'public class StrUtil {',
    '  public static boolean isBlank(CharSequence str) {',
    '    return str == null || str.length() == 0;',
    '  }',
    '}',
  ].join('\n');

  const JAVA_FIELDS = [
    { key: 'jdkHome', label: 'JDK 主目录（JDK 17+，驱动分析引擎与标准库源码）', kind: 'directory', required: true, placeholder: '例如 D:\\Java\\jdk-21', help: '需 JDK 17+ 驱动静态分析引擎；绝不编译运行用户项目。' },
    { key: 'mavenLocalRepo', label: 'Maven 本地仓库目录（自定义 jar 缓存位置）', kind: 'directory', required: false, placeholder: '例如 D:\\maven\\repository', help: '第三方注解与工具类 JAR 所在目录，不默认使用 ~/.m2。' },
    { key: 'mavenSettingsPath', label: 'Maven settings.xml 配置文件路径', kind: 'file', required: false, placeholder: '例如 D:\\apache-maven\\conf\\settings.xml', help: '指定自定义 settings.xml 配置文件。' },
    { key: 'mavenHome', label: 'Maven 安装主目录（可选）', kind: 'directory', required: false, placeholder: '例如 D:\\apache-maven-3.9.9', help: '可选指定 MAVEN_HOME。' },
    { key: 'gradleUserHome', label: 'Gradle 本地缓存目录（Gradle 项目可选）', kind: 'directory', required: false, placeholder: '例如 D:\\gradle\\caches-home', help: '自定义 Gradle 缓存路径。' },
    { key: 'jvmMaxHeapMb', label: '分析进程最大内存 (MB，可选)', kind: 'number', required: false, placeholder: '例如 1536', help: '范围 512 ~ 8192 MB。' },
  ];

  window.__javaConfig = {
    configured: false,
    valid: false,
    values: {},
    errors: {},
    warnings: ['当前尚未配置 JDK 与 Maven 仓库路径；为避免误用默认 ~/.m2 导致找不到依赖注解与工具类，请完成配置后保存。'],
    summary: '待配置：请指定 JDK 17+ 与 Maven 本地仓库 / settings.xml（不使用默认 .m2）',
    resolvedMavenRepo: null,
    detectedJdkVersion: null,
  };

  window.__lspPlugins = {
    'lsp-java': {
      id: 'lsp-java',
      installed: true,
      managed: true,
      phase: 'needs_config',
      version: '1.43.0',
      dir: 'D:/data/plugins/lsp/lsp-java',
      envSummary: '待配置：请指定 JDK 17+ 与 Maven 本地仓库 / settings.xml（不使用默认 .m2）',
      error: '',
      configurable: true,
      requiresConfig: true,
      configured: false,
      configValid: false,
      configSummary: '待配置：请指定 JDK 17+ 与 Maven 本地仓库 / settings.xml（不使用默认 .m2）',
    },
    'lsp-dotnet': { id: 'lsp-dotnet', installed: true, managed: true, phase: 'ready', version: '0.16.0', dir: 'D:/data/plugins/lsp/lsp-dotnet', envSummary: '已检测到本机 .NET CLI', error: '', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '可选配置 .NET SDK 与自定义 NuGet 包缓存目录' },
    'lsp-web-ts': { id: 'lsp-web-ts', installed: true, managed: true, phase: 'ready', version: '0.2.9', dir: 'D:/data/plugins/lsp/lsp-web-ts', envSummary: '复用软件私有 Node 运行时', error: '', configurable: false, requiresConfig: false, configured: true, configValid: true, configSummary: '' },
    'lsp-python': { id: 'lsp-python', installed: false, managed: true, phase: 'missing', version: '1.23.1', dir: 'D:/data/plugins/lsp/lsp-python', envSummary: '复用软件私有 Node 运行时', error: '', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '可选指定外部虚拟环境或自定义 site-packages 目录' },
    'lsp-web-markup': { id: 'lsp-web-markup', installed: false, managed: true, phase: 'missing', version: '4.10.0', dir: 'D:/data/plugins/lsp/lsp-web-markup', envSummary: '复用软件私有 Node 运行时', error: '', configurable: false, requiresConfig: false, configured: true, configValid: true, configSummary: '' },
    'lsp-clangd': { id: 'lsp-clangd', installed: false, managed: true, phase: 'missing', version: '19.1.6', dir: 'D:/data/plugins/lsp/lsp-clangd', envSummary: '单文件原生 clangd', error: '', configurable: true, requiresConfig: false, configured: false, configValid: true, configSummary: '可选指定 compile_commands.json 目录' },
  };

  const files = {
    '\\\\?\\D:\\java-enterprise\\OrderController.java': javaControllerSrc,
    'D:/java-enterprise/OrderController.java': javaControllerSrc,
    'D:/java-enterprise/common/src/main/java/com/acme/common/anno/AuditLog.java': auditLogSrc,
    'D:/java-enterprise/common/src/main/java/com/acme/common/util/MoneyUtils.java': moneyUtilsSrc,
  };

  window.__cr170IPC = async (cmd, args = {}) => {
    switch (cmd) {
      case 'get_setting': return null;
      case 'get_avatar_style': return 'b';
      case 'get_avatar_image':
      case 'avatar_image_data': return null;
      case 'kb_onlyoffice_state': return { installed: true, running: true, managed: true, phase: 'ready', version: '10.0.0.169', dir: 'D:/data/plugins/onlyoffice' };
      case 'kb_semantic_model_state': return { installed: true, running: true, managed: true, phase: 'ready', version: 'bge-small-zh-v1.5', dir: 'D:/data/semantic-model' };
      case 'lsp_plugins_state': return Object.values(window.__lspPlugins).map(x => ({ ...x }));
      case 'lsp_plugin_state': return { ...window.__lspPlugins[args.pluginId] };
      case 'lsp_plugin_config_get': {
        if (args.pluginId === 'lsp-java') {
          return {
            pluginId: 'lsp-java',
            configurable: true,
            requiresConfig: true,
            configured: window.__javaConfig.configured,
            valid: window.__javaConfig.valid,
            summary: window.__javaConfig.summary,
            warnings: window.__javaConfig.warnings,
            errors: window.__javaConfig.errors,
            fields: JAVA_FIELDS,
            values: { ...window.__javaConfig.values },
            resolvedMavenRepo: window.__javaConfig.resolvedMavenRepo,
            detectedJdkVersion: window.__javaConfig.detectedJdkVersion,
          };
        }
        return { pluginId: args.pluginId, configurable: true, requiresConfig: false, configured: false, valid: true, summary: '', warnings: [], errors: {}, fields: [], values: {} };
      }
      case 'lsp_plugin_config_detect':
        return { jdkHome: 'D:\\Java\\jdk-21.0.4', mavenHome: 'D:\\apache-maven-3.9.9', mavenSettingsPath: 'D:\\apache-maven-3.9.9\\conf\\settings.xml', mavenLocalRepo: 'D:\\custom_mvn_repo', jvmMaxHeapMb: '2048' };
      case 'lsp_plugin_config_save': {
        const vals = args.values || {};
        const errs = {};
        if (!vals.jdkHome) {
          errs.jdkHome = '请指定 JDK 17+ 主目录';
        } else if (vals.jdkHome.includes('jdk1.8') || vals.jdkHome.includes('jdk-8')) {
          errs.jdkHome = '当前所选为 Java 1.8.0_402（主版本 8）；JDT.LS 1.43 静态分析引擎自身运行需要 JDK 17+';
        }
        if (Object.keys(errs).length > 0) {
          const badCfg = {
            pluginId: 'lsp-java', configurable: true, requiresConfig: true, configured: true, valid: false,
            summary: '配置有误（1 项待修正）', warnings: [], errors: errs, fields: JAVA_FIELDS, values: vals,
            resolvedMavenRepo: vals.mavenLocalRepo || null, detectedJdkVersion: 'JDK 1.8.0_402',
          };
          return { saved: false, config: badCfg, plugin: { ...window.__lspPlugins['lsp-java'] } };
        }
        window.__javaConfig = {
          configured: true,
          valid: true,
          values: vals,
          errors: {},
          warnings: [],
          summary: `JDK 21.0.4（含 src.zip 标准库源码） · Maven 仓库：${vals.mavenLocalRepo || 'D:\\custom_mvn_repo'}`,
          resolvedMavenRepo: vals.mavenLocalRepo || 'D:\\custom_mvn_repo',
          detectedJdkVersion: 'JDK 21.0.4（含 src.zip 标准库源码）',
        };
        window.__lspPlugins['lsp-java'] = {
          ...window.__lspPlugins['lsp-java'],
          phase: 'ready',
          configured: true,
          configValid: true,
          configSummary: window.__javaConfig.summary,
          envSummary: window.__javaConfig.summary,
        };
        return {
          saved: true,
          config: {
            pluginId: 'lsp-java', configurable: true, requiresConfig: true, configured: true, valid: true,
            summary: window.__javaConfig.summary, warnings: [], errors: {}, fields: JAVA_FIELDS, values: vals,
            resolvedMavenRepo: window.__javaConfig.resolvedMavenRepo,
            detectedJdkVersion: window.__javaConfig.detectedJdkVersion,
          },
          plugin: { ...window.__lspPlugins['lsp-java'] },
        };
      }
      case 'fs_perf_dir_page': {
        return {
          items: [
            // 模拟 Windows fs::canonicalize 带 \\?\ verbatim 前缀的真实文件树条目！
            { name: 'OrderController.java', path: '\\\\?\\D:\\java-enterprise\\OrderController.java', isDir: false, size: javaControllerSrc.length },
            { name: 'AuditLog.java', path: 'D:/java-enterprise/common/src/main/java/com/acme/common/anno/AuditLog.java', isDir: false, size: auditLogSrc.length },
            { name: 'MoneyUtils.java', path: 'D:/java-enterprise/common/src/main/java/com/acme/common/util/MoneyUtils.java', isDir: false, size: moneyUtilsSrc.length },
          ],
          nextCursor: null,
          directoryRevision: 'rev-1',
          complete: true,
        };
      }
      case 'fs_list_tree':
        return [
          { name: 'OrderController.java', path: '\\\\?\\D:\\java-enterprise\\OrderController.java', isDir: false, size: javaControllerSrc.length },
          { name: 'AuditLog.java', path: 'D:/java-enterprise/common/src/main/java/com/acme/common/anno/AuditLog.java', isDir: false, size: auditLogSrc.length },
          { name: 'MoneyUtils.java', path: 'D:/java-enterprise/common/src/main/java/com/acme/common/util/MoneyUtils.java', isDir: false, size: moneyUtilsSrc.length },
        ];
      case 'fs_read_file':
        return files[args.path] ?? '';
      case 'fs_perf_open_document': {
        const content = files[args.path] ?? '';
        window.__openedDocText = content;
        return { docId: 'doc-1', revision: 'rev-1', sizeBytes: String(content.length), encoding: 'utf-8', initialCursor: '0' };
      }
      case 'fs_perf_read_window': {
        const content = window.__openedDocText ?? '';
        return {
          text: content,
          eof: true,
          nextCursor: null,
          sourceStartByte: '0',
          sourceEndByte: String(content.length),
          canonicalStartByte: '0',
          canonicalEndByte: String(content.length),
          sourceHash: '0'.repeat(64),
        };
      }
      case 'fs_perf_close_document':
      case 'lsp_sync_document':
      case 'lsp_shutdown_root':
        return null;
      case 'lsp_status': {
        const javaPlugin = window.__lspPlugins['lsp-java'];
        return {
          supported: true,
          pluginId: 'lsp-java',
          pluginName: 'Java (JDT.LS)',
          status: javaPlugin.phase === 'needs_config' ? 'needs_config' : 'ready',
          progressMessage: javaPlugin.phase === 'needs_config' ? javaPlugin.configSummary : null,
          progressPercent: null,
          supportsImplementation: true,
          supportsDecompile: true,
        };
      }
      case 'lsp_navigate': {
        const javaPlugin = window.__lspPlugins['lsp-java'];
        if (javaPlugin.phase === 'needs_config') {
          return {
            engineReady: false,
            pluginId: 'lsp-java',
            status: 'needs_config',
            message: 'Java 语言插件尚未配置 JDK 17+ 与 Maven 仓库路径（不使用默认 .m2），请点击「配置」完成设置',
            targets: [],
          };
        }
        // 已完成自定义配置：支持 @Slf4j（line 6，点在 @ 即原 col 0 会被推进到 character >= 1）和 StrUtil.isBlank（line 10）及项目内 OrderController 同路径不重开 Tab
        if (args.line === 6 && args.character >= 1) {
          return {
            engineReady: true,
            pluginId: 'lsp-java',
            status: 'ready',
            message: null,
            targets: [{
              uri: 'jdt://contents/lombok-1.18.34.jar/lombok.extern.slf4j/Slf4j.class',
              path: 'jdt://contents/lombok-1.18.34.jar/lombok.extern.slf4j/Slf4j.class',
              displayPath: 'JAR: lombok-1.18.34.jar › Slf4j.class',
              isExternal: true,
              isDecompiled: true,
              packageLabel: 'JAR: lombok-1.18.34.jar（来自自定义仓库 D:\\custom_mvn_repo）',
              line: 6,
              col: 19,
              name: 'Slf4j',
              kind: 'annotation',
              relation: 'external',
              preview: 'public @interface Slf4j',
            }],
          };
        }
        if (args.line === 10) {
          return {
            engineReady: true,
            pluginId: 'lsp-java',
            status: 'ready',
            message: null,
            targets: [{
              uri: 'jdt://contents/hutool-core-5.8.28.jar/cn.hutool.core.util/StrUtil.class',
              path: 'jdt://contents/hutool-core-5.8.28.jar/cn.hutool.core.util/StrUtil.class',
              displayPath: 'JAR: hutool-core-5.8.28.jar › StrUtil.class',
              isExternal: true,
              isDecompiled: true,
              packageLabel: 'JAR: hutool-core-5.8.28.jar（来自自定义仓库 D:\\custom_mvn_repo）',
              line: 4,
              col: 25,
              name: 'StrUtil.isBlank',
              kind: 'method',
              relation: 'external',
              preview: 'public static boolean isBlank(CharSequence str)',
            }],
          };
        }
        if (args.line === 11) {
          // 模拟 JDT.LS 返回干净路径 D:\java-enterprise\OrderController.java（无 \\?\ 前缀），验证前端复用已打开的 \\?\ Tab 不双开！
          return {
            engineReady: true,
            pluginId: 'lsp-java',
            status: 'ready',
            message: null,
            targets: [{
              uri: 'file:/d:/java-enterprise/OrderController.java',
              path: 'D:\\java-enterprise\\OrderController.java',
              displayPath: 'OrderController.java',
              isExternal: false,
              isDecompiled: false,
              packageLabel: null,
              line: 14,
              col: 18,
              name: 'formatCent',
              kind: 'method',
              relation: null,
              preview: 'private String formatCent(long v)',
            }],
          };
        }
        return { engineReady: true, pluginId: 'lsp-java', status: 'ready', message: null, targets: [] };
      }
      case 'lsp_hover':
        return null;
      case 'lsp_read_readonly_doc': {
        if (String(args.docUri).includes('Slf4j')) {
          return {
            uri: args.docUri,
            displayName: 'Slf4j.class',
            displayPath: 'JAR: lombok-1.18.34.jar › Slf4j.class',
            packageLabel: 'JAR: lombok-1.18.34.jar（自定义仓库 D:\\custom_mvn_repo）',
            languageId: 'java',
            sourceKind: 'decompiled',
            content: slf4jDecompiled,
            readOnly: true,
          };
        }
        return {
          uri: args.docUri,
          displayName: 'StrUtil.class',
          displayPath: 'JAR: hutool-core-5.8.28.jar › StrUtil.class',
          packageLabel: 'JAR: hutool-core-5.8.28.jar（自定义仓库 D:\\custom_mvn_repo）',
          languageId: 'java',
          sourceKind: 'jar-source',
          content: strUtilDecompiled,
          readOnly: true,
        };
      }
      default:
        return null;
    }
  };
});

await page.goto(baseUrl, { waitUntil: 'networkidle' });

// 1. 纯算法核验：@Annotation 偏移推进 + >12 层深层包 import 注解与工具类限定调用解析
const coreResults = await page.evaluate(() => {
  const { buildIndexFromTexts, adjustNavOffsetForAnnotation, lspPositionOfOffset } = window.__cr170Core;
  const sample = 'package demo;\n@AuditLog("x")\nclass A {\n  String format(int x){ return ""; }\n  void run(){ MoneyUtils.format(1); }\n}';
  const atIdx = sample.indexOf('@AuditLog');
  const shifted = adjustNavOffsetForAnnotation(sample, atIdx);
  const pos = lspPositionOfOffset(sample, atIdx);

  // 构造 15 层深度的多模块 Java 仓库
  const deepAnnoPath = 'D:/repo/parent/mod-common/sub-core/src/main/java/com/acme/platform/biz/order/common/security/anno/AuditLog.java';
  const deepUtilPath = 'D:/repo/parent/mod-common/sub-core/src/main/java/com/acme/platform/biz/order/common/util/MoneyUtils.java';
  const callerPath = 'D:/repo/parent/mod-api/src/main/java/com/acme/api/Caller.java';
  const callerText = [
    'package com.acme.api;',
    'import com.acme.platform.biz.order.common.security.anno.AuditLog;',
    'import com.acme.platform.biz.order.common.util.MoneyUtils;',
    '@AuditLog',
    'public class Caller {',
    '  public String format(long x) { return "local"; }',
    '  public String test() { return MoneyUtils.format(99L); }',
    '}',
  ].join('\n');

  const idx = buildIndexFromTexts([
    { path: deepAnnoPath, text: 'package com.acme.platform.biz.order.common.security.anno;\npublic @ interface AuditLog { String value() default ""; }' },
    { path: deepUtilPath, text: 'package com.acme.platform.biz.order.common.util;\npublic final class MoneyUtils {\n  public static String format(long v) { return ""; }\n}' },
    { path: callerPath, text: callerText },
  ]);

  // 点击 @AuditLog 的 '@' 字符本身
  const annoDefs = idx.resolve(callerText, callerPath, callerText.indexOf('@AuditLog'));
  // 点击 MoneyUtils.format(99L) 中的 format（注意当前类 Caller 里也有同名 format 方法，不能被截胡！）
  const callIdx = callerText.indexOf('MoneyUtils.format') + 'MoneyUtils.'.length;
  const utilMethodDefs = idx.resolve(callerText, callerPath, callIdx);

  return {
    shiftedChar: sample[shifted],
    pos,
    annoDefs,
    utilMethodDefs,
  };
});

check('点击 @AuditLog 的 @ 符号自动对齐到标识符首字符 A', coreResults.shiftedChar === 'A' && coreResults.pos.line === 1 && coreResults.pos.character === 1);
check('15 层深层 Java 包 @ interface 注解通过 import 精准解析', coreResults.annoDefs.length === 1 && coreResults.annoDefs[0].kind === 'annotation' && coreResults.annoDefs[0].path.endsWith('AuditLog.java'));
check('MoneyUtils.format() 限定工具方法调用精准跳工具类而非被当前类同名方法截胡', coreResults.utilMethodDefs.length === 1 && coreResults.utilMethodDefs[0].path.endsWith('MoneyUtils.java') && coreResults.utilMethodDefs[0].line === 3);

// 2. 打开 OrderController.java（带 \\?\ 前缀），检查 Java 插件「待配置」状态条与「配置插件」按钮
await page.locator('.ft-row, [role="treeitem"]').filter({ hasText: 'OrderController.java' }).first().dblclick();
await page.waitForSelector('.cm-content');
await page.waitForTimeout(220);

const pendingStatusText = await page.locator('.cda-nav-precision').innerText();
check('Java 插件未配置时底部状态条显示「待配置」且明示不使用默认 .m2', pendingStatusText.includes('待配置') && pendingStatusText.includes('.m2'));
const openCfgBtn = page.locator('button[data-open-lsp-config="lsp-java"]');
check('编码区底部状态条提供一键「配置插件」主按钮', await openCfgBtn.isVisible());

// 3. 在待配置状态下，项目内自定义注解 @AuditLog 仍能通过增强语法索引跳转（点在 @ 上）！
const clickAtSymbol = async (needle) => {
  const box = await page.evaluate((targetStr) => {
    const walker = document.createTreeWalker(document.querySelector('.cm-content'), NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const idx = n.nodeValue.indexOf(targetStr);
      if (idx >= 0) {
        const r = document.createRange();
        r.setStart(n, idx);
        r.setEnd(n, idx + 1); // 故意只框住第一个字符（例如 '@'）！
        const rect = r.getBoundingClientRect();
        return { x: rect.left + 2, y: rect.top + rect.height / 2 };
      }
    }
    return null;
  }, needle);
  assert.ok(box, `symbol ${needle} visible in editor`);
  await page.keyboard.down('Control');
  await page.mouse.click(box.x, box.y);
  await page.keyboard.up('Control');
};

await clickAtSymbol('@AuditLog');
await page.waitForTimeout(240);
const tabsAfterLocalAnno = await page.locator('.cda-tab').allInnerTexts();
check('点击项目内 @AuditLog（点在 @ 上）成功跳转到 AuditLog.java', tabsAfterLocalAnno.some(t => t.includes('AuditLog.java')));

// 切回 OrderController.java，点击第三方注解 @Slf4j（此时未配置 Maven 仓库，应提示待配置 JDK/Maven 而不是误报未安装）
await page.locator('.cda-tab').filter({ hasText: 'OrderController.java' }).first().click();
await page.waitForTimeout(150);
await clickAtSymbol('@Slf4j');
await page.waitForTimeout(240);
const bodyTextAfterUnconfiguredClick = await page.locator('body').innerText();
check('未配置 Maven 时点击外部 @Slf4j 明确提示尚未配置 JDK 17+ 与 Maven 仓库路径', bodyTextAfterUnconfiguredClick.includes('尚未配置 JDK 17+ 与 Maven'));
await page.screenshot({ path: path.join(shotDir, '01-editor-java-needs-config-light.png') });

// 4. 点击底部状态条「配置插件」直达「设置 → 插件 → Java 参数配置面板」
await page.locator('button[data-open-lsp-config="lsp-java"]').click();
await page.waitForSelector('[data-cr170="plugin-config-panel"]');
await page.waitForTimeout(150);

const initialJdkInputVal = await page.locator('input[data-cfg-key="jdkHome"]').inputValue();
const initialMvnInputVal = await page.locator('input[data-cfg-key="mavenLocalRepo"]').inputValue();
check('插件参数配置表单初始严格为空，绝不暗中填入默认 ~/.m2 路径', initialJdkInputVal === '' && initialMvnInputVal === '');

// 测试校验拦截低版本 JDK 1.8
check('Java 基础配置只显示 JDK 与 settings，高级覆盖默认折叠', await page.locator('input[data-cfg-key="mavenSettingsPath"]').isVisible() && !(await page.locator('input[data-cfg-key="mavenLocalRepo"]').isVisible()));
await page.locator('.plug-cfg-advanced summary').click();
await page.locator('input[data-cfg-key="jdkHome"]').fill('C:\\Program Files\\Java\\jdk1.8.0_402');
await page.locator('input[data-cfg-key="mavenLocalRepo"]').fill('D:\\custom_mvn_repo');
await page.locator('button[data-save-plugin-config="lsp-java"]').click();
await page.waitForTimeout(150);
const jdkErrText = await page.locator('.plug-cfg-err').innerText();
check('填入 JDK 1.8 时校验精准拦截并提示 JDT.LS 需要 JDK 17+ 驱动', jdkErrText.includes('JDK 17+'));

// 测试点击「扫描本机候选填入草稿」+ 用户自定义修改后保存配置
await page.locator('button', { hasText: '扫描本机候选填入草稿' }).click();
check('扫描不覆盖用户已填写 JDK', (await page.locator('input[data-cfg-key="jdkHome"]').inputValue()).includes('jdk1.8'));
await page.locator('input[data-cfg-key="jdkHome"]').fill('');
await page.locator('button', { hasText: '扫描本机候选填入草稿' }).click();
await page.waitForTimeout(150);
check('手动点击扫描候选仅填入表单草稿且可自由修改自定义仓库', (await page.locator('input[data-cfg-key="jdkHome"]').inputValue()).includes('jdk-21'));
await page.locator('input[data-cfg-key="mavenSettingsPath"]').fill('D:\\new-maven\\conf\\settings.xml');
check('更换 settings 清空旧仓库与安装目录覆盖草稿', (await page.locator('input[data-cfg-key="mavenLocalRepo"]').inputValue()) === '' && (await page.locator('input[data-cfg-key="mavenHome"]').inputValue()) === '');
await page.locator('input[data-cfg-key="mavenLocalRepo"]').fill('D:\\my_enterprise_maven\\repo');
await page.locator('button[data-save-plugin-config="lsp-java"]').click();
await page.waitForTimeout(200);

const resolvedSummary = await page.locator('.plug-cfg-resolved').innerText();
check('保存自定义 JDK 21 与非 .m2 Maven 仓库后即时展示已校验 JDK 与生效仓库路径', resolvedSummary.includes('JDK 21.0.4') && resolvedSummary.includes('D:\\my_enterprise_maven\\repo'));
await page.screenshot({ path: path.join(shotDir, '02-settings-java-config-saved-light.png') });

// 验证 UI-SCROLL-001：抽屉配置列表静止时隐藏滚动条，滚动时才激活 .scrollbar-active，停止 700ms 后自动隐藏
await page.waitForTimeout(800);
const drawerScroll = page.locator('.plug-drawer-scroll');
const hasActiveBefore = await drawerScroll.evaluate(el => el.classList.contains('scrollbar-active'));
await drawerScroll.evaluate(el => { el.scrollTop = 140; el.dispatchEvent(new Event('scroll', { bubbles: true })); });
await page.waitForTimeout(80);
const hasActiveDuring = await drawerScroll.evaluate(el => el.classList.contains('scrollbar-active'));
await page.waitForTimeout(780);
const hasActiveAfter = await drawerScroll.evaluate(el => el.classList.contains('scrollbar-active'));
check('UI-SCROLL-001：插件配置抽屉初始隐藏滚动条、滚动中显示、停止 700ms 后自动隐藏', !hasActiveBefore && hasActiveDuring && !hasActiveAfter);

// 切深色主题截图 + 关闭抽屉检查插件卡片上的「配置」按钮
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
await page.waitForTimeout(120);
await page.screenshot({ path: path.join(shotDir, '03-settings-java-config-saved-dark.png') });
await page.locator('.plug-drawer-head button', { hasText: '关闭' }).click();
await page.waitForTimeout(120);
await page.locator('.plug-cat-btn', { hasText: '代码语言分析' }).click();
await page.waitForTimeout(120);
const cardCfgBtns = await page.locator('button[data-config-plugin]').count();
check('设置 → 插件卡片列表为可配置语言插件渲染独立的「配置」操作按钮', cardCfgBtns >= 4);
await page.screenshot({ path: path.join(shotDir, '04-settings-plugins-cards-with-config-dark.png') });

// 切回浅色并关闭设置弹窗，回到编码区实测配置生效后的 @Slf4j 注解与 StrUtil 工具类跳转！
await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; window.__closeSettings(); });
await page.waitForTimeout(200);

const readyStatusText = await page.locator('.cda-nav-precision').innerText();
check('保存配置回到编码区后，底部状态条自动刷新为「静态只读 LSP 就绪」且保留「插件配置」快捷入口', readyStatusText.includes('静态只读 LSP 就绪') && readyStatusText.includes('插件配置'));

// 5. Ctrl+左键 点击第三方注解 @Slf4j（点在 @ 上）→ 打开自定义仓库 lombok JAR 反编译只读页签
await clickAtSymbol('@Slf4j');
await page.waitForTimeout(260);
const roBar1 = await page.locator('.cda-ro-bar').innerText();
check('配置生效后 Ctrl+左键 点击 @Slf4j 成功打开自定义 Maven 仓库 JAR 反编译只读页签', roBar1.includes('反编译只读') && roBar1.includes('lombok-1.18.34.jar'));

// 切回 OrderController.java，Ctrl+左键 点击第三方工具类 StrUtil.isBlank → 打开自定义仓库 hutool JAR 只读源码页签
await page.locator('.cda-tab').filter({ hasText: 'OrderController.java' }).first().click();
await page.waitForTimeout(150);
await clickAtSymbol('isBlank');
await page.waitForTimeout(260);
const roBar2 = await page.locator('.cda-ro-bar').innerText();
check('Ctrl+左键 点击第三方工具类 StrUtil.isBlank 成功打开自定义 Maven 仓库 JAR 源码只读页签', roBar2.includes('hutool-core-5.8.28.jar'));
await page.screenshot({ path: path.join(shotDir, '05-editor-java-jar-tool-readonly-light.png') });

// 6. 验证 Windows \\?\ verbatim 路径与 JDT.LS file:/ 干净路径同文件跳转绝不重复打开第二个 OrderController.java 页签！
await page.locator('.cda-tab').filter({ hasText: 'OrderController.java' }).first().click();
await page.waitForTimeout(150);
const orderTabsBefore = await page.locator('.cda-tab').filter({ hasText: 'OrderController.java' }).count();
await clickAtSymbol('formatCent');
await page.waitForTimeout(220);
const orderTabsAfter = await page.locator('.cda-tab').filter({ hasText: 'OrderController.java' }).count();
check('Windows \\\\?\\ 文件树路径与 JDT.LS file:/ 返回路径自动归一复用同一页签，不双开重复页签', orderTabsBefore === 1 && orderTabsAfter === 1);

check('全程零页面异常与零控制台错误', errors.length === 0);

const report = { cr: 'CR-170', passed: checks.length, total: checks.length, checks, errors, screenshots: fs.readdirSync(shotDir) };
fs.writeFileSync(path.resolve('docs/Test/cr170-software-results.json'), JSON.stringify(report, null, 2), 'utf8');

await browser.close();
server.close();
console.log(`CR-170 software verify PASSED: ${checks.length}/${checks.length}, errors=${errors.length}`);
