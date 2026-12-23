// CR-157 / CR-160 / FEAT-013：应用级插件状态仓库（含知识库插件与 6 大静态代码语言分析插件，设置关闭后下载任务仍可恢复）。
import { invoke } from '@/api';
import { listen } from '@tauri-apps/api/event';
import { cleanPluginPath, cleanPluginConfigValues } from './pluginConfigPaths';

export type LspPluginKind =
  | 'lsp-java'
  | 'lsp-dotnet'
  | 'lsp-web-ts'
  | 'lsp-python'
  | 'lsp-web-markup'
  | 'lsp-clangd';

export type PluginKind = 'onlyoffice' | 'model' | LspPluginKind;

export const LSP_PLUGIN_KINDS: readonly LspPluginKind[] = [
  'lsp-java',
  'lsp-dotnet',
  'lsp-web-ts',
  'lsp-python',
  'lsp-web-markup',
  'lsp-clangd',
];

export function isLspPluginKind(kind: PluginKind): kind is LspPluginKind {
  return kind.startsWith('lsp-');
}

export type PluginPhase =
  | 'checking'
  | 'missing'
  | 'needs_config'
  | 'downloading'
  | 'extracting'
  | 'starting'
  | 'ready'
  | 'stopped'
  | 'uninstalling'
  | 'error';

export interface PluginProgress {
  pluginId?: string;
  phase?: string;
  file?: string;
  done?: number;
  total?: number;
  speed?: number;
  url?: string;
}

export interface PluginState {
  id?: string;
  running?: boolean;
  installed?: boolean;
  dir?: string;
  version?: string;
  managed?: boolean;
  envSummary?: string;
  error?: string;
  phase?: string;
  progress?: PluginProgress | null;
  configurable?: boolean;
  requiresConfig?: boolean;
  configured?: boolean;
  configValid?: boolean;
  configSummary?: string;
}

export interface LspConfigFieldSpec {
  key: string;
  label: string;
  kind: 'directory' | 'file' | 'number' | 'text';
  required: boolean;
  placeholder: string;
  help: string;
}

export interface LspPluginConfigState {
  pluginId: string;
  configurable: boolean;
  requiresConfig: boolean;
  configured: boolean;
  valid: boolean;
  summary: string;
  warnings: string[];
  errors: Record<string, string>;
  fields: LspConfigFieldSpec[];
  values: Record<string, string>;
  resolvedMavenRepo?: string | null;
  detectedJdkVersion?: string | null;
}

export interface LspPluginConfigSaveResult {
  saved: boolean;
  config: LspPluginConfigState;
  plugin: PluginState;
}

export interface PluginEntry {
  kind: PluginKind;
  phase: PluginPhase;
  installed: boolean;
  running: boolean;
  managed: boolean;
  dir: string;
  version: string;
  envSummary: string;
  error: string;
  progress: PluginProgress;
  configurable: boolean;
  requiresConfig: boolean;
  configured: boolean;
  configValid: boolean;
  configSummary: string;
}

function makeInitial(kind: PluginKind): PluginEntry {
  const configurableDefault = kind === 'lsp-java' || kind === 'lsp-dotnet' || kind === 'lsp-python' || kind === 'lsp-clangd';
  const requiresDefault = kind === 'lsp-java';
  return {
    kind,
    phase: 'checking',
    installed: false,
    running: false,
    managed: true,
    dir: '',
    version: '',
    envSummary: '',
    error: '',
    progress: {},
    configurable: configurableDefault,
    requiresConfig: requiresDefault,
    configured: !requiresDefault,
    configValid: !requiresDefault,
    configSummary: '',
  };
}

let entries: Record<PluginKind, PluginEntry> = {
  onlyoffice: makeInitial('onlyoffice'),
  model: makeInitial('model'),
  'lsp-java': makeInitial('lsp-java'),
  'lsp-dotnet': makeInitial('lsp-dotnet'),
  'lsp-web-ts': makeInitial('lsp-web-ts'),
  'lsp-python': makeInitial('lsp-python'),
  'lsp-web-markup': makeInitial('lsp-web-markup'),
  'lsp-clangd': makeInitial('lsp-clangd'),
};

