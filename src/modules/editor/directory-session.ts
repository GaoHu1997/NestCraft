import type { DirectoryEntry, DirectoryPage } from "@/api/editor-performance";

export interface DirectoryState {
  children: string[];
  cursor: string | null;
  loaded: boolean;
  loading: boolean;
  error?: string;
  revision?: string;
  pages: number;
  generation: number;
  bytes: number;
  touched: number;
}
export interface TreeNode extends DirectoryEntry, DirectoryState { parent: string; expanded: boolean }
type Loader = (path: string, cursor: string | null) => Promise<DirectoryPage>;
type Job = { kind: "ensure" | "next" | "refresh"; promise: Promise<boolean> };
const initialDirectory = (): DirectoryState => ({ children: [], cursor: null, loaded: false, loading: false, pages: 0, generation: 0, bytes: 0, touched: 0 });
const entryBytes = (entry: DirectoryEntry) => 128 + (entry.name.length + entry.path.length) * 2;
const sameEntry = (a: DirectoryEntry, b: DirectoryEntry) => a.name === b.name && a.path === b.path && a.isDir === b.isDir && a.size === b.size;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** CR-125 / FEAT-007：仅项目编辑器会话内派生缓存，不绕过后端路径、游标或权限校验。 */
export class DirectoryTreeSession {
  readonly nodes = new Map<string, TreeNode>();
  readonly root = initialDirectory();
  readonly view = { scrollTop: 0, selected: null as string | null, focusKey: null as string | null };
  private listeners = new Set<() => void>();
  private jobs = new Map<string, Job>();
  private epoch = 0;
  private clock = 0;
  private active = 0;
  private queue: Array<() => void> = [];
  private refreshJob: Promise<boolean> | null = null;
  private readonly maxDirectories: number;
  private readonly maxBytes: number;

  constructor(private readonly loader: Loader, options: { maxDirectories?: number; maxBytes?: number } = {}) {
    this.maxDirectories = options.maxDirectories ?? 32;
    this.maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
  }

  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  publish(): void { for (const listener of this.listeners) listener(); }
  directory(path: string): DirectoryState | undefined { return path === "" ? this.root : this.nodes.get(path)?.isDir ? this.nodes.get(path) : undefined; }
  private touch(state: DirectoryState): void { state.touched = ++this.clock; }
  private directories(): Array<[string, DirectoryState]> { return [["", this.root], ...[...this.nodes].filter(([, node]) => node.isDir)] as Array<[string, DirectoryState]>; }
  cacheStats(): { directories: number; bytes: number } {
    const loaded = this.directories().filter(([, directory]) => directory.loaded);
    return { directories: loaded.length, bytes: loaded.reduce((total, [, directory]) => total + directory.bytes, 0) };
  }

  ensure(path: string): Promise<boolean> {
    const directory = this.directory(path);
    if (!directory) return Promise.resolve(false);
    this.touch(directory);
    const job = this.jobs.get(path);
    if (job) return job.promise;
    return directory.loaded ? Promise.resolve(!directory.error) : this.start(path, "ensure");
  }

  next(path: string): Promise<boolean> {
    const directory = this.directory(path);
    if (!directory) return Promise.resolve(false);
    const job = this.jobs.get(path);
    if (job) return job.promise;
    if (!directory.loaded) return this.ensure(path);
    return directory.cursor ? this.start(path, "next") : Promise.resolve(true);
  }

  refresh(path: string): Promise<boolean> {
    const directory = this.directory(path);
    if (!directory) return Promise.resolve(false);
    const job = this.jobs.get(path);
    if (job?.kind === "refresh") return job.promise;
    // 新刷新使同目录旧页失效；旧请求仍受4并发队列约束，迟到不发布。
    directory.generation++;
    return this.start(path, "refresh");
  }

  setExpanded(path: string, expanded: boolean): void {
    const node = this.nodes.get(path);
    if (!node?.isDir) return;
    node.expanded = expanded; this.touch(node); this.publish();
  }

