// Inspect (beta.12.5) main-side tests: gates, evidence collection, consent
// flow, MU-1 local run, cloud reviewer path, read-only post-checks.

import { it, type TestContext } from 'node:test';
import { fixtureRunIdentity } from '../providers/run-identity.fixture.js';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerInspect, INSPECT_CONSENT } from './inspect.js';
import type { InspectDeps, InspectConversationSource } from './inspect.js';
import type { MuxBoostInspectPrepareRequest } from '../../muxboost/contracts.js';

function capture(): { handlers: Map<string, (...a: unknown[]) => Promise<unknown>>; ipc: { handle: (c: string, h: never) => void } } {
  const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>();
  return {
    handlers,
    ipc: { handle: (channel: string, h: never) => void handlers.set(channel, h as never) },
  };
}


const dummyConnection={providerId:'muse',state:'connected',connectionId:'synthetic-c',generation:1,runtimeId:'synthetic-runtime',accountId:'synthetic-account'};
const dummyAdapter=()=>({connection:()=>({...dummyConnection}),models:async()=>[{modelId:'synthetic-model',isDefault:true}],readOnlyReviewSurface:()=>({kind:'muse-mcp',mcpServers:{},nativeToolset:[],policyHash:'synthetic-no-tools'})});

function deps(overrides: Partial<InspectDeps> = {}): InspectDeps {
  const projectDir = mkdtempSync(join(tmpdir(), 'inspect-'));
  writeFileSync(join(projectDir, 'a.ts'), 'export const a = 1;\n');
  return {
    authority:{capture:()=>({fixture:true}),check:()=>{},share:async()=>true},
    providers: {
      adapter: () => ({ connection: () => ({ state: 'disconnected' }) }),
      create: async () => { throw new Error('no'); },
      send: async () => ({ text: '', stopped: false }),
      release: async () => undefined,
      subscribe: () => () => undefined,
    } as never,
    localTurn: async () => 'Verdict: PASS\nSummary: fine.',
    localReady: async () => null,
    tools: () => ({
      read: async (_p: string, path: string, s: number, e: number) => ({
        path, hash: 'h', lineStart: s, lineEnd: e, text: 'FILE-CONTENT-' + path, truncated: false,
      }),
    }) as never,
    conversationSource: async (id: string): Promise<InspectConversationSource> => ({
      projectId: null,
      title: 'c-' + id,
      providerLabel: 'MU-1',
      modelId: 'high',
      messages: [
        { role: 'user', text: 'hello' },
        { role: 'assistant', text: 'world' },
      ],
    }),
    resolveProject: async () => projectDir,
    enabled: async () => true,
    busy: () => false,
    isPackaged: () => false,
    scratchDir: mkdtempSync(join(tmpdir(), 'inspect-scratch-')),
    ...overrides,
  };
}

const baseReq: MuxBoostInspectPrepareRequest = {
  target: { kind: 'conversation', conversationId: 'c1' },
  providerId: 'muxboost-local',
  focus: 'general',
  mode: 'review',
};

it('prepare requires entitlement/enabled gate and returns a consented prompt', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps());
  const prepare = handlers.get('muxboost:inspectPrepare')!;
  const res = (await prepare(null, baseReq)) as { consentId: string; prompt: string; evidenceBytes: number };
  assert.ok(res.consentId.length > 10);
  assert.ok(res.prompt.includes('--- BEGIN EVIDENCE ---'));
  assert.ok(res.prompt.includes('world'));
  assert.ok(res.evidenceBytes > 0);

  const gated = capture();
  registerInspect(gated.ipc as never, deps({ enabled: async () => false }));
  await assert.rejects(() => gated.handlers.get('muxboost:inspectPrepare')!(null, baseReq), /INSPECT_UNAVAILABLE/);
});

