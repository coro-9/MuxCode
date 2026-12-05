import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { updateFixture } from './app-updates.fixture.js';
import { AppUpdateController } from './app-updates.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { openUpdateSecurityLedger } from './update-security-ledger.js';
import { registerAppUpdateIpc } from './app-update-ipc.js';
import { OPERATION_REGISTRY, requireOperation } from './operation-registry.js';
import { secureIpc } from './providers/secure-ipc.js';
import { conversationAuthorityIpc } from './trusted-conversation-ipc.js';
import { TrustedConversationAuthority } from './trusted-conversation-authority.js';

const current = () => true;
const channels = ['app-update:open','app-update:status','app-update:action','app-update:close'] as const;
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function ingress(f = updateFixture(), production = false) {
  const handlers = new Map<string, Function>(); let permitted = true, registryReads = 0;
  const sender = Object.assign(new EventEmitter(), { id: 42, mainFrame: {}, isDestroyed: (): boolean => false });
  const event: any = { sender, senderFrame: sender.mainFrame };
  const valid = (e: any) => e.sender === sender && e.senderFrame === sender.mainFrame && !sender.isDestroyed();
  const denied = async (): Promise<never> => { throw Error('UNEXPECTED_CONVERSATION_OR_NATIVE_ACCESS'); };
  const load = async () => { registryReads++; return { version: 1, projects: [], conversations: [], drafts: {} } as any; };
  const authority = new TrustedConversationAuthority(load, { choose: denied, chooseMany: denied, confirm: denied, flush: denied, resume() {} }, e => permitted && valid(e));
  const raw: any = { handle(name: string, listener: Function) { if (handlers.has(name)) throw Error('DUPLICATE_HANDLER'); handlers.set(name, listener); } };
  const ipc = conversationAuthorityIpc(secureIpc(raw, valid), authority, { load, save: denied });
  registerAppUpdateIpc(ipc, valid, production ? undefined : () => new AppUpdateController(f.deps));
  return { f, ipc, event, sender, handlers, authority, reads: () => registryReads, deny: () => { permitted = false; }, call: (name: string, ...args: any[]) => handlers.get(name)!(event, ...args) };
}
async function offer(f = updateFixture(), c = f.controller) {
  const s = await c.check(current); assert.equal(s.state, 'verified-available');
  if (s.state !== 'verified-available') throw Error('NO_OFFER'); return s;
}
async function prepare(f = updateFixture(), c = f.controller) {
  const s = await offer(f,c), next = await c.action({ kind: 'download-install', token: s.offerId, approved: true },current);
  assert.equal(next.state,'restart-awaiting-approval'); if (next.state !== 'restart-awaiting-approval') throw Error('NO_PREPARED'); return next;
}
function durable() {
  const f = updateFixture(), dir = fs.mkdtempSync(path.join(os.tmpdir(),'TEST-ONLY-f2-ledger-')), initial = f.ledger.read();
  const file = path.join(dir,'update-security.json'), bytes = Buffer.from(JSON.stringify(initial)); fs.writeFileSync(file,bytes);
  // Synthetic witness only; production protected witness remains unprovisioned.
  let witness = { revision: 0, sha256: createHash('sha256').update(bytes).digest('hex') };
  const port = { read: () => ({ ...witness }), compareAndSwap(a: typeof witness,b: typeof witness) { if (JSON.stringify(a) !== JSON.stringify(witness)) return false; witness = { ...b }; return true; } };
  const ledger = openUpdateSecurityLedger(dir,port), deps = { ...f.deps, ledger }, controller = new AppUpdateController(deps);
  return { f, file, bytes, ledger, controller, reopen: () => new AppUpdateController({ ...deps, ledger: openUpdateSecurityLedger(dir,port) }) };
}

