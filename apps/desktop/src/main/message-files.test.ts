import {RunIdentityStore} from '../../../../packages/run-identity/src/index.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,unlinkSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {blankRegistry,addProject,addConversation,updateConversation,validateRegistry,type ProjectRegistry} from '@muse-code-desktop/domain/projects';
import {AttachmentStore} from './attachments.js';
import {MessageFiles,outputStamp,zipListing,type OutputStamp} from './message-files.js';
import {TerminalTasks,TERMINAL_LIMITS} from './terminal-tasks.js';
import {ToolPresentation} from './providers/tool-presentation.js';
import {withConversationOperation} from './conversation-operation.js';
import {finalConversationDispatch} from './conversation-operation.js';
import {TrustedConversationAuthority} from './trusted-conversation-authority.js';
import {conversationAuthorityIpc} from './trusted-conversation-ipc.js';
import {secureIpc,registryCommit} from './providers/secure-ipc.js';
import {zip as fixtureZip,docx as fixtureDocx,privateTempRoot,assertFixtureRoot} from './message-files.fixture.cjs';
import {buildEcoMcpTools} from './eco-mcp-tools.js';
import {TrustedEcoExecutor} from './muxboost/eco-executor.js';
import {MuxBoostLocalActionAuthority} from './muxboost/local-action-authority.js';
import {sanitizeToolActivity} from '@muse-code-desktop/shared-contracts';
const fixtures=resolve('apps/desktop/src/main/message-files.fixture.cjs');
const sha=(v:Uint8Array|string)=>createHash('sha256').update(v).digest('hex');

test('response export reads exact saved assistant text, never grants a model-claimed file path',async()=>{
 const c=context(),id='t'+c.newRun()+'-a',text='A filename is prose: C:\\not-a-verified-file.txt\nBODY_RESPONSE_EXPORT';
 c.reg=updateConversation(c.reg,c.a,{messages:[{id,role:'assistant',state:'completed',text,at:new Date().toISOString()}]});
 const result=await c.service.responseText(c.a,id,c.check);assert.equal(result.bytes.toString(),text);assert.equal(result.sha256,sha(text));assert.equal(c.reads,0);assert.deepEqual(c.reg.conversations.find(x=>x.id===c.a)!.attachments,[]);
 await assert.rejects(()=>c.service.responseText(c.b,id,c.check),/UNAVAILABLE/);await assert.rejects(()=>c.service.responseText(c.a,'unknown',c.check),/UNAVAILABLE/);
 c.reg=updateConversation(c.reg,c.a,{messages:[{id,role:'assistant',state:'running',text,at:new Date().toISOString()}]});await assert.rejects(()=>c.service.responseText(c.a,id,c.check),/UNAVAILABLE/);
});

