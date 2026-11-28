// MuxBot route compiler unit tests (P4 contract §19): deterministic finite
// routes, capacity/fanout bounds, honest empty-seat bypass, choice steps.

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRoute, resolveOfficeTail, resolveDispatchTail } from './route.js';
import type {
  MuxBotAssignment,
  MuxBotOffice,
  MuxBotProject,
  MuxBotTaskRequest,
} from '../../muxbot/contracts.js';

let n = 0;
const id = () => `x${(++n).toString(36)}`;

function office(type: 'management' | 'work', name: string, parent: string | null = null): MuxBotOffice {
  return {
    id: id(), projectId: 'p', revision: 1, type, name, description: `${name} desc`,
    workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: parent, slots: {}, enabled: true,
  };
}
function bot(officeId: string, slotKey: string, roleId: string, engineKind: 'provider' | 'local' | 'coordinator' = 'provider'): MuxBotAssignment {
  return {
    id: id(), projectId: 'p', officeId, slotKey: slotKey as MuxBotAssignment['slotKey'], revision: 1,
    name: `${roleId}-${slotKey}`, enabled: true, engineKind,
    providerId: engineKind === 'provider' ? 'copilot' : null, connectionId: null, accountId: null,
    modelId: 'm', providerLabel: 'GitHub', modelLabel: 'M', roleId, specialization: null,
    instructions: '', workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [],
  };
}

const project: MuxBotProject = {
  id: 'p', schemaVersion: 1, revision: 1, name: 'P', templateId: 'coding',
  workspaceRef: null, connectorRefs: [], officeIds: [], enabledToolIds: [], camera: { x: 0, y: 0, scale: 1 },
  createdAt: '', updatedAt: '',
};

function req(patch: Partial<MuxBotTaskRequest>): MuxBotTaskRequest {
  return { projectId: 'p', clientRequestId: 'c', objective: 'do the thing', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [], ...patch };
}

test('direct bot task is a single invoke step', () => {
  const w = office('work', 'Dev');
  const worker = bot(w.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [w], bots: [worker] }, req({ targetMode: 'bot', targetBotId: worker.id }));
  assert.ok(r.ok);
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].kind, 'invoke');
  assert.equal(r.steps[0].botId, worker.id);
});

test('direct task to a coordinator seat fails honestly', () => {
  const m = office('management', 'Mgmt');
  const c = bot(m.id, 'coordinator', 'coordinator', 'coordinator');
  const r = compileRoute({ project, offices: [m], bots: [c] }, req({ targetMode: 'bot', targetBotId: c.id }));
  assert.ok(!r.ok);
  assert.equal(r.error?.code, 'no-executor');
});

test('direct bot task refuses a stopped office with a structured route error', () => {
  const w = { ...office('work', 'Paused'), enabled: false };
  const worker = bot(w.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [w], bots: [worker] }, req({ targetMode: 'bot', targetBotId: worker.id }));
  assert.ok(!r.ok);
  assert.equal(r.error?.code, 'no-executor');
  assert.match(r.error?.message ?? '', /office is missing or stopped/i);
  assert.deepEqual(r.steps, []);
});

test('direct bot task refuses a missing office with a structured route error', () => {
  const worker = bot('missing-office', 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [], bots: [worker] }, req({ targetMode: 'bot', targetBotId: worker.id }));
  assert.ok(!r.ok);
  assert.equal(r.error?.code, 'no-executor');
  assert.match(r.error?.message ?? '', /office is missing or stopped/i);
  assert.deepEqual(r.steps, []);
});

test('single work office resolves without a choice; full pipeline emitted', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'Dev', m.id);
  const manager = bot(m.id, 'manager', 'manager');
  const advisor = bot(m.id, 'meeting-1', 'advisor');
  const sup = bot(w.id, 'supervisor', 'supervisor');
  const w1 = bot(w.id, 'worker-1', 'worker');
  const input = { project, offices: [m, w], bots: [manager, advisor, sup, w1] };
  const r = compileRoute(input, req({ advisorIds: [advisor.id], targetOfficeId: w.id }));
  assert.ok(r.ok, r.error?.message);
  const stages = r.steps.map((s) => `${s.kind}:${s.stage}`);
  assert.deepEqual(stages, [
    'invoke:advise', 'invoke:plan', 'relay:handoff',
    'invoke:brief', 'relay:handoff', 'invoke:execute', 'relay:result',
    'invoke:aggregate', 'relay:return', 'invoke:summarize',
  ]);
});