test('F1 real startup registration accepts exactly four update operations without conversation authority or I/O', async () => {
  const h = ingress(undefined,true);
  try {
    for (const name of channels) { assert.ok(Object.hasOwn(OPERATION_REGISTRY,name)); assert.ok(requireOperation(name)); assert.ok(h.handlers.has(name)); }
    const s = await h.call('app-update:open');
    assert.deepEqual(s.state,{state:'disabled', reason:'installed-security-capability-unconfigured'});
    assert.deepEqual(await h.call('app-update:status',s.lease),s.state);
    assert.equal((await h.call('app-update:action',s.lease,{kind:'restart',token:'unearned',approved:true})).state,'blocked');
    await h.call('app-update:close',s.lease); assert.equal(h.reads(),0); assert.equal(h.f.requests.length,0);
  } finally { h.authority.close(); }
});
test('F1 real wrapper rejects unknown/lookalike channels and duplicate registration', () => {
  const h = ingress(); try {
    for (const name of ['app-update:*','app-update:install','app-update:Open','app-update:open:extra','app-update:open ','__proto__']) assert.throws(() => h.ipc.handle(name,()=>{}), /IPC_POLICY_UNREGISTERED/);
    assert.throws(() => registerAppUpdateIpc(h.ipc,()=>true), /DUPLICATE_HANDLER/);
    assert.equal([...h.handlers.keys()].filter(k=>k.startsWith('app-update:')).length,4);
  } finally { h.authority.close(); }
});
for (const bad of ['foreign-window','subframe','authority-denied','destroyed']) test('F1 all four channels reject '+bad+' through composed production guards', async () => {
  const h = ingress(); try {
    const s = await h.call('app-update:open'); await turn();
    let e = h.event;
    if (bad === 'foreign-window') e = { ...e, sender: { ...h.sender, mainFrame: e.senderFrame, isDestroyed: () => false } };
    if (bad === 'subframe') e = { ...e, senderFrame: {} };
    if (bad === 'authority-denied') h.deny();
    if (bad === 'destroyed') h.sender.isDestroyed = () => true;
    for (const name of channels) await assert.rejects(() => h.handlers.get(name)!(e,...(name === 'app-update:open' ? [] : name === 'app-update:action' ? [s.lease,{kind:'download-install',token:'x',approved:true}] : [s.lease])), /IPC_SENDER/);
    assert.equal(h.f.effects.length,0); assert.equal(h.reads(),0);
  } finally { h.authority.close(); }
});
test('F1/F2 replacement lease rejects old tokens and has only one active owner', async () => {
  const h = ingress(); try {
    const a = await h.call('app-update:open'); await turn(); const b = await h.call('app-update:open'); await turn();
    assert.notEqual(a.lease,b.lease); assert.equal(h.sender.listenerCount('did-start-navigation'),1);
    for (const name of channels.slice(1)) await assert.rejects(() => h.call(name,a.lease,...(name==='app-update:action'?[{kind:'restart',token:'old',approved:true}]:[])), /UPDATE_SESSION/);
    assert.equal((await h.call('app-update:status',b.lease)).state,'verified-available');
    h.sender.emit('did-start-navigation'); await assert.rejects(() => h.call('app-update:status',b.lease), /UPDATE_SESSION/);
  } finally { h.authority.close(); }
});
test('F1 production authority rejects frame replacement after async action before projection or effects', async () => {
  const h = ingress(); let release!: () => void; const held = new Promise<void>(r=>release=r);
  try {
    const s = await h.call('app-update:open'); await turn(); const state = await h.call('app-update:status',s.lease); assert.equal(state.state,'verified-available');
    h.f.beforeHop = async url => { if (url.endsWith('.nupkg')) await held; };
    const action = h.call('app-update:action',s.lease,{kind:'download-install',token:state.offerId,approved:true}); await turn();
    h.sender.mainFrame = {}; release(); await assert.rejects(action,/UPDATE_SESSION/); assert.ok(!h.f.effects.includes('fake-prepare-install'));
  } finally { release(); h.authority.close(); }
});

