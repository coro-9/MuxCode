// Remediation 4 §J-M — terminal package projection law. When a job goes
// terminal no package may remain queued/ready/running/waiting-dependency/
// waiting-review/waiting-user. Each settles causally (previous state +
// cause + dependency relation + job terminal state preserved), restart
// recovery reconciles stale projections written before the law through the
// SAME helper, and no late sync can resurrect a settled row.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { settleWorkGraphPackages } from '../../muxbot/office-layer.js';
import type { MuxBotJob, MuxBotWorkPackageState } from '../../muxbot/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-settle-'));
  const file = join(dir, 'm.json');
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir, file };
}

const packets = (deps: Record<string, readonly string[]>) => Object.entries(deps).map(([taskId, dependsOnTaskIds]) => ({ taskId, required: true, dependsOnTaskIds }));

function fakeJob(state: string, packages: Record<string, MuxBotWorkPackageState>, deps: Record<string, readonly string[]>, errorCode?: string): Parameters<typeof settleWorkGraphPackages>[0] {
  return {
    state,
    error: errorCode !== undefined ? { code: errorCode } : null,
    dispatchPlan: { packets: packets(deps) } as never,
    workGraph: {
      packages: Object.fromEntries(Object.entries(packages).map(([t, s]) => [t, { state: s, ownerOfficeId: 'o1' }])),
    },
  };
}

// ── CAUSAL MATRIX (35-41) ──────────────────────────────────────────────────

test('cancelled job: running/waiting-review/waiting-user settle cancelled under the job cause', () => {
  const job = fakeJob('cancelled', { a: 'running', b: 'waiting-review', c: 'waiting-user' }, { a: [], b: ['a'], c: ['b'] }, 'cancelled');
  const r = settleWorkGraphPackages(job, 't0');
  assert.equal(r.length, 3);
  for (const res of r) {
    assert.equal(res.state, 'cancelled');
    assert.equal(res.causeCode, 'cancelled');
    assert.equal(res.relatedTaskId, null, 'active work stops under the job cause, not a dependency story');
  }
  const s = job.workGraph!.packages.a.settlement!;
  assert.equal(s.previousState, 'running');
  assert.equal(s.causeCode, 'cancelled');
  assert.equal(s.jobState, 'cancelled');
  assert.equal(s.at, 't0');
});

test('failed job: never-started work behind a dead dependency records dependency-blocked + the exact dep', () => {
  const job = fakeJob('failed', { research: 'completed', quant: 'running', challenge: 'waiting-dependency', proposal: 'waiting-dependency', journal: 'queued' },
    { research: [], quant: ['research'], challenge: ['quant'], proposal: ['quant', 'challenge'], journal: ['proposal'] }, 'role-policy-violation');
  const r = settleWorkGraphPackages(job, 't1');
  const by = Object.fromEntries(r.map((x) => [x.taskId, x]));
  assert.equal(by.quant.state, 'cancelled');
  assert.equal(by.quant.causeCode, 'role-policy-violation', 'the active package stops under the exact job cause');
  assert.equal(by.challenge.state, 'cancelled');
  assert.equal(by.challenge.causeCode, 'dependency-blocked', 'its dep died in the same pass — order-independent');
  assert.equal(by.challenge.relatedTaskId, 'quant');
  assert.equal(by.proposal.causeCode, 'dependency-blocked');
  assert.equal(by.journal.causeCode, 'dependency-blocked', 'transitively blocked behind the dead chain');
  assert.equal(by.journal.relatedTaskId, 'proposal', 'the declared dead dep is recorded');
  // terminal packages are never touched
  assert.equal(job.workGraph!.packages.research.state, 'completed');
  assert.equal(job.workGraph!.packages.research.settlement, undefined);
});

test('completed job: a non-required branch still nonterminal settles skipped, never completed', () => {
  const job = fakeJob('completed', { research: 'completed', optional: 'ready' }, { research: [], optional: ['research'] });
  const r = settleWorkGraphPackages(job, 't2');
  assert.equal(r.length, 1);
  assert.equal(r[0].state, 'skipped');
  assert.equal(r[0].causeCode, 'branch-not-required');
  assert.equal(job.workGraph!.packages.optional.state, 'skipped', 'no blanket completed');
});

test('waiting-dependency with ALL deps completed is cancelled under the job cause, not dependency-blocked', () => {
  const job = fakeJob('cancelled', { a: 'completed', b: 'waiting-dependency' }, { a: [], b: ['a'] }, 'cancelled');
  const r = settleWorkGraphPackages(job, 't3');
  assert.equal(r[0].causeCode, 'cancelled', 'deps were met — the job itself is the cause');
  assert.equal(r[0].relatedTaskId, null);
});

