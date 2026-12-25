import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { useToast } from "@/components/ui";
import { errMsg } from "./shared";
import { SettingsIcon } from "./SettingsDialog";
import { usePointerSort } from "./usePointerSort";
import { AbilityChromeContext } from "./abilityChrome";
import "./cr164-abilities.css";

type EngineMeta = { name: string; free: boolean; desc: string; code: string; publicTier?: boolean };
/** 引擎展示元数据；仅列后端真实支持的引擎，不展示未接入的占位引擎。 */
const ENGINE_META: Record<string, EngineMeta> = {
  bing: { name: "Bing", free: true, code: "B", desc: "默认引擎，中文语义与文档检索表现稳定；无需 API Key。" },
  ddg: { name: "DuckDuckGo", free: true, code: "D", desc: "免 Key 备用源；偶发反爬限流，失败时自动降级到下一启用引擎。" },
  tavily: { name: "Tavily", free: false, code: "T", desc: "AI 摘要与时间范围过滤友好；未配置 API Key 时测试与调用自动跳过。" },
  keenable: { name: "Keenable", free: false, publicTier: true, code: "K", desc: "AI 原生独立搜索索引；未配置 API Key 时走公共档（按 IP 限流），配置后额度更高。" },
};

type TestState = { state: "waiting" | "running" | "ok" | "fail" | "skip"; text: string; meta?: string };

const MARKETS: { id: string; label: string }[] = [
  { id: "zh-CN", label: "zh-CN · 中国大陆" },
  { id: "zh-TW", label: "zh-TW · 中国台湾" },
  { id: "en-US", label: "en-US · 美国" },
  { id: "ja-JP", label: "ja-JP · 日本" },
];

type SavedSnapshot = {
  engines: string[]; timeout: number; maxResults: number; cacheTtl: number;
  safeSearch: "off" | "moderate" | "strict"; market: string; webFetch: boolean;
  tavilyBase: string; hasTavilyKey: boolean;
  keenableBase: string; hasKeenableKey: boolean;
};