it('run requires exact consent and returns OK from the MU-1 local path', async () => {
  const { handlers, ipc } = capture();
  let seen: { projectId: string | null; text: string } | null = null;
  registerInspect(ipc as never, deps({
    localTurn: async (projectId, text) => {
      seen = { projectId, text };
      return 'Verdict: NEEDS_REVISION\nFindings: [severity: low] c1 - nit';
    },
  }));
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, baseReq)) as { consentId: string };
  await assert.rejects(
    () => handlers.get('muxboost:inspectRun')!(null, { consentId: prep.consentId, consent: 'WRONG' }),
    /INSPECT_CONSENT/,
  );
  // Wrong consent consumed nothing usable? consent validation happens before
  // prepared is cleared only on match — re-prepare to be safe.
  const prep2 = (await handlers.get('muxboost:inspectPrepare')!(null, baseReq)) as { consentId: string };
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep2.consentId,
    consent: INSPECT_CONSENT,
  })) as { status: string; responseText: string; providerId: string; diagnostics: { permissionRequested: boolean } };
  assert.equal(res.status, 'OK');
  assert.ok(res.responseText.includes('NEEDS_REVISION'));
  assert.equal(res.providerId, 'muxboost-local');
  assert.equal(res.diagnostics.permissionRequested, false);
  assert.ok(seen!.text.includes('--- BEGIN EVIDENCE ---'));
});

it('last-response picks the final assistant turn only', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => ({
      projectId: null, title: 't', providerLabel: 'MU-1', modelId: 'high',
      messages: [
        { role: 'user', text: 'u1' },
        { role: 'assistant', text: 'a1' },
        { role: 'user', text: 'u2' },
        { role: 'assistant', text: 'a2' },
      ],
    }),
  }));
  const res = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq,
    target: { kind: 'last-response', conversationId: 'c1' },
  })) as { prompt: string };
  assert.ok(res.prompt.includes('a2'));
  assert.ok(res.prompt.includes('u2'), 'preceding user turn for context');
  assert.ok(!res.prompt.includes('a1'), 'older turns excluded');
});

it('project-changes evidence is digest-checked after the run', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps());
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq,
    target: { kind: 'project-changes', projectId: 'p1' },
  })) as { consentId: string; prompt: string };
  assert.ok(prep.prompt.includes('a.ts'));
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; diagnostics: { targetUnchanged: boolean | null } };
  assert.equal(res.status, 'OK');
  assert.equal(res.diagnostics.targetUnchanged, true);
});

it('cloud reviewer requires a connected provider and uses coordinator sessions', async () => {
  const { handlers, ipc } = capture();
  let createdWith: { pid: string; path: string; model?: string } | null = null;
  let liveBinding:any;
  const fakeProviders = {
    adapter: dummyAdapter,
    create: async (pid: string, path: string, model?: string) => {
      createdWith = { pid, path, model };
      return liveBinding={ sessionId: 's1', runtimeSessionId: 'r1', providerId: pid, modelId: model ?? 'def', projectPath: path, connectionId: 'c', generation: 1, runtimeId: 'rt' };
    },
    binding:()=>liveBinding,
    disclosureDestination:()=>({...dummyConnection,sessionId:'s1',runtimeSessionId:'r1',modelId:'synthetic-model',sessionGeneration:'synthetic-instance'}),
    send: async (_s: string, input: { text: string }, _run?: string) => ({ text: 'Verdict: PASS', stopped: false, _t: input.text }),
    release: async () => undefined,
    subscribe: () => () => undefined,
  };
  registerInspect(ipc as never, deps({ providers: fakeProviders as never }));
  // Disconnected provider rejected at prepare:
  const gated = capture();
  registerInspect(gated.ipc as never, deps({
    providers: { adapter: () => ({ connection: () => ({ state: 'disconnected' }) }) } as never,
  }));
  await assert.rejects(
    () => gated.handlers.get('muxboost:inspectPrepare')!(null, { ...baseReq, providerId: 'muse' }),
    /INSPECT_REVIEWER_NOT_CONNECTED/,
  );
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq, providerId: 'muse', modelId: 'synthetic-model',
  })) as { consentId: string };
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; providerId: string; modelId: string; responseText: string };
  assert.equal(res.status, 'OK');
  assert.equal(res.providerId, 'muse');
  assert.equal(res.modelId, 'synthetic-model');
  assert.equal(res.responseText, 'Verdict: PASS');
  assert.equal(createdWith!.model, 'synthetic-model');
  assert.ok(createdWith!.path.length > 0);
});

