// R2-04 boundary test — retention must preserve referential integrity.
// Astra Round-2: retained events outlive the capped run metadata used to
// resolve them. With >310 jobs, tombstone entries age out of the 200-entry
// runIndex while their events still live inside the 2000-event window —
// History then resolves run/task to null and attribution falls back to
// CURRENT records. This suite drives the REAL JsonStore+MuxBotStore path.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { toLedgerRow, type LedgerContext } from '../../renderer/muxbot/ledger.js';
import type { MuxBotJob, MuxBotInvocation } from '../../muxbot/contracts.js';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';

function make(seed = '') {
  const dir = mkdtempSync(join(tmpdir(), `muxbot-r24-${seed}`));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, inner };
}

function terminalJob(projectId: string, i: number): MuxBotJob {
  return {
    id: `job-${i.toString().padStart(4, '0')}`,
    projectId,
    projectRevision: 1,
    routeRevision: 1,
    clientRequestId: `cr-${i}`,
    objective: `Run ${i} — packet task`,
    instructionArtifactId: null,
    targetMode: 'bot',
    targetOfficeId: null,
    targetBotId: 'b1',
    ownerOfficeId: null,
    ownerBotId: null,
    selectedWorkerIds: [],
    advisorIds: [],
    snapshot: { bots: { b1: { id: 'b1', name: `HistoricBot-${i}` } as never }, offices: { o1: { id: 'o1', name: `HistoricOffice-${i}` } as never } },
    route: [
      { stepId: 's1', kind: 'invoke', stage: 'execute', botId: 'b1', officeId: 'o1', role: 'worker', status: 'completed', invocationId: `inv-${i}`, taskId: `task-${i}` },
    ],
    state: 'completed',
    createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    finishedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    activeInvocationId: null,
    nextStepIndex: 1,
    results: {},
    pendingUser: null,
    interruptionReason: null,
    error: null,
    budget: { maxInvocations: 20, maxJev: 2 },
    usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
  } as MuxBotJob;
}

function invocationOf(jobId: string, i: number): MuxBotInvocation {
  return {
    id: `inv-${i}`, jobId, botId: 'b1', stepId: 's1', stage: 'execute',
    engineKind: 'local', status: 'completed',
    startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    providerId: null, providerSessionId: null, providerRunId: null,
    resultText: `output-${i}`, failureCode: null, cancellationState: 'none',
    toolReceipts: [], pendingApproval: null,
  };
}

const TOTAL = 330; // > 310 adversarial bound: tombstone horizon is exceeded.

async function seed330(store: MuxBotStore, pid: string): Promise<void> {
  for (let i = 0; i < TOTAL; i++) {
    const jobId = `job-${i.toString().padStart(4, '0')}`;
    await store.createJob(terminalJob(pid, i));
    await store.upsertInvocation(invocationOf(jobId, i));
    // A bot-attributed event per run — survives retention, resolves via the
    // run's immutable snapshot (historical identity), never current records.
    await store.emitActivity(pid, 'output', 'runtime', { action: 'result', bytes: 4 }, { jobId, botId: 'b1', stepId: 's1' });
  }
}

