import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { invoke } from '@/api';
import { Icon } from '@/components/icons';
import {
  activePluginTaskCount, controlOnlyOffice, detectPluginConfigDraft, ensurePluginListeners,
  getPluginConfig, getPluginsSnapshot, installPlugin, isLspPluginKind, refreshAllPlugins,
  refreshPlugin, removePlugin, revealPlugin, savePluginConfig, subscribePlugins, workingPhase,
  type LspPluginConfigState, type LspPluginKind, type PluginEntry, type PluginKind,
} from './pluginStore';
import './plugins-cr157.css';
import { cleanPluginPath, cleanPluginConfigValues, editPluginConfigValue, JAVA_ADVANCED_CONFIG_KEYS } from './pluginConfigPaths';

type PluginTab = 'installed' | 'available' | 'all';
type PluginCategoryFilter = 'all' | 'lsp' | 'kb';

interface PluginMeta {
  kind: PluginKind;
  group: 'lsp' | 'kb';
  name: string;
  shortName: string;
  subtitle: string;
  description: string;
  scope: string;
  category: string;
  versionLabel: string;
  sizeShort: string;
  sizeDetail: string;
  license: string;
  githubAccel: boolean;
  sourceTag: string;
  capabilities: string[];
  routes: { label: string; url: string }[];
  logoSvg: ReactNode;
  logoClass: string;
  logoNote: string;
  hasServiceControl: boolean;
}

const LOGO_ONLYOFFICE = (
  <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M16 4L28 10.2L16 16.4L4 10.2L16 4Z" fill="#FF6F3D" />
    <path d="M16 11.4L28 17.6L16 23.8L4 17.6L16 11.4Z" fill="#8CC63F" fillOpacity="0.95" />
    <path d="M16 18.2L28 24.4L16 30.6L4 24.4L16 18.2Z" fill="#26A9E0" fillOpacity="0.96" />
  </svg>
);
const LOGO_BGE = (
  <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <rect x="2" y="2" width="28" height="28" rx="8" fill="#1D4ED8" />
    <path d="M9.5 11.5L16 7.8L22.5 11.5V19L16 22.7L9.5 19V11.5Z" stroke="#93C5FD" strokeWidth="1.6" />
    <circle cx="16" cy="15.2" r="2.6" fill="#FFFFFF" />
    <circle cx="16" cy="7.8" r="1.7" fill="#60A5FA" />
    <circle cx="22.5" cy="19" r="1.7" fill="#38BDF8" />
    <circle cx="9.5" cy="19" r="1.7" fill="#A5B4FC" />
    <path d="M16 10.4V12.6M18.3 16.5L20.9 18M13.7 16.5L11.1 18" stroke="#E0F2FE" strokeWidth="1.4" strokeLinecap="round" />
    <text x="16" y="27.6" textAnchor="middle" fill="#DBEAFE" fontSize="6.2" fontWeight="700" fontFamily="ui-monospace,SFMono-Regular,Menlo,monospace">BGE</text>
  </svg>
);

function lspBadgeLogo(label: string, bg: string, fg = '#FFFFFF') {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="8" fill={bg} />
      <text x="16" y="20.5" textAnchor="middle" fill={fg} fontSize={label.length > 2 ? '9.5' : '11.5'} fontWeight="700" fontFamily="ui-monospace,SFMono-Regular,Menlo,monospace">{label}</text>
    </svg>
  );
}

