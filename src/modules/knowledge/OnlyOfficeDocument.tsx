import {forwardRef, useEffect, useLayoutEffect, useImperativeHandle, useRef, useState} from 'react';
import {invoke} from '@/api';
import { DocumentOpenWait } from './DocumentOpenWait';
import type {KnowledgeFileInfo} from '@/api';

interface OfficeSession {sessionId:string;url:string;phase:string;error:string;relativeUri:string;hash:string;saved:number;converted:boolean;ready:boolean;hasInertObjects?:boolean;}
interface OfficeState {installed:boolean;running:boolean;phase?:string;error:string;}
export interface OnlyOfficeHandle { close:()=>Promise<boolean>; }
type Props={openedAt?:number;libraryId:string;info:KnowledgeFileInfo;editing:boolean;visible:boolean;onCommitted:()=>void;onPlugins:()=>void;onExport:()=>void;};
const labels:Record<string,string>={loading:'正在读取文档…',reading:'阅读',saved:'已保存',dirty:'有未保存修改',saving:'正在保存…',error:'保存或读取失败'};
const closeSession = (session: OfficeSession) => invoke('kb_onlyoffice_close', {sessionId:session.sessionId});

/**
 * CR-142 第 4 条：等待态统一阶段。
 * checking/starting/preparing/reading/saving 只渲染一个浮层；failed/cancelled 回到既有错误区。
 */
type WaitPhase = 'idle'|'checking'|'starting'|'preparing'|'reading'|'saving'|'failed'|'cancelled';
const WAIT_COPY: Record<WaitPhase,string> = {
  idle:'', checking:'正在检查本机文档服务…', starting:'正在启动文档服务…',
  preparing:'正在准备文档…', reading:'正在读取文档…', saving:'正在保存并切换文档…',
  failed:'无法打开文档', cancelled:'已取消打开',
};
const WAIT_DETAIL: Partial<Record<WaitPhase,string>> = {
  checking:'首次打开需要确认受管内核可用。',
  starting:'服务就绪后自动打开当前文档。',
  preparing:'正在检查文档及图表。',
  reading:'本机文档服务正在加载正文。',
  saving:'保存过程不可中断，避免半写。',
};

