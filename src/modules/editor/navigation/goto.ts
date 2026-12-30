/**
 * goto.ts —— 跳转编排（纯逻辑 + CodeMirror 扩展装配）。
 *
 * - gotoDefinitionAt(deps, offset)：0 → 「未找到定义」；1 → openAt；N → 打开多目标选择器；
 *   >20 → 「匹配过多，请更精确」；不支持语言 → 「当前文件类型暂不支持跳转」。
 * - 历史：跳转前记录起点、跳转后记录目标，供 historyBack/Forward 使用。
 * - 多目标选择器通过 onGotoPicker 通知宿主渲染 GotoPopup；pickGotoTarget/closeGotoPicker 供宿主回调。
 * - navigationExtension(opts)：把 Ctrl 悬停下划线装饰、mousedown 跳转挂到 CodeMirror；
 *   索引懒加载并缓存 Promise；只读导航，不 dispatch 文档变更。
 */
import { EditorView, ViewPlugin, Decoration } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { isNavGesture, isImplementationGesture, onNavModifier } from "./modifier";
import { sharedIndex } from "./symbols";
import type { SymbolDef, SymbolIndex, TypeTarget } from "./symbols";
import { historyOf } from "./history";
import type { GotoTarget } from "./GotoPopup";
import { adjustNavOffsetForAnnotation, hasLspBackend, lspHover, lspNavigate, type LspLocationTarget, type LspNavResult } from "./lspClient";
import "./navigation.css";

export interface GotoDeps {
  index: () => Promise<SymbolIndex>;
  openAt: (path: string, line: number, col?: number) => void;
  notify: (msg: string, kind?: "info" | "warn") => void;
  currentPath: () => string | null;
  currentScope?: () => string;
  currentText?: () => string | null;
}

let requestGeneration = 0;
let pickerIsCurrent: (() => boolean) | null = null;

export function invalidateNavigation(): void {
  requestGeneration++;
  closeGotoPicker();
  closeLspHover();
}

function captureNavigation(deps: GotoDeps) {
  const generation = ++requestGeneration;
  const path = deps.currentPath();
  const scope = deps.currentScope?.();
  const readText = deps.currentText ?? (() => textProvider?.() ?? null);
  const text = readText();
  const isCurrent = () => generation === requestGeneration && path === deps.currentPath() && scope === deps.currentScope?.() && text === readText();
  return { path, text, isCurrent };
}

async function indexForNavigation(deps: GotoDeps, isCurrent: () => boolean, message: string): Promise<SymbolIndex> {
  const timer = setTimeout(() => { if (isCurrent()) deps.notify(message, "info"); }, 200);
  try { return await deps.index(); }
  finally { clearTimeout(timer); }
}

/* ---------------- 文本来源（由扩展在视图创建时注入） ---------------- */

let textProvider: (() => string | null) | null = null;

/** 注册当前编辑缓冲的文本来源（扩展内部使用；宿主通常无需调用）。 */
export function setGotoTextProvider(fn: (() => string | null) | null): void {
  textProvider = fn;
}

/* ---------------- 多目标选择器通道 ---------------- */

export interface GotoPickerState {
  open: boolean;
  title: string;
  targets: GotoTarget[];
  sourceNote?: string;
}

export interface LspHoverTooltipState {
  open: boolean;
  x: number;
  y: number;
  engineLabel: string;
  signature: string;
  documentation: string;
}

type HoverListener = (state: LspHoverTooltipState) => void;
const hoverListeners = new Set<HoverListener>();
let hoverState: LspHoverTooltipState = { open: false, x: 0, y: 0, engineLabel: "", signature: "", documentation: "" };

export function onLspHover(fn: HoverListener): () => void {
  hoverListeners.add(fn);
  try { fn(hoverState); } catch { /* 忽略首次回调异常 */ }
  return () => { hoverListeners.delete(fn); };
}

function emitHover(next: LspHoverTooltipState): void {
  hoverState = next;
  for (const fn of Array.from(hoverListeners)) {
    try { fn(next); } catch { /* 忽略 */ }
  }
}

export function closeLspHover(): void {
  if (!hoverState.open) return;
  emitHover({ open: false, x: 0, y: 0, engineLabel: "", signature: "", documentation: "" });
}

