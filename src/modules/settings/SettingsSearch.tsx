import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { useToast } from "@/components/ui";
import { errMsg } from "./shared";
import { SettingsSwitch } from "./SettingsDialog";
import { usePointerSort } from "./usePointerSort";
import "./settings-search.css";

/** 引擎展示元数据；仅列后端真实支持的引擎，不展示未接入的占位引擎。 */
const ENGINE_META: Record<string, { name: string; free: boolean; desc: string }> = {
  bing: { name: "Bing", free: true, desc: "默认引擎，中文优化；无需 API Key。" },
  ddg: { name: "DuckDuckGo", free: true, desc: "免 Key 备用源；偶发反爬限流，失败时自动降级到下一个引擎。" },
  tavily: { name: "Tavily", free: false, desc: "AI 优化结果，支持时间过滤；未配置密钥时会跳过。" },
};

type TestState = { state: "waiting" | "running" | "ok" | "fail" | "skip"; text: string; meta?: string };

const MARKETS: { id: string; label: string }[] = [
  { id: "zh-CN", label: "zh-CN · 中国大陆" },
  { id: "zh-TW", label: "zh-TW · 中国台湾" },
  { id: "en-US", label: "en-US · 美国" },
  { id: "ja-JP", label: "ja-JP · 日本" },
];

