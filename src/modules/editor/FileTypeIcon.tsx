import type { CSSProperties } from "react";
import { fileTypeFor } from "./file-types";
import "./file-type-icon.css";

export function FileTypeIcon({ path }: { path: string }) {
  const type = fileTypeFor(path);
  return <span className="file-type-icon" data-file-type={type.id} title={type.label} aria-hidden="true"
    style={{ "--file-color": type.color } as CSSProperties}>{type.glyph}</span>;
}
