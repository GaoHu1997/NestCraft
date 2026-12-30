/**
 * Tauri invoke 封装与类型（与 src-tauri/src/models.rs 对应）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<any>;

let _invoke: Invoke | null = null;

/** 初始化 invoke（Tauri 环境）或浏览器 mock（占位，未接后端时给出可见错误）。 */
export function setupInvoke() {
  // 动态导入避免浏览器直开时崩溃
  if (window.__TAURI_INTERNALS__) {
    import("@tauri-apps/api/core").then(({ invoke }) => {
      _invoke = invoke as Invoke;
    });
  }
}

export async function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!_invoke) {
    await new Promise((r) => setTimeout(r, 50));
    if (window.__TAURI_INTERNALS__) {
      const { invoke: inv } = await import("@tauri-apps/api/core");
      _invoke = inv as Invoke;
    }
  }
  if (!_invoke) {
    throw new Error("未在 Tauri 环境中运行（未找到 __TAURI_INTERNALS__）。请使用 npm run tauri dev 启动。");
  }
  const raw = await _invoke(cmd, args);
  if (/^(set_setting|set_theme|provider_(save|delete|set_disabled)|model_routing_(save|save_auto|delete)|sdk_(set_enabled|run_job|detect_one)|skill_(save|delete|set_enabled|import_folder)|mcp_(save|delete|set_enabled|import_source)|tool_set_enabled)$/.test(cmd)) {
    window.dispatchEvent(new CustomEvent("app:settings-changed", { detail: { command: cmd } }));
  }
  if (/^(create_project|update_project|delete_project)$/.test(cmd)) {
    window.dispatchEvent(new CustomEvent("app:projects-changed", { detail: { command: cmd } }));
  }
  return raw as T;
}

// ---------- 通用 ----------

export const ping = () => invoke<string>("ping");
export const appDataDir = () => invoke<string>("app_data_dir");
export const getSetting = (key: string) => invoke<string | null>("get_setting", { key });
export const setSetting = (key: string, value: string | null) => invoke<void>("set_setting", { key, value });
// 数据库管理：密码仅随相关 IPC 请求传输；后端在本机加密后随数据源配置保存。
export type DatabaseKind = "mysql" | "oracle" | "sqlserver" | "tidb" | "postgresql" | "dameng" | "kingbase";
export interface DatabaseSource { id: string; name: string; kind: DatabaseKind; host: string; port: number; user: string; database: string; driver: string; }
export interface DatabaseTable { name: string; schema: string; kind: string; }
export interface DatabaseColumn { name: string; dataType: string; size: number | null; nullable: boolean; defaultValue: string | null; position: number; }
export interface DatabaseResultSet { columns: string[]; rows: (string | null)[][]; truncated: boolean; }
export interface DatabaseQueryResult { columns: string[]; rows: (string | null)[][]; truncated: boolean; extraResultSets?: DatabaseResultSet[]; }
export interface DatabaseDriverInfo { name: string; odbcVersion: string | null; driverVersion: string | null; apiLevel: string | null; sqlLevel: string | null; }
export interface DatabaseDriverInventory { processBits: number; driverNames: string[]; drivers: DatabaseDriverInfo[]; }
export const databaseDriverInventory = () => invoke<DatabaseDriverInventory>("database_driver_inventory");
export const databaseSourceList = () => invoke<DatabaseSource[]>("database_source_list");
export const databaseSourceSave = (source: DatabaseSource, password: string) => invoke<void>("database_source_save", { source, password: password || null });
export const databaseSourceDelete = (id: string) => invoke<void>("database_source_delete", { id });
export const databaseSourceTest = (source: DatabaseSource, password: string) => invoke<void>("database_source_test", { source, password: password || null });
export const databaseSourceConnect = (source: DatabaseSource, password: string) => invoke<void>("database_source_connect", { source, password: password || null });
export const databaseSourceDisconnect = (id: string) => invoke<void>("database_source_disconnect", { id });
export const databaseTableList = (id: string) => invoke<DatabaseTable[]>("database_table_list", { id });
export const databaseTableColumns = (id: string, schema: string, table: string) => invoke<DatabaseColumn[]>("database_table_columns", { id, schema, table });
export const databaseTablePrimaryKeys = (id: string, schema: string, table: string) => invoke<string[]>("database_table_primary_keys", { id, schema, table });
export const databaseUpdateRow = (id: string, schema: string, table: string, keyColumns: string[], keyValues: string[], setColumn: string, setValue: string | null) => invoke<number | null>("database_update_row", { id, schema, table, keyColumns, keyValues, setColumn, setValue });
export const databaseDeleteRow = (id: string, schema: string, table: string, keyColumns: string[], keyValues: string[]) => invoke<number | null>("database_delete_row", { id, schema, table, keyColumns, keyValues });
export interface DatabaseRowEdit { keyColumns: string[]; keyValues: string[]; setColumn: string; setValue: string | null; }
export interface DatabaseTablePage { columns: string[]; rows: (string | null)[][]; hasMore: boolean; }
export const databaseApplyRowEdits = (id: string, schema: string, table: string, edits: DatabaseRowEdit[]) => invoke<number>("database_apply_row_edits", { id, schema, table, edits });
export const databaseInsertRows = (id: string, schema: string, table: string, columns: string[], rows: (string | null)[][]) => invoke<number>("database_insert_rows", { id, schema, table, columns, rows });
export const databaseTablePage = (id: string, schema: string, table: string, limit: number, offset: number) => invoke<DatabaseTablePage>("database_table_page", { id, schema, table, limit, offset });
export const databaseQuery = (id: string, sql: string) => invoke<DatabaseQueryResult>("database_query", { id, sql });
export const databaseTransactionBegin = (id: string) => invoke<void>("database_transaction_begin", { id });
export const databaseTransactionCommit = (id: string) => invoke<void>("database_transaction_commit", { id });
export const databaseTransactionRollback = (id: string) => invoke<void>("database_transaction_rollback", { id });
export const getTheme = () => invoke<string>("get_theme");
export const setThemeCmd = (theme: string) => invoke<void>("set_theme", { theme });

// ---------- 软件更新（CR-046） ----------

export interface UpdateAsset {
  url: string;
  mirrors: string[];
  sha256: string;
  size: number;
}

export interface UpdateManifest {
  version: string;
  notes: string;
  pub_date: string;
  installer?: UpdateAsset | null;
  portable?: UpdateAsset | null;
}

export type UpdateKind = "installed" | "portable" | "unsupported";

export interface UpdateEnvironment {
  kind: UpdateKind;
  current_version: string;
  exe_path: string;
  updatable: boolean;
}

export interface UpdateCheckResult {
  current_version: string;
  update_available: boolean;
  manifest: UpdateManifest | null;
  asset: UpdateAsset | null;
  message: string;
}

export interface UpdateStatus {
  phase: "idle" | "downloading" | "verifying" | "ready" | "applying" | "unsupported" | string;
  done: number;
  total: number;
  speed: number;
  message: string;
  staged_file: string | null;
  kind: UpdateKind | string;
  version: string | null;
}

export const updateEnvironment = () => invoke<UpdateEnvironment>("update_environment");
export const updateCheck = () => invoke<UpdateCheckResult>("update_check");
export const updateDownload = (expectedVersion: string, expectedSha256: string) =>
  invoke<string>("update_download", { expectedVersion, expectedSha256 });
export const updateStatus = () => invoke<UpdateStatus>("update_status");
export const updateApply = (expectedSha256: string | null) =>
  invoke<void>("update_apply", { expectedSha256 });

// ---------- 项目 ----------

export interface Project {
  id: string;
  name: string;
  kind: "code" | "work";
  rootUri: string;
  /** CR-051：内置图标 id（项目与知识库共用 50 个白名单）；null 按类型推导显示。 */
  icon: string | null;
  /** CR-051 r6：背景色卡 id（10 色之一）；null 按类型默认，旧项目保持原显示。 */
  iconColor: string | null;
  createdAt: number;
  updatedAt: number;
  /** CR-072：负责人、描述、标签（空串/空数组=未设置）。 */
  owner: string;
  description: string;
  tags: string[];
  /** CR-072：派生统计——需求故事完成数/总数、活跃运行数（只读）。 */
  storyTotal: number;
  storyDone: number;
  runningCount: number;
}

export interface RequirementNode {
  entityId: string;
  kind: "vision" | "epic" | "feature" | "story" | "bug";
  parentId: string | null;
  title: string;
  status: string | null;
  owner: string | null;
  sourceUri: string;
  children: RequirementNode[];
}

export const listProjects = () => invoke<Project[]>("list_projects");
/** CR-201：工作区系统默认项目（固定 id='default'，文件存于数据根 default-project/；不在项目管理中显示）。 */
export const workspaceDefaultProject = () => invoke<Project>("workspace_default_project");

/* ===== CR-078：概览页日程 / 待办 / 用量 / 天气 ===== */

export interface ScheduleEvent {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  allDay: boolean;
  startTime: string;
  endTime: string;
  note: string;
  color: string;
  createdAt: number;
  updatedAt: number;
}

export interface ScheduleTodo {
  id: string;
  date: string;
  title: string;
  done: boolean;
  createdAt: number;
  updatedAt: number;
}

export const scheduleEventList = (from: string, to: string) =>
  invoke<ScheduleEvent[]>("schedule_event_list", { from, to });
export const scheduleEventSave = (event: ScheduleEvent) =>
  invoke<ScheduleEvent>("schedule_event_save", { event });
export const scheduleEventDelete = (id: string) => invoke<void>("schedule_event_delete", { id });
export const scheduleTodoList = (date: string) => invoke<ScheduleTodo[]>("schedule_todo_list", { date });
export const scheduleTodoSave = (todo: ScheduleTodo) => invoke<ScheduleTodo>("schedule_todo_save", { todo });
export const scheduleTodoDelete = (id: string) => invoke<void>("schedule_todo_delete", { id });

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  requests: number;
  cacheHitRate: number | null;
}
export interface UsageDay { date: string; inputTokens: number; outputTokens: number; cacheTokens: number; requests: number; }
export interface UsageHourModel { name: string; inputTokens: number; outputTokens: number; cacheTokens: number; requests: number; }
export interface UsageHour { hour: number; inputTokens: number; outputTokens: number; cacheTokens: number; requests: number; models: UsageHourModel[]; }
export interface UsageModel {
  name: string; providerId: string | null; cliId: string | null; source: string;
  inputTokens: number; outputTokens: number; cacheTokens: number; requests: number; cacheHitRate: number | null;
}
export interface UsageProvider {
  name: string; inputTokens: number; outputTokens: number; cacheTokens: number; requests: number; cacheHitRate: number | null;
}
export interface UsageStats {
  range: string; from: string; to: string; asOf: number;
  totals: UsageTotals; days: UsageDay[]; hours: UsageHour[];
  models: UsageModel[]; providers: UsageProvider[]; unknownSources: number;
}
export const usageStats = (range: string, from?: string, to?: string) =>
  invoke<UsageStats>("usage_stats", { range, from: from ?? null, to: to ?? null });

export interface WeatherNow {
  city: string; temp: number; low: number; high: number; text: string; code: string;
  updatedAt: number; lat: number; lon: number; cached: boolean; degraded: string | null;
}
export type WeatherResult =
  | { kind: "ok"; weather: WeatherNow }
  | { kind: "unavailable"; reason: string }
  | { kind: "disabled" };
export const weatherCurrent = () => invoke<WeatherResult>("weather_current");
export const weatherRefresh = () => invoke<WeatherResult>("weather_refresh");
export const createProject = (name: string, kind: string, rootUri: string, owner?: string, description?: string, tags?: string[], projectId?: string) =>
  invoke<Project>("create_project", { name, kind, rootUri, owner: owner ?? null, description: description ?? null, tags: tags ?? null, id: projectId ?? null });
export const deleteProject = (id: string) => invoke<void>("delete_project", { id });
/**
 * CR-051：icon / iconColor 参数缺省（undefined）=保持不变；null=清空回默认；
 * 字符串=50 个内置图标之一 / 10 个色卡之一（非法 id 服务端拒绝）。
 */
export const updateProject = (id: string, name: string, rootUri?: string, icon?: string | null, iconColor?: string | null, owner?: string, description?: string, tags?: string[]) =>
  invoke<Project>("update_project", {
    id,
    name,
    rootUri: rootUri ?? null,
    ...(icon === undefined ? {} : { icon: icon === null ? "" : icon }),
    ...(iconColor === undefined ? {} : { iconColor: iconColor === null ? "" : iconColor }),
    ...(owner === undefined ? {} : { owner }),
    ...(description === undefined ? {} : { description }),
    ...(tags === undefined ? {} : { tags }),
  });
export const pickProjectDirectory = () => invoke<string | null>("pick_project_directory");
/** 打开系统文件选择器（多选、任意类型），返回所选文件的绝对路径；取消返回空数组。只返回路径，不上传。 */
export const pickLocalFiles = () => invoke<string[]>("pick_local_files");
export const readRequirements = (projectId: string) =>
  invoke<RequirementNode[]>("read_requirements", { projectId });
export interface RequirementSource {
  sourceUri: string;
  node: RequirementNode | null;
  error: string | null;
  warning: string | null;
}
export interface RequirementSources {
  rootUri: string;
  sources: RequirementSource[];
  warnings: string[];
}
export const readRequirementSources = (projectId: string) => invoke<RequirementSources>("read_requirement_sources", { projectId });