test('response export ingress rejects foreign owners and fences an in-flight native export after revocation',async()=>{
 const c=context(),handlers=new Map<string,any>(),raw:any={handle:(n:string,f:any)=>handlers.set(n,f)},frame:any={},sender:any={mainFrame:frame},event:any={sender,senderFrame:frame},valid=(e:any)=>e.sender===sender&&e.senderFrame===frame;
 const authority=new TrustedConversationAuthority(async()=>c.reg,{choose:async()=> 'chat:'+c.a,chooseMany:async()=>null,confirm:async()=>true,flush:async()=>{},resume:()=>{}},valid,undefined,new RunIdentityStore(join(c.root,'run-identity')));let calls=0;
 conversationAuthorityIpc(secureIpc(raw,valid),authority,{load:async()=>c.reg,save:async()=>{},responseExport:async(_e,_owner,_message,check)=>{calls++;authority.revoke();check();return{saved:true};}});await authority.pick(event);
 await assert.rejects(()=>handlers.get('authority:exportResponse')(event,c.b,'message'),/OWNER|AUTHORIZ/);assert.equal(calls,0);
 await assert.rejects(()=>handlers.get('authority:exportResponse')(event,c.a,'message'),/STALE|AUTHORIZ|REVOK/);assert.equal(calls,1);
});
function context(){
 const root=mkdtempSync(join(privateTempRoot(),'message-files-')),workspace=join(root,'workspace');assertFixtureRoot(root);mkdirSync(workspace);
 const p=addProject(blankRegistry(),workspace),a=addConversation(p.registry,p.project.id,'A'),b=addConversation(a.registry,p.project.id,'B');let reg:ProjectRegistry=b.registry,reads=0;
 class CountedStore extends AttachmentStore{override readVerified(id:string,owner:string,cap:number){reads++;return super.readVerified(id,owner,cap);}}
 const store=new CountedStore();store.init(join(root,'store'));let tail:Promise<unknown>=Promise.resolve();
 const service=new MessageFiles({load:async()=>reg,save:async r=>{reg=validateRegistry(JSON.parse(JSON.stringify(r)));writeFileSync(join(root,'registry.json'),JSON.stringify(reg));},store,commit:work=>{const p=tail.then(work);tail=p.catch(()=>{});return p;}});
 return{root,workspace,a:a.conversation.id,b:b.conversation.id,store,service,get reg(){return reg;},set reg(r){reg=r;},get reads(){return reads;},newRun:()=>randomUUID(),check:()=>{},add(text='BODY_INBOUND',name='report.txt'){const d=store.stageText(a.conversation.id,text,name);reg=updateConversation(reg,a.conversation.id,{attachments:[...reg.conversations.find(c=>c.id===a.conversation.id)!.attachments,d.id]});return d;}};
}
function tool(root:string,fail=false){const r=spawnSync(process.execPath,[fixtures,root,'tool',...(fail?['--fail-after-output']:[])],{encoding:'utf8',windowsHide:true,timeout:5000});assert.equal(r.status,fail?1:0,r.stderr);const manifest=JSON.parse(r.stdout);assert.equal(manifest.muxcodeFiles.paths.length,4);for(const f of manifest.receipts)assert.equal(sha(readFileSync(join(root,f.name))),f.sha256);return{r,manifest};}
test('durable MAIN acceptance consumes only the sent files and matching text revision before provider completion',async()=>{const c=context(),first=c.add(),next=c.add('BODY_NEW','new.txt'),run=c.newRun();c.reg={...c.reg,drafts:{[c.a]:'Send these'}};const r=await c.service.accept(c.a,run,'Send these',[first.id],c.check);assert.equal(r.messageId,'t'+run);assert.deepEqual(c.reg.conversations.find(x=>x.id===c.a)!.attachments,[next.id]);assert.equal(c.reg.drafts[c.a],'');const message=c.reg.conversations.find(x=>x.id===c.a)!.messages[0]!;assert.equal(message.text,'Send these');assert.equal(message.attachmentReceipts?.[0]?.id,first.id);assert.ok(!message.text.includes('[Attachment:'));assert.ok(!JSON.stringify(c.store.describe(first.id)).includes('_messageLinks'));assert.equal((await c.service.access(c.a,r.messageId,first.id,'preview',1,c.check)).text,'BODY_INBOUND');await assert.rejects(()=>c.service.accept(c.a,run,'Send these',[first.id],c.check),/HANDOFF/);});
test('rejected pre-dispatch send retains staged bytes/text and has no durable user message',async()=>{const c=context(),d=c.add(),run=c.newRun();c.reg={...c.reg,drafts:{[c.a]:'Keep me'}};await assert.rejects(()=>c.service.accept(c.b,run,'Keep me',[d.id],c.check),/DENIED/);assert.equal(c.reg.drafts[c.a],'Keep me');assert.deepEqual(c.reg.conversations.find(x=>x.id===c.a)!.attachments,[d.id]);assert.equal(c.reg.conversations.flatMap(x=>x.messages).length,0);assert.equal(c.store.readText(d.id),'BODY_INBOUND');});
test('failed accepted invocation restores recoverable files without overwriting a fresh draft',async()=>{const c=context(),d=c.add(),run=c.newRun();c.reg={...c.reg,drafts:{[c.a]:'original'}};await c.service.accept(c.a,run,'original',[d.id],c.check);c.reg={...c.reg,drafts:{[c.a]:'new typing'}};await c.service.recover(c.a,[d.id],'original',c.check);await c.service.recover(c.a,[d.id],'original',c.check);assert.equal(c.reg.drafts[c.a],'new typing');assert.deepEqual(c.reg.conversations.find(x=>x.id===c.a)!.attachments,[d.id]);assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages.length,1);});
test('same basename across owners cannot substitute bytes; forged owner and wrong message deny before payload read',async()=>{const c=context(),d=c.add('BODY_A','duplicate.txt'),r=await c.service.accept(c.a,c.newRun(),'A',[d.id],c.check),before=c.reads;await assert.rejects(()=>c.service.access(c.b,r.messageId,d.id,'preview',1,c.check),/AUTHORIZED/);await assert.rejects(()=>c.service.access(c.a,'wrong-message',d.id,'preview',1,c.check),/AUTHORIZED/);assert.equal(c.reads,before);assert.equal((await c.service.access(c.a,r.messageId,d.id,'preview',1,c.check)).text,'BODY_A');});
test('forged renderer receipt, wrong run and revoked selection never authorize bytes',async()=>{const c=context(),d=c.add(),run=c.newRun();c.reg=updateConversation(c.reg,c.a,{messages:[{id:'t'+run,role:'user',text:'forged',at:new Date().toISOString(),state:'sent',attachmentReceipts:[{id:d.id,runId:run,direction:'inbound',name:d.displayName,bytes:d.byteCount,sha256:d.sha256}]}]});const before=c.reads;await assert.rejects(()=>c.service.access(c.a,'t'+run,d.id,'preview',1,c.check),/AUTHORIZED/);await assert.rejects(()=>c.service.access(c.a,'t'+run,d.id,'preview',1,()=>{throw Error('REVOKED');}),/REVOKED/);assert.equal(c.reads,before);});
test('cold registry and store reconstruction preserve exact inbound binding and hash',async()=>{const c=context(),d=c.add(),r=await c.service.accept(c.a,c.newRun(),'Keep',[d.id],c.check),reg=validateRegistry(JSON.parse(readFileSync(join(c.root,'registry.json'),'utf8'))),store=new AttachmentStore();store.init(join(c.root,'store'));const service=new MessageFiles({load:async()=>reg,save:async()=>{},store,commit:work=>work()});const v=await service.access(c.a,r.messageId,d.id,'bytes',1,c.check);assert.equal(sha(v.bytes!),d.sha256);});
test('actual subprocess tool writes TXT ZIP MD PNG; normalized completed receipt registers exact durable outputs',async()=>{const c=context(),run=c.newRun(),tasks=new TerminalTasks(),scope={conversationId:c.a,taskId:run,sessionId:'session',providerId:'muse',generation:1,projectPath:c.workspace};let published=0;try{await withConversationOperation({owner:c.a,project:c.reg.projects[0]!.id,route:'turn:send',check:c.check,confirm:async()=>true,dispatch:async()=>{},fileOutputs:async(s,r,b,complete)=>{published+=(await c.service.registerOutputs(s,r,b,complete,c.check)).length;}},()=>tasks.start(scope));const {r,manifest}=tool(c.workspace),normal=new ToolPresentation().muse({kind:'toolCall',itemId:'real-node',callId:'real-node',tool:'QA local Node task',status:'completed',revision:1,visibleOutput:r.stdout});assert.ok(normal);tasks.activity(run,scope.sessionId,normal!);await tasks.finish(run,scope.sessionId,'completed');assert.equal(published,4);const row=c.reg.conversations.find(x=>x.id===c.a)!.messages.find(m=>m.id==='t'+run+'-a')!;assert.equal(row.attachmentReceipts?.length,4);for(const r of row.attachmentReceipts!){assert.equal(r.sha256,manifest.receipts.find((f:any)=>f.name===r.name).sha256);assert.equal(sha((await c.service.access(c.a,row.id!,r.id!,'bytes',1,c.check)).bytes!),r.sha256);}const zip=row.attachmentReceipts!.find(r=>r.name==='bundle.zip')!;assert.deepEqual((await c.service.access(c.a,row.id!,zip.id!,'preview',1,c.check)).zip?.map(r=>r.name),['report.txt','notes/readme.md']);writeFileSync(join(c.root,'actual-tool-receipt.json'),JSON.stringify({childPid:r.pid,status:r.status,manifest,published},null,2));}finally{tasks.dispose();}});
test('plain assistant path and ordinary tool path text cannot nominate generated artifacts',async()=>{const c=context();tool(c.workspace);const normal=new ToolPresentation();assert.equal(normal.muse({kind:'agentMessage',itemId:'fake',text:'Created '+join(c.workspace,'report.txt')}),null);assert.equal(normal.muse({kind:'toolCall',itemId:'tool',status:'completed',visibleOutput:'Created '+join(c.workspace,'report.txt')})?.files,undefined);assert.equal(c.reg.conversations.flatMap(c=>c.messages).length,0);});

