import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MUXBOT_BLANK, MuxBotStore, type MuxBotData } from './store.js';
import { MUXBOT_LIMITS, type MuxBotActivityEvent, type MuxBotJob, type MuxBotJobIndexEntry } from '../../muxbot/contracts.js';

// Synthetic history only. This suite never loads or modifies a user profile.
function job(projectId: string, id: string, index = 0): MuxBotJob {
  const at = new Date(1_700_000_000_000 + index * 1000).toISOString();
  return {
    id, projectId, projectRevision: 1, routeRevision: 1, clientRequestId: 'request-' + id,
    objective: 'Synthetic retained run ' + id, instructionArtifactId: null,
    targetMode: 'bot', targetOfficeId: null, targetBotId: 'fixture-bot', ownerOfficeId: null, ownerBotId: null,
    selectedWorkerIds: [], advisorIds: [], snapshot: { bots: {}, offices: {} }, route: [], state: 'completed',
    createdAt: at, updatedAt: at, finishedAt: at, activeInvocationId: null, nextStepIndex: 0,
    results: {}, pendingUser: null, interruptionReason: null, error: null,
    budget: { maxInvocations: 20, maxJev: 2 }, usage: { invocations: 0, jevDecisions: 0, providerRuns: [] },
  };
}

function event(projectId: string, jobId: string | null, seq: number): MuxBotActivityEvent {
  return {
    eventId: `fixture-event-${seq}`, projectId, jobId, botId: null, stepId: null, seq,
    at: new Date(1_700_000_000_000 + seq).toISOString(), kind: 'system', evidenceClass: 'info',
    payload: { action: 'retained-fixture-fact', originalSequence: seq },
  };
}

function indexEntry(projectId: string, id: string, index: number): MuxBotJobIndexEntry {
  const source = job(projectId, id, index);
  return { id, projectId, objective: source.objective, createdAt: source.createdAt,
    finishedAt: source.finishedAt, state: source.state, snapshot: source.snapshot, steps: [] };
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'mux-trading-event-retention-'));
  const file = join(dir, 'muxbot.json');
  let nextId = 0;
  const options = { id: () => `fixture-generated-${++nextId}` };
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: structuredClone(MUXBOT_BLANK) });
  const initial = new MuxBotStore(inner, options);
  const trading = (await initial.createProject({ requestId: 'trading', name: 'Trading retention fixture', templateId: 'trading' })).project.id;
  const coding = (await initial.createProject({ requestId: 'coding', name: 'Other project fixture', templateId: 'coding' })).project.id;
  const seed = structuredClone(await initial.rawData());
  seed.events = [];
  return {
    trading, coding, seed,
    async open() { await inner.save({ version: 1, data: seed }); const store = new MuxBotStore(inner, options); await store.load(); return store; },
    reopen: () => new MuxBotStore(inner, options),
    disk: () => (JSON.parse(readFileSync(file, 'utf8')) as { data: MuxBotData }).data,
    close() {
      assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + sep + 'mux-trading-event-retention-'));
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

test('Trading retains the exact 29-row causal prefix and all 1522 baseline facts after 507 appended facts', async () => {
  const f = await fixture();
  try {
    f.seed.jobs = [job(f.trading, 'historical'), job(f.trading, 'latest', 1)];
    // Matches the failing boundary shape: one project provenance row followed
    // by 28 oldest facts on a retained historical body, then later history.
    const baseline = Array.from({ length: 1522 }, (_, i) => event(f.trading, i === 0 ? null : 'historical', 3188 + i));
    const unrelated = event(f.coding, null, 3187);
    f.seed.events = [unrelated, ...baseline];
    f.seed.selectedProjectId = f.coding;
    const store = await f.open();
    await store.mutateJob(f.trading, 'latest', (_job, data) => {
      for (let n = 0; n < 507; n++) store.appendEvent(data, f.trading, 'system', 'info', { action: 'new-fixture-fact', n }, { jobId: 'latest' });
    });
    const saved = await store.listActivity(f.trading);
    assert.equal(saved.length, 2029);
    assert.deepEqual(saved.slice(0, 29), baseline.slice(0, 29), 'oldest causal prefix remains exact');
    assert.deepEqual(saved.slice(0, baseline.length), baseline, 'no old row was rewritten or renumbered');
    assert.equal(saved.at(-1)!.seq, 3188 + 1522 + 507 - 1);
    assert.deepEqual(f.disk().events.filter(row => row.projectId === f.coding), [unrelated]);
    assert.equal(f.disk().selectedProjectId, f.coding, 'retention binds event project, not current UI selection');
    assert.deepEqual(await f.reopen().listActivity(f.trading), saved, 'complete history survives persistence and reload');
  } finally { f.close(); }
});