const PLUGIN_META: Record<PluginKind, PluginMeta> = {
  onlyoffice: {
    kind: 'onlyoffice',
    group: 'kb',
    name: 'ONLYOFFICE Document Server',
    shortName: 'ONLYOFFICE',
    subtitle: '全知识库共享 · Office 文档内嵌阅读与编辑',
    description: '为所有知识库提供 Word、Excel、PowerPoint 内嵌阅读与就地编辑能力；文档服务仅在本机回环运行，旧版 DOC/XLS/PPT 编辑前自动生成新副本并保留原件。',
    scope: '全知识库共享',
    category: '文档引擎',
    versionLabel: '10.0.0.169',
    sizeShort: '约 874 MiB',
    sizeDetail: '主包约 874 MiB（916,210,008 B），字体与解包运行目录另计',
    license: 'ONLYOFFICE Community · AGPL-3.0（保留原生品牌与法律通知）',
    githubAccel: true,
    sourceTag: '支持 GitHub 加速（同软件更新）',
    capabilities: [
      '所有知识库直接内嵌阅读与编辑 DOCX / XLSX / PPTX，无需跳出外部软件',
      '文档服务仅在本机受管进程运行，正文数据不上传至外部云端',
      '支持应用级统一启停、重新检查与安全卸载（卸载保留知识库文档）',
    ],
    routes: [
      { label: '官方直链（主包）', url: 'https://download.onlyoffice.com/install/documentserver/windows/onlyoffice-documentserver.exe' },
      { label: 'GitHub Release 直连（主包回退 / 解包工具）', url: 'https://github.com/ONLYOFFICE/DocumentServer/releases/download/v10.0.0/onlyoffice-documentserver.exe' },
      { label: 'GitHub 加速镜像（与软件更新同一套）', url: 'https://github-proxy.lixxing.top/https://github.com/ONLYOFFICE/DocumentServer/…' },
    ],
    logoSvg: LOGO_ONLYOFFICE,
    logoClass: 'onlyoffice',
    logoNote: 'ONLYOFFICE 官方三色叠片标志（Community · AGPL-3.0 保留品牌归属）',
    hasServiceControl: true,
  },
  model: {
    kind: 'model',
    group: 'kb',
    name: 'BGE 中文语义模型',
    shortName: 'BGE 语义模型',
    subtitle: '全知识库共享 · 本机 512 维语义向量检索',
    description: '基于 ONNX Runtime 在本机生成 512 维中文文本向量，与关键词检索进行 RRF 混合排序；所有正文仅在本地推理，未安装时自动降级为关键词检索。',
    scope: '全知识库共享',
    category: '本地 AI 模型',
    versionLabel: 'bge-small-zh-v1.5 · int8',
    sizeShort: '约 34 MB',
    sizeDetail: '约 34 MB 下载（含模型、分词器与 onnxruntime.dll）/ 约 42 MB 落盘',
    license: 'BAAI/bge-small-zh-v1.5 · MIT；ONNX Runtime · MIT',
    githubAccel: false,
    sourceTag: 'HF Mirror 官方镜像源',
    capabilities: [
      '为全部知识库提供本地中文语义召回与关键词混合检索（RRF）',
      '为知识图谱提供可选的轻量向量相近层，无需调用云端嵌入接口',
      '单次下载全局生效，不重复占用每个知识库的存储空间',
    ],
    routes: [
      { label: 'HuggingFace 国内镜像（优先）', url: 'https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx' },
      { label: 'HuggingFace 官方源（回退）', url: 'https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/main/onnx/model_quantized.onnx' },
      { label: 'NuGet 国内镜像 / 官方源（onnxruntime.dll）', url: 'https://nuget.azure.cn/…/microsoft.ml.onnxruntime/1.31.0' },
    ],
    logoSvg: LOGO_BGE,
    logoClass: 'bge',
    logoNote: 'BAAI / FlagEmbedding BGE 向量标志风格（BAAI/bge-small-zh-v1.5 · MIT）',
    hasServiceControl: false,
  },
  'lsp-java': {
    kind: 'lsp-java',
    group: 'lsp',
    name: 'Java 语言分析 (Eclipse JDT.LS)',
    shortName: 'Java (JDT.LS)',
    subtitle: '编码区静态分析 · .java / JAR 源码与反编译',
    description: '离线静态解析自定义配置的 JDK 17+ 与 Maven 本地仓库 / settings.xml（不默认绑死 ~/.m2），支持注解、工具类、方法级实现跳转与 Fernflower .class 自动反编译只读查看；绝不编译运行用户项目。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '1.43.0',
    sizeShort: '约 58 MB',
    sizeDetail: 'Eclipse JDT.LS 约 58 MB，需在插件「配置」中指定 JDK 17+ 与自定义 Maven 仓库路径',
    license: 'Eclipse Public License 2.0 (EPL-2.0)',
    githubAccel: true,
    sourceTag: '支持 GitHub 加速（同软件更新）',
    capabilities: [
      '项目内类、注解（@Annotation）、工具类与方法级实现精准跳转（Ctrl+左键 / Ctrl+Alt+左键）',
      '支持显式配置非默认 Maven 本地仓库与 settings.xml，跳入第三方 JAR 源码与自动反编译只读页签',
      '严格禁用自动构建与联网拉包，绝不启动或运行用户 Java 项目',
    ],
    routes: [
      { label: 'Eclipse 官方镜像（JDT.LS 1.43.0）', url: 'https://download.eclipse.org/jdtls/milestones/1.43.0/jdt-language-server-1.43.0-202412191447.tar.gz' },
      { label: 'Eclipse 下载回退源', url: 'https://www.eclipse.org/downloads/download.php?file=/jdtls/milestones/1.43.0/…' },
    ],
    logoSvg: lspBadgeLogo('J', '#C46A16'),
    logoClass: 'lsp-java',
    logoNote: '本项目自绘语言标识（Eclipse JDT.LS · EPL-2.0）',
    hasServiceControl: false,
  },
  'lsp-web-ts': {
    kind: 'lsp-web-ts',
    group: 'lsp',
    name: 'TS / JS / Vue 语言分析 (vtsls + Volar)',
    shortName: 'TS / JS / Vue',
    subtitle: '编码区静态分析 · .ts / .js / .vue / node_modules',
    description: '基于应用内置私有 Node 运行，原生解析 tsconfig paths、Monorepo 与 node_modules 类型声明，支持 Vue 模板组件与 script setup 定义跳转。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '0.2.9 + 2.2.0',
    sizeShort: '约 18 MB',
    sizeDetail: '约 18 MB，直接复用应用私有 Node 运行时，无需本机额外环境',
    license: 'MIT（@vtsls/language-server + @vue/language-server）',
    githubAccel: true,
    sourceTag: '国内镜像优先（npmmirror）',
    capabilities: [
      '完整支持 TS/JS/Vue 跨文件定义、接口实现与 node_modules 外部包 .d.ts 只读跳转',
      '直接复用应用内置私有 Node，安装过程强制 --ignore-scripts 防执行第三方脚本',
      '纯静态阅读分析，不执行用户 npm scripts 或打包命令',
    ],
    routes: [
      { label: 'npmmirror 国内镜像（优先）', url: 'https://registry.npmmirror.com/@vtsls/language-server' },
      { label: 'npm 官方源（自动回退）', url: 'https://registry.npmjs.org/@vtsls/language-server' },
    ],
    logoSvg: lspBadgeLogo('TS', '#3178C6'),
    logoClass: 'lsp-ts',
    logoNote: '本项目自绘语言标识（vtsls / Volar · MIT）',
    hasServiceControl: false,
  },
  'lsp-python': {
    kind: 'lsp-python',
    group: 'lsp',
    name: 'Python 语言分析 (basedpyright)',
    shortName: 'Python (basedpyright)',
    subtitle: '编码区静态分析 · .py / .pyi / site-packages',
    description: '纯静态类型分析引擎，直接运行在应用私有 Node 上，无需本机安装 Python 即可跳转 .venv/site-packages 与 typeshed 存根。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '1.23.1',
    sizeShort: '约 12 MB',
    sizeDetail: '约 12 MB，直接复用应用私有 Node 运行时，无需安装 Python 解释器',
    license: 'MIT（basedpyright）',
    githubAccel: true,
    sourceTag: '国内镜像优先（npmmirror）',
    capabilities: [
      '跨模块类、函数、方法定义与子类重写精准跳转',
      '只读跳入本地 .venv / conda / site-packages 第三方库源码与内置 typeshed 存根',
      '纯静态分析，绝不执行任何 .py 或 setup.py 脚本',
    ],
    routes: [
      { label: 'npmmirror 国内镜像（优先）', url: 'https://registry.npmmirror.com/basedpyright' },
      { label: 'npm 官方源（自动回退）', url: 'https://registry.npmjs.org/basedpyright' },
    ],
    logoSvg: lspBadgeLogo('Py', '#3776AB'),
    logoClass: 'lsp-py',
    logoNote: '本项目自绘语言标识（basedpyright · MIT）',
    hasServiceControl: false,
  },
  'lsp-dotnet': {
    kind: 'lsp-dotnet',
    group: 'lsp',
    name: '.NET / C# 语言分析 (csharp-ls 静态)',
    shortName: '.NET / C#',
    subtitle: '编码区静态分析 · .cs / .razor / NuGet 反编译',
    description: '静态解析 .sln/.csproj 与本地 NuGet 依赖，精准区分基类与接口并支持外部程序集元数据/反编译只读查看；不执行 dotnet run。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '0.16.0',
    sizeShort: '约 54 MB',
    sizeDetail: '受管 csharp-ls 工具（可复用本机已装 .NET 或 PATH 中的 csharp-ls）',
    license: 'MIT（csharp-ls）',
    githubAccel: true,
    sourceTag: 'NuGet 官方源 / 本机复用',
    capabilities: [
      '精确区分 C# 基类与接口，支持方法级实现与局部类（partial）跨文件跳转',
      '通过元数据/反编译只读页签查看 NuGet 与 .NET 引用程序集中的类定义',
      '纯静态分析模式，绝不启动运行或调试目标 .NET 应用',
    ],
    routes: [
      { label: 'NuGet 官方工具源（dotnet tool）', url: 'https://api.nuget.org/v3/index.json' },
    ],
    logoSvg: lspBadgeLogo('C#', '#7E3AF2'),
    logoClass: 'lsp-cs',
    logoNote: '本项目自绘语言标识（csharp-ls · MIT）',
    hasServiceControl: false,
  },
  'lsp-web-markup': {
    kind: 'lsp-web-markup',
    group: 'lsp',
    name: 'HTML / CSS 语言分析',
    shortName: 'HTML / CSS',
    subtitle: '编码区静态分析 · .html / .css / .scss / .less',
    description: '提供 HTML 资源引用、锚点以及 CSS/SCSS/Less 变量与类选择器的跨文件定义跳转与悬停提示，复用应用私有 Node。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '4.10.0',
    sizeShort: '约 6 MB',
    sizeDetail: '约 6 MB，直接复用应用私有 Node 运行时',
    license: 'MIT（vscode-langservers-extracted）',
    githubAccel: true,
    sourceTag: '国内镜像优先（npmmirror）',
    capabilities: [
      'HTML <link>/<script> 资源路径与样式类跳转',
      'CSS / SCSS / Less 变量与选择器定义跳转及悬停文档',
      '纯静态只读解析，零脚本执行',
    ],
    routes: [
      { label: 'npmmirror 国内镜像（优先）', url: 'https://registry.npmmirror.com/vscode-langservers-extracted' },
      { label: 'npm 官方源（自动回退）', url: 'https://registry.npmjs.org/vscode-langservers-extracted' },
    ],
    logoSvg: lspBadgeLogo('<>', '#E34F26'),
    logoClass: 'lsp-html',
    logoNote: '本项目自绘语言标识（vscode-langservers-extracted · MIT）',
    hasServiceControl: false,
  },
  'lsp-clangd': {
    kind: 'lsp-clangd',
    group: 'lsp',
    name: 'C / C++ 语言分析 (LLVM clangd)',
    shortName: 'C / C++ (clangd)',
    subtitle: '编码区静态分析 · .c / .h / .cpp / .hpp',
    description: '单文件原生 LLVM clangd 静态分析引擎，无需安装 MSVC 或 GCC，即可实现头文件 #include、结构体与函数声明/实现互跳。',
    scope: '全编码项目共享',
    category: '代码语言分析',
    versionLabel: '19.1.6',
    sizeShort: '约 35 MB',
    sizeDetail: '单文件原生压缩包约 35 MB，自动通过 GitHub 加速镜像拉取',
    license: 'Apache-2.0 WITH LLVM-exception',
    githubAccel: true,
    sourceTag: '支持 GitHub 加速（同软件更新）',
    capabilities: [
      'C / C++ 声明↔定义互跳、结构体字段与宏定义精准定位',
      '只读跳入项目头文件及系统 include 头文件，支持可选 compile_commands.json',
      '绝不触发 CMake / Make / 编译器构建',
    ],
    routes: [
      { label: 'GitHub Release 直连（LLVM clangd 19.1.6）', url: 'https://github.com/clangd/clangd/releases/download/19.1.6/clangd-windows-19.1.6.zip' },
      { label: 'GitHub 加速镜像（与软件更新同一套）', url: 'https://github-proxy.lixxing.top/https://github.com/clangd/clangd/…' },
    ],
    logoSvg: lspBadgeLogo('C+', '#0284C7'),
    logoClass: 'lsp-c',
    logoNote: '本项目自绘语言标识（LLVM clangd · Apache-2.0）',
    hasServiceControl: false,
  },
};