test('empty Management office is bypassed — objective goes straight to the office', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'Dev', m.id);
  const w1 = bot(w.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [m, w], bots: [w1] }, req({ targetOfficeId: w.id }));
  assert.ok(r.ok);
  const stages = r.steps.map((s) => s.stage);
  // Explicit relays: management bypass note, no-supervisor substitution,
  // worker result return, and the no-manager final relay — never silent.
  assert.deepEqual(stages, ['handoff', 'handoff', 'execute', 'result', 'return']);
  assert.match(r.steps[1]?.note ?? '', /supervisor/i);
  assert.ok(r.steps.every((s) => s.role !== 'manager' && s.role !== 'advisor'));
});

test('Studio SOP visits EVERY enabled work office sequentially, one final summary', () => {
  const m = office('management', 'Mgmt');
  const w1 = office('work', 'A', m.id);
  const w2 = office('work', 'B', m.id);
  const mgr = bot(m.id, 'manager', 'manager');
  const supA = bot(w1.id, 'supervisor', 'supervisor');
  const wa = bot(w1.id, 'worker-1', 'worker');
  const wb = bot(w2.id, 'worker-1', 'worker');
  const input = { project, offices: [m, w1, w2], bots: [mgr, supA, wa, wb] };
  const r = compileRoute(input, req({}));
  assert.ok(r.ok, r.error?.message);
  assert.ok(!r.tailPending);
  // Both offices appear in declaration order; B has no supervisor → honest
  // substitution relay before its worker.
  const officeSequence = r.steps.filter((s) => s.kind === 'invoke').map((s) => `${s.stage}@${s.officeId}`);
  assert.deepEqual(officeSequence, [
    `plan@${m.id}`,
    `brief@${w1.id}`, `execute@${w1.id}`, `aggregate@${w1.id}`,
    `execute@${w2.id}`,
    `summarize@${m.id}`,
  ]);
  const sub = r.steps.filter((s) => s.officeId === w2.id && s.kind === 'relay');
  assert.match(sub[0]?.note ?? '', /supervisor/i);
  // Exactly one manager summary, after all offices.
  const summaries = r.steps.filter((s) => s.stage === 'summarize');
  assert.equal(summaries.length, 1);
  assert.ok(r.steps.indexOf(summaries[0]) > r.steps.findIndex((s) => s.officeId === w2.id && s.kind === 'invoke'));
  // No model-driven routing step in the Studio SOP.
  assert.ok(!r.steps.some((s) => s.kind === 'jev-choice' || s.choiceKey));
  // resolveOfficeTail remains for routes persisted before the SOP.
  const tail = resolveOfficeTail(input, req({}), w1.id);
  assert.ok(tail !== null);
  assert.ok(tail.some((s) => s.kind === 'invoke' && s.stage === 'execute'));
});

test('coordinator dispatch: no packets before the Manager plan — anchor marks materialization point', () => {
  const m = office('management', 'Mgmt');
  const w1 = office('work', 'Impl', m.id);
  const w2 = office('work', 'Verif', m.id);
  const mgr = bot(m.id, 'manager', 'manager');
  const adv = bot(m.id, 'meeting-1', 'advisor');
  const relay = bot(m.id, 'coordinator', 'coordinator', 'coordinator');
  const wa = bot(w1.id, 'worker-1', 'worker');
  const wb = bot(w2.id, 'worker-1', 'worker');
  const link = { id: 'l1', projectId: 'p', fromOfficeId: w1.id, toOfficeId: w2.id, kind: 'handoff' as const, enabled: true, createdAt: 't' };
  const r = compileRoute({ project, offices: [m, w1, w2], bots: [mgr, adv, relay, wa, wb], links: [link] }, req({}));
  assert.ok(r.ok, r.error?.message);
  assert.equal(r.tailPending, true);
  const stages = r.steps.map((s) => `${s.kind}:${s.stage}`);
  // F03: advise → plan → dispatch anchor relay → return → summarize. NO
  // jev-choice steps exist at compile — the Manager's plan authors them.
  assert.deepEqual(stages, [
    'invoke:advise', 'invoke:plan', 'relay:handoff',
    'relay:return', 'invoke:summarize',
  ]);
  assert.ok(!r.steps.some((s) => s.kind === 'jev-choice'), 'packets cannot exist before the Manager plan');
  const anchor = r.steps.find((s) => s.dispatchAnchor === true);
  assert.ok(anchor, 'dispatch anchor relay marks the materialization point');
  assert.equal(anchor.officeId, m.id);
  // No static office tails — they compile at resolve time.
  assert.ok(!r.steps.some((s) => s.stage === 'execute'));
});

