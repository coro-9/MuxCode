// F09 boundary test — durable run retention + single-storage of outputs.
// Astra's measurement: jobs/invocations grew without any ceiling and every
// invocation duplicated its full output into job.results[stepId].summary.
// These cases drive the REAL store/runner path: createJob sweep inside the
// serialized mutation, runIndex attribution for pruned runs, pinned and
// active runs preserved, and results[] holding a bounded summary while the
// canonical full text lives once on invocation.resultText.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotInvocation } from '../../muxbot/contracts.js';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-retain-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

function terminalJob(projectId: string, i: number): MuxBotJob {
  return {
    id: `job-${i.toString().padStart(4, '0')}`,
    projectId,
    projectRevision: 1,
    routeRevision: 1,
    clientRequestId: `cr-${i}`,
    objective: `Run ${i}`,
    instructionArtifactId: null,
    targetMode: 'bot',
    targetOfficeId: null,
    targetBotId: 'b1',
    ownerOfficeId: null,
    ownerBotId: null,
    selectedWorkerIds: [],
    advisorIds: [],
    snapshot: { bots: { b1: { id: 'b1', name: 'W1' } as never }, offices: {} },
    route: [],
    state: 'completed',
    createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    finishedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    activeInvocationId: null,
    nextStepIndex: 0,
    results: {},
    pendingUser: null,
    interruptionReason: null,
    error: null,
    budget: { maxInvocations: 20, maxJev: 2 },
    usage: { invocations: 0, jevDecisions: 0, providerRuns: [] },
  };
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

test('F09-A: terminal jobs prune oldest-first at the jobsPerProject cap; invocations go with them', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  const total = MUXBOT_LIMITS.jobsPerProject + 5;
  for (let i = 0; i < total; i++) {
    await store.createJob(terminalJob(pid, i));
    await store.upsertInvocation(invocationOf(`job-${i.toString().padStart(4, '0')}`, i));
  }
  const data = (await store.load());
  const jobs = data.jobs.filter((j) => j.projectId === pid);
  assert.equal(jobs.length, MUXBOT_LIMITS.jobsPerProject, 'durable jobs bounded');
  // Oldest 5 pruned — newest retained.
  assert.ok(!jobs.some((j) => j.id === 'job-0000'), 'oldest pruned');
  assert.ok(jobs.some((j) => j.id === `job-${(total - 1).toString().padStart(4, '0')}`), 'newest retained');
  // Pruned invocations removed with their job bodies.
  const invs = data.invocations.filter((i) => jobs.some((j) => j.id === i.jobId));
  assert.equal(invs.length, data.invocations.length, 'no orphan invocations');
  assert.ok(!data.invocations.some((i) => i.jobId === 'job-0000'), 'pruned job invocations removed');
  // Pruned runs keep immutable index entries.
  const idx = data.runIndex.filter((r) => r.projectId === pid);
  assert.equal(idx.length, 5, 'index entry per pruned run');
  assert.equal(idx.find((r) => r.id === 'job-0000')?.objective, 'Run 0');
  assert.equal(idx.find((r) => r.id === 'job-0000')?.snapshot.bots.b1?.name, 'W1', 'index carries attribution');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F09-B: pinned and non-terminal runs are never pruned', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  // Oldest job pinned; second-oldest running — both must survive the sweep.
  const pinned = { ...terminalJob(pid, 0), id: 'job-pinned', clientRequestId: 'cr-pin' };
  const live = { ...terminalJob(pid, 1), id: 'job-live', clientRequestId: 'cr-live', state: 'running' as const, finishedAt: null };
  await store.createJob(pinned);
  await store.createJob(live);
  await store.jobPin({ projectId: pid, jobId: 'job-pinned', pinned: true });
  for (let i = 2; i < MUXBOT_LIMITS.jobsPerProject + 5; i++)
    await store.createJob(terminalJob(pid, i));
  const data = await store.load();
  const jobs = data.jobs.filter((j) => j.projectId === pid);
  assert.ok(jobs.some((j) => j.id === 'job-pinned' && j.pinned === true), 'pinned survives');
  assert.ok(jobs.some((j) => j.id === 'job-live'), 'active run survives');
  // jobs.length may exceed the cap by live+pinned — but never by prunable.
  const unpinnedTerminal = jobs.filter((j) => j.pinned !== true && !['queued', 'running', 'waiting-approval', 'waiting-user', 'pause-requested', 'paused', 'cancelling'].includes(j.state));
  assert.ok(jobs.length - unpinnedTerminal.length + Math.min(unpinnedTerminal.length, MUXBOT_LIMITS.jobsPerProject) <= MUXBOT_LIMITS.jobsPerProject + 2);
  // job-0002 (oldest unpinned terminal) was pruned.
  assert.ok(!jobs.some((j) => j.id === 'job-0002'), 'oldest unpinned terminal pruned');
  assert.ok(data.runIndex.some((r) => r.id === 'job-0002'), 'its index entry retained');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('F09-C: retained events on pruned runs resolve metadata through detail.jobIndex', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const pid = d.project.id;
  for (let i = 0; i < MUXBOT_LIMITS.jobsPerProject + 3; i++)
    await store.createJob(terminalJob(pid, i));
  const detail = await store.projectDetail(pid);
  assert.equal(detail.jobs.length, MUXBOT_LIMITS.jobsPerProject);
  // The 'job created' event for job-0000 is still in the retained event window.
  const e0 = detail.events.find((e) => e.jobId === 'job-0000');
  assert.ok(e0 !== undefined, 'event for pruned run retained');
  const indexed = (detail.jobIndex ?? []).find((j) => j.id === 'job-0000');
  assert.ok(indexed !== undefined, 'pruned run metadata reachable via jobIndex');
  assert.equal(indexed.objective, 'Run 0');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

class BigInvoker {
  async invoke(req: InvokeRequest) {
    req.hooks.onDelta?.('x');
    return { text: `FULL:${'A'.repeat(MUXBOT_LIMITS.resultSummary * 3)}`, stopped: false, providerSessionId: 's', providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

test('F09-D: output stored once — results[] keeps a bounded summary; canonical full text on the invocation', async () => {
  const { store, dir } = make();
  const runner = new MuxBotRunner({
    store,
    invoker: new BigInvoker() as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `j${(++n).toString(36)}`; })(),
  });
  const d = await store.createProject({ requestId: 'r1', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  const worker = detail.bots.find((b) => b.roleId === 'worker')!;
  const job = await runner.start({
    projectId: d.project.id, clientRequestId: 'c-big', objective: 'Big output',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id,
    selectedWorkerIds: [], advisorIds: [],
  });
  const end = Date.now() + 5000;
  let done = (await store.getJob(d.project.id, job.id)).job;
  while (!['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown'].includes(done.state)) {
    if (Date.now() > end) throw new Error(`timeout; state=${done.state}`);
    await new Promise((r) => setTimeout(r, 15));
    done = (await store.getJob(d.project.id, job.id)).job;
  }
  assert.equal(done.state, 'completed');
  const { invocations } = await store.getJob(d.project.id, job.id);
  const inv = invocations[0];
  const step = done.route.find((s) => s.stage === 'execute')!;
  const summary = done.results[step.stepId].summary;
  // Canonical full text lives exactly once on the invocation.
  assert.equal(inv.resultText?.length, MUXBOT_LIMITS.resultSummary * 3 + 5);
  // The step result is a bounded summary — NOT a second full copy.
  assert.ok(summary.length <= MUXBOT_LIMITS.resultSummary, `summary bounded (${summary.length})`);
  assert.ok(summary !== inv.resultText, 'no duplicate payload');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
