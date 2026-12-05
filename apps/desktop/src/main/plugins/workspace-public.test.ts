import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { registerPluginIpc } from './ipc.js';
import { PluginStore } from './store.js';
import { createMemoryVault } from './vault.js';

const publicClient = '12345-test.apps.googleusercontent.com';
const githubClient = '0123456789abcdefabcd';
const json = (value: unknown) => new Response(JSON.stringify(value));

test('public IPC offers fixed web destinations without a Google grant, scope request or workspace identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-web-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const vault = createMemoryVault(), opened: string[] = [], network: string[] = [];
  const store = new PluginStore(root, vault, undefined, async input => {
    network.push(String(input));
    return json({device_code:'fixture-device',user_code:'FIXTURE',verification_uri:'https://github.com/login/device'});
  }, 'session', () => ({installed:false}), undefined, url => {opened.push(url);},
  {MUXCODE_GOOGLE_CLIENT_ID:'developer',MUXCODE_GOOGLE_WORKSPACE_ACCESS:'reviewer-consent'},
  {isPackaged:true, googleWorkspaceAccess:'existing-grants-and-web', publisherClients:{googleDesktopClientId:publicClient,githubClientId:githubClient}});
  const handlers = new Map<string,(e:IpcMainInvokeEvent,...args:unknown[])=>unknown>();
  const sender = {} as IpcMainInvokeEvent;
  registerPluginIpc({handle:(channel,fn) => {handlers.set(channel,fn);}},store,e=>e===sender,
    {openExternal: url => {opened.push(url);}});
  const invoke = (channel:string,...args:unknown[]) => Promise.resolve(handlers.get(channel)!(sender,...args));
  for(const id of ['gmail','drive'] as const){
    const card=(await store.list()).find(s=>s.id===id)!;
    assert.equal(card.status,'web-access'); assert.equal(card.workspaceWeb,true); assert.equal(card.hasToken,false);
    await assert.rejects(invoke('plugin:connectStart',id),/PLUGIN_WORKSPACE_WEB_ONLY/);
    await assert.rejects(invoke('plugin:connectOpen',id),/PLUGIN_WORKSPACE_WEB_ONLY/);
    await invoke('plugin:openWorkspaceWeb',id);
    assert.equal(await vault.retrieve(id),null);
    assert.equal((await store.list()).find(s=>s.id===id)?.status,'web-access');
  }
  for(const args of [[],['github'],['https://mail.google.com/mail/'],['drive','https://other.invalid/']]){
    await assert.rejects(invoke('plugin:openWorkspaceWeb',...args),/PLUGIN_WORKSPACE_WEB_ID/);
  }
  await assert.rejects(Promise.resolve(handlers.get('plugin:openWorkspaceWeb')!({} as IpcMainInvokeEvent,'gmail')),/IPC_SENDER/);
  assert.deepEqual(opened,['https://mail.google.com/mail/','https://drive.google.com/drive/']);
  assert.deepEqual(network,[]);
  await invoke('plugin:connectStart','github');
  await invoke('plugin:connectCancel','github');
  assert.deepEqual(network,['https://github.com/login/device/code']);
  assert.equal(opened.at(-1),'https://github.com/login/device');
});

test('public app keeps valid legacy access and renews only grants bound to its current Google client', async t => {
  for (const kind of ['legacy-valid','legacy-expired','foreign-expired','bound-expired'] as const){
    const root=await mkdtemp(join(tmpdir(),'workspace-grant-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const vault=createMemoryVault(), seen:string[]=[];
    const grant={v:1,kind:'oauth',access_token:'fixture-current',refresh_token:'fixture-refresh',
      expires_at:Date.now()+(kind==='legacy-valid'?60_000:-1000),
      ...(kind==='bound-expired'?{client_id:publicClient}:kind==='foreign-expired'?{client_id:'other'}:{})};
    const raw=JSON.stringify(grant);
    await vault.store('gmail',raw);
    if (kind !== 'legacy-valid') {
      const credStamp=createHash('sha256').update(raw).digest('hex').slice(0,32);
      await writeFile(join(root,'plugin-config.json'), JSON.stringify({verified:{gmail:{
        account:'fixture@example.invalid', verifiedAt:new Date().toISOString(), credStamp}}}));
    }
    const store=new PluginStore(root,vault,undefined,async (input,init)=>{
      const url=String(input); seen.push(url);
      if(url==='https://oauth2.googleapis.com/token'){
        const form=new URLSearchParams(String(init?.body));
        assert.equal(form.get('grant_type'),'refresh_token');assert.equal(form.get('client_id'),publicClient);
        assert.equal(form.get('refresh_token'),'fixture-refresh');
        return json({access_token:'fixture-renewed',refresh_token:'fixture-rotated',expires_in:3600});
      }
      assert.match(url,/^https:\/\/(gmail|www)\.googleapis\.com\/gmail\/v1\/users\/me\/profile$/);
      assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer '+(kind==='bound-expired'?'fixture-renewed':'fixture-current'));
      return json({emailAddress:'fixture@example.invalid'});
    },'os',()=>({installed:false}),undefined,undefined,{},{
      isPackaged:true,publisherClients:{googleDesktopClientId:publicClient},googleWorkspaceAccess:'existing-grants-and-web'});
    const expected=kind==='legacy-valid'||kind==='bound-expired'?'connected':'needs-attention';
    for(let i=0;i<200;i++){
      if((await store.list()).find(s=>s.id==='gmail')?.status===expected)break;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    const card=(await store.list()).find(s=>s.id==='gmail')!;
    assert.equal(card.status,expected,kind);assert.equal(card.workspaceWeb,true);
    assert.equal(seen.length,kind==='bound-expired'?2:kind==='legacy-valid'?1:0,kind);
    const saved=JSON.parse((await vault.retrieve('gmail'))!);
    if(kind==='bound-expired'){assert.equal(saved.client_id,publicClient);assert.equal(saved.refresh_token,'fixture-rotated');}
    else assert.deepEqual(saved,grant);
    await assert.rejects(store.connectStart('gmail'),/PLUGIN_WORKSPACE_WEB_ONLY/);
    await store.forget('gmail');assert.equal(await vault.retrieve('gmail'),null);
  }
});