/* ===== CR-208：逆向特性评分台账只读查询（FEAT-003 需求树标记消费；无任何写入口） ===== */
export type ReverseScoreBand = "high" | "mid" | "low";
export interface ReverseScoreOrigin {
  origin: string;
  firstRunId: string;
  firstWrittenAt: string;
  lastRunId: string;
  lastWrittenAt: string;
  lastWriteAction: "create" | "update" | string;
  docHashAtWrite: string;
  createdAt: string;
}
export interface ReverseScoreLatest {
  id: number;
  status: "scored";
  score: number;
  band: ReverseScoreBand;
  evidenceScore: number | null;
  coverageScore: number | null;
  semanticsScore: number | null;
  current: boolean;
  /** matched | hash_mismatch | source_missing | project_unavailable | scan_failed */
  currentReason: string;
  documentHash: string;
  runId: string;
  nodeRunId: string;
  scorerProvider: string | null;
  scorerModel: string | null;
  promptVersion: string | null;
  failureCategory: null;
  createdAt: string;
  scoredAt: string;
}
export interface ReverseScoreFailed {
  id: number;
  status: "failed";
  score: null;
  band: null;
  evidenceScore: null;
  coverageScore: null;
  semanticsScore: null;
  current?: boolean;
  documentHash: string;
  runId: string;
  nodeRunId: string;
  scorerProvider: string | null;
  scorerModel: string | null;
  promptVersion: string | null;
  failureCategory: string | null;
  createdAt: string;
}
export interface ReverseScoreHistoryRow {
  id: number;
  status: "scored" | "failed";
  score: number | null;
  band: ReverseScoreBand | null;
  evidenceScore: number | null;
  coverageScore: number | null;
  semanticsScore: number | null;
  current: boolean;
  documentHash: string;
  runId: string;
  nodeRunId: string;
  scorerProvider: string | null;
  scorerModel: string | null;
  promptVersion: string | null;
  failureCategory: string | null;
  createdAt: string;
}
export interface ReverseRequirementScoreItem {
  entityId: string;
  origin: ReverseScoreOrigin | null;
  latest: ReverseScoreLatest | null;
  latestFailed: ReverseScoreFailed | null;
  history: ReverseScoreHistoryRow[];
}
export interface ReverseRequirementScoresList {
  projectId: string;
  hashScanState: "ok" | "project_unavailable" | "scan_failed";
  items: ReverseRequirementScoreItem[];
}
export const reverseRequirementScoresList = (projectId: string) =>
  invoke<ReverseRequirementScoresList>("reverse_requirement_scores_list", { projectId });

/* ===== CR-216：数据库设计模型（一表一模型，存应用 SQLite；需求导图/全文预览/设计页只读消费） ===== */
export interface DesignModelField {
  ordinal: number;
  name: string;
  chineseName: string;
  type: string;
  required: boolean;
  note: string;
}
/** 一个模型即一张数据表；title 由宿主生成，格式为「中文名（表名）」。 */
export interface DesignModelItem {
  id: string;
  modelKey: string;
  tableName: string;
  chineseName: string;
  title: string;
  description: string;
  fields: DesignModelField[];
  /** 关联的 Feature 编号（design_model_feature）；挂在特性下的每个模型节点对应一张表。 */
  featureIds: string[];
  createdAt: string;
  updatedAt: string;
}
export interface DesignModelList {
  projectId: string;
  items: DesignModelItem[];
}
export const designModelList = (projectId: string) =>
  invoke<DesignModelList>("design_model_list", { projectId });

/** Authoritative requirements compiled by the host for one Feature dispatch preflight. */
export interface DispatchSourceNode extends RequirementNode { summary?: string | null; estimate?: string | null; }
export interface DispatchRequirementScenario {
  id: string; title: string; kind: string; given: string; when: string; then: string;
  acceptanceCriteria: string[];
  design: { ui: { refs: string[]; notApplicable: string | null }; lld: { refs: string[]; notApplicable: string | null }; db: { refs: string[]; notApplicable: string | null } };
  implementationRefs: string[];
  verification: { method: string; status: string; evidenceRefs: string[] };
  provenance: string;
}
export interface DispatchRequirementSource {
  sourceUri: string; relativeUri: string; documentHash: string | null; node: DispatchSourceNode | null;
  error: string | null; warning: string | null; metadataOrigin: string;
  acceptanceCriteria: { id: string; text: string; line: number }[];
  scenarios: DispatchRequirementScenario[]; issues: string[];
}
export interface DispatchObligation {
  obligationId: string; ownerStoryId: string; kind: string; sourceUri: string;
  sourceHash: string; line: number; text: string; itemHash: string;
}
export interface DispatchManifest {
  featureId: string; manifestHash: string; complete: boolean; ready: boolean;
  stories: DispatchRequirementSource[]; obligations: DispatchObligation[];
  frozenSources: { sourceUri: string; relativeUri: string; sourceHash: string }[];
  blockingIssues: string[];
}
export interface DispatchMethodPreview { obligationId: string; methodRef: string | null; blocker: string | null; }
export interface DispatchPreview {
  baseline: string | null; baselineBlocker: string | null; manifest: DispatchManifest;
  methods: DispatchMethodPreview[];
  requiredPublishedInputs: { successorStory: string; predecessorStory: string; artifactKey: string; producerFeature: string;
    expectedRevision: string | null; declarationHash: string; liveInThisBatch: boolean }[];
  publicationCandidates: import("./artifact-publication-contract").PublicationSummary[];
  inputPreviewHash: string;
}
export type DispatchDisposition = "execute" | "deferred" | "cancelled" | "notReady";
export interface DispatchDecision { storyId: string; disposition: DispatchDisposition; reason?: string | null; }
export interface DispatchPrepareInput {
  projectId: string; featureId: string; expectedSourceHash: string; expectedBaseline: string;
  requestId: string; scopeStoryId?: string | null; stories: DispatchDecision[];
  publishedInputs?: import("./artifact-publication-contract").PublishedInputSelection[];
  expectedInputPreviewHash?: string | null;
}
export interface DispatchBatch {
  id: string; projectId: string; scopeKind: string; status: string; revision: number; createdAt: number;
  tasks: ExecutionTask[]; dependencies: { id: string; predecessorTaskId: string | null; successorTaskId: string; requiredArtifactKey: string; gateState: string }[];
}
export interface DispatchPrepared {
  batch: DispatchBatch;
  publishedInputBinding: { schemaVersion: 2; requestId: string; projectId: string; featureId: string; sourceManifestHash: string;
    baseline: string; inputPreviewHash: string; publishedInputs: import("./artifact-publication-contract").PublishedInputSelection[] } | null;
  package: { id: string; revision: number; projectId: string; featureId: string; workLevel: string; state: string;
    packageHash: string; stories: { storyId: string; disposition: string; sourceHash: string; reasonRef: string | null }[];
    obligations: { obligationId: string; ownerStoryId: string; kind: string; applicability: string; methodRef: string | null; sourceLocator: string }[];
    coverage: { required: number; notApplicable: number; withMethod: number; mapped: number; missingMethod: string[]; missingMapping: string[]; ready: boolean };
  };
}
export const executionRequirementsDispatchPreview = (projectId: string, featureId: string) =>
  invoke<DispatchPreview>("execution_requirements_dispatch_preview", { projectId, featureId });
export const executionRequirementsDispatchPrepare = (input: DispatchPrepareInput) =>
  invoke<DispatchPrepared>("execution_requirements_dispatch_prepare", { input });
export type DispatchLookup = { state: "recorded"; prepared: DispatchPrepared } | { state: "notFound" };
/** Read-only reconciliation of the complete original request; notFound never unlocks it. */
export const executionRequirementsDispatchLookup = (input: DispatchPrepareInput) =>
  invoke<DispatchLookup>("execution_requirements_dispatch_lookup", { input });

export const readDoc = (sourceUri: string) => invoke<string>("read_doc", { sourceUri });
export const writeDoc = (sourceUri: string, content: string) => invoke<void>("write_doc", { sourceUri, content });
/** 在 app_data 下确保子目录存在并返回规范绝对路径（办公演示项目容器目录用） */
export const appDataEnsureDir = (rel: string) => invoke<string>("app_data_ensure_dir", { rel });

// ---------- 文件系统 ----------

export interface FileNode {
  name: string;
  path: string;
  isDir: boolean;
  size: number | null;
}

export const fsListDir = (rootUri: string, relPath: string) =>
  invoke<FileNode[]>("fs_list_dir", { rootUri, relPath });
export const fsListTree = (rootUri: string, maxDepth?: number, relPath?: string) =>
  invoke<FileNode[]>("fs_list_tree", { rootUri, maxDepth, relPath });
export const fsReadFile = (rootUri: string, path: string) => invoke<string>("fs_read_file", { rootUri, path });
export const fsWriteFile = (rootUri: string, path: string, content: string) =>
  invoke<void>("fs_write_file", { rootUri, path, content });
export const fsDeleteFile = (rootUri: string, path: string) => invoke<void>("fs_delete_file", { rootUri, path });
export interface SearchHit {
  path: string;
  lineNo: number;
  lineText: string;
}
export const fsSearch = (rootUri: string, query: string, limit?: number) =>
  invoke<SearchHit[]>("fs_search", { rootUri, query, limit });

// CR-195：AI 工作台侧栏文件管理（只读目录列举与预览，独立于编码区 fs_* 命令）。
export interface WorkbenchDirEntry {
  name: string;
  /** 相对项目根目录的 POSIX 风格路径。 */
  path: string;
  isDir: boolean;
  size: number | null;
}
export interface WorkbenchDirListing {
  entries: WorkbenchDirEntry[];
  truncated: boolean;
}
export type WorkbenchPreview =
  | { kind: "text"; text: string; bytes: number }
  | { kind: "image"; dataUrl: string; mime: string; bytes: number }
  | { kind: "empty"; bytes: number }
  | { kind: "tooLarge"; bytes: number; limit: number }
  | { kind: "unsupported"; bytes: number };
export const workbenchListFiles = (rootUri: string, relPath: string) =>
  invoke<WorkbenchDirListing>("workbench_list_files", { rootUri, relPath });
export const workbenchReadFile = (rootUri: string, path: string) =>
  invoke<WorkbenchPreview>("workbench_read_file", { rootUri, path });

// ---------- Git ----------

export interface GitChange {
  path: string;
  oldPath: string | null;
  staged: string | null;
  unstaged: string | null;
  untracked: boolean;
}

export interface GitStatus {
  repoRoot: string;
  state: "ready" | "no-repo" | "detached" | "error";
  branch: string | null;
  headOid: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  changes: GitChange[];
}

export interface BranchEntry {
  name: string;
  kind: "local" | "remote";
  current: boolean;
  ahead: number | null;
  behind: number | null;
}

export interface CommitEntry {
  hash: string;
  short: string;
  authorName: string;
  authorEmail: string;
  date: string;
  parents: string[];
  subject: string;
  body: string;
  refs: string[];
}

export interface CommitFileEntry {
  path: string;
  oldPath: string | null;
  status: string;
  insertions: number | null;
  deletions: number | null;
}

/** CR-067：提交历史筛选（服务端执行，避免只在已加载页内过滤）。 */
export interface GitLogFilters {
  all?: boolean;
  /** CR-067：指定单分支/引用查询（优先于 all）。 */
  branch?: string;
  author?: string;
  since?: string;
}

/** CR-067：一个远程（名称 + fetch 地址）。 */
export interface RemoteEntry {
  name: string;
  url: string;
}

/** CR-067：国内加速配置。 */
export interface AccelConfig {
  enabled: boolean;
  url: string;
}

/** CR-067：密钥列表项，只含元信息，不含令牌。 */
export interface CredentialHostEntry {
  host: string;
  username: string;
  savedAt: string;
}

/** 当前仓库远端主机的令牌配置状态（不回传令牌）。 */
export interface GitCredentialStatus {
  host: string | null;
  credential: boolean;
}

export const gitStatus = (repoPath: string) => invoke<GitStatus>("git_status", { repoPath });
export const gitStage = (repoPath: string, paths: string[]) => invoke<void>("git_stage", { repoPath, paths });
export const gitUnstage = (repoPath: string, paths: string[]) => invoke<void>("git_unstage", { repoPath, paths });
export const gitDiscard = (repoPath: string, paths: string[]) => invoke<void>("git_discard", { repoPath, paths });
export const gitCommit = (repoPath: string, message: string) => invoke<string>("git_commit", { repoPath, message });
export const gitDiffFile = (repoPath: string, path: string, staged: boolean) =>
  invoke<string>("git_diff_file", { repoPath, path, staged });
export const gitBranches = (repoPath: string) => invoke<BranchEntry[]>("git_branches", { repoPath });
export const gitSwitchBranch = (repoPath: string, name: string, create: boolean) =>
  invoke<void>("git_switch_branch", { repoPath, name, create });
export const gitLog = (repoPath: string, limit?: number, skip?: number, filters?: GitLogFilters) =>
  invoke<CommitEntry[]>("git_log", {
    repoPath,
    limit,
    skip,
    all: filters?.all,
    branch: filters?.branch,
    author: filters?.author,
    since: filters?.since,
  });
export const gitCommitFiles = (repoPath: string, hash: string) =>
  invoke<CommitFileEntry[]>("git_commit_files", { repoPath, hash });
export const gitFetch = (repoPath: string) => invoke<void>("git_fetch", { repoPath });
export const gitPullFfOnly = (repoPath: string) => invoke<void>("git_pull_ff_only", { repoPath });
export const gitPush = (repoPath: string) => invoke<void>("git_push", { repoPath });
export const gitBranchState = (repoPath: string) => invoke<GitStatus>("git_branch_state", { repoPath });

/* ---------- CR-067：远程 / 国内加速 / 按主机令牌 ---------- */

export const gitRemotes = (repoPath: string) => invoke<RemoteEntry[]>("git_remotes", { repoPath });
export const gitRemoteSave = (repoPath: string, name: string, url: string) =>
  invoke<void>("git_remote_save", { repoPath, name, url });
export const gitRemoteRemove = (repoPath: string, name: string) =>
  invoke<void>("git_remote_remove", { repoPath, name });
export const gitAccelGet = () => invoke<AccelConfig>("git_accel_get");
export const gitAccelSet = (enabled: boolean, url: string) =>
  invoke<AccelConfig>("git_accel_set", { enabled, url });
export const gitCredentialsList = () => invoke<CredentialHostEntry[]>("git_credentials_list");
/** 令牌只上行；返回条目不含令牌，列表与界面都不回显。 */
export const gitCredentialsSave = (host: string, token: string, username?: string) =>
  invoke<CredentialHostEntry>("git_credentials_save", { input: { host, token, username } });
export const gitCredentialsDelete = (host: string) =>
  invoke<void>("git_credentials_delete", { host });
export const gitCredentialStatus = (repoPath: string) =>
  invoke<GitCredentialStatus>("git_credential_status", { repoPath });

// ---------- 模型供应商 ----------

export type EffortMap = Record<string, string | null>;

export interface Provider {
  id: string;
  name: string;
  protocol: "anthropic" | "openai";
  apiMode?: "Chat" | "Responses" | "Anthropic";
  sortOrder?: number;
  disabled: boolean;
  headersJson: string | null;
  fingerprintJson: string | null;
  keys: ProviderKey[];
  endpoints: ProviderEndpoint[];
  models: ModelConfig[];
}

