import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as api from '@/api';
import type { SkillFolderPreview, SkillScanGroup } from '@/api';
import { useToast } from '@/components/ui';
import { errMsg, SKILL_NAME_RE } from './shared';
import { SettingsIcon } from './SettingsDialog';
import { AbilityDrawer } from './AbilityDrawer';
import { AbilityChromeContext } from './abilityChrome';
import { managedSkillList, saveManagedSkill, type ManagedSkill } from './capabilityHelpers';
import './cr085-abilities.css';
import './cr164-abilities.css';

type Draft = { originalName?: string; name: string; displayName: string; description: string; content: string };
const SKILL_TONES = ['blue', 'teal', 'violet', 'amber'] as const;
const SKILL_ICONS = ['fileCode', 'layers', 'shield', 'sparkles'] as const;

/** CR-164：能力管理 · Skill（双列定高技能卡 + 内嵌右侧滑出抽屉）。 */
export function SettingsSkill() {
  const toast = useToast(), lock = useRef(false);
  const chrome = useContext(AbilityChromeContext);
  const [list, setList] = useState<ManagedSkill[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [mode, setMode] = useState<'folder' | 'scan' | 'editor' | null>(null), [busy, setBusy] = useState(false), [pending, setPending] = useState<string | null>(null), [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<Draft>({ name: '', displayName: '', description: '', content: '' });
  const [folder, setFolder] = useState<SkillFolderPreview | null>(null), [slug, setSlug] = useState('');
  const [groups, setGroups] = useState<SkillScanGroup[]>([]), [selected, setSelected] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [drawerHost, setDrawerHost] = useState<HTMLElement | null>(null);

  useEffect(() => { setDrawerHost(document.getElementById('ability-drawer-root')); }, []);

  const notify = () => window.dispatchEvent(new CustomEvent('app:settings-changed', { detail: { keys: ['skills'] } }));
  const refresh = useCallback(async () => { setLoading(true); setError(''); try { setList(await managedSkillList()); } catch (e) { setError(errMsg(e)); } finally { setLoading(false); } }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const close = () => { if (!lock.current) { setMode(null); setFormError(''); setConfirmDelete(false); } };
  const openEditor = async (skill?: ManagedSkill) => {
    if (lock.current) return;
    setFormError(''); setConfirmDelete(false);
    if (!skill) { setDraft({ name: '', displayName: '', description: '', content: '' }); setMode('editor'); return; }
    lock.current = true; setPending(skill.name);
    try {
      const content = await api.skillRead(skill.name);
      setDraft({ originalName: skill.name, name: skill.name, displayName: skill.displayName || skill.name, description: skill.description || '', content });
      setMode('editor');
    } catch (e) { toast(errMsg(e), 'err'); } finally { lock.current = false; setPending(null); }
  };
  const save = async () => {
    if (lock.current) return;
    if (!SKILL_NAME_RE.test(draft.name.trim())) return setFormError('标识仅可使用小写字母、数字与中划线');
    if (!draft.displayName.trim() || !draft.content.trim()) return setFormError('请填写名称和正文');
    if (list.some(s => s.name === draft.name.trim() && s.name !== draft.originalName)) return setFormError('同名技能已存在');
    lock.current = true; setBusy(true); setFormError('');
    try { await saveManagedSkill({ ...draft, name: draft.name.trim(), displayName: draft.displayName.trim(), fullContent: true }); notify(); setMode(null); await refresh(); toast('技能已保存'); }
    catch (e) { setFormError(errMsg(e)); } finally { lock.current = false; setBusy(false); }
  };
  const pick = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setFormError('');
    try { const path = await api.pickProjectDirectory(); if (!path) return; const found = await api.skillFolderPreview(path); setFolder(found); setSlug(found.slug); if (!found.valid) setFormError('所选文件夹没有 SKILL.md'); }
    catch (e) { setFormError(errMsg(e)); } finally { lock.current = false; setBusy(false); }
  };
  const importFolder = async () => {
    if (lock.current || !folder?.valid) return;
    if (!SKILL_NAME_RE.test(slug.trim())) return setFormError('标识无效');
    lock.current = true; setBusy(true);
    try { await api.skillImportFolder(folder.path, slug.trim()); notify(); setMode(null); await refresh(); toast('技能已导入'); }
    catch (e) { setFormError(errMsg(e)); } finally { lock.current = false; setBusy(false); }
  };
  const loadScan = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setFormError('');
    try { setGroups(await api.skillScanSources()); } catch (e) { setFormError(errMsg(e)); } finally { lock.current = false; setBusy(false); }
  };
  const importScan = async () => {
    if (lock.current) return;
    const picks = groups.flatMap(g => g.items.filter(s => !s.imported && !s.error && selected[s.source]));
    if (!picks.length) return setFormError('请选择技能');
    lock.current = true; setBusy(true);
    const failures: string[] = [];
    for (const s of picks) { try { await api.skillImportFolder(s.source, s.slug); } catch (e) { failures.push(s.name + '：' + errMsg(e)); } }
    lock.current = false; setBusy(false); notify(); await refresh();
    if (failures.length) setFormError(failures.join('；')); else setMode(null);
  };
  const toggle = async (skill: ManagedSkill, on: boolean) => {
    if (lock.current) return;
    lock.current = true; setPending(skill.name);
    try { await api.skillSetEnabled(skill.name, on); setList(p => p.map(s => s.name === skill.name ? { ...s, enabled: on } : s)); notify(); }
    catch (e) { toast(errMsg(e), 'err'); } finally { lock.current = false; setPending(null); }
  };
  const remove = async (name: string) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await api.skillDelete(name); setConfirmDelete(false); setMode(null); notify(); await refresh(); }
    catch (e) { toast(errMsg(e), 'err'); } finally { lock.current = false; setBusy(false); }
  };

  useEffect(() => { chrome?.setCount('skill', String(list.length)); }, [chrome, list.length]);
  useEffect(() => {
    chrome?.setActions('skill', <>
      <button className="btn sm" type="button" disabled={busy} onClick={() => { setSelected({}); setMode('scan'); void loadScan(); }}>
        <SettingsIcon name="search" />扫描导入
      </button>
      <button className="btn sm primary" type="button" disabled={busy} onClick={() => { setFolder(null); setFormError(''); setMode('folder'); }}>
        <SettingsIcon name="folderPlus" />添加技能
      </button>
    </>);
  }, [chrome, busy]);
  useEffect(() => {
    chrome?.setTools('skill', <>
      <div className="seg-group" role="group" aria-label="技能状态筛选">
        {(['all', 'enabled', 'disabled'] as const).map(f => <button key={f} type="button" className={`seg-btn${filter === f ? ' active' : ''}`} onClick={() => setFilter(f)}>{f === 'all' ? '全部' : f === 'enabled' ? '已启用' : '已停用'}</button>)}
      </div>
      <div className="cap-search-wrap">
        <SettingsIcon name="search" />
        <input className="cap-search" type="search" aria-label="搜索技能" placeholder="搜索技能名称、/标识或描述…" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
    </>);
  }, [chrome, filter, query]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => list.filter(s => {
    if (filter === 'enabled' && !s.enabled) return false;
    if (filter === 'disabled' && s.enabled) return false;
    if (!q) return true;
    return (s.displayName + ' ' + s.name + ' ' + (s.description || '')).toLowerCase().includes(q);
  }), [list, filter, q]);

  const drawer = mode && drawerHost ? createPortal((<>
    {mode === 'editor' && <AbilityDrawer crumb="能力管理 / Skill" title={draft.originalName ? `编辑技能 /${draft.originalName}` : '添加技能'} busy={busy} onClose={close}
      footer={<>
        {draft.originalName && <button className="btn sm danger-ghost" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>删除技能</button>}
        <span className="spacer" />
        <button className="btn sm" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="btn sm primary" type="button" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存技能'}</button>
      </>}>
      {confirmDelete && <div className="inline-confirm">
        <span>删除受管技能「{draft.displayName || draft.originalName}」？外部源目录不受影响。</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button className="btn xs" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
          <button className="btn xs danger" type="button" disabled={busy} onClick={() => void remove(draft.originalName || draft.name)}>确认删除</button>
        </div>
      </div>}
      <div className="form-row-2">
        <div className="cap-field"><label htmlFor="sk-display">技能名称</label>
          <input className="cap-input" id="sk-display" aria-label="技能名称" value={draft.displayName} onChange={e => setDraft(p => ({ ...p, displayName: e.target.value }))} /></div>
        <div className="cap-field"><label htmlFor="sk-slug">调用标识 <span className="field-hint">小写字母/数字/-</span></label>
          <input className="cap-input mono" id="sk-slug" aria-label="技能标识" value={draft.name} onChange={e => setDraft(p => ({ ...p, name: e.target.value }))} /></div>
      </div>
      <div className="cap-field"><label htmlFor="sk-desc">简短描述 <span className="field-hint">列表最多展示两行</span></label>
        <textarea className="cap-textarea" id="sk-desc" aria-label="技能描述" rows={2} value={draft.description} onChange={e => setDraft(p => ({ ...p, description: e.target.value }))} /></div>
      <div className="cap-field"><label htmlFor="sk-body">SKILL.md 正文 <span className="field-hint">{draft.content.length} 字符</span></label>
        <textarea className="cap-textarea mono" id="sk-body" aria-label="技能正文" rows={16} value={draft.content} onChange={e => setDraft(p => ({ ...p, content: e.target.value }))} /></div>
      {formError && <p className="cap-form-err" role="alert">{formError}</p>}
    </AbilityDrawer>}

    {mode === 'folder' && <AbilityDrawer crumb="能力管理 / Skill" title="添加技能" busy={busy} onClose={close}
      footer={<>
        <button className="btn sm ghost" type="button" disabled={busy} onClick={() => void openEditor()}>手动编写 SKILL.md</button>
        <span className="spacer" />
        <button className="btn sm" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="btn sm primary" type="button" disabled={busy || !folder?.valid} onClick={() => void importFolder()}>{busy ? '导入中…' : '导入为受管副本'}</button>
      </>}>
      <div className="mode-switch-bar" role="tablist">
        <button className="mode-switch-btn active" type="button">从文件夹导入（推荐）</button>
        <button className="mode-switch-btn" type="button" onClick={() => void openEditor()}>手动编写</button>
      </div>
      <div className="folder-dropzone">
        <div className="folder-dropzone-top">
          <b>选择包含 SKILL.md 的本地目录</b>
          <button className="btn sm" type="button" disabled={busy} onClick={() => void pick()}>选择文件夹</button>
        </div>
        {folder ? <div className="folder-path-pill mono">{folder.path}</div> : <span className="field-hint">导入后会整目录复制到受管技能目录，删除原文件夹不影响副本。</span>}
      </div>
      {folder?.valid && <>
        <div className="form-row-2">
          <div className="cap-field"><label>识别名称</label><input className="cap-input" readOnly value={folder.name} /></div>
          <div className="cap-field"><label htmlFor="folder-slug">受管标识</label><input className="cap-input mono" id="folder-slug" value={slug} onChange={e => setSlug(e.target.value)} /></div>
        </div>
        <div className="cap-field"><label>识别描述</label><input className="cap-input" readOnly value={folder.description} /></div>
        <div className="cap-field"><label>正文预览</label><textarea className="cap-textarea mono" rows={6} readOnly value={folder.body} /></div>
      </>}
      {formError && <p className="cap-form-err" role="alert">{formError}</p>}
    </AbilityDrawer>}

    {mode === 'scan' && <AbilityDrawer crumb="能力管理 / Skill" title="扫描导入其他 Agent 技能" busy={busy} onClose={close}
      footer={<>
        <span className="drawer-foot-note">已选 {groups.flatMap(g => g.items).filter(s => !s.imported && !s.error && selected[s.source]).length} 项可导入技能</span>
        <button className="btn sm" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="btn sm primary" type="button" disabled={busy} onClick={() => void importScan()}>导入所选</button>
      </>}>
      <span className="field-hint">只读扫描本机常见 Agent 技能目录，不会执行任何脚本；勾选后复制为 NestCraft 受管副本。</span>
      {busy && <p className="cap-caption">处理中…</p>}
      {groups.map(g => <section className="scan-group" key={g.agent}>
        <div className="scan-group-h">
          <b>{g.agent}</b>
          <span className="scan-group-path mono" title={g.root}>{g.root}</span>
          {!g.exists && <span className="cap-pill muted">未找到目录</span>}
        </div>
        {g.items.map(s => <label className={`scan-row${s.imported ? ' is-locked' : ''}`} key={s.source}>
          <input type="checkbox" disabled={busy || s.imported || !!s.error} checked={!!selected[s.source]} onChange={e => setSelected(p => ({ ...p, [s.source]: e.target.checked }))} />
          <span className="scan-row-main">
            <b>{s.name} <span className="slug-chip mono">/{s.slug}</span></b>
            <span>{s.error || s.description}</span>
          </span>
          {s.imported && <span className="cap-pill muted">已导入</span>}
        </label>)}
      </section>)}
      {formError && <p className="cap-form-err" role="alert">{formError}</p>}
    </AbilityDrawer>}
  </>), drawerHost) : null;

  return <>
    {loading && <p className="cap-caption">加载中…</p>}
    {error && <div className="cap-banner error" role="alert"><span className="cap-banner-main">{error}</span><button className="btn sm" onClick={() => void refresh()}>重试</button></div>}
    {!loading && !error && !list.length && <div className="cap-empty">
      <span className="cap-empty-ico"><SettingsIcon name="sparkles" /></span>
      <b>尚未添加任何技能</b>
      <p>导入含 SKILL.md 的本地目录，或扫描本机 Claude Code / Codex 中的已有技能转为受管副本。</p>
      <div className="cap-empty-actions">
        <button className="btn sm" type="button" onClick={() => { setSelected({}); setMode('scan'); void loadScan(); }}>扫描导入</button>
        <button className="btn sm primary" type="button" onClick={() => { setFolder(null); setFormError(''); setMode('folder'); }}>添加技能</button>
      </div>
    </div>}
    {!loading && !error && list.length > 0 && !filtered.length && <div className="cap-empty">
      <span className="cap-empty-ico"><SettingsIcon name="search" /></span>
      <b>没有匹配的技能</b>
      <p>当前筛选条件未命中技能，可清空搜索关键词或切回「全部」。</p>
      <div className="cap-empty-actions"><button className="btn sm" type="button" onClick={() => { setQuery(''); setFilter('all'); }}>清除筛选</button></div>
    </div>}
    {!loading && !error && filtered.length > 0 && <div className="cap-grid">
      {filtered.map(s => {
        const idx = list.findIndex(x => x.name === s.name);
        const tone = SKILL_TONES[(idx < 0 ? 0 : idx) % 4];
        const icon = SKILL_ICONS[(idx < 0 ? 0 : idx) % 4];
        return <article className={`skill-card${s.enabled ? '' : ' is-off'}`} key={s.name} tabIndex={0} data-skill-card={s.name}
          onClick={() => void openEditor(s)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openEditor(s); } }}>
          <div className="skill-head">
            <span className={`tile-icon ${tone}`}><SettingsIcon name={icon} /></span>
            <div className="skill-title-wrap">
              <div className="skill-title-row"><b title={s.displayName || s.name}>{s.displayName || s.name}</b></div>
              <div className="skill-slug-row">
                <span className="slug-chip mono">/{s.name}</span>
                <span className="cap-pill teal">{s.builtin ? '内置' : '受管副本'}</span>
              </div>
            </div>
            <button className="cap-switch" type="button" role="switch" aria-checked={s.enabled} aria-label={`启用技能 ${s.displayName || s.name}`}
              disabled={pending !== null || busy}
              onClick={e => { e.stopPropagation(); void toggle(s, !s.enabled); }} />
          </div>
          <p className="skill-desc" title={s.description || ''}>{s.description || '暂无描述'}</p>
          <div className="cap-card-foot">
            <span className="cap-card-foot-meta" title={s.sourceRef}>受管技能目录 · {s.name}.md</span>
            <span className="cap-card-foot-link">编辑</span>
          </div>
        </article>;
      })}
    </div>}
    {drawer}
  </>;
}