type PickerListener = (state: GotoPickerState) => void;
const pickerListeners = new Set<PickerListener>();
let pickerState: GotoPickerState = { open: false, title: "", targets: [] };
let lastOpenAt: ((path: string, line: number, col?: number) => void) | null = null;

/** 订阅选择器状态；返回取消订阅函数。宿主用它驱动 <GotoPopup>。 */
export function onGotoPicker(fn: PickerListener): () => void {
  pickerListeners.add(fn);
  try {
    fn(pickerState);
  } catch {
    /* 忽略订阅者首次回调异常 */
  }
  return () => {
    pickerListeners.delete(fn);
  };
}

function emitPicker(state: GotoPickerState): void {
  if (state.open) closeLspHover();
  pickerState = state;
  for (const fn of Array.from(pickerListeners)) {
    try {
      fn(state);
    } catch {
      /* 单个订阅异常不外抛 */
    }
  }
}

/** 宿主在 GotoPopup 的 onPick 中调用：记录目标位置并打开。 */
export function pickGotoTarget(target: GotoTarget): void {
  try {
    if (!pickerState.open || !pickerState.targets.includes(target)) return;
    if (pickerIsCurrent && !pickerIsCurrent()) { closeGotoPicker(); return; }
    historyOf(target.path, target.line, target.col);
    const open = lastOpenAt;
    closeGotoPicker();
    if (open) open(target.path, target.line, target.col);
  } catch {
    /* 静默降级 */
  }
}

/** 宿主在 GotoPopup 的 onClose / 遮罩关闭中调用。 */
export function closeGotoPicker(): void {
  pickerIsCurrent = null;
  if (!pickerState.open) return;
  emitPicker({ open: false, title: "", targets: [] });
}

/* ---------------- 工具 ---------------- */

function lineColOfOffset(text: string, offset: number): { line: number; col: number } {
  const limit = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let start = 0;
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      start = i + 1;
    }
  }
  return { line, col: limit - start + 1 };
}

function wordRange(text: string, offset: number): { word: string; start: number; end: number } | null {
  const isId = (c: string): boolean => /[A-Za-z0-9_$]/.test(c);
  if (offset < 0 || offset > text.length) return null;
  let start = adjustNavOffsetForAnnotation(text, offset);
  if (start > 0 && isId(text[start - 1])) start--;
  else if (!(start < text.length && isId(text[start]))) return null;
  let end = start;
  while (start > 0 && isId(text[start - 1])) start--;
  while (end < text.length && isId(text[end])) end++;
  if (end <= start) return null;
  return { word: text.slice(start, end), start, end };
}

type ResolveResult = SymbolDef[] & { tooMany?: boolean };

function toTarget(def: SymbolDef): GotoTarget {
  const preview = (def as SymbolDef & { preview?: string }).preview ?? "";
  return { name: def.name, kind: def.kind, path: def.path, line: def.line, col: def.col, preview };
}

/** CR-094：继承关系目标 → 选择器条目，附带「直接实现 / 间接实现 / 父类型」标注。 */
function typeTargetToGoto(t: TypeTarget): GotoTarget {
  const note =
    t.relation === "super" ? "父类型" : t.relation === "indirect" ? `间接 · 经 ${t.via ?? "中间类"}` : "直接实现";
  return { ...toTarget(t), note };
}

/** CR-160：LSP 目标 → 统一多目标选择器条目（保留外部库与反编译标记）。 */
function lspTargetToGoto(t: LspLocationTarget): GotoTarget {
  const note = t.packageLabel
    ? t.packageLabel
    : t.relation === "direct"
      ? "语义实现"
      : t.relation === "reference"
        ? "语义引用"
        : t.relation === "super"
          ? "类型定义"
          : undefined;
  return {
    name: t.name,
    kind: t.kind,
    path: t.path,
    displayPath: t.displayPath,
    isExternal: t.isExternal,
    isDecompiled: t.isDecompiled,
    packageLabel: t.packageLabel ?? undefined,
    line: t.line,
    col: t.col,
    preview: t.preview,
    note,
  };
}

function sameOriginLocation(path: string, originLine: number, target: LspLocationTarget): boolean {
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/^\/\/?\?\//, "").toLowerCase();
  return norm(path) === norm(target.path) && Math.abs(originLine - target.line) <= 1;
}

