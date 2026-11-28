import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JevCredentials, type JevActor } from './jev-credentials.js';
import { createElectronVault, type PluginVault } from './plugins/vault.js';
import { SavingsDecisionError } from './savings-decision.js';
import { JevSavingsProvider } from './jev-savings-provider.js';
import { registerJevIpc } from './jev-ipc.js';
import { secureIpc } from './providers/secure-ipc.js';
import { conversationAuthorityIpc } from './trusted-conversation-ipc.js';
import { TrustedConversationAuthority } from './trusted-conversation-authority.js';
import { blankRegistry } from '@muse-code-desktop/domain/projects';
import { withConversationOperation, type ConversationOperation } from './conversation-operation.js';
import { registerMuxBot } from './muxbot/ipc.js';
import { MuxBotCoordinatorPort } from './muxbot/coordinator-port.js';

const fakeKey = 'synthetic-customer-credential-one';
const otherKey = 'synthetic-customer-credential-two';
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const actor = (): JevActor => ({ ownerId: 'fixture-owner', sender: {}, current: () => true });
function vaultFixture() {
  // OS encryption is a stub: only opaque tokens reach this synthetic filesystem.
  const bytes = new Map<string, Buffer>(), secrets = new Map<string, string>();
  const vault = createElectronVault({ root: 'fixture/jev-decision', path: { join: (...parts) => parts.join('/') },
    safeStorage: { isEncryptionAvailable: () => true,
      encryptString: value => { const token = randomUUID(); secrets.set(token, value); return Buffer.from(token); },
      decryptString: value => secrets.get(value.toString())!, },
    fs: { mkdir: async () => {}, writeFile: async (p, b) => { bytes.set(p, Buffer.from(b)); },
      readFile: async p => { const b = bytes.get(p); if (!b) throw Object.assign(Error(), { code: 'ENOENT' }); return b; },
      unlink: async p => { bytes.delete(p); } },
  });
  return { vault, bytes };
}
function setup(options: Partial<ConstructorParameters<typeof JevCredentials>[0]> = {}) {
  const fixture = vaultFixture();
  const credentials = new JevCredentials({ ownerId: 'fixture-owner', prepareVault: async () => fixture.vault, ...options });
  return { credentials, owner: actor(), ...fixture };
}
async function save(c: JevCredentials, a: JevActor, key = fakeKey) {
  return c.save(a, { requestId: randomUUID(), revision: (await c.status(a)).revision, key });
}
const reason = (expected: string) => (error: unknown) => error instanceof SavingsDecisionError && error.reason === expected;

test('J-01 protected vault save/restart/replace/delete exposes only safe status', async () => {
  const { credentials: c, owner: a, vault, bytes } = setup();
  assert.equal((await c.status(a)).configured, false);
  const saved = await save(c, a);
  assert.equal(saved.validation, 'locally-valid'); assert.equal(saved.connection, 'not-tested');
  assert.equal(JSON.stringify(saved).includes(fakeKey), false); assert.equal(JSON.stringify(c).includes(fakeKey), false);
  assert.equal([...bytes.values()].some(b => b.includes(fakeKey)), false);
  assert.deepEqual([...bytes.keys()], ['fixture/jev-decision/plugin-secrets/customerjev.bin']);
  const restarted = new JevCredentials({ ownerId: 'fixture-owner', prepareVault: async () => vault });
  assert.equal((await restarted.status(a)).configured, true);
  await save(c, a, otherKey);
  await c.withCredential(undefined, async key => { assert.equal(key === otherKey, true); return undefined; });
  const removed = await c.remove(a, { requestId: randomUUID(), revision: (await c.status(a)).revision });
  assert.equal(removed.configured, false); assert.equal(bytes.size, 0);
  await assert.rejects(c.withCredential(undefined, async () => assert.fail('No callback without a key')), reason('missing-api-key'));
});

test('J-01 malformed input cannot replace a valid customer key', async () => {
  const { credentials: c, owner: a } = setup(); const saved = await save(c, a);
  for (const key of ['', 'bad key', 'bad\nkey', 'x'.repeat(8193)]) {
    const status = await c.save(a, { requestId: randomUUID(), revision: saved.revision, key });
    assert.equal(status.code, 'invalid-key-format'); assert.equal(status.revision, saved.revision);
  }
  await c.withCredential(undefined, async key => { assert.equal(key === fakeKey, true); });
});