const subscribers = new Set<() => void>();
let listenersStarted = false;
let listenersReady = false;

function emit() {
  for (const subscriber of [...subscribers]) subscriber();
}

function update(kind: PluginKind, patch: Partial<PluginEntry>) {
  for (const key of ['dir', 'envSummary', 'configSummary', 'error'] as const) {
    if (typeof patch[key] === 'string') patch[key] = cleanPluginPath(patch[key]!);
  }
  entries = { ...entries, [kind]: { ...entries[kind], ...patch } };
  emit();
}

export function getPluginEntry(kind: PluginKind): PluginEntry {
  return entries[kind];
}

export function getPluginsSnapshot(): Record<PluginKind, PluginEntry> {
  return entries;
}

export function subscribePlugins(listener: () => void): () => void {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export function workingPhase(phase: PluginPhase): boolean {
  return phase === 'downloading' || phase === 'extracting' || phase === 'starting' || phase === 'uninstalling';
}

/** Opens the settings dialog at the plugin page (and optional plugin detail) via App.tsx. */
export function requestOpenPluginSettings(kind?: PluginKind, openConfig = false): void {
  window.dispatchEvent(
    new CustomEvent('app:open-settings', {
      detail: {
        tab: 'plugins',
        ...(kind ? { plugin: kind } : {}),
        ...(openConfig ? { openConfig: true } : {}),
      },
    }),
  );
}

export function activePluginTaskCount(): number {
  return (Object.values(entries) as PluginEntry[]).filter(entry => entry.phase === 'downloading' || entry.phase === 'extracting').length;
}

function phaseOf(kind: PluginKind, state: PluginState): PluginPhase {
  if (kind === 'onlyoffice') {
    if (state.installed) {
      if (state.phase === 'starting') return 'starting';
      if (state.running || state.phase === 'ready') return 'ready';
      if (state.phase === 'failed' || state.phase === 'error') return 'error';
      return 'stopped';
    }
    if (state.phase === 'downloading' || state.phase === 'extracting' || state.phase === 'error' || state.phase === 'failed') {
      return state.phase === 'failed' ? 'error' : state.phase;
    }
    return 'missing';
  }
  if (state.phase === 'needs_config') return 'needs_config';
  if (state.installed) return 'ready';
  if (state.phase === 'downloading' || state.phase === 'extracting' || state.phase === 'error') return state.phase;
  return 'missing';
}

function fromState(kind: PluginKind, state: PluginState, previous?: PluginEntry): Partial<PluginEntry> {
  const phase = phaseOf(kind, state);
  const error = phase === 'error' ? (state.error ?? '') : '';
  return {
    phase,
    installed: Boolean(state.installed),
    running: Boolean(state.running),
    managed: state.managed !== false,
    dir: state.dir ?? previous?.dir ?? '',
    version: state.version ?? previous?.version ?? '',
    envSummary: state.envSummary ?? previous?.envSummary ?? '',
    error,
    progress: state.progress && typeof state.progress === 'object'
      ? state.progress
      : (phase === 'downloading' || phase === 'extracting' ? (previous?.progress ?? {}) : {}),
    configurable: typeof state.configurable === 'boolean' ? state.configurable : (previous?.configurable ?? false),
    requiresConfig: typeof state.requiresConfig === 'boolean' ? state.requiresConfig : (previous?.requiresConfig ?? false),
    configured: typeof state.configured === 'boolean' ? state.configured : (previous?.configured ?? true),
    configValid: typeof state.configValid === 'boolean' ? state.configValid : (previous?.configValid ?? true),
    configSummary: state.configSummary ?? previous?.configSummary ?? '',
  };
}

export async function refreshPlugin(kind: PluginKind, force = false): Promise<void> {
  if (!force && workingPhase(entries[kind].phase)) return;
  try {
    const state = isLspPluginKind(kind)
      ? await invoke<PluginState>('lsp_plugin_state', { pluginId: kind })
      : await invoke<PluginState>(kind === 'onlyoffice' ? 'kb_onlyoffice_state' : 'kb_semantic_model_state');
    if (!force && workingPhase(entries[kind].phase)) return;
    update(kind, fromState(kind, state, entries[kind]));
  } catch (error) {
    if (isLspPluginKind(kind)) {
      // 浏览器隔离预览等环境无后端命令时温和回落为未安装态
      update(kind, { phase: 'missing', installed: false, running: false, error: '' });
      return;
    }
    update(kind, { phase: 'error', error: String(error), installed: false, running: false });
  }
}

export async function refreshAllPlugins(): Promise<void> {
  const lspBatch = invoke<PluginState[]>('lsp_plugins_state')
    .then(list => {
      if (!Array.isArray(list)) return;
      for (const st of list) {
        const id = st?.id as PluginKind | undefined;
        if (id && isLspPluginKind(id) && !workingPhase(entries[id].phase)) {
          update(id, fromState(id, st, entries[id]));
        }
      }
    })
    .catch(() => {
      for (const id of LSP_PLUGIN_KINDS) {
        if (entries[id].phase === 'checking') {
          update(id, { phase: 'missing', installed: false, running: false, error: '' });
        }
      }
    });
  await Promise.all([refreshPlugin('onlyoffice'), refreshPlugin('model'), lspBatch]);
}

export async function ensurePluginListeners(): Promise<void> {
  if (listenersStarted) return;
  listenersStarted = true;
  try {
    const offOffice = await listen<PluginProgress>('kb-onlyoffice-progress', ({ payload }) => {
      if (!payload) return;
      const phase: PluginPhase = payload.phase === 'done'
        ? 'extracting'
        : ['extract', 'fonts'].includes(payload.phase ?? '')
          ? 'extracting'
          : 'downloading';
      update('onlyoffice', { phase, error: '', installed: false, running: false, progress: { ...payload } });
    });
    const offModel = await listen<PluginProgress>('kb-semantic-progress', ({ payload }) => {
      if (!payload) return;
      if (payload.phase === 'done') {
        update('model', { progress: { ...payload }, error: '' });
        void refreshPlugin('model', true);
        return;
      }
      update('model', { phase: 'downloading', error: '', installed: false, running: false, progress: { ...payload } });
    });
    const offModelError = await listen<{ error?: string }>('kb-semantic-error', ({ payload }) => {
      if (!payload) return;
      update('model', { phase: 'error', installed: false, running: false, error: payload.error ?? '下载失败' });
    });
    const offLsp = await listen<PluginProgress>('lsp-plugin-progress', ({ payload }) => {
      const id = payload?.pluginId as PluginKind | undefined;
      if (!payload || !id || !isLspPluginKind(id)) return;
      if (payload.phase === 'done') {
        update(id, { progress: { ...payload }, error: '' });
        void refreshPlugin(id, true);
        return;
      }
      const phase: PluginPhase = payload.phase === 'extracting' ? 'extracting' : 'downloading';
      update(id, { phase, error: '', installed: false, running: false, progress: { ...payload } });
    });
    void [offOffice, offModel, offModelError, offLsp];
    listenersReady = true;
  } catch {
    listenersStarted = false;
  }
}

export function arePluginListenersReady(): boolean {
  return listenersReady;
}

export async function installPlugin(kind: PluginKind): Promise<void> {
  const previous = entries[kind];
  if (workingPhase(previous.phase)) return;
  update(kind, { phase: 'downloading', error: '', installed: false, running: false, progress: {} });
  try {
    const state = isLspPluginKind(kind)
      ? await invoke<PluginState>('lsp_plugin_install', { pluginId: kind })
      : await invoke<PluginState>(kind === 'onlyoffice' ? 'kb_onlyoffice_prepare' : 'kb_semantic_install');
    const next = fromState(kind, state, entries[kind]);
    update(kind, { ...next, error: next.phase === 'error' ? (state.error ?? '') : '', progress: next.phase === 'ready' ? {} : next.progress });
    if (next.phase === 'ready' || next.phase === 'stopped' || next.phase === 'starting') void refreshPlugin(kind);
  } catch (error) {
    update(kind, { phase: 'error', error: String(error), installed: false, running: false });
  }
}

export async function controlOnlyOffice(action: 'start' | 'stop' | 'remove' | 'reveal'): Promise<void> {
  const previous = entries.onlyoffice;
  if (action === 'start') update('onlyoffice', { phase: 'starting', error: '' });
  try {
    const state = await invoke<PluginState>('kb_onlyoffice_control', { action });
    if (action === 'remove') {
      update('onlyoffice', { phase: 'missing', installed: false, running: false, error: '', progress: {} });
      void refreshPlugin('onlyoffice');
      return;
    }
    if (action === 'reveal') {
      update('onlyoffice', { error: '' });
      return;
    }
    update('onlyoffice', { ...fromState('onlyoffice', state, entries.onlyoffice), error: '' });
    if (entries.onlyoffice.phase === 'ready' || entries.onlyoffice.phase === 'stopped') void refreshPlugin('onlyoffice');
  } catch (error) {
    update('onlyoffice', { phase: previous.phase === 'starting' ? (previous.installed ? 'stopped' : 'missing') : previous.phase, error: String(error) });
  }
}

export async function removeModelPlugin(): Promise<void> {
  const previous = entries.model;
  update('model', { phase: 'uninstalling', error: '' });
  try {
    await invoke('kb_plugin_remove', { kind: 'model' });
    update('model', { phase: 'missing', installed: false, running: false, error: '', progress: {} });
    void refreshPlugin('model');
  } catch (error) {
    update('model', { phase: previous.phase, installed: previous.installed, running: previous.running, error: String(error) });
  }
}

export async function revealModelPlugin(): Promise<void> {
  try {
    await invoke('kb_plugin_reveal', { kind: 'model' });
    update('model', { error: '' });
  } catch (error) {
    update('model', { error: String(error) });
  }
}

async function removeLspPlugin(kind: LspPluginKind): Promise<void> {
  const previous = entries[kind];
  update(kind, { phase: 'uninstalling', error: '' });
  try {
    await invoke('lsp_plugin_remove', { pluginId: kind });
    update(kind, { phase: 'missing', installed: false, running: false, error: '', progress: {} });
    void refreshPlugin(kind, true);
  } catch (error) {
    update(kind, { phase: previous.phase, installed: previous.installed, running: previous.running, error: String(error) });
  }
}

async function revealLspPlugin(kind: LspPluginKind): Promise<void> {
  await invoke('lsp_plugin_reveal', { pluginId: kind });
  update(kind, { error: '' });
}

export async function removePlugin(kind: PluginKind): Promise<void> {
  if (kind === 'onlyoffice') return controlOnlyOffice('remove');
  if (isLspPluginKind(kind)) return removeLspPlugin(kind);
  return removeModelPlugin();
}

export async function revealPlugin(kind: PluginKind): Promise<void> {
  if (kind === 'onlyoffice') return controlOnlyOffice('reveal');
  if (isLspPluginKind(kind)) return revealLspPlugin(kind);
  return revealModelPlugin();
}

export async function getPluginConfig(kind: LspPluginKind): Promise<LspPluginConfigState> {
  return invoke<LspPluginConfigState>('lsp_plugin_config_get', { pluginId: kind });
}

export async function detectPluginConfigDraft(kind: LspPluginKind): Promise<Record<string, string>> {
  return invoke<Record<string, string>>('lsp_plugin_config_detect', { pluginId: kind });
}

export async function savePluginConfig(
  kind: LspPluginKind,
  values: Record<string, string>,
): Promise<LspPluginConfigSaveResult> {
  const res = await invoke<LspPluginConfigSaveResult>('lsp_plugin_config_save', {
    pluginId: kind,
    values: cleanPluginConfigValues(values),
  });
  if (res?.plugin) {
    update(kind, fromState(kind, res.plugin, entries[kind]));
  }
  if (res?.saved) {
    window.dispatchEvent(new CustomEvent('lsp:plugin-config-changed', { detail: { pluginId: kind } }));
  }
  return res;
}
