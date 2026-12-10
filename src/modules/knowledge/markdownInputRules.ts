import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { closeHistory } from 'prosemirror-history';
import { wrapInList } from 'prosemirror-schema-list';
import { TextSelection, type Command, type EditorState } from 'prosemirror-state';
import { type MarkType } from 'prosemirror-model';
import { markdownSchema as schema } from './markdownEditing';
const { nodes: n, marks: m } = schema;

function markRule(find: RegExp, mark: MarkType) {
  return new InputRule(find, (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    if ($start.parent.type.spec.code || $start.marks().some(value => value.type.spec.code)) return null;
    const inner = match[1];
    if (!inner) return null;
    const open = match[0].indexOf(inner);
    // The final input character is not yet in the document. Keep the content
    // nodes (and any marks already on them); remove only existing delimiters.
    const tr = state.tr.delete(start + open + inner.length, end).delete(start, start + open);
    tr.addMark(start, start + inner.length, mark.create()).removeStoredMark(mark);
    return tr;
  });
}
const task = new InputRule(/^\[([ xX])\]\s$/, (state, match, start, end) => {
  const $from = state.doc.resolve(start);
  if ($from.parent.type !== n.paragraph) return null;
  let tr = state.tr;
  let itemDepth = 0;
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type === n.list_item) { itemDepth = depth; break; }
  if (itemDepth) tr.delete(start, end);
  else {
    tr.delete(start, end);
    if (!wrapInList(n.bullet_list)(state.apply(tr), wrapped => {
      for (const step of wrapped.steps) tr.step(step);
    })) return null;
  }
  const $next = tr.selection.$from;
  for (let depth = $next.depth; depth > 0; depth--) if ($next.node(depth).type === n.list_item) {
    return tr.setNodeMarkup($next.before(depth), undefined, { ...$next.node(depth).attrs, checked: match[1].toLowerCase() === 'x' });
  }
  return null;
});
function dividerTransaction(state: EditorState) {
  const $from = state.selection.$from;
  if ($from.parent.type !== n.paragraph || !$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), n.horizontal_rule)) return null;
  const tr = closeHistory(state.tr).replaceWith($from.before(), $from.after(), [n.horizontal_rule.create(), n.paragraph.create()]);
  return tr.setSelection(TextSelection.near(tr.doc.resolve($from.before() + 1)));
}
const divider = new InputRule(/^(?:---|___|\*\*\*)\s$/, state => dividerTransaction(state));
export const markdownDividerOnEnter: Command = (state, dispatch) => {
  if (!/^(?:---|___|\*\*\*)$/.test(state.selection.$from.parent.textContent) || !state.selection.empty) return false;
  const tr = dividerTransaction(state);
  if (!tr) return false;
  dispatch?.(tr); return true;
};
export const markdownCodeFenceOnEnter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== n.paragraph || $from.parentOffset !== $from.parent.content.size) return false;
  const match = /^```([^`\s]*)$/.exec($from.parent.textContent);
  if (!match || !$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), n.code_block)) return false;
  const tr = closeHistory(state.tr).delete($from.start(), $from.end());
  tr.setBlockType($from.start(), $from.start(), n.code_block, { lang: match[1] || null, meta: null, origin: $from.parent.attrs.origin });
  dispatch?.(tr.scrollIntoView());
  return true;
};
export const markdownInputRules = inputRules({ rules: [
  textblockTypeInputRule(/^(#{1,6})\s$/, n.heading, match => ({ level: match[1].length })),
  wrappingInputRule(/^>\s$/, n.blockquote),
  wrappingInputRule(/^([-+*])\s$/, n.bullet_list),
  wrappingInputRule(/^(\d+)\.\s$/, n.ordered_list, match => ({ order: +match[1] }), (match, node) => node.attrs.order + node.childCount === +match[1]),
  task,
  textblockTypeInputRule(/^```(\S*)\s$/, n.code_block, match => ({ lang: match[1] || null, meta: null })),
  divider,
  markRule(/\*\*([^*\n]+)\*\*$/, m.strong),
  markRule(/~~([^~\n]+)~~$/, m.strike),
  markRule(/`([^`\n]+)`$/, m.code),
  markRule(/(?<!\*)\*([^*\n]+)\*$/, m.em),
  markRule(/(?<![\w_])_([^_\n]+)_$/, m.em),
] });