function buildMissMessage(scope: string, lspRes: LspNavResult | null): string {
  if (!scope) return "未找到定义";
  if (lspRes?.status === "needs_config") {
    return lspRes.message || "未找到定义：当前语言分析插件尚未完成路径配置（如 JDK 17+ / Maven 本地仓库），请点击底部「配置插件」设置";
  }
  if (lspRes?.status === "indexing") {
    return lspRes.message || "语言分析服务正在后台建立项目与依赖包索引，请稍候几秒再试";
  }
  if (lspRes?.status === "degraded") {
    return lspRes.message ? `未找到定义（${lspRes.message}）` : "未找到定义（语言分析服务异常，请查看「设置 → 插件管理」中的插件状态）";
  }
  if (lspRes?.status === "uninstalled") {
    return lspRes.message || "未找到定义：尚未安装对应语言分析插件，请在「设置 → 插件管理」安装";
  }
  if (lspRes?.status === "unsupported") {
    return lspRes.message || "未找到定义：当前文件类型暂无可用语言分析插件";
  }
  if (lspRes?.engineReady) {
    return "未找到定义（项目源码与当前已配置的本地依赖仓库中均未定位到该符号，请确认对应依赖包已缓存在本地仓库）";
  }
  if (!lspRes) {
    return "未找到定义（语言分析服务调用失败，请稍后重试；如持续失败请检查「设置 → 插件管理」中的语言插件状态）";
  }
  return "未找到定义（语言分析服务尚未就绪，请稍候再试；如持续失败请检查「设置 → 插件管理」中的语言插件安装与配置）";
}

/* ---------------- 跳转编排 ---------------- */

export async function gotoDefinitionAt(deps: GotoDeps, offset: number): Promise<void> {
  const { path, text, isCurrent } = captureNavigation(deps);
  try {
    if (!path) {
      deps.notify("未找到定义", "warn");
      return;
    }
    const effectiveOffset = text != null ? adjustNavOffsetForAnnotation(text, offset) : offset;
    const scope = deps.currentScope?.() ?? "";
    let lspRes: LspNavResult | null = null;
    if (hasLspBackend() && scope && text != null) {
      // 注解点击按原位置发出；JDT.LS 对 '@' 与注解名两个锚点的解析会随项目导入状态变化，
      // 由后端在空结果时自动改查另一个锚点，前端不再预先偏移。
      lspRes = await lspNavigate(scope, path, text, offset, "definition");
      if (!isCurrent()) return;
      if (lspRes?.engineReady) {
        const origin = lineColOfOffset(text, effectiveOffset);
        let targets = lspRes.targets;
        let titlePrefix = "跳转到定义";
        // 光标已经在定义本身时，自动转为查实现或引用（贴合 IDE 习惯）
        if (targets.length === 1 && sameOriginLocation(path, origin.line, targets[0]!)) {
          const implRes = await lspNavigate(scope, path, text, effectiveOffset, "implementation");
          if (!isCurrent()) return;
          if (implRes?.engineReady && implRes.targets.length > 0) {
            targets = implRes.targets;
            titlePrefix = "方法 / 类型实现";
          } else {
            const refRes = await lspNavigate(scope, path, text, effectiveOffset, "references");
            if (!isCurrent()) return;
            if (refRes?.engineReady && refRes.targets.length > 0) {
              targets = refRes.targets;
              titlePrefix = "引用位置";
            }
          }
        }
        if (targets.length > 0) {
          lastOpenAt = deps.openAt;
          historyOf(path, origin.line, origin.col);
          if (targets.length === 1) {
            const t = targets[0]!;
            historyOf(t.path, t.line, t.col);
            deps.openAt(t.path, t.line, t.col);
            return;
          }
          pickerIsCurrent = isCurrent;
          emitPicker({
            open: true,
            title: `${titlePrefix}（${targets.length} 处 · LSP 语义）`,
            sourceNote: "LSP 语义精确匹配 · 含项目内源码与外部依赖包",
            targets: targets.map(lspTargetToGoto),
          });
          return;
        }
      }
    }
    const index = await indexForNavigation(deps, isCurrent, "正在查找定义…");
    if (!isCurrent()) return;
    if (!index.supports(path)) {
      deps.notify("当前文件类型暂不支持跳转", "warn");
      return;
    }
    if (text == null) {
      deps.notify("未找到定义", "warn");
      return;
    }
    const defs = index.resolve(text, path, effectiveOffset) as ResolveResult;
    if (defs.tooMany) {
      deps.notify("匹配过多，请更精确", "warn");
      return;
    }
    if (!defs.length) {
      deps.notify(buildMissMessage(scope, lspRes), "warn");
      return;
    }

    lastOpenAt = deps.openAt;
    const origin = lineColOfOffset(text, effectiveOffset);
    historyOf(path, origin.line, origin.col);

    if (defs.length === 1) {
      const target = defs[0];
      historyOf(target.path, target.line, target.col);
      deps.openAt(target.path, target.line, target.col);
      return;
    }
    pickerIsCurrent = isCurrent;
    emitPicker({
      open: true,
      title: `跳转到定义（${defs.length} 处）`,
      sourceNote: "基于语法索引，可能不全（安装语言插件可精准跳包内类）",
      targets: defs.map(toTarget),
    });
  } catch {
    if (!isCurrent()) return;
    try {
      deps.notify("定义查询失败，当前文档仍可编辑", "warn");
    } catch {
      /* 提示失败也不得抛到编辑器外 */
    }
  }
}