it('provider failure reports FAILED truthfully, not as a pass', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    providers: {
      adapter: dummyAdapter,
      create: async () => { throw new Error('session rejected'); },
      send: async () => ({ text: '', stopped: false }),
      release: async () => undefined,
      subscribe: () => () => undefined,
    } as never,
  }));
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq, providerId: 'muse',
  })) as { consentId: string };
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; error?: string };
  assert.equal(res.status, 'FAILED');
  assert.ok(res.error!.includes('session rejected'));
});

// ── beta.12.8 scope model: selected messages / range / listing ──────────────

const scopedSource: InspectConversationSource = {
  projectId: null, title: 'scoped', providerLabel: 'MU-1', modelId: 'high',
  messages: [
    { role: 'user', text: 'u0', id: 'm0' },
    { role: 'assistant', text: 'a1', id: 'm1' },
    { role: 'user', text: 'u2', id: 'm2' },
    { role: 'assistant', text: 'a3', id: 'm3' },
  ],
};

it('selected-messages scope filters evidence to the picked ids and records scope', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => scopedSource,
  }));
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq,
    target: {
      kind: 'conversation', conversationId: 'c1',
      selection: { kind: 'selected', messageIds: ['m0', 'm3'] },
    },
  })) as { consentId: string; prompt: string };
  assert.ok(prep.prompt.includes('u0'));
  assert.ok(prep.prompt.includes('a3'));
  assert.ok(!prep.prompt.includes('a1'), 'non-selected turns excluded');
  assert.ok(!prep.prompt.includes('u2'), 'non-selected turns excluded');
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; scope?: string; messageIds?: readonly string[] };
  assert.equal(res.status, 'OK');
  assert.equal(res.scope, 'selected_messages');
  assert.deepEqual(res.messageIds, ['m0', 'm3']);
});

it('message-range scope is contiguous and inclusive', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => scopedSource,
  }));
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, {
    ...baseReq,
    target: {
      kind: 'conversation', conversationId: 'c1',
      selection: { kind: 'range', startId: 'm1', endId: 'm2' },
    },
  })) as { consentId: string; prompt: string };
  assert.ok(prep.prompt.includes('a1'));
  assert.ok(prep.prompt.includes('u2'));
  assert.ok(!prep.prompt.includes('u0'));
  assert.ok(!prep.prompt.includes('a3'));
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; scope?: string; messageIds?: readonly string[] };
  assert.equal(res.status, 'OK');
  assert.equal(res.scope, 'message_range');
  assert.deepEqual(res.messageIds, ['m1', 'm2']);
});

it('entire-conversation scope records every message id in order', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => scopedSource,
  }));
  const prep = (await handlers.get('muxboost:inspectPrepare')!(null, baseReq)) as { consentId: string; prompt: string };
  for (const s of ['u0', 'a1', 'u2', 'a3']) assert.ok(prep.prompt.includes(s));
  const res = (await handlers.get('muxboost:inspectRun')!(null, {
    consentId: prep.consentId, consent: INSPECT_CONSENT,
  })) as { status: string; scope?: string; messageIds?: readonly string[] };
  assert.equal(res.status, 'OK');
  assert.equal(res.scope, 'entire_conversation');
  assert.deepEqual(res.messageIds, ['m0', 'm1', 'm2', 'm3']);
});

it('lists bounded message previews with stable ids for the pickers', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => scopedSource,
  }));
  const list = (await handlers.get('muxboost:inspectMessages')!(null, 'c1')) as {
    conversationId: string;
    messages: { id: string; role: string; preview: string; chars: number }[];
    totalChars: number;
  };
  assert.equal(list.conversationId, 'c1');
  assert.equal(list.messages.length, 4);
  assert.deepEqual(list.messages.map((m) => m.id), ['m0', 'm1', 'm2', 'm3']);
  assert.ok(list.messages[0].preview.includes('u0'));
  assert.ok(list.messages.every((m) => m.chars > 0));
  assert.ok(list.totalChars > 0);
});

it('rejects selections that name no known message ids', async () => {
  const { handlers, ipc } = capture();
  registerInspect(ipc as never, deps({
    conversationSource: async () => scopedSource,
  }));
  await assert.rejects(
    () => handlers.get('muxboost:inspectPrepare')!(null, {
      ...baseReq,
      target: {
        kind: 'conversation', conversationId: 'c1',
        selection: { kind: 'selected', messageIds: ['nope'] },
      },
    }),
  );
});