test('existing Eco MCP producer writes real TXT and its native result nominates exact bytes without a fixture manifest',async()=>{
 const c=context(),run=c.newRun(),projectId=c.reg.projects[0]!.id,path='real Eco output.txt',body='BODY_REAL_ECO_OUTPUT\n';
 const authority=new MuxBoostLocalActionAuthority(async id=>{assert.equal(id,projectId);return c.workspace;},[]);
 const vscode={openProject:async()=>({opened:true as const}),openFile:async()=>({opened:true as const})};
 const executor=new TrustedEcoExecutor({resolveProject:async id=>{assert.equal(id,projectId);return c.workspace;},actions:authority,vscode});
 const producer=buildEcoMcpTools({executor,authority,vscode,onEvent:()=>{}},{projectRoot:c.workspace,projectId,conversationId:c.a,providerId:'muse',generation:'1',approvalMode:'ask'}).find(t=>t.name==='eco_write_file')!;
 assert.equal(await outputStamp(c.workspace,path),null);
 const result=await producer.handle({path,content:body,reason:'Synthetic file-output acceptance'}, {signal:new AbortController().signal,live:()=>true});
 assert.notEqual(result.isError,true);const output=(result.content[0] as {text:string}).text;
 assert.ok(!output.includes('muxcodeFiles'));assert.equal(readFileSync(join(c.workspace,path),'utf8'),body);
 const receipt=new ToolPresentation().muse({kind:'toolCall',itemId:'real-eco-write',tool:'eco_write_file',status:'completed',revision:1,visibleOutput:output})!;
 assert.deepEqual(receipt.files,[path]);
 const files=await c.service.registerOutputs({conversationId:c.a,taskId:run,projectPath:c.workspace},receipt,new Map(),true,c.check);
 assert.equal(files.length,1);assert.equal(files[0]!.sha256,sha(body));
 assert.equal((await c.service.access(c.a,'t'+run+'-a',files[0]!.id!,'preview',1,c.check)).text,body);
 await c.service.registerOutputs({conversationId:c.a,taskId:run,projectPath:c.workspace},receipt,new Map(),true,c.check);
 assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages[0]!.attachmentReceipts?.length,1);
 writeFileSync(join(c.root,'actual-eco-producer-receipt.json'),JSON.stringify({output,file:files[0],bodySha256:sha(body)},null,2));
});

