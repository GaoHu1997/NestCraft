import * as api from "@/api";
import { displayPath } from "@/utils/displayPath";

/** UI-CR066 r2：数据库／领域设计模型的只读投影。
 *  CR-029 §2.2 明确：模型沿用设计工作区「数据库设计」含义，不是供应商 AI 模型；
 *  模型与需求是关联关系，不是 Story 的第二个父项；未关联模型单独收纳在项目模型分支。
 *  本模块只读 `docs/DB/` 下的 Markdown 标题，不解析表结构、不执行 SQL、不写库。 */

export interface DesignModel {
  /** 稳定身份：DB-<编号>；无编号时用相对路径做稳定键。 */
  id: string;
  title: string;
  /** 项目内相对路径，例如 docs/DB/DB-CR027-设计资料索引与模型记录.md（用于显示） */
  relPath: string;
  /** 绝对路径（与 fsListTree / fsReadFile 一致），用于定位到设计页签的对应文件。 */
  absPath: string;
}

export function projectRelativePath(root: string, path: string): string {
  const normalize = (value: string) => displayPath(value).replace(/\\/g, "/");
  const base = normalize(root).replace(/\/$/, "");
  const full = normalize(path);
  return full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1) : full;
}

/** 从 Markdown 首行标题提取模型身份。
 *  优先取 `DB-<编号>：<标题>`；没有编号但标题含「模型」时也识别为模型，编号回落到文件名；
 *  都不满足时按普通文档处理（标题原样，编号用文件名派生），不伪造 DB 编号。 */
export function parseModelTitle(markdown: string, relPath: string, absPath = ""): DesignModel {
  const heading = markdown.split(/\r?\n/).find(line => /^#\s+/.test(line)) ?? "";
  const raw = heading.replace(/^#\s+/, "").trim();
  const fileName = relPath.split("/").pop() ?? relPath;
  const numbered = /^(DB-[A-Za-z0-9-]+)\s*[：:]\s*(.+)$/.exec(raw);
  if (numbered) return { id: numbered[1], title: numbered[2].trim(), relPath, absPath };
  const plain = /^([^：:]+)\s*[：:]\s*(.+)$/.exec(raw);
  if (plain && /模型/.test(plain[1]) && /模型/.test(plain[2])) {
    return { id: fileName.replace(/[^\w.-]+/g, "-").replace(/\.md$/i, ""), title: plain[2].trim(), relPath, absPath };
  }
  return { id: fileName.replace(/[^\w.-]+/g, "-").replace(/\.md$/i, ""), title: raw || fileName, relPath, absPath };
}

const inFlight = new Map<string, Promise<DesignModel[]>>();
/** 同一根只合并在途请求，完成后清除；后续刷新仍读取磁盘。失败由调用方显示。 */
export function readDesignModels(rootUri: string): Promise<DesignModel[]> {
  const key = rootUri.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "").replace(/\/$/, "").toLowerCase();
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = loadDesignModels(rootUri).finally(() => { if (inFlight.get(key) === request) inFlight.delete(key); });
  inFlight.set(key, request);
  return request;
}

async function loadDesignModels(rootUri: string): Promise<DesignModel[]> {
  /* 原项目根保留安全边界，后端只遍历所需资料域；缺目录为空，失败不能伪装为空。 */
  const tree = await api.fsListTree(rootUri, 20, "docs/DB");
  const candidates = tree.filter(file => {
    if (file.isDir) return false;
    const rel = projectRelativePath(rootUri, file.path).toLowerCase();
    return rel.startsWith("docs/db/") && /\.(md|markdown)$/.test(rel);
  });
  /* CR-163：原实现 `for ... await` 逐篇串行调用同步 `fs_read_file`；文件多时每次都
   * 独占主线程一个来回。改为受限并发，保持返回顺序稳定。 */
  const models: DesignModel[] = new Array(candidates.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < candidates.length) {
      const index = cursor++;
      const file = candidates[index];
      const relPath = projectRelativePath(rootUri, file.path);
      const text = await api.fsReadFile(rootUri, file.path);
      models[index] = parseModelTitle(text, relPath, file.path);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, candidates.length) }, worker));
  return models.filter(Boolean).sort((a, b) => a.id.localeCompare(b.id));
}
