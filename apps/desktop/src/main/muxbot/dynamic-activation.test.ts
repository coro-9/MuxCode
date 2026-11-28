import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWorkGraphTemplate, parseDispatchPlan } from './plan.js';
import { isStaleWorkGraph, MUXBOT_WORKGRAPH_VERSION, type MuxBotDispatchPlan, type MuxBotWorkGraphTemplate, type MuxBotWorkPacket } from '../../muxbot/contracts.js';
import { validatePlan } from '../../muxbot/office-layer.js';
import { decisionPackageIds } from '../../muxbot/decision-readiness.js';

const gate = { kind: 'decision', source: 'management', accept: ['PAPER_TRADE_REQUEST', 'TESTNET_TRADE_REQUEST'] } as const;
const packet = (taskId: string, fields: Partial<MuxBotWorkPacket> = {}): MuxBotWorkPacket => ({ taskId, title: taskId, instructions: 'preserve manager purpose', allowedOfficeIds: ['work'], preferredOfficeId: 'work', required: true, dependsOnTaskIds: [], completionCriteria: [], seatRole: 'analyst', ...fields });
const template = (): MuxBotWorkGraphTemplate => ({ version: MUXBOT_WORKGRAPH_VERSION, packets: [packet('research'), packet('proposal', { seatRole: 'executor', capability: 'execution', activation: gate, dependsOnTaskIds: ['research'], review: { required: true, reviewerOfficeId: 'review', reviewerRole: 'reviewer', maxCorrections: 1, instructions: 'exact independent review' } })], relations: [], synthesisInstructions: 'actual final result', decisionPrompt: 'ADJUDICATE' });
const plan = (...packets: MuxBotWorkPacket[]): MuxBotDispatchPlan => ({ source: 'manager', objective: 'test', acceptanceCriteria: [], packets });
const merge = (p: MuxBotDispatchPlan, t = template()) => applyWorkGraphTemplate(p, t, 'test');
const parse = (p: unknown) => parseDispatchPlan(JSON.stringify({ packets: [p] }), ['work', 'review'], 'test', [], true);

for (const required of [true, false]) for (const capability of [undefined, 'execution']) test(`added executor inherits structural floor without rewriting intent: required=${required}, capability=${capability}`, () => {
  const t1 = packet('t1', { seatRole: 'reviewer' });
  const t2 = packet('t2', { title: 'Policy feasibility and conditional PAPER order preparation', seatRole: 'executor', capability, required, dependsOnTaskIds: ['t1'] });
  const result = merge(plan(t1, t2));
  assert.equal(result.reason, null);
  const saved = result.plan!.packets.find(p => p.taskId === 't2')!;
  assert.equal(saved.required, required); assert.equal(saved.title, t2.title); assert.equal(saved.instructions, t2.instructions);
  assert.deepEqual(saved.dependsOnTaskIds, ['t1', 'research']);
  assert.deepEqual(saved.activation, gate); assert.deepEqual(saved.review, template().packets[1].review);
  assert.equal(isStaleWorkGraph({ version: MUXBOT_WORKGRAPH_VERSION, packets: result.plan!.packets }), false);
  assert.deepEqual(decisionPackageIds(result.plan, { decisionKey: 'management', requiresTaskIds: saved.dependsOnTaskIds }), ['research', 't1']);
});

test('parser preserves explicit activation and merge retains a narrower gate', () => {
  const explicit = { ...gate, accept: ['PAPER_TRADE_REQUEST'] };
  const parsed = parse(packet('extra', { seatRole: 'executor', activation: explicit }));
  assert.deepEqual(parsed.plan?.packets[0].activation, explicit);
  assert.deepEqual(merge(parsed.plan!).plan?.packets.find(p => p.taskId === 'extra')?.activation, explicit);
  assert.deepEqual(merge(plan(packet('proposal', { activation: explicit }))).plan?.packets.find(p => p.taskId === 'proposal')?.activation, explicit);
});