test('Trading trims oldest non-retained-run events first while protecting project provenance and retained snapshots', async () => {
  const f = await fixture();
  try {
    f.seed.jobs = [job(f.trading, 'kept')];
    f.seed.runIndex = [indexEntry(f.trading, 'archived', -1)];
    const protectedRows = Array.from({ length: 40 }, (_, n) => event(f.trading, n === 0 ? null : 'kept', n + 1));
    const archived = Array.from({ length: 2000 }, (_, n) => event(f.trading, 'archived', n + 41));
    const unrelated = event(f.coding, null, 2041);
    f.seed.events = [...protectedRows, ...archived, unrelated];
    const originalJob = structuredClone(f.seed.jobs[0]);
    const store = await f.open();
    const latest = await store.emitActivity(f.trading, 'system', 'info', { action: 'latest' }, { jobId: 'kept' });
    assert.deepEqual(await store.listActivity(f.trading), [...protectedRows, ...archived.slice(41), latest]);
    assert.equal((await store.listActivity(f.trading)).length, MUXBOT_LIMITS.eventsPerProject);
    assert.deepEqual(f.disk().jobs[0], originalJob, 'retention does not rewrite the retained body or snapshot');
    assert.deepEqual(await store.listActivity(f.coding), [unrelated]);
    assert.deepEqual(f.disk().runIndex, f.seed.runIndex, 'event pressure does not alter the run index');
  } finally { f.close(); }
});

test('non-Trading keeps the existing hard cap even when the selected project is Trading', async () => {
  const f = await fixture();
  try {
    f.seed.selectedProjectId = f.trading;
    f.seed.jobs = [job(f.coding, 'coding-kept')];
    const old = Array.from({ length: 2000 }, (_, n) => event(f.coding, n === 0 ? null : 'coding-kept', n + 1));
    const other = event(f.trading, null, 2001);
    f.seed.events = [...old, other];
    const store = await f.open();
    const latest = await store.emitActivity(f.coding, 'system', 'info', { action: 'new' }, { jobId: 'coding-kept' });
    assert.deepEqual(await store.listActivity(f.coding), [...old.slice(1), latest]);
    assert.deepEqual(await store.listActivity(f.trading), [other]);
    assert.equal(f.disk().selectedProjectId, f.trading);
  } finally { f.close(); }
});

test('Trading job and run-index horizons still prune normally; an archived run becomes eligible for event trimming', async () => {
  const f = await fixture();
  try {
    f.seed.jobs = Array.from({ length: MUXBOT_LIMITS.jobsPerProject }, (_, n) => job(f.trading, `kept-${n}`, n));
    f.seed.runIndex = Array.from({ length: MUXBOT_LIMITS.runIndexPerProject }, (_, n) => indexEntry(f.trading, `archived-${n}`, n - 200));
    const expiredIndex = event(f.trading, 'archived-0', 1), newlyArchived = event(f.trading, 'kept-0', 2), provenance = event(f.trading, null, 3);
    f.seed.events = [expiredIndex, newlyArchived, provenance];
    const store = await f.open();
    await store.createJob(job(f.trading, 'next', 100));
    const after = await store.rawData();
    assert.equal(after.jobs.filter(row => row.projectId === f.trading).length, MUXBOT_LIMITS.jobsPerProject);
    assert.ok(!after.jobs.some(row => row.id === 'kept-0'));
    assert.equal(after.runIndex.length, MUXBOT_LIMITS.runIndexPerProject);
    assert.ok(after.runIndex.some(row => row.id === 'kept-0'));
    assert.ok(!after.runIndex.some(row => row.id === 'archived-0'));
    assert.ok(!after.events.some(row => row.eventId === expiredIndex.eventId), 'metadata and its event age out together');
    assert.deepEqual(after.events.find(row => row.eventId === newlyArchived.eventId), newlyArchived);
    await store.mutateJob(f.trading, 'next', (_job, data) => {
      for (let n = 0; n < 2001; n++) store.appendEvent(data, f.trading, 'system', 'info', { action: 'retained-run-fact', n }, { jobId: 'next' });
    });
    const pressured = await store.listActivity(f.trading);
    assert.ok(!pressured.some(row => row.eventId === newlyArchived.eventId), 'body pruning makes its old events evictable');
    assert.deepEqual(pressured.find(row => row.eventId === provenance.eventId), provenance);
    assert.equal(pressured.filter(row => row.payload.action === 'retained-run-fact').length, 2001);
    assert.ok(pressured.length > MUXBOT_LIMITS.eventsPerProject, 'causal protection is a soft cap, not a new hard bound');
  } finally { f.close(); }
});

test('Trading terminal outbox dedupe survives event pressure and a disk reload', async () => {
  const f = await fixture();
  try {
    f.seed.jobs = [job(f.trading, 'settled')];
    const store = await f.open();
    const payload = { action: 'trading-journal-completed', managerRef: 'synthetic-manager' };
    const committed = await store.emitTradingActivityOnce(f.trading, 'settled', 'synthetic-commit', payload);
    await store.mutateJob(f.trading, 'settled', (_job, data) => {
      for (let n = 0; n < 2001; n++) store.appendEvent(data, f.trading, 'system', 'info', { action: 'later-fact', n }, { jobId: 'settled' });
    });
    const before = await store.listActivity(f.trading);
    assert.deepEqual(before[0], committed);
    const reloaded = f.reopen();
    assert.deepEqual(await reloaded.emitTradingActivityOnce(f.trading, 'settled', 'synthetic-commit', payload), committed);
    const after = await reloaded.listActivity(f.trading);
    assert.deepEqual(after, before, 'retry appends no duplicate event or sequence');
    assert.equal(after.filter(row => row.payload.tradingCommitId === 'synthetic-commit').length, 1);
  } finally { f.close(); }
});
