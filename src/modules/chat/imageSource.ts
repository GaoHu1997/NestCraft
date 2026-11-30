/*
 * 会话正文图片地址解析（BUG-007）。
 *
 * 与 MessageList 的图片后处理配套：Markdown 渲染层（marked + DOMPurify）
 * 会把地址改写成百分号编码形式（`D:\a\b.png` → `D:%5Ca%5Cb.png`），
 * 解析前必须先还原，否则绝对路径判定失效、相对路径会被错误拼到项目根下。
 */

/** 已带协议前缀、无需转换的地址形态。 */
const ABSOLUTE_PROTOCOL = /^(https?|data|blob|asset|http):/i;

/** 还原百分号编码；非法编码时原样返回，不抛出。 */
export function decodeImgSrc(src: string): string {
  if (!/%[0-9a-f]{2}/i.test(src)) return src;
  try {
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}

/**
 * 把渲染层给出的图片地址解析为本机可加载的路径。
 *
 * 已是协议地址（http/https/data/blob/asset）时原样返回；
 * 绝对路径（`C:\…`、`C:/…`、`/…`）按原路径返回；
 * 其余按相对路径拼到项目根下。
 */
export function resolveImgPath(src: string, rootUri?: string): string {
  if (ABSOLUTE_PROTOCOL.test(src)) return src;
  const decoded = decodeImgSrc(src);
  const absolute = /^([a-zA-Z]:[\\/]|\/)/.test(decoded);
  if (absolute) return decoded;
  if (!rootUri) return decoded;
  return `${rootUri.replace(/[\\/]+$/, "")}/${decoded.replace(/^[\\/]+/, "")}`;
}

/** 失败占位要显示的可读地址：优先解码原始值，为空时回退到解码后的地址。 */
export function imgFallbackPath(raw: string, resolved: string): string {
  return decodeImgSrc(raw) || decodeImgSrc(resolved);
}
