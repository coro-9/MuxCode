import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentStore } from './attachments.js';
import { registerOwnedAttachmentIpc,AttachmentScopes,validateAttachmentPatch } from './attachment-ownership.js';
test('an older conversation can detach missing references one at a time without admitting a foreign attachment', () => {
  const store = { describe: (id:string) => {
    if (id.startsWith('missing')) throw Error('ATTACH_UNKNOWN');
    return { ownerId:id === 'foreign' ? 'b' : 'a' };
  }} as AttachmentStore;
  validateAttachmentPatch('a', ['missing1', 'missing2','ok'], ['missing2','ok'], store);
  validateAttachmentPatch('a', ['missing2','ok'], ['ok'], store);
  validateAttachmentPatch('a', ['ok'], ['ok','new'], store);
  assert.throws(() => validateAttachmentPatch('a', ['ok','missing1','missing2'], ['ok','foreign'], store), /ATTACH_OWNER/);
});
async function fixture(){const dir=mkdtempSync(join(tmpdir(),'c03-owned-')),store=new AttachmentStore();store.init(dir);const a=store.stageText('a','OWNER_A','a.txt'),b=store.stageText('b','OWNER_B','b.txt'),handlers=new Map<string,any>(),sender={id:1,isDestroyed:()=>false},frame={};let generation=0,token='',pause:Promise<void>|undefined;const scopes=new AttachmentScopes(async()=>{await pause;return{projects:[{id:'p'}],conversations:[{id:'a',projectId:'p',archived:true,attachments:[a.id]},{id:'b',projectId:'p',attachments:[b.id]}]}as any;},e=>e.sender===sender&&e.senderFrame===frame),event={sender,senderFrame:frame};registerOwnedAttachmentIpc({handle:(n,f)=>handlers.set(n,f)},()=>store,scopes);const set=async(id:string|null)=>{const v=await scopes.open(event,id?'conversation':'closed',id,'p',++generation);token=v?.token??'';};await set('a');return{store,a,b,set,wait:(p:Promise<void>)=>pause=p,call:(n:string,id:string,e:any=event)=>handlers.get('attach:'+n)(e,id,token),done:()=>rmSync(dir,{recursive:true,force:true})};}
test('selected archived/history owner can stat/read; unreferenced draft removal retains normal semantics', async () => {
    const f = await fixture();
    try {
        assert.equal((await f.call('stat', f.a.id)).ownerId, 'a');
        assert.equal(await f.call('readText', f.a.id), 'OWNER_A');
        await f.call('remove', f.a.id);
        assert.throws(() => f.store.describe(f.a.id));
        assert.equal(f.store.readText(f.b.id), 'OWNER_B');
    }
    finally {
        f.done();
    }
});
test('foreign stat/read/destructive remove are denied, including after switch and missing sender', async () => {
    const f = await fixture();
    try {
        for (const op of ['stat', 'readText', 'remove']) {
            await assert.rejects(() => f.call(op, f.b.id), /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
            assert.equal(f.store.readText(f.b.id), 'OWNER_B');
            await assert.rejects(() => f.call(op, f.a.id, {}), /IPC_SENDER/);
        }
        await f.set('b');
        assert.equal(await f.call('readText', f.b.id), 'OWNER_B');
        await assert.rejects(() => f.call('readText', f.a.id), /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
        await f.set(null);
        await assert.rejects(() => f.call('stat', f.b.id), /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
    }
    finally {
        f.done();
    }
});
test('switch during asynchronous authorization denies destructive removal; sent bytes remain retained', async () => {
    const f = await fixture();
    try {
        let release!: () => void;
        f.wait(new Promise<void>(r => release = r));
        const pending = f.call('remove', f.a.id);
        const switched=f.set('b');
        release();
        await switched;
        await assert.rejects(() => pending, /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
        assert.equal(f.store.readText(f.a.id), 'OWNER_A');
        await f.set('a');
        f.store.recordSent(f.a.id, 'turn');
        await assert.rejects(() => f.call('remove', f.a.id), /ATTACH_IN_USE/);
        assert.equal(await f.call('readText', f.a.id), 'OWNER_A');
    }
    finally {
        f.done();
    }
});
test('canonical filename and display label warnings survive label spoof and historical descriptor reload', async () => {
    const f = await fixture();
    try {
        const source = join(f.store['dir'], 'client_secret.txt');
        writeFileSync(source, 'BENIGN_CANARY');
        const d = f.store.stageFile(source, 'a', 'notes.txt');
        assert.equal(d.originalName, 'client_secret.txt');
        assert.ok(d.warning);
        assert.ok(f.store.describe(d.id).warning);
        const good = join(f.store['dir'], 'sample.txt');
        writeFileSync(good, 'BENIGN_CANARY');
        const label = f.store.stageFile(good, 'a', 'passwd.txt');
        assert.equal(label.kind, 'text');
        assert.ok(label.warning);
        const plain = f.store.stageFile(good, 'a', 'sample.txt');
        assert.equal(plain.warning, undefined);
        assert.equal(plain.kind, 'text');
    }
    finally {
        f.done();
    }
});
test('async document read cannot return content after the visible owner switches', async () => {
    const f = await fixture();
    try {
        let release!: () => void, started!: () => void;
        const began = new Promise<void>(r => started = r);
        const original = f.store.modelText.bind(f.store);
        f.store.modelText = async (id) => { started(); await new Promise<void>(r => release = r); return original(id); };
        const request = f.call('readText', f.a.id);
        await began;
        await f.set('b');
        release();
        await assert.rejects(() => request, /ATTACH_OWNER|ATTACH_SCOPE_STALE/);
        assert.equal(f.store.readText(f.a.id), 'OWNER_A');
    }
    finally {
        f.done();
    }
});

// Projectless local rows use the domain's historical local sentinel. These
// memory-only checks exercise actual AttachmentScopes without filesystem IO.
test('projectless local attachment owner keeps the exact local thread binding', async () => {
  const sender = {id:31,isDestroyed:()=>false}, frame = {}, event = {sender,senderFrame:frame};
  const local = {id:'local-b',projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local',modelId:'high',threadId:'local-b'},attachments:['file-b']};
  const reg = {projects:[],conversations:[local]} as any;
  const proof = {}, scopes = new AttachmentScopes(async()=>reg,e=>e.sender===sender&&e.senderFrame===frame,undefined,(_e,kind,id)=>{if(kind!=='conversation'||id!==local.id)throw Error('AUTHORITY_OWNER');return proof;});
  const scope = await scopes.open(event,'conversation',local.id,null);
  assert.equal(scope?.ownerId,local.id);assert.equal(scope?.projectId,null);
  const store = {describe:(id:string)=>({id,ownerId:id==='file-b'?'local-b':'foreign',sha256:'synthetic-sha'})} as unknown as AttachmentStore;
  assert.equal((await scopes.authorize(event,scope!.token,'file-b',store,'local-b')).descriptor.ownerId,'local-b');
  await assert.rejects(()=>scopes.authorize(event,scope!.token,'foreign-file',store,'local-b'),/ATTACH_OWNER/);
  await assert.rejects(()=>scopes.capture(event,'wrong-token','local-b'),/ATTACH_OWNER/);
  await assert.rejects(()=>scopes.open({...event,senderFrame:{}},'conversation','local-b',null),/IPC_SENDER/);
  await assert.rejects(()=>scopes.open(event,'conversation','foreign',null),/AUTHORITY_OWNER/);
});
test('local sentinel is not a generic missing-project bypass and failed open preserves previous context', async () => {
  const sender = {id:32,isDestroyed:()=>false}, frame = {}, event = {sender,senderFrame:frame};
  const valid = {id:'b',projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local',modelId:'high',threadId:'b'},attachments:[]};
  for(const bad of [
    {...valid,localBackend:undefined},
    {...valid,localBackend:{...valid.localBackend,kind:'other'}},
    {...valid,localBackend:{...valid.localBackend,threadId:'foreign'}},
    {...valid,provider:{providerId:'other'}},
    {...valid,hostSessionId:'foreign-session'},
    {...valid,projectId:'deleted-project'},
  ]) {
    const good = {id:'a',projectId:'p',attachments:[]}, reg={projects:[{id:'p'}],conversations:[good,bad]} as any;
    const scopes = new AttachmentScopes(async()=>reg,e=>e.sender===sender&&e.senderFrame===frame);
    const original = await scopes.open(event,'conversation','a','p');
    await assert.rejects(()=>scopes.open(event,'conversation','b',null),/ATTACH_OWNER/);
    assert.equal((await scopes.capture(event,original!.token,'a')).context.ownerId,'a');
  }
});
test('existing no-project and real-project scopes retain their checks across local owner switch', async () => {
  const sender = {id:33,isDestroyed:()=>false}, frame = {}, event={sender,senderFrame:frame};
  const reg={projects:[{id:'p'}],conversations:[{id:'plain',projectId:'no-project',attachments:[]},{id:'project',projectId:'p',attachments:[]},{id:'local',projectId:'muxboost-no-project',localBackend:{kind:'muxboost-local',threadId:'local'},attachments:[]}]} as any;
  const scopes=new AttachmentScopes(async()=>reg,e=>e.sender===sender&&e.senderFrame===frame);
  assert.equal((await scopes.open(event,'conversation','plain',null))?.projectId,null);
  assert.equal((await scopes.open(event,'conversation','project','p'))?.projectId,'p');
  const local=await scopes.open(event,'conversation','local',null);
  await scopes.open(event,'conversation','project','p');
  await assert.rejects(()=>scopes.capture(event,local!.token,'local'),/ATTACH_OWNER/);
  await assert.rejects(()=>scopes.open(event,'conversation','missing',null),/ATTACH_OWNER/);
});