test('a declined (terminal) package is preserved untouched — idempotent re-settle is a no-op', () => {
  const job = fakeJob('completed', { proposal: 'skipped', extra: 'ready' }, { proposal: [], extra: ['proposal'] });
  (job.workGraph as { declined?: Record<string, unknown> }).declined = { proposal: { decision: 'NO_TRADE' } };
  job.workGraph!.packages.proposal.settlement = { previousState: 'ready', causeCode: 'decision-declined', relatedTaskId: null, jobState: 'completed', at: 't0' } as never;
  const r = settleWorkGraphPackages(job, 't4');
  assert.equal(r.length, 1, 'only the nonterminal row settles');
  assert.equal(r[0].taskId, 'extra');
  assert.equal(job.workGraph!.packages.proposal.state, 'skipped');
  const r2 = settleWorkGraphPackages(job, 't5');
  assert.equal(r2.length, 0, 'a second pass settles nothing — idempotent');
});

test('queued package with no dead deps on a failed job carries the job cause', () => {
  const job = fakeJob('failed', { a: 'queued' }, { a: [] }, 'permission-unsupported');
  const r = settleWorkGraphPackages(job, 't6');
  assert.equal(r[0].state, 'cancelled');
  assert.equal(r[0].causeCode, 'permission-unsupported');
});

// ── RESTART RECOVERY (45) ──────────────────────────────────────────────────

test('restart: a terminal job with stale nonterminal projections reconciles through load() with recovery events', async () => {
  const { store, dir, file } = make();
  const d = await store.createProject({ requestId: 'rp', name: 'SettleCo', templateId: 'coding' });
  // Forge the persisted shape the OLD bug left behind: a cancelled job whose
  // packages still read running / ready / waiting-dependency — written through
  // the store's own mutate so it commits to disk like a real row.
  await (store as unknown as { mutate(fn: (d: MuxBotData) => void): Promise<void> }).mutate((data) => {
    data.jobs.push({
    id: 'jobstale00001', projectId: d.project.id, clientRequestId: 'x', state: 'cancelled', title: 'stale',
    route: [], dispatchPlan: { source: 'template', packets: packets({ research: [], quant: ['research'], proposal: ['quant'] }), relations: [] },
    workGraph: { version: 1, packages: {
      research: { state: 'completed', ownerOfficeId: 'o' },
      quant: { state: 'running', ownerOfficeId: 'o' },
      proposal: { state: 'waiting-dependency', ownerOfficeId: 'o' },
    }, reviews: {}, followUps: {}, escalations: [] },
    snapshot: { bots: {}, offices: {} }, createdAt: 't', updatedAt: 't', finishedAt: 't',
    activeInvocationId: null, pendingUser: null, error: { code: 'cancelled', message: 'shutdown' },
  } as unknown as MuxBotJob);
  });
  // A FRESH store instance over the same file = the real restart path.
  const store2 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), {});
  const loaded = await store2.load();
  const job = loaded.jobs.find((j) => j.id === 'jobstale00001')!;
  assert.equal(job.workGraph!.packages.quant.state, 'cancelled');
  assert.equal(job.workGraph!.packages.quant.settlement?.previousState, 'running');
  assert.equal(job.workGraph!.packages.quant.settlement?.causeCode, 'cancelled');
  assert.equal(job.workGraph!.packages.proposal.state, 'cancelled');
  assert.equal(job.workGraph!.packages.proposal.settlement?.causeCode, 'dependency-blocked');
  assert.equal(job.workGraph!.packages.proposal.settlement?.relatedTaskId, 'quant');
  assert.equal(job.workGraph!.packages.research.state, 'completed', 'already-terminal rows untouched');
  const recovered = loaded.events.filter((e) => e.payload.action === 'work-package-recovered' && e.jobId === 'jobstale00001');
  assert.equal(recovered.length, 2, 'one durable recovery event per reconciled package');
  // A SECOND load (fresh instance) reconciles nothing — idempotent.
  const store3 = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(file, { version: 1, data: MUXBOT_BLANK }), {});
  const loaded3 = await store3.load();
  const again = loaded3.events.filter((e) => e.payload.action === 'work-package-recovered' && e.jobId === 'jobstale00001');
  assert.equal(again.length, 2, 'no duplicate recovery writes across restarts');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
