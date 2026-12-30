/**
 * 编码区代码展示样式：参照 IntelliJ / openidea 的 Islands 浅色与深色配色方案，
 * 仅通过 CodeMirror 主题与语法高亮扩展实现，不依赖全局样式表。
 * 配色取值参考 openidea（Apache-2.0）tokens.css / cm/theme.ts / cm/highlight.ts 的机制与色值。
 */
import { HighlightStyle, syntaxHighlighting, type TagStyle } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t, type Tag } from "@lezer/highlight";

interface Palette {
  bg: string; fg: string; caret: string;
  lineNumber: string; lineNumberCurrent: string; gutterBorder: string;
  currentLine: string; selection: string; selectionInactive: string;
  matchBrace: string; nonMatchBrace: string; indentGuide: string;
  foldBg: string; foldFg: string; foldMarker: string;
  search: string; searchCurrent: string; selectionMatch: string;
  panelBg: string; panelFg: string; border: string; buttonBg: string; buttonHover: string;
  tooltipBg: string; tooltipBorder: string; accent: string; accentFg: string;
  danger: string; add: string;
  syn: Record<string, string>;
}

const LIGHT: Palette = {
  bg: "#ffffff", fg: "#080808", caret: "#000000",
  lineNumber: "#aeb3c2", lineNumberCurrent: "#767a8a", gutterBorder: "#ebecf0",
  currentLine: "#f5f8fe", selection: "#a6d2ff", selectionInactive: "#c9e3ff",
  matchBrace: "#93d9d9", nonMatchBrace: "#c54e58", indentGuide: "#ebecf0",
  foldBg: "#e9f5e6", foldFg: "#414d41", foldMarker: "#8b8e94",
  search: "#fcd47e", searchCurrent: "#f2bf57", selectionMatch: "#edebfc",
  panelBg: "#f7f8f9", panelFg: "#080808", border: "#d1d3d9", buttonBg: "#ffffff", buttonHover: "#ededed",
  tooltipBg: "#ffffff", tooltipBorder: "#d1d3d9", accent: "#3871e1", accentFg: "#ffffff",
  danger: "#c54e58", add: "#067d17",
  syn: {
    keyword: "#0033b3", string: "#067d17", type: "#000000", function: "#00627a", "function-call": "#080808",
    comment: "#8c8c8c", "comment-style": "italic", "doc-comment": "#8c8c8c", docstring: "#067d17",
    annotation: "#9e880d", decorator: "#9e880d", number: "#1750eb", punct: "#080808", variable: "#080808",
    property: "#871094", constant: "#871094", builtin: "#000080", self: "#94558d", escape: "#0037a6",
    regexp: "#264eff", tag: "#0033b3", attribute: "#174ad4", link: "#006dcc",
    "markup-heading": "#871094", "markup-code": "#067d17", invalid: "#f50000",
    "bracket-1": "#0431fa", "bracket-2": "#319331", "bracket-3": "#7b3814",
  },
};

const DARK: Palette = {
  bg: "#191a1c", fg: "#bcbec4", caret: "#ced0d6",
  lineNumber: "#4b5059", lineNumberCurrent: "#a1a3ab", gutterBorder: "#26282c",
  currentLine: "#1f2024", selection: "#214283", selectionInactive: "#1d3460",
  matchBrace: "#43454a", nonMatchBrace: "#f57e84", indentGuide: "#323438",
  foldBg: "#393b40", foldFg: "#868991", foldMarker: "#6f737a",
  search: "#114957", searchCurrent: "#165e70", selectionMatch: "#373b39",
  panelBg: "#212326", panelFg: "#d1d3d9", border: "#33353b", buttonBg: "#2e2f30", buttonHover: "#3a3c41",
  tooltipBg: "#26282c", tooltipBorder: "#33353b", accent: "#3871e1", accentFg: "#ffffff",
  danger: "#f57e84", add: "#73bd79",
  syn: {
    keyword: "#cf8e6d", string: "#6aab73", type: "#bcbec4", function: "#56a8f5", "function-call": "#bcbec4",
    comment: "#7a7e85", "comment-style": "normal", "doc-comment": "#5f826b", docstring: "#5f826b",
    annotation: "#b3ae60", decorator: "#b3ae60", number: "#2aacb8", punct: "#bcbec4", variable: "#bcbec4",
    property: "#c77dbb", constant: "#c77dbb", builtin: "#8888c6", self: "#94558d", escape: "#cf8e6d",
    regexp: "#42c3d4", tag: "#d5b778", attribute: "#bcbec4", link: "#548af7",
    "markup-heading": "#cf8e6d", "markup-code": "#6aab73", invalid: "#f75464",
    "bracket-1": "#e8c25b", "bracket-2": "#d78bd6", "bracket-3": "#4ea7f0",
  },
};

