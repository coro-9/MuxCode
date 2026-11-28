import {conversationOperation} from './conversation-operation.js';
import {outputEligible,outputStamp,type OutputStamp} from './message-files.js';
import {credentialWarning} from './attachments.js';
import { watch, type FSWatcher } from 'node:fs';
import { opendir, lstat, open, realpath } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { diffLines } from 'diff';
import { owned, inside } from './muxboost/owned-paths.js';
import { safeToolText, sanitizeToolActivity, type ToolActivity, type TerminalTask, type TerminalTaskFile, type TerminalActivity, type ObservationReason, type OwnedToolActivity } from '@muse-code-desktop/shared-contracts';
export const TERMINAL_LIMITS = { files: 128, bytes: 2 * 1024 * 1024, fileBytes: 64000, entries: 1024, depth: 5, scanMs: 1500, retained: 6, active: 4, receipts: 100, episodes: 48, admissionMs: 2000, observedFiles:32, observedBytes:32*64000 } as const;
type Version = {
    text: string;
    sha: string;
    at: string;
};
type Scope = {
    conversationId: string;
    taskId: string;
    sessionId: string;
    providerId: string;
    generation: number;
    projectPath: string;
};
type Row = {
    scope: Scope;
    value: TerminalTask;
    outputBefore:Map<string,OutputStamp>;
    fileOutputs?:NonNullable<ReturnType<typeof conversationOperation>>['fileOutputs'];
    before: Map<string, Version>;
    after: Map<string, Version>;
    unavailable: Set<string>;
    watcher?: FSWatcher;
    timer?: ReturnType<typeof setTimeout>;
    dirty: Set<string>;
    serial: Promise<void>;
    closed: boolean;
    finishing?: Promise<void>;
    observed: Set<string>;
    counts:Map<string,{pair:string;added?:number;removed?:number;reason?:string;diff?:string}>;
    timelineOrder:number; providerSequence:number; publicText:string; approvalKeys:Set<string>;resolvedKeys:Set<string>; lastStatus?:TerminalActivity;
};
const excluded = /^(?:node_modules|vendor|dist(?:-.*)?|out|build|target|coverage|temp|tmp|__pycache__|venv)$/i;
export function terminalEligible(path: string): boolean { return path.length <= 512 && path.split('/').length <= TERMINAL_LIMITS.depth + 1 && !path.split('/').some(s => !s || s.startsWith('.') || excluded.test(s) || (/judge/i.test(s)||credentialWarning(s)!==null)) && /\.(?:txt|md|json|csv|ts|tsx|js|jsx|mjs|cjs|py|ps1|html|css|yml|yaml|toml|xml|log|diff|rs|go|java|c|h|cpp|r|pl|pro)$/i.test(path); }
async function version(root: string, path: string): Promise<Version | null> {
    if (!terminalEligible(path) || isAbsolute(path) || path.split('/').some(s => s === '..') || /[\x00-\x1f:]/.test(path))
        throw Error('TERMINAL_PATH');
    const target = resolve(root, path);
    if (!inside(root, target))
        throw Error('TERMINAL_PATH');
    await owned(root, target);
    let info;
    try {
        info = await lstat(target);
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
            return null;
        throw e;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > TERMINAL_LIMITS.fileBytes || !inside(root, await realpath(target)))
        throw Error('TERMINAL_FILE_LIMIT');
    const f = await open(target, 'r');
    try {
        const st = await f.stat();
        if (st.ino !== info.ino || st.dev !== info.dev || st.nlink !== 1 || !st.isFile() || st.size > TERMINAL_LIMITS.fileBytes)
            throw Error('TERMINAL_CHANGED');
        const b = Buffer.alloc(st.size), r = await f.read(b, 0, b.length, 0), after = await f.stat();
        await owned(root, target);
        const latest = await lstat(target);
        if (r.bytesRead !== b.length || after.size !== st.size || after.mtimeMs !== st.mtimeMs || latest.ino !== st.ino || latest.mtimeMs !== st.mtimeMs || b.includes(0))
            throw Error('TERMINAL_CHANGED');
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), sha: createHash('sha256').update(b).digest('hex'), at: new Date().toISOString() };
    }
    finally {
        await f.close();
    }
}
async function snapshot(root: string): Promise<{
    files: Map<string, Version>;
    outputs:Map<string,OutputStamp>;
    complete: boolean;
}> {
    const files = new Map<string, Version>(),outputs=new Map<string,OutputStamp>();
    let bytes = 0, entries = 0, complete = true;
    const began = Date.now();
    async function walk(dir: string, depth: number): Promise<void> {
        const d = join(root, dir);
        await owned(root, d);
        const info = await lstat(d);
        if (!info.isDirectory() || info.isSymbolicLink())
            throw Error('TERMINAL_DIRECTORY');
        const list = await opendir(d, { bufferSize: 32 });
        for await (const item of list) {
            if (++entries > TERMINAL_LIMITS.entries || Date.now() - began > TERMINAL_LIMITS.scanMs || files.size >= TERMINAL_LIMITS.files || bytes >= TERMINAL_LIMITS.bytes) {
                complete = false;
                return;
            }
            if (item.name.startsWith('.') || excluded.test(item.name) || (/judge/i.test(item.name)||credentialWarning(item.name)!==null))
                continue;
            const path = (dir ? dir + '/' : '') + item.name;
            if (item.isSymbolicLink())
                continue;
            if (item.isDirectory()) {
                if (depth < TERMINAL_LIMITS.depth)
                    await walk(path, depth + 1);
                continue;
            }
            if(outputEligible(path))try{const stamp=await outputStamp(root,path);if(stamp)outputs.set(path,stamp);}catch{/* Invalid output never registers. */}
            if (!terminalEligible(path))
                continue;
            try {
                const v = await version(root, path);
                if (v) {
                    if (bytes + Buffer.byteLength(v.text) > TERMINAL_LIMITS.bytes) {
                        complete = false;
                        return;
                    }
                    files.set(path, v);
                    bytes += Buffer.byteLength(v.text);
                }
            }
            catch {
                complete = false;
            }
        }
    }
    try {
        await walk('', 0);
    }
    catch {
        complete = false;
    }
    return { files, outputs, complete };
}
/** Bounded observation only: this module never runs tools, grants approval or changes provider input. */
export class TerminalTasks {
 private starting=new Map<string,Promise<void>>();private disposed=false;private rows=new Map<string,Row>();private listeners=new Set<(id:string)=>void>();
 subscribe(fn:(id:string)=>void){this.listeners.add(fn);return()=>{this.listeners.delete(fn);};}
 private changed(row:Row){row.value.sequence++;for(const fn of this.listeners)try{fn(row.scope.conversationId);}catch{/* display observer cannot affect work */}}
 private trim(){while(this.rows.size>TERMINAL_LIMITS.retained){const old=[...this.rows].find(([,r])=>r.closed);if(!old)break;this.rows.delete(old[0]);}}
 private minimal(scope:Scope):Row {const row:Row={scope:{...scope},value:{...scope,startedAt:new Date().toISOString(),status:'running',sequence:0,files:[],receipts:[],approvals:0,resolvedApprovals:0,limits:['LOCAL_OBSERVATION','BOUNDED_TEXT','OBJECTIVE_UNVERIFIED'],baselineComplete:false,unverifiedFiles:0,observation:{state:'pending'},activities:[],publicTextState:'complete'},outputBefore:new Map(),fileOutputs:conversationOperation()?.fileOutputs,before:new Map(),after:new Map(),unavailable:new Set(),dirty:new Set(),serial:Promise.resolve(),closed:false,observed:new Set(),counts:new Map(),timelineOrder:0,providerSequence:0,publicText:'',approvalKeys:new Set(),resolvedKeys:new Set()};this.rows.set(scope.taskId,row);this.trim();this.changed(row);return row;}
 degraded(scope:Scope,reason:ObservationReason='snapshot-failed'){const row=this.rows.get(scope.taskId)??this.minimal(scope);if(row.closed)return;row.watcher?.close();row.watcher=undefined;if(row.timer)clearTimeout(row.timer);row.timer=undefined;row.value.observation={state:'unavailable',reason};row.value.baselineComplete=false;row.value.added=undefined;row.value.removed=undefined;this.changed(row);}
 start(scope:Scope,signal?:AbortSignal):Promise<void>{if(this.starting.has(scope.taskId))return this.starting.get(scope.taskId)!;if(this.rows.has(scope.taskId))return Promise.resolve();const row=this.minimal(scope);if(this.disposed){this.degraded(scope,'disposed');return Promise.resolve();}if([...this.rows.values()].filter(r=>!r.closed&&r!==row&&r.value.observation?.state!=='unavailable').length>=TERMINAL_LIMITS.active){this.degraded(scope,'busy');return Promise.resolve();}
  const job=this.admit(row,signal).catch(e=>{if(!row.closed)this.degraded(scope,signal?.aborted?'cancelled':String(e).includes('OBSERVATION_TIMEOUT')?'timeout':'snapshot-failed');}).finally(()=>this.starting.delete(scope.taskId));this.starting.set(scope.taskId,job);return job;
 }
 private async admit(row:Row,signal?:AbortSignal){let timer:ReturnType<typeof setTimeout>|undefined;let cancel:()=>void=()=>{};
  const deadline=new Promise<never>((_ok,no)=>{timer=setTimeout(()=>no(Error('OBSERVATION_TIMEOUT')),TERMINAL_LIMITS.admissionMs);cancel=()=>no(Error('OBSERVATION_CANCELLED'));signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();});
  try {const work=(async()=>{const projectPath=await realpath(row.scope.projectPath);await owned(projectPath,projectPath);return{projectPath,initial:await snapshot(projectPath)};})();const {projectPath,initial}=await Promise.race([work,deadline]);
   if(row.closed||this.disposed||signal?.aborted)return;row.scope.projectPath=projectPath;row.outputBefore=initial.outputs;row.before=initial.files;row.after=new Map(initial.files);row.value.baselineComplete=initial.complete;row.value.observation={state:initial.complete?'complete':'partial',...(!initial.complete?{reason:'partial-baseline' as const}:{})};row.value.added=0;row.value.removed=0;
   try {row.watcher=watch(projectPath,{recursive:true,persistent:false},(_kind,name)=>{if(row.closed||!name)return;const p=String(name).replace(/\\/g,'/');if(!terminalEligible(p))return;if(row.dirty.size<128)row.dirty.add(p);else this.limit(row,'WATCHER_BACKLOG');this.schedule(row,75);});row.watcher.on('error',()=>{row.watcher?.close();row.watcher=undefined;row.value.observation={state:'partial',reason:'watcher-unavailable'};this.limit(row,'WATCHER_UNAVAILABLE');this.changed(row);});}catch{row.value.observation={state:'partial',reason:'watcher-unavailable'};this.limit(row,'WATCHER_UNAVAILABLE');}this.changed(row);
  }finally{if(timer)clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
 }
 // One per-task MAIN acceptance clock for public text, tools and verified file observations.
 private order(row:Row){return ++row.timelineOrder;}
 private acceptProvider(row:Row,sequence?:number){if(sequence===undefined)return true;if(!Number.isSafeInteger(sequence)||sequence<=row.providerSequence)return false;row.providerSequence=sequence;return true;}
 private limit(row:Row,code:string){if(!row.value.limits.includes(code)&&row.value.limits.length<16)row.value.limits.push(code);}
 private schedule(row:Row,ms=50){if(!row.timer&&!row.closed&&!row.finishing)row.timer=setTimeout(()=>{row.timer=undefined;row.serial=row.serial.then(()=>this.refresh(row)).catch(()=>{this.limit(row,'REFRESH_FAILED');this.changed(row);});},ms);}
 private async refreshPath(row:Row,p:string):Promise<boolean>{const before=row.after.get(p)?.sha,unavailable=row.unavailable.has(p);if(row.after.size>=TERMINAL_LIMITS.files+TERMINAL_LIMITS.observedFiles&&!row.after.has(p)){if(row.unavailable.size<128)row.unavailable.add(p);this.limit(row,'FILE_TRACKING_LIMIT');return !unavailable;}try{const v=await version(row.scope.projectPath,p);if(row.closed)return false;if(v){let bytes=0;for(const current of row.after.values())bytes+=Buffer.byteLength(current.text);if(bytes-(row.after.has(p)?Buffer.byteLength(row.after.get(p)!.text):0)+Buffer.byteLength(v.text)>TERMINAL_LIMITS.bytes+TERMINAL_LIMITS.observedBytes)throw Error('TERMINAL_TOTAL_LIMIT');row.after.set(p,v);}else row.after.delete(p);row.unavailable.delete(p);}catch{if(row.unavailable.size<128)row.unavailable.add(p);}return before!==row.after.get(p)?.sha||unavailable!==row.unavailable.has(p);}
 private pair(row:Row,p:string,budget:number):TerminalTaskFile {const a=row.before.get(p),b=row.after.get(p);const f:TerminalTaskFile={path:p,before:a?safeToolText(a.text,64000):'',after:b?safeToolText(b.text,64000):'',beforeSha256:a?.sha,sha256:b?.sha,kind:a?.sha===b?.sha?'unchanged':!a?'added':!b?'deleted':'modified',observedAt:b?.at??new Date().toISOString()};f.displayLimited=f.before!==(a?.text??'')||f.after!==(b?.text??'');
  if(row.value.observation?.state==='unavailable'||row.unavailable.has(p)||(!a&&!b&&row.observed.has(p))||(!a&&!row.value.baselineComplete)){f.kind='unverified';f.reason='VERSION_PAIR_UNAVAILABLE';f.before=undefined;f.after=b&&!row.unavailable.has(p)?safeToolText(b.text,64000):undefined;return f;}
  const pair=(a?.sha??'absent')+':'+(b?.sha??'absent');let c=row.counts.get(p);if(c?.pair!==pair){const d=budget>0?diffLines(a?.text??'',b?.text??'',{timeout:budget,maxEditLength:5000}):undefined;c={pair};if(d){c.added=d.reduce((n,x)=>n+(x.added?x.count??0:0),0);c.removed=d.reduce((n,x)=>n+(x.removed?x.count??0:0),0);if(!f.displayLimited)c.diff=d.flatMap(x=>x.value.split('\n').filter((s,i,a)=>i<a.length-1||s).map(s=>(x.added?'+':x.removed?'-':' ')+s)).join('\n').slice(0,64000);}else c.reason='DIFF_BUDGET';if(row.counts.size>=384&&!row.counts.has(p))row.counts.delete(row.counts.keys().next().value!);row.counts.set(p,c);}f.added=c.added;f.removed=c.removed;f.diff=c.diff;if(c.reason){f.kind='unverified';f.reason=c.reason;}else if(f.displayLimited)f.reason='DISPLAY_REDACTED';return f;
 }
 private project(row:Row){const began=Date.now(),files:TerminalTaskFile[]=[];for(const p of new Set([...row.before.keys(),...row.after.keys(),...row.unavailable])){if(row.before.get(p)?.sha===row.after.get(p)?.sha&&!row.unavailable.has(p)&&!row.observed.has(p))continue;files.push(this.pair(row,p,Math.max(0,40-(Date.now()-began))));}
  for(const a of files.filter(f=>f.kind==='added')){const ds=files.filter(f=>f.kind==='deleted'&&f.beforeSha256===a.sha256),as=files.filter(f=>f.kind==='added'&&f.sha256===a.sha256);if(ds.length===1&&as.length===1){a.kind='relocated';a.from=ds[0].path;a.before=ds[0].before;a.beforeSha256=ds[0].beforeSha256;a.added=a.removed=0;a.diff='';a.reason='RELOCATION_UNATTRIBUTED';files.splice(files.indexOf(ds[0]),1);}}
  row.value.files=files;row.value.unverifiedFiles=files.filter(f=>f.kind==='unverified').length;if(row.value.observation?.state==='complete'&&row.value.unverifiedFiles===0&&!row.value.limits.includes('FINAL_SCAN_PARTIAL')){row.value.added=files.reduce((n,f)=>n+(f.added??0),0);row.value.removed=files.reduce((n,f)=>n+(f.removed??0),0);}else{row.value.added=row.value.removed=undefined;}
 }
 private activityRow(row:Row,p:string,invocationId?:string):TerminalActivity {let episode=[...(row.value.activities??[])].reverse().find(a=>a.kind==='file'&&a.path===p&&!a.endedAt&&a.invocationId===invocationId);if(!episode){if(!invocationId)for(const a of row.value.activities??[])if(a.kind==='file'&&!a.endedAt&&!a.invocationId&&a.path!==p){a.endedAt=new Date().toISOString();a.state='completed';}episode={id:row.scope.taskId+':file:'+this.order(row),order:row.timelineOrder,kind:'file',path:p,invocationId,startedAt:new Date().toISOString(),state:'live',revision:0,provenance:'local-disk'};this.addEpisode(row,episode);}return episode;}
 private addEpisode(row:Row,a:TerminalActivity){const list=row.value.activities??=[];if(list.length>=TERMINAL_LIMITS.episodes){this.limit(row,'ACTIVITY_RETENTION');row.value.publicTextState='limited';const i=list.findIndex(x=>x.endedAt);if(i>=0){if(list[i].kind==='status')row.value.publicTextState='limited';list.splice(i,1);}else{this.limit(row,'ACTIVE_ACTIVITY_LIMIT');row.value.publicTextState='limited';return;}}list.push(a);row.lastStatus=undefined;}
 private updateFileEpisode(row:Row,p:string,explicitInvocation?:string){const receipt=explicitInvocation?row.value.receipts.find(x=>x.invocationId===explicitInvocation):[...row.value.receipts].reverse().find(x=>x.state==='running'&&[...(x.files??[]),...(x.changedFiles??[]).map(f=>f.path)].some(f=>this.relativePath(row,f)===p));const a=this.activityRow(row,p,receipt?.invocationId);const f=row.value.files.find(x=>x.path===p)??this.pair(row,p,10);if(a.file?.sha256===f.sha256&&a.file?.beforeSha256===f.beforeSha256&&a.file?.kind===f.kind&&a.file?.reason===f.reason)return;// A revision accepted after public prose must not rewrite that earlier chronological slot.
  const intervening=(row.value.activities??[]).some(x=>x.id!==a.id&&(x.updatedOrder??x.order)>(a.updatedOrder??a.order));
  if(a.file&&intervening){a.endedAt=new Date().toISOString();a.state='completed';const next=this.activityRow(row,p,receipt?.invocationId);next.file={...f};next.revision=1;next.updatedOrder=this.order(row);}else{a.file={...f};a.revision=(a.revision??0)+1;a.updatedOrder=this.order(row);}row.lastStatus=undefined;if(receipt&&receipt.state!=='running'){a.state=receipt.state==='failed'?'failed':receipt.state==='stopped'?'stopped':'completed';a.endedAt=new Date().toISOString();}}
 private async refresh(row:Row){const paths=[...row.dirty];row.dirty.clear();let changed=false;for(const p of paths){if(row.closed)return;changed=await this.refreshPath(row,p)||changed;row.observed.add(p);}if(changed||paths.some(p=>!(row.value.activities??[]).some(a=>a.kind==='file'&&a.path===p))){this.project(row);for(const p of paths)this.updateFileEpisode(row,p);this.changed(row);}}
 private relativePath(row:Row,p:string){return(isAbsolute(p)?relative(row.scope.projectPath,p):p).replace(/\\/g,'/');}
 activity(taskId:string,sessionId:string,value:ToolActivity,sourceSequence?:number){const row=this.rows.get(taskId),a=sanitizeToolActivity(value);if(!row||row.closed||row.finishing||row.scope.sessionId!==sessionId||!a||!this.acceptProvider(row,sourceSequence))return;row.lastStatus=undefined;const old=row.value.receipts.find(x=>x.invocationId===a.invocationId);if(old&&old.state!=='running'&&a.state==='running')return;
  const merge=(key:'output'|'stdout'|'stderr')=>a[key]===undefined?old?.[key]:a.appendOutput?((old?.[key]??'')+a[key]).slice(-20000):a[key];
  const receipt={...old,...a,command:a.command??old?.command,cwd:a.cwd??old?.cwd,files:a.files??old?.files,changedFiles:a.changedFiles??old?.changedFiles,exitCode:a.exitCode??old?.exitCode,outcome:a.outcome??old?.outcome,durationMs:a.durationMs??old?.durationMs,output:merge('output'),stdout:merge('stdout'),stderr:merge('stderr'),conversationId:row.scope.conversationId,runId:taskId,providerId:row.scope.providerId,generation:row.scope.generation} as OwnedToolActivity;row.value.receipts=[...row.value.receipts.filter(x=>x.invocationId!==a.invocationId),receipt].slice(-TERMINAL_LIMITS.receipts);
  if(a.kind!=='files'){let episode=(row.value.activities??[]).find(x=>(x.kind==='command'||x.kind==='tool')&&x.invocationId===a.invocationId);if(!episode){episode={id:taskId+':command:'+this.order(row),order:row.timelineOrder,kind:a.kind==='terminal'?'command':'tool',invocationId:a.invocationId,startedAt:new Date().toISOString(),state:'live',provenance:'provider-event'};this.addEpisode(row,episode);}episode.updatedOrder=this.order(row);episode.receipt=receipt;episode.state=a.state==='running'?'live':a.state==='failed'?'failed':a.state==='stopped'?'stopped':a.state==='completed'?'completed':'unavailable';if(a.state!=='running')episode.endedAt=new Date().toISOString();}
  for(const raw of[...(receipt.files??[]),...(receipt.changedFiles??[]).map(f=>f.path)]){const p=this.relativePath(row,raw);if(terminalEligible(p)&&row.dirty.size<128){row.dirty.add(p);row.observed.add(p);if(a.state==='running'&&(row.before.has(p)||row.after.has(p)))this.updateFileEpisode(row,p,a.invocationId);}}
  if(['completed','failed','stopped'].includes(a.state)&&row.fileOutputs){row.serial=row.serial.then(()=>row.fileOutputs!({...row.scope,startedAt:row.value.startedAt},receipt,row.outputBefore,row.value.baselineComplete)).catch(()=>this.limit(row,'OUTPUT_REGISTRATION_UNAVAILABLE'));}
  if(a.state!=='running'){const paths=[...(receipt.files??[]),...(receipt.changedFiles??[]).map(f=>f.path)].map(p=>this.relativePath(row,p)).filter(terminalEligible);row.serial=row.serial.then(async()=>{for(const p of paths){await this.refreshPath(row,p);row.dirty.delete(p);row.observed.add(p);}this.project(row);for(const p of paths)this.updateFileEpisode(row,p,a.invocationId);for(const episode of row.value.activities??[])if(episode.kind==='file'&&episode.invocationId===a.invocationId&&!episode.endedAt){episode.endedAt=new Date().toISOString();episode.state=a.state==='failed'?'failed':a.state==='stopped'?'stopped':'completed';}this.changed(row);}).catch(()=>this.limit(row,'FILE_RECEIPT_UNAVAILABLE'));}
  this.schedule(row);this.changed(row);
 }
 publicText(taskId:string,sessionId:string,text:string,sourceSequence?:number){const row=this.rows.get(taskId);if(!row||row.closed||row.finishing||row.scope.sessionId!==sessionId||!this.acceptProvider(row,sourceSequence)||!text)return;
  if(row.value.publicTextState!=='complete')return;
  // Exact public bytes only. If retention/redaction prevents exact coverage, render the ordinary full response once.
  if(row.publicText.length+text.length>64000||safeToolText(text,64000)!==text){row.value.publicTextState='limited';this.limit(row,'PUBLIC_TEXT_UNAVAILABLE');this.changed(row);return;}
  row.publicText+=text;let a=row.lastStatus;if(!a){a={id:taskId+':public:'+this.order(row),order:row.timelineOrder,kind:'status',startedAt:new Date().toISOString(),state:'live',text:'',provenance:'provider-event'};this.addEpisode(row,a);row.lastStatus=a;}
  a.text=(a.text??'')+text;a.updatedOrder=this.order(row);this.changed(row);
 }
 finalText(taskId:string,sessionId:string,text:string,sourceSequence?:number){const row=this.rows.get(taskId);if(!row||row.closed||row.finishing||row.scope.sessionId!==sessionId||!this.acceptProvider(row,sourceSequence))return;
  if(row.value.publicTextState!=='complete')return;
  if(text.startsWith(row.publicText)){const tail=text.slice(row.publicText.length);if(tail)this.publicText(taskId,sessionId,tail);}else{row.value.publicTextState='replaced';this.limit(row,'PUBLIC_TEXT_REPLACED');this.changed(row);}
 }
 approval(taskId:string,sessionId:string,resolved:boolean,id?:string){const row=this.rows.get(taskId);if(!row||row.closed||row.scope.sessionId!==sessionId)return;const key=id??'unkeyed-'+(resolved?row.resolvedKeys.size:row.approvalKeys.size);if(resolved){if(row.approvalKeys.has(key))row.resolvedKeys.add(key);else this.limit(row,'UNMATCHED_APPROVAL_RESOLUTION');}else row.approvalKeys.add(key);row.value.approvals=row.approvalKeys.size;row.value.resolvedApprovals=row.resolvedKeys.size;this.changed(row);}
 finish(taskId:string,sessionId:string,status:'completed'|'stopped'|'failed'):Promise<void>{const row=this.rows.get(taskId);if(!row||row.closed||row.scope.sessionId!==sessionId)return Promise.resolve();return row.finishing??=this.settle(row,status);}
 private async settle(row:Row,status:'completed'|'stopped'|'failed'){row.watcher?.close();row.watcher=undefined;if(row.timer)clearTimeout(row.timer);row.timer=undefined;await row.serial;
  if(row.value.observation?.state!=='unavailable'&&row.value.observation?.state!=='pending'){const final=await snapshot(row.scope.projectPath);for(const p of new Set([...row.before.keys(),...row.after.keys(),...final.files.keys(),...row.dirty]))await this.refreshPath(row,p);if(!final.complete)this.limit(row,'FINAL_SCAN_PARTIAL');this.project(row);for(const f of row.value.files)if(!(row.value.activities??[]).some(a=>a.path===f.path&&a.file?.sha256===f.sha256))this.updateFileEpisode(row,f.path);}
  else if(row.value.observation?.state==='pending'){row.value.observation={state:'unavailable',reason:'cancelled'};row.value.added=row.value.removed=undefined;}
  row.dirty.clear();row.closed=true;row.value.status=status;row.value.endedAt=new Date().toISOString();for(const a of row.value.activities??[])if(!a.endedAt){a.endedAt=row.value.endedAt;a.state=status==='completed'?'completed':status;}this.changed(row);this.trim();
 }
 latest(conversationId:string):TerminalTask|null{const r=[...this.rows.values()].filter(r=>r.scope.conversationId===conversationId).at(-1);return r?structuredClone(r.value):null;}
 list(conversationId:string,versions:Readonly<Record<string,number>>={}):TerminalTask[]{return[...this.rows.values()].filter(r=>r.scope.conversationId===conversationId&&versions[r.value.taskId]!==r.value.sequence).map(r=>structuredClone(r.value));}
 taskForSession(sessionId:string){return[...this.rows.values()].find(r=>!r.closed&&r.scope.sessionId===sessionId)?.scope.taskId;}
 get activeWatchers(){return[...this.rows.values()].filter(r=>r.watcher).length;}
 dispose(){this.disposed=true;for(const r of this.rows.values()){r.closed=true;r.watcher?.close();r.watcher=undefined;if(r.timer)clearTimeout(r.timer);r.timer=undefined;}this.listeners.clear();this.rows.clear();}
}
export const terminalTasks=new TerminalTasks();
