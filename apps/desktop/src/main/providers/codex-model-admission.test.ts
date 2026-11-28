import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CodexProvider, codexClassifyError } from './codex.js';
import { FixturePeer, flush } from './fixtures.js';
import { ProviderFault } from './core.js';
import { officialCodexConfig } from './codex-config.fixture.js';

// Catalog-admission + shared-connection remediation (Codex model law):
// a model absent from the engine's live model/list is never runnable; a
// semantic unsupported-model failure is request-scoped and must not tear
// down the shared authenticated connection or cascade into auth-required.

const ENGINE_CATALOG = [
  { model: 'gpt-6-astra', displayName: 'GPT-6 Astra', isDefault: true },
  { model: 'gpt-6-sol', displayName: 'GPT-6 Sol', isDefault: false },
];
const LUNA_400 =
  "The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT account.";

function fixture(catalog = ENGINE_CATALOG) {
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({
    userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',
    codexHome: 'C:/fixture',
    platformFamily: 'windows',
    platformOs: 'windows',
  }));
  peer.handlers.set('account/read', () => ({
    account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' },
  }));
  peer.handlers.set('config/read', () => ({ config: structuredClone(officialCodexConfig) }));
  peer.handlers.set('model/list', () => ({ data: catalog.map((r) => ({ ...r })), nextCursor: null }));
  peer.handlers.set('thread/start', (p) => ({
    thread: { id: 'th-' + String(p.model ?? 'default') },
    model: p.model ?? 'gpt-6-astra',
    modelProvider: 'openai',
  }));
  peer.handlers.set('thread/resume', (p) => ({
    thread: { id: p.threadId },
    model: p.model ?? 'gpt-6-astra',
    modelProvider: 'openai',
  }));
  peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
  peer.handlers.set('turn/interrupt', () => ({}));
  const provider = new CodexProvider(async () => peer, 'fixture-connection');
  return { provider, peer };
}
const sink = { delta() {}, approval() {}, resolved() {} };
it('qualified stable 0.163.0 admits only live Sol; unknown releases remain rejected', async()=>{
  for(const version of ['0.163.0','0.164.0','0.163.0-alpha.10.2']){
    const {provider,peer}=fixture([{model:'gpt-6.1-sol',displayName:'Sol 6.1',isDefault:true}]);
    peer.handlers.set('initialize',()=>({userAgent:`muxcode/${version} (Windows; x86_64)`,codexHome:'C:/fixture',platformFamily:'windows',platformOs:'windows'}));
    if(version==='0.163.0'){
      await provider.inspect();assert.equal(provider.connection().version,version);
      assert.deepEqual((await provider.models()).map(m=>m.modelId),['gpt-6.1-sol']);
      assert.equal(peer.calls.some(c=>c.method.startsWith('thread/')||c.method.startsWith('turn/')),false);
    } else {await assert.rejects(provider.models());assert.notEqual(provider.connection().state,'connected');}
    await provider.dispose();
  }
});
it('complete paginated catalog preserves native Sol 6.1 and offered effort, with audited exclusions', async()=>{
  const {provider,peer}=fixture();await provider.inspect();
  peer.handlers.set('model/list',p=>p.cursor?{data:[{model:'gpt-6.1-sol',displayName:'Duplicate'}, {model:'gpt-6-sol',displayName:'Retired'}],nextCursor:null}:{data:[{model:'gpt-6.1-sol',displayName:'Sol 6.1',supportedReasoningEfforts:[{reasoningEffort:'provider_future'}],defaultReasoningEffort:'provider_future'}, {model:'hidden-native',displayName:'Hidden',hidden:true}],nextCursor:'page2'});
  const models=await provider.models();assert.deepEqual(models.map(m=>m.modelId),['gpt-6.1-sol']);
  assert.equal(models[0]?.reasoning?.defaultNativeValue,'provider_future');
  const diagnostics=provider.connection().catalogDiagnostics!;assert.equal(diagnostics.pages,2);
  assert.deepEqual(diagnostics.rows.map(r=>r.decision),['included','hidden','duplicate','retired']);
  assert.equal(provider.connection().state,'connected');await provider.dispose();
});
it('catalog cursor cycles and page cap reject partial catalogs without damaging authentication', async()=>{
  for(const kind of ['cycle','cap']){
    const {provider,peer}=fixture();await provider.inspect();let pages=0;
    peer.handlers.set('model/list',()=>({data:[{model:'gpt-6.1-sol',displayName:'Sol'}],nextCursor:kind==='cycle'?(++pages%2?'a':'b'):String(++pages)}));
    await assert.rejects(provider.models());assert.equal(pages,kind==='cycle'?3:20);assert.equal(provider.connection().state,'connected');await provider.dispose();
  }
});
const code = async (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => (e instanceof ProviderFault ? e.code : e instanceof Error ? e.message : String(e)));

