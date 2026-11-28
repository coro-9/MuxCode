// Remediation 8: the template's Research + Quant review fence is structural.
// The real Runner/Store materializes the graph; all turns below are local fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import { applyWorkGraphTemplate } from './plan.js';
import { packageReadiness, synthesisReadiness, type PackageFacts } from '../../muxbot/office-layer.js';
import { tradingWorkGraph, upgradeTradingReviewGraph } from '../trading/workflow.js';
import type { MuxBotDispatchPlan, MuxBotJob } from '../../muxbot/contracts.js';

const graph = () => tradingWorkGraph({ researchRisk: 'R', quantExecution: 'Q' });
const fact = (execution: PackageFacts['execution']): PackageFacts => ({ execution, dispatched: execution !== 'none', review: null });

test('Research only and Quant only cannot start Independent Risk Review; both mature may start', () => {
  const plan = applyWorkGraphTemplate(null, graph(), 'review').plan!;
  assert.deepEqual(plan.packets.find(p => p.taskId === 'risk')!.dependsOnTaskIds, ['research', 'quant']);
  for (const completed of ['research', 'quant']) {
    const ready = packageReadiness(plan, { [completed]: fact('completed') });
    assert.equal(ready.risk.state, 'waiting-dependency', `${completed} alone must never release risk`);
  }
  const ready = packageReadiness(plan, { research: fact('completed'), quant: fact('completed') });
  assert.equal(ready.risk.state, 'ready');
});