export interface ProviderKey {
  id: string;
  alias: string | null;
  masked: string;
  enabled: boolean;
  /** CR-059：'' 沿用供应商默认；Chat/Responses → OpenAI 端点，Anthropic → Anthropic 端点。 */
  protocol: string;
  /** CR-059：该密钥可用模型（空 = 全部）。 */
  models: string[];
  /** CR-059：范围来源 auto / manual。 */
  scopeSource: string | null;
  /** CR-059：最近一次探测完成时间（毫秒）。 */
  probedAt: number | null;
}

export interface ProviderEndpoint {
  id: string;
  protocol: string;
  baseUrl: string;
  enabled: boolean;
}

export interface ModelConfig {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  text: boolean;
  vision: boolean;
  imageGen: boolean;
  efforts: EffortMap;
  defaultEffort: string | null;
  contextWindow: number | null;
  maxTokens: number | null;
  /** CR-059：供应商内展示与候选顺序。 */
  sortOrder: number;
}

export interface ModelCandidate {
  providerId: string;
  providerName: string;
  protocol: string;
  modelRowId: string;
  modelId: string;
  displayName: string;
  vision: boolean;
  defaultEffort: string | null;
  efforts: EffortMap;
  contextWindow: number | null;
  maxTokens: number | null;
}

export interface ProviderDraft {
  id?: string;
  createId?: string;
  apiMode?: "Chat" | "Responses" | "Anthropic";
  name: string;
  protocol: "anthropic" | "openai";
  disabled: boolean;
  headersJson: string | null;
  keys: {
    id?: string;
    alias?: string;
    secret?: string;
    enabled: boolean;
    protocol?: string;
    models?: string[];
    scopeSource?: string | null;
  }[];
  endpoints: { id?: string; protocol: string; baseUrl: string; enabled: boolean }[];
  models: {
    id?: string;
    modelId: string;
    displayName: string;
    text: boolean;
    vision: boolean;
    imageGen: boolean;
    efforts: EffortMap;
    defaultEffort: string | null;
    contextWindow: number | null;
    maxTokens: number | null;
    sortOrder?: number | null;
  }[];
}

export const providerList = () => invoke<Provider[]>("provider_list");
export const providerSave = (draft: ProviderDraft) => invoke<string>("provider_save", { draft });
export const providerKeyReveal = (providerId: string, keyId: string) =>
  invoke<string>("provider_key_reveal", { providerId, keyId });
export const providerReorder = (ids: string[]) => invoke<void>("provider_reorder", { ids });
export const providerModelsReorder = (providerId: string, ids: string[]) =>
  invoke<void>("provider_models_reorder", { providerId, ids });
export const providerDelete = (id: string) => invoke<void>("provider_delete", { id });
export const providerSetDisabled = (id: string, disabled: boolean) =>
  invoke<void>("provider_set_disabled", { id, disabled });
export const modelCandidates = () => invoke<ModelCandidate[]>("model_candidates");
export type ModelRoutingStrategy = "order" | "rotate" | "speed" | "weight";
export type ModelDifficultyTier = "low" | "medium" | "high";
export interface ModelRouteMember { providerId: string; modelId: string; weight?: number }
export interface AutoRouteGroup {
  id: string;
  name: string;
  enabled: boolean;
  escalateOnExhausted: boolean;
  tiers: Record<ModelDifficultyTier, ModelRouteMember[]>;
}
/** CR-174：用户创建的自定义模型路由组（按顺序 / 流速 / 轮流 / 权重优先选模并依次故障切换）。 */
export interface ModelRouteGroup {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  strategy: ModelRoutingStrategy;
  members: ModelRouteMember[];
}
export interface ModelRouteConfig { version: number; autoGroup: AutoRouteGroup; groups: ModelRouteGroup[] }
export const modelRoutingList = () => invoke<ModelRouteConfig>("model_routing_list");
/** CR-201：默认路由 Auto 的只读可用性（启用、有效成员、覆盖协议）；配置损坏时后端返回安全默认。 */
export interface AutoRouteStatus { enabled: boolean; hasValidMembers: boolean; protocols: string[] }
export const modelRoutingAutoStatus = () => invoke<AutoRouteStatus>("model_routing_auto_status");
export const modelRoutingSaveAuto = (autoGroup: AutoRouteGroup) => invoke<ModelRouteConfig>("model_routing_save_auto", { autoGroup });
export const modelRoutingSave = (group: ModelRouteGroup) => invoke<ModelRouteConfig>("model_routing_save", { routeGroup: group });
export const modelRoutingDelete = (id: string) => invoke<ModelRouteConfig>("model_routing_delete", { id });
export interface ModelRouteSpeed { providerId: string; modelId: string; tokensPerSecond: number; measuredAt: number }
export const modelRoutingSpeeds = () => invoke<ModelRouteSpeed[]>("model_routing_speeds");
export interface DiscoveredModel {
  modelId: string;
  displayName: string;
  contextWindow: number | null;
  vision: boolean | null;
  thinking: boolean | null;
}
export const providerDiscoverModels = (providerId: string) =>
  invoke<DiscoveredModel[]>("provider_discover_models", { providerId });
/** CR-059：单个模型的思考档位解析结果。 */
export interface EffortResolution {
  modelId: string;
  efforts: EffortMap;
  defaultEffort: string | null;
  contextWindow: number | null;
  maxTokens: number | null;
  /** vendor / knowledge / vendor+knowledge / none */
  source: string;
  note: string | null;
  text: boolean | null;
  vision: boolean | null;
  imageGen: boolean | null;
  modalitySource: string | null;
  modalitySources?: { text: "vendor" | "knowledge" | "unknown"; vision: "vendor" | "knowledge" | "unknown"; imageGen: "vendor" | "knowledge" | "unknown" };
  vendorUnavailable?: boolean;
}
export const providerResolveEfforts = (providerId: string, modelIds: string[]) =>
  invoke<EffortResolution[]>("provider_resolve_efforts", { providerId, modelIds });

/** CR-059：按密钥探测模型范围的结果。served=null 表示未取到清单（保留原范围）。 */
export interface KeyProbeOutcome {
  keyId: string;
  alias: string | null;
  served: string[] | null;
  error: string | null;
}
export const providerProbeKeyScopes = (providerId: string) =>
  invoke<KeyProbeOutcome[]>("provider_probe_key_scopes", { providerId });

/** CR-059：生图配置。 */
export interface ImageCandidate {
  key: string;
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
  /** Anthropic 端点无 images 接口；false 时不可用。 */
  supported: boolean;
}
export interface ImageDefaults {
  size: string;
  quality: string;
  n: number;
  timeoutMin: number;
}
export interface ImageGenConfig {
  enabled: boolean;
  order: string[];
  defaults: ImageDefaults;
  outputDir: string;
  candidates: ImageCandidate[];
  unavailable: string[];
}
export const imageGenGet = () => invoke<ImageGenConfig>("image_gen_get");
export const imageGenSave = (config: ImageGenConfig) => invoke<void>("image_gen_save", { config });

export const fingerprintCheck = (providerId: string) =>
  invoke<{ results: { endpointId: string; url: string; status: string }[] }>("fingerprint_check", { providerId });

// ---------- CR-058 模型检测十九针探针 ----------

export type ProbeStatus = "pass" | "warn" | "fail" | "skip" | "na";
export interface ProbeItemState {
  code: string;
  name: string;
  status: ProbeStatus;
  ms: number;
  note: string;
}
/** CR-058 r5：P20 行为指纹归因（辅助信号，权重 0；概率性提示，不构成实锤）。 */
export interface ProbeAttributionCandidate {
  name: string;
  family: string;
  distance?: number;
  modelId?: string;
  rankScore?: number;
  probability?: number | null;
}
export interface ProbeAttribution {
  schemaVersion?: number;
  executionState?: "complete" | "partial" | "failed" | "cancelled" | "skipped";
  attributionState?: "ranked" | "accepted" | "ambiguous" | "out_of_reference" | "unavailable";
  validSamples?: number;
  reasonCodes?: string[];
  reference?: { version: string; modelCount: number; sourceTier: string; collectedAt: string; scope?: string };
  probabilityScope?: "closed_set" | null;
  samples?: { index: number; expectedCount: number; parsedNumbers?: number; reasonCode: string; error: string; durationMs: number }[];
  consistency: "match" | "mismatch" | "unknown";
  claimedFamily: string;
  candidates: ProbeAttributionCandidate[];
  note: string;
}
export type ProbeClientIdentity = "default" | "codex" | "claude";
export type ProbeProgressEvent = ProbeStepEvent | { type: "identity"; clientIdentity: ProbeClientIdentity; phase?: never };
export interface ProbeStepEvent {
  type: "probe" | "fingerprint";
  completed?: number;
  valid?: number;
  index: number;
  code: string;
  name: string;
  phase: "running" | "settled";
  status?: ProbeStatus;
  ms?: number;
  note?: string;
}
export interface ProbeReport {
  clientIdentity?: ProbeClientIdentity | null;
  type: "report";
  historyId: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelDisplayName: string;
  protocol: string;
  score: number;
  grade: string;
  ratingAvailable?: boolean;
  verdict: string;
  channel: string;
  summary: string;
  durationMs: number;
  items: ProbeItemState[];
  /** r5：旧记录/未执行时为 null，前端不渲染归因面板。 */
  attribution?: ProbeAttribution | null;
}
export interface ProbeHistoryItem {
  clientIdentity?: ProbeClientIdentity | null;
  id: string;
  providerName: string;
  modelId: string;
  modelDisplayName: string;
  protocol: string;
  score: number;
  grade: string;
  ratingAvailable?: boolean;
  verdict: string;
  channel: string;
  summary: string;
  durationMs: number;
  items: ProbeItemState[];
  attribution?: ProbeAttribution | null;
  createdAt: number;
}
export const modelProbeRun = (providerId: string, modelId: string, onEvent: (ev: ProbeProgressEvent) => void, runId?: string) =>
  import("@tauri-apps/api/core").then(({ invoke: inv, Channel }) => {
    const ch = new Channel<ProbeProgressEvent>();
    ch.onmessage = onEvent;
    return inv<ProbeReport>("model_probe_run", { providerId, modelId, runId, channel: ch });
  });
export const modelProbeHistoryList = () => invoke<ProbeHistoryItem[]>("model_probe_history_list");
export const modelProbeCancelFingerprint = (runId: string) => invoke<boolean>("model_probe_cancel_fingerprint", { runId });

// ---------- CR-193 模型检测：三题整数挑战取样 + 指纹库候选概率排序 ----------

export type DetectSampleStatus = "ok" | "invalid" | "failed" | "anomaly";
export interface DetectChallenge { index: number; lang: string; prompt: string; count: number }
export interface DetectChallenges { version: string; challenges: DetectChallenge[] }
export interface DetectSample {
  index: number;
  lang: string;
  prompt: string;
  expectedCount: number;
  status: DetectSampleStatus;
  validNumbers: number;
  minimumNumbers: number;
  minimumValue?: number | null;
  durationMs: number;
  reasonCode?: string;
  error?: string;
  httpStatus?: number;
}
export interface DetectCandidate {
  modelId: string;
  name: string;
  family: string;
  familyName: string;
  rankScore: number;
  probability: number | null;
}
export type DetectState = "complete" | "partial" | "not_model" | "failed" | "cancelled";
export interface DetectReport {
  type: "report";
  schemaVersion: number;
  providerId: string;
  providerName: string;
  modelId: string;
  modelDisplayName: string;
  protocol: string;
  state: DetectState;
  validSamples: number;
  durationMs: number;
  libraryCount: number;
  samples: DetectSample[];
  candidates: DetectCandidate[];
  note: string;
  challengeVersion?: string;
  reference?: { version?: string; modelCount?: number } | null;
  createdAt: number;
}
export type DetectEvent =
  | { type: "detect"; phase: "start" }
  | { type: "detect"; phase: "sample-start"; index: number }
  | { type: "detect"; phase: "sample-done"; index: number; sample: DetectSample }
  | { type: "detect"; phase: "progress"; completed: number; valid: number };
export const modelDetectChallenges = () => invoke<DetectChallenges>("model_detect_challenges");
export const modelDetectRun = (
  providerId: string,
  modelId: string,
  challenges: { prompt: string; count: number }[],
  onEvent: (ev: DetectEvent) => void,
  runId?: string,
) =>
  import("@tauri-apps/api/core").then(({ invoke: inv, Channel }) => {
    const ch = new Channel<DetectEvent>();
    ch.onmessage = onEvent;
    return inv<DetectReport>("model_detect_run", { providerId, modelId, runId, challenges, channel: ch });
  });
export const modelDetectCancel = (runId: string) => invoke<boolean>("model_detect_cancel", { runId });
/** CR-201：单题重试——只重发该题（可带替换后的题面），其余两题由后端复用原结果并重算报告。 */
export const modelDetectRetry = (
  providerId: string,
  modelId: string,
  runId: string,
  index: number,
  challenge: { prompt: string; count: number },
  onEvent: (ev: DetectEvent) => void,
) =>
  import("@tauri-apps/api/core").then(({ invoke: inv, Channel }) => {
    const ch = new Channel<DetectEvent>();
    ch.onmessage = onEvent;
    return inv<DetectReport>("model_detect_retry", { providerId, modelId, runId, index, challenge, channel: ch });
  });
/** CR-226：重新匹配——只用本次检测已取到的样本重新比对指纹库，不重新发送挑战。 */
export const modelDetectMatch = (
  providerId: string,
  modelId: string,
  runId: string,
  providerName: string,
  modelDisplayName: string,
  protocol: string,
) => invoke<DetectReport>("model_detect_match", { providerId, modelId, runId, providerName, modelDisplayName, protocol });
/** CR-226：模型检测历史记录（应用数据库仅保留最近 20 条；回看只读）。 */
export interface DetectHistoryItem {
  id: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelDisplayName: string;
  state: DetectState;
  topName: string;
  topProbability: number | null;
  validSamples: number;
  durationMs: number;
  createdAt: number;
}
export interface DetectHistoryRecord {
  id: string;
  createdAt: number;
  report: DetectReport;
}
export const modelDetectHistoryList = (limit = 20) => invoke<DetectHistoryItem[]>("model_detect_history_list", { limit });
export const modelDetectHistoryGet = (id: string) => invoke<DetectHistoryRecord>("model_detect_history_get", { id });

// ---------- SDK ----------

