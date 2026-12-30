/**
 * 目录图标角色：按 openidea 项目视图的目录分类规则，用路径启发式识别常见目录角色。
 * 识别不到时返回 plain（普通目录图标）。输入 path 为相对项目根的路径。
 */
function baseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

export function folderKindFor(path: string): "plain" | "github" | "source" | "test" | "resources" | "testResources" | "package" {
  const p = path.replace(/\\/g, "/").replace(/^\.?\/+/, "").replace(/\/+$/, "");
  if (!p) return "plain";
  const name = baseName(p);
  if (name === ".github") return "github";
  if (/(^|\/)src\/test\/resources$/.test(p)) return "testResources";
  if (/(^|\/)src\/main\/resources$/.test(p)) return "resources";
  if (/(^|\/)src\/test(\/(java|kotlin))?$/.test(p)) return "test";
  if (/(^|\/)src\/main(\/(java|kotlin))?$/.test(p)) return "source";
  if (/(^|\/)(src|source)\/(main|test)\/(java|kotlin)\/.+/.test(p)) return "package";
  return "plain";
}

export function folderIconFor(path: string): string {
  switch (folderKindFor(path)) {
    case "github": return "folder-github";
    case "source": return "folder-source";
    case "test": return "folder-test";
    case "resources": return "folder-resources";
    case "testResources": return "folder-test-resources";
    case "package": return "package";
    default: return "folder";
  }
}