test('J-03 rejected replacement format stops a pending test but preserves the saved key', async () => {
  const started = deferred<void>(), pending = deferred<void>();
  const { credentials: c, owner: a } = setup({ probe: (execute, signal) => execute(signal, async () => { started.resolve(); await pending.promise; }) });
  const saved = await save(c, a);
  const flight = c.test(a, { requestId: randomUUID(), revision: saved.revision }); await started.promise;
  const rejected = await c.save(a, { requestId: randomUUID(), revision: saved.revision, key: 'invalid key' });
  assert.equal(rejected.code, 'invalid-key-format'); assert.equal((await flight).connection, 'cancelled');
  pending.resolve(); await c.withCredential(undefined, async key => { assert.equal(key === fakeKey, true); });
});

test('J-01 no protected OS primitive means no persistence or usable credential', async () => {
  const { credentials: c, owner: a } = setup({ prepareVault: async () => { throw Error(fakeKey); } });
  const status = await save(c, a);
  assert.equal(status.vault, 'unavailable'); assert.equal(status.configured, false);
  assert.equal(JSON.stringify(status).includes(fakeKey), false);
  await assert.rejects(c.withCredential(undefined, async () => assert.fail()), reason('vault-unavailable'));
});

test('J-02 wrong owner/untrusted actor denied before vault preparation', async () => {
  let preparations = 0;
  const { credentials: c, owner: a } = setup({ prepareVault: async () => { preparations++; throw Error(); } });
  for (const denied of [{ ...a, ownerId: 'other' }, { ...a, current: () => false }]) {
    await assert.rejects(c.status(denied), /JEV_PERMISSION_DENIED/);
    await assert.rejects(c.save(denied, { requestId: randomUUID(), revision: randomUUID(), key: fakeKey }), /JEV_PERMISSION_DENIED/);
  }
  assert.equal(preparations, 0);
});

test('J-02 stale revision/replayed request and mutated asynchronous input fail closed', async () => {
  const { credentials: c, owner: a } = setup();
  const request = { requestId: randomUUID(), revision: (await c.status(a)).revision, key: fakeKey };
  const saving = c.save(a, request); request.key = otherKey;
  const saved = await saving;
  await c.withCredential(undefined, async key => { assert.equal(key === fakeKey, true); });
  await assert.rejects(c.save(a, { ...request, revision: saved.revision }), /JEV_STALE_REQUEST/);
  await assert.rejects(c.remove(a, { requestId: randomUUID(), revision: request.revision }), /JEV_STALE_REQUEST/);
});

for (const mutation of ['replace', 'delete'] as const) test(`J-03 ${mutation} aborts late decision and test; no stale verification`, async () => {
  const pending = deferred<void>(); const started = deferred<void>();
  const { credentials: c, owner: a } = setup({ probe: (execute, signal) => execute(signal, async (_key, lease) => {
    assert.equal(lease.aborted, false); started.resolve(); await pending.promise;
  }) });
  const saved = await save(c, a); const testId = randomUUID();
  const flight = c.test(a, { requestId: testId, revision: saved.revision }); await started.promise;
  if (mutation === 'replace') await save(c, a, otherKey);
  else await c.remove(a, { requestId: randomUUID(), revision: saved.revision });
  const status = await flight; assert.equal(status.connection, 'not-tested');
  pending.resolve(); await new Promise(r => setImmediate(r));
  assert.equal((await c.status(a)).connection, 'not-tested');
});

test('J-03 Stop is actor-bound and fences a transport that ignores cancellation', async () => {
  const pending = deferred<void>(), started = deferred<void>();
  const { credentials: c, owner: a } = setup({ probe: (execute, signal) => execute(signal, async () => { started.resolve(); await pending.promise; }) });
  const saved = await save(c, a), id = randomUUID();
  const flight = c.test(a, { requestId: id, revision: saved.revision }); await started.promise;
  await assert.rejects(c.cancel({ ...a, sender: {} }, id), /JEV_PERMISSION_DENIED/);
  assert.equal((await c.cancel(a, id)).connection, 'cancelled');
  assert.equal((await flight).connection, 'cancelled');
  pending.resolve(); assert.equal((await c.status(a)).connection, 'cancelled');
});