test('coordinator seat with more offices than the Jev budget uses the static SOP', () => {
  const m = office('management', 'Mgmt');
  const ws = [office('work', 'A', m.id), office('work', 'B', m.id), office('work', 'C', m.id)];
  const mgr = bot(m.id, 'manager', 'manager');
  const relay = bot(m.id, 'coordinator', 'coordinator', 'coordinator');
  const workers = ws.map((w) => bot(w.id, 'worker-1', 'worker'));
  const r = compileRoute({ project, offices: [m, ...ws], bots: [mgr, relay, ...workers] }, req({}));
  assert.ok(r.ok, r.error?.message);
  assert.ok(!r.steps.some((s) => s.kind === 'jev-choice'));
  assert.equal(r.steps.filter((s) => s.stage === 'execute').length, 3);
});

test('resolveDispatchTail compiles the office tail without the management return', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'Dev', m.id);
  const sup = bot(w.id, 'supervisor', 'supervisor');
  const wk = bot(w.id, 'worker-1', 'worker');
  const input = { project, offices: [m, w], bots: [sup, wk] };
  const tail = resolveDispatchTail(input, req({}), w.id, 2000);
  assert.ok(tail.ok);
  const stages = tail.steps.map((s) => s.stage);
  assert.deepEqual(stages, ['brief', 'handoff', 'execute', 'result', 'aggregate']);
  assert.ok(!tail.steps.some((s) => s.stage === 'summarize'));
  const missing = resolveDispatchTail(input, req({}), 'nope', 2000);
  assert.ok(!missing.ok && missing.reason === 'no-staff');
});

test('resolveDispatchTail fails closed on untyped multi-role offices and never infers executor', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'QE', m.id);
  const analyst: MuxBotAssignment = { ...bot(w.id, 'worker-1', 'worker'), seatRole: 'analyst' };
  const executor: MuxBotAssignment = { ...bot(w.id, 'worker-2', 'worker'), seatRole: 'executor' };
  const input = { project, offices: [m, w], bots: [analyst, executor] };
  // The real-run defect: an untyped packet must NOT fan out across both seats.
  const amb = resolveDispatchTail(input, req({}), w.id, 2000, null);
  assert.deepEqual(amb, { ok: false, reason: 'role-ambiguous', roles: ['analyst', 'executor'] });
  const typed = resolveDispatchTail(input, req({}), w.id, 2000, 'analyst');
  assert.ok(typed.ok);
  assert.equal(typed.role, 'analyst');
  assert.ok(typed.steps.every((s) => s.seatRole === 'analyst'), 'every spliced step carries the resolved role');
  const exec = resolveDispatchTail(input, req({}), w.id, 2000, 'executor');
  assert.ok(exec.ok && exec.role === 'executor');
  // Exactly one safe role → deterministic inference, recorded as inferred.
  const inf = resolveDispatchTail({ project, offices: [m, w], bots: [analyst] }, req({}), w.id, 2000, null);
  assert.ok(inf.ok && inf.role === 'analyst' && inf.inferred === true);
  // The executor seat is never inferred, even when it is the only seat.
  const execOnly = resolveDispatchTail({ project, offices: [m, w], bots: [executor] }, req({}), w.id, 2000, null);
  assert.deepEqual(execOnly, { ok: false, reason: 'role-required' });
});

test('Studio run requires at least one enabled work office', () => {
  const m = office('management', 'Mgmt');
  const mgr = bot(m.id, 'manager', 'manager');
  const r = compileRoute({ project, offices: [m], bots: [mgr] }, req({}));
  assert.ok(!r.ok);
  assert.equal(r.error?.code, 'no-target');
});