export interface SdkState {
  id: string;
  package: string;
  enabled: boolean;
  installState: "installed" | "not-installed" | "checking" | "error";
  version: string | null;
  path: string | null;
}

export interface SdkJob {
  id: string;
  sdkId: string;
  kind: string;
  phase: "queued" | "running" | "done" | "failed" | "cancelled" | "timeout";
  error: string | null;
  logs: string[];
  createdAt: number;
  updatedAt: number;
}

export const sdkList = () => invoke<SdkState[]>("sdk_list");
/** CR-139：SDK 目录和检测缓存来自同一份后端投影。 */
export type ExecutorSurface = "ordinaryChat" | "subagent" | "task" | "orchestration" | "review";
export type SdkVersionChannel = "stable" | "prerelease";
export interface ExecutorInstallChannel {
  kind: "managedNpm" | "managedArchive" | "manualOfficial";
  package: string | null;
  officialUrl: string;
  pinnedVersion: string | null;
  minimumNode: string | null;
  prerelease: boolean;
}
export interface ExecutorDescriptor {
  id: string;
  displayName: string;
  installChannels: ExecutorInstallChannel[];
  binaryCandidates: string[];
  adapterKey: string;
  supportedSurfaces: ExecutorSurface[];
  testedVersionRanges: { range: string; status: string }[];
}
export interface ExecutorInstance {
  instanceId: string;
  executorId: string;
  path: string;
  entryKind: "native" | "nodeScript";
  nodePath: string | null;
  entryHash: string;
  version: string;
  packageVersion?: string | null;
  platform: string;
  arch: string;
  profile: string;
  configurationScope: string;
  installSource: "platformManaged" | "userManaged";
  platformOwned: boolean;
  checkedAt: number;
}
export interface ExecutorReadiness {
  executorId: string;
  instanceId: string | null;
  revision: number;
  enabled: boolean;
  install: "missing" | "detected" | "invalid";
  adapter: "unsupported" | "unverified" | "verified";
  auth: "unknown" | "required" | "ready";
  provider: "unknown" | "unconfigured" | "ready";
  reasonCodes: string[];
  checkedAt: number | null;
  configuredPath?: string | null;
  nodeReady?: boolean | null;
  nodeReason?: string | null;
  instance: ExecutorInstance | null;
}
export interface SdkSnapshot {
  states: SdkState[];
  checkedAt: number;
  catalogVersion?: "executor-catalog-v1";
  descriptors?: ExecutorDescriptor[];
  readiness?: ExecutorReadiness[];
}
export const sdkSnapshot = () => invoke<SdkSnapshot>("sdk_snapshot");
export type ExecutorSupport = "supported" | "unsupported" | "unverified";
export type ExecutorCapability =
  | "modelSelection" | "effortSelection" | "permissionModes" | "approvals"
  | "questions" | "attachments" | "mcpStdio" | "mcpHttp" | "mcpSse"
  | "skills" | "nativeResume" | "resumeReplay" | "cancel"
  | "clientFilesystem" | "clientTerminal" | "subagents" | "usageCompleteTurn";
export type ExecutorModelApi = "openai-chat-completions" | "openai-responses" | "anthropic-messages";
export interface ExecutorPermissionOption {
  id: string;
  nativeId: string;
  name: string;
  description: string;
}
/** 设置和会话共用的只读能力投影；未验证能力不得在前端自行推断为可用。 */
export interface ExecutorCapabilityProjection {
  schemaVersion: number;
  executorId: string;
  controlProtocol: "acp" | "zcodeAppServer";
  availableForChat: boolean;
  reasonCodes: string[];
  features: Record<ExecutorCapability, ExecutorSupport>;
  modelApis: ExecutorModelApi[];
  permissions: ExecutorPermissionOption[];
  /** 可提前保存的配置候选，独立于 availableForChat 和已核验运行能力。 */
  configurationModelApis?: ExecutorModelApi[];
  configurationPermissions?: ExecutorPermissionOption[];
  configurationModels?: ModelCandidate[];
}
export const executorCapabilitySnapshot = (executorId: string) =>
  invoke<ExecutorCapabilityProjection>("executor_capability_snapshot", { executorId });
/** `configuredPath` 仅供新增执行器保存通过检测的入口，空串恢复自动路径。 */
export const sdkDetectOne = (sdkId: string, force = false, configuredPath?: string) =>
  invoke<SdkState>("sdk_detect_one", { sdkId, force, ...(configuredPath === undefined ? {} : { configuredPath }) });
export const sdkRunJob = (sdkId: string, kind: "install" | "uninstall", version?: string, channel?: SdkVersionChannel) =>
  invoke<string>("sdk_run_job", { sdkId, kind, version, ...(channel ? { channel } : {}) });
export const sdkJob = (jobId: string) => invoke<SdkJob | null>("sdk_job", { jobId });
export const sdkCancel = (jobId: string) => invoke<void>("sdk_cancel", { jobId });
export const sdkVersions = (sdkId: string, channel?: SdkVersionChannel) =>
  invoke<string[]>("sdk_versions", { sdkId, ...(channel ? { channel } : {}) });
export const sdkSetEnabled = (sdkId: string, enabled: boolean) =>
  invoke<void>("sdk_set_enabled", { sdkId, enabled });
export const sdkCliCandidates = () => invoke<SdkState[]>("sdk_cli_candidates");

// ---------- CR-053：CLI 命令工具（Shell） ----------

export interface ShellCandidate {
  kind: "pwsh" | "windows-powershell" | "git-bash" | string;
  label: string;
  path: string | null;
  version: string | null;
  /** fixed（固定位置）| path（PATH 兜底） */
  source: string;
  available: boolean;
  detail: string | null;
}

export interface ShellSetting {
  mode: "auto" | "pwsh" | "windows-powershell" | "git-bash" | string;
  path: string | null;
  savedAt: number | null;
}

export interface ShellSettingView {
  setting: ShellSetting;
  /** 非 auto 且保存路径当前不存在（标红、禁用保存的依据）。 */
  missing: boolean;
}

export const cliShellCandidates = (cliId: string) =>
  invoke<ShellCandidate[]>("cli_shell_candidates", { cliId });
export const cliShellGet = (cliId: string) => invoke<ShellSettingView>("cli_shell_get", { cliId });
/** path 仅在非 auto 时提供；服务端复核失败会抛错，不会静默改回 auto。 */
export const cliShellSave = (cliId: string, mode: string, path?: string | null) =>
  invoke<ShellSetting>("cli_shell_save", { cliId, mode, path: path ?? null });

// ---------- 能力 ----------

export interface SkillEntry {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  sourceRef: string;
  builtin: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string | null;
}

export interface McpServer {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  enabled: boolean;
  tools: McpToolInfo[];
  authStatus: "unauthenticated" | "pending" | "authenticated" | "expired" | "revoked" | "error" | string;
  authRevision: number;
  authMode: "oauth" | "bearer" | "none" | string;
  allowInsecureLocalTls: boolean;
}

export interface ToolEntry {
  id: string;
  name: string;
  description: string | null;
  risk: "low" | "medium" | "high";
  enabled: boolean;
  builtin: boolean;
}

export const skillList = () => invoke<SkillEntry[]>("skill_list");
export const skillSave = (draft: { name: string; description: string; content: string }) =>
  invoke<void>("skill_save", { draft });
export const skillDelete = (name: string) => invoke<void>("skill_delete", { name });
export const skillSetEnabled = (name: string, enabled: boolean) =>
  invoke<void>("skill_set_enabled", { name, enabled });
export const skillRead = (name: string) => invoke<string>("skill_read", { name });
/** CR-059 F1：只读识别所选技能文件夹（是否有 SKILL.md、名称/说明/正文）。 */
export interface SkillFolderPreview {
  path: string;
  valid: boolean;
  name: string;
  slug: string;
  description: string;
  body: string;
}
export const skillFolderPreview = (path: string) => invoke<SkillFolderPreview>("skill_folder_preview", { path });
/** CR-059 F1/F3：整目录复制到受管技能目录（外部源删除不影响副本）。 */
export interface SkillImportResult { slug: string; copied: number; skipped: string[] }
export const skillImportFolder = (path: string, slug?: string) =>
  invoke<SkillImportResult>("skill_import_folder", { path, slug });
/** CR-059 F2：只读扫描其他 agent 的技能目录。 */
export interface SkillScanItem {
  agent: string; source: string; name: string; slug: string;
  description: string; imported: boolean; error: string | null;
}
export interface SkillScanGroup { agent: string; root: string; exists: boolean; items: SkillScanItem[] }
export const skillScanSources = () => invoke<SkillScanGroup[]>("skill_scan_sources");
export const toolList = () => invoke<ToolEntry[]>("tool_list");
// CR-093/CR-138：AI 本地与联网搜索——联网后端配置、本地授权目录
export interface SearchConfig {
  engines: string[];
  timeout: number;
  maxResults: number;
  cacheTtl: number;
  market: string;
  safeSearch: "off" | "moderate" | "strict";
  webFetch: boolean;
  tavilyBase: string;
  hasTavilyKey: boolean;
  keenableBase: string;
  hasKeenableKey: boolean;
  allEngines: string[];
  platforms: { id: string; name: string }[];
}
export interface EngineTestResult { engine: string; ok: boolean; count?: number; failureClass?: string; elapsedMs?: number; message: string; }
export const searchConfigGet = () => invoke<SearchConfig>("search_config_get");
export const searchConfigSet = (input: {
  engines?: string[]; tavilyBaseUrl?: string; tavilyKey?: string;
  keenableBaseUrl?: string; keenableKey?: string;
  timeoutSec?: number; maxResults?: number; cacheTtlMin?: number;
  safeSearch?: string; bingMarket?: string; webFetchEnabled?: boolean;
}) =>
  invoke<void>("search_config_set", {
    engines: input.engines ?? null,
    tavilyBaseUrl: input.tavilyBaseUrl ?? null,
    tavilyKey: input.tavilyKey ?? null,
    keenableBaseUrl: input.keenableBaseUrl ?? null,
    keenableKey: input.keenableKey ?? null,
    timeoutSec: input.timeoutSec ?? null,
    maxResults: input.maxResults ?? null,
    cacheTtlMin: input.cacheTtlMin ?? null,
    safeSearch: input.safeSearch ?? null,
    bingMarket: input.bingMarket ?? null,
    webFetchEnabled: input.webFetchEnabled ?? null,
  });
export const searchEngineTest = (engine: string) => invoke<EngineTestResult>("search_engine_test", { engine });
// CR-104：本地搜索改为会话级授权——默认项目根，额外目录仅本会话有效。
export interface SearchSessionScope { projectRoot: string | null; extraDirs: string[]; permissionMode: string }
export const searchSessionScopeGet = (sessionId: string) => invoke<SearchSessionScope>("search_session_scope_get", { sessionId });
export const searchSessionDirsAdd = (sessionId: string, dir: string) => invoke<string[]>("search_session_dirs_add", { sessionId, dir });
export const searchSessionDirsRemove = (sessionId: string, dir: string) => invoke<string[]>("search_session_dirs_remove", { sessionId, dir });
export const chatSessionSetPermission = (sessionId: string, permissionId: string) =>
  invoke<SessionMeta>("chat_session_set_permission", { id: sessionId, permissionId });
export const toolSetEnabled = (name: string, enabled: boolean) =>
  invoke<void>("tool_set_enabled", { name, enabled });
export const mcpList = () => invoke<McpServer[]>("mcp_list");
export const mcpSave = (draft: {
  id?: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args: string[];
  env: Record<string, string>;
  url?: string;
  enabled: boolean;
  authMode?: "oauth" | "bearer" | "none";
  /** 仅写入受管密钥；保存后不回显。 */
  authToken?: string;
  allowInsecureLocalTls?: boolean;
}) => invoke<string>("mcp_save", { draft });
export const mcpDelete = (id: string) => invoke<void>("mcp_delete", { id });
export const mcpSetEnabled = (id: string, enabled: boolean) => invoke<void>("mcp_set_enabled", { id, enabled });
export const mcpDiscoverTools = (serverId: string) => invoke<McpToolInfo[]>("mcp_discover_tools", { serverId });
export const mcpAuthStart = (serverId: string) => invoke<{ status: string; authorizationUrl: string }>("mcp_auth_start", { serverId });
export const mcpAuthStatus = (serverId: string) => invoke<string>("mcp_auth_status", { serverId });
export const mcpAuthLogout = (serverId: string) => invoke<void>("mcp_auth_logout", { serverId });
/** CR-059 F4：只读扫描其他 agent 的 MCP 配置（env 只回键名，不回值）。 */
export interface McpScanItem {
  agent: string; source: string; name: string; transport: string;
  command: string | null; args: string[]; envKeys: string[]; url: string | null;
  imported: boolean; error: string | null;
}
export interface McpScanGroup { agent: string; root: string; exists: boolean; items: McpScanItem[] }
export const mcpScanSources = () => invoke<McpScanGroup[]>("mcp_scan_sources");
/** CR-059 F4：把扫描到的来源导入为受管配置（重名由后端拒绝）。 */
export const mcpImportSource = (agent: string, name: string) =>
  invoke<string>("mcp_import_source", { agent, name });

// ---------- AI 会话 ----------

export interface SessionMeta {
  id: string;
  projectId: string | null;
  serverId: string | null;
  title: string;
  cliId: string | null;
  providerId: string | null;
  modelId: string | null;
  effort: string | null;
  draft: string;
  unread: string | null;
  /** CR-065：置顶时刻（毫秒）；0 表示未置顶。 */
  pinnedAt?: number;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  /** CR-047：执行会话绑定唯一特性；普通会话为空。 */
  featureId?: string | null;
  featureTitle?: string | null;
  featureSourceHash?: string | null;
  /** ordinary（普通聊天）| executor（单特性执行会话）。 */
  sessionRole?: "ordinary" | "executor";
  /** CR-037：原生绑定派生视图（无原引用，仅脱敏指纹）；执行会话/未绑定会话为 null。 */
  binding?: SessionBinding | null;
  /** CR-069：会话运行通道；cli=外部 CLI 进程作答，platform=平台主代理直答。缺省按 cli 处理。 */
  runner?: "cli" | "platform";
  /** CR-104：会话权限档位（default/plan/agent/auto/full）；缺省按 default 处理。 */
  permissionMode?: string | null;
}

