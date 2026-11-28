// CORE-004 F-01 regressions. Real credential/store/IPC bodies, synthetic
// in-memory vault only. Native OS encryption is covered by separate evidence.
import nodeTest, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import type { IpcMain } from 'electron';
import { JevCredentials, type JevActor } from '../jev-credentials.js';
import type { PluginVault } from '../plugins/vault.js';
import { secureIpc } from '../providers/secure-ipc.js';
import { withConversationOperation, type ConversationOperation } from '../conversation-operation.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData, type MuxBotProjectDetail } from './store.js';
import { registerMuxBot } from './ipc.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise<void>(r => setImmediate(r));
const test = (name: string, run: (t: TestContext) => Promise<void>) => nodeTest(name, { timeout: 4000 }, run);
type Reply = { ok: true; value: MuxBotProjectDetail } | { ok: false; error: { code: string; message: string } };

async function fixture(t: TestContext, options: {
  existing?: boolean;
  state?: 'missing' | 'malformed' | 'corrupt';
  holdRead?: boolean;
  afterReady?: (credentials: JevCredentials, owner: JevActor) => Promise<void>;
  configuredObservation?: (credentials: JevCredentials) => void;
} = {}) {
  const temp = resolve(tmpdir()), dir = mkdtempSync(join(temp, 'muxbot-jev-cold-'));
  t.after(() => {
    const target = resolve(dir);
    assert.equal(target.startsWith(temp + sep), true);
    assert.equal(target.slice(temp.length + 1).startsWith('muxbot-jev-cold-'), true);
    rmSync(target, { recursive: true, force: true });
  });
  const disk = () => new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
  const seed = new MuxBotStore(disk(), { coordinatorAvailable: () => true, coordinatorConfigured: () => true });
  let detail = await seed.createProject({ requestId: randomUUID(), name: 'Synthetic cold fixture', templateId: 'coding' });
  const projectId = detail.project.id, management = detail.offices.find(o => o.type === 'management')!.id;
  const work = detail.offices.find(o => o.type === 'work')!.id;
  if (options.existing) detail = await seed.assignBot({ projectId, officeId: management, slotKey: 'coordinator', name: 'Synthetic original', engineKind: 'coordinator' });
  const botId = detail.bots[0]?.id;
  const owner: JevActor = { ownerId: randomUUID(), sender: {}, current: () => true };
  let key: string | null = options.state === 'missing' ? null : options.state === 'malformed' ? 'invalid synthetic key' : 'synthetic-' + randomBytes(32).toString('hex');
  const readEntered = deferred<void>(), readRelease = deferred<void>(), ready = deferred<void>();
  let reads = 0, preparations = 0, readyCalls = 0;
  const vault: PluginVault = {
    store: async (_name, value) => { key = value; },
    retrieve: async () => {
      reads++; readEntered.resolve();
      if (options.holdRead) await readRelease.promise;
      if (options.state === 'corrupt') throw Error('SYNTHETIC_CORRUPT_VAULT');
      return key;
    },
    remove: async () => { key = null; },
  };
  const credentials = new JevCredentials({ ownerId: owner.ownerId, prepareVault: async () => { preparations++; return vault; } });
  t.after(() => credentials.dispose());
  const workspaceEntered = deferred<void>(), workspaceRelease = deferred<void>();
  let holdWorkspace = false;
  const store = new MuxBotStore(disk(), {
    coordinatorAvailable: async () => {
      readyCalls++;
      const value = await credentials.available();
      await options.afterReady?.(credentials, owner);
      ready.resolve();
      return value;
    },
    coordinatorConfigured: () => { const value = credentials.configured; options.configuredObservation?.(credentials); return value; },
    onCoordinatorChange: listener => credentials.onChange(listener),
    workspaceExists: async () => { if (holdWorkspace) { workspaceEntered.resolve(); await workspaceRelease.promise; } return true; },
    providerFacts: () => null,
  });
  const handlers = new Map<string, (event: unknown, input?: unknown) => Promise<any>>();
  const frame = {}, sender = {}, event = { sender, senderFrame: frame };
  let current = true, stops = 0;
  const validSender = (e: any) => current && e.sender === sender && e.senderFrame === frame;
  const ipc = secureIpc({ handle: (channel: string, fn: any) => handlers.set(channel, fn) } as unknown as IpcMain, validSender);
  const registration = registerMuxBot(ipc, {
    store, validSender,
    runner: { stopBot: async () => { stops++; } }, invoker: {}, coordinator: null,
    coordinatorAvailable: () => credentials.available(), onCoordinatorChange: (listener: () => void) => credentials.onChange(listener),
    providers: { subscribe: () => () => {}, list: () => [] },
    workspace: { projectPathFor: async () => { throw Error('NO_REAL_WORKSPACE'); } },
    workspaces: async () => [], localStatus: async () => ({ ok: false, reason: 'NOT_RUN_MODEL' }), emit: () => {},
  } as unknown as Parameters<typeof registerMuxBot>[1]);
  t.after(() => registration.dispose());
  const invoke = (channel: string, input?: unknown, e: unknown = event): Promise<Reply> => handlers.get(channel)!(e, input);
  const assign = { projectId, officeId: work, slotKey: 'coordinator', name: 'Synthetic new', engineKind: 'coordinator' };
  const update = { projectId, botId, name: 'Synthetic updated' };
  const move = { projectId, botId, officeId: work, slotKey: 'coordinator' };
  return { store, credentials, owner, invoke, event, projectId, botId, management, work, assign, update, move,
    readEntered, readRelease, ready, workspaceEntered, workspaceRelease,
    holdWorkspace: () => { holdWorkspace = true; }, invalidateSender: () => { current = false; },
    counts: () => ({ reads, preparations, readyCalls, stops }) };
}

