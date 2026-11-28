import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';import {setTimeout as delay} from 'node:timers/promises';import {EventEmitter} from 'node:events';
import {TerminalTasks} from './terminal-tasks.js';import {AttachmentStore,credentialWarning} from './attachments.js';import {observeMediaEscape} from './media-escape.js';
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const temp=()=>mkdtempSync(join(tmpdir(),'c03-post-review-'));
const scope=(projectPath:string)=>({conversationId:randomUUID(),taskId:randomUUID(),sessionId:randomUUID(),providerId:'codex',generation:1,projectPath});
async function until(fn:()=>boolean){for(let i=0;i<100;i++){if(fn())return;await delay(20);}assert.ok(fn(),'bounded observation deadline');}
test('G09 real disk A1/A2 while running, P2 between files, real stdout before exit, P3 and canonical accepted order',async()=>{
 const dir=temp(),t=new TerminalTasks(),s=scope(dir);let child:ReturnType<typeof spawn>|undefined;
 try{
  writeFileSync(join(dir,'a.ts'),'old\n');writeFileSync(join(dir,'b.py'),'old\n');await t.start(s);
  t.publicText(s.taskId,s.sessionId,'P1 public\n',1);
  t.activity(s.taskId,s.sessionId,{kind:'files',state:'running',invocationId:'a',title:'Actual fixture write A',files:['a.ts']},2);
  writeFileSync(join(dir,'a.ts'),'A1 actual\n');await until(()=>t.latest(s.conversationId)!.activities!.some(a=>a.file?.sha256===sha('A1 actual\n')));
  const a1=t.latest(s.conversationId)!.activities!.find(a=>a.file?.sha256===sha('A1 actual\n'))!;
  writeFileSync(join(dir,'a.ts'),'A2 actual\nplus\n');await until(()=>t.latest(s.conversationId)!.activities!.some(a=>a.file?.sha256===sha('A2 actual\nplus\n')));
  const a2=t.latest(s.conversationId)!.activities!.find(a=>a.file?.sha256===sha('A2 actual\nplus\n'))!;
  assert.equal(a2.id,a1.id);assert.ok(a2.revision!>a1.revision!);assert.equal(a2.state,'live');assert.equal(t.latest(s.conversationId)!.receipts[0].state,'running');
  t.activity(s.taskId,s.sessionId,{kind:'files',state:'completed',invocationId:'a',title:'A completed',files:['a.ts']},3);await delay(80);
  t.publicText(s.taskId,s.sessionId,'P2 public\n',4);
  t.activity(s.taskId,s.sessionId,{kind:'files',state:'running',invocationId:'b',title:'Actual fixture write B',files:['b.py']},5);
  writeFileSync(join(dir,'b.py'),'B actual\n');await until(()=>t.latest(s.conversationId)!.activities!.some(a=>a.file?.sha256===sha('B actual\n')));
  t.activity(s.taskId,s.sessionId,{kind:'files',state:'completed',invocationId:'b',title:'B completed',files:['b.py']},6);await delay(80);
  t.activity(s.taskId,s.sessionId,{kind:'terminal',state:'running',invocationId:'cmd',title:'Fixed local Node fixture'},7);
  let output='',exitKnown=false,liveOutput=false,sequence=8;
  child=spawn(process.execPath,['-e',"const fs=require('fs'),a=fs.readFileSync('a.ts','utf8');if(!a.includes('A2 actual'))process.exit(2);process.stdout.write('REAL_CHILD_PROGRESS\\n');setTimeout(()=>{process.stdout.write('REAL_CHILD_END\\n')},150)"],{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout!.on('data',b=>{assert.equal(exitKnown,false);output+=String(b);t.activity(s.taskId,s.sessionId,{kind:'terminal',state:'running',invocationId:'cmd',title:'Fixed child output',stdout:String(b),appendOutput:true},sequence++);liveOutput=t.latest(s.conversationId)!.activities!.some(a=>a.receipt?.stdout?.includes('REAL_CHILD_PROGRESS'))??false;});
  const exit=await new Promise<number|null>((yes,no)=>{child!.once('error',no);child!.once('close',yes);});exitKnown=true;assert.equal(exit,0);assert.equal(liveOutput,true);
  t.activity(s.taskId,s.sessionId,{kind:'terminal',state:'completed',invocationId:'cmd',title:'Fixed child exit',exitCode:exit!},sequence++);
  t.publicText(s.taskId,s.sessionId,'P3 public',sequence++);t.finalText(s.taskId,s.sessionId,'P1 public\nP2 public\nP3 public',sequence++);await t.finish(s.taskId,s.sessionId,'completed');
  const v=t.latest(s.conversationId)!,events=v.activities!;
  assert.deepEqual(events.map(a=>a.kind==='status'?a.text:a.kind==='file'?a.path:a.kind),['P1 public\n','a.ts','P2 public\n','b.py','command','P3 public']);
  assert.ok(events.every((a,i)=>i===0||a.order>events[i-1].order));assert.equal(new Set(events.map(a=>a.id)).size,events.length);
  assert.equal(v.publicTextState,'complete');assert.equal(events[1].file!.sha256,sha(readFileSync(join(dir,'a.ts'),'utf8')));assert.equal(t.activeWatchers,0);assert.ok(output.includes('REAL_CHILD_END'));
 }finally{if(child?.exitCode===null)await new Promise<void>(r=>child!.once('close',()=>r()));t.dispose();rmSync(dir,{recursive:true,force:true});}
});
test('G09 duplicates/stale source events, wrong session, Stop and two runs do not duplicate text or cross owners',async()=>{
 const dir=temp(),t=new TerminalTasks(),s=scope(dir),other=scope(dir);try{await t.start(s);await t.start(other);t.publicText(s.taskId,s.sessionId,'once',10);t.publicText(s.taskId,s.sessionId,'once',10);t.publicText(s.taskId,s.sessionId,'stale',9);t.publicText(s.taskId,'foreign','wrong',11);t.publicText(other.taskId,other.sessionId,'other',1);await t.finish(s.taskId,s.sessionId,'stopped');t.publicText(s.taskId,s.sessionId,'late',20);assert.equal(t.latest(s.conversationId)!.activities!.filter(a=>a.kind==='status').map(a=>a.text).join(''),'once');assert.equal(t.latest(other.conversationId)!.activities![0].text,'other');assert.equal(t.latest(s.conversationId)!.status,'stopped');await t.finish(other.taskId,other.sessionId,'failed');assert.equal(t.activeWatchers,0);}finally{t.dispose();rmSync(dir,{recursive:true,force:true});}
});
test('G09 late-final-only control invents no interim updates; replaced/limited prose is declared',async()=>{
 const dir=temp(),t=new TerminalTasks(),s=scope(dir);try{await t.start(s);t.activity(s.taskId,s.sessionId,{kind:'terminal',state:'completed',invocationId:'cmd',title:'Actual no-output fixture'},1);assert.equal(t.latest(s.conversationId)!.activities!.some(a=>a.kind==='status'),false);t.finalText(s.taskId,s.sessionId,'only final',2);assert.equal(t.latest(s.conversationId)!.activities!.at(-1)!.text,'only final');t.finalText(s.taskId,s.sessionId,'replacement final',3);assert.equal(t.latest(s.conversationId)!.publicTextState,'replaced');await t.finish(s.taskId,s.sessionId,'completed');const b=scope(dir);await t.start(b);t.publicText(b.taskId,b.sessionId,'x'.repeat(64001),1);assert.equal(t.latest(b.conversationId)!.publicTextState,'limited');await t.finish(b.taskId,b.sessionId,'completed');}finally{t.dispose();rmSync(dir,{recursive:true,force:true});}
});
test('G09 a later revision after public text gets a new chronological file slot without rewriting the old snapshot',async()=>{
 const dir=temp(),t=new TerminalTasks(),s=scope(dir);try{writeFileSync(join(dir,'a.ts'),'old\n');await t.start(s);t.activity(s.taskId,s.sessionId,{kind:'files',state:'running',invocationId:'a',title:'Actual A',files:['a.ts']},1);writeFileSync(join(dir,'a.ts'),'first\n');await until(()=>t.latest(s.conversationId)!.files.some(f=>f.sha256===sha('first\n')));t.publicText(s.taskId,s.sessionId,'between',2);writeFileSync(join(dir,'a.ts'),'second\n');await until(()=>t.latest(s.conversationId)!.activities!.filter(a=>a.kind==='file').length===2);const a=t.latest(s.conversationId)!.activities!;assert.equal(a[0].file!.after,'first\n');assert.equal(a[1].text,'between');assert.equal(a[2].file!.after,'second\n');await t.finish(s.taskId,s.sessionId,'stopped');}finally{t.dispose();rmSync(dir,{recursive:true,force:true});}
});
const historical=['.npmrc','.pypirc','.netrc','.envrc','id_dsa','id_ecdsa','cert.p12','cert.pfx','key.asc','credentials.txt','credentials','passwd','id_rsa.','id_rsa ','.env ','id_ed25519.','id_rsa\uFEFF','id_rsa\u00AD','id_\u200Brsa'];
const restored=['github_token.txt','oauth_token','my-api-token.json','api-key.txt','apikey','db_password.txt','secret_token.txt','mytoken.txt'];
const extended=['credentials.xml','credentials.xml.bak','secrets.xml','service-account.json','gcloud-service-key.json','keystore.jks','truststore.keystore','id.ppk','client.ovpn','npmrc','env.production','ıd_rsa'];
const benign=['tokenizer.ts','mytoken.log','passwords.md','auth.ts','authorization.ts','credentials-policy.test.ts','token-policy.test.ts','monkey.ts'];
test('NR01 historical + restored + extended names deny, benign source stays usable, Unicode/Windows classification only',()=>{
 for(const name of [...historical,...restored,...extended]){assert.ok(credentialWarning(name),name);assert.ok(credentialWarning(name.toUpperCase()),name);assert.ok(credentialWarning(name+' .'),name);}
 for(const name of benign)assert.equal(credentialWarning(name),null,name);
 assert.ok(credentialWarning('ｉｄ＿ｒｓａ'));assert.ok(credentialWarning('id_\u200Brsa'));assert.ok(credentialWarning('C:/synthetic/.ssh/config'));
});
test('NR01 intake/reload/canonical-label spoofing and exact final dispatch deny; local preview remains distinct',async()=>{
 const dir=temp(),store=new AttachmentStore();try{store.init(join(dir,'store'));const file=join(dir,'github_token.txt');writeFileSync(file,'BENIGN_CANARY_NOT_SECRET');const d=store.stageFile(file,'owner','notes.txt');assert.ok(d.warning);assert.equal(store.previewText(d.id).text,'BENIGN_CANARY_NOT_SECRET');await assert.rejects(()=>store.dispatchText(d.id),/ATTACH_CREDENTIAL_NAME/);const meta=join(dir,'store',d.id+'.json'),raw=JSON.parse(readFileSync(meta,'utf8'));delete raw.warning;raw.displayName='safe.txt';writeFileSync(meta,JSON.stringify(raw));assert.ok(store.describe(d.id).warning);await assert.rejects(()=>store.dispatchText(d.id),/ATTACH_CREDENTIAL_NAME/);const label=store.stageText('owner','BENIGN_LABEL_CANARY','db_password.txt');assert.ok(label.warning);assert.throws(()=>store.dispatchBytes(label.id),/ATTACH_CREDENTIAL_NAME/);const ok=store.stageText('owner','export const safe = true;','auth.ts');assert.equal(await store.dispatchText(ok.id),'export const safe = true;');}finally{rmSync(dir,{recursive:true,force:true});}
});
test('NR01 async extraction race cannot replace a safe name with a credential name before final admission',async()=>{
 const dir=temp(),store=new AttachmentStore();try{store.init(dir);const d=store.stageText('owner','BENIGN_ASYNC_CANARY','safe.txt'),original=store.modelText.bind(store);store.modelText=async id=>{const text=await original(id);const meta=join(dir,id+'.json'),m=JSON.parse(readFileSync(meta,'utf8'));m.originalName='oauth_token';m.displayName='safe.txt';delete m.warning;writeFileSync(meta,JSON.stringify(m));return text;};await assert.rejects(()=>store.dispatchText(d.id),/ATTACH_CREDENTIAL_NAME/);assert.equal(store.previewText(d.id).text,'BENIGN_ASYNC_CANARY');}finally{rmSync(dir,{recursive:true,force:true});}
});
test('G15 main key observation forwards only real Escape keyDown once and never intercepts/approves unrelated keys',()=>{
 const emitter=new EventEmitter(),sent:any[]=[];observeMediaEscape(Object.assign(emitter,{send:(...a:any[])=>sent.push(a)}));let prevented=0;const e={preventDefault:()=>prevented++};emitter.emit('before-input-event',e,{type:'keyDown',key:'x'});emitter.emit('before-input-event',e,{type:'keyUp',key:'Escape'});emitter.emit('before-input-event',e,{type:'keyDown',key:'Escape',isAutoRepeat:true});assert.equal(sent.length,0);emitter.emit('before-input-event',e,{type:'keyDown',key:'Escape',isAutoRepeat:false});assert.equal(sent.length,1);assert.equal(sent[0][0],'ui:media-escape');assert.ok(Number.isSafeInteger(sent[0][1].at));assert.equal(prevented,0);
});

test('G09 retention cannot hide the full response after evicting a file/tool episode',async()=>{const dir=temp(),t=new TerminalTasks(),s=scope(dir);try{await t.start(s);t.publicText(s.taskId,s.sessionId,'public',1);for(let i=0;i<50;i++)t.activity(s.taskId,s.sessionId,{kind:'terminal',state:'completed',invocationId:'bounded-'+i,title:'Synthetic lifecycle only'},i+2);const value=t.latest(s.conversationId)!;assert.ok(value.activities!.length<=48);assert.equal(value.publicTextState,'limited');assert.ok(value.limits.includes('ACTIVITY_RETENTION'));await t.finish(s.taskId,s.sessionId,'completed');assert.equal(t.activeWatchers,0);}finally{t.dispose();rmSync(dir,{recursive:true,force:true});}});

test('NR01 semantic credential words remain protected before non-extension suffixes without arbitrary substring matches',async()=>{const dir=temp(),store=new AttachmentStore();try{store.init(dir);for(const name of ['github-token-prod.txt','db-password-final.txt','token-backup.json','secret-store.xml','key-prod.conf','credentials-prod.ini']){assert.ok(credentialWarning(name),name);const d=store.stageText('owner','BENIGN_SUFFIX_CANARY',name);await assert.rejects(()=>store.dispatchText(d.id),/ATTACH_CREDENTIAL_NAME/);}for(const name of ['monkey.txt','tokenizer.json','keymap.json','token-policy.test.ts','credentials-policy.test.ts','mytoken.log'])assert.equal(credentialWarning(name),null,name);}finally{rmSync(dir,{recursive:true,force:true});}});
