/** 预置项目按受信 ID/容器路径识别；同名用户项目不得自动载入。 */
import * as api from "@/api";
import { loadSample } from "./office-samples";
import type { SampleKind } from "./office-samples";
import { isLoaded } from "./office-model";

const SEED_FLAG = "office.demo.seeded";
const ID_FLAG = "office.demo.projectIds";
const DEMOS: { name: string; kind: SampleKind; originalId: string }[] = [
  { name: "市场研究资料", kind: "research", originalId: "PRJ-1018" },
  { name: "品牌与官网", kind: "brand", originalId: "PRJ-1009" },
];
const trustedIds = new Map<string, SampleKind>();
let pending: Promise<boolean> | null = null;
let completed = false;
const normalizePath = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function isOfficeDemoProject(project: Pick<api.Project, "id" | "kind" | "name" | "rootUri">): boolean {
  if (project.kind !== "work") return false;
  return trustedIds.has(project.id) || DEMOS.some(d => d.originalId === project.id && d.name === project.name);
}
export function ensureOfficeProjectSample(project: Pick<api.Project, "id" | "kind" | "name" | "rootUri">): boolean {
  if (!isOfficeDemoProject(project) || isLoaded(project.id)) return false;
  const kind = trustedIds.get(project.id) ?? DEMOS.find(d => d.originalId === project.id)?.kind;
  return kind ? loadSample(project.id, kind) : false;
}

/** CR-163：返回「本轮是否真的有变化」。已播种的环境返回 false，调用方据此跳过
 * 全量 `list_projects`／`kb_list`／`server_list` 重刷（原实现每次启动都写库并二次刷新首屏）。 */
export function ensureOfficeDemoProjects(): Promise<boolean> {
  if (completed) return Promise.resolve(false);
  if (pending) return pending;
  pending = seed().then(changed => { completed = true; return changed; }).finally(() => { pending = null; });
  return pending;
}

async function seed(): Promise<boolean> {
  const [flag, ids, list] = await Promise.all([api.getSetting(SEED_FLAG), api.getSetting(ID_FLAG), api.listProjects()]);
  let stored: Record<string, SampleKind> = {};
  if (ids) {
    try {
      const value: unknown = JSON.parse(ids);
      if (value && typeof value === "object" && !Array.isArray(value)) for (const [id, kind] of Object.entries(value))
        if (kind === "research" || kind === "brand") stored[id] = kind;
    } catch { /* 旧标记损坏不按名称猜身份。 */ }
  }
  /* 只有真正新增/改认受信 ID 才算变化；重复认领同一身份不触发写库与重扫。 */
  let changed = false;
  const claim = (id: string, kind: SampleKind) => {
    if (trustedIds.get(id) === kind) return;
    trustedIds.set(id, kind);
    changed = true;
  };
  for (const p of list) {
    const original = DEMOS.find(d => d.originalId === p.id && d.name === p.name);
    if (p.kind === "work" && (stored[p.id] || original)) claim(p.id, stored[p.id] ?? original!.kind);
  }
  for (const demo of DEMOS) {
    if (ids && flag) continue; // 已登记稳定 ID 后不再按名称/目录重认新项目。
    // 旧版本只记录 seeded 时间：复用受管容器的精确路径核查身份，不拿同名新项目冒充。
    const dir = await api.appDataEnsureDir(`office-demo/${demo.name}`);
    const existing = !ids ? list.find(p => p.kind === "work" && p.name === demo.name && normalizePath(p.rootUri) === normalizePath(dir)) : undefined;
    if (existing) claim(existing.id, demo.kind);
    else if (!flag && !list.some(p => p.name === demo.name)) {
      const created = await api.createProject(demo.name, "work", dir);
      claim(created.id, demo.kind);
    }
  }
  // 删除过的项目不复活；仅存稳定身份，绝不存正文或覆盖用户草稿。
  if (changed) await api.setSetting(ID_FLAG, JSON.stringify(Object.fromEntries(trustedIds)));
  if (!flag) { await api.setSetting(SEED_FLAG, new Date().toISOString()); changed = true; }
  // 只有本轮新建过项目才需要重读列表；否则复用上面已取到的快照。
  const latest = changed ? await api.listProjects() : list;
  for (const p of latest) ensureOfficeProjectSample(p);
  return changed;
}