for (const method of ['assignBot', 'updateBot', 'moveBot', 'botControl'] as const) {
  test(`CORE004 cold ${method} awaits real lazy credential initialization`, async t => {
    const f = await fixture(t, { existing: method !== 'assignBot', holdRead: true });
    const before = await f.store.projectDetail(f.projectId);
    assert.equal(f.credentials.configured, false);
    const input = method === 'assignBot' ? f.assign : method === 'updateBot' ? f.update : method === 'moveBot' ? f.move : { projectId: f.projectId, botId: f.botId, action: 'run' };
    let settled = false;
    const result = f.invoke('muxbot:' + method, input).finally(() => { settled = true; });
    await f.readEntered.promise; await tick();
    assert.equal(settled, false);
    assert.deepEqual((await f.store.projectDetail(f.projectId)).bots, before.bots);
    f.readRelease.resolve();
    const reply = await result;
    assert.equal(reply.ok, true);
    if (!reply.ok) return;
    const bot = reply.value.bots.find(b => method === 'assignBot' ? b.officeId === f.work : b.id === f.botId)!;
    assert.equal(bot.engineKind, 'coordinator');
    assert.equal(bot.projectId, f.projectId);
    assert.equal(bot.revision, method === 'assignBot' ? 1 : before.bots[0].revision + 1);
    assert.equal(f.counts().preparations, 1);
    assert.equal(f.counts().reads, 1);
  });
}

test('CORE004 catalog initialization already in flight does not reject direct assignment', async t => {
  const f = await fixture(t, { holdRead: true });
  const catalog = f.invoke('muxbot:catalog');
  await f.readEntered.promise;
  let settled = false;
  const assignment = f.invoke('muxbot:assignBot', f.assign).finally(() => { settled = true; });
  await tick(); assert.equal(settled, false);
  f.readRelease.resolve();
  assert.equal((await catalog).ok, true);
  assert.equal((await assignment).ok, true);
  assert.equal(f.counts().preparations, 1);
});

test('CORE004 catalog-first happy path remains available', async t => {
  const f = await fixture(t);
  assert.equal((await f.invoke('muxbot:catalog')).ok, true);
  assert.equal(f.credentials.configured, true);
  assert.equal((await f.invoke('muxbot:assignBot', f.assign)).ok, true);
});