describe('codexClassifyError taxonomy', () => {
  it('classifies the proven gpt-6-luna HTTP 400 as unsupported-model, never transport', () => {
    assert.equal(codexClassifyError('turn/start', { code: 400, message: LUNA_400 }), 'unsupported-model');
    assert.equal(codexClassifyError('turn/start', { code: -32602, message: LUNA_400 }), 'unsupported-model');
    assert.equal(codexClassifyError('turn/start', { code: -32000, message: 'model gpt-9 does not exist' }), 'unsupported-model');
  });
  it('distinguishes the required families', () => {
    assert.equal(codexClassifyError('turn/start', { code: 401, message: 'Unauthorized' }), 'auth-required');
    assert.equal(codexClassifyError('turn/start', { code: -32000, message: 'token expired' }), 'auth-required');
    assert.equal(codexClassifyError('turn/start', { code: 403, message: 'membership required' }), 'entitlement-required');
    assert.equal(codexClassifyError('turn/start', { code: 429, message: 'rate limit exceeded' }), 'rate-limit');
    assert.equal(codexClassifyError('turn/start', { code: -32602, message: 'Invalid params' }), 'invalid-request');
    assert.equal(codexClassifyError('turn/start', { code: -32603, message: 'Internal error' }), 'provider-internal');
    assert.equal(codexClassifyError('turn/start', { code: -32601, message: 'no such method' }), 'unsupported');
    assert.equal(codexClassifyError('turn/start', { code: -32000, message: 'request cancelled by server' }), 'cancelled');
    assert.equal(codexClassifyError('turn/start', { code: -32000, message: 'socket exploded' }), undefined);
  });
});

describe('Codex model admission (dynamic catalog law)', () => {
  it('never advertises a model absent from the engine catalog as runnable', async () => {
    const { provider } = fixture();
    await provider.inspect();
    const models = await provider.models();
    assert.deepEqual(models.map((m) => m.modelId).sort(), ['gpt-6-astra']);
    assert.equal(models.some((m) => m.modelId === 'gpt-6-luna'), false);
    await provider.dispose();
  });
  it('admits whatever the CURRENT engine catalog returns — no hard-coded list', async () => {
    const { provider } = fixture([
      ...ENGINE_CATALOG,
      { model: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: false },
      { model: 'gpt-7-nova', displayName: 'GPT-7 Nova', isDefault: false },
    ]);
    await provider.inspect();
    const models = await provider.models();
    assert.ok(models.some((m) => m.modelId === 'gpt-6-luna'));
    assert.ok(models.some((m) => m.modelId === 'gpt-7-nova'));
    await provider.dispose();
  });
  it('keeps an advertised retired model available to an existing saved assignment', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    assert.equal((await provider.models()).some((m) => m.modelId === 'gpt-6-sol'), false);
    const session = await provider.create('C:\\fixture', 'gpt-6-sol');
    const start = peer.calls.find((call) => call.method === 'thread/start');
    assert.equal(start?.params.model, 'gpt-6-sol');
    assert.equal(session.modelId, 'gpt-6-sol');
    await provider.dispose();
  });
});

describe('persisted unsupported assignment', () => {
  it('blocks before any provider send, preserves truthful classification, keeps the connection', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    let threadStarts = 0;
    const orig = peer.handlers.get('thread/start')!;
    peer.handlers.set('thread/start', (p) => { threadStarts++; return orig(p); });
    const err = await code(provider.create('C:\\fixture', 'gpt-6-luna'));
    assert.equal(err, 'unsupported-model');
    assert.equal(threadStarts, 0, 'zero provider sends when the catalog already proves unsupported');
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
  it('rejects the same persisted model on resume without a provider send', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    let starts = 0;
    const orig = peer.handlers.get('thread/resume')!;
    peer.handlers.set('thread/resume', (p) => { starts++; return orig(p); });
    assert.equal(await code(provider.resume('th-old', 'C:\\fixture', 'gpt-6-luna')), 'unsupported-model');
    assert.equal(starts, 0);
    await provider.dispose();
  });
  it('rejects an unsupported selectModel without mutating the session model', async () => {
    const { provider } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture', 'gpt-6-astra');
    assert.equal(await code(provider.selectModel(s.id, 'gpt-6-luna')), 'unsupported-model');
    // A still-supported model remains selectable on the same session.
    assert.equal(await provider.selectModel(s.id, 'gpt-6-sol'), 'gpt-6-sol');
    await provider.dispose();
  });
});

