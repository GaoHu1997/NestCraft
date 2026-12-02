// FEAT017 writes before openObject; FEAT016 consumes only after a scoped local read.
// This is a navigation selector, never authority, approval or a remote action.
export interface DeploymentSelection { requestId:string; hostId:string; planId:string; jobId:string; projectId:string; sessionId:string }
const key="nestcraft.deployment.selection.v1";
const activeKey=(hostId:string)=>`${key}.active:${encodeURIComponent(hostId)}`;
const fields=(r:DeploymentSelection)=>[r.requestId,r.hostId,r.planId,r.jobId,r.projectId,r.sessionId];
function parse(raw:string|null):DeploymentSelection|null {
  if(!raw)return null;
  try {const r=JSON.parse(raw) as DeploymentSelection;return r&&fields(r).every(x=>typeof x==="string"&&x.length>0&&x.length<=128)?r:null;}catch{return null;}
}
export const sameDeploymentSelection=(a:DeploymentSelection|null,b:DeploymentSelection|null):boolean=>!!a&&!!b&&fields(a).every((x,i)=>x===fields(b)[i]);
const listeners=new Set<()=>void>();
export function requestDeploymentSelection(request:DeploymentSelection):void {
  if(!parse(JSON.stringify(request)))throw Error("invalid_deployment_selection");
  localStorage.setItem(key,JSON.stringify(request)); // fail visibly if persistence unavailable
  listeners.forEach(f=>f());
}
export function peekDeploymentSelection():DeploymentSelection|null {
  const raw=localStorage.getItem(key);if(!raw)return null;
  return parse(raw);
}
// A selected task remains readonly after the one-shot request is consumed. On
// refresh it is only a selector and must pass the local ledger query again.
export function deploymentEntry(hostId:string):{selection:DeploymentSelection|null;blocked:boolean} {
  try {
    const raw=localStorage.getItem(key),pending=parse(raw);
    if(raw&&!pending)return {selection:null,blocked:true};
    if(pending?.hostId===hostId)return {selection:pending,blocked:true};
    const saved=localStorage.getItem(activeKey(hostId)),selection=parse(saved);
    return {selection:selection?.hostId===hostId?selection:null,blocked:!!saved};
  }catch{return {selection:null,blocked:true};} // persistence failure never authorizes SSH
}
export function retainDeploymentSelection(selection:DeploymentSelection):boolean {
  if(!sameDeploymentSelection(deploymentEntry(selection.hostId).selection,selection))return false;
  localStorage.setItem(activeKey(selection.hostId),JSON.stringify(selection));
  const pending=peekDeploymentSelection();
  if(sameDeploymentSelection(pending,selection))consumeDeploymentSelection(selection.requestId);
  return true;
}
export function consumeDeploymentSelection(requestId:string):boolean {
  if(peekDeploymentSelection()?.requestId!==requestId)return false;localStorage.removeItem(key);return true;
}
export function subscribeDeploymentSelection(listener:()=>void):()=>void {
  const onStorage=(event:StorageEvent)=>{if(event.key===null||event.key===key||event.key?.startsWith(`${key}.active:`))listener();};
  listeners.add(listener);window.addEventListener("storage",onStorage);return()=>{listeners.delete(listener);window.removeEventListener("storage",onStorage);};
}