/** CR-037：binding.state = native（已绑定原线程）| fresh（已确认重建）| freshPending（待确认）| blocked（不可续接）。 */
export interface SessionBinding {
  state: "native" | "fresh" | "freshPending" | "blocked" | string;
  reasonCode: string | null;
  refFingerprint: string | null;
  expectedRevision: number;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "tool_use" | "tool_result" | "system";
  content: string;
  metaJson: string | null;
  refsJson: string | null;
  gitContextJson: string | null;
  createdAt: number;
}

export type ChatEvent = (
  | { type: "turnStarted"; turnId: string; startedAt: number }
  | { type: "turnAccepted"; userMessageId: string; generatedTitle?: string | null }
  | { type: "generationStep"; id: string; phase: "start" | "end"; modelMs?: number | null; ttftMs?: number | null }
  /** FEAT-012：已接纳/已持久化真实平台步骤后通知，只刷新统计，不修改消息。 */
  | { type: "sessionStats"; sessionId: string }
  | { type: "delta"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "toolUse"; toolId: string; name: string; inputJson: string }
  | { type: "toolUpdate"; toolId: string; content: string }
  | { type: "planUpdate"; items: { text: string; status: "pending" | "in_progress" | "completed" }[] }
  | { type: "toolResult"; toolId: string; content: string; isError: boolean; exitCode?: number | null }
  | { type: "approvalRequest"; requestId: string; sessionId?: string; turnId?: string; toolId?: string; agentId?: string | null; generation?: number | null; toolName: string; inputJson: string; risk: string; toolTitle?: string; agentTask?: string | null; expiresAt?: number; source?: "server" | "platform" | "grok" }
  | { type: "approvalSettled"; requestId: string; sessionId?: string; turnId?: string; toolId?: string; agentId?: string | null; generation?: number | null; status: "allowed" | "denied" | "expired" | "cancelled" | "unavailable" | "channel_error" | "ended"; detail?: string; source?: "server" | "platform" | "grok"; serverStatus?: string; executed?: boolean | null; cancelReason?: string | null }

  | { type: "usage"; inputTokens: number; outputTokens: number; cacheReadTokens: number }
  | { type: "subagent"; actualCli?: string | null; requestedCli?: string | null; id: string; task: string; status: string; cli?: string | null; model?: string | null; durationMs?: number | null; tokens?: number | null; output?: string | null; parentId?: string | null; taskId?: string | null; content?: string | null; kind?: string | null; toolName?: string | null; isError?: boolean | null; taskName?: string | null; fullTask?: string | null; parentToolCallId?: string | null; generation?: number | null; eventId?: string | null; sequence?: number | null; messageId?: string | null; toolCallId?: string | null; toolInput?: unknown; exitCode?: number | null; textMode?: "delta" | "snapshot" | null }
  /** CR-102：detail 为内核/平台原始错误全文；delayMs 内核重连未知时为 null。 */
  | { type: "retrying"; attempt: number; maxAttempts: number; delayMs: number | null; reason: string; detail?: string | null }
  | { type: "hostSummary"; content: string; turnId: string }
  | { type: "error"; message: string; persisted?: boolean; turnId?: string; detail?: string | null; workDurationMs?: number }
  /** CR-037：done 不再携带原 sessionRef；判定结果 + 脱敏指纹，前端据此更新绑定状态。 */
  | {
      type: "done";
      turnId?: string;
      workDurationMs?: number;
      nativeResumed?: boolean;
      freshContext?: boolean;
      blocked?: boolean;
      reasonCode?: string | null;
      refFingerprint?: string | null;
      finalMessageId?: string | null;
      finalSource?: "model" | "host";
    }) & { turnId?: string; messageId?: string; messageSequence?: number; originTurnId?: string; originToolCallId?: string };

export interface ContextRef {
  kind: "file" | "requirement" | "knowledge" | "session" | "command" | "skill";
  objectId: string;
  display: string;
  libraryId?: string | null;
  /** 办公文件引用携带的合成内容快照（objectId 形如 office:<fileId>），随提示词注入（CR-043） */
  content?: string | null;
}

export interface AttachmentMeta {
  name: string;
  mime?: string | null;
  byteSize?: number | null;
  imageBase64?: string | null;
}

export const chatSessions = (projectId?: string) =>
  invoke<SessionMeta[]>("chat_sessions", { projectId: projectId ?? null });

/** FEAT-012：整会话只读统计；消费端严格校验schema/来源/范围，不依赖消息分页。 */
export const chatSessionStats = (sessionId: string) =>
  invoke<unknown>("chat_session_stats", { sessionId });

/** CR-063：会话历史分页结果（游标为 updatedAt + id）。 */
export interface SessionPage {
  items: SessionMeta[];
  total: number;
  hasMore: boolean;
  nextCursor: { pinnedAt: number; updatedAt: number; id: string } | null;
}

/** CR-063/CR-065：游标分页 + 当前作用域标题搜索；limit 缺省 20，后端钳制到 1..100。 */
export const chatSessionsPage = (args: {
  projectId?: string;
  serverId?: string;
  keyword?: string;
  cursorPinnedAt?: number;
  cursorUpdatedAt?: number;
  cursorId?: string;
  limit?: number;
}) =>
  invoke<SessionPage>("chat_sessions_page", {
    projectId: args.projectId ?? null,
    serverId: args.serverId ?? null,
    keyword: args.keyword ?? null,
    cursorPinnedAt: args.cursorPinnedAt ?? null,
    cursorUpdatedAt: args.cursorUpdatedAt ?? null,
    cursorId: args.cursorId ?? null,
    limit: args.limit ?? null,
  });

/** CR-065：置顶/取消置顶；不改变 updatedAt。 */
export const chatSessionPin = (id: string, pinned: boolean) =>
  invoke<SessionMeta>("chat_session_pin", { id, pinned });

/** CR-065：分叉会话（复制消息上下文，不继承原生线程绑定）。 */
export const chatSessionFork = (id: string) =>
  invoke<SessionMeta>("chat_session_fork", { id });
export const chatSessionCreate = (args: {
  projectId?: string;
  serverId?: string;
  cliId?: string;
  providerId?: string;
  modelId?: string;
  effort?: string;
  /** CR-047：显式绑定执行特性；绑定后不可更改。 */
  featureId?: string;
  /** CR-069：既有调用缺省 cli。CR-130 普通新会话由调用方显式使用默认值。 */
  runner?: "cli" | "platform";
  ordinaryDefaults?: boolean;
  /** 新建平台会话的初始权限，复用草稿时沿用已保存的档位。 */
  permissionId?: "readonly" | "limited" | "full";

}) => invoke<SessionMeta>("chat_session_create", args);

/** CR-200：普通项目未发送新会话草稿（独立于 session 表，按项目单例持久化）。 */
export interface NewSessionDraft {
  text: string;
  refs: ContextRef[];
  atts: AttachmentMeta[];
  runner?: "cli" | "platform" | null;
  cliId?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  effort?: string | null;
  permissionId?: string | null;
  revision: number;
}

/** CR-200：项目草稿只按 projectId 隔离，不读取/写入 Feature 执行、主机绑定或服务器作用域。 */
export const chatNewDraftGet = (projectId: string) =>
  invoke<NewSessionDraft | null>("chat_new_draft_get", { projectId });

export const chatNewDraftSave = (projectId: string, draft: NewSessionDraft, expectedRevision?: number | null) =>
  invoke<NewSessionDraft | null>("chat_new_draft_save", { projectId, draft, expectedRevision: expectedRevision ?? null });

export const chatNewDraftClear = (projectId: string) =>
  invoke<void>("chat_new_draft_clear", { projectId });

/** CR-200：首条消息发送前消费项目草稿并创建正式普通会话（事务/CAS）。 */
export const chatSessionPromoteDraft = (args: {
  projectId: string;
  expectedRevision?: number | null;
  runner?: "cli" | "platform";
  cliId?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  effort?: string | null;
  permissionId?: string | null;
}) => invoke<SessionMeta>("chat_session_promote_draft", {
  projectId: args.projectId,
  expectedRevision: args.expectedRevision ?? null,
  runner: args.runner ?? null,
  cliId: args.cliId ?? null,
  providerId: args.providerId ?? null,
  modelId: args.modelId ?? null,
  effort: args.effort ?? null,
  permissionId: args.permissionId ?? null,
});

/** CR-130：原子配置普通会话并返回数据库快照；模型的显式配置同时更新全局偏好。 */
export const chatSessionConfigure = (args: {
  id: string;
  runner?: "cli" | "platform";
  cliId?: string;
  providerId?: string;
  modelId?: string;
  effort?: string;
  /** CR-141：档位提交绑定点击时的稳定模型，拒绝迟到A档位写入B。 */
  expectedProviderId?: string;
  expectedModelId?: string;
}) => invoke<SessionMeta>("chat_session_update", { ...args, ordinaryConfiguration: true });
export const chatSessionGet = (id: string) => invoke<SessionMeta>("chat_session_get", { id });
export interface ChatWorktreeStatus {
  state: "unsupported" | "unavailable" | "local" | "planned" | "ready" | "missing";
  canChange: boolean;
  path: string | null;
  baseCommit: string | null;
  reason: string | null;
}
export const chatWorktreeStatus = (projectId: string, sessionId: string | null) =>
  invoke<ChatWorktreeStatus>("chat_worktree_status", { projectId, sessionId });
export const chatWorktreeSet = (projectId: string, sessionId: string, enabled: boolean) =>
  invoke<ChatWorktreeStatus>("chat_worktree_set", { projectId, sessionId, enabled });
export const chatSessionUpdate = (args: {
  id: string;
  title?: string;
  draft?: string;
  cliId?: string;
  providerId?: string;
  modelId?: string;
  effort?: string;
  expectedProviderId?: string;
  expectedModelId?: string;
  unread?: string;
  /** CR-069：切换运行通道；仅无消息且未运行的会话允许，后端校验。 */
  runner?: "cli" | "platform";
}) => invoke<void>("chat_session_update", args);
export const chatSessionGenerateTitle = (id: string) => invoke<SessionMeta>("chat_session_generate_title", { id });
export const chatSessionDelete = (id: string) => invoke<void>("chat_session_delete", { id });
/** CR-196：归档会话条目（会话元信息 + 归档时刻毫秒）。 */
export type ArchivedSession = SessionMeta & { archivedAt: number };
/** CR-196 v1.2：归档会话按项目汇总计数（projectId=null 表示未归属项目）。 */
export interface ArchivedProjectCount { projectId: string | null; count: number; }
/** CR-196 v1.2：归档会话分页结果（按归档时刻倒序）。 */
export interface ArchivedSessionPage { items: ArchivedSession[]; total: number; hasMore: boolean; }
/** CR-196：归档会话（从工作区与项目历史隐藏，不删除消息）；运行中会话由后端拒绝。 */
export const chatSessionArchive = (id: string) => invoke<void>("chat_session_archive", { id });
/** CR-196：恢复已归档会话回到原项目历史。 */
export const chatSessionRestore = (id: string) => invoke<void>("chat_session_restore", { id });
/** CR-196 v1.2：按项目汇总归档会话数量（可选标题关键字），供设置徽标与归档页筛选。 */
export const chatArchivedProjects = (keyword?: string) =>
  invoke<ArchivedProjectCount[]>("chat_archived_projects", { keyword: keyword?.trim() || null });
/** CR-196 v1.2：归档会话分页查询（默认每批 20 条；可按项目 / 未归属 / 标题关键字过滤）。 */
export const chatArchivedSessions = (args: {
  projectId?: string;
  unassignedOnly?: boolean;
  keyword?: string;
  offset?: number;
  limit?: number;
} = {}) =>
  invoke<ArchivedSessionPage>("chat_archived_sessions", {
    projectId: args.projectId || null,
    unassignedOnly: args.unassignedOnly ?? false,
    keyword: args.keyword?.trim() || null,
    offset: args.offset ?? 0,
    limit: args.limit ?? 20,
  });
export const chatMessages = (sessionId: string) => invoke<ChatMessage[]>("chat_messages", { sessionId });
/** CR-037 AC-06：fresh 重建确认；CAS 失配（已有新轮）会抛错，前端刷新后重试。 */
export const chatSessionConfirmFresh = (sessionId: string, expectedBindingRevision: number, reasonCode?: string | null) =>
  invoke<void>("chat_session_confirm_fresh", { sessionId, expectedBindingRevision, reasonCode: reasonCode ?? null });
export const chatAbort = (sessionId: string) => invoke<void>("chat_abort", { sessionId });
export const chatStatus = (id: string) => invoke<boolean>("chat_status", { id });
export const chatApproveTool = (requestId: string, decision: "allowOnce" | "deny", sessionId: string, turnId: string, toolId: string) =>
  invoke<void>("chat_approve_tool", { requestId, decision, sessionId, turnId, toolId });
export interface PlatformOperation { turnId: string; operationHash: string; tool: string; state: string; startedAt: number; evidence: string | null; confirmedAt: number | null }
export const chatPlatformOperations = (sessionId: string) => invoke<PlatformOperation[]>("chat_platform_operations", { sessionId });
export const chatPlatformOperationReconcile = (sessionId: string, turnId: string, operationHash: string, evidence: string, confirmed: boolean) =>
  invoke<void>("chat_platform_operation_reconcile", { sessionId, turnId, operationHash, evidence, confirmed });
export const chatSend = (
  payload: { sessionId: string; content: string; refs: ContextRef[]; attachments: AttachmentMeta[]; permissionId?: string },
  onEvent: (ev: ChatEvent) => void,
  worktreeExpected?: boolean,
) => {
  // Channel 由 @tauri-apps/api/core 的 Channel 提供
  return import("@tauri-apps/api/core").then(({ invoke: inv, Channel }) => {
    const ch = new Channel<ChatEvent>();
    ch.onmessage = onEvent;
    return inv<void>("chat_send", { payload, channel: ch, worktreeExpected });
  });
};

// ---------- 服务器 ----------

export interface ServerHost {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "key" | "none";
  groupTag: string | null;
  connected: boolean;
  /** CR-072：最近采样缓存（未连接/未采样为 null）。 */
  os: string | null;
  lastSeenAt: number | null;
  cpuPct: number | null;
  memPct: number | null;
  diskPct: number | null;
}

export interface HostMetrics {
  hostname: string;
  os: string;
  uptime: string;
  cpuCores: number[];
  cpuAvg: number;
  memTotalMb: number;
  memUsedMb: number;
  load1: number;
  diskTotalMb: number;
  diskUsedMb: number;
}

