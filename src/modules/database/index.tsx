import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Confirm, Empty, Field, Modal, useToast } from "@/components/ui";
import { Icon } from "@/components/icons";
import { useApp } from "@/store/app";
import { databaseApplyRowEdits, databaseDriverInventory, databaseInsertRows, databaseQuery, databaseSourceConnect, databaseSourceDelete, databaseSourceDisconnect, databaseSourceList, databaseSourceSave, databaseSourceTest, databaseTableColumns, databaseTableList, databaseTablePage, databaseTablePrimaryKeys, databaseTransactionBegin, databaseTransactionCommit, databaseTransactionRollback, databaseDeleteRow, type DatabaseColumn, type DatabaseDriverInventory, type DatabaseKind, type DatabaseQueryResult, type DatabaseRowEdit, type DatabaseSource, type DatabaseTable } from "@/api";
import { beginQueryTab, createQueryTab, queryTabDirty, queryTabNeedsCloseConfirmation, removeQueryTab, replaceQueryTab, settleQueryTab, sqlToExecute, type QueryTabState } from "./queryTabs";
import { nextResultSort, viewResultRows } from "./resultView";
import { resultViewToTsv } from "./resultCopy";
import { csvDownloadName, resultViewToCsv } from "./resultExport";
import { clampResultPage, pageResultRows, resultPageCount } from "./resultPage";
import { resultSetAt, resultSetsOf } from "./resultSets";
import { formatSqlText } from "./sqlFormat";
import { addQueryHistory, orderedQueryHistory, queryHistoryEntry, toggleQueryFavorite, type QueryHistoryEntry } from "./queryHistory";
import { acceptCompletion, completionCandidates, completionToken } from "./sqlCompletion";
import { isCurrentSourceRequest } from "./requestGuards";
import { CsvImportDialog } from "./CsvImportDialog";
import { QueryBuilderDialog } from "./QueryBuilderDialog";
import "./database.css";

const KINDS: { value: DatabaseKind; label: string; port: number }[] = [
  { value: "mysql", label: "MySQL", port: 3306 },
  { value: "oracle", label: "Oracle", port: 1521 },
  { value: "sqlserver", label: "SqlService", port: 1433 },
  { value: "tidb", label: "TiDB", port: 4000 },
  { value: "postgresql", label: "PgSQL", port: 5432 },
  { value: "dameng", label: "达梦", port: 5236 },
  { value: "kingbase", label: "人大金仓", port: 54321 },
];
const DEFAULT_DRIVER: Record<DatabaseKind, string> = {
  mysql: "MySQL ODBC 8.0 Unicode Driver", oracle: "Oracle ODBC Driver", sqlserver: "ODBC Driver 18 for SQL Server",
  tidb: "MySQL ODBC 8.0 Unicode Driver", postgresql: "PostgreSQL Unicode", dameng: "DM8 ODBC DRIVER", kingbase: "KingbaseES ODBC Driver",
};
const kindLabel = (kind: DatabaseKind) => KINDS.find(item => item.value === kind)?.label ?? kind;
const errText = (error: unknown) => error instanceof Error ? error.message : String(error);
const makeId = () => `db-${crypto.randomUUID()}`;
type PendingCellEdit = { row: number; col: number; value: string | null };
interface ResultGridEditing {
  primaryKeys: string[];
  pending: PendingCellEdit[];
  editingCell: { row: number; col: number } | null;
  editingValue: string;
  onStart: (row: number, col: number) => void;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onSetNull: () => void;
  onDeleteRow: (rowIndex: number) => void;
  deleteDisabled: boolean;
}