for (const state of ['missing', 'malformed', 'corrupt'] as const) {
  test(`CORE004 ${state} vault refuses a coordinator with no mutation`, async t => {
    const f = await fixture(t, { state });
    const before = await f.store.projectDetail(f.projectId);
    const result = await f.invoke('muxbot:assignBot', f.assign);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'engine-unavailable');
    assert.deepEqual(await f.store.projectDetail(f.projectId), before);
  });
}

for (const change of ['delete', 'replace', 'dispose'] as const) {
  test(`CORE004 ${change} during readiness invalidates even a completed replacement`, async t => {
    const f = await fixture(t, { afterReady: async (c, owner) => {
      if (change === 'dispose') { c.dispose(); return; }
      const revision = (await c.status(owner)).revision;
      if (change === 'delete') await c.remove(owner, { requestId: randomUUID(), revision });
      else await c.save(owner, { requestId: randomUUID(), revision, key: 'synthetic-' + randomBytes(32).toString('hex') });
    } });
    const before = await f.store.projectDetail(f.projectId);
    const result = await f.invoke('muxbot:assignBot', f.assign);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'engine-unavailable');
    assert.deepEqual(await f.store.projectDetail(f.projectId), before);
    if (change === 'replace') assert.equal(f.credentials.configured, true);
  });
}

test('CORE004 delete after readiness while mutation is queued fails at commit', async t => {
  const f = await fixture(t);
  const before = await f.store.projectDetail(f.projectId);
  f.holdWorkspace();
  const blocker = f.store.updateProject({ projectId: f.projectId, workspaceRef: { kind: 'registry', projectId: 'synthetic-registry', label: 'Synthetic' } });
  await f.workspaceEntered.promise;
  const assignment = f.invoke('muxbot:assignBot', f.assign);
  await f.ready.promise; await tick();
  await f.credentials.remove(f.owner, { requestId: randomUUID(), revision: (await f.credentials.status(f.owner)).revision });
  f.workspaceRelease.resolve(); await blocker;
  const result = await assignment;
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'engine-unavailable');
  assert.deepEqual((await f.store.projectDetail(f.projectId)).bots, before.bots);
});

test('CORE004 revocation in the candidate-to-commit microtask cannot publish a bot', async t => {
  let armed = false, configuredChecks = 0, invalidated = false;
  const f = await fixture(t, {
    afterReady: async () => { armed = true; },
    configuredObservation: credentials => {
      // The first read validates readiness; the next read is the seat gate
      // while constructing the candidate. Revoke after that callback returns,
      // before mutate resumes from its await and publishes the candidate.
      if (armed && ++configuredChecks === 2) queueMicrotask(() => {
        invalidated = true; credentials.dispose();
      });
    },
  });
  const before = await f.store.projectDetail(f.projectId);
  const result = await f.invoke('muxbot:assignBot', f.assign);
  assert.equal(invalidated, true);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'engine-unavailable');
  assert.deepEqual(await f.store.projectDetail(f.projectId), before);
});

test('CORE004 foreign sender is denied before reading a cold vault', async t => {
  const f = await fixture(t);
  await assert.rejects(f.invoke('muxbot:assignBot', f.assign, { sender: {}, senderFrame: {} }), /IPC_SENDER/);
  assert.equal(f.counts().preparations, 0);
  assert.equal((await f.store.projectDetail(f.projectId)).bots.length, 0);
});

test('CORE004 owner/frame invalidation during initialization cannot commit', async t => {
  const f = await fixture(t, { holdRead: true });
  const assignment = f.invoke('muxbot:assignBot', f.assign);
  await f.readEntered.promise; f.invalidateSender(); f.readRelease.resolve();
  const result = await assignment;
  assert.equal(result.ok, false);
  assert.equal((await f.store.projectDetail(f.projectId)).bots.length, 0);
});

