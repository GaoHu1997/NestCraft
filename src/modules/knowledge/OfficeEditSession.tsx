import { useState } from 'react';
import { invoke } from '@/api';
export interface OfficeSession { sessionId:string;libraryId:string;noteId:string;relativeUri:string;expectedHash:string;workingPath:string; }
const sessions=new Map<string,OfficeSession>();
export function OfficeEditSession({libraryId,noteId,onCommitted,onClose}:{libraryId:string;noteId:string;onCommitted:()=>void;onClose:()=>void}) {
  const key=libraryId+':'+noteId;
  const [session,setSession]=useState<OfficeSession|null>(sessions.get(key)??null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const open=async()=>{setBusy(true);setError('');try{const next=await invoke<OfficeSession>('kb_office_edit_open',{id:libraryId,noteId});sessions.set(key,next);setSession(next);setNotice('已打开工作副本。在本机编辑器保存后，再提交回知识库。');}catch(error){setError(String(error));}finally{setBusy(false);}};
  const commit=async()=>{if(!session)return;setBusy(true);setError('');try{const result=await invoke<{hash:string}>('kb_office_edit_commit',{sessionId:session.sessionId});session.expectedHash=result.hash;setNotice('已保存回知识库，可返回阅读查看最新版本。');onCommitted();}catch(error){setError(String(error));}finally{setBusy(false);}};
  const close=async()=>{if(!session){onClose();return;}setBusy(true);setError('');try{await invoke('kb_office_edit_close',{sessionId:session.sessionId});sessions.delete(key);setSession(null);onClose();}catch(error){setError(String(error));}finally{setBusy(false);}};
  return <section className="kw-edit-session" aria-label="Office 编辑工作副本"><h2>在本机编辑 Office 文档</h2><p>打开独立工作副本，在本机编辑器中修改、保存并关闭文档，然后点击“保存回知识库”。提交时校验原件版本；发生冲突时保留工作副本。</p><div className="row"><button className="btn primary" disabled={busy} onClick={()=>void open()}>{session?'打开工作副本':'创建并打开工作副本'}</button><button className="btn primary" disabled={busy||!session} onClick={()=>void commit()}>保存回知识库</button><button className="btn" disabled={busy} onClick={()=>void close()}>结束编辑</button></div>{busy&&<p role="status">正在处理…</p>}{notice&&<p role="status">{notice}</p>}{error&&<p className="kw-error-text" role="alert">{error}</p>}{session&&<><p>工作副本：{session.workingPath}</p><p>结束编辑后保留副本，可用于恢复未提交的内容。</p></>}</section>;
}
