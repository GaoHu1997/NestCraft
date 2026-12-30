/**
 * 缩进参考线：在每个可见行的缩进区绘制竖直参考线（机制对照 openidea cm/indentGuides.ts）。
 * 使用行装饰 + 背景渐变，不增加额外 DOM；空行继承上下行中较小的缩进层级，保持参考线连续。
 */
import { getIndentUnit } from "@codemirror/language";
import { RangeSetBuilder, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";

const cache = new Map<string, Decoration>();

function guideDeco(levels: number, step: number): Decoration {
  const key = `${levels}:${step}`;
  let deco = cache.get(key);
  if (!deco) {
    deco = Decoration.line({
      attributes: { class: "cm-ed-guides", style: `--ed-guide-levels: ${levels}; --ed-guide-step: ${step}` },
    });
    cache.set(key, deco);
  }
  return deco;
}

function indentColumns(text: string, tabSize: number): number | null {
  let col = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 32) col++;
    else if (ch === 9) col += tabSize - (col % tabSize);
    else return col;
  }
  return null;
}

const LOOKAROUND = 200;

function levelOf(state: EditorState, lineNo: number, step: number, dir: 1 | -1): number {
  const doc = state.doc;
  for (let n = lineNo, i = 0; n >= 1 && n <= doc.lines && i < LOOKAROUND; n += dir, i++) {
    const cols = indentColumns(doc.line(n).text, state.tabSize);
    if (cols !== null) return Math.floor(cols / step);
  }
  return 0;
}

function build(view: EditorView): DecorationSet {
  const state = view.state;
  const step = Math.max(1, getIndentUnit(state));
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      if (line.length < 10_000) {
        const cols = indentColumns(line.text, state.tabSize);
        const levels = cols === null
          ? Math.min(levelOf(state, line.number - 1, step, -1), levelOf(state, line.number + 1, step, 1))
          : Math.floor(cols / step);
        if (levels > 0) builder.add(line.from, line.from, guideDeco(levels, step));
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const indentGuides: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.startState.tabSize !== update.state.tabSize) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);
