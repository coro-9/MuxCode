import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MuxBotActivityEvent, MuxBotAssignment, MuxBotDetail, MuxBotInvocation, MuxBotJob, MuxBotOffice, MuxUsageRecord } from '../../muxbot/contracts.js';
import { filterMissionEvents, missionCaption, missionEvents, missionGraphLayout, projectMissionControl } from './mission-control-projection.js';
import { MissionDashboard } from './mission-control.js';

const T = Date.parse('2026-10-01T12:00:00Z');
const at = (s: number) => new Date(T + s * 1000).toISOString();
const bot = (id: string, officeId: string): MuxBotAssignment => ({ id, projectId: 'p', officeId, slotKey: 'worker-1', revision: 1, name: id === 'a' ? 'Astra' : 'Luna', enabled: true, engineKind: 'provider', providerId: 'codex', modelId: 'recorded-model', providerLabel: 'Codex', modelLabel: 'Recorded model', connectionId: 'c', accountId: null, roleId: 'worker', specialization: null, instructions: '', workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [] });
const office = (id: string): MuxBotOffice => ({ id, projectId: 'p', revision: 1, type: id === 'o1' ? 'management' : 'work', name: id === 'o1' ? 'Management' : 'Development', description: '', workflowProfile: 'coding', position: { x: 0, y: 0 }, parentManagementOfficeId: id === 'o2' ? 'o1' : null, slots: {}, enabled: true });
const a = bot('a', 'o1'), b = bot('b', 'o2'), o1 = office('o1'), o2 = office('o2');
function event(seq: number, kind: MuxBotActivityEvent['kind'], action: string, botId: string | null = null, stepId: string | null = null, payload: Record<string, unknown> = {}): MuxBotActivityEvent {
  return { eventId: `event-${seq}`, projectId: 'p', jobId: 'j', botId, stepId, seq, at: at(seq), kind, payload: { action, ...payload }, evidenceClass: 'runtime' };
}
const events = [event(0, 'job', 'created'), event(1, 'invocation', 'started', 'a', 's1'), event(2, 'approval', 'requested', 'a', 's1', { title: 'Write implementation', approvalId: 'approve-a' }), event(3, 'tool', 'read', 'a', 's1'), event(4, 'output', 'result', 'a', 's1'), event(5, 'handoff', 'relay', null, 'relay', { fromOfficeId: 'o1', toOfficeId: 'o2', stage: 'review' }), event(6, 'invocation', 'started', 'b', 's2'), event(7, 'error', 'diagnostic', 'b', 's2'), event(8, 'error', 'invocation-failed', 'b', 's2', { code: 'transport' }), event(9, 'job', 'failed')];
const job: MuxBotJob = { id: 'j', projectId: 'p', projectRevision: 1, routeRevision: 1, clientRequestId: 'r', objective: 'Implement and review', instructionArtifactId: null, targetMode: 'team', targetOfficeId: null, targetBotId: null, ownerOfficeId: 'o1', ownerBotId: 'a', selectedWorkerIds: [], advisorIds: [], snapshot: { bots: { a, b }, offices: { o1, o2 } }, route: [
  { stepId: 's1', kind: 'invoke', stage: 'implement', botId: 'a', officeId: 'o1', role: 'worker', status: 'completed', invocationId: 'i1' },
  { stepId: 'relay', kind: 'relay', stage: 'review', botId: null, officeId: 'o1', fromOfficeId: 'o1', toOfficeId: 'o2', role: 'relay', status: 'completed', invocationId: null },
  { stepId: 's2', kind: 'invoke', stage: 'review', botId: 'b', officeId: 'o2', role: 'worker', status: 'failed', invocationId: 'i2' },
], state: 'failed', createdAt: at(0), updatedAt: at(9), finishedAt: at(9), activeInvocationId: null, nextStepIndex: 3, results: { s1: { summary: 'future result', limitations: null } }, pendingUser: null, interruptionReason: null, error: { code: 'transport', message: 'failed' }, budget: { maxInvocations: 10, maxJev: 0 }, usage: { invocations: 2, jevDecisions: 0, providerRuns: ['run'] } };
const invocation = (id: string, botId: string, stepId: string): MuxBotInvocation => ({ id, jobId: 'j', botId, stepId, stage: 'execute', engineKind: 'provider', status: botId === 'a' ? 'completed' : 'failed', startedAt: at(1), finishedAt: at(4), providerId: 'codex', providerSessionId: 'future-session', providerRunId: 'future-run', resultText: 'future result', failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null });
const invocations = [invocation('i1', 'a', 's1'), invocation('i2', 'b', 's2')];
const detail = { project: { id: 'p' }, bots: [{ ...a, name: 'Renamed', modelId: 'NEW_MODEL', enabled: false }, b], offices: [o1, o2], jobs: [job], invocations, events, artifacts: [], links: [{ id: 'fake-link', fromOfficeId: 'o2', toOfficeId: 'o1' }] } as unknown as MuxBotDetail;
const usage: MuxUsageRecord[] = [{ id: 'u1', dedupeKey: 'inv:i1', timestamp: at(4), projectId: 'p', jobId: 'j', stepId: 's1', invocationId: 'i1', botId: 'a', officeId: 'o1', providerId: 'codex', modelId: 'reported-model', service: 'model', source: 'runtime-reported', confidence: 'exact', inputTokens: 20, cacheReadTokens: 10, outputTokens: 5, totalTokens: 25, latencyMs: 3000 }];
const project = (cursor?: number) => projectMissionControl({ detail, job, invocations, events, usage, ...(cursor !== undefined ? { cursor } : {}) });
const render = (cursor: number, selectedEventId: string | null = null) => renderToStaticMarkup(<MissionDashboard projection={project(cursor)} filter="all" botId={null} officeId={null} selectedEventId={selectedEventId} onFilter={() => {}} onBot={() => {}} onOffice={() => {}} onEvent={() => {}} onReplay={() => {}} />);