function token(tag: Tag | Tag[], name: string, defaults: { italic?: string; bold?: string; effect?: string } = {}): TagStyle {
  return {
    tag,
    color: `var(--syn-${name})`,
    fontStyle: defaults.italic ?? "inherit",
    fontWeight: defaults.bold ?? "inherit",
    textDecoration: defaults.effect ?? "none",
  };
}

/** 语法高亮：Lezer 标签 → --syn-* 变量（由下方主题按浅/深色注入）。 */
export const editorHighlightStyle = HighlightStyle.define([
  token(t.link, "link", { effect: "underline" }),
  token(t.quote, "string"),
  token([t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.null, t.bool, t.unit], "keyword"),
  token(t.self, "self"),
  token([t.string, t.special(t.string), t.character, t.attributeValue], "string"),
  token(t.docString, "docstring", { italic: "italic" }),
  token(t.escape, "escape"),
  token(t.regexp, "regexp"),
  token([t.number, t.integer, t.float], "number"),
  token([t.typeName, t.className, t.namespace, t.definition(t.typeName)], "type"),
  token([t.standard(t.typeName), t.standard(t.variableName), t.standard(t.function(t.variableName))], "builtin"),
  token([t.function(t.variableName), t.function(t.propertyName)], "function-call"),
  token([t.function(t.definition(t.variableName)), t.definition(t.function(t.variableName)), t.function(t.definition(t.propertyName))], "function"),
  token([t.comment, t.lineComment, t.blockComment], "comment", { italic: "var(--syn-comment-style)" }),
  token(t.docComment, "doc-comment", { italic: "italic" }),
  token([t.meta, t.annotation, t.macroName], "decorator"),
  { tag: t.documentMeta, color: "var(--ed-fg)" },
  token([t.constant(t.variableName), t.atom, t.special(t.variableName)], "constant", { italic: "italic" }),
  token(t.labelName, "constant"),
  token([t.variableName, t.definition(t.variableName), t.local(t.variableName)], "variable"),
  token([t.propertyName, t.definition(t.propertyName)], "property"),
  token(t.attributeName, "attribute"),
  token(t.special(t.brace), "decorator"),
  token([t.tagName, t.angleBracket], "tag"),
  token([t.punctuation, t.bracket, t.separator, t.operator, t.derefOperator], "punct"),
  token(t.invalid, "invalid"),
  token(t.heading, "markup-heading", { bold: "700" }),
  token(t.processingInstruction, "keyword"),
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  token(t.url, "function", { italic: "italic" }),
  token(t.monospace, "markup-code"),
  token(t.contentSeparator, "keyword"),
  { tag: t.inserted, color: "var(--ed-add)" },
  { tag: t.deleted, color: "var(--ed-danger)" },
  { tag: t.changed, color: "var(--syn-function)" },
]);

