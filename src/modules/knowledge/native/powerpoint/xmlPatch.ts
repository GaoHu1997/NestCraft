function locateElement(xml: string, element: Element): { start: number; end: number; tagName: string } {
  const walker = element.ownerDocument.createTreeWalker(element.ownerDocument, 1);
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start < 0) break;
    const special = xml.startsWith('<!--', start) ? '-->' : xml.startsWith('<![CDATA[', start) ? ']]>' : xml.startsWith('<?', start) ? '?>' : '';
    if (special) {
      const end = xml.indexOf(special, start + 2);
      if (end < 0) break;
      cursor = end + special.length;
      continue;
    }
    let end = start + 1;
    let quote = '';
    for (; end < xml.length; end++) {
      const character = xml[end];
      if (quote) {
        if (character === quote) quote = '';
      } else if (character === '"' || character === "'") quote = character;
      else if (character === '>') break;
    }
    cursor = end + 1;
    if (xml[start + 1] === '/') continue;
    const node = walker.nextNode() as Element | null;
    const tagName = /^[^\s/>]+/.exec(xml.slice(start + 1, end))?.[0];
    if (!node || node.tagName !== tagName) throw new Error('PPTX_TEXT_ANCHOR_INVALID');
    if (node === element && tagName) return { start, end, tagName };
  }
  throw new Error('PPTX_TEXT_ANCHOR_INVALID');
}

export function patchTextValue(xml: string, element: Element, value: string): string {
  if (/[^\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)) throw new Error('PPTX_TEXT_REPLACEMENT_INVALID');
  const { end, tagName } = locateElement(xml, element);
  const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (xml[end - 1] === '/') return xml.slice(0, end - 1) + '>' + escaped + `</${tagName}>` + xml.slice(end + 1);
  const close = xml.indexOf('<', end + 1);
  if (!xml.startsWith(`</${tagName}`, close) || !/^[\s>]/.test(xml[close + tagName.length + 2] ?? '')) throw new Error('PPTX_TEXT_OBJECT_COMPLEX_UNSUPPORTED');
  return xml.slice(0, end + 1) + escaped + xml.slice(close);
}

export function patchCoordinates(xml: string, element: Element, values: Record<string, number>): string {
  const { start, end, tagName } = locateElement(xml, element);
  const addressed = new Set<string>();
  const begin = start + tagName.length + 1;
  const attributes = xml.slice(begin, end).replace(/([^\s/=]+)(\s*=\s*)(["'])([\s\S]*?)\3/g, (whole, key: string, separator: string, quote: string, raw: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return whole;
    if (!/^-?\d+$/.test(raw)) throw new Error('PPTX_SHAPE_COORDINATE_UNSUPPORTED');
    addressed.add(key);
    return `${key}${separator}${quote}${values[key]}${quote}`;
  });
  if (addressed.size !== Object.keys(values).length) throw new Error('PPTX_SHAPE_COORDINATE_UNSUPPORTED');
  return xml.slice(0, begin) + attributes + xml.slice(end);
}
