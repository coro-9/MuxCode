import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,symlinkSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {AttachmentStore} from '../attachments.js';import {PersonalAttachments,personalAttachmentOwner,attachmentIds} from './attachments.js';import type {PersonalBot} from '../../personal/contracts.js';
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'chat-attach-'));const store=new AttachmentStore();store.init(dir);
 const scope={providerId:'codex',connectionId:'c',accountId:'a',generation:1,runtimeId:'r'};let sends=0,reads=0,models=0;
 const providers={adapter:()=>({connection:()=>({...scope,state:'connected'}),models:async()=>{models++;return [{...scope,modelId:'m',capabilities:{images:true}}];}}),send:()=>{sends++;}};
 const service=new PersonalAttachments(store,providers as any);
 const bot={id:'bot1',revision:1,enabled:true,archivedAt:null,engine:{kind:'provider',...scope,modelId:'m'}} as unknown as PersonalBot;
 const read=store.readVerified.bind(store);store.readVerified=(...args)=>{reads++;return read(...args);};
 return {dir,store,service,bot,scope,counts:()=>({sends,reads,models}),done:()=>rmSync(dir,{recursive:true,force:true})};
}
test('text/code delivery reads exact bytes once; metadata persists, source paths never do',async()=>{
 const f=fixture();try{const p=join(f.dir,'source.ts');const text='export const marker = "UNIQUE_LATE_92";\r\n';writeFileSync(p,text);
 const [d]=await f.service.stage(f.bot,[p]);assert.equal(d.kind,'code');assert.equal(f.counts().sends,0);assert.equal(f.counts().reads,0);
 f.service.claim(f.bot,[d],'turn1');f.service.claim(f.bot,[d],'turn1');assert.equal(f.store.describe(d.id).sentTurnIds?.length,1);
 const input=await f.service.input(f.bot,[d],'turn1','Read the file',new AbortController().signal);assert.ok(input.text.includes(JSON.stringify(text)));assert.ok(!JSON.stringify(d).includes(f.dir));assert.equal(f.counts().reads,1);assert.equal(f.counts().sends,0);
 assert.throws(()=>f.service.claim(f.bot,[d],'turn2'),/different send/);
 }finally{f.done();}
});
test('foreign bots, revisions, stale accounts and unclaimed turns make zero content reads and zero provider sends',async()=>{
 const f=fixture();try{const d=await f.service.stageBytes(f.bot,'note.txt',Buffer.from('private synthetic').toString('base64'));
 for(const bot of [{...f.bot,id:'bot2'},{...f.bot,revision:2}])await assert.rejects(()=>f.service.validate(bot,[d.id]),/another bot/);
 f.scope.accountId='other';await assert.rejects(()=>f.service.validate(f.bot,[d.id]),/account changed/);f.scope.accountId='a';
 await assert.rejects(()=>f.service.input(f.bot,[d],'unclaimed','Read',new AbortController().signal),/unavailable/);
 assert.deepEqual(f.counts(),{sends:0,reads:0,models:0});
 }finally{f.done();}
});
test('removal and cancellation produce zero payload reads; missing/tampered bytes cannot be guessed',async()=>{
 const f=fixture();try{const d=await f.service.stageBytes(f.bot,'note.txt',Buffer.from('safe fixture').toString('base64'));f.service.remove(f.bot,d.id);
 await assert.rejects(()=>f.service.input(f.bot,[d],'t','Read',new AbortController().signal));assert.equal(f.counts().reads,0);
 const e=await f.service.stageBytes(f.bot,'note.txt',Buffer.from('safe fixture').toString('base64'));f.service.claim(f.bot,[e],'t');const stop=new AbortController();stop.abort();await assert.rejects(()=>f.service.input(f.bot,[e],'t','Read',stop.signal));assert.equal(f.counts().reads,0);
 writeFileSync(join(f.dir,e.id+'.bin'),'fake fixture');await assert.rejects(()=>f.service.input(f.bot,[e],'t','Read',new AbortController().signal),/CHANGED/);assert.equal(f.counts().sends,0);
 }finally{f.done();}
});
test('unsupported, oversized, executable spoof, encoding, empty, folder, traversal and count rejections',async()=>{
 const f=fixture();try{
 for(const [name,bytes] of [['fake.txt',Buffer.from('MZ executable')],['invalid.txt',Buffer.from([255,254,0])],['empty.txt',Buffer.alloc(0)],['file.pdf',Buffer.from('%PDF-1.0')],['page.html',Buffer.from('<script>x</script>')],['big.txt',Buffer.alloc(256*1024+1,65)] ] as const)await assert.rejects(()=>f.service.stageBytes(f.bot,name,bytes.toString('base64')));
 assert.throws(()=>attachmentIds(Array.from({length:5},()=>crypto.randomUUID())));assert.throws(()=>attachmentIds(['../outside']));
 await assert.rejects(()=>f.service.stage(f.bot,[f.dir]),/folders/);
 await assert.rejects(()=>f.service.stage(f.bot,[join(f.dir,'missing.txt')]),/no longer exists/);
 assert.equal(f.store.list().length,0);assert.equal(f.counts().sends,0);assert.equal(f.counts().reads,0);
 }finally{f.done();}
});
test('ancestor junction escape is refused before source content copy',async(t)=>{
 const f=fixture();try{const target=join(f.dir,'real'),link=join(f.dir,'linked');mkdirSync(target);writeFileSync(join(target,'note.txt'),'fixture');try{symlinkSync(target,link,'junction');}catch{t.skip('Junction privilege unavailable');return;}
 await assert.rejects(()=>f.service.stage(f.bot,[join(link,'note.txt')]),/ATTACH_LINK/);assert.equal(f.counts().reads,0);assert.equal(f.counts().sends,0);
 }finally{f.done();}
});

