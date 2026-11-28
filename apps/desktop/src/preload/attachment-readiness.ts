export type ReadyScope={token:string;kind?:'conversation'|'draft'};
export class AttachmentReadiness<T extends ReadyScope>{
 private ready:{epoch:string|null;scope:T|null}|undefined;
 private pending:Promise<T|null>|undefined;
 private sequence=0;
 constructor(private epoch:()=>Promise<string|null>){}
 async open(request:()=>Promise<T|null>):Promise<T|null>{
  const sequence=++this.sequence,epoch=await this.epoch();
  if(sequence!==this.sequence)throw Error('ATTACH_SCOPE_STALE');
  const job=request();this.pending=job;
  try{const scope=await job;if(sequence!==this.sequence||await this.epoch()!==epoch)throw Error('ATTACH_SCOPE_STALE');this.ready={epoch,scope};return scope;}
  finally{if(this.pending===job)this.pending=undefined;}
 }
 async token(){
  const pending=this.pending;if(pending)try{await pending;}catch{/* A rejected proposal does not destroy committed readiness. */}
  const ready=this.ready;if(!ready?.scope||await this.epoch()!==ready.epoch)throw Error('ATTACH_OWNER');return ready.scope.token;
 }
 /** Only attach:commitDraft may carry the previous draft scope across creation.
  * MAIN verifies the exact native draft origin, new owner, and single adoption.
  * Ordinary file operations continue to require the current epoch in token(). */
 async draftAdoptionToken(){
  const pending=this.pending;if(pending)try{await pending;}catch{}
  const ready=this.ready;
  if(ready?.scope?.kind!=='draft')throw Error('ATTACH_OWNER');
  this.ready=undefined;
  return ready.scope.token;
 }
}