test('MC: event one has no future invocations, failures, handoffs, usage or result', () => {
  const p = project(0);
  assert.equal(p.job?.state, 'queued'); assert.equal(p.summary.turns, 0); assert.equal(p.summary.failed, 0); assert.equal(p.edges.length, 0); assert.equal(p.totals.total, null); assert.equal(p.frame.invocations.length, 0); assert.equal(p.elapsedMs, 0);
  assert.equal(p.cards.length, 2); assert.ok(p.cards.every(c => c.state === 'standby'));
  assert.ok(!render(0).includes('future result'));
});
test('MC: working, approval, receipt resume, success and failure follow exact event index', () => {
  assert.equal(projectMissionControl({ detail, job, invocations, events: [events[0], event(1, 'job', 'started')], usage: [], cursor: 1 }).job?.state, 'running');
  assert.equal(project(1).cards[0].state, 'working'); assert.equal(project(1).summary.turns, 1);
  assert.equal(project(2).cards[0].attention, true); assert.equal(project(2).job?.state, 'waiting-approval');
  assert.equal(project(3).cards[0].attention, false); assert.equal(project(3).cards[0].state, 'working');
  assert.equal(project(4).signals.get('a')?.kind, 'success');
  assert.equal(project(7).summary.failed, 0); assert.equal(project(7).cards[1].state, 'working');
  assert.equal(project(8).summary.failed, 1); assert.equal(project(8).cards[1].state, 'error');
  assert.equal(project(9).job?.state, 'failed');
});
test('MC: immutable identity and provenance survive live rename, stop and model switch', () => {
  const p = project(1); assert.equal(p.cards[0].bot.name, 'Astra'); assert.equal(p.cards[0].model, 'Recorded model'); assert.equal(p.cards[0].provider, 'codex'); assert.equal(p.frame.invocations[0].providerSessionId, null);
  assert.equal(project(5).cards[0].model, 'reported-model'); assert.equal(project().cards[0].state, 'stopped');
});
test('MC: usage uses Mux Meter dedupe and counted-once totals; equal timestamps stay absent', () => {
  assert.equal(project(4).totals.total, null); assert.equal(project(5).totals.total, 25);
  const p = projectMissionControl({ detail, job, invocations, events, usage: [...usage, ...usage], cursor: 5 });
  assert.equal(p.totals.records, 1); assert.equal(p.totals.total, 25); assert.equal(p.totals.reasoning, null); assert.equal(p.cards[0].latencyMs, 3000);
});
test('MC: real endpoints only, stable layout, forward and return paths and details', () => {
  assert.deepEqual(missionGraphLayout(project(0)), missionGraphLayout(project(9)));
  const p = project(5); assert.equal(p.edges.length, 1); assert.equal(p.edges[0].from, 'o1'); assert.equal(p.edges[0].to, 'o2');
  assert.equal(p.cards[0].sent, null); assert.equal(p.cards[1].received, null);
  assert.match(missionCaption(events[5], p), /Management → Development/);
  const returned = event(10, 'handoff', 'relay', null, null, { fromOfficeId: 'o2', toOfficeId: 'o1', stage: 'return' });
  const q = projectMissionControl({ detail, job, invocations, events: [...events, returned], usage });
  assert.equal(q.edges.length, 2); assert.equal(q.edges[1].from, 'o2');
  const html = render(5, events[5].eventId); assert.match(html, /Recorded identifiers and payload/); assert.match(html, /event-5/); assert.match(html, /Source/); assert.match(html, /Target/);
});
test('MC: missing endpoints never fall back to current mutable links', () => {
  const e = event(1, 'handoff', 'relay', null, null, { linkId: 'fake-link' });
  const p = projectMissionControl({ detail, job, invocations: [], events: [e], usage: [] });
  assert.equal(p.edges.length, 0); assert.equal(p.summary.handoffs, 1);
});
test('MC: metric filters and bot/office filters only return matching causal rows', () => {
  const p = project(8);
  assert.deepEqual(filterMissionEvents(p, 'approvals', null, null).map(e => e.seq), [2]);
  assert.deepEqual(filterMissionEvents(p, 'handoffs', null, null).map(e => e.seq), [5]);
  assert.deepEqual(filterMissionEvents(p, 'failures', null, null).map(e => e.seq), [7, 8]);
  assert.deepEqual(filterMissionEvents(p, 'turns', null, null).map(e => e.seq), [1, 6]);
  assert.ok(filterMissionEvents(p, 'all', 'a', null).every(e => e.botId === 'a'));
  assert.ok(filterMissionEvents(p, 'all', null, 'o2').some(e => e.seq === 5));
  assert.equal(filterMissionEvents(project(1), 'active', null, null).length, 1);
});
test('MC: every cursor forward/back is deterministic and does not mutate live data', () => {
  const before = JSON.stringify({ detail, job, events, usage, invocations });
  const forward = events.map((_, i) => JSON.stringify(project(i)));
  for (let i = events.length - 1; i >= 0; i--) assert.equal(JSON.stringify(project(i)), forward[i]);
  assert.equal(JSON.stringify({ detail, job, events, usage, invocations }), before);
  assert.equal(project(9).elapsedMs, 9000);
});
test('MC: duplicate and out-of-order inputs normalize once; same-ms cursor stays causal', () => {
  assert.equal(missionEvents([...events].reverse().concat(events)).length, events.length);
  const sameMs = events.map(e => ({ ...e, at: at(0) }));
  const p = projectMissionControl({ detail, job, invocations, events: sameMs, usage, cursor: 2 });
  assert.equal(p.events.length, 3); assert.equal(p.cards[0].attention, true); assert.equal(p.summary.completed, 0); assert.equal(p.elapsedMs, 0);
});
test('MC: live pause, stopped bot, office pause and no-job idle are truthful', () => {
  const live = { ...detail, bots: [a, b] };
  assert.ok(projectMissionControl({ detail: live, job: { ...job, state: 'paused' }, invocations: [], events, usage }).cards.every(c => c.state === 'paused'));
  const pausedOffice = { ...live, offices: [{ ...o1, enabled: false }, o2] };
  assert.equal(projectMissionControl({ detail: pausedOffice, job, invocations: [], events, usage }).cards[0].state, 'paused');
  const idle = projectMissionControl({ detail: live, job: null, invocations, events, usage });
  assert.equal(idle.job, null); assert.equal(idle.events.length, 0); assert.equal(idle.totals.total, null); assert.equal(idle.elapsedMs, null);
});
test('MC: move events are causal; old history never adopts current positions', () => {
  const move = { ...event(3, 'project', 'bot-moved', 'a', null, { toOfficeId: 'o2', seat: 'worker-2' }), jobId: null };
  const input = { detail, job, invocations, events, usage, projectEvents: [move] };
  assert.equal(projectMissionControl({ ...input, cursor: 2 }).cards[0].office, 'Management');
  assert.equal(projectMissionControl({ ...input, cursor: 3 }).cards[0].office, 'Development');
});
test('MC: rendered surface is keyboard reachable and contains no mutation controls or invented quota', () => {
  const html = render(5);
  assert.match(html, /tabindex="0"/); assert.match(html, /aria-pressed/); assert.match(html, /data-muxbot-character="approved-v2"/);
  assert.doesNotMatch(html, /Stop Bot|Run Studio|remaining quota|confidence %|Move Bot|Approve<\/button>/i);
  assert.match(html, /Usage provenance/); assert.match(html, /Tool receipts/);
});
test('MC: integration keeps one replay engine and Office mounted; bounded motion and theme tokens', () => {
  const ws = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
  const ui = readFileSync('apps/desktop/src/renderer/muxbot/mission-control.tsx', 'utf8');
  const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
  assert.equal((ws.match(/<ReplayBar/g) ?? []).length, 1); assert.match(ws, /mb-mission-office.*hidden=\{view === 'live'\}/);
  assert.doesNotMatch(ui, /api\.(taskStart|botControl|officeControl|approval|send|move|appendUsage)|setInterval/);
  assert.match(ui, /setTimeout\(\(\) => setPulses\(\[\]\), MISSION_PULSE_MS\)/);
  assert.match(css, /mc-transfer 1\.4s ease-out 1/); assert.match(css, /prefers-reduced-motion: reduce\) \{ \.mc-pulse/);
  assert.match(css, /@container \(max-width: 700px\)/); assert.match(css, /\.mc-root :focus-visible/);
});