export function DatabaseHome() {
  const toast = useToast();
  const { openObject } = useApp();
  const [sources, setSources] = useState<DatabaseSource[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<DatabaseSource | null | "new">(null);
  const [connect, setConnect] = useState<DatabaseSource | null>(null);
  const [deleting, setDeleting] = useState<DatabaseSource | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try { setSources(await databaseSourceList()); setError(""); }
    catch (e) { setError(errText(e)); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const filtered = useMemo(() => (sources ?? []).filter(item => `${item.name} ${item.host} ${item.database} ${kindLabel(item.kind)}`.toLowerCase().includes(query.toLowerCase())), [sources, query]);

  const saveSource = async (source: DatabaseSource, password: string) => {
    setBusy(true);
    try {
      await databaseSourceSave(source, password);
      setSources(current => current
        ? (current.some(item => item.id === source.id)
          ? current.map(item => item.id === source.id ? source : item)
          : [...current, source])
        : [source]);
      // Saving succeeds independently from the connection attempt; refresh the persisted source
      // before connecting so a connection error cannot leave the underlying list stale.
      await reload();
      // Do not leave an older live session attached to the same source ID if the new
      // credentials/configuration fail to connect.
      await databaseSourceDisconnect(source.id);
      await databaseSourceConnect(source, password);
      setForm(null);
      openObject({ page: "database-source", sourceId: source.id, sourceName: source.name });
      toast(`已连接 ${source.name}`);
    } catch (e) { toast(errText(e), "err"); }
    finally { setBusy(false); }
  };
  const openSource = async (source: DatabaseSource, password: string) => {
    setBusy(true);
    try {
      await databaseSourceConnect(source, password);
      setConnect(null);
      openObject({ page: "database-source", sourceId: source.id, sourceName: source.name });
    } catch (e) { throw e; }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!deleting) return;
    try { await databaseSourceDelete(deleting.id); await reload(); toast(`已删除 ${deleting.name}`); }
    catch (e) { toast(errText(e), "err"); }
    finally { setDeleting(null); }
  };

  return <div className="pagebody nc-home db-home">
    <div className="nc-page-heading db-heading">
      <div><h1>数据库管理</h1><p>集中管理数据库数据源，并进入 SQL 与表数据工作区。</p></div>
      <button className="btn primary" type="button" onClick={() => setForm("new")}><Icon name="plus" size={14} /> 新建数据源</button>
    </div>
    <div className="db-overview-row">
      <div className="db-overview-metric"><span className="db-metric-icon"><Icon name="database" size={17} /></span><span><b>{sources?.length ?? "—"}</b><small>数据源</small></span></div>
      <div className="db-overview-note"><span className="db-status-dot" /> 支持 MySQL、Oracle、SqlService、TiDB、PgSQL、达梦、人大金仓</div>
      <label className="db-search"><Icon name="search" size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索名称、地址或类型" /></label>
    </div>
    {error && <div className="db-inline-error" role="alert">{error}<button className="btn sm" onClick={() => void reload()}>重试</button></div>}
    {sources === null && !error ? <div className="db-loading" role="status">正在加载数据源…</div> : filtered.length ? <div className="db-source-grid">
      {filtered.map(source => <article className="db-source-card" key={source.id}>
        <div className="db-source-card-top"><span className={`db-kind-mark ${source.kind}`}><Icon name="database" size={18} /></span><span className="db-kind-pill">{kindLabel(source.kind)}</span><button className="db-more" type="button" title="编辑数据源" aria-label={`编辑 ${source.name}`} onClick={() => setForm(source)}><Icon name="more" size={16} /></button></div>
        <h2>{source.name}</h2><p className="db-source-address"><Icon name="globe" size={13} />{source.host}:{source.port}</p>
        <div className="db-source-meta"><span>用户 <b>{source.user}</b></span><span>数据库 <b>{source.database}</b></span></div>
        <div className="db-source-actions"><button className="btn primary sm" type="button" onClick={() => setConnect(source)}><Icon name="play" size={13} /> 连接</button><button className="btn sm" type="button" onClick={() => setForm(source)}>编辑</button><button className="db-delete" type="button" onClick={() => setDeleting(source)}>删除</button></div>
      </article>)}
    </div> : <Empty title={query ? "没有匹配的数据源" : "还没有数据源"} desc={query ? "请尝试其他搜索词。" : "创建数据源后，可以在左侧浏览表并在右侧执行 SQL。"} action={!query ? <button className="btn primary" onClick={() => setForm("new")}><Icon name="plus" size={14} /> 新建数据源</button> : undefined} />}
    <div className="db-home-foot"><Icon name="shieldCheck" size={13} /> 数据源配置保存在本机；连接密码在本地加密保存。</div>
    {form && <DatabaseSourceForm initial={form === "new" ? null : form} busy={busy} onClose={() => setForm(null)} onTest={async (source, password) => { await databaseSourceTest(source, password); toast("连接测试成功"); }} onSave={saveSource} />}
    {connect && <ConnectDialog source={connect} busy={busy} onClose={() => setConnect(null)} onConnect={password => openSource(connect, password)} />}
    {deleting && <Confirm title="删除数据源？" message={`将删除「${deleting.name}」的本机连接配置。此操作不会删除服务器上的数据库。`} danger onCancel={() => setDeleting(null)} onOk={() => void remove()} />}
  </div>;
}

function DatabaseSourceForm({ initial, busy, onClose, onTest, onSave }: {
  initial: DatabaseSource | null; busy: boolean; onClose: () => void;
  onTest: (source: DatabaseSource, password: string) => Promise<void>;
  onSave: (source: DatabaseSource, password: string) => Promise<void>;
}) {
  const [sourceId] = useState(() => initial?.id ?? makeId());
  const [kind, setKind] = useState<DatabaseKind>(initial?.kind ?? "mysql");
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "127.0.0.1");
  const [port, setPort] = useState(String(initial?.port ?? 3306));
  const [user, setUser] = useState(initial?.user ?? "root");
  const [database, setDatabase] = useState(initial?.database ?? "");
  const [driver, setDriver] = useState(initial?.driver || DEFAULT_DRIVER[kind]);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const [drivers, setDrivers] = useState<DatabaseDriverInventory | null>(null);
  const [driverStatus, setDriverStatus] = useState("");
  const [detecting, setDetecting] = useState(false);
  const detectDrivers = async () => {
    setDetecting(true);
    setDriverStatus("正在检测本机 ODBC 驱动…");
    setDrivers(null);
    try {
      const inventory = await databaseDriverInventory();
      setDrivers(inventory);
      setDriverStatus(inventory.driverNames.length
        ? `检测到 ${inventory.driverNames.length} 个 ${inventory.processBits} 位驱动；可输入或从列表选择。`
        : `未检测到 ${inventory.processBits} 位 ODBC 驱动；请确认驱动已安装且位数与应用一致。`);
    } catch (e) {
      setDrivers(null);
      setDriverStatus(`检测失败：${errText(e)}`);
    } finally { setDetecting(false); }
  };
  const selectedDriverInfo = drivers?.drivers.find(item => item.name === driver.trim());
  const driverDetail = selectedDriverInfo
    ? [selectedDriverInfo.odbcVersion ? `ODBC ${selectedDriverInfo.odbcVersion}` : "", selectedDriverInfo.driverVersion ? `版本 ${selectedDriverInfo.driverVersion}` : "", selectedDriverInfo.apiLevel ? `API 级别 ${selectedDriverInfo.apiLevel}` : "", selectedDriverInfo.sqlLevel ? `SQL 级别 ${selectedDriverInfo.sqlLevel}` : ""].filter(Boolean).join(" · ")
    : "";
  const updateKind = (next: DatabaseKind) => { setKind(next); setPort(String(KINDS.find(item => item.value === next)?.port ?? 3306)); setDriver(DEFAULT_DRIVER[next]); };
  const source: DatabaseSource = { id: sourceId, name: name.trim(), kind, host: host.trim(), port: Number(port), user: user.trim(), database: database.trim(), driver: driver.trim() };
  const validate = () => {
    if (!source.name || !source.host || !source.user || !source.database) return "请完整填写名称、主机、用户名和数据库。";
    if (!Number.isInteger(source.port) || source.port < 1 || source.port > 65535) return "端口需为 1–65535。";
    return "";
  };
  const test = async () => {
    const message = validate(); if (message) { setError(message); return; }
    setTesting(true); setError("");
    try { await onTest(source, password); } catch (e) { setError(errText(e)); } finally { setTesting(false); }
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const message = validate(); if (message) { setError(message); return; }
    void onSave(source, password);
  };
  return <Modal title={initial ? "编辑数据源" : "新建数据源"} onClose={onClose} width={650} footer={<><button className="btn" type="button" disabled={busy || testing} onClick={() => void test()}>{testing ? "测试中…" : "测试连接"}</button><span className="grow" /><button className="btn" type="button" disabled={busy || testing} onClick={onClose}>取消</button><button className="btn primary" type="submit" form="db-source-form" disabled={busy || testing}>{busy ? "连接中…" : "保存并连接"}</button></>}>
    <form id="db-source-form" className="db-source-form" onSubmit={submit}>
      <div className="db-form-grid">
        <Field label="数据源名称"><input className="input" autoFocus value={name} onChange={event => setName(event.target.value)} placeholder="例如：本地开发库" /></Field>
        <Field label="数据库类型"><select className="input" value={kind} onChange={event => updateKind(event.target.value as DatabaseKind)}>{KINDS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
        <Field label="主机地址"><input className="input" value={host} onChange={event => setHost(event.target.value)} placeholder="127.0.0.1" /></Field>
        <Field label="端口"><input className="input" inputMode="numeric" value={port} onChange={event => setPort(event.target.value)} /></Field>
        <Field label="用户名"><input className="input" autoComplete="username" value={user} onChange={event => setUser(event.target.value)} /></Field>
        <Field label="数据库 / 服务名"><input className="input" value={database} onChange={event => setDatabase(event.target.value)} placeholder="数据库名或服务名" /></Field>
        <Field label="ODBC 驱动名称"><span className="db-driver-row"><input className="input" list="db-driver-options" value={driver} onChange={event => setDriver(event.target.value)} /><datalist id="db-driver-options">{(drivers?.drivers ?? []).map(item => <option key={item.name} value={item.name} />)}</datalist><button className="btn sm" type="button" disabled={detecting} aria-label="检测本机 ODBC 驱动" onClick={() => void detectDrivers()}>{detecting ? "检测中…" : "检测驱动"}</button></span>{driverStatus && <small className="db-driver-status" role="status" aria-live="polite">{driverStatus}</small>}{driverDetail && <small className="db-driver-detail" role="status">{`驱动信息：${driverDetail}`}</small>}</Field>
        <Field label="密码"><input className="input" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} placeholder={initial ? "留空则沿用已保存密码" : "可留空（无密码账号）"} /></Field>
      </div>
      {error && <div className="db-inline-error" role="alert">{error}</div>}
      <p className="db-form-note">连接使用本机已安装的 ODBC 驱动。密码以本机密钥加密保存；编辑时留空会沿用已保存密码。</p>
    </form>
  </Modal>;
}

function ConnectDialog({ source, busy, onClose, onConnect }: { source: DatabaseSource; busy: boolean; onClose: () => void; onConnect: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async () => {
    setError("");
    try { await onConnect(password); }
    catch (e) { setError(errText(e)); }
  };
  return <Modal title={`连接到 ${source.name}`} onClose={onClose} width={440} footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn primary" disabled={busy} onClick={() => void submit()}>{busy ? "连接中…" : "连接"}</button></>}>
    <div className="db-connect-summary"><span className={`db-kind-mark ${source.kind}`}><Icon name="database" size={17} /></span><span><b>{kindLabel(source.kind)}</b><small>{source.host}:{source.port} · {source.database}</small></span></div>
    <Field label="连接密码"><input autoFocus className="input" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} onKeyDown={event => { if (event.key === "Enter") void submit(); }} /></Field>
    {error && <div className="db-inline-error" role="alert">{error}</div>}
    <p className="db-form-note">留空将使用本机加密保存的密码；新数据源需要输入密码或使用空密码账户。</p>
  </Modal>;
}