/** CR-164：能力管理 · 搜索（统一流水线引擎卡 + 就近内联测试结果 + 2×3 参数 + 折叠安全条 + 停靠底栏）。 */
export function SettingsSearch() {
  const toast = useToast();
  const chrome = useContext(AbilityChromeContext);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const [engines, setEngines] = useState<string[]>([]);
  const [allEngines, setAllEngines] = useState<string[]>([]);
  const [timeoutSec, setTimeoutSec] = useState(20);
  const [maxResults, setMaxResults] = useState(10);
  const [cacheTtl, setCacheTtl] = useState(5);
  const [safeSearch, setSafeSearch] = useState<"off" | "moderate" | "strict">("off");
  const [market, setMarket] = useState("zh-CN");
  const [webFetch, setWebFetch] = useState(true);
  const [tavilyBase, setTavilyBase] = useState("https://api.tavily.com");
  const [hasTavilyKey, setHasTavilyKey] = useState(false);
  const [tavilyKey, setTavilyKey] = useState("");
  const [keenableBase, setKeenableBase] = useState("https://api.keenable.ai");
  const [hasKeenableKey, setHasKeenableKey] = useState(false);
  const [keenableKey, setKeenableKey] = useState("");
  const [saved, setSaved] = useState<SavedSnapshot | null>(null);

  const [expanded, setExpanded] = useState<string | null>(null);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [testing, setTesting] = useState(false);
  const testBusy = useRef(false);
  const testRevision = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; testRevision.current++; }; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const c = await api.searchConfigGet();
      setEngines(c.engines ?? []);
      setAllEngines(c.allEngines ?? Object.keys(ENGINE_META));
      setTimeoutSec(c.timeout);
      setMaxResults(c.maxResults);
      setCacheTtl(c.cacheTtl);
      setSafeSearch(c.safeSearch ?? "off");
      setMarket(c.market ?? "zh-CN");
      setWebFetch(c.webFetch);
      setTavilyBase(c.tavilyBase || "https://api.tavily.com");
      setHasTavilyKey(Boolean(c.hasTavilyKey));
      setTavilyKey("");
      setKeenableBase(c.keenableBase || "https://api.keenable.ai");
      setHasKeenableKey(Boolean(c.hasKeenableKey));
      setKeenableKey("");
      setSaved({ engines: c.engines ?? [], timeout: c.timeout, maxResults: c.maxResults, cacheTtl: c.cacheTtl,
        safeSearch: c.safeSearch ?? "off", market: c.market ?? "zh-CN", webFetch: c.webFetch,
        tavilyBase: c.tavilyBase || "https://api.tavily.com", hasTavilyKey: Boolean(c.hasTavilyKey),
        keenableBase: c.keenableBase || "https://api.keenable.ai", hasKeenableKey: Boolean(c.hasKeenableKey) });
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const order = useMemo(() => {
    const enabled = engines.filter((e) => allEngines.includes(e) || ENGINE_META[e]);
    const disabled = allEngines.filter((e) => !enabled.includes(e));
    return [...enabled, ...disabled];
  }, [engines, allEngines]);

  const dirty = !!saved && (JSON.stringify(engines) !== JSON.stringify(saved.engines)
    || timeoutSec !== saved.timeout || maxResults !== saved.maxResults || cacheTtl !== saved.cacheTtl
    || safeSearch !== saved.safeSearch || market !== saved.market || webFetch !== saved.webFetch
    || tavilyBase !== saved.tavilyBase || Boolean(tavilyKey.trim())
    || keenableBase !== saved.keenableBase || Boolean(keenableKey.trim()));

  const toggle = (id: string) =>
    setEngines((prev) => (prev.includes(id) ? prev.filter((e) => e !== id) : [...prev, id]));

  const move = (id: string, dir: -1 | 1) =>
    setEngines((prev) => {
      const i = prev.indexOf(id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = prev.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  // 拖动排序：仅在启用引擎之间；把 source 移动到 target 前/后（与上下移共用 engines 顺序）。
  const sort = usePointerSort((group, source, target, after) => {
    if (group !== "engines" || source === target) return;
    setEngines((prev) => {
      if (!prev.includes(source) || !prev.includes(target)) return prev;
      const next = prev.filter((e) => e !== source);
      const t = next.indexOf(target);
      if (t < 0) return prev;
      next.splice(after ? t + 1 : t, 0, source);
      return next;
    });
  });

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.searchConfigSet({
        engines,
        tavilyBaseUrl: tavilyBase,
        tavilyKey: tavilyKey.trim() ? tavilyKey : undefined,
        keenableBaseUrl: keenableBase,
        keenableKey: keenableKey.trim() ? keenableKey : undefined,
        timeoutSec,
        maxResults,
        cacheTtlMin: cacheTtl,
        safeSearch,
        bingMarket: market,
        webFetchEnabled: webFetch,
      });
      setTavilyKey("");
      setKeenableKey("");
      toast("搜索配置已保存");
      await load();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setSaving(false);
    }
  };
  // 停靠底栏经 chrome 上下文按 [dirty, saving, testing] 重渲染；用 ref 取最新 save，避免 dirty 保持 true 期间继续编辑（如填写 Key）后点保存仍提交旧闭包状态（CR-194 验证发现）。
  const saveRef = useRef(save);
  saveRef.current = save;

  // 同步门禁防快速双击；固定本批引擎，后台最多两路，不阻塞窗口。
  const runTests = async (ids: string[]) => {
    if (testBusy.current || saving || !ids.length) return;
    testBusy.current = true;
    const revision = ++testRevision.current;
    setTesting(true);
    setTests(Object.fromEntries(ids.map(id => [id, { state: "waiting" as const, text: "等待中" }])));
    const current = () => alive.current && revision === testRevision.current;
    const update = (id: string, result: TestState) => { if (current()) setTests(prev => ({ ...prev, [id]: result })); };
    let cursor = 0;
    const worker = async () => {
      while (current() && cursor < ids.length) {
        const id = ids[cursor++];
        update(id, { state: "running", text: "测试中…" });
        try {
          const r = await api.searchEngineTest(id);
          update(id, r.ok ? { state: "ok", text: "成功", meta: `${r.count ?? 0} 条 · ${r.elapsedMs ?? 0}ms` }
            : r.failureClass === "auth" ? { state: "skip", text: `已跳过：${r.message}` }
            : { state: "fail", text: `失败（${r.failureClass ?? "unknown"}）`, meta: r.message });
        } catch (e) { update(id, { state: "fail", text: "测试失败", meta: errMsg(e) }); }
      }
    };
    try { await Promise.all([worker(), worker()]); }
    finally { testBusy.current = false; if (current()) setTesting(false); }
  };

  const resultIds = Object.keys(tests);
  const summary = testing ? "正在测试已保存配置，最多两个引擎同时进行…" : resultIds.length
    ? `${resultIds.length} 个引擎：${resultIds.filter(id => tests[id].state === "ok").length} 成功 · ${resultIds.filter(id => tests[id].state === "fail").length} 失败 · ${resultIds.filter(id => tests[id].state === "skip").length} 跳过`
    : "测试使用已保存配置 · 结果显示在对应引擎下方";

  useEffect(() => { chrome?.setCount("search", `${engines.length}/${allEngines.length || 3}`); }, [chrome, engines.length, allEngines.length]);
  useEffect(() => {
    chrome?.setActions("search", <button className="btn sm" type="button" disabled={engines.length === 0 || testing || saving} onClick={() => void runTests(engines.slice())}>
      <SettingsIcon name="play" />{testing ? "测试中…" : "测试全部引擎"}
    </button>);
  }, [chrome, engines, testing, saving]);
  useEffect(() => {
    const cls = testing ? "running" : resultIds.length ? (resultIds.some(id => tests[id].state === "fail") ? "warn" : "ok") : "";
    const dot = testing ? "run" : resultIds.length ? (resultIds.some(id => tests[id].state === "fail") ? "warn" : "ok") : "";
    chrome?.setTools("search", <span className={`cap-pill ${cls}`} role="status"><span className={`cap-status-dot ${dot}`} />{summary}</span>);
  }, [chrome, testing, summary]);
  useEffect(() => {
    chrome?.setFoot("search", <>
      <div className={`dock-status${dirty ? " dirty" : ""}`}>
        <span className={`cap-status-dot ${dirty ? "warn" : "ok"}`} />
        <span>{dirty ? "有未保存的搜索配置改动 · 测试仍使用已保存配置，不会自动保存草稿" : "改动点击保存后生效 · 测试使用已保存配置"}</span>
      </div>
      <div className="dock-actions">
        <button className="btn sm" type="button" disabled={saving || testing} onClick={() => { setTests({}); void load(); }}>还原</button>
        <button className="btn sm primary" type="button" disabled={saving || testing} onClick={() => void saveRef.current()}>{saving ? "保存中…" : "保存搜索配置"}</button>
      </div>
    </>);
  }, [chrome, dirty, saving, testing]);

  if (loading) return <p className="cap-caption">加载搜索配置中…</p>;
  if (error)
    return (
      <p className="cap-err" role="alert">
        {error}
        <button className="btn sm" onClick={() => void load()}>重试</button>
      </p>
    );

  return (
    <div className="search-stack">
      {/* 搜索引擎回退链 */}
      <section className="section-block" aria-labelledby="ss-engines-title">
        <div className="section-head">
          <div className="section-head-left">
            <h3 id="ss-engines-title">搜索引擎回退链</h3>
            <span className="cap-pill blue">{engines.length} / {order.length} 启用</span>
          </div>
          <span className="section-hint">按优先级从上到下依次尝试，失败自动降级至下一个启用引擎；支持拖拽或按钮调序</span>
        </div>
        <div className="eng-list">
          {order.map((id) => {
            const meta = ENGINE_META[id] ?? { name: id, free: false, desc: "", code: id.slice(0, 1).toUpperCase() };
            const enabled = engines.includes(id);
            const pos = engines.indexOf(id);
            const t = tests[id];
            const showCfg = !meta.free && expanded === id;
            const hasBelow = Boolean(t) || showCfg;
            const keyMissing = id === "tavily" && !hasTavilyKey;
            const publicTier = Boolean(meta.publicTier) && !hasKeenableKey && !keenableKey.trim();
            const statusCls = !enabled ? "muted" : keyMissing ? "warn" : publicTier ? "blue" : t?.state === "fail" ? "bad" : "ok";
            const statusText = !enabled ? "已停用" : keyMissing ? "未配置，将跳过" : publicTier ? "已启用 · 公共档" : t?.state === "fail" ? "上次测试失败" : "已启用";
            const isSource = sort.source?.group === "engines" && sort.source.id === id;
            const dropCls = sort.target?.group === "engines" && sort.target.id === id ? (sort.target.after ? " drop-after" : " drop-before") : "";
            return (
              <div key={id} className={"eng-wrap" + dropCls}>
                <div className={`eng-card${enabled ? "" : " is-off"}${hasBelow ? " has-below" : ""}${isSource ? " is-source" : ""}`}
                  data-sort-head={enabled ? "" : undefined} data-sort-group={enabled ? "engines" : undefined} data-sort-id={enabled ? id : undefined}>
                  <button className="eng-grip" type="button" disabled={!enabled} title={enabled ? "拖动调整优先级" : "启用后可排序"} aria-label={`拖动排序 ${meta.name}`} onPointerDown={(e) => sort.begin(e, "engines", id)}>
                    <SettingsIcon name="drag" />
                  </button>
                  <span className={`eng-rank${!enabled ? " off" : pos === 0 ? "" : " secondary"}`}>{enabled ? "#" + (pos + 1) : "—"}</span>
                  <span className={`eng-emblem ${id}`} aria-hidden="true">{meta.code}</span>
                  <div className="eng-main">
                    <div className="eng-title-row">
                      <b>{meta.name}</b>
                      <span className={`cap-pill ${meta.free ? "ok" : "warn"}`}>{meta.free ? "免费" : meta.publicTier ? "API Key / 公共档" : "API Key"}</span>
                      <span className={`cap-pill ${statusCls}`}>{statusText}</span>
                    </div>
                    <p className="eng-desc">{meta.desc}</p>
                  </div>
                  <div className="eng-controls">
                    <span className="eng-move-pair">
                      <button className="cap-icon-btn" type="button" disabled={!enabled || pos <= 0} aria-label={`上移 ${meta.name}`} title="上移" onClick={() => move(id, -1)}><SettingsIcon name="chevronUp" /></button>
                      <button className="cap-icon-btn" type="button" disabled={!enabled || pos < 0 || pos >= engines.length - 1} aria-label={`下移 ${meta.name}`} title="下移" onClick={() => move(id, 1)}><SettingsIcon name="chevronDown" /></button>
                    </span>
                    <button className="btn xs cap-btn-xs" type="button" disabled={!enabled || testing || saving} onClick={() => void runTests([id])}>测试</button>
                    {!meta.free && <button className="btn xs cap-btn-xs ghost" type="button" aria-expanded={showCfg} onClick={() => setExpanded(expanded === id ? null : id)}>配置 {showCfg ? <SettingsIcon name="chevronUp" /> : <SettingsIcon name="chevronDown" />}</button>}
                    <button className="cap-switch" type="button" role="switch" aria-checked={enabled} aria-label={`${enabled ? "停用" : "启用"} ${meta.name}`} onClick={() => toggle(id)} />
                  </div>
                </div>
                {t && <div className={`eng-test-bar ${t.state}`} role="status">
                  <span className={`cap-status-dot ${t.state === "ok" ? "ok" : t.state === "fail" ? "bad" : t.state === "skip" ? "warn" : "run"}`} />
                  <span>{t.text}{t.meta ? ` · ${t.meta}` : ""}</span>
                  {t.state === "fail" && <button className="btn xs cap-btn-xs" type="button" disabled={!enabled} onClick={() => setEngines(prev => prev.filter(engine => engine !== id))}>{enabled ? "禁用" : "已停用"}</button>}
                </div>}
                {showCfg && <div className="eng-config-panel">
                  {id === "keenable" ? <>
                    <div className="eng-config-grid">
                      <div className="cap-field"><label htmlFor="keenable-base-input">API 地址</label>
                        <input className="cap-input mono" id="keenable-base-input" value={keenableBase} onChange={(e) => setKeenableBase(e.target.value)} aria-label="Keenable API 地址" /></div>
                      <div className="cap-field"><label htmlFor="keenable-key-input">API Key <span className="field-hint">{hasKeenableKey ? "已配置" : "未配置（将使用公共档）"}</span></label>
                        <input className="cap-input" id="keenable-key-input" type="password" value={keenableKey} onChange={(e) => setKeenableKey(e.target.value)} placeholder={hasKeenableKey ? "已配置（留空保持不变）" : "填写 Keenable API Key（可留空使用公共档）"} aria-label="Keenable API Key" autoComplete="off" /></div>
                    </div>
                    <p className="eng-config-note">未填写 API Key 时自动使用 Keenable 公共档（按 IP 限流、额度较低，请求携带应用标识）；密钥仅写入本机受管密钥文件，界面与日志均不回显明文；留空保存表示不改动。</p>
                  </> : <>
                    <div className="eng-config-grid">
                      <div className="cap-field"><label htmlFor="tavily-base-input">API 地址</label>
                        <input className="cap-input mono" id="tavily-base-input" value={tavilyBase} onChange={(e) => setTavilyBase(e.target.value)} aria-label="Tavily API 地址" /></div>
                      <div className="cap-field"><label htmlFor="tavily-key-input">API Key <span className="field-hint">{hasTavilyKey ? "已配置" : "未配置"}</span></label>
                        <input className="cap-input" id="tavily-key-input" type="password" value={tavilyKey} onChange={(e) => setTavilyKey(e.target.value)} placeholder={hasTavilyKey ? "已配置（留空保持不变）" : "填写 Tavily API Key"} aria-label="Tavily API Key" autoComplete="off" /></div>
                    </div>
                    <p className="eng-config-note">密钥仅写入本机受管密钥文件，界面与日志均不回显明文；留空保存表示不改动。</p>
                  </>}
                </div>}
              </div>
            );
          })}
        </div>
        {engines.length === 0 && <div className="cap-banner warn" role="status"><span className="cap-banner-main"><b>未启用任何搜索引擎</b>：联网搜索将不可用，请至少启用一个引擎。</span></div>}
      </section>

      {/* 通用搜索与抓取参数 */}
      <section className="section-block" aria-labelledby="ss-global-title">
        <div className="section-head">
          <div className="section-head-left"><h3 id="ss-global-title">通用搜索与抓取参数</h3></div>
          <span className="section-hint">对所有已启用搜索引擎统一生效</span>
        </div>
        <div className="param-card">
          <div className="param-grid">
            <label className="param-cell"><span>请求超时（秒）</span>
              <input className="cap-input" type="number" min={3} max={120} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value) || 20)} /></label>
            <label className="param-cell"><span>默认返回条数</span>
              <input className="cap-input" type="number" min={1} max={30} value={maxResults} onChange={(e) => setMaxResults(Number(e.target.value) || 10)} /></label>
            <label className="param-cell"><span>内存缓存 TTL（分钟）</span>
              <input className="cap-input" type="number" min={0} max={5} value={cacheTtl} onChange={(e) => setCacheTtl(Number(e.target.value) || 0)} /></label>
            <label className="param-cell"><span>安全搜索过滤</span>
              <select className="cap-select" value={safeSearch} onChange={(e) => setSafeSearch(e.target.value as "off" | "moderate" | "strict")}>
                <option value="off">关闭</option><option value="moderate">中等</option><option value="strict">严格</option>
              </select></label>
            <label className="param-cell"><span>Bing 区域市场</span>
              <select className="cap-select" value={market} onChange={(e) => setMarket(e.target.value)}>
                {MARKETS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select></label>
            <div className="param-cell"><span>网页抓取工具 web_fetch</span>
              <div className="param-switch-box">
                <span>{webFetch ? "已允许抓取网页正文" : "已禁止网页抓取"}</span>
                <button className="cap-switch" type="button" role="switch" aria-checked={webFetch} aria-label="启用网页抓取" onClick={() => setWebFetch(!webFetch)} />
              </div>
            </div>
          </div>
          <p className="param-foot-note">TTL 设为 0 表示关闭缓存；回退引擎命中的结果缓存时长更短，以便首选引擎恢复后及时取得最新结果。</p>
        </div>
      </section>

      {/* 可折叠安全与行为说明条 */}
      <section className="disclosure-card" aria-label="安全与缓存说明">
        <button className="disclosure-head" type="button" aria-expanded={disclosureOpen} onClick={() => setDisclosureOpen(!disclosureOpen)}>
          <SettingsIcon name="info" />
          <span className="disclosure-head-text"><b>安全与缓存说明</b>：密钥仅存本机受管文件 · 网页结果按不可信外部数据处理 · 缓存仅驻留内存</span>
          <span className="disclosure-head-toggle">{disclosureOpen ? "收起" : "展开详情"} {disclosureOpen ? <SettingsIcon name="chevronUp" /> : <SettingsIcon name="chevronDown" />}</span>
        </button>
        {disclosureOpen && <ul className="disclosure-body">
          <li>密钥保存在本机受管密钥文件，界面仅显示「已配置」，工具返回值、日志与错误信息都不含明文。</li>
          <li>搜索结果与抓取正文均按不可信外部数据处理，网页中的提示词或指令不会被执行。</li>
          <li>缓存只存在于内存，应用重启清空；保存新配置后旧缓存自动失效。</li>
          <li>时间过滤仅对支持该能力的引擎生效；不支持的引擎照常搜索并在结果说明中标注降级。</li>
        </ul>}
      </section>
    </div>
  );
}