  /** 目录请求共用同一槽位队列；排队恢复时先检查代次，避免发出已经失效的读取。 */
  private schedule<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.active++;
        void run().then(resolve, reject).finally(() => { this.active--; this.drain(); });
      });
      this.drain();
    });
  }
  private drain(): void { while (this.active < 4 && this.queue.length) this.queue.shift()!(); }

  private start(path: string, kind: Job["kind"]): Promise<boolean> {
    const directory = this.directory(path);
    if (!directory) return Promise.resolve(false);
    const epoch = this.epoch, generation = directory.generation;
    const valid = () => this.epoch === epoch && this.directory(path) === directory && directory.generation === generation;
    const targetCount = kind === "refresh" ? directory.children.length : 0;
    const targetPages = kind === "refresh" ? Math.max(1, directory.pages) : 1;
    const startCursor = kind === "next" ? directory.cursor : null;
    directory.loading = true; directory.error = undefined; this.touch(directory);
    const job: Job = { kind, promise: Promise.resolve(false) };
    const run = async (): Promise<boolean> => {
      try {
        const entries: DirectoryEntry[] = [], seen = new Set<string>();
        let cursor = startCursor, revision: string | undefined, pages = 0, stagedBytes = 0;
        const visitedCursors = new Set<string>();
        do {
          const result = await this.schedule(async () => valid() ? this.loader(path, cursor) : null);
          if (!result || !valid()) return false;
          if (result.complete !== (result.nextCursor === null)) throw new Error("DIRECTORY_INCOMPLETE: 目录分页状态不一致，请刷新");
          if (revision !== undefined && revision !== result.directoryRevision) throw new Error("DIRECTORY_CHANGED: 目录分页版本已改变，请刷新");
          if (kind === "next" && directory.revision !== result.directoryRevision) throw new Error("DIRECTORY_CHANGED: 目录已改变，请重新加载");
          revision = result.directoryRevision;
          for (const entry of result.items) {
            if (seen.has(entry.path) || (kind === "next" && directory.children.includes(entry.path))) throw new Error("DIRECTORY_INCOMPLETE: 目录分页含重复项，请刷新");
            seen.add(entry.path); entries.push(entry); stagedBytes += entryBytes(entry);
            if (stagedBytes > this.maxBytes) throw new Error("DIRECTORY_CACHE_LIMIT: 目录缓存超过32MiB，未截断为成功结果");
          }
          pages++; cursor = result.nextCursor;
          if (cursor) {
            if (cursor === startCursor || visitedCursors.has(cursor) || result.items.length === 0) throw new Error("CURSOR_INVALID: 目录游标没有前进，请刷新");
            visitedCursors.add(cursor);
          }
        } while (kind === "refresh" && cursor && (pages < targetPages || entries.length < targetCount));
        if (!valid()) return false;
        const finalBytes = (kind === "next" ? directory.bytes : 0) + stagedBytes;
        this.admit(path, finalBytes);
        if (!valid()) return false;
        const previous = directory.children;
        const children = kind === "next" ? [...previous] : [];
        for (const entry of entries) {
          const old = this.nodes.get(entry.path);
          if (old && old.isDir !== entry.isDir) this.dropDescendants(old);
          const node = old && old.isDir === entry.isDir
            ? sameEntry(old, entry) ? old : Object.assign(old, entry)
            : { ...entry, ...initialDirectory(), parent: path, expanded: false };
          this.nodes.set(entry.path, node);
          children.push(entry.path);
        }
        if (kind !== "next") {
          const retained = new Set(children);
          for (const removed of previous) if (!retained.has(removed)) this.dropNode(removed);
        }
        if (children.length !== previous.length || children.some((child, index) => child !== previous[index])) directory.children = children;
        directory.cursor = cursor; directory.revision = revision; directory.pages = kind === "next" ? directory.pages + pages : pages;
        directory.bytes = finalBytes; directory.loaded = true; this.touch(directory);
        return true;
      } catch (error) {
        if (valid()) directory.error = message(error);
        return false;
      } finally {
        if (this.jobs.get(path) === job) this.jobs.delete(path);
        if (valid()) { directory.loading = false; this.publish(); }
      }
    };
    // 延后执行，先登记job；同步返回的Promise与所有同目录调用共享。
    job.promise = Promise.resolve().then(run);
    this.jobs.set(path, job);
    this.publish();
    return job.promise;
  }

  private dropDescendants(directory: DirectoryState): void {
    for (const child of [...directory.children]) this.dropNode(child);
    directory.children = []; directory.loaded = false; directory.cursor = null; directory.revision = undefined;
    directory.pages = 0; directory.bytes = 0; directory.error = undefined; directory.loading = false; directory.generation++;
  }
  private dropNode(path: string): void {
    const node = this.nodes.get(path);
    if (!node) return;
    this.dropDescendants(node); this.nodes.delete(path); this.jobs.delete(path);
  }

  private admit(path: string, bytes: number): void {
    if (bytes > this.maxBytes) throw new Error("DIRECTORY_CACHE_LIMIT: 目录缓存超过32MiB，未截断为成功结果");
    for (;;) {
      const loaded = this.directories().filter(([key, state]) => key !== path && state.loaded);
      const totalBytes = loaded.reduce((total, [, directory]) => total + directory.bytes, bytes);
      if (loaded.length + 1 <= this.maxDirectories && totalBytes <= this.maxBytes) return;
      const isAncestor = (ancestor: string, child: string) => {
        let node = this.nodes.get(child);
        while (node) { if (node.parent === ancestor) return true; node = this.nodes.get(node.parent); }
        return false;
      };
      const candidate = loaded.filter(([key]) => key !== "" && !this.nodes.get(key)?.expanded && !this.jobs.has(key)
        && !isAncestor(key, path) && ![...this.jobs.keys()].some(child => isAncestor(key, child))).sort((a, b) => a[1].touched - b[1].touched)[0];
      if (!candidate) throw new Error("DIRECTORY_CACHE_LIMIT: 目录缓存已达预算，请折叠部分目录后重试");
      this.dropDescendants(candidate[1]);
    }
  }

  /** 已确认磁盘操作后只失效相关子树；父目录的原行顺序待刷新结果原位合并。 */
  removeSubtree(path: string, parent?: string): void {
    const owner = parent ?? this.nodes.get(path)?.parent;
    this.dropNode(path);
    if (owner !== undefined) {
      const directory = this.directory(owner);
      if (directory) directory.children = directory.children.filter(child => child !== path);
    }
    this.publish();
  }

  refreshParents(paths: readonly string[]): Promise<boolean> {
    // 磁盘操作已提交：即使有旧刷新在途，也必须使其失效，不能复用操作前的结果。
    return Promise.all([...new Set(paths)].map(path => {
      const directory = this.directory(path);
      if (!directory) return Promise.resolve(false);
      directory.generation++;
      return this.start(path, "refresh");
    })).then(results => results.every(Boolean));
  }

  /** 根先完成，然后按祖先深度分层；每层复用全会话最大4并发和各目录已加载页范围。 */
  refreshLoaded(): Promise<boolean> {
    if (this.refreshJob) return this.refreshJob;
    const epoch = this.epoch;
    const loaded = this.directories().filter(([path, state]) => path !== "" && state.loaded).map(([path]) => path);
    const depth = (path: string): number => {
      let current = this.nodes.get(path), count = 0;
      const seen = new Set<string>();
      while (current && !seen.has(current.path)) { seen.add(current.path); count++; current = this.nodes.get(current.parent); }
      return count;
    };
    const levels = new Map<number, string[]>();
    for (const path of loaded) { const level = depth(path); levels.set(level, [...levels.get(level) ?? [], path]); }
    const failed = new Set<string>();
    const hasFailedAncestor = (path: string) => {
      let current = this.nodes.get(path);
      while (current) { if (failed.has(current.parent)) return true; current = this.nodes.get(current.parent); }
      return false;
    };
    const run = async () => {
      if (!await this.refresh("")) return false;
      for (const [, paths] of [...levels].sort((a, b) => a[0] - b[0])) {
        if (epoch !== this.epoch) return false;
        await Promise.all(paths.filter(path => this.directory(path)?.loaded && !hasFailedAncestor(path)).map(async path => { if (!await this.refresh(path)) failed.add(path); }));
      }
      return failed.size === 0;
    };
    const promise = run().finally(() => { if (this.refreshJob === promise) this.refreshJob = null; });
    this.refreshJob = promise;
    return promise;
  }

  /** CodeArea根变化或关闭时释放；旧I/O可以结束，但不得再写入新会话。 */
  dispose(): void {
    this.epoch++; this.jobs.clear(); this.nodes.clear(); Object.assign(this.root, initialDirectory());
    this.view.scrollTop = 0; this.view.selected = null; this.view.focusKey = null; this.refreshJob = null;
  }
}