test('R2-04-A: every retained event resolves valid run metadata after >310-job retention', async () => {
  const { store, dir } = make('a');
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  await seed330(store, pid);

  const data = await store.load();
  const jobs = data.jobs.filter((j) => j.projectId === pid);
  assert.equal(jobs.length, MUXBOT_LIMITS.jobsPerProject, 'job bodies bounded');
  // Audit EVERY retained event in the durable store (not just the 500-event
  // detail window) — the horizon law applies to all retained history.
  const liveIds = new Set(data.jobs.filter((j) => j.projectId === pid).map((j) => j.id));
  const indexIds = new Set(data.runIndex.filter((r) => r.projectId === pid).map((r) => r.id));
  const detail = await store.projectDetail(pid);
  const ctx: LedgerContext = {
    bots: detail.bots,
    offices: detail.offices,
    links: detail.links,
    jobs: detail.jobs,
    jobIndex: [...(detail.jobIndex ?? []), ...data.runIndex.filter((r) => r.projectId === pid && !(detail.jobIndex ?? []).some((j) => j.id === r.id))],
  };

  let dangling = 0;
  let nullTask = 0;
  for (const e of data.events) {
    if (e.projectId !== pid || e.jobId === null) continue;
    if (!liveIds.has(e.jobId) && !indexIds.has(e.jobId)) {
      dangling += 1;
      continue;
    }
    const row = toLedgerRow(e, ctx);
    if (row.task === null) nullTask += 1;
  }
  assert.equal(dangling, 0, `DANGLING_RETAINED_EVENT_REFERENCES=${dangling} — events must never outlive their run metadata`);
  assert.equal(nullTask, 0, `retained event task resolved to null ${nullTask}× — pruning must not null the task`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// R3-F04 — PRODUCTION boundary: projectDetail() + listActivity() are the
// exact pair the renderer's History consumes (no raw data access for
// metadata). Astra proved retained events past the 500-event detail window
// lose their run context (792/1200 → "Task not found"). jobIndex must span
// the entire retained event horizon listActivity serves.
test('R3-F04: production detail+activity boundary resolves EVERY retained event', async () => {
  const { store, dir } = make('r3f4');
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  // >500 retained events on >100 runs → the oldest run metadata sits outside
  // BOTH the 100-job window and the 500-event detail window.
  for (let i = 0; i < TOTAL; i++) {
    const jobId = `job-${i.toString().padStart(4, '0')}`;
    await store.createJob(terminalJob(pid, i));
    await store.upsertInvocation(invocationOf(jobId, i));
    await store.emitActivity(pid, 'invocation', 'runtime', { action: 'started' }, { jobId, botId: 'b1', stepId: 's1' });
    await store.emitActivity(pid, 'output', 'runtime', { action: 'result', bytes: 4 }, { jobId, botId: 'b1', stepId: 's1' });
  }
  const detail = await store.projectDetail(pid);
  const activity = await store.listActivity(pid);
  assert.ok(activity.length > 500, `fixture must exceed the detail window — ${activity.length} events`);
  // The exact context History builds — detail.jobs + detail.jobIndex ONLY.
  const ctx: LedgerContext = {
    bots: detail.bots,
    offices: detail.offices,
    links: detail.links,
    jobs: detail.jobs,
    jobIndex: detail.jobIndex ?? [],
  };
  let missing = 0;
  let resolved = 0;
  const missingIds: string[] = [];
  for (const e of activity) {
    if (e.jobId === null) continue;
    const row = toLedgerRow(e, ctx);
    if (row.task === null) {
      missing += 1;
      missingIds.push(e.jobId);
    } else {
      resolved += 1;
    }
  }
  assert.equal(missing, 0, `PRODUCTION_HISTORY_CONTEXT_MISSING=${missing} (${[...new Set(missingIds)].slice(0, 5).join(',')}…) — every retained event must resolve run metadata at the production boundary`);
  assert.ok(resolved > 0);
  // An outside-window retained event must ALSO resolve step/invocation/bot
  // attribution — the compact index carries the same refs History jumps need.
  const oldEvent = activity.find((e) => e.jobId !== null && e.stepId !== null && !detail.jobs.some((j) => j.id === e.jobId) && detail.events.every((x) => x.eventId !== e.eventId));
  assert.ok(oldEvent !== undefined, 'expected a retained step event outside the detail window');
  const row = toLedgerRow(oldEvent!, ctx);
  assert.ok(row.task?.startsWith('Run '), `old event task resolves — got ${row.task}`);
  assert.ok(row.invocationId?.startsWith('inv-'), `old event invocation ref — got ${row.invocationId}`);
  assert.ok(row.actorName?.startsWith('HistoricBot-'), `immutable bot identity — got ${row.actorName}`);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-04-B: tombstone carries completed time + step/task refs; attribution uses the immutable snapshot', async () => {
  const { store, dir } = make('b');
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  await seed330(store, pid);

  const data = await store.load();
  const detail = await store.projectDetail(pid);
  const liveIds = new Set(detail.jobs.map((j) => j.id));
  const indexed = data.runIndex.filter((r) => r.projectId === pid);
  // Every indexed run must carry the immutable metadata required to resolve
  // retained events: runId, objective, start snapshot, completed time, and
  // step→task/invocation references.
  for (const r of indexed) {
    assert.ok(r.objective.length > 0, `tombstone ${r.id} missing objective`);
    assert.ok(r.snapshot.bots.b1 !== undefined, `tombstone ${r.id} missing historical bot identity`);
    assert.ok(typeof r.finishedAt === 'string', `tombstone ${r.id} missing completed time`);
    const st = (r.steps ?? []).find((s) => s.stepId === 's1');
    assert.ok(st !== undefined, `tombstone ${r.id} missing step metadata`);
    assert.ok(st.taskId?.startsWith('task-'), `tombstone ${r.id} missing taskId`);
    assert.ok(st.invocationId?.startsWith('inv-'), `tombstone ${r.id} missing invocationId`);
    assert.ok(!liveIds.has(r.id), 'index entry duplicates a live job body');
  }
  // A retained event on a tombstoned run resolves bot identity from the
  // IMMUTABLE snapshot — never current records — and keeps its invocation ref.
  const ev = data.events.find((e) => e.projectId === pid && e.jobId !== null && e.botId === 'b1' && !liveIds.has(e.jobId) && indexed.some((r) => r.id === e.jobId));
  assert.ok(ev !== undefined, 'expected a retained event on a tombstoned run');
  const ctx: LedgerContext = { bots: detail.bots, offices: detail.offices, links: detail.links, jobs: detail.jobs, jobIndex: indexed };
  const row = toLedgerRow(ev, ctx);
  assert.ok(row.task !== null && row.task.startsWith('Run '), 'task resolves from the tombstone');
  assert.ok(row.actorName?.startsWith('HistoricBot-'), `historical bot identity, got ${row.actorName}`);
  assert.ok(row.invocationId !== null, 'invocation reference survives pruning');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('R2-04-C: pinned + active runs and their metadata survive the sweep; restart keeps integrity', async () => {
  const { store, dir, inner } = make('c');
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  const pinned = { ...terminalJob(pid, 0), id: 'job-pinned', clientRequestId: 'cr-pin' };
  const live = { ...terminalJob(pid, 1), id: 'job-live', clientRequestId: 'cr-live', state: 'running' as const, finishedAt: null };
  await store.createJob(pinned);
  await store.createJob(live);
  await store.jobPin({ projectId: pid, jobId: 'job-pinned', pinned: true });
  for (let i = 2; i < TOTAL; i++) {
    await store.createJob(terminalJob(pid, i));
    await store.upsertInvocation(invocationOf(`job-${i.toString().padStart(4, '0')}`, i));
  }
  let data = await store.load();
  assert.ok(data.jobs.some((j) => j.id === 'job-pinned' && j.pinned === true), 'PINNED_METADATA_SURVIVES');
  assert.ok(data.jobs.some((j) => j.id === 'job-live' && j.state === 'running'), 'ACTIVE_METADATA_SURVIVES');

  // Restart: a fresh store over the same file sees identical integrity.
  const store2 = new MuxBotStore(inner, { id: () => `x${Math.random().toString(36).slice(2)}` });
  data = await store2.load();
  const liveIds = new Set(data.jobs.filter((j) => j.projectId === pid).map((j) => j.id));
  const indexed = new Set(data.runIndex.filter((r) => r.projectId === pid).map((r) => r.id));
  let dangling = 0;
  for (const e of data.events)
    if (e.projectId === pid && e.jobId !== null && !liveIds.has(e.jobId) && !indexed.has(e.jobId)) dangling += 1;
  assert.equal(dangling, 0, `RESTART_REFERENCE_INTEGRITY: ${dangling} dangling refs after reload`);
  data = await store2.load();
  assert.ok(data.jobs.some((j) => j.id === 'job-pinned'), 'pinned survives restart');
  assert.ok(data.jobs.some((j) => j.id === 'job-live'), 'active survives restart');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