/* ---------------- CR-094：实现类 / 父类型跳转 ---------------- */

/** 取光标处的标识符并交给查询函数，统一处理 0/1/N 三种结果。 */
async function gotoRelation(
  deps: GotoDeps,
  offset: number,
  query: (index: SymbolIndex, word: string, path: string) => TypeTarget[],
  labels: { empty: (word: string) => string; title: (word: string, count: number) => string }
): Promise<void> {
  const { path, text, isCurrent } = captureNavigation(deps);
  try {
    if (!path) {
      deps.notify(labels.empty(""), "warn");
      return;
    }
    const index = await indexForNavigation(deps, isCurrent, "正在查找类型关系…");
    if (!isCurrent()) return;
    if (!index.supports(path)) {
      deps.notify("当前文件类型暂不支持跳转", "warn");
      return;
    }
    if (text == null) {
      deps.notify(labels.empty(""), "warn");
      return;
    }
    const word = wordRange(text, offset);
    if (!word) {
      deps.notify(labels.empty(""), "warn");
      return;
    }
    const definition = index.resolve(text, path, offset);
    if (definition.some(target => target.kind === "method") && !definition.some(target => ["class", "interface", "enum", "struct", "record", "type", "object", "protocol"].includes(target.kind))) {
      deps.notify("暂不支持方法级实现或父类型查询，请在类型名称处重试", "warn");
      return;
    }
    const targets = query(index, word.word, path);
    if (!targets.length) {
      // 精度边界必须可见：不能静默给出「没有实现」的错觉。
      const note = index.precisionFor(path);
      deps.notify(note ? `${labels.empty(word.word)}（${note}）` : labels.empty(word.word), "warn");
      return;
    }

    lastOpenAt = deps.openAt;
    const origin = lineColOfOffset(text, offset);
    historyOf(path, origin.line, origin.col);

    if (targets.length === 1) {
      const t = targets[0]!;
      historyOf(t.path, t.line, t.col);
      deps.openAt(t.path, t.line, t.col);
      return;
    }
    pickerIsCurrent = isCurrent;
    emitPicker({ open: true, title: labels.title(word.word, targets.length), targets: targets.map(typeTargetToGoto) });
  } catch {
    if (!isCurrent()) return;
    try {
      deps.notify("类型关系查询失败，当前文档仍可编辑", "warn");
    } catch {
      /* 提示失败也不得抛到编辑器外 */
    }
  }
}