for (const activation of [null, false, {}, { ...gate, kind: 'text' }, { ...gate, source: 'executor' }, { ...gate, accept: [] }, { ...gate, accept: [''] }, { ...gate, accept: ['   '] }, { ...gate, accept: [1] }]) test(`explicit malformed activation is rejected: ${JSON.stringify(activation)}`, () => {
  assert.equal(parse({ ...packet('extra', { seatRole: 'executor' }), activation }).plan, null);
});

for (const taskId of ['extra', 'proposal']) test(`explicit widening is rejected for ${taskId}`, () => {
  const result = merge(plan(packet(taskId, { seatRole: 'executor', activation: { ...gate, accept: ['NO_TRADE'] } })));
  assert.equal(result.plan, null); assert.match(result.reason!, /conflicts/);
});

test('executor constraints cannot be inferred from a partly compatible office set or absent template', () => {
  assert.equal(merge(plan(packet('extra', { seatRole: 'executor', allowedOfficeIds: ['work', 'other'] }))).plan, null);
  assert.equal(merge(plan(packet('extra', { seatRole: 'executor' })), { ...template(), packets: [packet('research')] }).plan, null);
});

test('ambiguous workspace gates or reviews reject instead of unioning authority', () => {
  for (const fields of [{ activation: { ...gate, accept: ['NO_TRADE'] } }, { review: { ...template().packets[1].review!, reviewerOfficeId: 'other' } }]) {
    const t = template();
    const result = merge(plan(packet('extra', { seatRole: 'executor' })), { ...t, packets: [...t.packets, { ...t.packets[1], taskId: 'other-template', ...fields }] });
    assert.equal(result.plan, null); assert.match(result.reason!, /ambiguous/);
  }
});

test('explicit null/false or weakened independent review cannot erase executor review floor', () => {
  for (const review of [null, false, { required: false }, { required: true, reviewerOfficeId: 'review', reviewerRole: 'reviewer', maxCorrections: 2 }]) {
    const parsed = parse({ ...packet('extra', { seatRole: 'executor' }), review });
    assert.ok(parsed.plan);
    assert.equal(merge(parsed.plan!).plan, null);
  }
});

test('inherited dependency cycle rejects the whole plan and preserves required additions', () => {
  const t = template();
  assert.equal(merge(plan(packet('extra', { seatRole: 'executor' })), { ...t, packets: [{ ...t.packets[0], dependsOnTaskIds: ['extra'] }, t.packets[1]] }).plan, null);
});

test('generic admission rejects ungated execution and capability role confusion before eligibility', () => {
  for (const required of [false, true]) {
    assert.equal(validatePlan(plan(packet('extra', { seatRole: 'executor', required })), [], []).rejection?.code, 'ungated-execution');
    assert.equal(validatePlan(plan(packet('extra', { seatRole: 'analyst', capability: 'execution', required })), [], []).rejection?.code, 'capability-role-mismatch');
  }
});

test('same-decision conditional chains and descendants stay outside decision prerequisites', () => {
  const p = plan(packet('research'), packet('exec1', { seatRole: 'executor', activation: gate, dependsOnTaskIds: ['research'] }), packet('exec2', { seatRole: 'executor', activation: gate, dependsOnTaskIds: ['exec1'] }), packet('after', { dependsOnTaskIds: ['exec2'] }), packet('independent'));
  assert.deepEqual(decisionPackageIds(p, { decisionKey: 'management', requiresTaskIds: ['research', 'exec1', 'exec2', 'after'] }), ['independent', 'research']);
});

test('persisted current-version graph cannot spoof malformed decision gates', () => {
  for (const activation of [null, { kind: 'decision' }, { ...gate, source: 'executor' }, { ...gate, accept: [] }]) assert.equal(isStaleWorkGraph({ version: MUXBOT_WORKGRAPH_VERSION, packets: [{ seatRole: 'executor', activation }] }), true);
});