test('Manager synthesis requires the terminal reviewer result, including a declined executor branch', () => {
  const plan = applyWorkGraphTemplate(null, graph(), 'review').plan!;
  const mature = { research: fact('completed'), quant: fact('completed'), challenge: fact('completed'), proposal: { ...fact('none'), decisionDeclined: true } };
  for (const execution of ['none', 'running', 'failed'] as const) {
    const readiness = packageReadiness(plan, { ...mature, risk: fact(execution) });
    const result = synthesisReadiness(plan, readiness);
    assert.equal(result.eligible, false);
    assert.ok(result.blockers.some(b => b.taskId === 'risk'));
  }
  assert.equal(synthesisReadiness(plan, packageReadiness(plan, { ...mature, risk: fact('completed') })).eligible, true);
  const proposal = plan.packets.find(p => p.taskId === 'proposal')!;
  assert.deepEqual(proposal.activation?.accept, ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST']);
  assert.equal(proposal.review?.required, true, 'exact-intent review remains after the decision gate');
});

test('the observed Manager-added t2 reviewer cannot weaken the template dependency floor', () => {
  const g = graph();
  const manager: MuxBotDispatchPlan = {
    source: 'manager', objective: 'observed failure shape', acceptanceCriteria: [], packets: [
      { ...g.packets.find(p => p.taskId === 'quant')!, taskId: 't1', dependsOnTaskIds: [] },
      { ...g.packets.find(p => p.taskId === 'risk')!, taskId: 't2', dependsOnTaskIds: ['t1'] },
    ],
  };
  const plan = applyWorkGraphTemplate(manager, g, 'observed failure shape').plan!;
  assert.deepEqual(plan.packets.find(p => p.taskId === 't2')!.dependsOnTaskIds, ['t1', 'research', 'quant']);
  assert.equal(packageReadiness(plan, { t1: fact('completed') }).t2.state, 'waiting-dependency');
  // The rule is generic and only applies where the template declared review.
  const unguarded = applyWorkGraphTemplate(manager, { ...g, packets: g.packets.filter(p => p.taskId !== 'risk').map(p => p.taskId === 'proposal' ? { ...p, dependsOnTaskIds: ['quant', 'challenge'] } : p) }, 'generic').plan!;
  assert.deepEqual(unguarded.packets.find(p => p.taskId === 't2')!.dependsOnTaskIds, ['t1']);
});

test('current graph review backfill is additive, custom-work preserving and idempotent', () => {
  const current = graph();
  const old = { ...current, synthesisInstructions: 'User-custom journal', packets: current.packets.filter(p => p.taskId !== 'risk').map(p => p.taskId === 'proposal' ? { ...p, dependsOnTaskIds: ['quant', 'challenge'], instructions: 'User-custom proposal' } : p) };
  const upgraded = upgradeTradingReviewGraph(old)!;
  assert.ok(upgraded);
  assert.equal(upgraded.synthesisInstructions, old.synthesisInstructions);
  assert.equal(upgraded.packets.find(p => p.taskId === 'proposal')!.instructions, 'User-custom proposal');
  assert.deepEqual(upgraded.relations, old.relations);
  assert.deepEqual(upgraded.capabilities, old.capabilities);
  assert.deepEqual(upgraded.packets.find(p => p.taskId === 'risk')!.dependsOnTaskIds, ['research', 'quant']);
  assert.equal(upgradeTradingReviewGraph(upgraded), null);
  assert.equal(old.packets.some(p => p.taskId === 'risk'), false, 'historical references are not mutated');
});

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function settled(store: MuxBotStore, projectId: string, jobId: string): Promise<MuxBotJob> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (terminal.has(job.state)) { await new Promise(resolve => setTimeout(resolve, 60)); return (await store.getJob(projectId, jobId)).job; }
    assert.ok(Date.now() < deadline, `Runner did not settle: ${job.state}`);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

for (const failReview of [false, true]) test(`production Runner reviewer fence: ${failReview ? 'review failure blocks Manager' : 'mature review releases Manager; NO_TRADE keeps executor dormant'}`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rem8-review-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'muxbot.json'), { version: 1, data: MUXBOT_BLANK });
  let id = 0;
  const store = new MuxBotStore(inner, { id: () => `review${++id}` });
  const detail = await store.createProject({ requestId: 'seed', name: 'Offline reviewer qualification', templateId: 'trading' });
  const data = (store as unknown as { data: MuxBotData }).data;
  for (const bot of data.bots) { bot.enabled = true; if (bot.engineKind !== 'coordinator') bot.engineKind = 'local'; }
  const calls: InvokeRequest[] = [];
  let managers = 0, reviewerObservedMature = false;
  const invoker = {
    async preflight() {}, async cancel() {}, async decide() {},
    async invoke(req: InvokeRequest) {
      calls.push(req);
      let text = `mature:${req.bot.seatRole}`;
      if (req.bot.seatRole === 'manager') text = ++managers === 1 ? '' : '{"verdict":"NO_TRADE","reason":"Offline deterministic review","intent":null}';
      if (req.bot.seatRole === 'reviewer') {
        const job = (await store.rawData()).jobs.find(j => j.projectId === detail.project.id)!;
        assert.equal(job.workGraph?.packages.research.state, 'completed');
        assert.equal(job.workGraph?.packages.quant.state, 'completed');
        assert.ok(req.prompt.includes('mature:researcher') && req.prompt.includes('mature:analyst'), 'review receives both mature input packets');
        reviewerObservedMature = true;
        if (failReview) throw Error('offline-review-failed');
        text = '{"verdict":"PASS","reasons":["Mature inputs reviewed"],"intent":null}';
      }
      return { text, stopped: false, providerSessionId: null, providerRunId: null };
    },
  };
  const runner = new MuxBotRunner({ store, invoker: invoker as unknown as BotInvoker, coordinator: null, workspace: { projectPathFor: async () => { throw Error('No workspace'); } }, emit: () => {}, automationInterlock: () => {}, id: () => `run${++id}` });
  try {
    const started = await runner.start({ projectId: detail.project.id, clientRequestId: 'offline', objective: 'Offline review gate', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    const done = await settled(store, detail.project.id, started.id);
    assert.equal(reviewerObservedMature, true);
    assert.equal(calls.filter(c => c.bot.seatRole === 'executor').length, 0);
    if (failReview) {
      assert.equal(done.state, 'failed');
      assert.equal(managers, 1, 'only the planning Manager invocation occurs');
      assert.equal(done.workGraph?.decisions?.management, undefined);
      assert.equal(done.route.some(s => s.stage === 'summarize' && s.status === 'completed'), false);
    } else {
      assert.equal(done.state, 'completed', JSON.stringify(done.error));
      assert.equal(done.workGraph?.packages.risk.state, 'completed');
      assert.equal(done.workGraph?.decisions?.management.value, 'NO_TRADE');
      assert.equal(done.route.some(s => s.stage === 'summarize' && s.status === 'completed'), true);
      const reviewAt = calls.findIndex(c => c.bot.seatRole === 'reviewer');
      assert.ok(calls.findIndex((c, index) => index > 0 && c.bot.seatRole === 'manager') > reviewAt);
    }
  } finally { await runner.shutdown(); rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 }); }
});