export const serverList = () => invoke<ServerHost[]>("server_list");
export const serverSave = (draft: {
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "key" | "none";
  secret?: string;
  keyPath?: string;
  groupTag?: string;
  /** CR-075：测试连接成功时带回的检测系统，用于写入最近采样缓存。 */
  os?: string;
}) => invoke<string>("server_save", { draft });

/** CR-075：保存前测试连接（不落库、不改变已连接状态）。 */
export interface ServerTestResult {
  os: string;
  latencyMs: number;
}
export const serverTestConnection = (draft: {
  id?: string;
  host: string;
  port: number;
  username: string;
  authType: "password" | "key" | "none";
  secret?: string;
  keyPath?: string;
}) => invoke<ServerTestResult>("server_test_connection", { draft });
export const serverDelete = (id: string) => invoke<void>("server_delete", { id });
export const serverConnect = (hostId: string) => invoke<void>("server_connect", { hostId });
export const serverDisconnect = (hostId: string) => invoke<void>("server_disconnect", { hostId });
export interface HostKeyChallenge {
  challengeId: string; target: { host: string; port: number; username: string };
  fingerprint: string; previousFingerprint: string | null; status: "untrusted" | "trusted" | "changed"; expiresAt: number;
}
export const serverHostKeyProbe = (target: { hostId?: string; host?: string; port?: number; username?: string }) =>
  invoke<HostKeyChallenge>("server_host_key_probe", { input: target });
export const serverHostKeyTrust = (challengeId: string, fingerprint: string) =>
  invoke<{ fingerprint: string; revision: string }>("server_host_key_trust", { challengeId, fingerprint });
export const serverHostKeyRevoke = (host: string, port: number, username: string, expectedFingerprint: string) =>
  invoke<void>("server_host_key_revoke", { host, port, username, expectedFingerprint });
export const serverTermOpen = (
  hostId: string,
  cols: number,
  rows: number,
  onData: (data: string) => void
) => {
  return import("@tauri-apps/api/core").then(({ invoke: inv, Channel }) => {
    const ch = new Channel<{ type: "data" | "exit"; data?: string; message?: string }>();
    ch.onmessage = (ev) => {
      if (ev.type === "data" && ev.data) onData(ev.data);
    };
    return inv<string>("server_term_open", { hostId, cols, rows, channel: ch });
  });
};
export const serverTermInput = (hostId: string, termId: string, data: string) =>
  invoke<void>("server_term_input", { hostId, termId, data });
export const serverTermResize = (hostId: string, termId: string, cols: number, rows: number) =>
  invoke<void>("server_term_resize", { hostId, termId, cols, rows });
export const serverTermClose = (termId: string) => invoke<void>("server_term_close", { termId });
export const serverTree = (hostId: string, path: string) => invoke<FileNode[]>("server_tree", { hostId, path });
export const serverReadFile = (hostId: string, path: string) =>
  invoke<string>("server_read_file", { hostId, path });
export interface ExecResult {
  needsApproval: boolean;
  requestId?: string;
  risk?: string;
  exitCode?: number;
  output?: string;
}
export const serverExec = (hostId: string, command: string) => invoke<ExecResult>("server_exec", { hostId, command });
export const serverExecApproved = (requestId: string) => invoke<ExecResult>("server_exec_approved", { requestId });
export const serverExecReject = (requestId: string) => invoke<void>("server_exec_reject", { requestId });

/** CR-059 二期：内置 AI 工具（ssh_exec）的跨进程待审批命令。 */
/** Dispatch fact only. completed:false is not JobView.completed. */
export interface DeploymentApprovalView {
  requestId: string; projectId: string; sessionId: string;
  planId: string; jobId: string | null; remoteRunId: string | null; hostId: string;
  manifestHash: string; phase: string; jobState: string | null; completed: false; replayAllowed: false;
}
export interface PendingApproval {
  id: string;
  hostId: string;
  hostName: string | null;
  host: string | null;
  port: number | null;
  username: string | null;
  fingerprint: string | null;
  operation: { planId: string; manifestHash: string; planRevision?: number; manifest: Record<string, unknown> } | null;
  status?: string;
  approvalRoute?: "chat" | "operations";
  deployment?: DeploymentApprovalView | null;
  command: string;
  risk: string;
  createdAt: number;
}
export const serverPendingApprovals = () => invoke<PendingApproval[]>("server_pending_approvals");
/** 批准时命令在主应用侧执行，结果写回审批记录，供 AI 通过 ssh_exec_status 读取。 */
export const serverDecideApproval = (requestId: string, decision: "approve" | "reject") =>
  invoke<{ status: string; executed?: boolean | null; result?: unknown; deployment?: DeploymentApprovalView | null }>("server_decide_approval", { requestId, decision });
/** CR-141：会话来源的服务器请求需要完整身份，沿原提案执行并由原轮通知结算。 */
export const serverDecideChatApproval = (requestId: string, decision: "approve" | "reject", sessionId: string, turnId: string, toolId: string) =>
  invoke<{ status: string; executed?: boolean | null; result?: unknown }>("server_decide_approval", { requestId, decision, sessionId, turnId, toolId });
export const serverMetrics = (hostId: string) => invoke<HostMetrics>("server_metrics", { hostId });

// ---------- 知识库 ----------

export interface KnowledgeLibrary {
  id: string;
  name: string;
  sourceKind: string;
  sourceRef: string;
  enabled: boolean;
  noteCount: number;
  revision: number;
  /** CR-051：内置图标 id（8 个白名单之一）；null 按 sourceKind 推导显示。 */
  icon: string | null;
  /** CR-051 r6：背景色卡 id（10 色之一）；null 默认青绿。 */
  iconColor: string | null;
  /** CR-072：负责人与描述（空串=未设置）。 */
  owner: string;
  description: string;
}

export interface NoteNode {
  noteId: string;
  title: string;
  relativeUri: string;
  isDir: boolean;
  children: NoteNode[];
}

export interface NoteContent {
  noteId: string;
  title: string;
  relativeUri: string;
  content: string;
  hash?: string;
  indexError?: string;
}

export interface KnowledgeFileInfo {
  noteId: string;
  title: string;
  relativeUri: string;
  sizeBytes: number;
  modifiedAt?: number;
  kind: "markdown" | "text" | "html" | "image" | "pdf" | "attachment" | "diagram";
  mime: string;
  previewSupported: boolean;
  editable: boolean;
  hash?: string;
}

export interface KnowledgeFileData {
  info: KnowledgeFileInfo;
  text?: string;
  base64?: string;
}

export interface KnowledgeUploadResult {
  cancelled: boolean;
  items: { name: string; success: boolean; noteId?: string; relativeUri?: string; error?: string; indexError?: string }[];
}

export interface KnowledgeHit {
  libraryId: string;
  libraryName: string;
  noteId: string;
  title: string;
  relativeUri: string;
  snippet: string;
}

export interface LibraryGrant {
  deleteAllowed: boolean;
  libraryId: string;
  libraryName: string;
  projectId: string | null;
  readAllowed: boolean;
  writeAllowed: boolean;
  recycleAllowed: boolean;
}

export const kbList = () => invoke<KnowledgeLibrary[]>("kb_list");
export const kbSave = (name: string, sourceRef: string) => invoke<string>("kb_save", { name, sourceRef });
export const kbCreateLibrary = (name: string) => invoke<string>("kb_create_library", { name });
export interface StorageDirectoryStatus { state: "ready" | "missing" | "creating" | "error"; error: string | null; }
export interface StorageLocation {
  path: string; defaultPath: string; knowledgeRoot: string; restartRequired: boolean;
  activePath?: string; logsRoot?: string;
  dataStatus?: StorageDirectoryStatus; knowledgeStatus?: StorageDirectoryStatus; logsStatus?: StorageDirectoryStatus;
}
export const storageDataDir = () => invoke<StorageLocation>("storage_data_dir");
export const storageOpenLogs = () => invoke<void>("storage_open_logs");
export const storageSetDataDir = (path: string | null) => invoke<void>("storage_set_data_dir", { path });
/** CR-072：更新知识库元信息（名称/负责人/描述）；undefined=保持。 */
export const kbUpdateMeta = (id: string, meta: { name?: string; owner?: string; description?: string }) =>
  invoke<void>("kb_update_meta", {
    id,
    ...(meta.name === undefined ? {} : { name: meta.name }),
    ...(meta.owner === undefined ? {} : { owner: meta.owner }),
    ...(meta.description === undefined ? {} : { description: meta.description }),
  });
/** CR-051：icon 传 null=清空回来源默认；其余须为共用 50 个内置 id 之一（非法 id 服务端拒绝）。 */
export const kbSetIcon = (id: string, icon: string | null) => invoke<void>("kb_set_icon", { id, icon });

/** CR-051 r6：iconColor 传 null=清空回默认青绿；其余须为 10 个色卡之一。 */
export const kbSetIconColor = (id: string, iconColor: string | null) => invoke<void>("kb_set_icon_color", { id, iconColor });

/** CR-051 r6：自定义头像（本机文件引用 + hash）；未设置或引用失效时返回 null。 */
export interface AvatarImage { path: string | null; hash: string | null }
export const getAvatarImage = () => invoke<AvatarImage>("get_avatar_image");
/** 保存裁剪后的头像副本：≤200KB、PNG/JPG/WebP；返回新的引用与 hash。 */
export const setAvatarImage = (dataUrl: string, originalName?: string) =>
  invoke<AvatarImage>("set_avatar_image", { dataUrl, originalName: originalName ?? null });
export const clearAvatarImage = () => invoke<void>("clear_avatar_image");
/** 图片与风格同事务保存，空图片恢复内置。 */
export const saveAvatar = (dataUrl: string, style: string) => invoke<AvatarImage>("save_avatar", { dataUrl, style });
export const kbSetAppearance = (id: string, icon: string | null, iconColor: string | null) => invoke<void>("kb_set_appearance", { id, icon, iconColor });
/** CR-051 r6：读取已应用头像的 data URL（弹窗重开时继续拖动/缩放）；未设置或引用失效返回 null。 */
export const avatarImageData = () => invoke<string | null>("avatar_image_data");
/** CR-051 r6：本机头像路径 → WebView 可显示的 asset URL；data URL 与空值原样返回。
 *  经 __TAURI_INTERNALS__.convertFileSrc 转换（设计预览通道对该函数有 mock）。 */
export function avatarPhotoSrc(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^data:/i.test(path)) return path;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { convertFileSrc?: (p: string) => string } }).__TAURI_INTERNALS__;
  try {
    return internals?.convertFileSrc ? internals.convertFileSrc(path) : path;
  } catch {
    return path;
  }
}
/** CR-051：头像风格偏好（a–e，缺省 b）。 */
export const getAvatarStyle = () => invoke<string>("get_avatar_style");
export const setAvatarStyle = (style: string) => invoke<void>("set_avatar_style", { style });
export const kbDelete = (id: string) => invoke<void>("kb_delete", { id });
export const kbScan = (id: string) => invoke<number>("kb_scan", { id });
/** CR-126: re-check one library through the unattended scheduler; never a manual full rebuild. */
export const kbAutoCheck = (id: string) => invoke<void>("kb_auto_check", { libraryId: id });
export const kbTree = (id: string) => invoke<NoteNode[]>("kb_tree", { id });
export const kbRead = (libId: string, noteId: string) => invoke<NoteContent>("kb_read", { libId, noteId });
export const kbCreateFolder = (id: string, parentRelativeUri: string, name: string) =>
  invoke<NoteNode>("kb_create_folder", { id, parentRelativeUri, name });
export const kbCreateMarkdown = (id: string, parentRelativeUri: string, name: string, content: string) =>
  invoke<NoteContent>("kb_create_markdown", { id, parentRelativeUri, name, content });
export const kbSaveMarkdown = (id: string, noteId: string, expectedHash: string, content: string) =>
  invoke<NoteContent>("kb_save_markdown", { id, noteId, expectedHash, content });
/** 富文本对应目录里的 .html/.htm，不写入 AI 索引。 */
export const kbCreateRichtext = (id: string, parentRelativeUri: string, name: string, content: string) =>
  invoke<NoteContent>("kb_create_richtext", { id, parentRelativeUri, name, content });
export const kbSaveRichtext = (id: string, noteId: string, expectedHash: string, content: string) =>
  invoke<NoteContent>("kb_save_richtext", { id, noteId, expectedHash, content });
export const kbCreateDiagram = (id: string, parentRelativeUri: string, name: string, content: string) =>
  invoke<NoteContent>("kb_create_diagram", { id, parentRelativeUri, name, content });
export const kbSaveDiagram = (id: string, noteId: string, relativeUri: string, expectedHash: string, content: string) =>
  invoke<NoteContent>("kb_save_diagram", { id, noteId, relativeUri, expectedHash, content });
export const kbRenameDoc = (id: string, relativeUri: string, name: string) =>
  invoke<NoteNode>("kb_rename_doc", { id, relativeUri, name });
export const kbDeleteDoc = (id: string, relativeUri: string) =>
  invoke<void>("kb_delete_doc", { id, relativeUri });
export const kbMoveDoc = (id: string, relativeUri: string, parentRelativeUri: string) =>
  invoke<NoteNode>("kb_move_doc", { id, relativeUri, parentRelativeUri });
export const kbCopyDoc = (id: string, relativeUri: string, parentRelativeUri: string) =>
  invoke<NoteNode>("kb_copy_doc", { id, relativeUri, parentRelativeUri });
export interface KnowledgeImportOutcome { created: string[]; warnings: string[]; }
export const kbImportDocs = (id: string, parentRelativeUri: string) =>
  invoke<KnowledgeImportOutcome>("kb_import_docs", { id, parentRelativeUri });
export interface KnowledgeRecycleItem { id: string; name: string; relativeUri: string; deletedAt: number; isDir: boolean; }
export const kbRecycleDoc = (id: string, relativeUri: string) =>
  invoke<KnowledgeRecycleItem>("kb_recycle_doc", { id, relativeUri });
export const kbRecycleList = (id: string) => invoke<KnowledgeRecycleItem[]>("kb_recycle_list", { id });
export const kbRecycleRestore = (id: string, recycleId: string) =>
  invoke<NoteNode>("kb_recycle_restore", { id, recycleId });
export const kbRecyclePurge = (id: string, recycleId: string) =>
  invoke<void>("kb_recycle_purge", { id, recycleId });