test('J-03 replacement during pending vault read cannot admit old request with new key', async () => {
  const raw = vaultFixture(); const pending = deferred<string | null>(), entered = deferred<void>(); let block = false;
  const vault: PluginVault = { ...raw.vault, retrieve: async k => { if (block) { entered.resolve(); return pending.promise; } return raw.vault.retrieve(k); } };
  const { credentials: c, owner: a } = setup({ prepareVault: async () => vault });
  await save(c, a); block = true; let calls = 0;
  const flight = c.withCredential(undefined, async () => { calls++; });
  await entered.promise; const rejected = assert.rejects(flight, reason('credential-revoked'));
  await save(c, a, otherKey); await rejected;
  pending.resolve(fakeKey); await new Promise(r => setImmediate(r)); assert.equal(calls, 0);
});

test('J-03 failed replacement still revokes old in-flight work and reports a safe storage error', async () => {
  const raw = vaultFixture(); let fail = false;
  const vault: PluginVault = { ...raw.vault, store: async (k, s) => { if (fail) throw Error(fakeKey); await raw.vault.store(k, s); } };
  const { credentials: c, owner: a } = setup({ prepareVault: async () => vault });
  await save(c, a); fail = true;
  const pending = deferred<void>(), started = deferred<void>();
  const flight = c.withCredential(undefined, async () => { started.resolve(); await pending.promise; });
  await started.promise; const rejected = assert.rejects(flight, reason('credential-revoked'));
  const status = await save(c, a, otherKey); await rejected;
  assert.equal(status.code, 'vault-error'); assert.equal(await c.available(), false);
  assert.equal(JSON.stringify(status).includes(fakeKey), false); pending.resolve();
});

for (const [failure, expected] of [['invalid-api-key', 'invalid-key'], ['payment-required', 'payment-required'], ['timeout', 'timeout'], ['transport-error', 'transport-error'], ['invalid-response', 'invalid-response']] as const) {
  test(`J-04 explicit test distinguishes ${failure} and never returns remote error text`, async () => {
    const { credentials: c, owner: a } = setup({ probe: async () => { throw new SavingsDecisionError(failure, fakeKey); } });
    const saved = await save(c, a);
    const status = await c.test(a, { requestId: randomUUID(), revision: saved.revision });
    assert.equal(status.connection, expected); assert.equal(JSON.stringify(status).includes(fakeKey), false);
  });
}

test('J-04 explicit synthetic response verifies only that test; restart returns not-tested', async () => {
  let calls = 0;
  const { credentials: c, owner: a, vault } = setup({ probe: async (execute, signal) => {
    const provider = new JevSavingsProvider({ withCredential: execute, fetchFn: (async () => {
      calls++; return new Response(JSON.stringify({ answers: { capability_bundle: { type: 'choice', choice: 'NONE', confidence: 1 } } }));
    }) as typeof fetch });
    await provider.decide({ userRequest: 'fixture', projectAttached: false, ecoAvailable: false }, signal);
  } });
  const saved = await save(c, a); assert.equal(calls, 0);
  assert.equal((await c.test(a, { requestId: randomUUID(), revision: saved.revision })).connection, 'verified');
  assert.equal(calls, 1);
  const reopened = new JevCredentials({ ownerId: 'fixture-owner', prepareVault: async () => vault });
  assert.equal((await reopened.status(a)).connection, 'not-tested');
});