test('Eco result digest mismatch refuses a changed original before any transcript card is stored',async()=>{
 const c=context(),path='changed.txt';writeFileSync(join(c.workspace,path),'ACTUAL_NEW_BYTES');
 const receipt=new ToolPresentation().muse({kind:'toolCall',itemId:'stale-eco-write',tool:'eco_write_file',status:'completed',visibleOutput:'ECO_WRITE_OK path='+path+' added=1 removed=0 newHash='+sha('EARLIER_BYTES')})!;
 assert.deepEqual(await c.service.registerOutputs({conversationId:c.a,taskId:c.newRun(),projectPath:c.workspace},receipt,new Map(),true,c.check),[]);
 assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages.length,0);
});

test('native Muse write contract needs real changed exact bytes; missing, mismatched and unchanged paths never become artifacts',async()=>{
 const c=context(),path='ordinary native.txt',body='BODY_NATIVE_WRITE_CONTRACT\n',run=c.newRun(),scope={conversationId:c.a,taskId:run,projectPath:c.workspace};
 const receipt=new ToolPresentation().muse({kind:'toolCall',itemId:'native-write',tool:'write_file',status:'completed',args:JSON.stringify({path,content:body}),visibleOutput:'wrote '+Buffer.byteLength(body)+' bytes to '+path})!;
 assert.deepEqual(await c.service.registerOutputs(scope,receipt,new Map(),true,c.check),[]);
 writeFileSync(join(c.workspace,path),'WRONG_BYTES');assert.deepEqual(await c.service.registerOutputs(scope,receipt,new Map(),true,c.check),[]);
 writeFileSync(join(c.workspace,path),body);const unchanged=(await outputStamp(c.workspace,path))!;
 assert.deepEqual(await c.service.registerOutputs(scope,receipt,new Map([[path,unchanged]]),true,c.check),[]);
 const files=await c.service.registerOutputs(scope,receipt,new Map(),true,c.check);assert.equal(files.length,1);assert.equal(files[0]!.sha256,sha(body));
 assert.equal((await c.service.access(c.a,'t'+run+'-a',files[0]!.id!,'preview',1,c.check)).text,body);
 await assert.rejects(()=>c.service.access(c.b,'t'+run+'-a',files[0]!.id!,'bytes',1,c.check),/AUTHORIZED/);
 const reg=validateRegistry(JSON.parse(readFileSync(join(c.root,'registry.json'),'utf8'))),store=new AttachmentStore();store.init(join(c.root,'store'));
 const restarted=new MessageFiles({load:async()=>reg,save:async()=>{},store,commit:work=>work()});assert.equal(sha((await restarted.access(c.a,'t'+run+'-a',files[0]!.id!,'bytes',1,c.check)).bytes!),sha(body));
 writeFileSync(join(c.root,'native-write-contract-receipt.json'),JSON.stringify({grade:'synthetic native Item contract with real local bytes; no live provider',receipt,files},null,2));
});

