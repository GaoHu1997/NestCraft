import * as api from "@/api";
import { mergeInFlight } from "./projectLoading";

/** CR-163：需求索引与源清单的项目级共享加载。
 *
 *  原实现把 `readRequirements` / `readRequirementSources` 散落在需求页、任务页、派发选择器、
 *  新建节点与右栏预览里，同一项目的一次切换会重复发起全盘扫描，后端同项目的扫描锁
 *  （`REQUIREMENT_BUSY`）还会直接把并发调用拒成 `BUSY_RETRY`。
 *
 *  这里做两件事：
 *  1. 在途合并——同项目并发请求共享同一个 Promise；
 *  2. 短窗口复用——20 秒内直接返回上次结果，覆盖「需求 → 任务 → 派发选择器」的连续切换。
 *  写操作（保存/新建/删除文档）后由调用方传 `force` 绕过缓存；磁盘变化另有后端指纹缓存兜底。
 */
const REUSE_MS = 20_000;

export interface CachedLoader<T> {
  (scope: string, force?: boolean): Promise<T>;
}

function makeLoader<T>(loader: (scope: string) => Promise<T>): CachedLoader<T> {
  const pending = mergeInFlight(loader);
  const cache = new Map<string, { at: number; value: Promise<T> }>();
  return (scope: string, force = false) => {
    const now = Date.now();
    const hit = cache.get(scope);
    if (!force && hit && now - hit.at < REUSE_MS) return hit.value;
    const value = pending(scope);
    cache.set(scope, { at: now, value });
    value.catch(() => {
      if (cache.get(scope)?.value === value) cache.delete(scope);
    });
    return value;
  };
}

const requirementTrees = makeLoader<api.RequirementNode[]>(projectId => api.readRequirements(projectId));
const requirementManifests = makeLoader<api.RequirementSources>(projectId => api.readRequirementSources(projectId));

/** 需求树（派生索引投影）。 */
export const loadRequirementTree = requirementTrees;
/** 完整需求源清单（含验收标准与场景）。 */
export const loadRequirementManifest = requirementManifests;
