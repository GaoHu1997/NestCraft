import { marked, type Token, type TokensList } from 'marked';
type Input = { type: 'start'; requestId: string; source: string } | { type: 'ack'; requestId: string };
const scope = globalThis as unknown as { onmessage: ((event: MessageEvent<Input>) => void) | null; postMessage: (value: unknown) => void };
const encoder = new TextEncoder();
const weight = (html: string) => encoder.encode(JSON.stringify(html)).byteLength;
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let requestId = '', ordinal = 0, stream: Generator<{ html: string; limited: boolean }> | null = null;
function* frames(tokens: TokensList): Generator<{ html: string; limited: boolean }> {
  let pending = '', bytes = 0;
  for (const token of tokens) {
    let html: string;
    try { html = marked.parser(Object.assign([token], { links: tokens.links }) as TokensList, { async: false }); }
    catch {
      if (pending) { yield { html: pending, limited: false }; pending = ''; bytes = 0; }
      // Only this malformed token loses formatting; never discard the rest of the document.
      yield { html: `<pre class="kp-large-raw">${escape(token.raw)}</pre>`, limited: true };
      continue;
    }
    const size = weight(html);
    if ((bytes + size > 16 * 1024 || ((pending + html).match(/</g)?.length ?? 0) > 128) && pending) { yield { html: pending, limited: false }; pending = ''; bytes = 0; }
    // A table/list/fence is a semantic unit. Passing it intact avoids corrupting its structure
    // merely because it is larger than a scheduling batch. ACK still bounds outstanding batches.
    if (size > 16 * 1024) yield { html, limited: false };
    else { pending += html; bytes += size; }
  }
  if (pending) yield { html: pending, limited: false };
}
function sendNext() {
  const next = stream?.next();
  if (!next || next.done) { scope.postMessage({ type: 'done', requestId }); stream = null; return; }
  scope.postMessage({ type: 'chunk', requestId, index: ordinal++, ...next.value });
}
scope.onmessage = ({ data }) => {
  try {
    if (data.type === 'start') {
      requestId = data.requestId; ordinal = 0;
      stream = frames(marked.lexer(data.source)); sendNext();
    } else if (data.type === 'ack' && data.requestId === requestId) sendNext();
  } catch (error) { scope.postMessage({ type: 'error', requestId, message: error instanceof Error ? error.message : String(error) }); stream = null; }
};
