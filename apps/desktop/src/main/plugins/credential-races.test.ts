import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginStore } from './store.js';
import { createMemoryVault, type PluginVault } from './vault.js';

const json = (data: unknown) => new Response(JSON.stringify(data), {status: 200, headers: {'Content-Type':'application/json'}});
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release=r; }); return {promise,release}; }
const grant = (token: string) => JSON.stringify({v:1,kind:'oauth',access_token:token,refresh_token:'synthetic-refresh',expires_at:1,scope:'https://www.googleapis.com/auth/drive'});

test('listing a new grant during its vault commit waits for the complete identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mux-credential-commit-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const memory = createMemoryVault(), visible = gate(), resume = gate();
  const vault: PluginVault = {
    retrieve: key => memory.retrieve(key), remove: key => memory.remove(key),
    store: async (key, value) => { await memory.store(key, value); visible.release(); await resume.promise; },
  };
  let probes = 0;
  const store = new PluginStore(root, vault, () => {}, async () => { probes++; return json({login:'fixture',id:1}); },
    'session', () => ({installed:false}));
  const saved = store.storeGrant('github', 'synthetic-test-grant');
  try {
    await visible.promise;
    await store.list();
    assert.equal(probes, 0);
    resume.release(); await saved;
    let state;
    for(let i=0; i<100; i++) {
      state = (await store.list()).find(s => s.id === 'github');
      if(state?.status === 'connected') break;
      await new Promise(resolve => setTimeout(resolve,10));
    }
    assert.equal(state?.status,'connected'); assert.equal(probes,1);
  } finally {resume.release();await saved;await store.forget('github');}
});

test('binary downloads cancel the reader at the presentation byte limit', async () => {
  const dir=await mkdtemp(join(tmpdir(),'bounded-binary-')),vault=createMemoryVault();let pulled=0,cancelled=false;
  await vault.store('drive','synthetic-token');
  const fake=(async()=>new Response(new ReadableStream<Uint8Array>({pull(controller){pulled++;controller.enqueue(new Uint8Array(65536));},cancel(){cancelled=true;}}))) as typeof fetch;
  const store=new PluginStore(dir,vault,()=>{},fake,'session');
  try { const result=await store.readTool('drive','file_download',{fileId:'fixture'});assert.equal(result.truncated,true);assert.equal(Buffer.from(result.data as string,'base64').length,4*1024*1024);assert.ok(pulled<=67);assert.equal(cancelled,true); }
  finally {await store.forget('drive');await rm(dir,{recursive:true,force:true});}
});

test('late read results are fenced after disconnect and deferred credentials trigger no identity request', async () => {
  const dir=await mkdtemp(join(tmpdir(),'late-read-')),vault=createMemoryVault(),entered=gate(),resume=gate();let calls=0;
  await vault.store('github','synthetic-account');
  const fake=(async()=>{calls++;entered.release();await resume.promise;return json([{title:'synthetic private result'}]);}) as typeof fetch;
  const store=new PluginStore(dir,vault,()=>{},fake,'session');
  const read=store.readTool('github','repo_issues_list',{owner:'fixture',repo:'fixture'}).then(()=>null,error=>error);
  try {
    await entered.promise;await store.forget('github');resume.release();
    assert.match(String(await read),/PLUGIN_STALE_AUTHORITY/);
    await store.storeToken('linear','synthetic-deferred');await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls,1,'deferred identity probe sends no request');
  } finally {resume.release();await read;await store.forget('linear');await rm(dir,{recursive:true,force:true});}
});

for (const action of ['forget','replace'] as const) test(`expired refresh cannot ${action === 'forget' ? 'resurrect a disconnected grant' : 'overwrite a replacement grant'}`, {timeout:10000}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'credential-race-')); const vault=createMemoryVault();
  const entered=gate(), resume=gate(); const apiCalls: string[]=[];
  await vault.store('drive',grant('synthetic-old'));
  const fakeFetch=(async (input: unknown, init?: RequestInit) => {
    if(String(input)==='https://oauth2.googleapis.com/token') {entered.release(); await resume.promise; return json({access_token:'synthetic-refreshed-old',expires_in:3600});}
    apiCalls.push(String(input)); return json({files:[],user:{displayName:'Synthetic'}});
  }) as typeof fetch;
  const store=new PluginStore(dir,vault,()=>{},fakeFetch,'session',undefined,undefined,undefined,{MUXCODE_DRIVE_CLIENT_ID:'synthetic-client'}, { isPackaged: false });
  const read=store.readTool('drive','files_list',{}).then(()=>null,e=>e);
  try {
    await entered.promise;
    if(action==='forget') await store.forget('drive'); else await store.storeToken('drive','synthetic-new-account');
    resume.release(); await read;
    assert.equal(await vault.retrieve('drive'),action==='forget'?null:'synthetic-new-account');
    assert.equal(apiCalls.filter(url=>url.includes('/files')).length,0,'no resource dispatch after revocation/replacement');
  } finally {resume.release();await read;await store.forget('drive');await rm(dir,{recursive:true,force:true});}
});

test('dequeued approval cannot execute under a concurrently replaced account', {timeout:10000}, async () => {
  const dir=await mkdtemp(join(tmpdir(),'approval-race-')); const memory=createMemoryVault(); const entered=gate(),resume=gate(); let hold=false;
  const vault:PluginVault={store:(k,v)=>memory.store(k,v),remove:k=>memory.remove(k),retrieve:async k=>{const raw=await memory.retrieve(k);if(hold&&k==='github'){hold=false;entered.release();await resume.promise;}return raw;}};
  await memory.store('github','synthetic-account-A');
  const writes: string[]=[];
  const fakeFetch=(async (_input: unknown,init?:RequestInit)=>{if(init?.method==='POST')writes.push(new Headers(init.headers).get('Authorization')??'');return json({login:'synthetic',id:123});}) as typeof fetch;
  const store=new PluginStore(dir,vault,()=>{},fakeFetch,'session');
  const card=await store.requestWrite('github','issue_comment_create','synthetic local recording only',{owner:'fixture',repo:'fixture',number:1,body:'synthetic'});
  hold=true;const decision=store.decide(card.approvalId,'approve');
  try {await entered.promise;await store.storeToken('github','synthetic-account-B');resume.release();const result=await decision;assert.equal(result.status,'failed');assert.equal(writes.length,0,'old approval must not use new account');}
  finally {resume.release();await decision;await store.forget('github');await rm(dir,{recursive:true,force:true});}
});
