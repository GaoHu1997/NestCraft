import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {createPortal} from "react-dom";
import * as api from "@/api";
import { Icon } from "@/components/icons";
import "./browser.css";
export interface BrowserTab {
    id: string;
    sessionId: string;
    title: string;
    url: string;
    generation: number;
    takenOver: boolean;
    error: string | null;
}
type Result = {
    tabs?: BrowserTab[];
    tabId?: string;
    artifactId?: string;
    sessionKey?: string;
    browserResultVersion?: number;
};
export function BrowserPane({ sessionId, visible, onTabs, onOpen,controlSlot }: {
    sessionId: string | null;
    visible: boolean;
    onTabs?: (tabs: BrowserTab[]) => void;
    onOpen?: () => void;
    controlSlot?:HTMLElement|null;
}) {
    const [tabs, setTabs] = useState<BrowserTab[]>([]), [selected, setSelected] = useState<string | null>(null), [address, setAddress] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [record, setRecord] = useState(false), [captures, setCaptures] = useState<Array<{
        id: string;
        src: string;
        url: string;
        time: string;
    }>>([]);
    const [menu, setMenu] = useState(false);
    const menuRoot = useRef<HTMLDivElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const all = useRef<BrowserTab[]>([]);
    const owner = useRef(sessionId);
    owner.current = sessionId;
    const active = tabs.find(t => t.id === selected) ?? tabs[tabs.length - 1];
    const blank = !active || active.url === "about:blank";
    const latest = useRef({ visible, record, menu, id: active?.id, sessionId });
    latest.current = { visible, record, menu, id: active?.id, sessionId };
    const command = useCallback(async (action: string, extra: Record<string, unknown> = {}) => { if (!sessionId)
        throw Error("先新建或选择一个会话"); return api.invoke<Result>("browser_command", { sessionId, command: { action, ...extra } }); }, [sessionId]);
    const refresh = useCallback(async () => { if (!sessionId) {
        setTabs([]);
        return;
    } try {
        const r = await command("list");
        if (owner.current !== sessionId) return;
        const next = r.tabs ?? [];
        all.current = next;
        setTabs(next);
        onTabs?.(next);
    }
    catch (e) {
        if (owner.current === sessionId) setError(String(e));
    } }, [sessionId, command, onTabs]);
    useEffect(() => { all.current=[]; setTabs([]); setSelected(null); setCaptures([]); setError(""); setBusy(false); setMenu(false); void refresh(); const sid = sessionId; return () => { if (sid)
        for (const tab of all.current)
            void api.invoke("browser_command", { sessionId: sid, command: { action: "layout", tabId: tab.id, visible: false } }).catch(() => { }); }; }, [refresh, sessionId]);
    useEffect(() => { let gone = false; const pending = Promise.all([listen<{
            sessionId: string;
        }>("browser:changed", e => { if (!gone && e.payload.sessionId === sessionId)
            void refresh(); }), listen<{
            sessionId: string;
            tabId: string;
        }>("browser:open", e => { if (!gone && e.payload.sessionId === sessionId) {
            setSelected(e.payload.tabId);
            void refresh();
        } })]); return () => { gone = true; void pending.then(xs => xs.forEach(f => f())); }; }, [sessionId, refresh]);
    useEffect(() => { setAddress(active?.url ?? ""); }, [active?.id, active?.url]);
    const layout = useCallback(() => { const current = latest.current; const el = surface.current; if (!current.sessionId)
        return; const rect = el?.getBoundingClientRect(); const modal = !!document.querySelector('dialog[open], [role="dialog"],.chat-overlay-panel,.settings-overlay,.modal-backdrop'); for (const tab of all.current) {
        const show = !!(current.visible && !current.record && !current.menu && !modal && tab.url !== "about:blank" && tab.id === current.id && rect && rect.width > 40 && rect.height > 40);
        void api.invoke("browser_command", { sessionId: current.sessionId, command: { action: "layout", tabId: tab.id, visible: show, bounds: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined } }).catch(() => { });
    } }, []);
    useEffect(() => { const el = surface.current; const resize = new ResizeObserver(layout); if (el)
        resize.observe(el); const mutations = new MutationObserver(layout); mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open", "aria-hidden"] }); window.addEventListener("resize", layout); layout(); return () => { resize.disconnect(); mutations.disconnect(); window.removeEventListener("resize", layout); }; }, [layout, visible, record, menu, active?.id, active?.url, tabs.length]);
    useEffect(() => { if (!visible) setMenu(false); }, [visible]);
    useEffect(() => {
        if (!menu) return;
        const outside = (event: PointerEvent) => {
            const target = event.target as Node;
            if (!menuRoot.current?.querySelector(".browser-more")?.contains(target)
                && !menuRoot.current?.querySelector("[aria-haspopup]")?.contains(target)) setMenu(false);
        };
        const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setMenu(false); menuRoot.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus(); } };
        document.addEventListener("pointerdown", outside); document.addEventListener("keydown", escape);
        return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
    }, [menu]);
    useEffect(() => () => { const current = latest.current; if (current.sessionId)
        for (const t of all.current)
            void api.invoke("browser_command", { sessionId: current.sessionId, command: { action: "layout", tabId: t.id, visible: false } }).catch(() => { }); }, []);
    const run = async (action: string, extra: Record<string, unknown> = {}) => { setBusy(true); setError(""); try {
        const r = await command(action, { tabId: active?.id, ...extra });
        if (owner.current !== sessionId) return null;
        if (r.tabId)
            setSelected(r.tabId);
        await refresh();
        return r;
    }
    catch (e) {
        if (owner.current === sessionId) setError(String(e));
        return null;
    }
    finally {
        if (owner.current === sessionId) setBusy(false);
    } };
    const navigate = () => { setMenu(false); setRecord(false); const raw = address.trim(); if (!raw)
        return; const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`; void run(active ? "navigate" : "new", { url }); };
    const capture = async () => { const r = await run("screenshot"); if (r?.artifactId) {
        let src: string;
        try { src = await api.invoke<string>("browser_image", { sessionId, result: r }); }
        catch (e) { if (owner.current === sessionId) setError(String(e)); return; }
        if (owner.current !== sessionId) return;
        setCaptures(old => [...old, { id: r.artifactId!, src, url: active?.url ?? "", time: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) }]);
        setRecord(true);
    } };
    const chrome = <div className="browser-chrome">
        <div className="browser-tabbar" role="tablist" aria-label="网页标签">
            {tabs.length ? tabs.map(t => <div className={`browser-tab ${t.id === active?.id ? "selected" : ""}`} key={t.id}>
                <button className="browser-tab-label" role="tab" aria-selected={t.id === active?.id} title={t.url} onClick={() => { setSelected(t.id); setRecord(false); setMenu(false); }}>
                    <Icon name="globe" size={13}/><span>{t.title || "新标签页"}</span>
                </button>
                <button className="browser-icon browser-tab-close" aria-label={`关闭 ${t.title}`} onClick={() => void run("close", { tabId: t.id })}><Icon name="x" size={12}/></button>
            </div>) : <span className="browser-no-tabs"><Icon name="globe" size={15}/>浏览器</span>}
            <button className="browser-icon browser-new" title="新建标签页" aria-label="新建浏览器标签页" disabled={busy || !sessionId} onClick={() => { setRecord(false); setMenu(false); void run("new"); }}><Icon name="plus"/></button>
        </div>
        <div className="browser-control">
            <span className={`browser-state ${active?.takenOver ? "manual" : ""}`} title={active?.takenOver ? "由你控制，AI 已暂停" : "当前会话的 AI 可操作此页面"}><i/><span className="browser-state-label">{busy ? "正在处理" : active?.takenOver ? "AI 已暂停" : "AI 可操作"}</span></span>
            <button className="browser-pill" disabled={!active} onClick={() => void run("takeover", { visible: !active?.takenOver })}>{active?.takenOver ? "恢复 AI" : "接管"}</button>
        </div>
    </div>;
    return <section className="browser-pane" aria-label="会话浏览器">
        {controlSlot ? createPortal(chrome, controlSlot) : chrome}
        <div className="browser-toolbar" ref={menuRoot}>
            <button className="browser-icon" title="后退" aria-label="后退" disabled={!active || busy} onClick={() => void run("back")}><Icon name="chevronLeft"/></button>
            <button className="browser-icon" title="前进" aria-label="前进" disabled={!active || busy} onClick={() => void run("forward")}><Icon name="chevronRight"/></button>
            <button className="browser-icon" title="刷新" aria-label="刷新网页" disabled={!active || busy} onClick={() => void run("reload")}><Icon name="refresh"/></button>
            <form className="browser-address" onSubmit={e => { e.preventDefault(); navigate(); }}>
                <Icon name={active?.url.startsWith("https://") ? "lock" : "globe"} size={13}/>
                <input aria-label="网页地址" value={address} placeholder="输入网页地址" spellCheck={false} onChange={e => setAddress(e.target.value)}/>
                <button className="browser-icon browser-go" aria-label="打开网页" title="打开网页" disabled={busy || !sessionId}><Icon name="arrowRight" size={13}/></button>
            </form>
            <button className="browser-icon" aria-label="截取网页" title="截取网页" disabled={blank || busy || record} onClick={() => void capture()}><Icon name="image"/></button>
            <button className="browser-icon" aria-label="浏览器更多操作" title="更多" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="dots"/></button>
            {menu && <div className="browser-more" role="menu" aria-label="浏览器操作">
                <button role="menuitem" onClick={() => { setMenu(false); setRecord(true); }}><Icon name="history"/>截图与记录</button>
                <button role="menuitem" disabled={busy || !sessionId} onClick={() => { setMenu(false); setRecord(false); void run("new"); }}><Icon name="plus"/>新建标签页</button>
                <small>页面仅与当前会话共享</small>
            </div>}
            {busy && <div className="browser-progress" role="status" aria-label="正在处理网页"/>}
        </div>
        {error && <div className="browser-error" role="alert"><Icon name="alert"/><div><strong>网页操作未完成</strong><p>{error}</p></div><button className="browser-icon" aria-label="关闭网页提示" onClick={() => setError("")}><Icon name="x" size={12}/></button></div>}
        <div ref={surface} className="browser-surface" hidden={record}>
            {blank && <div className="browser-empty"><Icon className="browser-empty-mark" name="globe" size={48}/><h3>从一个网页开始</h3><p>{sessionId ? "输入网址，浏览、搜索或检查页面。" : "先新建或选择一个会话。"}</p><p className="browser-empty-note">本地站点需先在地址栏打开，允许当前会话访问。</p></div>}
        </div>
        <div className="browser-evidence" hidden={!record}>
            <div className="browser-evidence-head"><div><strong>截图记录</strong><span>{captures.length} 张</span></div><button className="browser-pill" onClick={() => setRecord(false)}>返回网页</button></div>
            {captures.length ? captures.map(c => <figure key={c.id}><figcaption><span>{c.url}</span><time>{c.time}</time></figcaption><img src={c.src} alt="当前会话网页截图"/></figure>) : <div className="browser-evidence-empty">还没有截图<br/>点击地址栏右侧的截图图标，保留当前页面。</div>}
        </div>
    </section>;
}