test('J-02 guarded IPC rejects foreign sender, extra owner fields and stale frames with safe receipts', async () => {
  const { credentials: c } = setup(); const handlers = new Map<string, (...args: any[]) => any>();
  const ipc = { handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn) } as any;
  const sender = {}, frame = {}; let current = true;
  const valid = (e: any) => current && e.sender === sender && e.senderFrame === frame;
  // Match MAIN's actual registration stack; unregistered operations must still fail closed.
  const load = async () => blankRegistry();
  const authority = new TrustedConversationAuthority(load, {
    choose: async () => assert.fail('No native selection in Settings'),
    chooseMany: async () => assert.fail('No native selection in Settings'),
    confirm: async () => assert.fail('No synthetic approval'),
    flush: async () => {}, resume: () => {},
  }, valid);
  const guarded = conversationAuthorityIpc(secureIpc(ipc, valid), authority, { load, save: async () => assert.fail('No registry mutation') });
  registerJevIpc(guarded, { credentials: c, ownerId: 'fixture-owner', validSender: valid });
  assert.deepEqual([...handlers.keys()].filter(k => k.startsWith('jev:')), ['jev:status', 'jev:save', 'jev:remove', 'jev:test', 'jev:cancel']);
  assert.throws(() => guarded.handle('jev:unregistered', () => undefined), /IPC_POLICY_UNREGISTERED/);
  const event = { sender, senderFrame: frame };
  await assert.rejects(handlers.get('jev:status')!({ sender: {}, senderFrame: frame }), /IPC_SENDER/);
  const before = await handlers.get('jev:status')!(event);
  await assert.rejects(handlers.get('jev:save')!(event, { requestId: randomUUID(), revision: before.revision, key: fakeKey, ownerId: 'other' }), /JEV_REQUEST_DENIED/);
  const status = await handlers.get('jev:save')!(event, { requestId: randomUUID(), revision: before.revision, key: fakeKey });
  assert.equal(JSON.stringify(status).includes(fakeKey), false);
  current = false;
  await assert.rejects(handlers.get('jev:remove')!(event, { requestId: randomUUID(), revision: status.revision }), /IPC_SENDER/);
});

test('P-01 MAIN conversation Stop revokes pre-session decision before late telemetry/result', async () => {
  let listener: (() => void) | undefined, live = true;
  const { credentials: c, owner: a } = setup({ onAuthorityRevoke: fn => { listener = fn; return () => { listener = undefined; }; } });
  await save(c, a);
  const pending = deferred<void>(), started = deferred<void>();
  const operation = { owner: 'conversation-a', project: 'project-a', route: 'session:resume', check: () => { if (!live) throw Error('STOPPED'); } } as ConversationOperation;
  const flight = withConversationOperation(operation, () => c.withCredential(undefined, async () => { started.resolve(); await pending.promise; return 'late'; }));
  await started.promise; live = false; listener?.();
  await assert.rejects(flight, reason('cancelled'));
  pending.resolve(); await new Promise(r => setImmediate(r)); assert.equal(listener, undefined);
  await assert.rejects(withConversationOperation(operation, () => c.withCredential(undefined, async () => assert.fail())), reason('cancelled'));
});

test('E-02 Jev save/delete invalidates the existing coordinator catalog without granting provider access', async () => {
  const { credentials: c, owner: a } = setup();
  const handlers = new Map<string, (...args: any[]) => any>(), events: string[] = [];
  const registration = registerMuxBot({ handle: (channel: string, fn: (...args: any[]) => any) => handlers.set(channel, fn) } as any, {
    store: { onChange: () => () => {} } as any, runner: {} as any, invoker: {} as any,
    coordinator: new MuxBotCoordinatorPort({ withCredential: c.withCredential }),
    coordinatorAvailable: () => c.available(), onCoordinatorChange: listener => c.onChange(listener),
    providers: { subscribe: () => () => {}, list: () => [] } as any,
    workspace: {} as any, localStatus: async () => ({ ok: false, reason: 'Synthetic absent model' }),
    workspaces: async () => [], emit: event => events.push(event.type),
  });
  try {
    const read = async () => { const result = await handlers.get('muxbot:catalog')!(); assert.equal(result.ok, true); return result.value; };
    assert.equal((await read()).jev.configured, false);
    const saved = await save(c, a);
    const ready = await read(); assert.equal(ready.jev.configured, true); assert.deepEqual(ready.providers, []);
    assert.equal(ready.local.connected, false);
    await c.remove(a, { requestId: randomUUID(), revision: saved.revision });
    assert.equal((await read()).jev.configured, false);
    assert.ok(events.filter(e => e === 'catalog').length >= 3);
  } finally { registration.dispose(); }
});