test('invalid declared file digests cannot downgrade to legacy path-only registration',async()=>{
 const c=context(),path='proof-required.txt';writeFileSync(join(c.workspace,path),'BODY_DIGEST_REQUIRED');
 const base={kind:'files' as const,state:'completed' as const,title:'Known write',invocationId:'bad-proof',files:[path],filePurpose:'output' as const};
 for(const fileDigests of [null,false,'invalid',{},[],[{path,sha256:'invalid'}]]){
  const raw={...base,fileDigests} as any,sanitized=sanitizeToolActivity(raw)!;assert.deepEqual(sanitized.fileDigests,[]);
  for(const receipt of [raw,sanitized])assert.deepEqual(await c.service.registerOutputs({conversationId:c.a,taskId:c.newRun(),projectPath:c.workspace},receipt,new Map(),true,c.check),[]);
 }
 assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages.length,0);
});

test('generated unsupported PPTX and unpreviewable XLSX retain exact Save bytes with an honest format fallback',async()=>{
 const c=context(),zip=fixtureZip,run=c.newRun();
 const outputs={'slides.pptx':zip({'ppt/slides/slide1.xml':'<slide>BODY_SLIDE_NOT_RENDERED</slide>'}),'unsupported-workbook.xlsx':zip({'other.xml':'BODY_NOT_A_WORKBOOK'})};
 for(const [path,bytes]of Object.entries(outputs))writeFileSync(join(c.workspace,path),bytes as Uint8Array);
 const files=await c.service.registerOutputs({conversationId:c.a,taskId:run,projectPath:c.workspace},{kind:'files',state:'completed',title:'Synthetic output fixture',invocationId:'documents',files:Object.keys(outputs)},new Map(),true,c.check);
 assert.equal(files.length,2);
 for(const file of files){
  const preview=await c.service.access(c.a,'t'+run+'-a',file.id!,'preview',1,c.check);assert.equal(preview.state,'available');assert.equal(preview.unsupported,true);assert.equal(preview.text,undefined);assert.match(preview.previewReason!,/save the original/i);
  assert.equal(sha((await c.service.access(c.a,'t'+run+'-a',file.id!,'bytes',1,c.check)).bytes!),file.sha256);
  assert.equal((await c.service.access(c.a,'t'+run+'-a',file.id!,'reveal',1,c.check)).path,join(c.workspace,file.name));
 }
 const workbook=files.find(f=>f.name.endsWith('.xlsx'))!;
 c.store.previewContent=async()=>{writeFileSync(join(c.workspace,workbook.name),'CHANGED_DURING_EXTRACTION');throw Error('DOCUMENT_ZIP');};
 assert.equal((await c.service.access(c.a,'t'+run+'-a',workbook.id!,'preview',1,c.check)).state,'changed');
 await assert.rejects(()=>c.service.access(c.a,'t'+run+'-a',workbook.id!,'bytes',1,c.check),/CHANGED/);
});
test('read-only unchanged files, unbounded baseline, proposed and denied tool receipts do not register outputs',async()=>{const c=context();tool(c.workspace);const p='report.txt',stamp=(await outputStamp(c.workspace,p))!,scope={conversationId:c.a,taskId:c.newRun(),projectPath:c.workspace},base={kind:'files' as const,state:'completed' as const,title:'Read',invocationId:'read',files:[p]};for(const [r,b,complete]of[[base,new Map([[p,stamp]]),true],[base,new Map(),false],[{...base,diffState:'proposed'},new Map(),true],[{...base,outcome:'denied'},new Map(),true]] as const)assert.deepEqual(await c.service.registerOutputs(scope,r as any,b,complete,c.check),[]);});
test('generated changed/missing originals fail closed; retained bytes cannot silently substitute',async()=>{const c=context();tool(c.workspace);const run=c.newRun(),r=(await c.service.registerOutputs({conversationId:c.a,taskId:run,projectPath:c.workspace},{kind:'files',state:'completed',title:'Write',invocationId:'write',files:['report.txt']},new Map(),true,c.check))[0]!;writeFileSync(join(c.workspace,'report.txt'),'CHANGED');assert.equal((await c.service.access(c.a,'t'+run+'-a',r.id!,'stat',1,c.check)).state,'changed');await assert.rejects(()=>c.service.access(c.a,'t'+run+'-a',r.id!,'bytes',1,c.check),/CHANGED/);unlinkSync(join(c.workspace,'report.txt'));assert.equal((await c.service.access(c.a,'t'+run+'-a',r.id!,'stat',1,c.check)).state,'unavailable');});
test('same name and identical bytes from different paths stay distinct; replay of same source registers once',async()=>{const c=context(),run=c.newRun();for(const p of['one','two']){mkdirSync(join(c.workspace,p));writeFileSync(join(c.workspace,p,'same.txt'),'SAME_BODY');}const scope={conversationId:c.a,taskId:run,projectPath:c.workspace},receipt={kind:'files' as const,state:'completed' as const,title:'Write',invocationId:'two',files:['one/same.txt','two/same.txt']};const first=await c.service.registerOutputs(scope,receipt,new Map(),true,c.check);assert.equal(first.length,2);assert.notEqual(first[0]!.id,first[1]!.id);await c.service.registerOutputs(scope,receipt,new Map(),true,c.check);assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages[0]!.attachmentReceipts?.length,2);});
test('traversal UNC private names and junction outputs cannot register',async()=>{const c=context();tool(c.workspace);const outside=join(c.root,'outside');mkdirSync(outside);writeFileSync(join(outside,'other.txt'),'OUTSIDE');symlinkSync(outside,join(c.workspace,'linked'),'junction');const r=await c.service.registerOutputs({conversationId:c.a,taskId:c.newRun(),projectPath:c.workspace},{kind:'files',state:'completed',title:'Forged',invocationId:'forged',files:['../outside/other.txt','\\\\server\\share\\other.txt','.env','linked/other.txt']},new Map(),true,c.check);assert.deepEqual(r,[]);});
test('ZIP listing rejects traversal, malformed and excessive expansion without extraction',async()=>{const zip=fixtureZip;assert.deepEqual(await zipListing(zip({'safe.txt':'body'})),[{name:'safe.txt',bytes:4}]);await assert.rejects(()=>zipListing(zip({'../bad':'bad'})));await assert.rejects(()=>zipListing(Buffer.from('not zip')));const bytes=zip({'big.txt':'x'}),at=bytes.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));bytes.writeUInt32LE(40*1024*1024,at+24);await assert.rejects(()=>zipListing(bytes));});
test('file-only user message survives storage; DOCX revalidation retains its private durable binding',async()=>{const c=context(),docx=fixtureDocx;const d=await c.store.validateForAdmission(c.store.stageBytes('memo.docx',docx('BODY_DOCX_RETRY'),c.a));c.reg=updateConversation(c.reg,c.a,{attachments:[d.id]});const receipt=await c.service.accept(c.a,c.newRun(),'',[d.id],c.check);assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages[0]?.text,'');await c.store.validateForAdmission(c.store.describe(d.id));assert.match((await c.service.access(c.a,receipt.messageId,d.id,'preview',1,c.check)).text!,/BODY_DOCX_RETRY/);});
test('actual trusted IPC emits durable handoff while transport is working; final save cannot forge file IDs and replay cannot dispatch twice',async()=>{
 const c=context(),d=c.add(),events:any[]=[],frame={},sender:any={id:27,mainFrame:frame,isDestroyed:()=>false,send:(channel:string,payload:any)=>events.push({channel,payload})},event={sender,senderFrame:frame},handlers=new Map<string,any>(),raw:any={handle:(name:string,fn:any)=>handlers.set(name,fn)},valid=(e:any)=>e.sender===sender&&e.senderFrame===frame;
 const load=async()=>c.reg,save=async(r:ProjectRegistry)=>{c.reg=validateRegistry(r);},authority=new TrustedConversationAuthority(load,{choose:async()=> 'chat:'+c.a,chooseMany:async()=>null,confirm:async()=>true,flush:async()=>{},resume:()=>{}},valid,undefined,new RunIdentityStore(join(c.root,'run-identity'))),base=secureIpc(raw,valid),files=new MessageFiles({load,save,store:c.store,commit:work=>registryCommit(base,'conv:update',work)}),ipc=conversationAuthorityIpc(base,authority,{load,save,messageFiles:files});
 await authority.pick(event);ipc.handle('session:resume',async()=>({ok:true,sessionId:'session-main'}));await handlers.get('session:resume')(event,c.a);let release!:()=>void;const work=new Promise<void>(ok=>release=ok);let dispatches=0;
 ipc.handle('turn:send',async()=>{await finalConversationDispatch({providerId:'muse',sessionId:'session-main',modelId:'qa'},{payload:{text:'actual synthetic transport'}});dispatches++;await work;return{text:'done'};});
 const run=c.newRun(),pending=handlers.get('turn:send')(event,'session-main','Use this',[d.id],undefined,run);
 try{for(let n=0;n<50&&!events.some(e=>e.channel==='files:event');n++)await new Promise(ok=>setTimeout(ok,5));const accepted=events.find(e=>e.channel==='files:event')?.payload;assert.equal(accepted?.type,'accepted');assert.equal(accepted.runId,run);assert.equal(dispatches,1);assert.deepEqual(c.reg.conversations.find(x=>x.id===c.a)!.attachments,[]);assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages[0]?.attachmentReceipts?.[0]?.id,d.id);
 }finally{release();await pending;}
 await handlers.get('authority:saveRun')(event,run,[{id:'t'+run,role:'user',text:'Use this',state:'sent',at:new Date().toISOString(),attachmentReceipts:[{id:randomUUID(),runId:run,direction:'inbound',name:'forged',bytes:1,sha256:'f'.repeat(64)}]},{id:'t'+run+'-a',role:'assistant',text:'done',state:'completed',at:new Date().toISOString()}],1);
 assert.equal(c.reg.conversations.find(x=>x.id===c.a)!.messages[0]?.attachmentReceipts?.[0]?.id,d.id);await assert.rejects(()=>handlers.get('turn:send')(event,'session-main','Use this',[d.id],undefined,run),/REPLAY/);assert.equal(dispatches,1);
});
test('actual files from a failed subprocess remain actionable with truthful partial linkage',async()=>{const c=context(),{r}=tool(c.workspace,true),run=c.newRun(),receipt=new ToolPresentation().muse({kind:'toolCall',itemId:'partial',status:'failed',revision:1,visibleOutput:r.stdout})!;assert.equal(receipt.state,'failed');const files=await c.service.registerOutputs({conversationId:c.a,taskId:run,projectPath:c.workspace},receipt,new Map(),true,c.check);assert.equal(files.length,4);assert.ok(files.every(f=>f.creationState==='partial'));assert.match((await c.service.access(c.a,'t'+run+'-a',files.find(f=>f.name==='report.txt')!.id!,'preview',1,c.check)).text!,/BODY_GENERATED_/);assert.equal(validateRegistry(c.reg).conversations.find(x=>x.id===c.a)!.messages[0]?.attachmentReceipts?.[0]?.creationState,'partial');});
test('partial bounded baseline preserves fresh declared tool outputs without admitting reference-only or stale files',async()=>{
 const c=context(),run=c.newRun(),tasks=new TerminalTasks(),scope={conversationId:c.a,taskId:run,sessionId:'partial-baseline',providerId:'muse',generation:1,projectPath:c.workspace};let count=0;
 for(let n=0;n<=TERMINAL_LIMITS.files;n++)writeFileSync(join(c.workspace,'existing-'+n+'.txt'),'unchanged');
 try{await withConversationOperation({owner:c.a,project:c.reg.projects[0]!.id,route:'turn:send',check:c.check,confirm:async()=>true,dispatch:async()=>{},fileOutputs:async(s,r,b,complete)=>{count+=(await c.service.registerOutputs(s,r,b,complete,c.check)).length;}},()=>tasks.start(scope));assert.equal(tasks.latest(c.a)?.baselineComplete,false);
 const {r}=tool(c.workspace),receipt=new ToolPresentation().muse({kind:'toolCall',itemId:'fresh',status:'completed',revision:1,visibleOutput:r.stdout})!;assert.equal(receipt.filePurpose,'output');tasks.activity(run,scope.sessionId,receipt);await tasks.finish(run,scope.sessionId,'completed');assert.equal(count,4);
 const later={conversationId:c.a,taskId:c.newRun(),projectPath:c.workspace,startedAt:new Date(Date.now()+5000).toISOString()};assert.deepEqual(await c.service.registerOutputs(later,receipt,new Map(),false,c.check),[]);
 assert.deepEqual(await c.service.registerOutputs({...later,startedAt:new Date(0).toISOString()},{...receipt,filePurpose:'reference'},new Map(),false,c.check),[]);
 }finally{tasks.dispose();}
});