const ORDER: PluginKind[] = [
  'onlyoffice',
  'model',
  'lsp-java',
  'lsp-web-ts',
  'lsp-python',
  'lsp-dotnet',
  'lsp-web-markup',
  'lsp-clangd',
];

const PHASE_LABEL: Record<string, string> = {
  checking: '检测中',
  missing: '未安装',
  needs_config: '待配置',
  downloading: '下载中',
  extracting: '解包中',
  starting: '启动中',
  ready: '运行中',
  stopped: '已停止',
  uninstalling: '卸载中',
  error: '失败',
};

function isInstalledPlugin(entry: PluginEntry): boolean {
  return entry.installed || entry.phase === 'ready' || entry.phase === 'needs_config' || entry.phase === 'stopped' || entry.phase === 'starting' || entry.phase === 'uninstalling';
}

function phaseText(kind: PluginKind, entry: PluginEntry): string {
  if (entry.phase === 'ready' && kind !== 'onlyoffice') return '已就绪';
  return PHASE_LABEL[entry.phase] ?? entry.phase;
}

function mb(bytes: number): string {
  return (bytes / 1048576).toFixed(1);
}

function speedText(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  return `${mb(bytesPerSec)} MB/s`;
}

function shortUrl(url?: string): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return url;
  }
}

export interface SettingsPluginsProps {
  initialKind?: PluginKind | null;
  initialOpenConfig?: boolean;
  onConsumeInitialKind?: () => void;
}