export const kbWriteMedia = (id: string, parentRelativeUri: string, name: string, base64Data: string) =>
  invoke<string>("kb_write_media", { id, parentRelativeUri, name, base64Data });
export const kbUploadFiles = (id: string, parentRelativeUri: string) =>
  invoke<KnowledgeUploadResult>("kb_upload_files", { id, parentRelativeUri });
export type KbTransferPhase = "queued" | "picking" | "copying" | "completed" | "failed" | "cancelled";

export interface KbTransferFile {
  name: string;
  relativeUri: string;
  noteId: string;
  bytes: string;
  sha256: string;
}

export interface KbTransferFailure {
  name: string;
  error: string;
}

/** CR-055 FEAT-008：GB 级原件传输任务。索引与原件是两次独立完成，`indexPending` 只表示原件已落盘。 */
export interface KbTransferTask {
  id: string;
  libraryId: string;
  kind: "import" | "export";
  phase: KbTransferPhase;
  /** 当前文件已复制字节（十进制字符串），多文件任务每个文件归零。 */
  processedBytes: string;
  /** 当前文件源字节；多文件时不代表任务总量。 */
  totalBytes: string | null;
  sha256: string | null;
  noteId: string | null;
  relativeUri: string | null;
  error: string | null;
  indexPending: boolean;
  cancelRequested: boolean;
  currentFile: string | null;
  fileIndex: number;
  fileTotal: number;
  completedFiles: KbTransferFile[];
  failedFiles: KbTransferFailure[];
}

export const kbTransferImport = (libraryId: string, parentUri: string, taskId: string) =>
  invoke<KbTransferTask>("kb_transfer_import", { libraryId, parentUri, taskId });
export const kbTransferExport = (libraryId: string, noteId: string, taskId: string) =>
  invoke<KbTransferTask>("kb_transfer_export", { libraryId, noteId, taskId });
export const kbTransferStatus = (taskId: string) => invoke<KbTransferTask>("kb_transfer_status", { taskId });
export const kbTransferCancel = (taskId: string) => invoke<KbTransferTask>("kb_transfer_cancel", { taskId });

export const kbFileInfo = (id: string, noteId: string) => invoke<KnowledgeFileInfo>("kb_file_info", { id, noteId });
export const kbReadFile = (id: string, noteId: string) => invoke<KnowledgeFileData>("kb_read_file", { id, noteId });
export const kbExportFile = (id: string, noteId: string) =>
  invoke<{ cancelled: boolean; exported: boolean }>("kb_export_file", { id, noteId });
export const kbSearch = (libIds: string[], query: string) => invoke<KnowledgeHit[]>("kb_search", { libIds, query });
export const kbGrants = (projectId?: string) => invoke<LibraryGrant[]>("kb_grants", { projectId: projectId ?? null });
export const kbGrantSet = (projectId: string, libraryId: string, readAllowed: boolean, writeAllowed?: boolean, deleteAllowed?: boolean) =>
  invoke<void>("kb_grant_set", { projectId, libraryId, readAllowed, writeAllowed: writeAllowed ?? null, deleteAllowed: deleteAllowed ?? null });
export const kbGrantPermissionsSet = (projectId: string, libraryId: string, readAllowed: boolean, writeAllowed: boolean, recycleAllowed: boolean) =>
  invoke<void>("kb_grant_permissions_set", { projectId, libraryId, readAllowed, writeAllowed, recycleAllowed });

export interface KnowledgePendingOperation {
  projectId: string; projectName: string; libraryId: string; requestId: string;
  operation: string; expectedRevision: string; relativeUri: string | null; note: string;
}
export const kbOperationsPending = (libraryId: string) =>
  invoke<{ items: KnowledgePendingOperation[]; total: number }>("kb_operations_pending", { libraryId });
/** Trusted owner action; never expose this setter to AI tools. */
export const kbOperationReconcile = (operation: KnowledgePendingOperation, decision: "verified-no-effect" | "verified-result") =>
  invoke<void>("kb_operation_reconcile", { projectId: operation.projectId, libraryId: operation.libraryId, requestId: operation.requestId, expectedRevision: operation.expectedRevision, decision });
export const kbGateway = (args: { projectId?: string | null; tool: string; argsJson?: string }) =>
  invoke<unknown>("kb_gateway", {
    projectId: args.projectId ?? null,
    tool: args.tool,
    argsJson: args.argsJson ?? null,
  });

// ---------- 任务执行与同步（FEAT-019 / FEAT-004 / CR-047） ----------

export interface ExecutionTask {
  id: string;
  projectId: string;
  batchId: string;
  storyId: string;
  featureId: string | null;
  status: string;
  revision: number;
  fencingToken: number;
  currentAttemptId: string | null;
  activeKeyHeld: boolean;
  stopPending: boolean;
  finalBlocked: boolean;
  blockedReason: string | null;
}

export interface ExecutionEvent {
  seq: number;
  eventId: string;
  eventType: string;
  taskId: string | null;
  attemptId: string | null;
  taskRevision: number | null;
  taskFence: number | null;
  payloadJson: string | null;
  createdAt: number;
}

export interface SyncBatchSummary {
  id: string;
  origin: string;
  state: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  targetCount: number;
  conflictCount: number;
}

/** 只读：按项目（可选批次）列任务。 */
export const executionTaskList = (projectId: string, batchId?: string | null) =>
  invoke<ExecutionTask[]>("execution_task_list", { projectId, batchId: batchId ?? null });

/** 只读：任务事件时间线（按 seq 正序返回）。 */
export const executionEventList = (projectId: string, taskId?: string | null, limit = 100) =>
  invoke<ExecutionEvent[]>("execution_event_list", { projectId, taskId: taskId ?? null, limit });

export interface ExecutionPackagePreview {
  projectId: string; taskId: string; featureId: string | null; taskRevision: number;
  historyRevisions: number[];
  currentRevision: number | null; displayedRevision: number | null;
  packageId: string | null; packageRevision: number | null; packageState: string | null;
  packageHash: string | null; sourceManifestHash: string | null;
  stories: { storyId: string; disposition: string; reasonRef: string | null; sourceUri: string | null; sourceHash: string; sourceText: string | null }[];
  obligations: { obligationId: string; ownerStoryId: string; kind: string; sourceLocator: string; sourceHash: string; text: string | null; applicability: string; applicabilityBasisRef: string | null; methodRef: string | null }[];
  blockers: string[];
  canConfirm: boolean;
}

export interface ExecutionFrozenRuntime {
  providerId: string; version: string; baseline: string; policyHash: string; capabilityHash: string;
}

export interface ExecutionWorkerReceipt {
  id: string; state: string; attemptId: string | null; taskFence: number | null;
  processIdentity: string | null; worktree: string | null; exitCode: number | null;
  stopRequested: boolean; unknownSideEffects: boolean; error: string | null; updatedAt: number;
  artifacts: { manifestHash: string; files: { relativeUri: string; sha256: string; bytes: number }[] } | null;
}

export interface ExecutionWorkerStatus {
  task: ExecutionTask;
  worker: ExecutionWorkerReceipt | null;
  currentDelivery: { available: false; blockers: string[] } | {
    available: true; assessment: { technicalReady: boolean; storyStatus: string; blockers: string[] };
  };
}

export const executionTaskPackagePreview = (projectId: string, taskId: string, revision?: number) =>
  invoke<ExecutionPackagePreview>("execution_task_package_preview", { projectId, taskId, revision: revision ?? null });
export const executionTaskPackageConfirm = (projectId: string, taskId: string, packageId: string, revision: number, expectedPackageHash: string) =>
  invoke("execution_package_confirm", { projectId, taskId, packageId, revision, expectedPackageHash });
export const executionFreezePlan = (input: { projectId: string; taskId: string; providerId: string; modelRef: string; effort: string | null }) =>
  invoke<{ plan: ExecutionPlan; runtime: ExecutionFrozenRuntime }>("execution_runtime_freeze_plan", { input });
export const executionAuthorizePlan = (projectId: string, planId: string) =>
  invoke<PlanAuthorization>("execution_plan_authorize", { input: { projectId, planId } });
export const executionWorkerStatus = (projectId: string, taskId: string) =>
  invoke<ExecutionWorkerStatus>("execution_worker_status", { projectId, taskId });
export const executionWorkerStart = (projectId: string, taskId: string, expectedPlanHash: string, requestId: string) =>
  invoke<ExecutionWorkerStatus>("execution_worker_start", { projectId, taskId, expectedPlanHash, requestId });
export const executionWorkerStop = (projectId: string, taskId: string, expectedReceiptId: string) =>
  invoke<ExecutionWorkerStatus>("execution_worker_stop", { projectId, taskId, expectedReceiptId });

// CR107 / FEAT020: current host projections; neither outcomes nor actors are supplied by the UI.
export interface VerificationCommandSpec {
  program: string; args: string[]; cwdRelative: string; timeoutMs: number; expectedExitCode: number;
}
export interface VerificationContext {
  projectId: string; taskId: string; attemptId: string; taskFence: number;
  packageId: string; packageRevision: number; planHash: string; requirementHash: string;
  sourceManifestHash: string; acHash: string; designHash: string; consumedBaseline: string; environmentFingerprint: string;
}
export interface VerificationDelivery {
  bindingHash: string; artifactManifestHash: string; technicalReady: boolean; storyStatus: string; blockers: string[];
  obligations: { obligationId: string; kind: string; applicability: string; methodRef: string | null; outcome: string; evidenceIds: string[]; blockers: string[] }[];
}
export interface VerificationInstallation {
  id: string; root: string; version: string; valid: boolean; blockers: string[];
  helper: { path: string; sha256: string }; runner: { path: string; sha256: string };
}
export interface VerificationCapture {
  exitCode: number | null; outputComplete: boolean | null; treeStopped: boolean | null;
  timedOut: boolean | null; unknownSideEffects: boolean | null;
  stdout?: { relativeUri?: string; sha256?: string }; stderr?: { relativeUri?: string; sha256?: string };
}
export interface VerificationArtifactManifest {
  rootUri?: string;
  files: { relativeUri: string; sha256: string; bytes: number }[];
}
export interface VerificationReviewAssessment {
  obligationId: string; methodRef: string; required: boolean;
  outcome: string; evidenceIds: string[]; blockers: string[];
}
export interface VerificationPlan {
  planHash: string; obligationId: string; spec: VerificationCommandSpec; bindingHash: string;
  context: VerificationContext; artifactManifestHash: string; installationId: string;
  programHash: string; configHash: string; expiresAt: number; createdAt: number; valid: boolean; canRun: boolean; blockers: string[];
  artifacts?: VerificationArtifactManifest;
  authorization: { id: string; expiresAt: number; revokedAt: number | null; state: string } | null;
  launch: { id: string; state: string; createdAt: number; endedAt: number | null; error: string | null; evidenceId: string | null; proof: VerificationCapture | null; proofCurrent: boolean; captureError: string | null; logFiles?: VerificationArtifactManifest | null } | null;
}
export interface TaskVerificationSnapshot {
  projectId: string; taskId: string; canOperate: boolean;
  delivery: VerificationDelivery | null; deliveryError: string | null;
  businessPlan?: { planHash: string; phase: string; hashRuleVersion: string; supported: boolean; current: boolean; context?: VerificationContext | null; artifacts?: VerificationArtifactManifest | null } | null;
  finalReview?: VerificationReviewAssessment | null;
  installations: VerificationInstallation[]; plans: VerificationPlan[];
  history: { id: string; createdAt: number; summary: string; outcome: string; detail: string; planHash: string | null; evidenceId: string | null }[];
  cancelRequested?: boolean;
  programCandidates?: { label: string; program: string }[];
  validatedAt?: number;
  blockers?: string[];
}
export interface VerificationVisualConditions {
  width: number; height: number; scaleMilli: number; theme: string; fixtureHash: string; scenarioId: string; environmentFingerprint: string;
}
export interface VerificationReviewInput {
  obligationId: string; methodRef: string; outcome: string; summary: string;
  evidenceFiles: string[]; designFiles: string[]; softwareFiles: string[];
  designConditions: VerificationVisualConditions | null; softwareConditions: VerificationVisualConditions | null; openDifferences: string[];
}
export interface VerificationSettlementInput {
  projectId: string; taskId: string; expectedWorkerReceiptId: string; expectedAttemptId: string;
  expectedTaskFence: number; expectedPlanHash: string; expectedDeliveryBindingHash: string;
}
export const executionVerificationGet = (projectId: string, taskId: string) =>
  invoke<TaskVerificationSnapshot>("execution_verification_get", { projectId, taskId });
export const executionVerificationRegister = (projectId: string, taskId: string, root: string) =>
  invoke<string>("execution_verification_register", { projectId, taskId, root });
export const executionVerificationPrepare = (projectId: string, taskId: string, installationId: string, obligationId: string, spec: VerificationCommandSpec, expiresAt: number) =>
  invoke<string>("execution_verification_prepare", { projectId, taskId, installationId, obligationId, spec, expiresAt });
export const executionVerificationAuthorize = (projectId: string, taskId: string, planHash: string, expiresAt: number) =>
  invoke<string>("execution_verification_authorize", { projectId, taskId, planHash, expiresAt });
export const executionVerificationRevoke = (projectId: string, taskId: string, planHash: string, authorizationId: string) =>
  invoke<void>("execution_verification_revoke", { projectId, taskId, planHash, authorizationId });
export const executionVerificationRun = (projectId: string, taskId: string, planHash: string, authorizationId: string) =>
  invoke<string>("execution_verification_run", { projectId, taskId, planHash, authorizationId });
export const executionVerificationReview = (projectId: string, taskId: string, expectedBindingHash: string, input: VerificationReviewInput) =>
  invoke<string>("execution_verification_review", { projectId, taskId, expectedBindingHash, input });
export const executionVerificationSettle = (input: VerificationSettlementInput) =>
  invoke<ExecutionTask>("execution_verification_settle", { input });

