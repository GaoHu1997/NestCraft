import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "@/api";
import type { McpScanGroup, McpServer, McpToolInfo } from "@/api";
import { useToast } from "@/components/ui";
import { MCP_NAME_RE } from "./shared";
import { emptyMcpForm, formFromMcp, parseMcpJson, parseArgs, parseEnv, type McpForm } from "./capabilityHelpers";
import "./cr085-abilities.css";
import "./cr164-abilities.css";
import { SettingsIcon } from "./SettingsDialog";
import { AbilityDrawer } from "./AbilityDrawer";
import { AbilityChromeContext } from "./abilityChrome";

/**
 * CR-164：能力管理 · MCP（双列结构化连接卡 + 内嵌右侧滑出配置/扫描抽屉）。
 * CR-059 F4/F5 → CR085 契约保持不变：
 * - 扫描导入只读其他 agent 的 MCP 配置；敏感 env 只按受管密钥存储、列表与错误不回显；
 * - 添加 MCP：类型 STDIO/HTTP、名称、命令、额外参数每行一项、环境变量每行 KEY=value；
 * - command 为独立可执行路径；args/env 使用可逆逐行编码，结构化导入不拼接后重拆；
 * - 启停开关只在卡片上，表单内不重复（CR-085 AC-03）。
 */

type McpDraft = Parameters<typeof api.mcpSave>[0];
const emptyForm = emptyMcpForm;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const isLoopbackUrl = (value: string) => {
  try { const url = new URL(value); return url.protocol === "https:" && LOOPBACK_HOSTS.has(url.hostname); } catch { return false; }
};
const MCP_AUTH_LABEL: Record<string, string> = {
  unauthenticated: "未授权", pending: "待回调", authenticated: "已授权",
  expired: "已过期", revoked: "已撤权", error: "授权失败",
};
const mcpAuthLabel = (status: string) => MCP_AUTH_LABEL[status] || "未知状态";

export const parseExtraArgs = parseArgs;
export const parseEnvLines = parseEnv;