/** Ctrl+Alt+B：跳转到实现类 / 子类（含间接继承，标注在条目上）。 */
export async function gotoImplementationsAt(deps: GotoDeps, offset: number): Promise<void> {
  const { path, text, isCurrent } = captureNavigation(deps);
  const scope = deps.currentScope?.() ?? "";
  if (hasLspBackend() && scope && path && text != null) {
    try {
      const lspRes = await lspNavigate(scope, path, text, offset, "implementation");
      if (!isCurrent()) return;
      if (lspRes?.engineReady) {
        const targets = lspRes.targets;
        if (targets.length > 0) {
          lastOpenAt = deps.openAt;
          const origin = lineColOfOffset(text, offset);
          historyOf(path, origin.line, origin.col);
          if (targets.length === 1) {
            const t = targets[0]!;
            historyOf(t.path, t.line, t.col);
            deps.openAt(t.path, t.line, t.col);
            return;
          }
          pickerIsCurrent = isCurrent;
          emitPicker({
            open: true,
            title: `方法 / 类型实现（${targets.length} 处 · LSP 语义）`,
            sourceNote: "LSP 语义精确 · 支持方法级重写与外部依赖包实现",
            targets: targets.map(lspTargetToGoto),
          });
          return;
        }
        deps.notify("未找到实现（LSP 语义查询 · 不含本机未缓存的远程包）", "warn");
        return;
      }
    } catch {
      /* LSP 异常时降级至语法索引 */
    }
  }
  return gotoRelation(deps, offset, (index, word, path) => index.implementationsOf(word, path), {
    empty: (word) => (word ? `未找到 ${word} 的实现` : "未找到实现"),
    title: (word, count) => `${word} 的实现（${count} 处）`,
  });
}

/** Ctrl+U：跳转到父类型（父类 / 接口）。 */
export async function gotoSupertypesAt(deps: GotoDeps, offset: number): Promise<void> {
  const { path, text, isCurrent } = captureNavigation(deps);
  const scope = deps.currentScope?.() ?? "";
  if (hasLspBackend() && scope && path && text != null) {
    try {
      const lspRes = await lspNavigate(scope, path, text, offset, "typeDefinition");
      if (!isCurrent()) return;
      if (lspRes?.engineReady && lspRes.targets.length > 0) {
        lastOpenAt = deps.openAt;
        const origin = lineColOfOffset(text, offset);
        historyOf(path, origin.line, origin.col);
        if (lspRes.targets.length === 1) {
          const t = lspRes.targets[0]!;
          historyOf(t.path, t.line, t.col);
          deps.openAt(t.path, t.line, t.col);
          return;
        }
        pickerIsCurrent = isCurrent;
        emitPicker({
          open: true,
          title: `父类型 / 类型定义（${lspRes.targets.length} 处 · LSP 语义）`,
          sourceNote: "LSP 语义精确 · 含外部依赖包类型",
          targets: lspRes.targets.map(lspTargetToGoto),
        });
        return;
      }
    } catch {
      /* 降级 */
    }
  }
  return gotoRelation(deps, offset, (index, word, path) => index.supertypesOf(word, path), {
    empty: (word) => (word ? `未找到 ${word} 的父类型` : "未找到父类型"),
    title: (word, count) => `${word} 的父类型（${count} 处）`,
  });
}

/* ---------------- CodeMirror 扩展装配 ---------------- */

const setNavDeco = StateEffect.define<DecorationSet>();

const navDecoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setNavDeco)) return effect.value;
    }
    if (tr.docChanged) return Decoration.none;
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** 兜底索引：构建失败时支持全部语言但解析不到定义，避免误报「不支持」。 */
const FALLBACK_INDEX: SymbolIndex = {
  resolve: () => [],
  outline: () => [],
  supports: () => true,
  invalidate: () => {},
  implementationsOf: () => [],
  supertypesOf: () => [],
  precisionFor: () => null,
  typesInFile: () => [],
};

