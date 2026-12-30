import { Icon, fileIconName } from "./icons";
import "./file-type-icon.css";

/** 文件类型图标：按 openidea 的文件名/扩展名映射渲染 SVG 图标（深/浅主题各有配色）。 */
export function FileTypeIcon({ path, size = 16 }: { path: string; size?: number }) {
  const name = path.replace(/\\/g, "/").split("/").pop() || path;
  return (
    <span className="file-type-icon" aria-hidden="true">
      <Icon name={fileIconName(name)} size={size} />
    </span>
  );
}