test('disabled work office is skipped honestly in the Studio run', () => {
  const m = office('management', 'Mgmt');
  const w1 = office('work', 'A', m.id);
  const w2 = { ...office('work', 'B', m.id), enabled: false };
  const mgr = bot(m.id, 'manager', 'manager');
  const wa = bot(w1.id, 'worker-1', 'worker');
  const wb = bot(w2.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [m, w1, w2], bots: [mgr, wa, wb] }, req({}));
  assert.ok(r.ok, r.error?.message);
  assert.ok(!r.steps.some((s) => s.officeId === w2.id));
  assert.ok(r.steps.some((s) => s.botId === wa.id));
});

test('enabled office with zero workers is bypassed with a staffing note', () => {
  const m = office('management', 'Mgmt');
  const w1 = office('work', 'A', m.id);
  const w2 = office('work', 'Empty', m.id);
  const mgr = bot(m.id, 'manager', 'manager');
  const wa = bot(w1.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [m, w1, w2], bots: [mgr, wa] }, req({}));
  assert.ok(r.ok, r.error?.message);
  const staffing = r.steps.find((s) => s.stage === 'staffing');
  assert.ok(staffing);
  assert.equal(staffing.officeId, w2.id);
  assert.match(staffing.note ?? '', /staffing/i);
});

test('Direct Office with no selection runs ALL enabled workers in slot order', () => {
  const w = office('work', 'Dev');
  const a = bot(w.id, 'worker-1', 'worker');
  const b = bot(w.id, 'worker-2', 'worker');
  const r = compileRoute({ project, offices: [w], bots: [a, b] }, req({ targetMode: 'office', targetOfficeId: w.id }));
  assert.ok(r.ok);
  const workers = r.steps.filter((s) => s.stage === 'execute');
  assert.deepEqual(workers.map((s) => s.botId), [a.id, b.id]);
  assert.ok(!r.steps.some((s) => s.choiceKey));
});

test('explicit worker selection runs them in fixed order', () => {
  const w = office('work', 'Dev');
  const a = bot(w.id, 'worker-2', 'worker');
  const b = bot(w.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [w], bots: [a, b] }, req({ targetMode: 'office', targetOfficeId: w.id, selectedWorkerIds: [a.id, b.id] }));
  assert.ok(r.ok);
  const workers = r.steps.filter((s) => s.stage === 'execute');
  assert.deepEqual(workers.map((s) => s.botId), [a.id, b.id]);
});

test('office task with zero workers fails honestly', () => {
  const w = office('work', 'Dev');
  const r = compileRoute({ project, offices: [w], bots: [] }, req({ targetMode: 'office', targetOfficeId: w.id }));
  assert.ok(!r.ok);
  assert.equal(r.error?.code, 'no-executor');
});

test('invocation budget enforced', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'Dev', m.id);
  const bots: MuxBotAssignment[] = [];
  for (let i = 1; i <= 5; i++) bots.push(bot(m.id, `meeting-${i}`, 'advisor'));
  const workers: MuxBotAssignment[] = [];
  for (let i = 1; i <= 6; i++) workers.push(bot(w.id, `worker-${i}`, 'worker'));
  const sup = bot(w.id, 'supervisor', 'supervisor');
  const mgr = bot(m.id, 'manager', 'manager');
  const r = compileRoute({ project, offices: [m, w], bots: [...bots, ...workers, sup, mgr] }, req({ targetOfficeId: w.id, advisorIds: bots.map((b) => b.id), selectedWorkerIds: workers.map((b) => b.id) }));
  // 5 advisors + manager + supervisor + 6 workers + aggregate + summary = 15 ≤ 20
  assert.ok(r.ok, r.error?.message);
  assert.equal(r.steps.filter((s) => s.kind === 'invoke').length, 15);
});

test('disabled seats are bypassed', () => {
  const m = office('management', 'Mgmt');
  const w = office('work', 'Dev', m.id);
  const manager = bot(m.id, 'manager', 'manager');
  const disabled = { ...bot(m.id, 'meeting-1', 'advisor'), enabled: false };
  const w1 = bot(w.id, 'worker-1', 'worker');
  const r = compileRoute({ project, offices: [m, w], bots: [manager, disabled, w1] }, req({ targetOfficeId: w.id, advisorIds: [disabled.id] }));
  assert.ok(r.ok);
  assert.ok(!r.steps.some((s) => s.botId === disabled.id));
});