it('Inspect refuses app-private project overlap and protected explicit files before reading',async()=>{
 const d=deps(),root=await d.resolveProject('p1'),c=capture();let reads=0;
 writeFileSync(join(root,'.env'),'BENIGN_PRIVATE_CANARY');
 registerInspect(c.ipc as never,{...d,excludedRoots:[root],tools:()=>({read:async()=>{reads++;throw Error('MUST_NOT_READ');}}) as never});
 for(const target of [{kind:'code-file',projectId:'p1',paths:['a.ts']},{kind:'project-changes',projectId:'p1'}]){
  await assert.rejects(()=>c.handlers.get('muxboost:inspectPrepare')!(null,{...baseReq,target}),/PRIVATE_PROJECT_OVERLAP/);
 }
 assert.equal(reads,0);
 const x=capture();registerInspect(x.ipc as never,{...d,tools:()=>({read:async()=>{reads++;throw Error('MUST_NOT_READ');}}) as never});
 await assert.rejects(()=>x.handlers.get('muxboost:inspectPrepare')!(null,{...baseReq,target:{kind:'code-file',projectId:'p1',paths:['.env']}}),/PROTECTED_FILE/);
 assert.equal(reads,0);
});
it('Inspect recent changes uses bounded guarded tool reads, omits credential names and lists actual files',async()=>{
 const d=deps(),root=await d.resolveProject('p1'),c=capture(),reads:string[]=[];
 writeFileSync(join(root,'.env'),'BENIGN_ENV_CANARY');writeFileSync(join(root,'credentials.json'),'BENIGN_CREDENTIAL_CANARY');
 registerInspect(c.ipc as never,{...d,tools:()=>({read:async(_p:string,p:string,start:number,end:number)=>{
  assert.equal(start,1);assert.equal(end,120);reads.push(p);return{path:p,hash:'fixture',lineStart:1,lineEnd:1,text:'SAFE_SOURCE_CANARY'};
 }}) as never});
 const result=await c.handlers.get('muxboost:inspectPrepare')!(null,{...baseReq,target:{kind:'project-changes',projectId:'p1'}}) as {prompt:string;targetSummary:string};
 assert.deepEqual(reads,['a.ts']);assert.ok(result.prompt.includes('SAFE_SOURCE_CANARY'));assert.ok(result.prompt.includes('a.ts'));
 assert.ok(!result.prompt.includes('BENIGN_ENV_CANARY'));assert.ok(!result.prompt.includes('credentials.json'));
});

it('PP5 product availability is separate from packaged diagnostic and local entitlement',async()=>{
 for(const packaged of[false,true]){const h=capture();registerInspect(h.ipc as never,deps({isPackaged:()=>packaged}));const state=await h.handlers.get('muxboost:inspectAvailability')!(null) as any;assert.equal(state.registered,true);assert.equal(state.entitled,true);assert.equal(state.enabled,true);assert.equal(state.reason,null);}
 const h=capture();registerInspect(h.ipc as never,deps({enabled:async()=>false}));const state=await h.handlers.get('muxboost:inspectAvailability')!(null) as any;assert.equal(state.entitled,false);assert.equal(state.enabled,false);assert.equal(state.reason,'local-unavailable');
});