/** FEAT-020 explicit stage-only evidence; this never changes Task or Story acceptance. */
export type EvidenceStage = "designGate" | "artifactDelivery" | "integratedReview";
export interface EvidencePrepareRequest {
  projectId: string; taskId: string; packageId: string; expectedPackageRevision: number;
  expectedManifestHash: string; stage: EvidenceStage; expiresAt: number;
}
export interface EvidenceSourceBytes { relativeUri: string; sourceHash: string; byteHash: string; bytes: number }
export interface EvidenceSourceObligation {
  id: string; owner: string; kind: string; sourceHash: string; itemHash: string;
  applicability: string; basisRef: string | null; behaviorMethodRef: string | null;
}
export interface EvidenceStageCheck { id: string; obligationId: string; purpose: string; methodRef: string; expectedRef: string }
export interface EvidenceArtifactManifest {
  rootUri: string; manifestHash: string; workspaceRevisionHash: string | null;
  workspaceRevision?: { baseline: string; trackedPatchHash: string; changes: { relativeUri: string; untracked: boolean; file: { relativeUri: string; sha256: string; bytes: number } | null }[] };
  files: { relativeUri: string; sha256: string; bytes: number }[];
}
export type EvidenceSubject = { kind: "requirementDesignSnapshot"; snapshotHash: string }
  | { kind: "sealedArtifactCandidate"; context: VerificationContext; artifacts: EvidenceArtifactManifest; workerReceiptHash: string; deliveryBindingHash: string };
export interface EvidenceOnlyPlan {
  schemaVersion: string; kind: "evidenceOnly"; request: EvidencePrepareRequest; featureId: string; packageHash: string;
  taskGuard: { revision: number; attemptId: string | null; fence: number; status: string };
  sources: EvidenceSourceBytes[]; sourceObligationManifest: EvidenceSourceObligation[]; checks: EvidenceStageCheck[];
  subject: EvidenceSubject; stageDefinitionHash: string; methodManifestHash: string; inputBindingHash: string;
  businessWrite: false; businessArtifacts: false;
}
export interface EvidencePreparedPlan { planHash: string; evidenceBindingHash: string; immutablePlan: EvidenceOnlyPlan }
export interface EvidenceRun { runId: string; state: string; revision: number }
/** Original durable request fact; this does not imply current authority or acceptance. */
export interface EvidenceRequestProjection {
  projectId: string; taskId: string; planHash: string; authorizationId: string; requestId: string;
  run: EvidenceRun | null;
}
export interface EvidenceCheckAssessment { id: string; sourceObligationId: string; outcome: string; proofId: string | null; originalEvidenceIds: string[] }
export interface EvidenceAssessment {
  run: EvidenceRun; stageConclusion: string; blockers: string[]; stageChecks: EvidenceCheckAssessment[];
  sourceAcVerification: EvidenceCheckAssessment[]; technicalDeliveryStatus: string;
  storyAcceptanceStatus: string; releaseStatus: string; usage: number | null;
}
export interface EvidenceTaskPackage {
  id: string; revision: number; featureId: string; sourceManifestHash: string; packageHash: string; state: string;
  current: boolean; blockers: string[];
}
export interface EvidenceAuthorization {
  id: string; actorRef: string; decisionRef: string; exactScopeHash: string;
  createdAt: number; expiresAt: number; revokedAt: number | null; current: boolean;
}
export interface EvidenceImportableProof {
  stageCheckId: string; obligationId: string; methodRef: string; available: boolean;
  outcome: string; originalEvidenceIds: string[]; diagnostics: string[];
}
export interface EvidencePlanProjection {
  plan?: EvidencePreparedPlan; planHash?: string; currentInputs: boolean; blockers: string[];
  runs: EvidenceAssessment[]; authorizations: EvidenceAuthorization[]; importableProofs: EvidenceImportableProof[];
  historyTruncated?: boolean; authorizationHistoryTruncated?: boolean;
}
export interface EvidenceTaskProjection {
  projectId: string; taskId: string; storyId: string; featureId: string; packages: EvidenceTaskPackage[];
  plans: EvidencePlanProjection[]; canOperate: boolean; schemaAvailable: boolean; blockers: string[];
  packagesTruncated: boolean; historyTruncated: boolean;
  unsupportedStages: { integratedReview: string };
}
export interface EvidenceProofInput {
  stageCheckId: string; methodRef: string; outcome: "passed" | "failed" | "not-run" | "unknown";
  summary: string; decisionRef: string; openFindings: string[];
}
export const executionEvidenceGet = (projectId: string, taskId: string) =>
  invoke<EvidenceTaskProjection>("execution_evidence_get", { projectId, taskId });
export const executionEvidencePrepare = (request: EvidencePrepareRequest) =>
  invoke<EvidencePreparedPlan>("execution_evidence_prepare", { request });
export const executionEvidenceConfirm = (request: EvidencePrepareRequest, planHash: string, binding: string, fence: number, decision: string) =>
  invoke<string>("execution_evidence_confirm", { request, expectedPlanHash: planHash, expectedBinding: binding, expectedFence: fence, decision });
export const executionEvidenceStart = (projectId: string, taskId: string, planHash: string, authorizationId: string, requestId: string, binding: string) =>
  invoke<EvidenceRun>("execution_evidence_start", { projectId, taskId, planHash, authorizationId, requestId, expectedBinding: binding });
export const executionEvidenceAppend = (projectId: string, taskId: string, runId: string, revision: number, input: EvidenceProofInput) =>
  invoke<[string, number]>("execution_evidence_append", { projectId, taskId, runId, expectedRevision: revision, input });
export const executionEvidenceImport = (projectId: string, taskId: string, runId: string, revision: number, checkId: string) =>
  invoke<[string, number]>("execution_evidence_import", { projectId, taskId, runId, expectedRevision: revision, checkId });
export const executionEvidenceSettle = (projectId: string, taskId: string, runId: string, revision: number, inputBinding: string) =>
  invoke<EvidenceAssessment>("execution_evidence_settle", { projectId, taskId, runId, expectedRevision: revision, expectedInputBinding: inputBinding });
export const executionEvidenceQueryPlan = (projectId: string, taskId: string, planHash: string, includeHistory = true) =>
  invoke<EvidencePlanProjection>("execution_evidence_query_plan", { projectId, taskId, planHash, includeHistory });
export const executionEvidenceQueryRun = (projectId: string, taskId: string, runId: string) =>
  invoke<EvidenceAssessment>("execution_evidence_query_run", { projectId, taskId, runId });
export const executionEvidenceQueryRequest = (projectId: string, taskId: string, planHash: string, authorizationId: string, requestId: string) =>
  invoke<EvidenceRequestProjection>("execution_evidence_query_request", { projectId, taskId, planHash, authorizationId, requestId });
export const executionEvidenceRevoke = (projectId: string, taskId: string, planHash: string, authorizationId: string, decision: string) =>
  invoke<void>("execution_evidence_revoke", { projectId, taskId, planHash, authorizationId, decision });
export const executionEvidenceReadSource = (projectId: string, taskId: string, planHash: string, authorizationId: string, relativeUri: string, byteHash: string) =>
  invoke<number[]>("execution_evidence_read_source", { projectId, taskId, planHash, authorizationId, relativeUri, expectedByteHash: byteHash });

/** 只读：同步批次摘要。 */
export const syncBatchList = (projectId: string) =>
  invoke<SyncBatchSummary[]>("sync_batch_list", { projectId });

export interface SyncTarget {
  targetId: string;
  kind: string;
  baseHash: string;
  newHash: string;
  applyState: string;
  targetUri: string | null;
}

export interface SyncBatchDetail extends SyncBatchSummary {
  baseId: string | null;
  documentConsistency: string;
  codeReconcileState: string;
  targets: SyncTarget[];
}

export interface SyncDiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

export interface SemanticDelta {
  addedHeadings: string[];
  removedHeadings: string[];
  addedAcs: string[];
  removedAcs: string[];
}

export interface SyncTargetPreview {
  targetId: string;
  targetUri: string | null;
  baseHash: string;
  newHash: string;
  applyState: string;
  currentHash: string | null;
  currentMatchesBase: boolean;
  currentMatchesNew: boolean;
  currentText: string | null;
  stagedText: string | null;
  diff: SyncDiffLine[];
  semantic: SemanticDelta;
  truncated: boolean;
}

export const syncBatchGet = (projectId: string, batchId: string) =>
  invoke<SyncBatchDetail>("sync_batch_get", { projectId, batchId });

export const syncTargetPreview = (projectId: string, batchId: string, targetId: string) =>
  invoke<SyncTargetPreview>("sync_target_preview", { projectId, batchId, targetId });

export const syncReconcilePending = (projectId: string) =>
  invoke<{ checked: number; applied: number; pending: number; conflict: number; skipped: number }>(
    "sync_reconcile_pending",
    { projectId },
  );

export interface SyncBaselineView {
  id: string;
  projectId: string;
  branchRef: string | null;
  headCommit: string | null;
  codeManifestRef: string;
  codeManifestHash: string;
  sourceRefs: unknown[];
  coverage: string;
  publishedBatchId: string | null;
  createdAt: number;
}

/** 从已对账批次发布共同基线；未对账或仍有冲突时后端拒绝。 */
export const syncPublishBaseline = (projectId: string, batchId: string) =>
  invoke<SyncBaselineView>("sync_publish_baseline", { projectId, batchId });

export interface ExecutionPlan {
  id: string;
  projectId: string;
  taskId: string;
  phase: string;
  planHash: string;
  hashRuleVersion: string;
  requirementHash: string;
  designHash: string;
  acHash: string;
  authorizationRef: string | null;
  selectedCli: string;
  modelRef: string;
  effort: string | null;
  permissionPolicyHash: string;
  capabilityManifestHash: string;
  createdAt: number;
}

export interface PlanAuthorization {
  id: string;
  planHash: string;
  actorRef: string;
  source: string;
  scope: string;
  expiresAt: number | null;
  revokedAt: number | null;
  createdAt: number;
}

export interface PlanCheck {
  plan: ExecutionPlan;
  authorization: PlanAuthorization | null;
  blockers: string[];
  ready: boolean;
}

export interface TaskPlanCheck extends PlanCheck {
  runtime: ExecutionFrozenRuntime | null;
  authorizationState: "missing" | "valid" | "expired" | "revoked" | "unverified";
}

/** 只读：任务最新执行计划与授权状态；无计划返回 null。 */
export const planTaskStatus = (projectId: string, taskId: string) =>
  invoke<TaskPlanCheck | null>("execution_plan_task_status", { projectId, taskId });

export interface ApprovalView {
  id: string;
  projectId: string;
  planHash: string;
  taskId: string | null;
  toolCallId: string;
  finalArgsHash: string;
  risk: string;
  decision: string;
  decidedBy: string | null;
  createdAt: number;
  decidedAt: number | null;
  expiresAt: number | null;
}

/** 只读：项目内未过期且未决定的审批请求。 */
export const approvalPending = (projectId: string) =>
  invoke<ApprovalView[]>("execution_approval_pending", { projectId });

// ---------- CR-171：全局统一混合搜索 & AI 会话分页/检查点/Worktree 合并 ----------

export interface GlobalSearchHit {
  id: string;
  category: "project" | "requirement" | "knowledge" | "file" | "server" | "session" | string;
  title: string;
  subtitle: string;
  badge?: string | null;
  projectId?: string | null;
  libraryId?: string | null;
  hostId?: string | null;
  sessionId?: string | null;
  entityId?: string | null;
  path?: string | null;
  score: number;
}

export interface GlobalSearchResponse {
  query: string;
  hits: GlobalSearchHit[];
  elapsedMs: number;
}

export const globalSearch = (args: {
  query: string;
  activeProjectId?: string | null;
  limit?: number;
}) =>
  invoke<GlobalSearchResponse>("global_search", {
    query: args.query,
    activeProjectId: args.activeProjectId ?? null,
    limit: args.limit ?? null,
  });

export interface ChatMessagesPage {
  items: ChatMessage[];
  hasMore: boolean;
  nextBeforeCreatedAt: number | null;
  nextBeforeRowId: number | null;
  totalCount: number;
}

export const chatMessagesPage = (args: {
  sessionId: string;
  beforeCreatedAt?: number | null;
  beforeRowId?: number | null;
  limit?: number;
  truncateToolOutputBytes?: number | null;
}) =>
  invoke<ChatMessagesPage>("chat_messages_page", {
    sessionId: args.sessionId,
    beforeCreatedAt: args.beforeCreatedAt ?? null,
    beforeRowId: args.beforeRowId ?? null,
    limit: args.limit ?? null,
    truncateToolOutputBytes: args.truncateToolOutputBytes ?? null,
  });

export const chatMessageFullContent = (sessionId: string, messageId: string) =>
  invoke<string>("chat_message_full_content", { sessionId, messageId });

export interface ChatTurnCheckpoint {
  id: string;
  sessionId: string;
  projectId: string;
  turnMessageId: string | null;
  label: string;
  workspaceRoot: string;
  treeOid: string;
  headOid: string | null;
  branch: string | null;
  changedCount: number;
  createdAt: number;
}

export const chatCheckpointCreate = (args: {
  sessionId: string;
  turnMessageId?: string | null;
  label?: string | null;
}) =>
  invoke<ChatTurnCheckpoint | null>("chat_checkpoint_create", {
    sessionId: args.sessionId,
    turnMessageId: args.turnMessageId ?? null,
    label: args.label ?? null,
  });

export const chatCheckpointList = (sessionId: string) =>
  invoke<ChatTurnCheckpoint[]>("chat_checkpoint_list", { sessionId });

export interface CheckpointRestoreResult {
  restoredFiles: boolean;
  deletedMessages: number;
  backupCheckpointId?: string | null;
}

export const chatCheckpointRestore = (args: {
  sessionId: string;
  checkpointId: string;
  restoreFiles: boolean;
  truncateMessagesFrom?: string | null;
}) =>
  invoke<CheckpointRestoreResult>("chat_checkpoint_restore", {
    sessionId: args.sessionId,
    checkpointId: args.checkpointId,
    restoreFiles: args.restoreFiles,
    truncateMessagesFrom: args.truncateMessagesFrom ?? null,
  });

export interface WorkspaceChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface WorkspaceChangesSummary {
  isWorktree: boolean;
  workspaceRoot: string;
  sourceRoot: string | null;
  baseCommit: string | null;
  files: WorkspaceChangedFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export const chatWorkspaceChanges = (sessionId: string) =>
  invoke<WorkspaceChangesSummary>("chat_workspace_changes", { sessionId });

export const chatWorkspaceFileDiff = (sessionId: string, path: string) =>
  invoke<string>("chat_workspace_file_diff", { sessionId, path });

export interface WorktreeApplyResult {
  appliedFiles: number;
  message: string;
}

export const chatWorktreeApplyToSource = (sessionId: string) =>
  invoke<WorktreeApplyResult>("chat_worktree_apply_to_source", { sessionId });