test('CORE004 current MAIN operation is rechecked after readiness wait', async t => {
  const f = await fixture(t, { holdRead: true });
  let current = true;
  const operation: ConversationOperation = { owner: 'synthetic', project: null, route: 'synthetic',
    check: () => { if (!current) throw Error('SYNTHETIC_OWNER_REVOKED'); }, confirm: async () => false, dispatch: async () => undefined };
  const assignment = withConversationOperation(operation, () => f.invoke('muxbot:assignBot', f.assign));
  await f.readEntered.promise; current = false; f.readRelease.resolve();
  assert.equal((await assignment).ok, false);
  assert.equal((await f.store.projectDetail(f.projectId)).bots.length, 0);
});

test('CORE004 pending run cannot undo Stop while readiness is unresolved', async t => {
  const f = await fixture(t, { existing: true, holdRead: true });
  const before = (await f.store.projectDetail(f.projectId)).bots[0];
  const run = f.invoke('muxbot:botControl', { projectId: f.projectId, botId: f.botId, action: 'run' });
  await f.readEntered.promise;
  const stop = await f.invoke('muxbot:botControl', { projectId: f.projectId, botId: f.botId, action: 'stop' });
  assert.equal(stop.ok, true); assert.equal(f.counts().stops, 1);
  const stopped = (await f.store.projectDetail(f.projectId)).bots[0];
  assert.equal(stopped.enabled, false); assert.equal(stopped.revision, before.revision + 1);
  f.readRelease.resolve();
  assert.equal((await run).ok, false);
  assert.deepEqual((await f.store.projectDetail(f.projectId)).bots[0], stopped);
});

test('CORE004 request fields and nested binding are immutable across readiness', async t => {
  const f = await fixture(t, { holdRead: true });
  const input = { ...f.assign, workspaceBinding: { kind: 'subdir', path: 'original' } };
  const assignment = f.store.assignBot(input);
  await f.readEntered.promise;
  input.name = 'Mutated name'; input.engineKind = 'local'; input.workspaceBinding.path = '../escape';
  f.readRelease.resolve();
  const result = await assignment, bot = result.bots[0];
  assert.equal(bot.name, 'Synthetic new'); assert.equal(bot.engineKind, 'coordinator');
  assert.deepEqual(bot.workspaceBinding, { kind: 'subdir', path: 'original' });
});

test('CORE004 concurrent cold assignments initialize once and cannot double-fill one seat', async t => {
  const f = await fixture(t, { holdRead: true });
  const a = f.invoke('muxbot:assignBot', f.assign), b = f.invoke('muxbot:assignBot', { ...f.assign, name: 'Second' });
  await f.readEntered.promise; await tick(); f.readRelease.resolve();
  const replies = await Promise.all([a, b]);
  assert.equal(replies.filter(r => r.ok).length, 1);
  const denied = replies.find(r => !r.ok)!;
  if (!denied.ok) assert.equal(denied.error.code, 'busy');
  assert.equal((await f.store.projectDetail(f.projectId)).bots.length, 1);
  assert.equal(f.counts().preparations, 1); assert.equal(f.counts().reads, 1);
});

test('CORE004 unrelated local seats remain usable without starting the vault', async t => {
  const f = await fixture(t, { state: 'missing' });
  const result = await f.store.assignBot({ projectId: f.projectId, officeId: f.management, slotKey: 'manager', name: 'Local', engineKind: 'local' });
  assert.equal(result.bots[0].engineKind, 'local');
  assert.equal(f.counts().preparations, 0);
});

test('CORE004 provider seats retain independent subscription validation', async t => {
  const f = await fixture(t);
  await assert.rejects(f.store.assignBot({ projectId: f.projectId, officeId: f.management, slotKey: 'manager', name: 'Provider', engineKind: 'provider', providerId: 'copilot', connectionId: 'synthetic-connection', modelId: 'synthetic-model' }), (error: unknown) => (error as { code?: string }).code === 'sign-in-required');
  assert.equal((await f.store.projectDetail(f.projectId)).bots.length, 0);
  assert.equal(f.counts().preparations, 0);
});