describe('shared connection semantics', () => {
  it('a semantic unsupported-model turn failure does not disconnect the shared connection', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture', 'gpt-6-astra');
    peer.handlers.set('turn/start', () => { throw new ProviderFault('unsupported-model'); });
    assert.equal(await code(provider.send(s.id, { text: 'x' }, sink)), 'unsupported-model');
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
  it('a second seat with the same unsupported model gets unsupported-model — not auth-required', async () => {
    const { provider } = fixture();
    await provider.inspect();
    assert.equal(await code(provider.create('C:\\fixture', 'gpt-6-luna')), 'unsupported-model');
    // Second seat on the SAME connection: identical truthful classification.
    assert.equal(await code(provider.create('C:\\fixture', 'gpt-6-luna')), 'unsupported-model');
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
  it('a supported model on the same connection still proceeds after a semantic failure', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s1 = await provider.create('C:\\fixture', 'gpt-6-astra');
    peer.handlers.set('turn/start', () => { throw new ProviderFault('invalid-request'); });
    assert.equal(await code(provider.send(s1.id, { text: 'x' }, sink)), 'invalid-request');
    assert.equal(provider.connection().state, 'connected');
    peer.handlers.set('turn/start', (p) => {
      const id = 'ok-turn';
      setImmediate(() => peer.event('turn/completed', { threadId: p.threadId, turn: { id, status: 'completed' } }));
      return { turn: { id } };
    });
    const s2 = await provider.create('C:\\fixture', 'gpt-6-sol');
    const r = await provider.send(s2.id, { text: 'x' }, sink);
    assert.equal(r.stopped, false);
    await provider.dispose();
  });
  it('a failed turn/completed classifies semantically and keeps the connection', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture', 'gpt-6-astra');
    peer.handlers.set('turn/start', (p) => {
      const id = 'bad-turn';
      setImmediate(() => peer.event('turn/completed', {
        threadId: p.threadId,
        turn: { id, status: 'failed', error: { code: 400, message: LUNA_400 } },
      }));
      return { turn: { id } };
    });
    assert.equal(await code(provider.send(s.id, { text: 'x' }, sink)), 'unsupported-model');
    assert.equal(provider.connection().state, 'connected');
    await provider.dispose();
  });
  it('a genuine auth rejection classifies auth-required and disconnects', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture', 'gpt-6-astra');
    peer.handlers.set('turn/start', () => { throw new ProviderFault('auth-required'); });
    assert.equal(await code(provider.send(s.id, { text: 'x' }, sink)), 'auth-required');
    assert.equal(provider.connection().state, 'disconnected');
    await provider.dispose();
  });
  it('a genuine transport failure still disconnects', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const s = await provider.create('C:\\fixture', 'gpt-6-astra');
    peer.handlers.set('turn/start', () => { throw new ProviderFault('transport'); });
    assert.equal(await code(provider.send(s.id, { text: 'x' }, sink)), 'transport');
    assert.equal(provider.connection().state, 'disconnected');
    await provider.dispose();
  });
  it('an explicit user disconnect disables the connection', async () => {
    const { provider } = fixture();
    await provider.inspect();
    assert.equal(provider.connection().state, 'connected');
    await provider.disconnect();
    const c = provider.connection();
    assert.equal(c.state, 'disconnected');
    assert.equal(c.connectionEnabled, false);
    await provider.dispose();
  });
  it('no silent substitution: the wire carries exactly the requested supported model or nothing', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    assert.equal(await code(provider.create('C:\\fixture', 'gpt-6-luna')), 'unsupported-model');
    assert.equal(peer.calls.filter((c) => c.method === 'thread/start').length, 0);
    const s = await provider.create('C:\\fixture', 'gpt-6-sol');
    const start = peer.calls.find((c) => c.method === 'thread/start');
    assert.equal(start?.params.model, 'gpt-6-sol');
    assert.equal(s.modelId, 'gpt-6-sol');
    await provider.dispose();
  });
});