export function buildDraft(form: McpForm): McpDraft | string {
  if (!MCP_NAME_RE.test(form.name.trim())) return "名称限字母、数字、下划线与中划线，长度 1–32";
  try {
    let command: string | undefined;
    let args: string[] = [];
    let env: Record<string, string> = {};
    if (form.transport === "stdio") {
      if (!form.commandLine.trim()) return "STDIO 需填写启动命令";
      command = form.commandLine;
      args = parseExtraArgs(form.argsText);
      env = parseEnvLines(form.envText);
    }
    if (form.transport === "http") {
      try {
        const url = new URL(form.url);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "HTTP 地址需有效且不含凭证";
      } catch { return "HTTP 地址不是有效 URL"; }
      if (form.authMode === "bearer" && !form.authToken.trim() && !form.id) return "静态令牌认证需要填写 Bearer 令牌";
      if (form.allowInsecureLocalTls && !isLoopbackUrl(form.url)) return "仅本机 loopback 的 HTTPS 地址可信任自签名证书";
    }
    return {
      id: form.id,
      name: form.name.trim(),
      transport: form.transport,
      command: form.transport === "stdio" ? command : undefined,
      args,
      env,
      url: form.transport === "http" ? form.url.trim() : undefined,
      enabled: form.enabled,
      authMode: form.transport === "http" ? form.authMode : "oauth",
      authToken: form.transport === "http" && form.authMode === "bearer" && form.authToken.trim() ? form.authToken.trim() : undefined,
      allowInsecureLocalTls: form.transport === "http" && form.allowInsecureLocalTls && isLoopbackUrl(form.url),
    };
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const formFromServer = formFromMcp;

export function SettingsMcp() {
  const toast = useToast();
  const chrome = useContext(AbilityChromeContext);
  const [list, setList] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [mode, setMode] = useState<"add" | "edit" | "scan" | null>(null);
  const [form, setForm] = useState<McpForm>(emptyForm());
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<McpServer | null>(null);
  const [scanGroups, setScanGroups] = useState<McpScanGroup[]>([]);
  const [scanSelected, setScanSelected] = useState<Record<string, boolean>>({});
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState("");
  const [legacyImport, setLegacyImport] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonMode, setJsonMode] = useState(false);
  const testing = useRef(new Set<string>());
  const [fileName, setFileName] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [imported, setImported] = useState<Record<string, McpForm>>({});
  const [importName, setImportName] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "stdio" | "http">("all");
  const [drawerHost, setDrawerHost] = useState<HTMLElement | null>(null);
  const lock = useRef(false);
  const authPoll = useRef<number | null>(null);
  const mounted = useRef(true);
  const fileRequest = useRef(0);

  useEffect(() => { setDrawerHost(document.getElementById("ability-drawer-root")); }, []);
  useEffect(() => () => {
    mounted.current = false;
    fileRequest.current++;
    if (authPoll.current !== null) window.clearTimeout(authPoll.current);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true); setError(false);
    try { setList(await api.mcpList()); } catch { setError(true); } finally { setLoading(false); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const notify = () => window.dispatchEvent(new CustomEvent("app:settings-changed", { detail: { keys: ["mcp"] } }));

  const resetDialogs = () => {
    setJsonText(""); setJsonMode(false);
    setFormError(""); setFileName(""); setImported({}); setImportName(""); setFileLoading(false);
    setScanGroups([]); setScanSelected({}); setScanError(""); setLegacyImport(false);
  };
  const open = (next: "add" | "edit" | "scan", server?: McpServer) => {
    fileRequest.current++;
    resetDialogs();
    setForm(server ? formFromServer(server) : emptyForm());
    setMode(next);
    if (next === "scan") void loadScan();
  };
  const close = () => { fileRequest.current++; setMode(null); resetDialogs(); setForm(emptyForm()); };
  const update = (patch: Partial<McpForm>) => { setForm(previous => { const next = { ...previous, ...patch }; if (importName) setImported(p => ({ ...p, [importName]: next })); return next; }); setFormError(""); };

  const loadScan = async () => {
    setScanLoading(true); setScanError("");
    try { setScanGroups(await api.mcpScanSources()); }
    catch (e) { setScanError(String(e)); }
    finally { setScanLoading(false); }
  };

  const importScanned = async () => {
    if (lock.current) return;
    const picks = scanGroups.flatMap(group => group.items
      .filter(item => !item.imported && !item.error && scanSelected[`${item.agent}:${item.name}`])
      .map(item => ({ agent: item.agent, name: item.name })));
    if (!picks.length) return setScanError("请先勾选要导入的服务器");
    lock.current = true; setBusy(true); setScanError("");
    let ok = 0; const failures: string[] = [];
    try {
      for (const pick of picks) {
        try { await api.mcpImportSource(pick.agent, pick.name); ok += 1; }
        catch (e) { failures.push(`${pick.name}：${String(e).replace(/^Error:\s*/, "")}`); }
      }
      if (ok) { toast(`已导入 ${ok} 个 MCP 服务器${failures.length ? `，${failures.length} 个失败` : ""}`); notify(); await refresh(); }
      if (failures.length) setScanError(failures.join("；"));
      if (ok && !failures.length) close();
      else await loadScan();
    } finally { lock.current = false; setBusy(false); }
  };

  /** JSON 文件导入保留为扫描弹层内的次级入口（既有逻辑）。 */
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    const request = ++fileRequest.current;
    setFileLoading(true); setFormError("");
    try {
      if (!/\.json$/i.test(file.name) || file.size > 2 * 1024 * 1024) throw new Error("invalid file");
      const text = await file.text();
      setJsonText(text);
      const forms = parseMcpJson(text);
      const names = Object.keys(forms);
      if (!names.length || names.length > 100) throw new Error("invalid server count");
      if (request !== fileRequest.current) return;
      setImported(forms); setImportName(names[0]); setForm(forms[names[0]]); setFileName(file.name);
      setMode("add");
      setJsonMode(true);
    } catch (e) {
      if (request === fileRequest.current) { setMode("add"); setJsonMode(true); setFormError(e instanceof Error && e.message !== "invalid file" ? e.message : "请选择2 MB内的JSON文件"); }
    } finally { if (request === fileRequest.current) setFileLoading(false); }
  };

  const verify = async (server: McpServer) => {
    if (testing.current.has(server.id)) return;
    testing.current.add(server.id); setTested(p => ({ ...p, [server.id]: "验证中…" }));
    try { const tools = await api.mcpDiscoverTools(server.id); setList(p => p.map(s => s.id === server.id ? { ...s, tools } : s)); setTested(p => ({ ...p, [server.id]: `已连接 · ${tools.length} 个工具` })); notify(); }
    catch { setTested(p => ({ ...p, [server.id]: "连接失败" })); }
    finally { testing.current.delete(server.id); }
  };

  const save = async (_test: boolean) => {
    if (lock.current || fileLoading) return;
    const built = buildDraft(form);
    if (typeof built === "string") return setFormError(built);
    if (list.some(server => server.name === built.name && server.id !== form.id)) return setFormError("同名 MCP 服务器已存在");
    lock.current = true; setBusy(true); setFormError("");
    try {
      const id = await api.mcpSave(built);
      setForm(previous => ({ ...previous, id }));
      setTested(previous => { const next = { ...previous }; delete next[id]; return next; });
      notify(); await refresh();
      close(); toast("MCP 配置已保存");
    } catch (e) {
      setFormError(`MCP 保存失败，表单已保留：${String(e).replace(/^Error:\s*/, "")}`);
    } finally { lock.current = false; setBusy(false); }
  };

  const pollAuth = async (serverId: string, rounds = 0): Promise<void> => {
    if (!mounted.current) return;
    if (rounds >= 300) { setList(previous => previous.map(x => x.id === serverId ? { ...x, authStatus: "expired" } : x)); return; }
    const status = await api.mcpAuthStatus(serverId);
    if (!mounted.current) return;
    setList(previous => previous.map(x => x.id === serverId ? { ...x, authStatus: status } : x));
    if (status === "pending") {
      await new Promise<void>(resolve => { authPoll.current = window.setTimeout(resolve, 1000); });
      if (!mounted.current) return;
      return pollAuth(serverId, rounds + 1);
    }
    await refresh();
  };
  const authorize = async (server: McpServer) => {
    if (lock.current || server.transport !== "http") return;
    lock.current = true; setBusy(true);
    try {
      const result = await api.mcpAuthStart(server.id);
      setList(previous => previous.map(x => x.id === server.id ? { ...x, authStatus: "pending" } : x));
      toast(`已打开授权页面（${result.authorizationUrl ? "系统浏览器" : "外部浏览器"}），请完成授权`, "info");
      await pollAuth(server.id);
    } catch (error) {
      toast(String(error).replace(/^Error:\s*/, "") || "MCP 授权启动失败", "err");
      await refresh();
    } finally { lock.current = false; setBusy(false); }
  };
  const revoke = async (server: McpServer) => {
    if (lock.current || server.transport !== "http") return;
    lock.current = true; setBusy(true);
    try { await api.mcpAuthLogout(server.id); await refresh(); toast("MCP 授权已撤销"); }
    catch (error) { toast(String(error).replace(/^Error:\s*/, "") || "MCP 撤销失败", "err"); }
    finally { lock.current = false; setBusy(false); }
  };
  const toggle = async (server: McpServer, enabled: boolean) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await api.mcpSetEnabled(server.id, enabled); setList(previous => previous.map(x => x.id === server.id ? { ...x, enabled } : x)); notify(); }
    catch { toast("MCP 启停配置保存失败", "err"); } finally { lock.current = false; setBusy(false); }
  };
  const remove = async () => {
    if (!deleteTarget || lock.current) return;
    lock.current = true; setBusy(true);
    try { await api.mcpDelete(deleteTarget.id); setList(previous => previous.filter(x => x.id !== deleteTarget.id)); setDeleteTarget(null); notify(); toast("MCP 已删除"); }
    catch { toast("MCP 删除失败", "err"); } finally { lock.current = false; setBusy(false); }
  };

  useEffect(() => { chrome?.setCount("mcp", String(list.length)); }, [chrome, list.length]);
  useEffect(() => {
    chrome?.setActions("mcp", <>
      <button className="btn sm" type="button" disabled={busy || loading || error} onClick={() => open("scan")}>
        <SettingsIcon name="search" />扫描导入
      </button>
      <button className="btn sm" type="button" disabled={busy} onClick={() => { open("add"); setJsonMode(true); }}>
        <SettingsIcon name="code" />JSON 导入
      </button>
      <button className="btn sm primary" type="button" disabled={busy || loading || error} onClick={() => open("add")}>
        <SettingsIcon name="plus" />添加 MCP
      </button>
    </>);
  }, [chrome, busy, loading, error]);
  useEffect(() => {
    chrome?.setTools("mcp", <>
      <div className="seg-group" role="group" aria-label="传输协议筛选">
        {(["all", "stdio", "http"] as const).map(f => <button key={f} type="button" className={`seg-btn${filter === f ? " active" : ""}`} onClick={() => setFilter(f)}>{f === "all" ? "全部" : f.toUpperCase()}</button>)}
      </div>
      <div className="cap-search-wrap">
        <SettingsIcon name="search" />
        <input className="cap-search" type="search" aria-label="搜索 MCP" placeholder="搜索服务器名、命令或地址…" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
    </>);
  }, [chrome, filter, query]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => list.filter(server => {
    if (filter !== "all" && server.transport !== filter) return false;
    if (!q) return true;
    const endpoint = server.transport === "http" ? (server.url || "") : [server.command || "", ...server.args].join(" ");
    return (server.name + " " + endpoint).toLowerCase().includes(q);
  }), [list, filter, q]);

  const selectable = scanGroups.reduce((total, group) => total + group.items.filter(item => !item.imported && !item.error).length, 0);
  const scanPicked = scanGroups.flatMap(g => g.items).filter(item => !item.imported && !item.error && scanSelected[`${item.agent}:${item.name}`]).length;

  const drawer = mode && drawerHost ? createPortal((<>
    {(mode === "add" || mode === "edit") && <AbilityDrawer crumb="能力管理 / MCP" title={mode === "edit" ? "编辑 MCP" : "添加 MCP 服务器"} busy={busy} onClose={close}
      footer={<>
        <span className="drawer-foot-note">仅保存配置；连接测试与启停在卡片上进行</span>
        <button className="btn sm" type="button" disabled={busy || fileLoading} onClick={close}>取消</button>
        <button className="btn sm primary" type="button" disabled={busy || fileLoading} onClick={() => void save(false)}>{busy ? "保存中…" : "保存"}</button>
      </>}>
      <div className="mode-switch-bar" role="tablist">
        <button className={`mode-switch-btn${!jsonMode ? " active" : ""}`} type="button" onClick={() => setJsonMode(false)}>表单配置</button>
        <button className={`mode-switch-btn${jsonMode ? " active" : ""}`} type="button" onClick={() => setJsonMode(true)}>JSON 导入 / 粘贴</button>
      </div>
      {jsonMode && <div className="cap-field">
        <label htmlFor="mcp-json-input">粘贴标准 mcpServers 或单对象 JSON <span className="field-hint">解析后回填表单确认</span></label>
        <textarea className="cap-textarea mono" id="mcp-json-input" aria-label="MCP JSON 配置" rows={8} value={jsonText} onChange={e => setJsonText(e.target.value)} />
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button className="btn sm" type="button" onClick={() => { try { const forms = parseMcpJson(jsonText); const first = Object.keys(forms)[0]; setImported(forms); setImportName(first); setForm(forms[first]); setFormError(""); } catch (e) { setFormError(e instanceof Error ? e.message : "配置解析失败"); } }}>解析并预览</button>
        </div>
      </div>}
      {Object.keys(imported).length > 1 && <div className="cap-field">
        <label htmlFor="mcp-import-pick">选择要导入的服务器</label>
        <select className="cap-select" id="mcp-import-pick" aria-label="选择导入 MCP" value={importName}
          onChange={e => { setImported(p => ({ ...p, [importName]: form })); setImportName(e.target.value); setForm(imported[e.target.value]); }}>
          {Object.keys(imported).map(serverName => <option key={serverName}>{serverName}</option>)}
        </select>
      </div>}
      <div className="cap-field"><label>传输协议</label>
        <div className="transport-cards">
          <button className={`transport-opt${form.transport === "stdio" ? " active" : ""}`} type="button" onClick={() => update({ transport: "stdio" })}><b>STDIO</b><span>本地可执行命令与子进程管道</span></button>
          <button className={`transport-opt${form.transport === "http" ? " active" : ""}`} type="button" onClick={() => update({ transport: "http" })}><b>HTTP</b><span>远程或本机 Streamable HTTP 端点</span></button>
        </div>
      </div>
      <div className="cap-field"><label htmlFor="mcp-name">名称 <span className="field-hint">字母、数字、下划线或中划线（1–32）</span></label>
        <input className="cap-input mono" id="mcp-name" aria-label="MCP 名称" placeholder="例如 workspace-files" value={form.name} onChange={e => update({ name: e.target.value })} />
      </div>
      {form.transport === "stdio" ? <>
        <div className="cap-field"><label htmlFor="mcp-cmd">启动命令</label>
          <input className="cap-input mono" id="mcp-cmd" aria-label="MCP 命令" placeholder="npx" value={form.commandLine} onChange={e => update({ commandLine: e.target.value })} /></div>
        <div className="cap-field"><label htmlFor="mcp-args">额外参数 <span className="field-hint">每行一项，原样保留空格</span></label>
          <textarea className="cap-textarea mono" id="mcp-args" aria-label="MCP 额外参数" rows={3} placeholder={"-y\n@modelcontextprotocol/server-filesystem"} value={form.argsText} onChange={e => update({ argsText: e.target.value })} /></div>
        <div className="cap-field"><label htmlFor="mcp-env">环境变量 <span className="field-hint">每行一项 KEY=value</span></label>
          <textarea className="cap-textarea mono" id="mcp-env" aria-label="MCP 环境变量" rows={3} placeholder={"API_KEY=your-key-here\nDEBUG=true"} value={form.envText} onChange={e => update({ envText: e.target.value })} /></div>
      </> : <>
        <div className="cap-field"><label htmlFor="mcp-url">服务 URL</label>
          <input className="cap-input mono" id="mcp-url" type="url" autoComplete="off" aria-label="MCP HTTP 地址" placeholder="https://example.com/mcp" value={form.url} onChange={e => update({ url: e.target.value })} /></div>
        <div className="cap-field"><label htmlFor="mcp-auth">认证方式</label>
          <select className="cap-select" id="mcp-auth" aria-label="MCP 认证方式" value={form.authMode} onChange={e => update({ authMode: e.target.value as McpForm["authMode"] })}>
            <option value="oauth">OAuth（由 NestCraft 管理授权）</option>
            <option value="bearer">静态令牌</option>
            <option value="none">无认证</option>
          </select></div>
        {form.authMode === "bearer" && <div className="cap-field"><label htmlFor="mcp-token">Bearer 令牌</label>
          <input className="cap-input mono" id="mcp-token" type="password" autoComplete="new-password" aria-label="MCP Bearer 令牌"
            placeholder={form.id ? "留空保留原令牌" : "粘贴服务提供的令牌"} value={form.authToken} onChange={e => update({ authToken: e.target.value })} /></div>}
        {isLoopbackUrl(form.url) && <div className="loopback-row">
          <span>信任本机 loopback 自签名 HTTPS 证书</span>
          <button className="cap-switch" type="button" role="switch" aria-checked={form.allowInsecureLocalTls} aria-label="信任本机自签名证书" onClick={() => update({ allowInsecureLocalTls: !form.allowInsecureLocalTls })} />
        </div>}
      </>}
      {fileLoading && <p className="cap-caption">读取配置中…</p>}
      {formError && <p className="cap-form-err" role="alert">{formError}</p>}
    </AbilityDrawer>}

    {mode === "scan" && <AbilityDrawer crumb="能力管理 / MCP" title="扫描导入 MCP 服务器" busy={busy} onClose={close}
      footer={<>
        <span className="drawer-foot-note">已选 {scanPicked} 个服务器</span>
        <button className="btn sm" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="btn sm primary" type="button" disabled={busy || scanLoading} onClick={() => void importScanned()}>{busy ? "导入中…" : "导入所选"}</button>
      </>}>
      <span className="field-hint">扫描本机其他 Agent 的 MCP 配置并转为受管配置；敏感环境变量值仅写入密钥文件、界面不回显。</span>
      {scanLoading && <p className="cap-caption">正在扫描…</p>}
      {scanError && <p className="cap-form-err" role="alert">{scanError}</p>}
      {!scanLoading && scanGroups.map(group => <section className="scan-group" key={group.agent}>
        <div className="scan-group-h">
          <b>{group.agent}</b>
          <span className="scan-group-path mono" title={group.root}>{group.root}</span>
          {!group.exists && <span className="cap-pill muted">未找到配置</span>}
        </div>
        {group.exists && !group.items.length && <p className="cap-caption">该配置中没有 MCP 服务器</p>}
        {group.items.map(item => {
          const key = `${item.agent}:${item.name}`;
          const disabled = item.imported || !!item.error;
          return <label className={`scan-row${disabled ? " is-locked" : ""}`} key={key}>
            <input type="checkbox" checked={!!scanSelected[key]} disabled={disabled || busy} aria-label={`选择 MCP ${item.name}`}
              onChange={e => setScanSelected(previous => ({ ...previous, [key]: e.target.checked }))} />
            <span className="scan-row-main">
              <b>{item.name} <span className="cap-pill teal">{item.transport.toUpperCase()}</span></b>
              <span className="mono">{item.error || item.url || item.command || "未填地址"}</span>
              {!!item.envKeys.length && <span>环境变量 {item.envKeys.length} 个（值不回显）</span>}
            </span>
            {item.imported && <span className="cap-pill muted">已导入</span>}
            {item.error && <span className="cap-pill bad">不可用</span>}
          </label>;
        })}
      </section>)}
      {!scanLoading && !scanError && !selectable && <p className="cap-caption">没有可导入的 MCP 配置。</p>}
      {legacyImport ? <div className="cap-field"><label htmlFor="mcp-json-file">JSON 文件</label>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input className="cap-input" id="mcp-json-file" type="file" accept=".json,application/json" aria-label="选择 MCP 配置文件" disabled={fileLoading}
            onChange={e => { void readFile(e.target.files?.[0]); e.target.value = ""; }} />
          {fileName && <span className="cap-caption">{fileName}</span>}
        </div>
      </div> : <p className="cap-caption"><button type="button" className="link-btn" onClick={() => setLegacyImport(true)}>从 JSON 文件导入…</button></p>}
      {formError && <p className="cap-form-err" role="alert">{formError}</p>}
    </AbilityDrawer>}
  </>), drawerHost) : null;

  return <>
    {loading && <p className="cap-caption">加载 MCP 中…</p>}
    {error && <div className="cap-banner error" role="alert"><span className="cap-banner-main">MCP 列表读取失败。</span><button className="btn sm" onClick={() => void refresh()}>重试</button></div>}
    {!loading && !error && !list.length && <div className="cap-empty">
      <span className="cap-empty-ico"><SettingsIcon name="box" /></span>
      <b>尚无 MCP 服务器</b>
      <p>支持通过 STDIO 本地子进程或 HTTP 远程端点接入外部工具，也可直接从其他 Agent 配置扫描导入。</p>
      <div className="cap-empty-actions">
        <button className="btn sm" type="button" onClick={() => open("scan")}>扫描导入</button>
        <button className="btn sm primary" type="button" onClick={() => open("add")}>添加 MCP</button>
      </div>
    </div>}
    {!loading && !error && list.length > 0 && !filtered.length && <div className="cap-empty">
      <span className="cap-empty-ico"><SettingsIcon name="search" /></span>
      <b>没有匹配的 MCP 服务器</b>
      <p>调整协议筛选或清空搜索关键词后查看全部服务器。</p>
      <div className="cap-empty-actions"><button className="btn sm" type="button" onClick={() => { setQuery(""); setFilter("all"); }}>清除筛选</button></div>
    </div>}
    {!loading && !error && filtered.length > 0 && <div className="cap-grid">
      {filtered.map(server => {
        const endpoint = server.transport === "http" ? (server.url || "未填地址") : [server.command || "命令未知", ...server.args].join(" ");
        const vstate = tested[server.id];
        const verifying = vstate === "验证中…";
        const failed = vstate === "连接失败";
        const connected = vstate ? vstate.startsWith("已连接") : server.tools.length > 0;
        const vLabel = vstate || (server.tools.length ? `已连接 · ${server.tools.length} 个工具` : "未验证连接");
        const envCount = Object.keys(server.env || {}).length;
        const isDel = deleteTarget?.id === server.id;
        let authPill = null;
        if (server.transport === "http") {
          if (server.authMode === "none") authPill = <span className="cap-pill muted">无认证</span>;
          else if (server.authMode === "bearer") authPill = <span className="cap-pill blue">静态令牌 · {mcpAuthLabel(server.authStatus)}</span>;
          else {
            const aCls = server.authStatus === "authenticated" ? "ok" : server.authStatus === "pending" ? "blue" : server.authStatus === "expired" || server.authStatus === "error" ? "bad" : "warn";
            authPill = <span className={`cap-pill ${aCls}`}>OAuth · {mcpAuthLabel(server.authStatus)}</span>;
          }
        }
        return <article className={`mcp-card${server.enabled ? "" : " is-off"}`} key={server.id} data-mcp-id={server.id}>
          <div className="mcp-head">
            <span className={`tile-icon ${server.transport === "stdio" ? "teal" : "violet"}`}><SettingsIcon name={server.transport === "stdio" ? "terminal" : "globe"} /></span>
            <div className="mcp-title-wrap">
              <div className="mcp-title-row"><b title={server.name}>{server.name}</b><span className={`cap-pill ${server.transport === "stdio" ? "teal" : "violet"}`}>{server.transport.toUpperCase()}</span></div>
              <div className="mcp-sub-meta">{server.transport === "stdio" ? `本地子进程${envCount ? ` · ${envCount} 项环境变量` : ""}` : `远程 HTTP 端点${server.allowInsecureLocalTls ? " · 信任本机自签证书" : ""}`}</div>
            </div>
            <button className="cap-switch" type="button" role="switch" aria-checked={server.enabled} aria-label={`启用 MCP ${server.name}`}
              disabled={busy || verifying} onClick={() => void toggle(server, !server.enabled)} />
          </div>
          <div className="mcp-endpoint mono" title={endpoint}><span>{endpoint}</span></div>
          <div className="mcp-status-row">
            <span className={`cap-pill ${failed ? "bad" : verifying ? "blue" : connected ? "ok" : "muted"}`}><span className={`cap-status-dot ${failed ? "bad" : verifying ? "run" : connected ? "ok" : ""}`} />{vLabel}</span>
            {authPill}
            {!server.enabled && <span className="cap-pill muted">已停用</span>}
          </div>
          {isDel ? <div className="inline-confirm">
            <span>确定删除「{server.name}」及其配置？</span>
            <div style={{ display: "flex", gap: 6 }}>
              <button className="btn xs" type="button" disabled={busy} onClick={() => setDeleteTarget(null)}>取消</button>
              <button className="btn xs danger" type="button" disabled={busy} onClick={() => void remove()}>确认删除</button>
            </div>
          </div> : <div className="cap-card-foot">
            <div className="mcp-foot-left">
              <button className="btn xs cap-btn-xs" type="button" disabled={busy || verifying} onClick={() => void verify(server)}>
                {verifying ? "验证中…" : failed ? "重试连接" : "验证连接"}
              </button>
              {server.transport === "http" && server.authMode === "oauth" && <button className="btn xs cap-btn-xs" type="button" disabled={busy}
                onClick={() => server.authStatus === "authenticated" ? void revoke(server) : void authorize(server)}>
                {server.authStatus === "authenticated" ? "撤销授权" : server.authStatus === "pending" ? "等待回调" : "授权"}
              </button>}
            </div>
            <div className="mcp-foot-right">
              <button className="btn xs cap-btn-xs ghost" type="button" disabled={busy || verifying} onClick={() => open("edit", server)}>编辑</button>
              <button className="cap-icon-btn danger" type="button" disabled={busy} aria-label={`删除 MCP ${server.name}`} title="删除" onClick={() => setDeleteTarget(server)}><SettingsIcon name="trash" /></button>
            </div>
          </div>}
        </article>;
      })}
    </div>}
    {drawer}
  </>;
}