test('retention removes only unreferenced sent resources belonging to this bot',async()=>{
 const f=fixture();try{
 const a=await f.service.stageBytes(f.bot,'a.txt',Buffer.from('retained').toString('base64'));
 const b=await f.service.stageBytes(f.bot,'b.txt',Buffer.from('retired').toString('base64'));
 const c=await f.service.stageBytes({...f.bot,id:'bot2'},'c.txt',Buffer.from('other bot').toString('base64'));
 const draft=await f.service.stageBytes(f.bot,'d.txt',Buffer.from('draft').toString('base64'));
 f.service.claim(f.bot,[a,b],'turn');f.service.claim({...f.bot,id:'bot2'},[c],'other');
 f.service.reconcile(f.bot.id,new Set([a.id]));
 assert.deepEqual(new Set(f.store.list().map(x=>x.id)),new Set([a.id,c.id,draft.id]));
 assert.deepEqual(f.service.availability(f.bot.id,[a.id,b.id,c.id]),[{id:a.id,available:true},{id:b.id,available:false},{id:c.id,available:false}]);
 }finally{f.done();}
});
test('missing content errors never expose host paths',async()=>{
 const f=fixture();try{
 const d=await f.service.stageBytes(f.bot,'note.txt',Buffer.from('fixture').toString('base64'));f.service.claim(f.bot,[d],'turn');
 rmSync(join(f.dir,d.id+'.bin'));
 await assert.rejects(()=>f.service.input(f.bot,[d],'turn','read',new AbortController().signal),error=>error instanceof Error && /unavailable/.test(error.message) && !error.message.includes(f.dir));
 assert.equal(f.counts().sends,0);
 }finally{f.done();}
});

test('wrapped storage failures expose no filesystem paths',async()=>{
 const f=fixture();try{f.store.stageBytes=()=>{throw Error('ATTACH_DISK: ENOENT private-host-path');};
 await assert.rejects(()=>f.service.stageBytes(f.bot,'note.txt',Buffer.from('fixture').toString('base64')),e=>e instanceof Error && e.message==='Attachment is unavailable or cannot be read. Select the file again.');
 assert.equal(f.counts().sends,0);
 }finally{f.done();}
});

test('preview verifies ownership and digest before returning bounded raster bytes',async()=>{
 const f=fixture();try{
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
 const d=await f.service.stageBytes(f.bot,'pixel.png',png);
 for(const bot of [{...f.bot,id:'bot2'},{...f.bot,revision:2},{...f.bot,archivedAt:'2026-10-09T00:00:00Z'}])assert.throws(()=>f.service.preview(bot,d.id));
 assert.equal(f.counts().reads,0);
 assert.equal(f.service.preview(f.bot,d.id).base64,png);
 assert.equal(f.counts().reads,1);
 writeFileSync(join(f.dir,d.id+'.bin'),'tampered');assert.throws(()=>f.service.preview(f.bot,d.id),/CHANGED/);
 assert.equal(f.counts().sends,0);
 }finally{f.done();}
});
