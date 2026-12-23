/*
 * CR-179：从平台生图工具回执中提取可展示的图片。
 *
 * 只认工具回执里真实存在的 filePath/path/exportedPath，并且只接受图片扩展名或
 * image/* MIME；不扫描本地目录、不从模型正文推断、不伪造产物。
 */
import type { GalleryItem } from "./AttachmentImages";

const IMAGE_PATH = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

export interface ToolImageItem extends GalleryItem {
  width?: number;
  height?: number;
  mime?: string;
  verified?: boolean;
}

export function toolImageItems(
  raw: string | null | undefined,
  resolve: (path: string) => string = path => path,
): ToolImageItem[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const items: ToolImageItem[] = [];
  const seen = new Set<string>();
  const push = (
    path: unknown,
    name: unknown,
    width: unknown,
    height: unknown,
    mime: unknown,
    verified: unknown,
  ) => {
    if (typeof path !== "string" || !path.trim()) return;
    const clean = path.split("?")[0];
    if (!IMAGE_PATH.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    const fallbackName = clean.split(/[\\/]/).pop() || "生成图片";
    items.push({
      src: resolve(clean),
      name: typeof name === "string" && name.trim() ? name.trim() : fallbackName,
      width: typeof width === "number" && Number.isFinite(width) ? width : undefined,
      height: typeof height === "number" && Number.isFinite(height) ? height : undefined,
      mime: typeof mime === "string" && mime.startsWith("image/") ? mime : undefined,
      verified: verified === true ? true : undefined,
    });
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (typeof record.mime === "string" && !record.mime.startsWith("image/")) return;
    push(
      record.filePath ?? record.path ?? record.exportedPath,
      record.name ?? record.fileName,
      record.width,
      record.height,
      record.mime,
      record.verified,
    );
    if (Array.isArray(record.images)) walk(record.images);
  };
  walk(value);
  return items;
}
