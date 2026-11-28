import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AcpProvider } from './acp.js';
import { acpFixture, deferred, sink, KIMI_SPEC, GROK_SPEC } from './acp-fixtures.js';
import { ProviderCoordinator, ProviderFault } from './core.js';
import { flush } from './fixtures.js';
import { accountEpoch, safeAccountIdentifier } from './acp-ownership.js';

for (const spec of [KIMI_SPEC, GROK_SPEC]) {
  it(`H01 ${spec.id}: connect / repeated connect / disconnect / reconnect / disabled restart`, async t => {
    const f = acpFixture(t, spec);
    const first = await f.adapter.connect();
    assert.equal(first.state, 'connected');
    assert.equal((await f.adapter.connect()).accountId, first.accountId);
    await f.adapter.disconnect();
    assert.equal((await f.adapter.connect()).accountId, first.accountId);
    await f.adapter.disconnect();
    const restarted = new AcpProvider(f.factory, 'restart', spec, f.options);
    restarted.restoreIntent(false);
    assert.equal((await restarted.connect()).state, 'connected');
    assert.equal(restarted.connection().accountId, first.accountId);
    await restarted.dispose();
  });
  it(`H01/H02 ${spec.id}: sign-out/sign-in changes account epoch and rejects old resume`, async t => {
    const f = acpFixture(t, spec), coordinator = new ProviderCoordinator();
    coordinator.register(f.adapter);
    await f.adapter.connect();
    const old = await coordinator.create(spec.id, f.root);
    await f.adapter.signOut();
    assert.equal(f.adapter.connection().requiresSignIn, true);
    await f.adapter.connect();
    assert.equal(f.adapter.connection().requiresSignIn, false);
    assert.notEqual(f.adapter.connection().accountId, old.accountId);
    await assert.rejects(coordinator.create(spec.id, f.root, '', old), /another account/);
    assert.equal(f.peers.flatMap(p => p.calls).filter(c => c.method === 'session/resume').length, 0);
  });
  it(`H01 ${spec.id}: failed login / cancelled login can retry; stale completion cannot win`, async t => {
    const f = acpFixture(t, spec); f.state.authed = false;
    f.state.login = async () => { throw new ProviderFault('auth-required'); };
    await assert.rejects(f.adapter.connect(), /auth-required/);
    const held = deferred<void>(); f.state.login = () => held.promise;
    const pending = f.adapter.connect(); const rejection = assert.rejects(pending);
    await flush(); await f.adapter.cancelConnect(); await rejection;
    f.state.login = async () => { f.state.authed = true; };
    assert.equal((await f.adapter.connect()).state, 'connected');
    const account = f.adapter.connection().accountId;
    held.resolve(); await flush();
    assert.equal(f.adapter.connection().accountId, account);
  });
}
it('H01: overlapping Connect is busy; disconnect fences a pending auth probe', async t => {
  const f = acpFixture(t); const held = deferred<Record<string, unknown>>();
  f.state.configure = peer => peer.handlers.set('session/new', () => held.promise);
  const work = f.adapter.connect(); const rejected = assert.rejects(work, /stale-binding/);
  await assert.rejects(f.adapter.connect(), /busy/);
  await flush(); await f.adapter.disconnect();
  held.resolve(f.response('old'));
  await rejected;
  assert.equal(f.adapter.connection().state, 'disconnected');
});
it('H02: unlabeled homes never collide, reconnect persists, email is valid, credentials stay opaque', async t => {
  const a = acpFixture(t), b = acpFixture(t);
  writeFileSync(join(a.root, 'credentials.json'), 'not JSON; deliberately must never be parsed');
  const first = accountEpoch(a.root);
  assert.equal(accountEpoch(a.root), first);
  assert.notEqual(accountEpoch(b.root), first);
  assert.equal(safeAccountIdentifier('person@example.com'), 'person@example.com');
  assert.equal(readFileSync(join(a.root, 'credentials.json'), 'utf8'), 'not JSON; deliberately must never be parsed');
  assert.notEqual(accountEpoch(a.root, true), first);
});
it('H03: the 25th binding evicts runtime only; remote history resumes and rollback never deletes', async t => {
  const f = acpFixture(t), coordinator = new ProviderCoordinator(); coordinator.register(f.adapter);
  await f.adapter.connect();
  const first = await coordinator.create('kimi', f.root);
  for (let i = 0; i < 25; i++) await coordinator.create('kimi', f.root);
  assert.ok(f.remote.has(first.runtimeSessionId));
  const rebound = await coordinator.create('kimi', f.root, '', first);
  assert.equal(rebound.runtimeSessionId, first.runtimeSessionId);
  let changes = 0;
  f.peers.at(-1)!.handlers.set('session/set_model', () => { if (++changes > 1) throw new ProviderFault('transport'); return {}; });
  await assert.rejects(coordinator.selectModel(rebound.sessionId, 'model-b', async () => { throw Error('persistence fixture'); }));
  assert.ok(f.remote.has(first.runtimeSessionId));
  assert.equal(f.peers.flatMap(p => p.calls).filter(c => c.method === 'session/delete').length, 0);
  // No destructive route is exposed by the product adapter.
  assert.equal('deleteSession' in f.adapter, false);
});
for (const phase of ['adaptive', 'config', 'skill', 'before-prompt', 'permission', 'stream']) {
  it(`H04: Stop during ${phase}, including runtime ignoring cancel, settles and rejects late events`, async t => {
    const f = acpFixture(t), coordinator = new ProviderCoordinator(new RunIdentityStore(join(f.root,'run-identity'))); coordinator.register(f.adapter);
    await f.adapter.connect(); const binding = await coordinator.create('kimi', f.root);
    const peer = f.peers.at(-1)!, held = deferred<any>(); let entered = false;
    const events: any[] = []; coordinator.subscribe(e => events.push(e));
    if (phase === 'adaptive') f.adapter.configureMuxBoost({ turnContext: () => { entered = true; return held.promise; } } as any);
    if (phase === 'config') peer.handlers.set('session/set_config_option', () => { entered = true; return held.promise; });
    if (phase === 'skill' || phase === 'before-prompt') f.adapter.prepareSkillInput = async () => { entered = true; if (phase === 'before-prompt') await coordinator.cancel(binding.sessionId); else await held.promise; };
    peer.handlers.set('session/prompt', () => {
      entered = true;
      if (phase === 'permission') peer.event('session/request_permission', { sessionId: binding.runtimeSessionId, toolCall: { title: 'write' }, options: [{ optionId: 'deny', name: 'Deny' }] }, 12);
      return held.promise;
    });
    const work = coordinator.send(binding.sessionId, { text: 'offline request', ...(phase === 'config' ? { reasoning: { mode: 'native', nativeValue: 'low' } as any } : {}) });
    for (let i = 0; i < 10 && !entered; i++) await flush();
    assert.equal(entered, true);
    await coordinator.cancel(binding.sessionId);
    const result = await work;
    assert.equal(result.stopped, true);
    assert.equal(coordinator.hasWork(), false);
    if (!['permission', 'stream'].includes(phase)) assert.equal(peer.calls.filter(c => c.method === 'session/prompt').length, 0);
    const count = events.length;
    peer.event('session/update', { sessionId: binding.runtimeSessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LATE' } } });
    assert.equal(events.length, count);
    if (phase === 'permission') assert.deepEqual(peer.answers.at(-1)?.result, { outcome: { outcome: 'cancelled' } });
    held.resolve({ stopReason: 'end_turn' }); await flush();
    await f.adapter.connect(); const next = await coordinator.create('kimi', f.root);
    f.adapter.configureMuxBoost({ turnContext: async () => undefined } as any);
    f.adapter.prepareSkillInput = async () => {};
    assert.equal((await coordinator.send(next.sessionId, { text: 'project reservation released' })).stopped, false);
  });
}
it('H05: Ask is explicitly acknowledged, safe auto/full map exactly, unknown blocks send, options preserve membership', async t => {
  const f = acpFixture(t, GROK_SPEC); await f.adapter.connect(); const session = await f.adapter.create(f.root), peer = f.peers.at(-1)!;
  assert.equal(f.adapter.approvalModeOf(session.id), 'ask');
  assert.equal(peer.calls.at(-1)?.params.modeId, 'default');
  for (const [mode, native] of [['scoped-auto', 'auto'], ['full', 'bypassPermissions'], ['ask', 'default']] as const) {
    assert.equal(await f.adapter.setApprovalMode(session.id, mode), mode); assert.equal(peer.calls.at(-1)?.params.modeId, native);
  }
  assert.equal(GROK_SPEC.modes['scoped-auto'].includes('acceptEdits'), false);
  await assert.rejects(f.adapter.setApprovalMode(session.id, 'invalid' as any), /invalid-input/);
  peer.event('session/update', { sessionId: session.id, update: { sessionUpdate: 'current_mode_update', currentModeId: 'unrecognized' } });
  assert.equal(f.adapter.approvalModeOf(session.id), 'unknown');
  await assert.rejects(f.adapter.send(session.id, { text: 'no' }, sink()), /Unknown/);
  await f.adapter.setApprovalMode(session.id, 'ask');
  let approval = '';
  const done = deferred<any>(); peer.handlers.set('session/prompt', () => done.promise);
  const work = f.adapter.send(session.id, { text: 'offline' }, { ...sink(), approval(id) { approval = id; } }); await flush();
  for (const choice of ['allow-once', 'reject-once', 'forged']) {
    peer.event('session/request_permission', { sessionId: session.id, options: [{ optionId: 'allow-once', name: 'Allow' }, { optionId: 'reject-once', name: 'Deny' }] }, 10);
    await f.adapter.decide(session.id, approval, choice);
    assert.deepEqual(peer.answers.at(-1)?.result, { outcome: choice === 'forged' ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: choice } });
  }
  done.resolve({}); await work;
});
it('H05: unverified Kimi Approve for me is unsupported', async t => {
  const f = acpFixture(t); await f.adapter.connect(); const s = await f.adapter.create(f.root);
  await assert.rejects(f.adapter.setApprovalMode(s.id, 'scoped-auto'), /no scoped-auto/);
  assert.equal(f.adapter.approvalModeOf(s.id), 'ask');
});
it('H06: renderer sink receives redacted tool titles/commands/paths/output/errors and incomplete lines are withheld', async t => {
  const f = acpFixture(t); await f.adapter.connect(); const s = await f.adapter.create(f.root), peer = f.peers.at(-1)!;
  const done = deferred<any>(), seen: any[] = []; peer.handlers.set('session/prompt', () => done.promise);
  const work = f.adapter.send(s.id, { text: 'fixture' }, { ...sink(), activity: a => seen.push(a) }); await flush();
  const event = (update: any) => peer.event('session/update', { sessionId: s.id, update });
  event({ sessionUpdate: 'tool_call', toolCallId: 'tool1', title: 'api_key=TITLESECRET', kind: 'execute', locations: [{ path: 'password=PATHSECRET' }], content: [{ content: { type: 'text', text: 'access_token=FIRSTPART' } }] });
  assert.equal(seen[0].output, '');
  event({ sessionUpdate: 'tool_call_update', toolCallId: 'tool1', status: 'failed', rawOutput: 'password=ERRORSECRET', content: [{ content: { type: 'text', text: 'access_token=COMPLETESECRET\n' } }] });
  const serialized = JSON.stringify(seen);
  for (const secret of ['TITLESECRET', 'PATHSECRET', 'FIRSTPART', 'COMPLETESECRET', 'ERRORSECRET']) assert.equal(serialized.includes(secret), false);
  assert.ok(serialized.includes('[redacted]'));
  done.resolve({}); await work;
});

