import * as api from "@/api";
import { displayPath } from "@/utils/displayPath";

/** UI-CR066 r2：数据库／领域设计模型的只读投影。
 *  CR-029 §2.2 明确：模型沿用设计工作区「数据库设计」含义，不是供应商 AI 模型；
 *  模型与需求是关联关系，不是 Story 的第二个父项；未关联模型单独收纳在项目模型分支。
 *  本模块只读 `docs/DB/` 下的 Markdown，CR-187 起保留源文档正文供导图详情只读展示；
 *  不执行 SQL、不写库。 */

export interface DesignModel {
  /** 稳定身份：DB-<编号>；无编号时用相对路径做稳定键。 */
  id: string;
  title: string;
  /** 项目内相对路径，例如 docs/DB/DB-CR027-设计资料索引与模型记录.md（用于显示） */
  relPath: string;
  /** 绝对路径（与 fsListTree / fsReadFile 一致），用于定位到设计页签的对应文件。 */
  absPath: string;
  /** CR-187：源文档完整 Markdown（只读），供模型详情展示正文与表结构。 */
  content: string;
  /** CR-187 修订：文件名携带的其它 DB 编号别名（标题编号与文件名不一致、带版本后缀等），供 Feature 引用匹配。 */
  aliasIds?: string[];
}

export function projectRelativePath(root: string, path: string): string {
  const normalize = (value: string) => displayPath(value).replace(/\\/g, "/");
  const base = normalize(root).replace(/\/$/, "");
  const full = normalize(path);
  return full.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? full.slice(base.length + 1) : full;
}

const EXPLICIT_MODEL_ID = /\bDB-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*/g;

function modelAliases(fileName: string): string[] {
  return [...new Set([...fileName.matchAll(EXPLICIT_MODEL_ID)].map(match => match[0]))];
}

/** 从 Markdown 首行标题提取模型身份。
 *  优先取 `DB-<编号>：<标题>` 或 `DB-<编号> <标题>`（编号后须是结尾／空白／冒号／顿号／斜杠）；
 *  没有编号但标题含「模型」时也识别为模型，编号回落到文件名；都不满足时按普通文档处理
 *  （标题原样，编号用文件名派生），不伪造 DB 编号。文件名携带的其它 DB 编号记为别名。 */
export function parseModelTitle(markdown: string, relPath: string, absPath = ""): DesignModel {
  const heading = markdown.split(/\r?\n/).find(line => /^#\s+/.test(line)) ?? "";
  const raw = heading.replace(/^#\s+/, "").trim();
  const fileName = relPath.split("/").pop() ?? relPath;
  const fileId = fileName.replace(/[^\w.-]+/g, "-").replace(/\.md$/i, "");
  const fileAliases = modelAliases(fileName);
  const leadingId = /^(DB-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?=$|[\s：:、/])\s*(.*)$/.exec(raw);
  if (leadingId) {
    const title = leadingId[2].replace(/^[：:、/\s]+/, "").trim();
    if (title) return { id: leadingId[1], title, relPath, absPath, content: markdown, aliasIds: fileAliases.filter(alias => alias !== leadingId[1]) };
  }
  const plain = /^([^：:]+)\s*[：:]\s*(.+)$/.exec(raw);
  if (plain && /模型/.test(plain[1]) && /模型/.test(plain[2])) {
    return { id: fileId, title: plain[2].trim(), relPath, absPath, content: markdown, aliasIds: fileAliases.filter(alias => alias !== fileId) };
  }
  return { id: fileId, title: raw || fileName, relPath, absPath, content: markdown, aliasIds: fileAliases.filter(alias => alias !== fileId) };
}

/** CR-187（2026-12-26 修订）：从 Feature 源文档解析显式列出的 DB 模型编号，作为 Feature—模型关联的唯一来源。
 *  正文、标题、链接文字以及指向 docs/DB 的 Markdown 链接目标（如 `[DB](../../DB/DB-CR174-设计.md)`）中的
 *  DB 编号都算显式登记；代码围栏与 http(s) URL 中的文本不计，不按模型标题、关键字或反向关系猜测。 */
export function declaredModelIds(markdown: string): string[] {
  const visible = markdown
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\bhttps?:\/\/\S+/gi, "");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of visible.matchAll(EXPLICIT_MODEL_ID)) {
    if (seen.has(match[0])) continue;
    seen.add(match[0]);
    out.push(match[0]);
  }
  return out;
}

/** CR-187 修订：把 Feature 声明的编号解析到实际模型文档。
 *  先按模型编号匹配，再按模型文件名携带的别名编号匹配（例如标题写 DB-CR086 而文件名是 DB-CR088）；
 *  同一编号命中多篇模型文档时全部返回、各自形成独立悬挂，不静默隐藏其中一篇。 */
export function resolveDeclaredModels(models: DesignModel[], declaredId: string): DesignModel[] {
  return models.filter(model => model.id === declaredId || (model.aliasIds?.includes(declaredId) ?? false));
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
  const sorted = models.filter(Boolean).sort((a, b) => a.id.localeCompare(b.id));
  /* 同一编号出现在多篇模型文档时，后续文档改用 `编号#序号` 的稳定唯一身份，并把原编号记为别名，
   * 避免 Map 按编号互相覆盖导致其中一篇在导图与未关联面板中永久消失。 */
  const counts = new Map<string, number>();
  for (const model of sorted) {
    const next = (counts.get(model.id) ?? 0) + 1;
    counts.set(model.id, next);
    if (next === 1) continue;
    const baseId = model.id;
    model.id = `${baseId}#${next}`;
    model.aliasIds = [...new Set([baseId, ...(model.aliasIds ?? [])])];
  }
  return sorted;
}
