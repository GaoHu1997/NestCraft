import { useState } from 'react';
import Papa from 'papaparse';
import { invoke, type KnowledgeFileData, type KnowledgeFileInfo } from '@/api';
import { columnLabel, parseTable } from './CsvPreview';
interface Draft { rows:string[][]; columns:number; delimiter:string; newline:string; terminal:boolean; base:KnowledgeFileInfo; dirty:boolean; error:string; saving:boolean; }
const drafts=new Map<string,Draft>();
export function CsvEditor({libraryId,info,text,editing,onSaved}:{libraryId:string;info:KnowledgeFileInfo;text:string;editing:boolean;onSaved:(data:KnowledgeFileData)=>void}) {
  const key=libraryId+':'+info.noteId;
  const [,update]=useState(0);const refresh=()=>update(n=>n+1);
  const [page,setPage]=useState(0);
  let draft=drafts.get(key);
  if(draft&&!draft.dirty&&!draft.saving&&draft.base.hash!==info.hash) { drafts.delete(key);draft=undefined; }
  let parseError='';
  if(!draft) {try {const parsed=parseTable(text,/\.tsv$/i.test(info.relativeUri)?'\t':'');draft={...parsed,newline:text.includes('\r\n')?'\r\n':text.includes('\r')?'\r':'\n',terminal:/[\r\n]$/.test(text),base:info,dirty:false,error:'',saving:false};drafts.set(key,draft);}catch(error){parseError=String(error);}}
  if(!draft)return <div className="kf-state" role="alert">无法编辑表格：{parseError}</div>;
  const state=draft;
  const save=async()=>{
    if(!editing||state.saving||!state.dirty)return;
    state.saving=true;state.error='';refresh();
    try {
      const content=Papa.unparse(state.rows,{delimiter:state.delimiter,newline:state.newline,skipEmptyLines:false,escapeFormulae:false})+(state.terminal?state.newline:'');
      const result=await invoke<KnowledgeFileData>('kb_save_csv',{id:libraryId,noteId:state.base.noteId,relativeUri:state.base.relativeUri,expectedHash:state.base.hash,content});
      if(result.info.noteId!==state.base.noteId||result.info.relativeUri!==state.base.relativeUri||!result.info.hash)throw Error('保存结果身份不一致；草稿保留');
      state.base=result.info;state.dirty=false;onSaved(result);
    }catch(error){state.error=String(error);}finally{state.saving=false;refresh();}
  };
  const pages=Math.max(1,Math.ceil(state.rows.length/100));
  return <section className="kf-table-view" aria-label="表格编辑器" data-dirty={state.dirty} onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void save();}}}>
    <div className="kf-tools"><button className="btn sm" disabled={!page} onClick={()=>setPage(n=>n-1)}>上一页</button><span>第 {page+1} / {pages} 页</span><button className="btn sm" disabled={page+1>=pages} onClick={()=>setPage(n=>n+1)}>下一页</button><span>{state.rows.length} 行 · {state.columns} 列</span><span role="status">{state.saving?'保存中…':state.dirty?'有未保存的修改':'已保存'}</span><button className="btn sm primary" disabled={!editing||!state.dirty||state.saving} onClick={()=>void save()}>保存表格</button></div>
    {state.error&&<p className="kw-save-error" role="alert">{state.error}；表格草稿保留。</p>}
    <div className="kf-table-scroll" tabIndex={0} aria-label="表格内容"><table className="kf-table"><thead><tr><th>#</th>{Array.from({length:state.columns},(_,col)=><th key={col}>{columnLabel(col)}</th>)}</tr></thead><tbody>{state.rows.slice(page*100,(page+1)*100).map((row,n)=><tr key={page*100+n}><th>{page*100+n+1}</th>{Array.from({length:state.columns},(_,col)=><td key={col}>{editing?<input aria-label={`${columnLabel(col)}${page*100+n+1}`} value={row[col]??''} disabled={state.saving} onChange={event=>{while(row.length<=col)row.push('');row[col]=event.target.value;state.dirty=true;refresh();}}/>:row[col]??''}</td>)}</tr>)}</tbody></table>{!state.rows.length&&<p className="kf-state">表格为空</p>}</div>
  </section>;
}
