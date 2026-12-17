import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as api from '@/api';
import type { McpServer, ToolEntry } from '@/api';
import { useToast } from '@/components/ui';
import { errMsg } from './shared';
import { SettingsIcon } from './SettingsDialog';
import { builtinToolCategory } from './capabilityHelpers';
import { AbilityChromeContext } from './abilityChrome';
import './cr085-abilities.css';
import './cr164-abilities.css';

const RISK_LABEL: Record<string, string> = { low: '低', medium: '中', high: '高' };
const GROUP_META: Record<string, { tone: string; icon: string }> = {
  basic: { tone: 'blue', icon: 'wrench' },
  search: { tone: 'teal', icon: 'search' },
  requirements: { tone: 'violet', icon: 'layers' },
  knowledge: { tone: 'green', icon: 'book' },
  servers: { tone: 'amber', icon: 'server' },
  other: { tone: 'blue', icon: 'wrench' },
};
interface TreeTool { key: string; name: string; risk: string; desc: string; entry?: ToolEntry }
interface Group { id: string; name: string; builtin: boolean; tone: string; icon: string; tools: TreeTool[] }

/** CR-164：能力管理 · Tools（分域折叠卡组 + 风险筛选 + 三列对齐；默认全折叠不丢失 CR-085 约束）。 */
export function SettingsTool() {
  const toast = useToast(), lock = useRef(false);
  const chrome = useContext(AbilityChromeContext);
  const [list, setList] = useState<ToolEntry[]>([]), [servers, setServers] = useState<McpServer[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState(''), [pending, setPending] = useState<string | null>(null), [builtinOn, setBuiltinOn] = useState(true), [open, setOpen] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [risk, setRisk] = useState<'all' | 'low' | 'medium' | 'high'>('all');

  const refresh = useCallback(async () => { setLoading(true); setError(''); try { const [tools, mcp, value] = await Promise.all([api.toolList(), api.mcpList(), api.getSetting('aiTools.enabled')]); setList(tools); setServers(mcp); setBuiltinOn(value !== '0'); } catch (e) { setError(errMsg(e)); } finally { setLoading(false); } }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const notify = () => window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { keys: ['tools'] } }));
  const toggle = async (t: ToolEntry, on: boolean) => { if (lock.current) return; lock.current = true; setPending(t.name); try { await api.toolSetEnabled(t.name, on); setList(p => p.map(x => x.name === t.name ? { ...x, enabled: on } : x)); notify(); } catch (e) { toast(errMsg(e), 'err'); } finally { lock.current = false; setPending(null); } };
  const toggleAll = async (on: boolean) => { if (lock.current) return; lock.current = true; setPending('all'); try { await api.setSetting('aiTools.enabled', on ? '1' : '0'); setBuiltinOn(on); notify(); } catch (e) { toast(errMsg(e), 'err'); } finally { lock.current = false; setPending(null); } };

  const groups: Group[] = useMemo(() => {
    const result: Group[] = ['basic', 'search', 'requirements', 'knowledge', 'servers', 'other'].map(id => ({
      id: 'builtin:' + id,
      name: { basic: '基础', search: '搜索', requirements: '项目与需求', knowledge: '知识库', servers: '服务器', other: '其他' }[id] || id,
      builtin: true,
      tone: GROUP_META[id]?.tone || 'blue',
      icon: GROUP_META[id]?.icon || 'wrench',
      tools: list.filter(t => builtinToolCategory(t.name).id === id).map(t => ({ key: t.name, name: t.name, risk: t.risk, desc: t.description || '', entry: t })),
    })).filter(g => g.id !== 'builtin:other' || g.tools.length > 0);
    result.push(...servers.map(s => ({ id: 'mcp:' + s.id, name: s.name, builtin: false, tone: 'violet', icon: 'link', tools: s.tools.map(t => ({ key: s.id + ':' + t.name, name: t.name, risk: 'medium', desc: t.description || '' })) })));
    return result;
  }, [list, servers]);

  const builtinGroups = groups.filter(g => g.builtin);
  const builtinTotal = builtinGroups.reduce((n, g) => n + g.tools.length, 0);
  const builtinEnabled = builtinGroups.reduce((n, g) => n + g.tools.filter(t => t.entry?.enabled).length, 0);
  const mcpToolCount = groups.filter(g => !g.builtin).reduce((n, g) => n + g.tools.length, 0);

  useEffect(() => { chrome?.setCount('tool', `${builtinOn ? builtinEnabled : 0}/${builtinTotal}`); }, [chrome, builtinOn, builtinEnabled, builtinTotal]);
  useEffect(() => {
    const allOpen = groups.length > 0 && groups.every(g => open.has(g.id));
    chrome?.setActions('tool', <>
      <button className="btn sm" type="button" onClick={() => {
        if (allOpen) setOpen(new Set());
        else setOpen(new Set(groups.map(g => g.id)));
      }}><SettingsIcon name="layers" />{allOpen ? '全部收起' : '全部展开'}</button>
      <div className={`master-pill${builtinOn ? '' : ' is-off'}`}>
        <span>工作台工具</span>
        <b>{builtinOn ? `${builtinEnabled}/${builtinTotal}` : '已关闭'}</b>
        <button className="cap-switch" type="button" role="switch" aria-checked={builtinOn} aria-label="启用 AI 工作台工具" disabled={pending !== null}
          onClick={() => void toggleAll(!builtinOn)} />
      </div>
    </>);
  }, [chrome, groups, open, builtinOn, builtinEnabled, builtinTotal, pending]);
  useEffect(() => {
    chrome?.setTools('tool', <>
      <div className="seg-group" role="group" aria-label="风险等级筛选">
        {(['all', 'low', 'medium', 'high'] as const).map(f => <button key={f} type="button" className={`seg-btn${risk === f ? ' active' : ''}`} onClick={() => setRisk(f)}>{f === 'all' ? '全部风险' : RISK_LABEL[f]}</button>)}
      </div>
      <div className="cap-search-wrap">
        <SettingsIcon name="search" />
        <input className="cap-search" type="search" aria-label="搜索工具" placeholder="搜索工具名称或功能说明…" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
    </>);
  }, [chrome, risk, query]);

  const q = query.trim().toLowerCase();
  const isFiltering = Boolean(q) || risk !== 'all';
  const filteredGroups = useMemo(() => groups.map(g => ({
    ...g,
    matched: g.tools.filter(t => {
      if (risk !== 'all' && t.risk !== risk) return false;
      if (!q) return true;
      return (t.name + ' ' + t.desc + ' ' + g.name).toLowerCase().includes(q);
    }),
  })).filter(g => !isFiltering || g.matched.length > 0), [groups, risk, q, isFiltering]);

  return <>
    {!builtinOn && <div className="cap-banner warn" role="status">
      <span className="cap-banner-main"><b>AI 工作台内置工具已全局停用</b>：以下内置分类的子项开关已保留记忆，重新启用总开关后立即恢复生效。</span>
      <button className="btn xs" type="button" disabled={pending !== null} onClick={() => void toggleAll(true)}>重新启用</button>
    </div>}
    {builtinOn && <div className="tools-summary-strip">
      <div className="tools-summary-left">
        <span>内置分类 <b>{builtinGroups.length}</b> 组</span><span>·</span>
        <span>已启用 <b>{builtinEnabled} / {builtinTotal}</b> 项内置工具</span><span>·</span>
        <span>MCP 服务 <b>{servers.length}</b> 个（已发现 <b>{mcpToolCount}</b> 项）</span>
      </div>
      <div className="tools-risk-legend"><span>风险：</span><span className="risk-pill">低</span><span className="risk-pill medium">中</span><span className="risk-pill high">高</span></div>
    </div>}
    {loading && <p className="cap-caption">加载工具中…</p>}
    {error && <div className="cap-banner error" role="alert"><span className="cap-banner-main">{error}</span><button className="btn sm" onClick={() => void refresh()}>重试</button></div>}
    {!loading && !error && !filteredGroups.length && <div className="cap-empty">
      <span className="cap-empty-ico"><SettingsIcon name="search" /></span>
      <b>没有匹配的工具</b>
      <p>当前风险筛选或关键词未命中内置工具与已发现 MCP 工具。</p>
      <div className="cap-empty-actions"><button className="btn sm" type="button" onClick={() => { setQuery(''); setRisk('all'); }}>清除筛选</button></div>
    </div>}
    {!loading && !error && filteredGroups.length > 0 && <div className="tool-group-list">
      {filteredGroups.map(g => {
        const expanded = isFiltering || open.has(g.id);
        const items = isFiltering ? g.matched : g.tools;
        const enabled = g.builtin ? g.tools.filter(t => t.entry?.enabled).length : g.tools.length;
        const highCount = g.tools.filter(t => t.risk === 'high').length;
        return <section className={`tool-group-card${expanded ? ' is-open' : ''}${g.builtin && !builtinOn ? ' is-muted-master' : ''}`} key={g.id} data-tool-group={g.id}>
          <button className="tool-group-head" type="button" aria-expanded={expanded} onClick={() => setOpen(p => { const n = new Set(p); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}>
            <span className="tool-chev"><SettingsIcon name="chevronRight" /></span>
            <span className={`tile-icon sm ${g.tone}`}><SettingsIcon name={g.icon} /></span>
            <span className="tool-group-title">{g.name}</span>
            <span className={`cap-pill ${g.builtin ? 'blue' : 'violet'}`}>{g.builtin ? '内置' : 'MCP'}</span>
            <span className="tool-group-meta">
              {highCount > 0 && <span className="risk-pill high">含 {highCount} 项高风险</span>}
              <span className="tool-ratio">{g.builtin ? `${enabled} / ${g.tools.length} 已启用` : (g.tools.length ? `${g.tools.length} 个工具` : '未发现工具')}</span>
            </span>
          </button>
          {expanded && <div className="tool-group-body">
            {items.map(t => <div className="tool-row" key={t.key}>
              <div className="tool-id-col">
                <span className="mono tool-name" title={t.name}>{t.name}</span>
                <span className={`risk-pill ${t.risk === 'high' ? 'high' : t.risk === 'medium' ? 'medium' : ''}`}>{RISK_LABEL[t.risk] || t.risk}</span>
              </div>
              <span className="tool-desc">{t.desc}</span>
              <div className="tool-ctrl">
                {t.entry
                  ? <button className="cap-switch" type="button" role="switch" aria-checked={t.entry.enabled} aria-label={`启用工具 ${t.name}`} disabled={pending !== null}
                      onClick={() => void toggle(t.entry!, !t.entry!.enabled)} />
                  : <span className="tool-managed-tag">MCP 托管</span>}
              </div>
            </div>)}
            {!items.length && <div className="tool-group-empty">
              <span>尚未发现该 MCP 服务的工具，验证连接后自动同步清单。</span>
              <button className="btn xs" type="button" onClick={() => window.dispatchEvent(new CustomEvent('settings:open-tab', { detail: { tab: 'mcp' } }))}>前往 MCP 验证连接</button>
            </div>}
          </div>}
        </section>;
      })}
    </div>}
  </>;
}
