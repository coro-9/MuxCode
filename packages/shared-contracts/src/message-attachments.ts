/** Display receipts only: these never grant access to a file or its bytes. */
export interface MessageAttachmentReceipt {readonly name:string;readonly bytes:number;readonly sha256:string; readonly id?:string; readonly runId?:string; readonly direction?:'inbound'|'generated'; readonly mediaType?:string; readonly invocationId?:string; readonly creationState?:'completed'|'partial';}
export function cleanMessageAttachments(value:unknown):readonly MessageAttachmentReceipt[]|undefined {
 if(!Array.isArray(value))return undefined;
 const rows=value.slice(0,100).flatMap(raw=>{
  if(!raw||typeof raw!=='object')return [];
  const r=raw as Record<string,unknown>;
  return typeof r.name==='string'&&r.name.length>0&&r.name.length<=512&&!/[\x00-\x1f]/.test(r.name)&&typeof r.bytes==='number'&&Number.isSafeInteger(r.bytes)&&r.bytes>=0&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/i.test(r.sha256)?[{name:r.name,bytes:r.bytes,sha256:r.sha256,...(typeof r.id==='string'&&/^[a-f0-9-]{36}$/i.test(r.id)&&typeof r.runId==='string'&&/^[a-f0-9-]{36}$/i.test(r.runId)?{id:r.id,runId:r.runId,direction:r.direction==='generated'?'generated' as const:'inbound' as const,mediaType:typeof r.mediaType==='string'?r.mediaType.slice(0,128):undefined,invocationId:typeof r.invocationId==='string'?r.invocationId.slice(0,256):undefined,creationState:r.creationState==='partial'?'partial' as const:r.direction==='generated'?'completed' as const:undefined}:{})}]:[];
 });return rows.length?rows:undefined;
}
