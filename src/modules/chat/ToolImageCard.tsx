/*
 * CR-179：会话内生成图片图卡。
 *
 * 只渲染平台工具回执里真实存在的图片路径；历史重开时由同一条工具结果恢复，
 * 不依赖模型撰写 Markdown，也不扫描本地目录。加载失败只显示不可用占位。
 */
import { createContext, useContext, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { GalleryItem } from "./AttachmentImages";
import { toolImageItems } from "./toolImages";

export const ToolImageGalleryContext = createContext<
  ((items: GalleryItem[], index: number, back: HTMLElement) => void) | null
>(null);

function assetSrc(path: string): string {
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
}

export function ToolImages({ output }: { output?: string | null }) {
  const openGallery = useContext(ToolImageGalleryContext);
  const items = useMemo(() => toolImageItems(output, assetSrc), [output]);
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  if (!items.length) return null;
  const format = (item: (typeof items)[number]) => {
    const kind = item.mime === "image/png" ? "PNG" : item.mime === "image/jpeg" ? "JPEG" : item.mime === "image/webp" ? "WebP" : item.mime ? item.mime.replace("image/", "").toUpperCase() : "";
    return ["平台生图", kind, item.width && item.height ? `${item.width} × ${item.height}` : ""].filter(Boolean).join(" · ");
  };
  return (
    <div className={`chat-tool-images${items.length > 1 ? " is-grid" : ""}`} aria-label="生成图片预览">
      {items.map((item, index) => (
        <figure className="chat-tool-image" key={`${item.src}-${index}`}>
          {failed[index] ? (
            <div className="chat-tool-image-fallback" role="img" aria-label="图片不可用">图片不可用</div>
          ) : (
            <button
              type="button"
              className="chat-tool-image-open"
              aria-label={`查看大图：${item.name}`}
              onClick={event => openGallery?.(items, index, event.currentTarget)}
            >
              <img
                src={item.src}
                alt={item.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFailed(previous => ({ ...previous, [index]: true }))}
              />
            </button>
          )}
          <div className="chat-tool-image-meta">
            <b>{item.name}</b>
            <span>{format(item)}</span>
            {item.verified ? <span>已核验文件可读</span> : null}
            <button
              type="button"
              className="chat-tool-image-action"
              onClick={event => openGallery?.(items, index, event.currentTarget)}
            >
              查看原图
            </button>
          </div>
        </figure>
      ))}
    </div>
  );
}
