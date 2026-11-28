import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { isStaleWorkGraph } from '../../muxbot/contracts.js';
import { parseDispatchPlan, applyWorkGraphTemplate } from './plan.js';
import { loadSyntheticTradingStore, syntheticTradingData, syntheticGenericCapabilityData, syntheticPlanPayload, SYNTHETIC_PROJECT_ID } from './synthetic-trading-fixture.js';
import { quantResultSchema } from '../trading/result-contract.js';
import { parseCapabilityRequest } from '../../muxbot/office-layer.js';

test('synthetic persisted source is deterministic, independent and includes both provider seat families', async () => {
  const a = await syntheticTradingData(), b = await syntheticTradingData();
  assert.deepEqual(a, b);
  assert.equal(a.projects[0]!.id, SYNTHETIC_PROJECT_ID);
  assert.equal(isStaleWorkGraph(a.projects[0]!.workGraph), false);
  assert.equal(a.jobs.length, 2);
  assert.ok(a.bots.some(b => b.providerId === 'muse' && b.tradingRole === 'research'));
  assert.ok(a.bots.some(b => b.providerId === 'muse' && b.tradingRole === 'risk'));
  assert.ok(a.bots.some(b => b.providerId === 'codex' && b.tradingRole === 'quant'));
  a.projects[0]!.name = 'mutated test copy';
  assert.notEqual(a.projects[0]!.name, b.projects[0]!.name);
});

test('retained synthetic plan exercises manager-template merge and fails when missing', async () => {
  const data = await syntheticTradingData(), p = data.projects[0]!;
  const plan = parseDispatchPlan(syntheticPlanPayload(data), data.offices.map(o => o.id), 'fixture', data.offices.filter(o => o.type === 'management').map(o => o.id));
  assert.ok(plan.plan, plan.reason ?? 'plan');
  const merged = applyWorkGraphTemplate(plan.plan, p.workGraph, 'fixture');
  assert.equal(merged.plan?.source, 'manager+template');
  assert.deepEqual(merged.plan?.packets.map(p => p.taskId), ['research', 'quant', 'challenge', 'risk', 'proposal']);
  assert.deepEqual(merged.plan?.packets.find(p => p.taskId === 'proposal')?.activation?.accept, ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST']);
  data.invocations = [];
  assert.throws(() => syntheticPlanPayload(data), /plan missing/);
});

test('fresh synthetic file causes ten production recoveries exactly once and preserves routes/plans', async () => {
  const f = await loadSyntheticTradingStore();
  try {
    assert.deepEqual(JSON.parse(readFileSync(f.file, 'utf8')).data, f.sourceData);
    const first = await f.store.load();
    const second = await new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(f.file, { version: 1, data: MUXBOT_BLANK }), {}).load();
    assert.equal(first.events.filter(e => e.payload.action === 'work-package-recovered').length, 10);
    assert.deepEqual(first, second);
    for (const before of f.sourceData.jobs) {
      const after = second.jobs.find(j => j.id === before.id)!;
      assert.deepEqual(after.route, before.route);
      assert.deepEqual(after.dispatchPlan, before.dispatchPlan);
      const expected = before.state === 'completed' ? 'skipped' : 'cancelled';
      assert.ok(Object.values(after.workGraph!.packages).every(p => p.state === expected && p.settlement?.previousState === 'running'));
    }
    assert.equal(JSON.parse(readFileSync(f.normalChatFile, 'utf8')).conversations[0].id, 'fixture-chat');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('synthetic generic marker seats are created without Trading authority and retain coherent history', async () => {
  const data = await syntheticGenericCapabilityData();
  assert.equal(data.projects[0]!.templateId, 'blank');
  assert.ok(data.offices.every(o => o.workflowProfile !== 'trading'));
  assert.ok(data.bots.every(b => b.tradingRole === undefined));
  assert.ok(data.bots.some(b => b.seatRole === 'analyst'));
  for (const inv of data.invocations) {
    const job = data.jobs.find(j => j.id === inv.jobId)!;
    assert.ok(job);
    assert.ok(job.route.some(s => s.invocationId === inv.id && s.stepId === inv.stepId));
    assert.ok(job.snapshot.bots[inv.botId]);
  }
  assert.ok(syntheticPlanPayload(data));
});

test('synthetic generic marker parses but the same extra field stays forbidden in typed Quant', () => {
  const marker = { capabilityId: 'public-research', purpose: 'Synthetic lookup', args: { symbol: 'BTCUSDT' } };
  const payload = { analysis: 'Synthetic request', intent: null, mux_capability_request: marker };
  assert.equal(parseCapabilityRequest(JSON.stringify(payload))?.capabilityId, 'public-research');
  assert.equal(quantResultSchema.safeParse(payload).success, false);
  assert.equal(quantResultSchema.safeParse({ analysis: payload.analysis, intent: null }).success, true);
});