export function DatabaseWorkbench({ sourceId, visible }: { sourceId: string; visible: boolean }) {
  const toast = useToast();
  const { go } = useApp();
  const [source, setSource] = useState<DatabaseSource | null>(null);
  const [tables, setTables] = useState<DatabaseTable[]>([]);
  const [columns, setColumns] = useState<DatabaseColumn[]>([]);
  const [primaryKeys, setPrimaryKeys] = useState<string[]>([]);
  const [editingCell, setEditingCell] = useState<{ row: number; col: number } | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [pendingEdits, setPendingEdits] = useState<PendingCellEdit[]>([]);
  const [savingEdits, setSavingEdits] = useState(false);
  const [deletingRow, setDeletingRow] = useState<number | null>(null);
  const [previewExportText, setPreviewExportText] = useState("");
  const [previewPage, setPreviewPage] = useState(0);
  const [pageSize, setPageSize] = useState(100);
  const [hasMore, setHasMore] = useState(false);
  const [newRows, setNewRows] = useState<string[][]>([]);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [selected, setSelected] = useState<DatabaseTable | null>(null);
  const [filter, setFilter] = useState("");
  const [queryTabs, setQueryTabs] = useState<QueryTabState<DatabaseQueryResult>[]>(() => [createQueryTab<DatabaseQueryResult>(1, "查询 1", "SELECT 1;")]);
  const [activeQueryId, setActiveQueryId] = useState(1);
  const [selectionActive, setSelectionActive] = useState(false);
  const [result, setResult] = useState<DatabaseQueryResult | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ queryId: number; text: string } | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{ queryId: number; text: string } | null>(null);
  const [copyingQueryId, setCopyingQueryId] = useState<number | null>(null);
  const [formatFeedback, setFormatFeedback] = useState("");
  const [history, setHistory] = useState<QueryHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [completion, setCompletion] = useState<{ start: number; caret: number; top: number; left: number; items: string[]; index: number } | null>(null);
  const [transactionActive, setTransactionActive] = useState(false);
  const [transactionBusy, setTransactionBusy] = useState(false);
  const [transactionFeedback, setTransactionFeedback] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [connectOpen, setConnectOpen] = useState(false);
  const [pane, setPane] = useState<"query" | "data" | "structure">("query");
  const tableRequestId = useRef(0);
  const nextQueryId = useRef(2);
  const nextHistoryId = useRef(1);
  const queryRequestId = useRef(0);
  const sqlEditorRef = useRef<HTMLTextAreaElement>(null);
  const runningQueryIds = useRef(new Set<string>());
  const catalogRequestId = useRef(0);
  const sourceIdRef = useRef(sourceId);
  const lastSourceId = useRef(sourceId);
  sourceIdRef.current = sourceId;
  const activeQuery = queryTabs.find(tab => tab.id === activeQueryId);
  const activeSets = activeQuery?.result ? resultSetsOf(activeQuery.result) : [];
  const activeSetIndex = Math.min(Math.max(0, activeQuery?.resultSetIndex ?? 0), Math.max(0, activeSets.length - 1));
  const activeSet = activeSets[activeSetIndex] ?? null;
  useEffect(() => {
    if (lastSourceId.current === sourceId) return;
    lastSourceId.current = sourceId;
    catalogRequestId.current += 1;
    setSource(null);
    setTables([]);
    setError("");
    setQueryTabs([createQueryTab<DatabaseQueryResult>(1, "查询 1", "SELECT 1;")]);
    setActiveQueryId(1);
    setSelectionActive(false);
    nextQueryId.current = 2;
    setResult(null);
    setColumns([]);
    setPrimaryKeys([]);
    setSelected(null);
    setEditingCell(null);
    setEditingValue("");
    setPendingEdits([]);
    setSavingEdits(false);
    setDeletingRow(null);
    setPreviewExportText("");
    setPreviewPage(0);
    setHasMore(false);
    setNewRows([]);
    setBuilderOpen(false);
    setHistory([]);
    setHistoryOpen(false);
    nextHistoryId.current = 1;
    setCompletion(null);
    setTransactionActive(false);
    setTransactionBusy(false);
    setTransactionFeedback("");
  }, [sourceId]);
  useEffect(() => {
    sqlEditorRef.current?.setSelectionRange(0, 0);
    setSelectionActive(false);
    setCompletion(null);
  }, [activeQueryId]);

  const loadTables = useCallback(async (id: string) => {
    const requestId = ++catalogRequestId.current;
    setLoading(true); setError("");
    try {
      const nextTables = await databaseTableList(id);
      if (!isCurrentSourceRequest(requestId, id, catalogRequestId.current, sourceIdRef.current)) return;
      setTables(nextTables);
    } catch (e) {
      if (!isCurrentSourceRequest(requestId, id, catalogRequestId.current, sourceIdRef.current)) return;
      const text = errText(e); setError(text); if (/尚未连接/.test(text)) setConnectOpen(true);
    } finally {
      if (isCurrentSourceRequest(requestId, id, catalogRequestId.current, sourceIdRef.current)) setLoading(false);
    }
  }, []);
  useEffect(() => {
    let alive = true;
    void databaseSourceList().then(list => {
      if (!alive) return;
      const found = list.find(item => item.id === sourceId) ?? null;
      setSource(found);
      if (found) void loadTables(found.id);
      else setError("数据源不存在或已删除。");
    }).catch(e => { if (alive) setError(errText(e)); });
    return () => { alive = false; };
  }, [sourceId, loadTables, visible]);
  useEffect(() => { tableRequestId.current += 1; }, [sourceId, visible]);

  const run = async (statement?: string, executionScope: "full" | "selection" = "full") => {
    const tabId = activeQueryId;
    const ownerSourceId = sourceId;
    const runKey = `${ownerSourceId}\0${tabId}`;
    if (!activeQuery || activeQuery.running || runningQueryIds.current.has(runKey)) return;
    const executionSql = statement ?? activeQuery.sql;
    if (!executionSql.trim()) { toast("请输入 SQL，或选择要执行的 SQL 片段。"); return; }
    runningQueryIds.current.add(runKey);
    const requestId = ++queryRequestId.current;
    setQueryTabs(current => beginQueryTab(current, tabId, requestId, executionSql, executionScope));
    try {
      const next = await databaseQuery(ownerSourceId, executionSql);
      if (sourceIdRef.current !== ownerSourceId) return;
      setCopyFeedback(null);
      setExportFeedback(null);
      setQueryTabs(current => settleQueryTab(current, tabId, requestId, next));
      setHistory(current => addQueryHistory(current, queryHistoryEntry(nextHistoryId.current++, executionSql, Date.now(), { ok: true, rowCount: next.rows.length, columnCount: next.columns.length })));
      if (!next.columns.length) toast("SQL 已执行；该语句没有返回结果集。");
    } catch (e) {
      if (sourceIdRef.current === ownerSourceId) {
        setQueryTabs(current => settleQueryTab(current, tabId, requestId, null, errText(e)));
        setHistory(current => addQueryHistory(current, queryHistoryEntry(nextHistoryId.current++, executionSql, Date.now(), { ok: false, error: errText(e) })));
      }
    } finally {
      runningQueryIds.current.delete(runKey);
    }
  };
  const createQuery = () => {
    const id = nextQueryId.current++;
    setQueryTabs(current => [...current, createQueryTab<DatabaseQueryResult>(id)]);
    setActiveQueryId(id);
    setSelectionActive(false);
    setPane("query");
  };
  const closeQuery = (id: number) => {
    const tab = queryTabs.find(item => item.id === id);
    if (!tab || tab.running) return;
    if (queryTabNeedsCloseConfirmation(tab) && !window.confirm(`「${tab.name}」包含未保存的 SQL 草稿，关闭后将丢失。确定关闭？`)) return;
    const next = removeQueryTab(queryTabs, id, nextQueryId.current++);
    setQueryTabs(next.tabs);
    if (activeQueryId === id) setActiveQueryId(next.activeId);
  };
  const executeSelection = (editor: HTMLTextAreaElement) => sqlToExecute(editor.value, editor.selectionStart, editor.selectionEnd);
  const formatActiveSql = () => {
    const editor = sqlEditorRef.current;
    const tab = queryTabs.find(item => item.id === activeQueryId);
    if (!editor || !tab) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const hasSelection = start !== end;
    const source = hasSelection ? tab.sql.slice(start, end) : tab.sql;
    const formatted = formatSqlText(source);
    if (!formatted) return;
    const nextSql = hasSelection ? `${tab.sql.slice(0, start)}${formatted}${tab.sql.slice(end)}` : formatted;
    setCompletion(null);
    setQueryTabs(current => replaceQueryTab(current, activeQueryId, { sql: nextSql }));
    setFormatFeedback(hasSelection ? "已格式化当前选区" : "已格式化当前 SQL");
    requestAnimationFrame(() => {
      if (!sqlEditorRef.current) return;
      sqlEditorRef.current.focus();
      if (hasSelection) sqlEditorRef.current.setSelectionRange(start, start + formatted.length);
      else sqlEditorRef.current.setSelectionRange(nextSql.length, nextSql.length);
    });
  };
  const applyBuilderSql = (sql: string) => {
    if (activeQuery?.running) return;
    setCompletion(null);
    setFormatFeedback("已由查询构造器生成 SQL");
    setCopyFeedback(null);
    setExportFeedback(null);
    setQueryTabs(current => replaceQueryTab(current, activeQueryId, { sql }));
    setPane("query");
    setBuilderOpen(false);
    requestAnimationFrame(() => sqlEditorRef.current?.focus());
  };
  const selectResultSet = (index: number) => {
    if (!activeQuery?.result || index === activeSetIndex || index < 0 || index >= activeSets.length) return;
    setCopyFeedback(null); setExportFeedback(null); setFormatFeedback(""); setCompletion(null);
    setQueryTabs(current => replaceQueryTab(current, activeQueryId, { resultSetIndex: index, resultFilter: "", resultSortColumn: null, resultSortDirection: "asc", resultPage: 1 }));
  };
  const copyCurrentResultView = async () => {
    const tab = queryTabs.find(item => item.id === activeQueryId);
    if (!tab?.result) return;
    const set = resultSetAt(tab.result, tab.resultSetIndex ?? 0);
    if (!set.columns.length || copyingQueryId === tab.id) return;
    const rows = viewResultRows(set.rows, tab.resultFilter, tab.resultSortColumn, tab.resultSortDirection);
    setCopyingQueryId(tab.id);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("当前环境不支持写入系统剪贴板。");
      await navigator.clipboard.writeText(resultViewToTsv(set.columns, rows));
      setCopyFeedback({ queryId: tab.id, text: `已复制 ${rows.length} 行` });
    } catch (e) {
      setCopyFeedback(null);
      toast(`复制结果失败：${errText(e)}`, "err");
    } finally {
      setCopyingQueryId(current => current === tab.id ? null : current);
    }
  };
  const beginTransaction = async () => {
    if (transactionBusy) return;
    setTransactionBusy(true);
    try {
      await databaseTransactionBegin(sourceId);
      setTransactionActive(true);
      setTransactionFeedback("事务已开始 · 未提交");
    } catch (e) {
      setTransactionFeedback("");
      toast(`开始事务失败：${errText(e)}`, "err");
    } finally { setTransactionBusy(false); }
  };
  const commitTransaction = async () => {
    if (transactionBusy) return;
    setTransactionBusy(true);
    try {
      await databaseTransactionCommit(sourceId);
      setTransactionActive(false);
      setTransactionFeedback("事务已提交");
    } catch (e) {
      toast(`提交事务失败：${errText(e)}`, "err");
    } finally { setTransactionBusy(false); }
  };
  const rollbackTransaction = async () => {
    if (transactionBusy) return;
    setTransactionBusy(true);
    try {
      await databaseTransactionRollback(sourceId);
      setTransactionActive(false);
      setTransactionFeedback("事务已回滚");
    } catch (e) {
      toast(`回滚事务失败：${errText(e)}`, "err");
    } finally { setTransactionBusy(false); }
  };  const exportCurrentResultView = () => {
    const tab = queryTabs.find(item => item.id === activeQueryId);
    if (!tab?.result) return;
    const set = resultSetAt(tab.result, tab.resultSetIndex ?? 0);
    if (!set.columns.length) return;
    const rows = viewResultRows(set.rows, tab.resultFilter, tab.resultSortColumn, tab.resultSortDirection);
    try {
      const csv = resultViewToCsv(set.columns, rows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = csvDownloadName(Date.now());
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setExportFeedback({ queryId: tab.id, text: `已导出 ${rows.length} 行` });
    } catch (e) {
      setExportFeedback(null);
      toast(`导出 CSV 失败：${errText(e)}`, "err");
    }
  };  const fillFromHistory = (entry: QueryHistoryEntry) => {
    const tab = queryTabs.find(item => item.id === activeQueryId);
    if (!tab || tab.running) return;
    setFormatFeedback("");
    setCopyFeedback(null);
    setExportFeedback(null);
    setCompletion(null);
    setQueryTabs(current => replaceQueryTab(current, activeQueryId, { sql: entry.sql }));
    requestAnimationFrame(() => sqlEditorRef.current?.focus());
  };
  const updateCompletion = (editor: HTMLTextAreaElement) => {
    const found = completionToken(editor.value, editor.selectionStart);
    if (!found) { setCompletion(null); return; }
    const items = completionCandidates(found.token, tables.map(table => table.name), columns.map(column => column.name));
    if (!items.length) { setCompletion(null); return; }
    setCompletion({ start: found.start, caret: editor.selectionStart, top: editor.offsetTop + editor.offsetHeight + 4, left: editor.offsetLeft, items, index: 0 });
  };
  const acceptCompletionAt = (index?: number) => {
    if (!completion) return;
    const candidate = completion.items[index ?? completion.index];
    const tab = queryTabs.find(item => item.id === activeQueryId);
    if (!candidate || !tab) return;
    const next = acceptCompletion(tab.sql, completion.start, completion.caret, candidate);
    setCompletion(null);
    setFormatFeedback("");
    setQueryTabs(current => replaceQueryTab(current, activeQueryId, { sql: next.sql }));
    requestAnimationFrame(() => {
      sqlEditorRef.current?.focus();
      sqlEditorRef.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const openTable = (table: DatabaseTable, options?: { page?: number; size?: number }) => {
    if (!source) return;
    const requestId = ++tableRequestId.current;
    const page = Math.max(0, options?.page ?? previewPage);
    const size = options?.size ?? pageSize;
    setSelected(table); setPane("data"); setLoading(true); setError(""); setResult(null); setColumns([]); setPrimaryKeys([]); setEditingCell(null); setEditingValue(""); setPendingEdits([]); setDeletingRow(null); setPreviewExportText(""); setNewRows([]); setPreviewPage(page); setPageSize(size); setHasMore(false);
    const isCurrentTableRequest = () => isCurrentSourceRequest(requestId, sourceId, tableRequestId.current, sourceIdRef.current);
    void Promise.all([
      databaseTablePage(sourceId, table.schema, table.name, size, page * size),
      databaseTableColumns(sourceId, table.schema, table.name),
      databaseTablePrimaryKeys(sourceId, table.schema, table.name).catch(() => [] as string[]),
    ])
      .then(([pageData, details, keys]) => {
        if (!isCurrentTableRequest()) return;
        setResult({ columns: pageData.columns, rows: pageData.rows, truncated: false });
        setHasMore(pageData.hasMore);
        setColumns(details); setPrimaryKeys(keys);
      })
      .catch(e => { if (isCurrentTableRequest()) setError(errText(e)); })
      .finally(() => { if (isCurrentTableRequest()) setLoading(false); });
  };
  const changePreviewPage = (next: number) => {
    if (!selected || loading || next < 0) return;
    openTable(selected, { page: next });
  };
  const changePreviewPageSize = (size: number) => {
    if (!selected || loading) return;
    openTable(selected, { page: 0, size });
  };
  const addNewRow = () => {
    if (!result?.columns.length || savingEdits) return;
    setPreviewExportText("");
    setNewRows(current => [...current, result.columns.map(() => "")]);
  };
  const updateNewRowCell = (rowIndex: number, colIndex: number, value: string) => {
    setNewRows(current => current.map((row, index) => index === rowIndex ? row.map((cell, col) => col === colIndex ? value : cell) : row));
  };
  const removeNewRow = (rowIndex: number) => {
    setPreviewExportText("");
    setNewRows(current => current.filter((_, index) => index !== rowIndex));
  };
  const startEditCell = (row: number, col: number) => {
    if (!result || savingEdits) return;
    setPreviewExportText("");
    const columnName = result.columns[col];
    if (!columnName || primaryKeys.includes(columnName)) return;
    const original = result.rows[row]?.[col];
    if (original === undefined) return;
    const draft = pendingEdits.find(item => item.row === row && item.col === col);
    setEditingCell({ row, col });
    setEditingValue(draft ? draft.value ?? "" : original ?? "");
  };
  const commitEditCell = () => {
    if (!editingCell || !result) return;
    const original = result.rows[editingCell.row]?.[editingCell.col] ?? null;
    const unchanged = original === null ? editingValue === "" : editingValue === original;
    if (!unchanged) {
      setPendingEdits(current => [...current.filter(item => !(item.row === editingCell.row && item.col === editingCell.col)), { row: editingCell.row, col: editingCell.col, value: editingValue }]);
    }
    setPreviewExportText("");
    setEditingCell(null);
    setEditingValue("");
  };
  const cancelEditCell = () => { setEditingCell(null); setEditingValue(""); };
  const setNullEditCell = () => {
    if (!editingCell) return;
    setPreviewExportText("");
    setPendingEdits(current => [...current.filter(item => !(item.row === editingCell.row && item.col === editingCell.col)), { row: editingCell.row, col: editingCell.col, value: null }]);
    setEditingCell(null);
    setEditingValue("");
  };
  const savePendingEdits = async () => {
    if (!selected || !result || savingEdits || (!pendingEdits.length && !newRows.length)) return;
    const ownerSourceId = sourceId;
    const table = selected;
    const originalResult = result;
    const keys = primaryKeys;
    const editsSnapshot = [...pendingEdits];
    const insertColumns = [...originalResult.columns];
    const insertSnapshot = newRows.map(row => row.map(cell => (cell === "" ? null : cell)));
    setSavingEdits(true);
    setEditingCell(null);
    let inserted = 0;
    try {
      if (insertSnapshot.length) {
        inserted = await databaseInsertRows(ownerSourceId, table.schema, table.name, insertColumns, insertSnapshot);
        if (sourceIdRef.current !== ownerSourceId) return;
      }
      if (editsSnapshot.length) {
        const edits: DatabaseRowEdit[] = editsSnapshot.map(edit => {
          const keyValues: string[] = [];
          for (const name of keys) {
            const index = originalResult.columns.indexOf(name);
            const value = index >= 0 ? originalResult.rows[edit.row]?.[index] : null;
            if (value === null || value === undefined) throw new Error("主键值为空，无法定位行");
            keyValues.push(value);
          }
          const column = originalResult.columns[edit.col];
          if (!column) throw new Error("列序号无效");
          return { keyColumns: keys, keyValues, setColumn: column, setValue: edit.value };
        });
        await databaseApplyRowEdits(ownerSourceId, table.schema, table.name, edits);
        if (sourceIdRef.current !== ownerSourceId) return;
      }
      toast(`已保存更改${inserted ? `：新增 ${inserted} 行` : ""}${editsSnapshot.length ? `${inserted ? "、" : "："}更新 ${editsSnapshot.length} 项` : ""}`);
    } catch (e) {
      toast(`保存更改失败：${errText(e)}${inserted ? `（已新增 ${inserted} 行）` : ""}`, "err");
    } finally {
      setSavingEdits(false);
      if (sourceIdRef.current === ownerSourceId) openTable(table, { page: 0 });
    }
  };
  const exportTablePreviewCsv = () => {
    if (!result || !result.columns.length) return;
    try {
      const csv = resultViewToCsv(result.columns, result.rows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = csvDownloadName(Date.now(), "table-preview");
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setPreviewExportText(`已导出 ${result.rows.length} 行`);
    } catch (e) {
      setPreviewExportText("");
      toast(`导出 CSV 失败：${errText(e)}`, "err");
    }
  };
  const confirmDeleteRow = async () => {
    if (deletingRow === null || !selected || !result || savingEdits) { setDeletingRow(null); return; }
    const targetRow = deletingRow;
    const ownerSourceId = sourceId;
    const table = selected;
    const original = result;
    setDeletingRow(null);
    const keyValues: string[] = [];
    for (const name of primaryKeys) {
      const columnIndex = original.columns.indexOf(name);
      const value = columnIndex >= 0 ? original.rows[targetRow]?.[columnIndex] : null;
      if (value === null || value === undefined) { toast("主键值为空，无法定位要删除的行", "err"); return; }
      keyValues.push(value);
    }
    setSavingEdits(true);
    try {
      const affected = await databaseDeleteRow(ownerSourceId, table.schema, table.name, primaryKeys, keyValues);
      if (sourceIdRef.current !== ownerSourceId) return;
      if (affected === 0) throw new Error("未匹配主键（该行可能已被修改或删除）");
      toast("已删除 1 行");
    } catch (e) {
      toast(`删除失败：${errText(e)}`, "err");
    } finally {
      setSavingEdits(false);
      if (sourceIdRef.current === ownerSourceId) openTable(table);
    }
  };  const visibleTables = tables.filter(table => `${table.schema}.${table.name}`.toLowerCase().includes(filter.toLowerCase()));
  const hasPreviewTable = pane === "data" && !!selected && !loading && !error && !!result && result.columns.length > 0;
  const canEditPreview = hasPreviewTable && primaryKeys.length > 0;
  const canInsertRows = hasPreviewTable && !savingEdits;
  const pendingCount = pendingEdits.length + newRows.length;

    const activeViewRows = activeSet ? viewResultRows(activeSet.rows, activeQuery?.resultFilter ?? "", activeQuery?.resultSortColumn ?? null, activeQuery?.resultSortDirection ?? "asc") : [];
  const activePageCount = resultPageCount(activeViewRows.length);
  const activePage = clampResultPage(activeQuery?.resultPage ?? 1, activeViewRows.length);
if (!source) return <div className="db-workbench-state">{error || "正在打开数据源…"}</div>;
  return <div className="db-workbench">
    <aside className="db-object-sidebar">
      <div className="db-object-head"><button className="db-back" onClick={() => go({ page: "database" })} title="返回数据源列表"><Icon name="arrowLeft" size={14} /></button><span className={`db-kind-mark ${source.kind}`}><Icon name="database" size={15} /></span><span className="db-object-title"><b>{source.name}</b><small>{source.host}:{source.port}</small></span><button className="db-icon-button" title="刷新表列表" onClick={() => void loadTables(sourceId)}><Icon name="refresh" size={14} /></button></div>
      <div className="db-object-search"><Icon name="search" size={13} /><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="筛选表" /></div>
      <div className="db-tree-caption"><span>表与视图</span><span>{tables.length}</span></div>
      <div className="db-object-tree" aria-label="数据源中的表和视图">
        {loading && !tables.length ? <div className="db-tree-empty">正在加载…</div> : error && !tables.length ? <div className="db-tree-error">{error}<button className="btn sm" onClick={() => setConnectOpen(true)}>连接 / 重试</button></div> : visibleTables.length ? visibleTables.map(table => <button key={`${table.schema}.${table.name}`} className={`db-table-row ${selected?.name === table.name && selected?.schema === table.schema ? "selected" : ""}`} onClick={() => openTable(table)} title={`${table.schema ? `${table.schema}.` : ""}${table.name}`}><Icon name={table.kind.toLowerCase().includes("view") ? "eye" : "grid"} size={13} /><span>{table.name}</span><small>{table.schema}</small></button>) : <div className="db-tree-empty">{filter ? "无匹配对象" : "没有可见的表或视图"}</div>}
      </div>
      <div className="db-connection-state"><span className="db-status-dot" /> 当前数据源 · ODBC</div>
    </aside>
    <main className="db-main-workspace">
       <div className="db-workspace-bar"><div className="db-workspace-tabs"><button className={pane === "query" ? "active" : ""} onClick={() => setPane("query")}><Icon name="terminal" size={14} /> SQL 查询</button>{selected && <button className={pane === "data" ? "active" : ""} onClick={() => setPane("data")}><Icon name="grid" size={14} /> {selected.name}</button>}{selected && <button className={pane === "structure" ? "active" : ""} onClick={() => setPane("structure")}><Icon name="list" size={14} /> 表结构</button>}</div><div className="db-workspace-actions"><span className="db-kind-pill">{kindLabel(source.kind)}</span><button className="db-icon-button" title="重新读取表目录" onClick={() => void loadTables(sourceId)}><Icon name="refresh" size={14} /></button></div></div>
        <div className="db-sql-tab-strip" hidden={pane !== "query"} aria-label="SQL 查询标签">
         {queryTabs.map(tab => <div className="db-sql-tab-item" key={tab.id}>
              <button id={`db-sql-tab-${tab.id}`} className={`db-sql-tab ${tab.id === activeQueryId ? "active" : ""}`} type="button" aria-pressed={tab.id === activeQueryId} title={tab.name} onClick={() => { setActiveQueryId(tab.id); setSelectionActive(false); }}>
             <span className="db-sql-tab-name">{tab.name}</span>{queryTabDirty(tab) && <span className="db-sql-tab-dirty" title="未保存 SQL 草稿" aria-label="未保存 SQL 草稿" />}{tab.running && <span className="db-sql-tab-running">执行中</span>}
           </button>
           <button className="db-sql-tab-close" type="button" aria-label={`关闭 ${tab.name}`} title={tab.running ? "执行结束后才能关闭" : `关闭 ${tab.name}`} disabled={tab.running} onClick={() => closeQuery(tab.id)}>×</button>
         </div>)}
         <button className="db-sql-tab-add" type="button" aria-label="新建 SQL 标签" title="新建 SQL 标签" onClick={createQuery}>＋</button>
         <span className="db-sql-context">{source.name} · {source.database}</span>
       </div>
        <section className="db-query-pane" id="db-query-panel" aria-label="SQL 查询工作区" hidden={pane !== "query"}>
           <div className="db-query-toolbar"><span><Icon name="code" size={14} /> {activeQuery?.name ?? "查询编辑器"}</span><span className="db-query-run-state" role="status">{formatFeedback || (activeQuery?.running ? "当前标签正在执行；其它标签状态独立" : selectionActive ? "只执行当前选区；取消选区后执行全文" : "选中一段 SQL 可只执行该部分")}</span><span className="grow" /><span className="db-tx-controls">{transactionActive ? <><button className="btn primary sm" type="button" disabled={transactionBusy} onClick={() => void commitTransaction()}>{transactionBusy ? "处理中…" : "提交"}</button><button className="btn sm" type="button" disabled={transactionBusy} onClick={() => void rollbackTransaction()}>回滚</button></> : <button className="btn sm" type="button" disabled={transactionBusy} onClick={() => void beginTransaction()}>{transactionBusy ? "处理中…" : "开始事务"}</button>}</span><span className="db-tx-status" role="status" aria-live="polite">{transactionActive ? "事务进行中 · 未提交" : transactionFeedback}</span><button className="btn sm" type="button" title="可视化选择表、字段、过滤条件和排序生成 SELECT，写入当前标签" onClick={() => setBuilderOpen(true)}>查询构造器</button><button className="btn sm" type="button" onClick={() => setImportOpen(true)}>导入 CSV</button><button className="btn sm" type="button" aria-expanded={historyOpen} aria-controls="db-query-history" title="查询历史：仅本次会话" onClick={() => setHistoryOpen(open => !open)}>历史 ({history.length})</button><button className="btn sm" type="button" disabled={!activeQuery || activeQuery.running || !activeQuery.sql.trim()} title="格式化当前 SQL 或选区" onClick={formatActiveSql}>格式化</button><button className="btn primary sm" disabled={!activeQuery || activeQuery.running || !activeQuery.sql.trim()} title={selectionActive ? "执行选中的 SQL；无选区时执行全文" : "执行当前 SQL"} onClick={event => { const editor = event.currentTarget.closest(".db-query-pane")?.querySelector("textarea.db-sql-editor"); if (editor instanceof HTMLTextAreaElement) { const hasSelection = editor.selectionStart !== editor.selectionEnd; void run(executeSelection(editor) ?? "", hasSelection ? "selection" : "full"); } }}><Icon name="play" size={13} /> {activeQuery?.running ? "执行中…" : selectionActive ? "执行选中 SQL" : "执行"}</button></div>
{historyOpen && <section className="db-history-panel" id="db-query-history" aria-label="查询历史"><div className="db-history-head"><b>查询历史</b><span className="db-history-note">仅本次会话 · 不写入磁盘</span><span className="grow" /><button className="btn sm" type="button" onClick={() => setHistoryOpen(false)}>关闭</button></div>{history.length ? <div className="db-history-list">{orderedQueryHistory(history).map(item => <div className="db-history-item" key={item.id}><button className="btn sm" type="button" aria-label={item.favorite ? "取消收藏" : "收藏"} aria-pressed={item.favorite} onClick={() => setHistory(current => toggleQueryFavorite(current, item.id))}>{item.favorite ? "★" : "☆"}</button><code title={item.sql}>{item.sql}</code><small className={item.ok ? "" : "db-query-error-label"} title={item.error}>{new Date(item.at).toLocaleTimeString()} · {item.ok ? `成功 · ${item.rowCount ?? 0} 行` : "失败"}</small><button className="btn sm" type="button" disabled={activeQuery?.running} onClick={() => fillFromHistory(item)}>填入当前标签</button></div>)}</div> : <div className="db-history-empty">还没有查询历史。执行 SQL 后，最近 200 次执行会出现在这里。</div>}</section>}           <textarea ref={sqlEditorRef} className="db-sql-editor" spellCheck={false} aria-label={`${activeQuery?.name ?? "SQL"} 查询编辑器`} value={activeQuery?.sql ?? ""} onChange={event => { const value = event.target.value; setFormatFeedback(""); setQueryTabs(current => replaceQueryTab(current, activeQueryId, { sql: value })); updateCompletion(event.target); }} onSelect={event => { setSelectionActive(event.currentTarget.selectionStart !== event.currentTarget.selectionEnd); if (completion) updateCompletion(event.currentTarget); }} onBlur={() => window.setTimeout(() => setCompletion(null), 150)} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); const hasSelection = event.currentTarget.selectionStart !== event.currentTarget.selectionEnd; void run(executeSelection(event.currentTarget) ?? "", hasSelection ? "selection" : "full"); return; } if (!completion) return; if (event.key === "ArrowDown") { event.preventDefault(); setCompletion({ ...completion, index: (completion.index + 1) % completion.items.length }); return; } if (event.key === "ArrowUp") { event.preventDefault(); setCompletion({ ...completion, index: (completion.index + completion.items.length - 1) % completion.items.length }); return; } if (event.key === "Tab" || event.key === "Enter") { event.preventDefault(); acceptCompletionAt(); return; } if (event.key === "Escape") { event.preventDefault(); setCompletion(null); } }} />
          {completion && <div className="db-completion-panel" id="db-sql-completion" role="listbox" aria-label="SQL 补全建议" style={{ top: completion.top, left: completion.left }}>{completion.items.map((item, index) => <button key={item} type="button" role="option" aria-selected={index === completion.index} className={`db-completion-item${index === completion.index ? " active" : ""}`} onMouseDown={event => { event.preventDefault(); acceptCompletionAt(index); }} onMouseEnter={() => setCompletion(current => current ? { ...current, index } : current)}>{item}</button>)}<div className="db-completion-hint">↑↓ 选择 · Enter/Tab 接受 · Esc 关闭</div></div>}
         <div className="db-result-header"><b>结果</b>{activeSets.length > 1 && <span className="db-result-set-tabs" role="group" aria-label="结果集切换">{activeSets.map((_, index) => <button key={index} className={`btn sm${index === activeSetIndex ? " active" : ""}`} type="button" aria-pressed={index === activeSetIndex} onClick={() => selectResultSet(index)}>结果集 {index + 1}</button>)}</span>}{activeSet && <small>{activeSet.rows.length} 行{activeSet.truncated ? " · 已截断至 1,000 行" : ""}</small>}{activeQuery?.error && <small className="db-query-error-label">该标签执行失败</small>}<label className="db-result-filter"><Icon name="search" size={12} /><input aria-label="筛选当前已加载结果" placeholder="筛选当前已加载结果" disabled={!activeSet?.columns.length} value={activeQuery?.resultFilter ?? ""} onChange={event => { setCopyFeedback(null); setExportFeedback(null); setQueryTabs(current => replaceQueryTab(current, activeQueryId, { resultFilter: event.target.value, resultPage: 1 })); }} /></label>{activeSet && activeQuery && (activeQuery.resultFilter || activeQuery.resultSortColumn !== null) && <small className="db-result-view-meta">视图 {viewResultRows(activeSet.rows, activeQuery.resultFilter, activeQuery.resultSortColumn, activeQuery.resultSortDirection).length}/{activeSet.rows.length} 行 · 仅当前已加载数据</small>}{activeSet?.columns.length ? <span className="db-result-pager"><button className="btn sm" type="button" disabled={activePage <= 1} onClick={() => setQueryTabs(current => replaceQueryTab(current, activeQueryId, { resultPage: Math.max(1, activePage - 1) }))}>上一页</button><small role="status">第 {activePage}/{activePageCount} 页</small><button className="btn sm" type="button" disabled={activePage >= activePageCount} onClick={() => setQueryTabs(current => replaceQueryTab(current, activeQueryId, { resultPage: Math.min(activePageCount, activePage + 1) }))}>下一页</button></span> : null}<button className="btn sm db-copy-result" type="button" disabled={!activeSet?.columns.length || copyingQueryId === activeQuery?.id} onClick={() => void copyCurrentResultView()}>{copyingQueryId === activeQuery?.id ? "复制中…" : "复制当前视图"}</button>{copyFeedback && copyFeedback.queryId === activeQuery?.id && <small className="db-copy-result-status" role="status" aria-live="polite">{copyFeedback.text}</small>}<button className="btn sm db-export-result" type="button" disabled={!activeSet?.columns.length} onClick={exportCurrentResultView}>导出 CSV</button>{exportFeedback && exportFeedback.queryId === activeQuery?.id && <small className="db-copy-result-status" role="status" aria-live="polite">{exportFeedback.text}</small>}</div>
           <ResultGrid result={activeSet} error={activeQuery?.error ?? ""} sortColumn={activeQuery?.resultSortColumn ?? null} sortDirection={activeQuery?.resultSortDirection ?? "asc"} filterText={activeQuery?.resultFilter ?? ""} onSort={column => { setCopyFeedback(null); setExportFeedback(null); setQueryTabs(current => { const tab = current.find(item => item.id === activeQueryId); if (!tab) return current; const next = nextResultSort(tab.resultSortColumn, tab.resultSortDirection, column); return replaceQueryTab(current, activeQueryId, { resultSortColumn: next.column, resultSortDirection: next.direction, resultPage: 1 }); }); }} page={activePage} />
       </section>
      <section className="db-query-pane" hidden={pane !== "data"}>
        <div className="db-query-toolbar"><span><Icon name="grid" size={14} /> {selected ? `${selected.schema ? `${selected.schema}.` : ""}${selected.name}` : "表数据"}</span>{hasPreviewTable && <span className="db-edit-count" role="status">{pendingCount ? `待保存 ${pendingCount} 项` : "未修改"}</span>}<span className="grow" />{hasPreviewTable && <><button className="btn sm" type="button" disabled={!pendingCount || savingEdits} onClick={() => { setPendingEdits([]); setNewRows([]); setEditingCell(null); setEditingValue(""); }}>撤销更改</button><button className="btn primary sm" type="button" disabled={!pendingCount || savingEdits} onClick={() => void savePendingEdits()}>{savingEdits ? "保存中…" : `保存更改${pendingCount ? ` (${pendingCount})` : ""}`}</button>{canInsertRows && <button className="btn sm" type="button" disabled={!!editingCell} title="添加一行待新增数据，空单元格保存时写入 NULL" onClick={addNewRow}><Icon name="plus" size={12} /> 新增行</button>}</>}{result && result.columns.length > 0 && <button className="btn sm" type="button" onClick={exportTablePreviewCsv}>导出 CSV</button>}{previewExportText && <small role="status">{previewExportText}</small>}<button className="btn sm" disabled={loading || !selected} onClick={() => selected && openTable(selected)}><Icon name="refresh" size={13} /> 刷新</button></div>
        {hasPreviewTable && <div className="db-data-pager"><button className="btn sm" type="button" disabled={previewPage <= 0 || loading || savingEdits} onClick={() => changePreviewPage(previewPage - 1)}>上一页</button><small role="status">第 {previewPage + 1} 页</small><button className="btn sm" type="button" disabled={!hasMore || loading || savingEdits} onClick={() => changePreviewPage(previewPage + 1)}>下一页</button><label className="db-page-size">每页 <select className="input" value={pageSize} disabled={loading || savingEdits} onChange={event => changePreviewPageSize(Number(event.target.value))}>{[50, 100, 200, 500].map(size => <option key={size} value={size}>{size} 行</option>)}</select></label><small>{loading ? "正在加载…" : `本页 ${result?.rows.length ?? 0} 行 · ${hasMore ? "还有下一页" : "已到末尾"}`}</small></div>}
        {newRows.length > 0 && result && <div className="db-new-rows" aria-label="待新增行"><div className="db-new-rows-head"><b>待新增 {newRows.length} 行</b><small>空单元格保存时写入 NULL；点击「保存更改」后才会写库。</small></div><div className="db-new-rows-scroll"><table className="db-result-table"><thead><tr>{result.columns.map((column, index) => <th key={index}>{column}</th>)}<th>操作</th></tr></thead><tbody>{newRows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, colIndex) => <td key={colIndex}><input className="db-cell-input" aria-label={`新增行 ${rowIndex + 1} ${result.columns[colIndex] ?? ""}`} placeholder="NULL" value={cell} disabled={savingEdits} onChange={event => updateNewRowCell(rowIndex, colIndex, event.target.value)} /></td>)}<td className="db-row-action"><button className="btn sm" type="button" disabled={savingEdits} onClick={() => removeNewRow(rowIndex)}>移除</button></td></tr>)}</tbody></table></div></div>}
        <ResultGrid result={result} error={error} editing={canEditPreview ? { primaryKeys, pending: pendingEdits, editingCell, editingValue, onStart: startEditCell, onChange: setEditingValue, onCommit: commitEditCell, onCancel: cancelEditCell, onSetNull: setNullEditCell, onDeleteRow: (rowIndex) => setDeletingRow(rowIndex), deleteDisabled: pendingEdits.length > 0 || newRows.length > 0 || savingEdits || !!editingCell } : undefined} />
      </section>
      <section className="db-query-pane" hidden={pane !== "structure"}>
        <div className="db-query-toolbar"><span><Icon name="list" size={14} /> {selected ? `${selected.schema ? `${selected.schema}.` : ""}${selected.name} · 字段` : "表结构"}</span><span className="grow" /></div>
        <StructureGrid columns={columns} primaryKeys={primaryKeys} error={error} />
      </section>
    </main>
    {deletingRow !== null && selected && <Confirm title="删除这一行？" message={`将从「${selected.name}」删除第 ${deletingRow + 1} 行（按主键定位）。此操作不可撤销。`} danger onCancel={() => setDeletingRow(null)} onOk={() => void confirmDeleteRow()} />}
    {connectOpen && <ConnectDialog source={source} busy={loading} onClose={() => setConnectOpen(false)} onConnect={async value => { setLoading(true); try { await databaseSourceConnect(source, value); setTransactionActive(false); setTransactionFeedback(""); setConnectOpen(false); await loadTables(sourceId); } catch (e) { setError(errText(e)); throw e; } finally { setLoading(false); } }} />}
    {importOpen && <CsvImportDialog sourceId={sourceId} tables={tables} defaultTable={selected} onClose={() => setImportOpen(false)} onImported={(table, count) => { toast(`已导入 ${count} 行到 ${table.schema ? `${table.schema}.` : ""}${table.name}`); if (selected && selected.schema === table.schema && selected.name === table.name) openTable(table, { page: 0 }); }} />}
    {builderOpen && <QueryBuilderDialog kind={source.kind} tables={tables} initialTable={selected} loadColumns={(schema, table) => databaseTableColumns(sourceId, schema, table)} busy={!!activeQuery?.running} onApply={applyBuilderSql} onClose={() => setBuilderOpen(false)} />}
  </div>;
}

