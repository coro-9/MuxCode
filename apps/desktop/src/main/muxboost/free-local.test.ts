import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MuxBoostService, entitlement } from './service.js';
import { reviewEntitlement } from './review-entitlement.js';
import { localAvailability } from '../../muxboost/chat-backend.js';
import { ecoSessionPreferences } from '../../muxboost/eco-admission.js';
import { MainLocalChat } from './main-chat.js';
import type { Snapshot, LocalThread } from '../../muxboost/contracts.js';
import type { ProjectRegistry } from '@muse-code-desktop/domain/projects';

function ready(): Snapshot {
  return {
    entitlement: entitlement(true),
    preferences: {
      master: true,
      eco: { enabled: false, gpu: false, adaptiveSavings: false },
      high: { enabled: false, gpu: false },
      assist: { enabled: false, mode: 'balanced' },
      localChat: { high: { gpu: false }, ecoReviewer: { enabled: false, gpu: false } },
    },
    models: {
      high: { id: 'high', state: 'READY', verifiedAt: 'synthetic', bytes: 1, totalBytes: 1, runtime: 'Stopped', metrics: {} },
      eco: { id: 'eco', state: 'NOT_INSTALLED', bytes: 0, totalBytes: 1, runtime: 'Stopped', metrics: {} },
    },
    runtimes: { cpu: true, vulkan: false },
    busy: false,
  } as Snapshot;
}

test('FREE10 local capability is explicit and nonexpiring in packaged and unpackaged builds', () => {
  for (const packaged of [false, true]) {
    assert.deepEqual(entitlement(packaged), {
      entitled: true, source: 'free-local', expiresAt: null, offlineUntil: null, status: 'active',
    });
  }
  // Remote review diagnostics retain their separate policy; local capability
  // cannot manufacture a commercial license or renew an expired review grant.
  assert.equal(reviewEntitlement(true, false, Date.parse('2026-10-30'), false).entitled, false);
  assert.equal(reviewEntitlement(true, true, Date.parse('2026-10-30'), false).status, 'expired');
});

test('free High readiness is independent of Jev, Eco helpers and provider subscriptions', () => {
  const s = ready(), before = structuredClone(s);
  assert.equal(localAvailability(s), null);
  assert.deepEqual(ecoSessionPreferences(s), { enabled: false, adaptiveSavings: false });
  assert.deepEqual(s, before);
  s.preferences.eco.enabled = true;
  assert.equal(ecoSessionPreferences(s).enabled, true, 'deterministic Eco tools need no local model');
  assert.equal(localAvailability(s), null);
  s.models.high.state = 'NOT_INSTALLED';
  assert.equal(localAvailability(s), 'Install MU-1 in Settings.');
  s.models.high.state = 'READY';
  s.runtimes.cpu = false;
  assert.equal(localAvailability(s), 'Repair the local runtime in Diagnostics.');
  s.runtimes.cpu = true;
  s.preferences.master = false;
  assert.equal(localAvailability(s), 'Turn on MuxBoost in Settings.');
  assert.deepEqual(ecoSessionPreferences(s), { enabled: false, adaptiveSavings: false });
});

test('High selection persists its existing local model identity without a key or cloud account', async () => {
  let registry = { projects: [], conversations: [], drafts: {} } as unknown as ProjectRegistry;
  let saved: LocalThread | undefined;
  const service = {
    snapshot: async () => ready(),
    chats: { save: async (thread: LocalThread) => { saved = structuredClone(thread); } },
    resolveProject: async () => { throw Error('Projectless local choice needs no provider or project'); },
  } as unknown as MuxBoostService;
  const chat = new MainLocalChat(service, {
    loadRegistry: async () => registry,
    saveRegistry: async next => { registry = structuredClone(next); },
  });
  const row = await chat.create(null, 'synthetic local draft');
  assert.deepEqual(row.localBackend, { kind: 'muxboost-local', modelId: 'high', threadId: row.id });
  assert.equal(row.provider, undefined);
  assert.equal(row.hostSessionId, undefined);
  assert.equal(saved?.id, row.id);
  assert.equal(registry.drafts[row.id], 'synthetic local draft');
  assert.deepEqual(registry.conversations[0]?.localBackend, row.localBackend);
  assert.deepEqual((await chat.owner(row.id)).localBackend, row.localBackend);
});

test('packaged free local preference persists while absent models remain honestly unready', async () => {
  const root = await mkdtemp(join(tmpdir(), 'core004-free-local-'));
  const service = new MuxBoostService(root, async () => { throw Error('No project lookup expected'); }, true);
  const reopened = new MuxBoostService(root, async () => { throw Error('No project lookup expected'); }, true);
  service.downloads.verify = reopened.downloads.verify = async () => false;
  try {
    await assert.rejects(service.configure({ master: true }), /not installed and verified/);
    assert.equal(service.preferences.master, true);
    assert.equal(service.runtime.pid, undefined);
    assert.equal(service.entitlement.source, 'free-local');
    const persisted = JSON.parse(await readFile(join(root, 'preferences.json'), 'utf8'));
    assert.equal(persisted.master, true);
    assert.equal(Object.hasOwn(persisted, 'entitlement'), false);
    await reopened.init();
    assert.equal(reopened.preferences.master, true);
    assert.equal(reopened.downloads.states.high.state, 'NOT_INSTALLED');
    assert.equal(reopened.runtime.pid, undefined);
  } finally {
    await service.dispose();
    await reopened.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('free local High admission still rejects master Off, closed service and disabled Eco reviewer', async () => {
  const service = Object.create(MuxBoostService.prototype) as MuxBoostService;
  const raw = service as any;
  Object.assign(raw, { isPackaged: true, preferences: ready().preferences, init: async () => {}, closed: false });
  let entered = 0;
  const work = async () => { entered++; };
  raw.preferences.master = false;
  await assert.rejects(raw.run('high', work, 'localChat'), /off/);
  raw.preferences.master = true;
  raw.closed = true;
  await assert.rejects(raw.run('high', work, 'localChat'), /closing/);
  raw.closed = false;
  await assert.rejects(raw.run('eco', work, 'localChat'), /disabled/);
  assert.equal(entered, 0);
});

test('free local High Stop cancels its active generation while Eco and assistance stay disabled', async () => {
  const service = Object.create(MuxBoostService.prototype) as MuxBoostService;
  const raw = service as any;
  let unloads = 0;
  Object.assign(raw, {
    isPackaged: true, preferences: ready().preferences, init: async () => {}, closed: false,
    runtimeOffRequested: false, localGeneration: 10, emit: () => {},
    runtime: { model: null, unload: async () => { unloads++; } },
  });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let signal: AbortSignal | undefined;
  const running = raw.run('high', (s: AbortSignal) => new Promise<void>(resolve => {
    signal = s;
    s.addEventListener('abort', () => resolve(), { once: true });
    entered();
  }), 'localChat');
  await started;
  assert.equal(signal?.aborted, false);
  assert.equal(service.ecoToolsEnabled(), false);
  await service.stop();
  await running;
  assert.equal(signal?.aborted, true);
  assert.equal(raw.localGeneration, 11);
  assert.equal(unloads, 1);
  assert.equal(raw.active, undefined);
  assert.equal(raw.runtimeControlState, 'OFF');
  assert.equal(service.preferences.eco.enabled, false);
  assert.equal(service.preferences.assist?.enabled, false);
});