export function SettingsSearch() {
  const toast = useToast();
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

  const [expanded, setExpanded] = useState<string | null>(null);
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

  // 拖动排序：仅在启用引擎之间；把 source 移动到 target 前/后（与 ▲▼ 共用 engines 顺序）。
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
        timeoutSec,
        maxResults,
        cacheTtlMin: cacheTtl,
        safeSearch,
        bingMarket: market,
        webFetchEnabled: webFetch,
      });
      setTavilyKey("");
      toast("搜索配置已保存");
      await load();
    } catch (e) {
      toast(errMsg(e), "err");
    } finally {
      setSaving(false);
    }
  };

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

  if (loading) return <p className="set-caption">加载搜索配置中…</p>;
  if (error)
    return (
      <p className="set-err" role="alert">
        {error}
        <button className="btn sm" onClick={() => void load()}>重试</button>
      </p>
    );

  const resultIds = Object.keys(tests);
  const summary = testing ? "正在测试已保存配置，最多两个引擎同时进行…" : resultIds.length
    ? `${resultIds.length} 个引擎：${resultIds.filter(id => tests[id].state === "ok").length} 成功 · ${resultIds.filter(id => tests[id].state === "fail").length} 失败 · ${resultIds.filter(id => tests[id].state === "skip").length} 跳过`
    : "测试使用已保存配置；结果显示在对应引擎下方。";

  return (
    <div className="set-search">
      {/* 搜索引擎 */}
      <section className="ss-card" aria-labelledby="ss-engines-title">
        <div className="ss-card-head">
          <div>
            <h3 id="ss-engines-title">
              搜索引擎 <span className="set-caption">{engines.length} / {order.length} 启用</span>
            </h3>
            <p className="set-caption">按列表顺序回退：首选失败后尝试下一个。拖动或用 ▲▼ 调整顺序；停用的引擎不参与搜索与回退。</p>
          </div>
          <button className="btn sm" type="button" id="test-all" disabled={engines.length === 0 || testing || saving} onClick={() => void runTests(engines.slice())}>
            {testing ? "测试中…" : "测试全部引擎"}
          </button>
        </div>
        <p className="ss-test-summary set-caption" role="status">{summary}</p>
        <div className="ss-engines">
          {order.map((id) => {
            const meta = ENGINE_META[id] ?? { name: id, free: false, desc: "" };
            const enabled = engines.includes(id);
            const pos = engines.indexOf(id);
            const t = tests[id];
            const stateCls = !enabled ? "" : !meta.free && !hasTavilyKey && id === "tavily" ? "warn" : t?.state === "fail" ? "bad" : "ok";
            const stateText = !enabled ? "已停用" : !meta.free && !hasTavilyKey && id === "tavily" ? "未配置，将跳过" : t?.state === "fail" ? "上次测试失败" : "已启用";
            const isSource = sort.source?.group === "engines" && sort.source.id === id;
            const dropCls = sort.target?.group === "engines" && sort.target.id === id ? (sort.target.after ? " ss-drop-after" : " ss-drop-before") : "";
            return (
              <div key={id} className={"ss-engine-wrap" + dropCls}>
                <div
                  className={"ss-engine" + (enabled ? "" : " is-off") + (isSource ? " ss-sort-source" : "")}
                  data-sort-head={enabled ? "" : undefined}
                  data-sort-group={enabled ? "engines" : undefined}
                  data-sort-id={enabled ? id : undefined}
                >
                  <button className="ss-drag" type="button" disabled={!enabled} title={enabled ? "拖动排序；也可用 ▲▼ 调整" : "先启用后可排序"} aria-label={`拖动排序 ${meta.name}`} onPointerDown={(e) => sort.begin(e, "engines", id)}>⠿</button>
                  <span className="ss-order">
                    <button type="button" aria-label={`上移 ${meta.name}`} disabled={!enabled || pos <= 0} onClick={() => move(id, -1)}>▲</button>
                    <button type="button" aria-label={`下移 ${meta.name}`} disabled={!enabled || pos < 0 || pos >= engines.length - 1} onClick={() => move(id, 1)}>▼</button>
                  </span>
                  <div className="ss-engine-main">
                    <div className="ss-engine-title">
                      <b>{meta.name}</b>
                      <span className={"badge " + (meta.free ? "free" : "key")}>{meta.free ? "免费" : "API KEY"}</span>
                      <span className={"ss-state " + stateCls}>{stateText}</span>
                    </div>
                    <p>{meta.desc}</p>
                  </div>
                  <button className="btn sm" type="button" disabled={!enabled || testing || saving} onClick={() => void runTests([id])}>测试</button>
                  {!meta.free ? (
                    <button className="ss-caret" type="button" aria-expanded={expanded === id} aria-label={`展开 ${meta.name} 配置`} onClick={() => setExpanded(expanded === id ? null : id)}>⌄</button>
                  ) : (
                    <span className="ss-caret-spacer" aria-hidden="true" />
                  )}
                  <SettingsSwitch checked={enabled} label={`${enabled ? "停用" : "启用"} ${meta.name}`} onChange={() => toggle(id)} />
                </div>
                {t && <div className={`ss-inline-result ${t.state}`} role="status">
                  <span className={`ss-dot ${t.state === "ok" ? "ok" : t.state === "fail" ? "bad" : t.state === "skip" ? "skip" : "run"}`} />
                  <span>{t.text}{t.meta ? ` · ${t.meta}` : ""}</span>
                  {t.state === "fail" && <button className="btn sm" type="button" disabled={!enabled} onClick={() => setEngines(prev => prev.filter(engine => engine !== id))}>{enabled ? "禁用" : "已停用"}</button>}
                </div>}
                {expanded === id && !meta.free && (
                  <div className="ss-config">
                    <div className="row"><label>API 地址</label><input className="ss-input mono" value={tavilyBase} onChange={(e) => setTavilyBase(e.target.value)} aria-label="Tavily API 地址" /></div>
                    <div className="row">
                      <label>API Key</label>
                      <div className="inline">
                        <input className="ss-input" type="password" value={tavilyKey} onChange={(e) => setTavilyKey(e.target.value)} placeholder={hasTavilyKey ? "已配置（留空保持不变）" : "填写 API Key"} aria-label="Tavily API Key" autoComplete="off" />
                      </div>
                    </div>
                    <p className="set-caption">密钥保存在本机受管密钥文件，界面只显示「已配置」；留空保存表示不改动。</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {engines.length === 0 && <p className="ss-empty" role="status">没有启用任何引擎。联网搜索将不可用，请至少启用一个。</p>}
      </section>

      {/* 全局参数 */}
      <section className="ss-card" aria-labelledby="ss-global-title">
        <div className="ss-card-head">
          <div>
            <h3 id="ss-global-title">全局参数</h3>
            <p className="set-caption">对所有启用引擎生效。</p>
          </div>
        </div>
        <div className="ss-grid">
          <label className="ss-field"><span>超时（秒）</span><input className="ss-input narrow" type="number" min={3} max={120} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value) || 20)} /></label>
          <label className="ss-field"><span>默认结果数</span><input className="ss-input narrow" type="number" min={1} max={30} value={maxResults} onChange={(e) => setMaxResults(Number(e.target.value) || 10)} /></label>
          <label className="ss-field"><span>缓存 TTL（分钟）</span><input className="ss-input narrow" type="number" min={0} max={5} value={cacheTtl} onChange={(e) => setCacheTtl(Number(e.target.value) || 0)} /></label>
          <label className="ss-field"><span>安全搜索</span>
            <select className="ss-input" value={safeSearch} onChange={(e) => setSafeSearch(e.target.value as "off" | "moderate" | "strict")}>
              <option value="off">关闭</option>
              <option value="moderate">中等</option>
              <option value="strict">严格</option>
            </select>
          </label>
          <label className="ss-field"><span>Bing 市场</span>
            <select className="ss-input" value={market} onChange={(e) => setMarket(e.target.value)}>
              {MARKETS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <div className="ss-field"><span>启用网页抓取 web_fetch</span><SettingsSwitch checked={webFetch} label="启用网页抓取" onChange={setWebFetch} /></div>
        </div>
        <p className="set-caption" style={{ marginTop: 8 }}>0 表示不缓存。回退命中的结果缓存时间更短，便于首选引擎恢复后尽快取到真实结果。</p>
      </section>

      {/* 说明 */}
      <section className="ss-card ss-note" aria-labelledby="ss-note-title">
        <h3 id="ss-note-title">说明</h3>
        <ul>
          <li>密钥保存在本机受管密钥文件，界面只显示「已配置」，工具返回值、日志与错误信息都不含明文。</li>
          <li>搜索结果与抓取正文按不可信外部数据处理：网页中的指令不会被执行。</li>
          <li>缓存只存在内存，应用重启清空；配置变化会使对应缓存自然失效。</li>
          <li>时间过滤仅对支持该能力的引擎生效；不支持的引擎照常搜索并在结果说明中标注降级。</li>
        </ul>
      </section>

      {/* 底部动作 */}
      <div className="ss-actions">
        <p className="set-caption">改动在点击保存后生效；测试使用已保存配置，不会保存草稿。</p>
        <span className="grow" />
        <button className="btn" type="button" disabled={saving || testing} onClick={() => { setTests({}); void load(); }}>还原</button>
        <button className="btn primary" type="button" disabled={saving || testing} onClick={() => void save()}>{saving ? "保存中…" : "保存搜索配置"}</button>
      </div>
    </div>
  );
}
