// Persistence-wall behavior (EPERM remediation): injected rename faults at
// the atomic-commit boundary prove truthful classification ('persistence',
// never 'transport'), terminal settlement with no orphaned invocation, no
// provider send when the pre-invoke commit fails, deferred convergence, and
// last-known-good restart recovery.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore, isPersistenceError, type PersistenceFs } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';

const eperm = () => Object.assign(new Error("EPERM: operation not permitted, rename 'x' -> 'y'"), { code: 'EPERM' });

/** Rename that injects EPERM while `ctl.broken` is true. */
function wall(ctl: { broken: boolean }) {
  const real = fsp.rename.bind(fsp);
  const rename = (async (a: string, b: string) => {
    if (ctl.broken) throw eperm();
    return real(a, b);
  }) as PersistenceFs['rename'];
  return { fs: { rename } };
}

function make(broken: { broken: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-persist-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(
    join(dir, 'm.json'),
    { version: 1, data: MUXBOT_BLANK },
    [],
    wall(broken),
  );
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class StubInvoker {
  calls: InvokeRequest[] = [];
  private waiters = new Map<string, () => void>();
  blockFor: string | null = null;
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (req.bot.name === this.blockFor)
      await new Promise<void>((resolve) => this.waiters.set(req.invocationId, resolve));
    return { text: `done:${req.bot.name}`, stopped: false, providerSessionId: 'sess1', providerRunId: 'run1' };
  }
  async cancel(invocationId?: string) {
    for (const release of this.waiters.values()) release();
  }
  async decide() {}
  async preflight() {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, projectId: string, jobId: string, ms = 8000): Promise<MuxBotJob> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL.has(job.state)) return job;
    if (Date.now() > end) throw new Error(`timeout waiting; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function runnerFor(store: MuxBotStore, invoker: StubInvoker) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
}

async function seeded(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  return store.projectDetail(d.project.id);
}

test('persistence wall at job creation: start rejects, row settles failed, NOTHING is invoked', async () => {
  const broken = { broken: true };
  const { store, dir } = make(broken);
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  broken.broken = false;
  const detail = await seeded(store);
  broken.broken = true; // every commit from here EPERMs at the rename boundary
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  await assert.rejects(
    runner.start({
      projectId: detail.project.id, clientRequestId: 'c-pw', objective: 'x',
      targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
    }),
    (e: unknown) => isPersistenceError(e),
  );
  assert.equal(invoker.calls.length, 0, 'no provider/local turn was created');
  // The mutation committed to memory — the row must read failed, never a
  // phantom 'queued' job that could be mistaken for live work.
  const data = await store.rawData();
  const row = data.jobs.find((j) => j.clientRequestId === 'c-pw')!;
  assert.equal(row.state, 'failed');
  assert.equal(row.error?.code, 'persistence', 'local disk failure is not provider transport');
  assert.equal(row.activeInvocationId, null);
  const invs = data.invocations.filter((i) => i.jobId === row.id);
  assert.ok(invs.every((i) => TERMINAL.has(i.status)), 'no orphan invocation');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('persistence wall mid-run: job fails as persistence, running invocation settles, no orphan', async () => {
  const broken = { broken: false };
  const { store, dir } = make(broken);
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const detail = await seeded(store);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-mid', objective: 'x',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  broken.broken = true; // every commit from here EPERMs at the rename boundary
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence', 'local disk failure is not provider transport');
  assert.match(done.error?.message ?? '', /EPERM/);
  const invs = (await store.projectDetail(detail.project.id)).invocations.filter((i) => i.jobId === job.id);
  assert.ok(invs.every((i) => TERMINAL.has(i.status)), `no orphan invocation: ${JSON.stringify(invs.map((i) => i.status))}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('one transient EPERM mid-run retries inside the commit and the job completes', async () => {
  // One injected EPERM, consumed by the FIRST rename after arming — the
  // commit's internal retry must absorb it and the run must still complete.
  const ctl = { armed: false, spent: false };
  const real = fsp.rename.bind(fsp);
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-persist-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(
    join(dir, 'm.json'),
    { version: 1, data: MUXBOT_BLANK },
    [],
    {
      fs: {
        rename: (async (a: string, b: string) => {
          if (ctl.armed && !ctl.spent) { ctl.spent = true; throw eperm(); }
          return real(a, b);
        }) as PersistenceFs['rename'],
      },
    },
  );
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `t${(++n).toString(36).padStart(6, '0')}` });
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const detail = await seeded(store);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-tr', objective: 'x',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  ctl.armed = true; // the next commit's first rename attempt EPERMs once
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.ok(ctl.spent, 'the injected EPERM actually fired');
  assert.equal(done.state, 'completed', 'one transient rename EPERM must not kill the run');
  assert.equal(invoker.calls.length, 1);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('post-completion persistence wall: invocation settles failed, no phantom success', async () => {
  const broken = { broken: false };
  const { store, dir } = make(broken);
  const invoker = new StubInvoker();
  invoker.blockFor = 'W1';
  const runner = runnerFor(store, invoker);
  const detail = await seeded(store);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-pc', objective: 'x',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  // Wait until the invocation is live, then break disk and release the turn —
  // every post-completion commit now hits the wall.
  const end = Date.now() + 5000;
  for (;;) {
    const { job: j } = await store.getJob(detail.project.id, job.id);
    if (j.activeInvocationId !== null) break;
    if (Date.now() > end) throw new Error('invocation never went live');
    await sleep(15);
  }
  broken.broken = true;
  await invoker.cancel();
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  const invs = (await store.projectDetail(detail.project.id)).invocations.filter((i) => i.jobId === job.id);
  assert.ok(invs.length >= 1, 'invocation record exists');
  assert.ok(invs.every((i) => TERMINAL.has(i.status)), `no orphan: ${JSON.stringify(invs.map((i) => i.status))}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('persistent wall: deferred re-save converges disk to the truthful terminal state', async () => {
  const broken = { broken: false };
  const { store, dir } = make(broken);
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const detail = await seeded(store);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-def', objective: 'x',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  broken.broken = true; // wall lands after creation — the run's commits fail
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'persistence');
  // Heal the disk; the store's deferred commit must land the real state.
  broken.broken = false;
  await sleep(2200); // deferred save fires at ~1.5s
  const fresh = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  const reloaded = await fresh.load();
  const persisted = reloaded.data.data.jobs.find((j) => j.id === job.id);
  assert.ok(persisted, 'job record exists on disk');
  assert.ok(TERMINAL.has(persisted!.state), `disk state terminal: ${persisted!.state}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('restart while the wall persists: last-known-good store still reads, job never phantom-completed', async () => {
  const broken = { broken: false };
  const { store, dir } = make(broken);
  const invoker = new StubInvoker();
  const runner = runnerFor(store, invoker);
  const detail = await seeded(store);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: detail.project.id, clientRequestId: 'c-rs', objective: 'x',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  broken.broken = true; // wall lands after creation, before/during the run
  const done = await untilTerminal(store, detail.project.id, job.id);
  assert.equal(done.state, 'failed');
  // Disk last-known-good: the file still parses and holds the pre-wall
  // non-terminal row — MuxBotStore.load() maps that to 'interrupted'
  // (covered by the restart-interruption suite), never a phantom success.
  const fresh = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  const reloaded = await fresh.load();
  const persisted = reloaded.data.data.jobs.find((j) => j.id === job.id);
  assert.ok(persisted, 'job record exists in last-known-good file');
  assert.ok(!['completed'].includes(persisted!.state), 'no phantom success on disk');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