/** 浅/深色编辑器主题（含语法变量、gutter、搜索面板、折叠与补全浮层样式）。 */
export function editorTheme(mode: "light" | "dark"): Extension {
  const p = mode === "dark" ? DARK : LIGHT;
  const synVars: Record<string, string> = {};
  for (const [key, value] of Object.entries(p.syn)) synVars[`--syn-${key}`] = value;
  return [
    syntaxHighlighting(editorHighlightStyle),
    EditorView.theme(
      {
        "&": {
          height: "100%",
          backgroundColor: p.bg,
          color: p.fg,
          "--ed-bg": p.bg,
          "--ed-fg": p.fg,
          "--ed-danger": p.danger,
          "--ed-add": p.add,
          ...synVars,
        },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": {
          fontFamily: "Consolas, \"Cascadia Mono\", \"JetBrains Mono\", monospace",
          fontVariantLigatures: "none",
          overscrollBehavior: "contain",
        },
        ".cm-content": { padding: "6px 0 10px 0", caretColor: p.caret },
        ".cm-line": { padding: "0 16px 0 6px" },
        ".cm-cursor, .cm-dropCursor": { borderLeft: `2px solid ${p.caret}`, marginLeft: "-1px" },
        ".cm-selectionBackground": { background: p.selectionInactive },
        "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { background: p.selection },
        ".cm-activeLine": { backgroundColor: p.currentLine },
        ".cm-selectionMatch": { backgroundColor: p.selectionMatch },
        ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
          backgroundColor: p.matchBrace,
          color: "inherit",
          fontWeight: mode === "dark" ? "700" : "inherit",
          borderRadius: "1px",
        },
        ".cm-matchingTag, &.cm-focused .cm-matchingTag": { backgroundColor: p.matchBrace, fontWeight: "inherit" },
        ".cm-nonmatchingBracket, &.cm-focused .cm-nonmatchingBracket": {
          color: p.danger,
          backgroundColor: "transparent",
        },
        ".cm-specialChar": { color: p.danger },
        ".cm-gutters": {
          cursor: "default",
          backgroundColor: p.bg,
          color: p.lineNumber,
          border: "none",
          borderRight: `1px solid ${p.gutterBorder}`,
          userSelect: "none",
        },
        ".cm-lineNumbers .cm-gutterElement": {
          minWidth: "32px",
          padding: "0 8px 0 10px",
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
        },
        ".cm-activeLineGutter": { backgroundColor: p.currentLine },
        ".cm-lineNumbers .cm-activeLineGutter": { color: p.lineNumberCurrent },
        ".cm-foldGutter": { width: "16px" },
        ".cm-foldGutter .cm-gutterElement": {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: p.foldMarker,
          cursor: "pointer",
        },
        ".cm-foldPlaceholder": {
          backgroundColor: p.foldBg,
          border: "none",
          color: p.foldFg,
          borderRadius: "3px",
          padding: "0 5px",
          margin: "0 2px",
          cursor: "pointer",
        },
        ".cm-ed-guides": {
          backgroundImage: `repeating-linear-gradient(to right, ${p.indentGuide} 0 1px, transparent 1px calc(var(--ed-guide-step) * 1ch))`,
          backgroundSize: "calc(var(--ed-guide-levels) * var(--ed-guide-step) * 1ch) 100%",
          backgroundRepeat: "no-repeat",
          backgroundPosition: "6px 0",
        },
        /* 搜索/替换面板（Ctrl+F / Ctrl+H） */
        ".cm-panel.cm-search": {
          backgroundColor: p.panelBg,
          color: p.panelFg,
          borderBottom: `1px solid ${p.border}`,
          padding: "8px 10px 8px 12px",
          fontFamily: "-apple-system, BlinkMacSystemFont, \"Segoe UI\", \"Microsoft YaHei\", sans-serif",
          fontSize: "12px",
          lineHeight: "1.5",
          boxShadow: mode === "light" ? "0 1px 2px rgba(0,0,0,.04)" : "none",
        },
        ".cm-panel.cm-search .cm-textfield": {
          backgroundColor: mode === "dark" ? "#191a1c" : "#ffffff",
          color: p.panelFg,
          border: `1px solid ${p.border}`,
          borderRadius: "4px",
          padding: "3px 7px",
          fontFamily: "inherit",
          fontSize: "12px",
          outline: "none",
        },
        ".cm-panel.cm-search .cm-textfield:focus": { borderColor: p.accent, boxShadow: `0 0 0 2px ${mode === "dark" ? "rgba(56,113,225,.28)" : "rgba(56,113,225,.16)"}` },
        ".cm-panel.cm-search .cm-button": {
          backgroundImage: "none",
          backgroundColor: p.buttonBg,
          color: p.panelFg,
          border: `1px solid ${p.border}`,
          borderRadius: "4px",
          padding: "3px 10px",
          fontSize: "12px",
          cursor: "pointer",
        },
        ".cm-panel.cm-search .cm-button:hover": { backgroundColor: p.buttonHover },
        ".cm-panel.cm-search label": { fontSize: "12px", color: p.panelFg, display: "inline-flex", alignItems: "center", gap: "4px" },
        ".cm-panel.cm-search button[name=close]": {
          background: "transparent",
          border: "none",
          color: p.lineNumberCurrent,
          fontSize: "16px",
          cursor: "pointer",
          padding: "0 4px",
        },
        ".cm-searchMatch": { backgroundColor: p.search, borderRadius: "2px" },
        ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: p.searchCurrent, outline: `1px solid ${p.searchCurrent}` },
        ".cm-panels": { backgroundColor: p.panelBg, color: p.panelFg },
        ".cm-tooltip": {
          backgroundColor: p.tooltipBg,
          color: p.panelFg,
          border: `1px solid ${p.tooltipBorder}`,
          borderRadius: "6px",
          boxShadow: mode === "dark" ? "0 8px 24px rgba(0,0,0,.45)" : "0 6px 20px rgba(0,0,0,.12)",
        },
        ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "Consolas, \"Cascadia Mono\", monospace", fontSize: "12px" },
        ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
          backgroundColor: p.accent,
          color: p.accentFg,
        },
      },
      { dark: mode === "dark" }
    ),
  ];
}
