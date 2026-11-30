import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@/api';
import { Icon } from '@/components/icons';

type Kind = 'onlyoffice' | 'office' | 'model';
type Phase = 'checking' | 'missing' | 'downloading' | 'extracting' | 'ready' | 'error' | 'uninstalling' | 'starting' | 'stopped';
interface PluginState { running?: boolean; installed?: boolean; dir?: string; version?: string; managed?: boolean; error?: string; }
interface Progress { phase?: string; file?: string; done?: number; total?: number; }
interface Entry { phase: Phase; state: PluginState; progress: Progress; error: string; }
// Process-wide state survives closing a reader, changing libraries, and switching activities.
const entries: Record<Kind, Entry> = {
  onlyoffice: { phase: 'checking', state: {}, progress: {}, error: '' },
  office: { phase: 'checking', state: {}, progress: {}, error: '' },
  model: { phase: 'checking', state: {}, progress: {}, error: '' },
};
const subscribers = new Set<() => void>();
const emit = () => subscribers.forEach(listener => listener());
const names = { onlyoffice: 'ONLYOFFICE', office: 'Office 兼容组件', model: '本地语义模型' };
const labels: Record<Phase, string> = { checking: '检测中', missing: '未安装', downloading: '下载中', extracting: '解包中', ready: '已就绪', error: '失败', uninstalling: '卸载中', starting: '启动中', stopped: '已停止' };
const working = (phase: Phase) => ['downloading', 'extracting', 'uninstalling', 'starting'].includes(phase);
const mb = (n: number) => (n / 1048576).toFixed(1);
const stateCommand = (kind: Kind) => kind === 'onlyoffice' ? 'kb_onlyoffice_state' : kind === 'office' ? 'kb_office_state' : 'kb_semantic_model_state';
const phaseOf = (kind:Kind, state:PluginState):Phase => state.installed ? kind==='onlyoffice'&&!state.running ? 'stopped' : 'ready' : 'missing';
const descriptions:Record<Kind,string>={onlyoffice:'在知识库内阅读和编辑 Word、Excel、PowerPoint；文档服务仅在本机运行。旧 DOC／XLS／PPT 等编辑前转为新副本，原件保留。',office:'可选：使用 LibreOffice 生成备用预览，并在本机应用编辑旧格式工作副本；保存后由你提交回知识库。ONLYOFFICE 阅读不依赖此组件。',model:'在本机生成文本向量，提供语义检索；正文不会上传。未安装时仍可使用关键词检索。'};
const subtitles:Record<Kind,string>={onlyoffice:'Office 内嵌阅读与编辑',office:'旧格式写回与备用预览 · 可选',model:'本机语义检索'};
async function read(kind: Kind) {
  if (working(entries[kind].phase)) return;
  try {
    const state = await invoke<PluginState>(stateCommand(kind));
    if (working(entries[kind].phase)) return;
    entries[kind] = { phase: phaseOf(kind,state), state, progress: {}, error: '' };
  } catch (error) { entries[kind] = { ...entries[kind], phase: 'error', error: String(error) }; }
  emit();
}
async function install(kind: Kind) {
  if (working(entries[kind].phase)) return;
  entries[kind] = { ...entries[kind], phase: 'downloading', progress: {}, error: '' }; emit();
  try {
    const state = await invoke<PluginState>(kind === 'onlyoffice' ? 'kb_onlyoffice_prepare' : kind === 'office' ? 'kb_office_prepare' : 'kb_semantic_install');
    entries[kind] = { phase: state.installed ? phaseOf(kind,state) : 'error', state, progress: {}, error: state.error ?? '' };
    // Refresh full provenance after the install command, whose result is deliberately small.
    if (state.installed) void read(kind);
  } catch (error) { entries[kind] = { ...entries[kind], phase: 'error', error: String(error) }; }
  emit();
}
export function KnowledgePlugins({ listSlot, active, visible }: { listSlot: HTMLElement | null; active: boolean; visible: boolean }) {
  const [, update] = useState(0);
  const [selected, setSelected] = useState<Kind>('onlyoffice');
  const [query,setQuery]=useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState(false);
  const redraw = useCallback(() => update(n => n + 1), []);
  useEffect(() => { subscribers.add(redraw); return () => { subscribers.delete(redraw); }; }, [redraw]);
  useEffect(() => { if (visible) { void read('onlyoffice'); void read('office'); void read('model'); } }, [visible]);
  useEffect(() => {
    let alive = true;
    const offs: Array<() => void> = [];
    void (async () => {
      for (const kind of ['onlyoffice', 'office', 'model'] as const) {
        const prefix = kind === 'onlyoffice' ? 'kb-onlyoffice' : kind === 'office' ? 'kb-office' : 'kb-semantic';
        const off = await listen<Progress>(prefix + '-progress', ({ payload }) => {
          if (!alive) return;
          entries[kind] = { ...entries[kind], progress: payload, phase: payload.phase === 'done' ? 'ready' : ['extract','fonts'].includes(payload.phase??'') ? 'extracting' : 'downloading' }; emit();
        });
        if (alive) offs.push(off); else off();
      }
    })();
    return () => { alive = false; offs.forEach(off => off()); };
  }, []);
  const entry = entries[selected];
  const busy = working(entry.phase);
  const total = entry.progress.total ?? 0, done = entry.progress.done ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
  const remove = async () => {
    if (busy) return;
    const kind = selected;
    setConfirm(false); setNotice('');
    entries[kind] = { ...entries[kind], phase: 'uninstalling', error: '' }; emit();
    try { if(kind==='onlyoffice') await invoke('kb_onlyoffice_control',{action:'remove'}); else await invoke('kb_plugin_remove', { kind }); entries[kind].phase = 'missing'; await read(kind); }
    catch (error) { entries[kind] = { ...entries[kind], phase: 'error', error: String(error) }; emit(); }
  };
  const control=async(action:string)=>{const kind=selected;entries[kind]={...entries[kind],phase:'starting',error:''};emit();try{const state=await invoke<PluginState>('kb_onlyoffice_control',{action});entries[kind]={phase:phaseOf(kind,state),state,progress:{},error:''};}catch(error){entries[kind]={...entries[kind],phase:'error',error:String(error)};}emit();};
  const list = <><div className="kw-side-title">插件</div><input className="input kw-plugin-search" type="search" aria-label="搜索已提供的插件" placeholder="搜索插件" value={query} onChange={event=>setQuery(event.target.value)}/><div className="kw-plugin-list" role="listbox" aria-label="知识库插件">{(['onlyoffice', 'office', 'model'] as const).filter(kind=>(names[kind]+subtitles[kind]+(kind!=='model'?'Word PPT Excel':'语义检索')).toLowerCase().includes(query.toLowerCase())).map(kind => <button className="kw-plugin-list-card" key={kind} role="option" aria-selected={selected === kind} onClick={() => { setSelected(kind); setConfirm(false); setNotice(''); }}>
    <span className={'kw-plugin-logo ' + kind}>{kind === 'onlyoffice' ? 'O' : kind === 'office' ? 'W' : <Icon name="bot" size={17} />}</span><span className="kw-plugin-list-copy"><b>{names[kind]}</b><span>{subtitles[kind]}</span><em data-state={entries[kind].phase}>{labels[entries[kind].phase]}</em></span>
  </button>)}</div><p className="kw-side-caption">组件统一存放在本机数据目录；下载期间可继续阅读。</p></>;
  return <>{listSlot && createPortal(list, listSlot)}<section className="kw-plugin-detail" hidden={!active} aria-label="插件详情" data-plugin={selected}>
    <div className="kw-plugin-title"><span className={'kw-plugin-logo large ' + selected}>{selected === 'onlyoffice' ? 'O' : selected === 'office' ? 'W' : <Icon name="bot" size={22} />}</span><div><div className="kw-detail-kicker">插件 / 本地管理</div><h1>{names[selected]}</h1><span className="kw-plugin-state" data-state={entry.phase}>{labels[entry.phase]}</span></div></div>
    <p className="kw-plugin-description">{descriptions[selected]}</p>
    <div className="kw-plugin-info-card"><h2>组件信息</h2>
    <dl className="kw-plugin-meta"><dt>状态</dt><dd>{labels[entry.phase]}</dd><dt>版本与来源</dt><dd>{selected === 'onlyoffice' ? entry.state.version || '10.0.0.169' : selected === 'office' ? entry.state.version || '26.2.7' : 'bge-small-zh-v1.5 · int8 · 512 维'} · {entry.state.installed ? entry.state.managed ? '本机受管插件' : '外部组件' : '首次使用时准备'}</dd>{selected==='onlyoffice'&&<><dt>许可</dt><dd>Community · AGPL-3.0；保留原生品牌与法律通知。</dd></>}<dt>预计占用</dt><dd>{selected === 'onlyoffice' ? '约 874 MiB 主包 / 字体和安装空间另计' : selected === 'office' ? '约 356 MB 下载 / 约 1 GB 解包' : '约 34 MB 下载 / 约 42 MB 落盘'}</dd><dt>安装位置</dt><dd>{entry.state.dir || '检测中…'}</dd></dl>
    <div className="kw-plugin-actions">{(entry.phase === 'ready'||entry.phase === 'stopped') ? <>{selected==='onlyoffice'&&<button className="btn primary" disabled={busy} onClick={()=>void control(entry.phase==='stopped'?'start':'stop')}>{entry.phase==='stopped'?'启动':'停止'}</button>}<button className="btn" onClick={() => void read(selected)}>重新检查</button><button className="btn" disabled={!entry.state.managed} title={entry.state.managed ? '' : '外部组件由系统或自定义目录管理'} onClick={() => setConfirm(true)}>卸载</button></> : !busy && <button className="btn primary" disabled={entry.phase === 'checking'} onClick={() => void install(selected)}>{entry.phase === 'error' ? '重试' : '立即下载'}</button>}
      <button className="btn" disabled={!entry.state.installed || busy} onClick={() => { void invoke(selected==='onlyoffice'?'kb_onlyoffice_control':'kb_plugin_reveal', selected==='onlyoffice'?{action:'reveal'}:{kind:selected}).then(() => setNotice('已打开安装位置')).catch(error => setNotice(String(error))); }}>查看安装位置</button>
    </div>
    {busy && <div className="kw-plugin-progress" role="status"><div>{labels[entry.phase]} · {entry.progress.file ?? ''}{total > 0 ? ` ${mb(done)} / ${mb(total)} MB · ${percent}%` : ''}</div><progress max={100} value={total > 0 ? percent : undefined} aria-label="插件下载进度" /><p>任务保留，切换页面不会中断。</p></div>}
    {entry.error && <p className="kw-error-text" role="alert">{entry.error}</p>}{notice && <p role="status">{notice}</p>}
    {confirm && <div className="kw-confirm" role="alert"><span>卸载此受管插件？文档与知识索引保留。</span><button className="btn sm danger" onClick={() => void remove()}>确认卸载</button><button className="btn sm" onClick={() => setConfirm(false)}>取消</button></div>}
    </div>
  </section></>;
}