export function navigationExtension(opts: {
  rootUri: () => string;
  openAt: (path: string, line: number, col?: number) => void;
  notify: (msg: string, kind?: "info" | "warn") => void;
  currentPath: () => string | null;
}): Extension {
  let indexRoot = "";
  let indexPromise: Promise<SymbolIndex> | null = null;

  const getIndex = (): Promise<SymbolIndex> => {
    const root = opts.rootUri();
    if (!root) return Promise.resolve(FALLBACK_INDEX);
    if (!indexPromise || indexRoot !== root) {
      indexRoot = root;
      indexPromise = sharedIndex(root).catch(error => {
        indexPromise = null;
        throw error;
      });
    }
    return indexPromise;
  };

  // 每个视图的悬停状态
  const generation = new WeakMap<EditorView, number>();
  const lastDeco = new WeakMap<EditorView, string>();

  const setDeco = (view: EditorView, from: number, to: number): void => {
    const key = `${from}:${to}`;
    if (lastDeco.get(view) === key) return;
    lastDeco.set(view, key);
    try {
      view.dispatch({ effects: setNavDeco.of(Decoration.set([Decoration.mark({ class: "cda-nav-link" }).range(from, to)])) });
    } catch {
      /* 视图销毁等异常不抛 */
    }
  };

  const clearDeco = (view: EditorView): void => {
    if (lastDeco.get(view) === "") return;
    lastDeco.set(view, "");
    try {
      view.dispatch({ effects: setNavDeco.of(Decoration.none) });
    } catch {
      /* 忽略 */
    }
  };

  const handleHover = async (view: EditorView, event: MouseEvent): Promise<void> => {
    try {
      const gen = (generation.get(view) ?? 0) + 1;
      generation.set(view, gen);
      if (!isNavGesture(event)) {
        clearDeco(view);
        closeLspHover();
        return;
      }
      if (event.buttons !== 0) return; // 拖拽选择时不加装饰
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) {
        clearDeco(view);
        closeLspHover();
        return;
      }
      const text = view.state.doc.toString();
      const word = wordRange(text, pos);
      const path = opts.currentPath();
      if (!word || !path) {
        clearDeco(view);
        closeLspHover();
        return;
      }
      // CR-160：若存在 LSP 悬停签名，立即给下划线并展示轻量浮层（不阻塞点击）
      const root = opts.rootUri();
      if (hasLspBackend() && root && !pickerState.open) {
        void lspHover(root, path, text, word.start).then((hover) => {
          if (generation.get(view) !== gen || pickerState.open) return;
          if (hover) {
            setDeco(view, word.start, word.end);
            const x = Math.min(event.clientX + 12, Math.max(12, window.innerWidth - 496));
            const y = Math.min(event.clientY + 18, Math.max(12, window.innerHeight - 236));
            emitHover({
              open: true,
              x,
              y,
              engineLabel: hover.engineLabel,
              signature: hover.signature,
              documentation: hover.documentation,
            });
          }
        });
      }
      const index = await getIndex();
      if (generation.get(view) !== gen) return;
      if (!index.supports(path)) {
        clearDeco(view);
        return;
      }
      let defs: SymbolDef[] = [];
      try {
        defs = index.resolve(text, path, word.start);
      } catch {
        defs = [];
      }
      if (generation.get(view) !== gen) return;
      if (defs.length > 0) {
        setDeco(view, word.start, word.end);
      } else {
        clearDeco(view);
      }
    } catch {
      /* 悬停解析失败静默降级，不影响编辑 */
    }
  };

  class NavHoverPlugin {
    private off: () => void;
    constructor(private view: EditorView) {
      setGotoTextProvider(() => this.view.state.doc.toString());
      this.off = onNavModifier((held) => {
        if (!held) { clearDeco(this.view); closeLspHover(); }
      });
    }
    destroy(): void {
      invalidateNavigation();
      this.off();
    }
    update(update: ViewUpdate): void {
      // 文档变化后装饰已被 StateField 清空，重置记录以便下次悬停重新装饰。
      if (update.docChanged) {
        invalidateNavigation();
        lastDeco.delete(this.view);
      }
    }
  }

  const hoverPlugin = ViewPlugin.fromClass(NavHoverPlugin, {
    eventHandlers: {
      mousemove(event, view) {
        void handleHover(view, event);
      },
      mouseleave(_event, view) {
        clearDeco(view);
        closeLspHover();
      },
    },
  });

  const clickHandler = EditorView.domEventHandlers({
    mousedown(event, view) {
      if ((!isNavGesture(event) && !isImplementationGesture(event)) || event.button !== 0) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      event.preventDefault();
      const offset = pos;
      clearDeco(view);
      view.focus();
      const navigate = isImplementationGesture(event) ? gotoImplementationsAt : gotoDefinitionAt;
      void navigate(
        { index: getIndex, openAt: opts.openAt, notify: opts.notify, currentPath: opts.currentPath, currentScope: opts.rootUri, currentText: () => view.state.doc.toString() },
        offset
      );
      return true;
    },
  });

  return [navDecoField, hoverPlugin, clickHandler];
}