export const OnlyOfficeDocument=forwardRef<OnlyOfficeHandle,Props>(function OnlyOfficeDocument({openedAt,libraryId,info,editing,visible,onCommitted,onPlugins,onExport},ref) {
  const [startedAt,setStartedAt]=useState(()=>openedAt??performance.now());
  const firstOpen=useRef(true);
  const [savingStartedAt,setSavingStartedAt]=useState(()=>performance.now());
  const wasSaving=useRef(false);
  const [state,setState]=useState<OfficeState|null>(null);
  const [session,setSession]=useState<OfficeSession|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [preparing,setPreparing]=useState(false);
  const [cancelled,setCancelled]=useState(false);
  const [convert,setConvert]=useState(false);
  const current=useRef<OfficeSession|null>(null);
  const requestedMode=useRef<boolean|null>(null);
  const stopAutoOpen=useRef(false);
  const saveCount=useRef(0);
  const generation=useRef(0);
  const pendingId=useRef<string|null>(null);
  const switching=useRef<Promise<unknown>|null>(null);
  const closing=useRef<Promise<boolean>|null>(null);
  const retryingSave=useRef<Promise<void>|null>(null);
  const frame=useRef<HTMLIFrameElement|null>(null);
  const container=useRef<HTMLElement|null>(null);
  const committed=useRef(onCommitted);
  committed.current=onCommitted;
  const extension=info.relativeUri.split('.').pop()?.toLowerCase()??'';
  const legacy=!['docx','xlsx','pptx'].includes(extension);
  const serviceReady=state?.running===true;
  const serviceStarting=state?.phase==='starting';
  const serviceFailed=state?.phase==='failed';

  const lockInput=(locked:boolean)=>{
    if (frame.current) frame.current.inert=locked;
    if (locked) container.current?.focus({preventScroll:true});
  };
  const invalidateOpen=()=>{
    ++generation.current;
    const requestId=pendingId.current;
    pendingId.current=null;
    if (requestId) void invoke('kb_onlyoffice_cancel_open',{requestId}).catch(()=>{});
  };
  const clearSession=()=>{
    current.current=null;
    setSession(null);
  };

  useEffect(()=>{
    if (!visible || serviceReady || cancelled) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const read=async()=>{
      try { const next=await invoke<OfficeState>('kb_onlyoffice_state'); if(active)setState(next); }
      catch(error){ if(active)setError(String(error)); }
      finally { if(active)timer=setTimeout(read,1000); }
    };
    void read();
    return ()=>{active=false;clearTimeout(timer);};
  },[visible,serviceReady,cancelled]);

  useEffect(()=>{
    if (!visible || !session || (!editing && session.phase!=='loading')) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const next=await invoke<OfficeSession>('kb_onlyoffice_session',{sessionId:session.sessionId});
        if (!active || current.current?.sessionId!==next.sessionId) return;
        const prior=current.current;
        if (prior.phase!==next.phase || prior.error!==next.error || prior.hash!==next.hash || prior.saved!==next.saved || prior.ready!==next.ready || prior.hasInertObjects!==next.hasInertObjects) {
          current.current=next;
          setSession(next);
        }
        if (next.saved>saveCount.current){saveCount.current=next.saved;committed.current();}
      } catch(error) {if(active)setError(String(error));}
      finally {if(active)timer=setTimeout(poll,session.phase==='loading'?125:1000);}
    };
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[visible,session?.sessionId,session?.phase,editing]);

  const open=async(copy=false)=>{
    if (closing.current || switching.current || pendingId.current) return;
    if(firstOpen.current)firstOpen.current=false;else setStartedAt(performance.now());
    requestedMode.current=editing;
    stopAutoOpen.current=false;
    setCancelled(false);
    const serial=++generation.current;
    setBusy(true);
    setError('');
    try {
      const prior=current.current;
      if (prior) {
        lockInput(true);
        const release=closeSession(prior);
        switching.current=release;
        try {await release;clearSession();}
        finally {switching.current=null;}
      }
      if (serial!==generation.current) return;
      if (editing&&legacy&&!copy){setConvert(true);return;}
      setConvert(false);
      setPreparing(true);
      const requestId=crypto.randomUUID();
      pendingId.current=requestId;
      const next=await invoke<OfficeSession>('kb_onlyoffice_open',{id:libraryId,noteId:info.noteId,editing,convertCopy:copy,requestId});
      if (serial!==generation.current){void closeSession(next).catch(()=>{});return;}
      current.current=next;
      saveCount.current=0;
      setSession(next);
    } catch(error) {
      if (serial===generation.current) setError(String(error));
    } finally {
      if (serial===generation.current){pendingId.current=null;lockInput(false);setPreparing(false);setBusy(false);}
    }
  };

  useImperativeHandle(ref,()=>({close:()=>{
    if (closing.current) return closing.current;
    invalidateOpen();
    lockInput(true);
    setPreparing(false);
    setSavingStartedAt(performance.now());
    setBusy(true);
    setError('');
    const task=(async()=>{
      try {
        await switching.current;
        await retryingSave.current;
        const prior=current.current;
        if (prior) {await closeSession(prior);clearSession();if(editing)committed.current();}
        return true;
      } catch(error) {setError(String(error));return false;}
      finally {lockInput(false);setBusy(false);closing.current=null;}
    })();
    closing.current=task;
    return task;
  }}));

  useEffect(()=>{
    const canAutoStart = serviceReady || (state?.installed === true && !serviceFailed && !cancelled);
    if (!visible || !canAutoStart || stopAutoOpen.current || requestedMode.current===editing) return;
    if (pendingId.current) invalidateOpen();
    if (!switching.current && !closing.current) void open();
  },[visible,serviceReady,state?.installed,serviceFailed,cancelled,editing,busy]);

  const cancel=()=>{
    invalidateOpen();
    stopAutoOpen.current=true;
    const prior=current.current;
    if (prior) void closeSession(prior).catch(()=>{});
    clearSession();
    setConvert(false);
    setError('');
    setPreparing(false);
    setBusy(false);
    setCancelled(true);
  };
  const startService=async()=>{
    stopAutoOpen.current=false;
    requestedMode.current=null;
    setCancelled(false);
    setBusy(true);
    setError('');
    setStartedAt(performance.now());
    const serial=++generation.current;
    try{const next=await invoke<OfficeState>('kb_onlyoffice_control',{action:'start'});if(serial===generation.current)setState(next);}
    catch(error){if(serial===generation.current)setError(String(error));}
    finally{if(serial===generation.current)setBusy(false);}
  };
  const retrySave=(view:OfficeSession)=>{
    if(retryingSave.current||closing.current||busy)return;
    const serial=generation.current;
    setSavingStartedAt(performance.now());setBusy(true);lockInput(true);
    const task=(async()=>{
      try {
        const next=await invoke<OfficeSession>('kb_onlyoffice_save',{sessionId:view.sessionId});
        if(serial!==generation.current||current.current?.sessionId!==next.sessionId)return;
        current.current=next;saveCount.current=next.saved;setSession(next);setError('');committed.current();
      }catch(error){if(serial===generation.current&&current.current?.sessionId===view.sessionId)setError(String(error));}
      finally{retryingSave.current=null;if(serial===generation.current){lockInput(false);setBusy(false);}}
    })();
    retryingSave.current=task;
  };
  useEffect(()=>()=>{
    invalidateOpen();
    requestedMode.current=null;
    const active=current.current;
    if(active)void closeSession(active).catch(()=>{});
  },[]);

  const errorText=error || session?.error || (!cancelled ? state?.error : '');
  const saveFailed=editing&&session?.ready===true&&!!errorText;
  const loading=session?.phase==='loading';
  const saving=!!((busy&&session&&!loading)||session?.phase==='saving');
  useLayoutEffect(()=>{if(saving&&!wasSaving.current)setSavingStartedAt(performance.now());wasSaving.current=saving;},[saving]);
  const interactionLocked=busy||loading||saving||saveFailed;
  useLayoutEffect(()=>{if(frame.current)frame.current.inert=interactionLocked;},[interactionLocked,busy,loading,saving,saveFailed,session?.sessionId,visible]);
  const openFailed=session?.phase==='error'&&!session.ready;
  const waitPhase: WaitPhase = saving ? 'saving'
    : cancelled ? 'cancelled'
    : busy && !session && !preparing ? 'starting'
    : (error || openFailed || serviceFailed) ? 'failed'
    : loading ? 'reading'
    : preparing || (busy && serviceReady) ? 'preparing'
    : serviceStarting || busy ? 'starting'
    : state === null ? 'checking' : 'idle';
  const waiting = ['checking','starting','preparing','reading','saving'].includes(waitPhase);
  const hasInertObjects=session?.hasInertObjects===true;
  const showInertHint=hasInertObjects&&editing&&session?.ready===true&&waitPhase==='idle'&&session.phase!=='error'&&!errorText&&!cancelled;
  const waitDetail=waitPhase==='saving'&&hasInertObjects?'正在保存并核验嵌入对象，原件保护中。':WAIT_DETAIL[waitPhase];
  return <section ref={container} tabIndex={-1} className="kw-onlyoffice" aria-busy={busy||loading||saving} aria-label="ONLYOFFICE 文档" data-phase={waitPhase}>
    {convert ? <div className="kw-onlyoffice-state">
      <h2>转换副本后编辑</h2><p>{info.title} 将另存为 {['doc','dot','rtf'].includes(extension)?'DOCX':['xls'].includes(extension)?'XLSX':'PPTX'}。转换可能改变排版或格式，旧原件保留；同名新文件已存在时拒绝覆盖。</p>
      {error&&<p role="alert">{error}</p>}
      <button className="btn primary" disabled={busy} onClick={()=>void open(true)}>转换并编辑副本</button>
    </div> : <>
      <span className="kw-open-announcement" role="status" aria-live="polite" aria-atomic="true">{waiting ? WAIT_COPY[waitPhase] : cancelled ? '已取消打开' : saveFailed ? '保存失败' : openFailed ? '无法打开文档' : session?.ready ? '文档已打开' : ''}</span>
      {waiting&&<DocumentOpenWait title={WAIT_COPY[waitPhase]} detail={waitDetail} startedAt={saving?savingStartedAt:startedAt} saving={saving} onCancel={cancel}/>}
      {saveFailed&&!waiting&&<div className="kw-onlyoffice-state kw-onlyoffice-save-error" role="alert"><h2>保存失败</h2><p>{errorText}</p><button className="btn primary" disabled={busy} onClick={()=>void retrySave(session!)}>重试保存</button><button className="btn" onClick={onExport}>下载原件</button></div>}
      {session&&!openFailed&&!saveFailed&&(error||session.error)&&!waiting&&<div className="kw-onlyoffice-notice" role="alert"><h2>无法打开文档</h2><p>{error||session.error}</p><button className="btn sm" disabled={busy} onClick={()=>editing?void retrySave(session):void open()}>{editing?'重试保存':'重新打开'}</button></div>}
      {session&&!openFailed&&<>
        {!waiting&&!saveFailed&&<div className="kw-onlyoffice-status">{labels[session.phase]??session.phase}{session.converted?` · 新副本：${session.relativeUri}`:''}<span className="spacer"/><span>ONLYOFFICE · 本机</span></div>}
        <iframe ref={frame} key={session.sessionId} className="kw-onlyoffice-frame" hidden={saveFailed} src={session.url} title={`${info.title} · ${editing?'编辑':'阅读'}`} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals" allow="clipboard-read; clipboard-write" referrerPolicy="no-referrer" tabIndex={interactionLocked?-1:0}/>
      </>}
      {showInertHint&&<p className="kw-onlyoffice-inert-hint">对象不可交互；保存时原样恢复</p>}
      {!waiting&&(!session||openFailed)&&(errorText||cancelled||openFailed)&&<div className="kw-onlyoffice-state" role={errorText?'alert':'status'}>
        <h2>{cancelled?'已取消打开':'无法打开文档'}</h2>
        {errorText&&<p>{errorText}</p>}
        {cancelled&&<p className="muted">计时已复位，可随时重新打开。</p>}
        {!busy&&<>
          <button className="btn primary" onClick={()=>void (serviceReady?open():startService())}>重新打开文档</button>
          <button className="btn" onClick={onExport}>下载原件</button>
        </>}
      </div>}
      {!waiting&&!session&&!errorText&&!cancelled&&state&&!state.installed&&<div className="kw-onlyoffice-state">
        <h2>需要安装 ONLYOFFICE</h2><p>在知识库内阅读和编辑 Word、Excel、PowerPoint。插件已统一移至「设置 → 插件管理」，安装后所有知识库共享。</p>
        {!busy&&<button className="btn primary" onClick={onPlugins}>前往设置 → 插件管理</button>}
        <button className="btn" onClick={onExport}>下载原件</button>
      </div>}
      {!waiting&&!session&&!errorText&&!cancelled&&state?.installed&&<div className="kw-onlyoffice-state">
        <h2>文档尚未打开</h2>
        {!busy&&<button className="btn primary" onClick={()=>void (serviceReady?open():startService())}>{serviceReady?'打开文档':'启动文档服务'}</button>}
        <button className="btn" onClick={onExport}>下载原件</button>
      </div>}
    </>}
  </section>;
});
