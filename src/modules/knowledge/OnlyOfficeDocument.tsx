import {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {invoke} from '@/api';
import type {KnowledgeFileInfo} from '@/api';

interface OfficeSession {sessionId:string;url:string;phase:string;error:string;relativeUri:string;hash:string;saved:number;converted:boolean;}
interface OfficeState {installed:boolean;running:boolean;phase?:string;error:string;}
export interface OnlyOfficeHandle { close:()=>Promise<boolean>; }
type Props={libraryId:string;info:KnowledgeFileInfo;editing:boolean;visible:boolean;onCommitted:()=>void;onPlugins:()=>void;onExport:()=>void;};
const labels:Record<string,string>={loading:'正在读取文档…',reading:'阅读',saved:'已保存',dirty:'有未保存修改',saving:'正在保存…',error:'保存或读取失败'};

/** The local HTTP iframe has no Tauri IPC capability. Writes return via a signed
 * callback and are checked by the backend against the original library file. */
export const OnlyOfficeDocument=forwardRef<OnlyOfficeHandle,Props>(function OnlyOfficeDocument({libraryId,info,editing,visible,onCommitted,onPlugins,onExport},ref) {
  const [state,setState]=useState<OfficeState|null>(null),[session,setSession]=useState<OfficeSession|null>(null);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[convert,setConvert]=useState(false);
  const current=useRef<OfficeSession|null>(null),saveCount=useRef(0),request=useRef(0);
  const queue=useRef(Promise.resolve());
  const frame=useRef<HTMLIFrameElement|null>(null),container=useRef<HTMLElement|null>(null);
  const closing=useRef<Promise<boolean>|null>(null);
  const lockInput=(locked:boolean)=>{if(frame.current)frame.current.inert=locked;if(locked)container.current?.focus({preventScroll:true});};
  const committed=useRef(onCommitted);committed.current=onCommitted;
  const extension=info.relativeUri.split('.').pop()?.toLowerCase()??'';
  const legacy=!['docx','xlsx','pptx'].includes(extension);
  useEffect(()=>{let active=true;const read=()=>void invoke<OfficeState>('kb_onlyoffice_state').then(value=>{if(active)setState(value);}).catch(error=>{if(active)setError(String(error));});read();const timer=setInterval(read,2000);return()=>{active=false;clearInterval(timer);};},[visible]);
  useEffect(()=>{if(!session)return;let active=true;let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{const value=await invoke<OfficeSession>('kb_onlyoffice_session',{sessionId:session.sessionId});
      if(!active||current.current?.sessionId!==value.sessionId)return;
      current.current=value;setSession(value);if(value.saved>saveCount.current){saveCount.current=value.saved;committed.current();}
    }catch(error){if(active)setError(String(error));}
    finally{if(active)timer=setTimeout(poll,600);}};
    timer=setTimeout(poll,600);return()=>{active=false;clearTimeout(timer);};},[session?.sessionId]);
  const open=async(copy=false)=>{
    const serial=++request.current;const desiredEditing=editing;
    const task=async()=>{if(serial!==request.current)return;setBusy(true);lockInput(true);setError('');
    try{
      const prior=current.current;
      if(prior){await invoke('kb_onlyoffice_close',{sessionId:prior.sessionId});current.current=null;setSession(null);}
      if(desiredEditing&&legacy&&!copy){setConvert(true);return;}
      const next=await invoke<OfficeSession>('kb_onlyoffice_open',{id:libraryId,noteId:info.noteId,editing:desiredEditing,convertCopy:copy});
      if(serial!==request.current){void invoke('kb_onlyoffice_close',{sessionId:next.sessionId});return;}
      current.current=next;saveCount.current=0;setSession(next);setConvert(false);
    }catch(error){if(serial===request.current)setError(String(error));}finally{if(serial===request.current){lockInput(false);setBusy(false);}}};
    queue.current=queue.current.then(task,task);await queue.current;
  };
  useImperativeHandle(ref,()=>({close:()=>{if(closing.current)return closing.current;lockInput(true);setBusy(true);setError('');const task=(async()=>{try{await queue.current;lockInput(true);const prior=current.current;if(prior){await invoke('kb_onlyoffice_close',{sessionId:prior.sessionId});current.current=null;setSession(null);committed.current();}return true;}catch(error){setError(String(error));return false;}finally{lockInput(false);setBusy(false);closing.current=null;}})();closing.current=task;return task;}}));
  const serviceReady=state?.running===true, serviceFailed=state?.phase==='failed';
  useEffect(()=>{if(visible&&serviceReady)void open();},[visible,serviceReady,editing]);
  const startService=async()=>{setBusy(true);setError('');try{setState(await invoke<OfficeState>('kb_onlyoffice_control',{action:'start'}));}catch(error){setError(String(error));}finally{setBusy(false);}};
  useEffect(()=>()=>{request.current++;const active=current.current;if(active)void invoke('kb_onlyoffice_close',{sessionId:active.sessionId}).catch(()=>{});},[]);
  return <section ref={container} tabIndex={-1} className="kw-onlyoffice" aria-busy={busy} aria-label="ONLYOFFICE 文档" data-phase={session?.phase??'missing'}>
    {busy&&session&&<div className="kw-onlyoffice-block" role="status">正在保存并切换文档…</div>}
    {session&&(error||session.error)&&<div className="kw-onlyoffice-notice" role="alert">{error||session.error}<button className="btn sm" disabled={busy} onClick={()=>{if(editing){void invoke<OfficeSession>('kb_onlyoffice_save',{sessionId:session.sessionId}).then(value=>{current.current=value;setSession(value);setError('');committed.current();}).catch(error=>setError(String(error)));}else void open();}}>{editing?'重试保存':'重新打开'}</button></div>}
    {convert?<div className="kw-onlyoffice-state"><h2>转换副本后编辑</h2><p>{info.title} 将另存为 {['doc','dot','rtf'].includes(extension)?'DOCX':['xls'].includes(extension)?'XLSX':'PPTX'}。转换可能改变排版或格式，旧原件保留；同名新文件已存在时拒绝覆盖。</p>{error&&<p role="alert">{error}</p>}<button className="btn primary" disabled={busy} onClick={()=>void open(true)}>转换并编辑副本</button></div>:session?<><div className="kw-onlyoffice-status" role="status">{labels[session.phase]??session.phase}{session.converted?` · 新副本：${session.relativeUri}`:''}<span className="spacer"/><span>ONLYOFFICE · 本机</span></div><iframe ref={frame} key={session.sessionId} className="kw-onlyoffice-frame" src={session.url} title={`${info.title} · ${editing?'编辑':'阅读'}`} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals" allow="clipboard-read; clipboard-write" referrerPolicy="no-referrer" tabIndex={busy?-1:0}/></>:<div className="kw-onlyoffice-state" role={error||serviceFailed?'alert':'status'}><h2>{state?.phase==='starting'?'本机文档服务正在准备':busy?'正在准备文档…':serviceFailed?'本机文档服务启动失败':error?'无法打开文档':state===null?'正在检查 ONLYOFFICE…':state.installed?'文档尚未打开':'需要安装 ONLYOFFICE'}</h2>{(error||state?.error)&&<p>{error||state?.error}</p>}{state?.phase==='starting'&&<p>服务就绪后自动打开当前文档。</p>}{!busy&&state?.installed&&state.phase!=='starting'&&<><button className="btn primary" onClick={()=>void (serviceReady?open():startService())}>{serviceReady?'重新打开文档':serviceFailed?'重新启动服务':'启动文档服务'}</button> <button className="btn" onClick={onExport}>下载原件</button></>}{!busy&&state&&!state.installed&&<><p>在知识库内阅读和编辑 Word、Excel、PowerPoint。</p><button className="btn primary" onClick={onPlugins}>前往插件</button></>}</div>}
  </section>;
});