test('F2 A1/A2 discovery and Later are non-authorizing: durable ledger bytes/revision unchanged', async () => {
  const d = durable(); await offer(d.f,d.controller); assert.equal(d.f.requests.length,2); assert.equal(d.f.effects.length,0);
  assert.deepEqual(fs.readFileSync(d.file),d.bytes); assert.equal(d.ledger.read().revision,0); assert.equal(d.controller.snapshot().state,'verified-available');
});
test('F2 A3/A3b/A4 same controller, recreated controller and closed offer reoffer the same valid signed release', async () => {
  const d = durable(), first = await offer(d.f,d.controller), second = await offer(d.f,d.controller); assert.notEqual(first.offerId,second.offerId);
  d.controller.invalidate(); const next = d.reopen(); const third = await offer(d.f,next); assert.notEqual(second.offerId,third.offerId);
  assert.equal(d.f.effects.length,0); assert.equal(d.f.requests.filter(u=>u.endsWith('.nupkg')).length,0); assert.deepEqual(fs.readFileSync(d.file),d.bytes);
});
test('F2 A5 transient download failure leaves durable floor unchanged and permits retry', async () => {
  const d = durable(), offered = await offer(d.f,d.controller); d.f.beforeHop = async u => { if (u.endsWith('.nupkg')) throw Error('TEST connection reset'); };
  assert.equal((await d.controller.action({kind:'download-install',token:offered.offerId,approved:true},current)).state,'blocked');
  assert.deepEqual(fs.readFileSync(d.file),d.bytes); d.f.beforeHop = undefined; await offer(d.f,d.reopen()); assert.ok(!d.f.effects.includes('fake-prepare-install'));
});
test('F2 A6 preparation is accepted durably, Later/reload allows exact revalidation with new consent', async () => {
  const d = durable(), ready = await prepare(d.f,d.controller); assert.equal(d.ledger.read().version,'1.0.1'); assert.equal(d.ledger.read().revision,1);
  assert.deepEqual(await d.controller.check(current),ready); assert.ok(!d.f.effects.includes('fake-restart'));
  d.controller.invalidate(); const c = d.reopen(), again = await offer(d.f,c); assert.ok(again.offerId);
  assert.equal((await c.action({kind:'restart',token:ready.restartId,approved:true},current)).state,'blocked'); assert.ok(!d.f.effects.includes('fake-restart'));
  const rePrepared = await prepare(d.f,c); await c.action({kind:'restart',token:rePrepared.restartId,approved:true},current); assert.equal(d.f.effects.filter(x=>x==='fake-restart').length,1);
});
test('F2 preparation failure after accepted commitment is retryable only with the exact accepted receipt', async () => {
  const d = durable(), s = await offer(d.f,d.controller), real = d.f.adapter.prepareInstall;
  d.f.adapter.prepareInstall = async () => { throw Error('TEST prepare failure'); };
  assert.equal((await d.controller.action({kind:'download-install',token:s.offerId,approved:true},current)).state,'blocked');
  assert.equal(d.ledger.read().version,'1.0.1'); d.f.adapter.prepareInstall = real; await offer(d.f,d.reopen());
  d.f.metadata.issuedAt -= 1; assert.equal((await d.reopen().check(current)).state,'blocked');
});
test('F2 A7 route invalidation fences an old action but does not consume a discovered version', async () => {
  const f = updateFixture(), s = await offer(f); f.controller.invalidate('route-changed');
  const c = new AppUpdateController(f.deps); await offer(f,c);
  assert.equal((await f.controller.action({kind:'download-install',token:s.offerId,approved:true},()=>false)).state,'blocked'); assert.equal(f.effects.length,0);
});
test('F2 A8 concurrent checks deduplicate requests and return one active offer', async () => {
  const f = updateFixture(); let release!: () => void; const hold = new Promise<void>(r=>release=r); f.beforeHop = async()=>hold;
  const a = f.controller.check(current), b = f.controller.check(current); release(); const [one,two] = await Promise.all([a,b]);
  assert.equal(f.requests.length,2); assert.deepEqual(one,two); assert.equal(one.state,'verified-available');
});
test('F2 A8 check during approved download does not create a second prompt or cancel the action', async () => {
  const f = updateFixture(), s = await offer(f); let release!: () => void; const hold = new Promise<void>(r=>release=r);
  f.beforeHop = async u=>{if(u.endsWith('.nupkg'))await hold};
  const action = f.controller.action({kind:'download-install',token:s.offerId,approved:true},current); await turn();
  assert.equal((await f.controller.check(current)).state,'downloading'); release(); assert.equal((await action).state,'restart-awaiting-approval'); assert.equal(f.requests.length,3);
});
test('F2 A9 exact accepted receipt can reoffer; older, rebound, expired and rolled-back security state cannot', async () => {
  const d = durable(); await prepare(d.f,d.controller); d.controller.invalidate(); await offer(d.f,d.reopen());
  d.f.metadata.sha256 = 'e'.repeat(64); assert.equal((await d.reopen().check(current)).state,'blocked');
  fs.writeFileSync(d.file,d.bytes); assert.equal((await d.reopen().check(current)).state,'blocked');
  for(const patch of [{version:'0.9.0'},{expiresAt:1_800_000_000_000},{channel:'beta'},{arch:'arm64'}]) { const f=updateFixture(); Object.assign(f.metadata,patch); assert.notEqual((await f.controller.check(current)).state,'verified-available'); }
});
test('F2 A9 installed or genuinely higher accepted versions prevent a redundant/downgrade offer', async () => {
  const f=updateFixture(); f.setRecord({...f.ledger.read(),version:'1.0.2',metadataSha256:'a'.repeat(64)}); assert.notEqual((await f.controller.check(current)).state,'verified-available');
  const g=updateFixture(); (g.adapter.identity as any).version='1.0.1';
  g.setRecord({...g.ledger.read(),binding:installedUpdateBinding(g.source,g.adapter.identity)});
  assert.equal((await new AppUpdateController(g.deps).check(current)).state,'current');
});
test('F2 accepted receipt retry still requires fresh valid signature and current protected clock', async () => {
  const d=durable(); await prepare(d.f,d.controller); d.controller.invalidate();
  const original=d.f.metadata.expiresAt; d.f.now=original;
  assert.equal((await d.reopen().check(current)).state,'blocked');
  d.f.now=1_800_000_000_000; const envelope=JSON.parse(d.f.encode(d.f.metadata).toString());
  envelope.signature='A'.repeat(envelope.signature.length); d.f.envelope=Buffer.from(JSON.stringify(envelope));
  assert.equal((await d.reopen().check(current)).state,'blocked');
  assert.equal(d.f.effects.filter(x=>x==='fake-prepare-install').length,1);
});
test('F2 A10 genuinely newer signed 1.0.2 can supersede an accepted 1.0.1 receipt', async () => {
  const f=updateFixture(); await prepare(f); f.controller.invalidate(); f.metadata.version='1.0.2';
  f.metadata.artifactUrl=f.metadata.artifactUrl.replaceAll('1.0.1','1.0.2');
  const r=f.release(); r.tag_name='v1.0.2';r.html_url=r.html_url.replaceAll('1.0.1','1.0.2');for(const a of r.assets){a.name=a.name.replaceAll('1.0.1','1.0.2');a.browser_download_url=a.browser_download_url.replaceAll('1.0.1','1.0.2')}f.releaseHint=r;
  const s=await offer(f,new AppUpdateController(f.deps));assert.equal(s.version,'1.0.2'); assert.equal(f.ledger.read().version,'1.0.1','newer discovery still cannot commit');
});

