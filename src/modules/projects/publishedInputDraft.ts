import type { PublishedInputSelection } from "@/api/artifact-publication-contract";
type Draft={previewHash:string;selections:PublishedInputSelection[];choices:Record<string,string>;historical:Record<string,boolean>;notes:string;scopeAcknowledged?:boolean};
const validId=(x:unknown)=>typeof x==="string"&&x.length>0&&x.length<=256&&x.trim()===x&&!/[\u0000-\u001f\u007f-\u009f]/.test(x);
export function readPublishedInputDraft(key:string,previewHash:string):{value:Draft|null;stale:boolean;error:string|null}{
 try{const raw=localStorage.getItem(`nestcraft:published-input-draft:${key}`);if(!raw)return{value:null,stale:false,error:null};if(raw.length>1024*1024)return{value:null,stale:false,error:"已保存的前置输入草稿超过安全上限，暂不使用。"};
  const x:unknown=JSON.parse(raw);if(!x||typeof x!=="object"||Array.isArray(x))return{value:null,stale:false,error:"前置输入草稿格式无效，需重新选择。"};const d=x as Record<string,unknown>;
  if(Object.keys(d).sort().join(",")!==["choices","historical","notes","previewHash","selections",...(d.scopeAcknowledged===undefined?[]:["scopeAcknowledged"])].sort().join(",")||(d.scopeAcknowledged!==undefined&&typeof d.scopeAcknowledged!=="boolean")||typeof d.previewHash!=="string"||!/^sha256:[a-f0-9]{64}$/.test(d.previewHash)||!Array.isArray(d.selections)||!d.selections.every(s=>{
    if(!s||typeof s!=="object"||Array.isArray(s))return false;const v=s as Record<string,unknown>;
    return Object.keys(v).sort().join(",")===["artifactKey","expectedPublicationHash","expectedRevision","historicalAcknowledged","predecessorStoryId","publicationId","successorStoryId"].sort().join(",")&&validId(v.successorStoryId)&&validId(v.predecessorStoryId)&&validId(v.artifactKey)&&validId(v.publicationId)&&typeof v.expectedPublicationHash==="string"&&/^sha256:[a-f0-9]{64}$/.test(v.expectedPublicationHash)&&typeof v.expectedRevision==="string"&&/^sha256:[a-f0-9]{64}$/.test(v.expectedRevision)&&typeof v.historicalAcknowledged==="boolean";
  })||!d.choices||typeof d.choices!=="object"||Array.isArray(d.choices)||!Object.entries(d.choices).every(([k,v])=>validId(k)&&(v===""||validId(v)))||!d.historical||typeof d.historical!=="object"||Array.isArray(d.historical)||!Object.entries(d.historical).every(([k,v])=>validId(k)&&typeof v==="boolean")||typeof d.notes!=="string"||d.notes.length>2000)return{value:null,stale:false,error:"前置输入草稿格式无效，需重新选择。"};
  if(d.previewHash!==previewHash)return{value:null,stale:true,error:null};return{value:d as unknown as Draft,stale:false,error:null};
 }catch{return{value:null,stale:false,error:"本机草稿不可读取。准备时仍须先严格持久化完整原请求。"}}
}
export function savePublishedInputDraft(key:string,value:Draft){try{const raw=JSON.stringify(value);if(raw.length>1024*1024)throw new Error("草稿超过安全上限。");localStorage.setItem(`nestcraft:published-input-draft:${key}`,raw);return null}catch(error){return error instanceof Error?error.message:"草稿无法保存在本机。"}}
export type PublishedInputDraft=Draft;
