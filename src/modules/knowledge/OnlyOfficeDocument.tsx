import {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {invoke} from '@/api';
import type {KnowledgeFileInfo} from '@/api';

interface OfficeSession {sessionId:string;url:string;phase:string;error:string;relativeUri:string;hash:string;saved:number;converted:boolean;ready:boolean;}
interface OfficeState {installed:boolean;running:boolean;phase?:string;error:string;}
export interface OnlyOfficeHandle { close:()=>Promise<boolean>; }
type Props={libraryId:string;info:KnowledgeFileInfo;editing:boolean;visible:boolean;onCommitted:()=>void;onPlugins:()=>void;onExport:()=>void;};
const labels:Record<string,string>={loading:'正在读取文档…',reading:'阅读',saved:'已保存',dirty:'有未保存修改',saving:'正在保存…',error:'保存或读取失败'};
const closeSession = (session: OfficeSession) => invoke('kb_onlyoffice_close', {sessionId:session.sessionId});

export const OnlyOfficeDocument=forwardRef<OnlyOfficeHandle,Props>(function OnlyOfficeDocument({libraryId,info,editing,visible,onCommitted,onPlugins,onExport},ref) {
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
    if (!visible || serviceReady) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const read=async()=>{
      try { const next=await invoke<OfficeState>('kb_onlyoffice_state'); if(active)setState(next); }
      catch(error){ if(active)setError(String(error)); }
      finally { if(active)timer=setTimeout(read,1000); }
    };
    void read();
    return ()=>{active=false;clearTimeout(timer);};
  },[visible,serviceReady]);

  useEffect(()=>{
    if (!visible || !session || (!editing && session.phase!=='loading')) return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try {
        const next=await invoke<OfficeSession>('kb_onlyoffice_session',{sessionId:session.sessionId});
        if (!active || current.current?.sessionId!==next.sessionId) return;
        const prior=current.current;
        if (prior.phase!==next.phase || prior.error!==next.error || prior.hash!==next.hash || prior.saved!==next.saved || prior.ready!==next.ready) {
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
    setBusy(true);
    setError('');
    const task=(async()=>{
      try {
        await switching.current;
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
    if (!visible || !serviceReady || stopAutoOpen.current || requestedMode.current===editing) return;
    if (pendingId.current) invalidateOpen();
    if (!switching.current && !closing.current) void open();
  },[visible,serviceReady,editing,busy]);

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
    try{setState(await invoke<OfficeState>('kb_onlyoffice_control',{action:'start'}));}
    catch(error){setError(String(error));}
    finally{setBusy(false);}
  };
  const retrySave=async(view:OfficeSession)=>{
    try {
      const next=await invoke<OfficeSession>('kb_onlyoffice_save',{sessionId:view.sessionId});
      if(current.current?.sessionId!==next.sessionId)return;
      current.current=next;
      saveCount.current=next.saved;
      setSession(next);
      setError('');
      committed.current();
    } catch(error){setError(String(error));}
  };
  useEffect(()=>()=>{
    invalidateOpen();
    requestedMode.current=null;
    const active=current.current;
    if(active)void closeSession(active).catch(()=>{});
  },[]);

  const loading=session?.phase==='loading';
  const openFailed=session?.phase==='error'&&!session.ready;
  const statusState=cancelled?'已取消打开':preparing?'正在准备文档…':error||openFailed?'无法打开文档':serviceFailed?'本机文档服务启动失败':serviceStarting||busy?'本机文档服务正在准备':state===null?'正在检查 ONLYOFFICE…':state.installed?'文档尚未打开':'需要安装 ONLYOFFICE';
  const openingHelp=preparing?'正在检查文档及图表。':serviceStarting&&!cancelled?'服务就绪后自动打开当前文档。':'';
  const errorText=error || session?.error || (!cancelled ? state?.error : '');
  return <section ref={container} tabIndex={-1} className="kw-onlyoffice" aria-busy={busy||loading} aria-label="ONLYOFFICE 文档" data-phase={cancelled?'cancelled':preparing?'preparing':session?.phase??'missing'}>
    {busy&&session&&!loading&&!openFailed&&<div className="kw-onlyoffice-block" role="status">正在保存并切换文档…</div>}
    {session&&!openFailed&&(error||session.error)&&<div className="kw-onlyoffice-notice" role="alert">{error||session.error}<button className="btn sm" disabled={busy} onClick={()=>editing?void retrySave(session):void open()}>{editing?'重试保存':'重新打开'}</button></div>}
    {convert ? <div className="kw-onlyoffice-state">
      <h2>转换副本后编辑</h2><p>{info.title} 将另存为 {['doc','dot','rtf'].includes(extension)?'DOCX':['xls'].includes(extension)?'XLSX':'PPTX'}。转换可能改变排版或格式，旧原件保留；同名新文件已存在时拒绝覆盖。</p>
      {error&&<p role="alert">{error}</p>}
      <button className="btn primary" disabled={busy} onClick={()=>void open(true)}>转换并编辑副本</button>
    </div> : session&&!openFailed ? <>
      <div className="kw-onlyoffice-status" role="status">{labels[session.phase]??session.phase}{session.converted?` · 新副本：${session.relativeUri}`:''}<span className="spacer"/><span>ONLYOFFICE · 本机</span></div>
      <iframe ref={frame} key={session.sessionId} className="kw-onlyoffice-frame" src={session.url} title={`${info.title} · ${editing?'编辑':'阅读'}`} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals" allow="clipboard-read; clipboard-write" referrerPolicy="no-referrer" tabIndex={busy||loading?-1:0}/>
      {loading&&<div className="kw-onlyoffice-block"><div className="kw-onlyoffice-state" role="status"><h2>正在读取文档…</h2><p>本机文档服务正在加载正文。</p><button className="btn" onClick={cancel}>取消打开</button></div></div>}
    </> : <div className="kw-onlyoffice-state" role={errorText?'alert':'status'}>
      <h2>{statusState}</h2>
      {errorText&&<p>{errorText}</p>}
      {openingHelp&&<p>{openingHelp}</p>}
      {!cancelled&&(preparing||serviceStarting)&&<button className="btn" onClick={cancel}>取消打开</button>}
      {!busy&&state?.installed&&(cancelled||!serviceStarting)&&<>
        <button className="btn primary" onClick={()=>void (serviceReady?open():startService())}>{serviceReady||cancelled?'重新打开文档':serviceFailed?'重新启动服务':'启动文档服务'}</button>
        <button className="btn" onClick={onExport}>下载原件</button>
      </>}
      {!busy&&state&&!state.installed&&<><p>在知识库内阅读和编辑 Word、Excel、PowerPoint。</p><button className="btn primary" onClick={onPlugins}>前往插件</button></>}
    </div>}
  </section>;
});
