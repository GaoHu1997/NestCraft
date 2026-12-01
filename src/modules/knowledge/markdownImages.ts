/** CR112: only bounded, signed-by-content raster data may bypass the library resolver. */
export function safeMarkdownDataImage(source: string): string | null {
  const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(source);
  if (!match || match[2].length > Math.ceil(25 * 1024 * 1024 / 3) * 4 || match[2].length % 4) return null;
  try {
    const head = atob(match[2].slice(0, 32)), at = (i: number) => head.charCodeAt(i);
    const valid = match[1].toLowerCase() === 'image/png' ? [137,80,78,71,13,10,26,10].every((v,i) => at(i) === v)
      : match[1].toLowerCase() === 'image/jpeg' ? at(0) === 255 && at(1) === 216 && at(2) === 255
      : match[1].toLowerCase() === 'image/gif' ? /^GIF8[79]a/.test(head)
      : head.slice(0,4) === 'RIFF' && head.slice(8,12) === 'WEBP';
    return valid ? source : null;
  } catch { return null; }
}