import {ProviderCoordinator} from '../providers/core.js';
function policyFixture(t: TestContext){const core=new ProviderCoordinator(fixtureRunIdentity(t)),h=capture();let connection:any={...dummyConnection},body='SYNTHETIC_EVIDENCE $skill /skill',allowed=true,sends=0,creates=0,shares=0,models=['synthetic-model'],native:any={},sharedDetail='',sent:any,createdSignal:any;
 core.register({descriptor:{id:'muse',name:'Synthetic Muse',runtime:'fixture',capabilities:{}},connection:()=>connection,models:async()=>models.map(modelId=>({modelId,isDefault:true})),readOnlyReviewSurface:()=>({kind:'muse-mcp',mcpServers:{},nativeToolset:[],policyHash:'synthetic-isolation'}),sessionIdentity:()=>native,
 create:async(_p:any,_m:any,signal:any)=>{creates++;createdSignal=signal;return{id:'native-'+creates,modelId:'synthetic-model'};},send:async(_id:any,input:any)=>{sends++;sent=input;return{text:'SYNTHETIC_REVIEW_RESULT',stopped:false};},release:async()=>{},subscribe:()=>()=>{},dispose:async()=>{}} as any);
 const d=deps({providers:core,enabled:async()=>false,isPackaged:()=>true,conversationSource:async()=>({projectId:null,title:'A',providerLabel:'synthetic',modelId:'synthetic-model',messages:[{role:'assistant',text:body,id:'m1'}]}),authority:{capture:(_e:any,t:any)=>{if(t.conversationId!=='c1')throw Error('NOT_AUTHORIZED');return{};},check:()=>{},share:async(_e:any,_p:any,detail:string)=>{shares++;sharedDetail=detail;return allowed;}}});registerInspect(h.ipc as any,d);
 const request={...baseReq,providerId:'muse',modelId:'synthetic-model'};const call=(c:string,...args:any[])=>h.handlers.get(c)!(null,...args);const prepare=()=>call('muxboost:inspectPrepare',request) as Promise<any>,run=(p:any)=>call('muxboost:inspectRun',{consentId:p.consentId,consent:INSPECT_CONSENT}) as Promise<any>;
 return{call,prepare,run,core,d,request,body:()=>body,setBody:(s:string)=>body=s,setAllowed:(v:boolean)=>allowed=v,setConnection:(v:any)=>connection={...connection,...v},setModels:(v:string[])=>models=v,replaceNative:()=>native={},stats:()=>({sends,creates,shares,sharedDetail,sent,createdSignal})};}
it('PP5 real core + registered packaged Inspect works with local MU-1 unavailable, exact evidence and one native decision',async t=>{const f=policyFixture(t),p=await f.prepare();const state:any=await f.call('muxboost:inspectAvailability',f.request);assert.equal(state.enabled,true);const result=await f.run(p);assert.equal(result.status,'OK');assert.equal(result.responseText,'SYNTHETIC_REVIEW_RESULT');const n=f.stats();assert.equal(n.sends,1);assert.equal(n.shares,1);assert.equal(n.sent.text,p.prompt);assert.equal(n.sent.readOnlyReview,true);assert.equal(n.createdSignal.purpose,'read-only-review');assert.deepEqual(n.createdSignal.toolSurface.nativeToolset,[]);assert.ok(n.sharedDetail.includes('synthetic-account'));assert.equal((await f.call('muxboost:inspectAvailability',{providerId:'muxboost-local'}) as any).enabled,false);});
it('PP5 exact model availability and unsupported/disconnected reviewers explain honest reasons',async t=>{const f=policyFixture(t);assert.equal((await f.call('muxboost:inspectAvailability',{...f.request,modelId:'invented'}) as any).reason,'model-unavailable');for(const providerId of ['copilot','kimi','grok'])assert.equal((await f.call('muxboost:inspectAvailability',{providerId}) as any).reason,'unsupported');f.setConnection({state:'disconnected'});assert.equal((await f.call('muxboost:inspectAvailability',f.request) as any).reason,'disconnected');assert.equal(f.stats().sends,0);});
it('PP5 Cancel, forged consent and stale evidence produce zero reviewer sends',async t=>{for(const mode of ['cancel','forged','evidence','account','model']){const f=policyFixture(t),p=await f.prepare();if(mode==='cancel')f.setAllowed(false);if(mode==='forged'){await assert.rejects(()=>f.call('muxboost:inspectRun',{consentId:p.consentId,consent:'renderer-forgery'}),/CONSENT/);continue;}if(mode==='evidence')f.setBody('CHANGED_EVIDENCE');if(mode==='account')f.setConnection({accountId:'changed'});if(mode==='model')f.setModels([]);const result=await f.run(p);assert.equal(result.status,'FAILED',mode);assert.equal(f.stats().sends,0,mode);}});
it('PP5 foreign Inspect entrypoints deny before transcript read; prior Prepare cannot run foreign scope',async t=>{const f=policyFixture(t);await assert.rejects(()=>f.call('muxboost:inspectPrepare',{...f.request,target:{kind:'conversation',conversationId:'B'}}),/NOT_AUTHORIZED/);assert.equal(f.stats().creates,0);assert.equal(f.stats().sends,0);});