function ResultGrid({ result, error, filterText = "", sortColumn = null, sortDirection = "asc", onSort, page, editing }: { result: DatabaseQueryResult | null; error: string; filterText?: string; sortColumn?: number | null; sortDirection?: "asc" | "desc"; onSort?: (column: number) => void; page?: number; editing?: ResultGridEditing }) {
  if (error) return <div className="db-result-error" role="alert">{error}</div>;
  if (!result) return <div className="db-result-empty"><Icon name="database" size={22} /><span>选择左侧表查看数据，或在 SQL 查询中输入语句。</span></div>;
  if (!result.columns.length) return <div className="db-result-empty"><Icon name="checkCircle" size={22} /><span>语句已执行，没有返回结果集。</span></div>;
  const rows = viewResultRows(result.rows, filterText, sortColumn, sortDirection);
  const visibleRows = page === undefined ? rows : pageResultRows(rows, page);
  const renderCell = (row: (string | null)[], rowIndex: number, col: number) => {
    const value = row[col];
    const columnName = result.columns[col];
    if (editing?.editingCell?.row === rowIndex && editing.editingCell.col === col) {
      return <td key={col} className="db-cell-editing"><input className="db-cell-input" autoFocus aria-label={`编辑 ${columnName}`} value={editing.editingValue} onChange={event => editing.onChange(event.target.value)} onBlur={editing.onCommit} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); editing.onCommit(); } else if (event.key === "Escape") { event.preventDefault(); editing.onCancel(); } }} /><button className="db-cell-null-btn" type="button" aria-label={`将 ${columnName} 设为 NULL`} onMouseDown={event => { event.preventDefault(); editing.onSetNull(); }}>置为 NULL</button></td>;
    }
    const pending = editing?.pending.find(item => item.row === rowIndex && item.col === col);
    const editable = !!editing && !editing.primaryKeys.includes(columnName);
    return <td key={col} className={pending ? "db-cell-pending" : undefined} onClick={editable ? () => editing.onStart(rowIndex, col) : undefined} title={editable ? "点击编辑单元格" : undefined}>{pending ? (pending.value === null ? <i>NULL</i> : pending.value) : value === null ? <i>NULL</i> : value}</td>;
  };
  return <div className="db-result-scroll"><table className="db-result-table"><thead><tr>{result.columns.map((column, index) => <th key={`${column}-${index}`}>{onSort ? <button type="button" className="db-result-sort" aria-label={`按 ${column} 排序${sortColumn === index ? `，当前${sortDirection === "asc" ? "升序" : "降序"}` : ""}`} onClick={() => onSort(index)}>{column}{sortColumn === index ? sortDirection === "asc" ? " ↑" : " ↓" : " ↕"}</button> : column}</th>)}{editing && <th>操作</th>}</tr></thead><tbody>{rows.length ? visibleRows.map((row, index) => <tr key={index}>{result.columns.map((_, col) => renderCell(row, index, col))}{editing && <td className="db-row-action">{editing.primaryKeys.length > 0 && editing.primaryKeys.every(name => { const keyColumn = result.columns.indexOf(name); return keyColumn >= 0 && row[keyColumn] !== null; }) ? <button className="btn sm db-row-delete" type="button" disabled={editing.deleteDisabled} title={editing.deleteDisabled ? "请先保存或撤销更改" : "删除该行"} onClick={() => editing.onDeleteRow(index)}>删除</button> : "—"}</td>}</tr>) : <tr><td className="db-result-no-match" colSpan={result.columns.length + (editing ? 1 : 0)}>没有匹配当前筛选条件的已加载行。</td></tr>}</tbody></table>{result.truncated && <div className="db-truncation-note">结果超过 1,000 行，当前仅显示前 1,000 行。</div>}</div>;
}

function StructureGrid({ columns, primaryKeys, error }: { columns: DatabaseColumn[]; primaryKeys: string[]; error: string }) {
  if (error) return <div className="db-result-error" role="alert">{error}</div>;
  if (!columns.length) return <div className="db-result-empty"><Icon name="list" size={22} /><span>该表没有可显示的字段信息。</span></div>;
  return <div className="db-result-scroll"><table className="db-result-table db-structure-table"><thead><tr><th>#</th><th>字段</th><th>主键</th><th>类型</th><th>可空</th><th>默认值</th></tr></thead><tbody>{columns.map(column => <tr key={`${column.position}-${column.name}`}><td>{column.position}</td><td><b>{column.name}</b></td><td>{primaryKeys.includes(column.name) ? <span className="db-pk-badge">PK {primaryKeys.indexOf(column.name) + 1}</span> : "—"}</td><td>{column.dataType}{column.size ? `(${column.size})` : ""}</td><td>{column.nullable ? "是" : "否"}</td><td>{column.defaultValue ?? <i>—</i>}</td></tr>)}</tbody></table></div>;
}