export function SettingsPlugins({ initialKind = null, initialOpenConfig = false, onConsumeInitialKind }: SettingsPluginsProps = {}) {
  const [snapshot, setSnapshot] = useState(() => getPluginsSnapshot());
  const [tab, setTab] = useState<PluginTab>('all');
  const [category, setCategory] = useState<PluginCategoryFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<PluginKind | null>(initialKind);
  const [focusConfigSeq, setFocusConfigSeq] = useState(initialOpenConfig ? 1 : 0);
  const [confirmRemove, setConfirmRemove] = useState<PluginKind | null>(null);
  const [notice, setNotice] = useState<Partial<Record<PluginKind, string>>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [revealError, setRevealError] = useState<Partial<Record<PluginKind, string>>>({});
  const [cfgState, setCfgState] = useState<LspPluginConfigState | null>(null);
  const [cfgDraft, setCfgDraft] = useState<Record<string, string>>({});
  const [cfgErrors, setCfgErrors] = useState<Record<string, string>>({});
  const [cfgBusy, setCfgBusy] = useState(false);
  const [cfgBanner, setCfgBanner] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const configSectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    const unsubscribe = subscribePlugins(() => {
      if (alive) setSnapshot(getPluginsSnapshot());
    });
    void (async () => {
      await ensurePluginListeners();
      await refreshAllPlugins();
    })();
    return () => { alive = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (initialKind) {
      setSelected(initialKind);
      setTab('all');
      setCategory('all');
      setQuery('');
      if (initialOpenConfig) setFocusConfigSeq(n => n + 1);
      onConsumeInitialKind?.();
    }
  }, [initialKind, initialOpenConfig, onConsumeInitialKind]);

  useEffect(() => {
    const closeDrawer = () => { setSelected(null); setConfirmRemove(null); };
    window.addEventListener("settings-plugins:close-drawer", closeDrawer);
    return () => window.removeEventListener("settings-plugins:close-drawer", closeDrawer);
  }, []);

  useEffect(() => {
    if (!selected) {
      setCfgState(null);
      setCfgDraft({});
      setCfgErrors({});
      setCfgBanner(null);
      return;
    }
    if (focusConfigSeq === 0) {
      drawerRef.current?.querySelector<HTMLElement>('.plug-drawer-scroll')?.scrollTo({ top: 0 });
    }
    if (!isLspPluginKind(selected)) {
      setCfgState(null);
      return;
    }
    let alive = true;
    const lspKind: LspPluginKind = selected;
    setCfgBanner(null);
    setCfgErrors({});
    void getPluginConfig(lspKind)
      .then(st => {
        if (!alive) return;
        setCfgState(st);
        setCfgDraft(cleanPluginConfigValues(st.values ?? {}));
        setCfgErrors(st.errors ?? {});
      })
      .catch(() => {
        if (alive) setCfgState(null);
      });
    return () => { alive = false; };
  }, [selected]);

  useEffect(() => {
    if (!focusConfigSeq || !selected || !cfgState?.configurable) return;
    const timer = window.setTimeout(() => {
      configSectionRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
      configSectionRef.current?.querySelector<HTMLInputElement>('input.plug-cfg-input')?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusConfigSeq, selected, cfgState?.pluginId]);

  const list = useMemo(() => ORDER.map(kind => ({ kind, meta: PLUGIN_META[kind], entry: snapshot[kind] })), [snapshot]);
  const categoryScoped = useMemo(
    () => category === 'all' ? list : list.filter(item => item.meta.group === category),
    [list, category],
  );
  const installedCount = categoryScoped.filter(item => isInstalledPlugin(item.entry)).length;
  const availableCount = categoryScoped.length - installedCount;
  const activeTaskCount = activePluginTaskCount();

  const filtered = categoryScoped.filter(item => {
    if (tab === 'installed' && !isInstalledPlugin(item.entry)) return false;
    if (tab === 'available' && isInstalledPlugin(item.entry)) return false;
    const text = query.trim().toLowerCase();
    if (!text) return true;
    const hay = `${item.meta.name} ${item.meta.shortName} ${item.meta.subtitle} ${item.meta.description} ${item.meta.category} ${item.meta.versionLabel}`.toLowerCase();
    return hay.includes(text);
  });

  async function handleRefreshAll() {
    if (refreshing) return;
    setRefreshing(true);
    try { await refreshAllPlugins(); } finally { setRefreshing(false); }
  }

  async function runAction(kind: PluginKind, action: string) {
    const meta = PLUGIN_META[kind];
    if (action === 'detail') { setSelected(kind); setConfirmRemove(null); return; }
    if (action === 'config') {
      setSelected(kind);
      setConfirmRemove(null);
      setFocusConfigSeq(n => n + 1);
      return;
    }
    if (action === 'install') {
      setNotice(prev => ({ ...prev, [kind]: '' }));
      await installPlugin(kind);
      return;
    }
    if (action === 'stop') {
      await controlOnlyOffice('stop');
      setNotice(prev => ({ ...prev, [kind]: `${meta.shortName} 文档服务已停止；再次打开文档或点击启动时恢复。` }));
      return;
    }
    if (action === 'start') {
      await controlOnlyOffice('start');
      setNotice(prev => ({ ...prev, [kind]: `${meta.shortName} 文档服务已启动就绪。` }));
      return;
    }
    if (action === 'recheck') {
      await refreshPlugin(kind);
      setNotice(prev => ({ ...prev, [kind]: `已重新检查 ${meta.shortName} 状态。` }));
      return;
    }
    if (action === 'reveal') {
      setRevealError(prev => ({ ...prev, [kind]: '' }));
      try { await revealPlugin(kind); setNotice(prev => ({ ...prev, [kind]: '已打开安装目录' })); }
      catch (error) { setRevealError(prev => ({ ...prev, [kind]: String(error) })); }
      return;
    }
    if (action === 'ask-remove') { setConfirmRemove(kind); return; }
    if (action === 'cancel-remove') { setConfirmRemove(null); return; }
    if (action === 'confirm-remove') {
      setConfirmRemove(null);
      await removePlugin(kind);
      setNotice(prev => ({
        ...prev,
        [kind]: isLspPluginKind(kind)
          ? `已卸载 ${meta.shortName}，编码区将自动降级为既有语法索引。`
          : `已卸载 ${meta.shortName}，知识库文档与索引均已保留。`,
      }));
    }
  }

  function cardPrimary(kind: PluginKind, entry: PluginEntry) {
    const busy = workingPhase(entry.phase);
    if (busy) {
      return <button className="btn sm" type="button" disabled>{phaseText(kind, entry)}…</button>;
    }
    if (entry.phase === 'needs_config') {
      return (
        <button className="btn sm primary" type="button" data-config-plugin={kind} onClick={() => void runAction(kind, 'config')}>
          配置参数
        </button>
      );
    }
    if (isInstalledPlugin(entry)) {
      if (kind === 'onlyoffice') {
        const stopped = entry.phase === 'stopped';
        return <button className="btn sm" type="button" onClick={() => void runAction(kind, stopped ? 'start' : 'stop')}>{stopped ? '启动服务' : '停止服务'}</button>;
      }
      return <button className="btn sm" type="button" onClick={() => void runAction(kind, 'recheck')}>重新检查</button>;
    }
    return <button className="btn sm primary" type="button" onClick={() => void runAction(kind, 'install')}>{entry.phase === 'error' ? '重试下载' : '立即安装'}</button>;
  }

  async function handleDetectConfigDraft() {
    if (!selected || !isLspPluginKind(selected) || cfgBusy) return;
    setCfgBusy(true);
    setCfgBanner(null);
    try {
      const detected = await detectPluginConfigDraft(selected);
      const keys = Object.keys(detected || {});
      if (keys.length === 0) {
        setCfgBanner({ tone: 'warn', text: '未在本机环境变量或常见安装位置探测到候选路径，请手动填写或点击「选择目录/文件」。' });
      } else {
        setCfgDraft(prev => ({ ...cleanPluginConfigValues(detected), ...Object.fromEntries(Object.entries(cleanPluginConfigValues(prev)).filter(([, v]) => v.trim())) }));
        setCfgBanner({ tone: 'warn', text: '已将探测到的本机候选路径填入表单草稿（尚未生效）；请核对或改为您的自定义目录后点击「保存配置」。' });
      }
    } catch (e) {
      setCfgBanner({ tone: 'err', text: `探测候选路径失败：${String(e)}` });
    } finally {
      setCfgBusy(false);
    }
  }

  async function handlePickFieldPath(fieldKey: string, fieldKind: 'directory' | 'file') {
    try {
      if (fieldKind === 'directory') {
        const chosen = await invoke<string | null>('pick_project_directory');
        if (chosen) {
          setCfgDraft(prev => editPluginConfigValue(selected ?? '', prev, fieldKey, cleanPluginPath(chosen)));
          setCfgErrors(prev => { const next = { ...prev }; delete next[fieldKey]; return next; });
        }
      } else {
        const files = await invoke<string[]>('pick_local_files');
        if (Array.isArray(files) && files[0]) {
          setCfgDraft(prev => editPluginConfigValue(selected ?? '', prev, fieldKey, cleanPluginPath(files[0]!)));
          setCfgErrors(prev => { const next = { ...prev }; delete next[fieldKey]; return next; });
        }
      }
    } catch (e) {
      setCfgBanner({ tone: 'err', text: `打开系统选择器失败：${String(e)}` });
    }
  }

  async function handleSavePluginConfig() {
    if (!selected || !isLspPluginKind(selected) || cfgBusy) return;
    setCfgBusy(true);
    setCfgBanner(null);
    try {
      const res = await savePluginConfig(selected, cfgDraft);
      setCfgState(res.config);
      setCfgErrors(res.config.errors ?? {});
      if (!res.saved) {
        setCfgBanner({
          tone: 'err',
          text: res.config.requiresConfig && !res.config.configured
            ? '请先填写必填配置项后再保存（不使用隐式默认路径）。'
            : '部分路径或版本未通过校验，请按下方红色提示修正后重新保存。',
        });
        return;
      }
      setCfgDraft(cleanPluginConfigValues(res.config.values ?? {}));
      setCfgBanner({
        tone: 'ok',
        text: '配置已保存并即时生效（已自动清理旧索引缓存，下次在编码区跳转将按新配置解析依赖）。',
      });
    } catch (e) {
      setCfgBanner({ tone: 'err', text: `保存配置失败：${String(e)}` });
    } finally {
      setCfgBusy(false);
    }
  }

  const selectedMeta = selected ? PLUGIN_META[selected] : null;
  const selectedEntry = selected ? snapshot[selected] : null;

  return (
    <div className="plug-workspace" data-cr157="settings-plugins">
      <div className="plug-toolbar">
        <div className="plug-tabs" role="tablist" aria-label="插件筛选">
          <button className="plug-tab" type="button" role="tab" aria-selected={tab === 'installed'} onClick={() => setTab('installed')}>
            已安装 <span className="plug-tab-count">{installedCount}</span>
          </button>
          <button className="plug-tab" type="button" role="tab" aria-selected={tab === 'available'} onClick={() => setTab('available')}>
            未安装 <span className="plug-tab-count">{availableCount}</span>
          </button>
          <button className="plug-tab" type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>
            全部 <span className="plug-tab-count">{categoryScoped.length}</span>
          </button>
        </div>
        <div className="plug-cats" role="group" aria-label="插件类型筛选">
          <button className={`plug-cat-btn ${category === 'all' ? 'is-active' : ''}`} type="button" onClick={() => setCategory('all')}>全部类型</button>
          <button className={`plug-cat-btn ${category === 'lsp' ? 'is-active' : ''}`} type="button" onClick={() => setCategory('lsp')}>代码语言分析</button>
          <button className={`plug-cat-btn ${category === 'kb' ? 'is-active' : ''}`} type="button" onClick={() => setCategory('kb')}>文档与知识</button>
        </div>
        <div className="plug-search-wrap">
          <Icon name="search" size={13} aria-hidden="true" />
          <input className="plug-search" type="search" placeholder="搜索插件名称或能力…" aria-label="搜索插件" value={query} onChange={event => setQuery(event.target.value)} />
        </div>
      </div>

      <div className="plug-scroll" id="plug-scroll">
        <div className="plug-accel-strip">
          <Icon name="zap" size={14} aria-hidden="true" />
          <span>插件统一安装在本机受管目录，<b>全部知识库与编码项目共享</b>；代码语言插件仅做<b>离线静态分析与只读反编译</b>，绝不运行用户项目；GitHub 源复用软件更新同源加速。</span>
          <span className="accel-route-pill">同更新器加速</span>
        </div>

        {filtered.length === 0 ? (
          <div className="plug-empty">
            <b>{query.trim() ? `未找到匹配「${query.trim()}」的插件` : tab === 'available' ? '所有受管插件均已安装' : '当前暂无已安装插件'}</b>
            <p>{query.trim() ? '请检查关键词，或清除搜索查看当前分类下的全部受管插件。' : tab === 'available' ? '当前没有待安装的插件。' : '你可以切换到「未安装」按需下载 ONLYOFFICE 或本地语义模型。'}</p>
            {query.trim()
              ? <button className="btn sm" type="button" onClick={() => setQuery('')}>清除搜索</button>
              : tab !== 'all' ? <button className="btn sm" type="button" onClick={() => setTab(tab === 'available' ? 'installed' : 'available')}>{tab === 'available' ? '查看已安装' : '前往未安装'}</button> : null}
          </div>
        ) : (
          <div className="plug-grid">
            {filtered.map(({ kind, meta, entry }) => {
              const busy = workingPhase(entry.phase);
              const installed = isInstalledPlugin(entry);
              const progress = entry.progress ?? {};
              const total = progress.total ?? 0;
              const done = progress.done ?? 0;
              const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
              return (
                <article
                  key={kind}
                  className={`plug-card ${selected === kind ? 'is-selected' : ''} ${entry.phase === 'error' ? 'is-error' : ''}`}
                  data-open-detail={kind}
                  tabIndex={0}
                  role="button"
                  aria-label={`查看 ${meta.name} 详情`}
                  onClick={event => { if ((event.target as HTMLElement).closest('button')) return; void runAction(kind, 'detail'); }}
                  onKeyDown={event => { if (event.target !== event.currentTarget) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void runAction(kind, 'detail'); } }}
                >
                  <div className="plug-card-head">
                    <div className={`plug-logo ${meta.logoClass}`}>{meta.logoSvg}</div>
                    <div className="plug-title-wrap">
                      <div className="plug-title-row">
                        <h3>{meta.shortName}</h3>
                        <span className="plug-ver">{entry.version || meta.versionLabel}</span>
                      </div>
                      <div className="plug-subtitle">{meta.subtitle}</div>
                    </div>
                    <span className="plug-badge" data-state={entry.phase}><span className="dot" />{phaseText(kind, entry)}</span>
                  </div>
                  <p className="plug-desc">{meta.description}</p>
                  <div className="plug-tags">
                    <span className="plug-tag">{meta.category}</span>
                    <span className="plug-tag">{meta.scope}</span>
                    <span className="plug-tag">{meta.sizeShort}</span>
                    <span className={`plug-tag ${meta.githubAccel ? 'accel' : ''}`}>{meta.githubAccel && <Icon name="zap" size={11} />}{meta.sourceTag}</span>
                  </div>
                  {busy && (entry.phase === 'downloading' || entry.phase === 'extracting') && (
                    <div className="plug-card-progress" role="status">
                      <div className="plug-progress-top">
                        <span>{entry.phase === 'extracting' ? '解包与校验' : '正在下载'}{progress.file ? ` · ${progress.file}` : ''}</span>
                        <b>{total > 0 ? `${percent}%` : ''}</b>
                      </div>
                      <div className="plug-bar"><span style={{ width: `${total > 0 ? percent : 0}%` }} /></div>
                      <div className="plug-progress-sub">
                        <span>{total > 0 ? `${mb(done)} / ${mb(total)} MB${speedText(progress.speed) ? ' · ' + speedText(progress.speed) : ''}` : (entry.phase === 'extracting' ? '正在解包并校验组件' : '')}</span>
                        <span>{progress.url ? shortUrl(progress.url) : ''}</span>
                      </div>
                    </div>
                  )}
                  {entry.phase === 'error' && entry.error && <div className="plug-card-error" role="alert">{entry.error}</div>}
                  <div className="plug-card-foot">
                    <span className="plug-foot-meta">
                      {meta.group === 'lsp'
                        ? (entry.phase === 'needs_config'
                            ? (entry.configSummary || '待配置工具链 / 仓库路径（不使用默认 .m2）')
                            : installed
                              ? (entry.configurable && entry.configured && entry.configSummary ? entry.configSummary : '静态分析已就绪 · 零代码执行')
                              : '按需安装 · 编码区支持包内类跳转')
                        : (installed ? '本机受管组件 · 全部知识库可用' : '按需安装 · 一次安装全库共享')}
                    </span>
                    <div className="plug-foot-actions">
                      <button className="btn sm ghost" type="button" onClick={() => void runAction(kind, 'detail')}>详情</button>
                      {entry.configurable && entry.phase !== 'needs_config' && (
                        <button className="btn sm" type="button" data-config-plugin={kind} onClick={() => void runAction(kind, 'config')}>
                          配置
                        </button>
                      )}
                      {cardPrimary(kind, entry)}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {selected && selectedMeta && selectedEntry && (
        <div className="plug-drawer-backdrop" onClick={event => { if (event.target === event.currentTarget) { setSelected(null); setConfirmRemove(null); } }}>
          <aside className="plug-drawer" role="region" aria-label={`${selectedMeta.name} 插件详情`} ref={drawerRef}>
            <header className="plug-drawer-head">
              <div className="plug-drawer-crumb">插件 <span>/</span> <b>{selectedMeta.shortName}</b></div>
              <button className="btn sm ghost" type="button" onClick={() => { setSelected(null); setConfirmRemove(null); }}>关闭</button>
            </header>
            <div className="plug-drawer-scroll">
              <div className="plug-detail-hero">
                <div className={`plug-logo lg ${selectedMeta.logoClass}`}>{selectedMeta.logoSvg}</div>
                <div className="plug-detail-hero-info">
                  <h3>
                    {selectedMeta.name}
                    <span className="plug-badge" data-state={selectedEntry.phase}><span className="dot" />{phaseText(selected, selectedEntry)}</span>
                  </h3>
                  <p>{selectedMeta.subtitle} · {selectedEntry.version || selectedMeta.versionLabel}</p>
                </div>
              </div>

              <div className="plug-detail-actions">
                {isInstalledPlugin(selectedEntry) ? (
                  <>
                    {selectedEntry.configurable && (
                      <button className={`btn ${selectedEntry.phase === 'needs_config' ? 'primary' : ''}`} type="button" onClick={() => setFocusConfigSeq(n => n + 1)}>
                        配置参数
                      </button>
                    )}
                    {selectedMeta.hasServiceControl && (
                      <button className="btn" type="button" disabled={workingPhase(selectedEntry.phase)} onClick={() => void runAction(selected, selectedEntry.phase === 'stopped' ? 'start' : 'stop')}>
                        {selectedEntry.phase === 'stopped' ? '启动文档服务' : '停止文档服务'}
                      </button>
                    )}
                    <button className="btn" type="button" disabled={workingPhase(selectedEntry.phase)} onClick={() => void runAction(selected, 'recheck')}>重新检查</button>
                    <button className="btn" type="button" disabled={workingPhase(selectedEntry.phase)} onClick={() => void runAction(selected, 'reveal')}>打开安装目录</button>
                    <button className="btn danger" type="button" disabled={workingPhase(selectedEntry.phase)} onClick={() => void runAction(selected, 'ask-remove')}>卸载</button>
                  </>
                ) : (
                  <>
                    <button className="btn primary" type="button" disabled={workingPhase(selectedEntry.phase)} onClick={() => void runAction(selected, 'install')}>
                      {workingPhase(selectedEntry.phase) ? `${phaseText(selected, selectedEntry)}…` : selectedEntry.phase === 'error' ? '重试下载' : '立即安装'}
                    </button>
                    <button className="btn" type="button" disabled>打开安装目录</button>
                  </>
                )}
              </div>

              {confirmRemove === selected && (
                <div className="plug-confirm" role="alert">
                  <span>
                    {selectedMeta.group === 'lsp'
                      ? <>卸载语言插件 <b>{selectedMeta.shortName}</b>？不会影响任何项目源码，编码区将回落至语法索引。</>
                      : <>卸载受管插件 <b>{selectedMeta.shortName}</b>？知识库原件与索引均会保留。</>}
                  </span>
                  <div className="plug-confirm-btns">
                    <button className="btn sm" type="button" onClick={() => void runAction(selected, 'cancel-remove')}>取消</button>
                    <button className="btn sm danger" type="button" onClick={() => void runAction(selected, 'confirm-remove')}>确认卸载</button>
                  </div>
                </div>
              )}

              {notice[selected] && <div className="plug-accel-strip" role="status" style={{ margin: 0 }}><Icon name="check" size={13} /><span>{notice[selected]}</span></div>}
              {revealError[selected] && <div className="plug-card-error" role="alert">{revealError[selected]}</div>}

              {(selectedEntry.phase === 'downloading' || selectedEntry.phase === 'extracting') && (() => {
                const progress = selectedEntry.progress ?? {};
                const total = progress.total ?? 0;
                const done = progress.done ?? 0;
                const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
                return (
                  <section className="plug-section plug-download-box" role="status">
                    <h4>
                      <span>下载与安装进度</span>
                      <span className="plug-badge" data-state={selectedEntry.phase}>{total > 0 ? `${percent}%` : phaseText(selected, selectedEntry)}</span>
                    </h4>
                    <div className="plug-progress-top">
                      <span>{progress.file || '准备中'}</span>
                      <b>{total > 0 ? `${mb(done)} / ${mb(total)} MB` : ''}</b>
                    </div>
                    <div className="plug-bar"><span style={{ width: `${total > 0 ? percent : 0}%` }} /></div>
                    <div className="plug-progress-sub">
                      <span>当前线路：{progress.url ? shortUrl(progress.url) : '按候选源顺序尝试中'}</span>
                      <span>{speedText(progress.speed) || '校验中'}</span>
                    </div>
                    <div className="plug-progress-note">下载任务在后台保持，切换设置页或关闭弹窗不会中断；完成后执行 SHA-256 校验。</div>
                  </section>
                );
              })()}

              {selectedEntry.phase === 'error' && selectedEntry.error && <div className="plug-card-error" role="alert">{selectedEntry.error}</div>}

              {selectedMeta.group === 'lsp' && cfgState?.configurable && (
                <section className="plug-section plug-config-box" ref={configSectionRef} data-cr170="plugin-config-panel">
                  <div className="plug-cfg-head">
                    <h4>
                      <span>插件参数配置</span>
                      <span
                        className="plug-badge"
                        data-state={!cfgState.valid && cfgState.configured ? 'error' : cfgState.configured ? 'ready' : cfgState.requiresConfig ? 'needs_config' : 'missing'}
                      >
                        {!cfgState.valid && cfgState.configured
                          ? '配置待修正'
                          : cfgState.configured
                            ? '已配置生效'
                            : cfgState.requiresConfig
                              ? '待配置（必填）'
                              : '可选配置'}
                      </span>
                    </h4>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={cfgBusy}
                      onClick={() => void handleDetectConfigDraft()}
                      title="扫描本机环境变量或常见安装路径填入输入框草稿，需核对并点击保存后才会生效"
                    >
                      扫描本机候选填入草稿
                    </button>
                  </div>
                  <div className="plug-section-lead">
                    {cfgState.requiresConfig
                      ? '指定 JDK 与 Maven settings.xml 即可读取其中的仓库配置，无需重复填写。高级仓库覆盖优先于 settings.xml；不使用隐式 .m2。'
                      : '优先沿用项目和语言服务自身的配置；只有自动识别不适用时才填写以下可选覆盖，无需逐项填写。'}
                  </div>

                  {(cfgState.detectedJdkVersion || cfgState.resolvedMavenRepo) && (
                    <div className="plug-cfg-resolved" role="status">
                      {cfgState.detectedJdkVersion && <span><b>已校验 JDK：</b>{cfgState.detectedJdkVersion}</span>}
                      {cfgState.resolvedMavenRepo && <span><b>生效 Maven 仓库：</b><code>{cleanPluginPath(cfgState.resolvedMavenRepo)}</code></span>}
                    </div>
                  )}

                  {cfgBanner && (
                    <div className={`plug-cfg-banner is-${cfgBanner.tone}`} role="status">
                      {cfgBanner.text}
                    </div>
                  )}

                  <div className="plug-cfg-fields">
                    {[false, true].map(advanced => {
                      const fields = cfgState.fields.filter(field => (selected === 'lsp-java' && JAVA_ADVANCED_CONFIG_KEYS.has(field.key)) === advanced);
                      if (!fields.length) return null;
                      const content = fields.map(field => {
                      const val = cfgDraft[field.key] ?? '';
                      const fieldErr = cfgErrors[field.key];
                      return (
                        <div key={field.key} className={`plug-cfg-field ${fieldErr ? 'has-error' : ''}`}>
                          <label className="plug-cfg-label" htmlFor={`plug-cfg-${field.key}`}>
                            <span>{field.label}</span>
                            {field.required && <span className="plug-cfg-req">必填</span>}
                          </label>
                          <div className="plug-cfg-input-row">
                            <input
                              id={`plug-cfg-${field.key}`}
                              data-cfg-key={field.key}
                              className="plug-cfg-input"
                              type="text"
                              inputMode={field.kind === 'number' ? 'numeric' : 'text'}
                              placeholder={field.placeholder}
                              value={val}
                              onChange={event => {
                                const nextVal = cleanPluginPath(event.target.value);
                                setCfgDraft(prev => editPluginConfigValue(selected ?? '', prev, field.key, nextVal));
                                if (selected === 'lsp-java' && field.key === 'mavenSettingsPath') {
                                  setCfgBanner({ tone: 'warn', text: '已清空旧仓库与安装目录覆盖草稿，改用新 settings.xml 解析；保存后生效。如有需要可在高级区重新指定覆盖。' });
                                }
                                if (fieldErr) {
                                  setCfgErrors(prev => { const next = { ...prev }; delete next[field.key]; return next; });
                                }
                              }}
                            />
                            {(field.kind === 'directory' || field.kind === 'file') && (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => void handlePickFieldPath(field.key, field.kind === 'directory' ? 'directory' : 'file')}
                              >
                                {field.kind === 'directory' ? '选择目录' : '选择文件'}
                              </button>
                            )}
                          </div>
                          {fieldErr && <div className="plug-cfg-err" role="alert">{fieldErr}</div>}
                          <div className="plug-cfg-help">{field.help}</div>
                        </div>
                      );
                      });
                      return advanced ? <details key="advanced" className="plug-cfg-advanced" open={fields.some(field => Boolean(cfgErrors[field.key])) || undefined}>
                        <summary>高级覆盖（仅在自动解析不适用时）{cfgDraft.mavenLocalRepo?.trim() ? ' · 已有仓库覆盖' : ''}</summary>
                        {content}
                      </details> : <div key="basic">{content}</div>;
                    })}
                  </div>

                  {cfgState.warnings.length > 0 && (
                    <div className="plug-cfg-warn-list">
                      {cfgState.warnings.map(w => (
                        <div key={w} className="plug-cfg-banner is-warn">{w}</div>
                      ))}
                    </div>
                  )}

                  <div className="plug-cfg-actions">
                    <button
                      type="button"
                      className="btn sm primary"
                      data-save-plugin-config={selected}
                      disabled={cfgBusy}
                      onClick={() => void handleSavePluginConfig()}
                    >
                      {cfgBusy ? '正在校验并保存…' : '保存配置'}
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={cfgBusy}
                      onClick={() => {
                        setCfgDraft({});
                        setCfgErrors({});
                        setCfgBanner({ tone: 'warn', text: '已清空当前输入框草稿；点击「保存配置」才会提交更改。' });
                      }}
                    >
                      清空输入框
                    </button>
                  </div>
                </section>
              )}

              {selectedMeta.group === 'lsp' && selectedEntry.envSummary && (
                <section className="plug-section">
                  <h4>静态只读与环境检测</h4>
                  <div className="plug-section-lead">{selectedEntry.envSummary}</div>
                </section>
              )}

              <section className="plug-section">
                <h4>
                  <span>下载源与加速策略</span>
                  <span className={`plug-tag ${selectedMeta.githubAccel ? 'accel' : ''}`}>{selectedMeta.githubAccel ? '同软件更新加速' : '官方镜像源'}</span>
                </h4>
                <div className="plug-section-lead">
                  {selectedMeta.githubAccel
                    ? '含 GitHub 资源的安装包与解包工具统一复用软件更新器加速策略：直连优先，失败自动回退内置加速镜像；传输线路仅负责搬运，落盘前严格校验 SHA-256。'
                    : '模型与推理运行时优先从国内镜像拉取，失败自动回退官方源，落盘前逐文件核验 SHA-256。'}
                </div>
                <div className="plug-route-list">
                  {selectedMeta.routes.map(route => (
                    <div key={route.label} className={`plug-route-row ${selectedEntry.progress?.url && route.url.startsWith(selectedEntry.progress.url) ? 'is-active' : ''}`}>
                      <div className="plug-route-main">
                        <b>{route.label}</b>
                        <code>{route.url}</code>
                      </div>
                      <span className={`plug-route-status ${selectedEntry.phase === 'error' ? 'fail' : ''}`}>{selectedEntry.phase === 'error' ? '已尝试' : '可按序尝试'}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="plug-section">
                <h4>能力与影响范围</h4>
                <ul className="plug-cap-list">
                  {selectedMeta.capabilities.map(item => <li key={item}><Icon name="check" size={13} /><span>{item}</span></li>)}
                </ul>
              </section>

              <section className="plug-section">
                <h4>组件与许可信息</h4>
                <dl className="plug-meta">
                  <dt>版本</dt><dd><code>{selectedEntry.version || selectedMeta.versionLabel}</code></dd>
                  <dt>适用范围</dt><dd>{selectedMeta.scope}（统一管理，不在单个知识库重复展示）</dd>
                  <dt>预计占用</dt><dd>{selectedMeta.sizeDetail}</dd>
                  <dt>校验策略</dt><dd>下载完成后执行 SHA-256 完整性校验</dd>
                  <dt>开源许可</dt><dd>{selectedMeta.license}</dd>
                  <dt>Logo 归属</dt><dd>{selectedMeta.logoNote}</dd>
                  <dt>安装位置</dt><dd><code>{selectedEntry.dir || '检测中…'}</code></dd>
                </dl>
              </section>
            </div>
          </aside>
        </div>
      )}
      {activeTaskCount > 0 && <span className="plug-task-indicator" hidden>{activeTaskCount}</span>}
    </div>
  );
}
