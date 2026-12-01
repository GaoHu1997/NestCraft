/** 只合并仍在执行的相同范围请求；成功／失败后释放，显式刷新可以重新读取磁盘。 */
export function mergeInFlight<T>(load: (scope: string) => Promise<T>): (scope: string) => Promise<T> {
  const pending = new Map<string, Promise<T>>();
  return scope => {
    const existing = pending.get(scope);
    if (existing) return existing;
    // 延至微任务执行，令同步抛错也经过同一个终态清理路径。
    const request = Promise.resolve().then(() => load(scope)).finally(() => {
      if (pending.get(scope) === request) pending.delete(scope);
    });
    pending.set(scope, request);
    return request;
  };
}