const extra = (f: ReturnType<typeof updateFixture>, name: string) => ({name,state:'uploaded',content_type:'application/octet-stream',size:1,browser_download_url:f.metadata.artifactUrl.slice(0,f.metadata.artifactUrl.lastIndexOf('/')+1)+name});
for(const [label,names] of [['B1',[]],['B2',['MuxCode-Setup-1.0.1.exe']],['B3',['RELEASES','source.zip','source.tar.gz']],['B4',['checksums.txt','README.txt','muxcode-update.json.sha512','muse_code_desktop_windows-1.0.1-full.nupkg.sha256']]] as const) test('F3 '+label+' unique mandatory assets plus benign extras are accepted but never fetched', async()=>{
  const f=updateFixture(); const r=f.release();r.assets.push(...names.map(n=>extra(f,n)));f.releaseHint=r;await offer(f);assert.equal(f.requests.length,2);assert.ok(f.requests.every(u=>!names.some(n=>u.endsWith('/'+n))));assert.equal(f.effects.length,0);
});
for(const name of ['Muxcode-Update.JSON','muxcode-update.json.exe','../muxcode-update.json','muxcode-update.json.',' muxcode-update.json','muxcode-update.json%00','ｍuxcode-update.json','muse_code_desktop_windows-1.0.1-full.nupkg.exe']) test('F3 B5 confusable extra cannot disguise a required asset: '+name,async()=>{
  const f=updateFixture();const r=f.release();r.assets.push(extra(f,name));f.releaseHint=r;assert.equal((await f.controller.check(current)).state,'blocked');
});
test('F3 B5 missing/duplicate/URL-alias required assets remain rejected',async()=>{
  for(const kind of ['missing','duplicate','alias','checksum-alias']){const f=updateFixture(),r=f.release();if(kind==='missing')r.assets.shift();if(kind==='duplicate')r.assets.push({...r.assets[0]});if(kind==='alias'||kind==='checksum-alias')r.assets.push({...r.assets[0],name:kind==='alias'?'unrelated.txt':'muxcode-update.json.sha256'});f.releaseHint=r;assert.equal((await f.controller.check(current)).state,'blocked');}
});
test('F3 bounded inventory accepts 128 safe entries and rejects 129',async()=>{
  for(const count of [128,129]){const f=updateFixture(),r=f.release();while(r.assets.length<count)r.assets.push(extra(f,'extra-'+r.assets.length+'.txt'));f.releaseHint=r;assert.equal((await f.controller.check(current)).state,count===128?'verified-available':'blocked');}
});
test('F3 B6-B8 benign extras never bypass mandatory identity, size, type, signature or tag binding',async()=>{
  for(const attack of ['repo','draft','prerelease','type','size','url','envelope-size','signature','binding']){
    const f=updateFixture(),r=f.release();r.assets.push(extra(f,'checksums.txt'));
    if(attack==='repo')r.html_url='https://github.com/foreign/repo/releases/tag/v1.0.1';
    if(attack==='draft'||attack==='prerelease')r[attack]=true;
    if(attack==='type')r.assets[1].content_type='text/html';if(attack==='size')r.assets[1].size=0;
    if(attack==='url')r.assets[1].browser_download_url='https://evil.test/update.nupkg';if(attack==='envelope-size')r.assets[0].size++;
    if(attack==='signature')f.envelope=Buffer.from('{}');if(attack==='binding')f.metadata.version='1.0.2';
    f.releaseHint=r;assert.equal((await f.controller.check(current)).state,'blocked',attack);assert.equal(f.effects.length,0);
  }
});
