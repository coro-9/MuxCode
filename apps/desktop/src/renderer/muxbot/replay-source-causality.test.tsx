import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { writeFileSync } from 'node:fs';
import { packetReceiptSources, receiptSources, type MuxBotActivityEvent, type MuxBotDetail, type MuxBotInvocation, type MuxBotJob, type MuxBotToolReceipt } from '../../muxbot/contracts.js';
import { admittedSourceReceipt, reconcileLegacySourceEvents, sourceReceiptPayload } from '../../muxbot/source-events.js';
import { MissionControl } from './mission-control.js';
import { projectMissionControl } from './mission-control-projection.js';
import { buildReplayDetail } from './ledger.js';
import { makeSession } from './replay.js';

const at = (n: number) => new Date(Date.UTC(2026, 9, 4) + n * 1000).toISOString();
function fixture(versioned = true) {
  const receipts = [
    { invocationId: 'inv', kind: 'generic', title: 'web_search', state: 'running', at: at(2) },
    { invocationId: 'inv', kind: 'generic', title: 'web_search', state: 'completed', at: at(3), output: JSON.stringify({ results: [{ url: 'https://a.example/a', page_last_modified: 123 }, { url: 'https://b.example/b' }] }) },
    { invocationId: 'inv', kind: 'generic', title: 'web_search', state: 'completed', at: at(4), output: JSON.stringify({ results: [{ url: 'https://a.example/a' }, { url: 'https://c.example/c' }] }) },
  ].map((r, i) => admittedSourceReceipt(r as MuxBotToolReceipt, i));
  const event = (seq: number, kind: MuxBotActivityEvent['kind'], payload: Record<string, unknown>): MuxBotActivityEvent => ({ eventId: 'e' + seq, projectId: 'p', jobId: 'j', stepId: kind === 'job' ? null : 'research-step', botId: 'bot', seq, at: at(seq), kind, evidenceClass: 'receipt', payload });
  const events = [event(0, 'job', { action: 'created' }), event(1, 'invocation', { action: 'started' }), ...receipts.map((r, i) => event(i + 2, 'tool', versioned ? sourceReceiptPayload(r) : { action: r.title, kind: r.kind, state: r.state })), event(5, 'output', { action: 'result', stopped: false }), event(6, 'job', { action: 'completed' })];
  const invocations = [{ id: 'inv', jobId: 'j', stepId: 'research-step', botId: 'bot', status: 'completed', startedAt: at(1), finishedAt: at(5), toolReceipts: receipts, resultText: 'Result', failureCode: null }] as MuxBotInvocation[];
  const job = { id: 'j', projectId: 'p', objective: 'Research', state: 'completed', createdAt: at(0), finishedAt: at(6), snapshot: { bots: {}, offices: {} }, route: [{ stepId: 'research-step', taskId: 'research', kind: 'invoke', stage: 'execute', status: 'completed', botId: 'bot', officeId: 'office', invocationId: 'inv' }], results: { 'research-step': { summary: 'result' } }, usage: { providerRuns: [] } } as unknown as MuxBotJob;
  const detail = { project: { id: 'p', templateId: 'trading' }, bots: [], offices: [], links: [], artifacts: [], jobs: [job], events, invocations } as unknown as MuxBotDetail;
  return { receipts, events, invocations, job, detail };
}

for (const versioned of [true, false]) test(`${versioned ? 'durable' : 'validated legacy'} sources are causal at every cursor through real MissionControl JSX`, () => {
  const f = fixture(versioned), before = JSON.stringify(f);
  const session = makeSession(f.job, f.invocations, f.events)!;
  const expected = [0, 0, 0, 2, 3, 3, 3];
  for (let cursor = 0; cursor < f.events.length; cursor++) {
    const p = projectMissionControl({ ...f, usage: [], cursor });
    const replay = buildReplayDetail(f.detail, f.job, f.invocations, f.events, cursor);
    const html = renderToStaticMarkup(<MissionControl detail={f.detail} api={null} active replay={{ session, cursor }} onReplay={() => {}} />);
    assert.match(html, new RegExp(`Sources recorded: ${expected[cursor]}`), `render cursor ${cursor}`);
    assert.equal(packetReceiptSources(p.job, p.frame.invocations, 'research').length, expected[cursor]);
    assert.equal(packetReceiptSources(replay.jobs[0], replay.invocations, 'research').length, expected[cursor]);
  }
  assert.equal(JSON.stringify(f), before, 'immutable input');
});

test('versioned missing source facts never resurrect retained final sources', () => {
  const f = fixture();
  for (const e of f.events) if (e.kind === 'tool') delete e.payload.sources;
  const replay = buildReplayDetail(f.detail, f.job, f.invocations, f.events, 6);
  assert.equal(packetReceiptSources(replay.jobs[0], replay.invocations, 'research').length, 0);
  assert.equal(packetReceiptSources(f.job, f.invocations, 'research').length, 3);
});

test('legacy reconciliation rejects missing, mismatched, duplicate, truncated and future-dated tapes', () => {
  for (const mutation of ['missing-event', 'missing-receipt', 'duplicate-invocation', 'wrong-state', 'wrong-bot', 'future-time', 'no-end', 'no-start']) {
    const f = fixture(false);
    if (mutation === 'missing-event') f.events.splice(3, 1);
    if (mutation === 'missing-receipt') f.invocations[0].toolReceipts.splice(1, 1);
    if (mutation === 'duplicate-invocation') f.invocations.push({ ...f.invocations[0], id: 'other' });
    if (mutation === 'wrong-state') f.events[3].payload.state = 'running';
    if (mutation === 'wrong-bot') (f.events[3] as any).botId = 'other';
    if (mutation === 'future-time') f.invocations[0].toolReceipts[1] = { ...f.invocations[0].toolReceipts[1], at: at(99) };
    if (mutation === 'no-end') f.events.splice(5, 1);
    if (mutation === 'no-start') f.events.splice(1, 1);
    assert.ok(reconcileLegacySourceEvents(f.job, f.invocations, f.events).every(e => e.payload.receiptVersion === undefined), mutation);
  }
});

test('same-time events use cursor order; live uses all current sources; normalization remains shared', () => {
  const f = fixture();
  for (const e of f.events) (e as any).at = at(1);
  const early = projectMissionControl({ ...f, usage: [], cursor: 2 });
  assert.equal(packetReceiptSources(early.job, early.frame.invocations, 'research').length, 0);
  const live = renderToStaticMarkup(<MissionControl detail={f.detail} api={null} active replay={null} onReplay={() => {}} />);
  assert.match(live, /Sources recorded: 3/);
  const r = admittedSourceReceipt({ invocationId: 'x', at: at(1), title: 'web_search', kind: 'generic', state: 'completed', output: JSON.stringify({ results: [{ url: 'ftp://invalid.example/x' }, { url: 'https://a.example/a', page_last_modified: 123 }, { url: 'https://a.example/a' }] }) }, 0);
  assert.equal(receiptSources([{ toolReceipts: [r] }]).length, 1);
  assert.equal(r.sources![0].publishedAt, 123000);
  assert.equal(r.sources![0].retrievedAt, at(1));
  assert.equal(r.sources![0].receiptId, 'x#0');
});

test('canonical Assistance lifecycle stays prefix-causal through helper return, resolution and restart interruption', () => {
  const f = fixture();
  const request = { assistanceId: 'assist', parentWorkPackageId: 'research', state: 'requested', returned: false, helperStarted: false, resultInvocationId: null, resultSummary: null };
  const routed = { ...request, state: 'routed', targetBotId: 'helper' };
  const started = { ...routed, helperStarted: true };
  const returned = { ...started, state: 'completed', returned: true, resultInvocationId: 'helper-result', resultSummary: 'CAUSAL_RESULT' };
  const interrupted = { ...started, assistanceId: 'restart-assist', state: 'failed', cause: 'interrupted', resultInvocationId: null, resultSummary: null };
  f.job.workGraph = { version: 1, packages: {}, reviews: {}, followUps: {}, escalations: [], assist: { assist: returned as never, 'restart-assist': interrupted as never }, obligations: { obligation: { requestId: 'obligation', status: 'resolved' } as never } };
  const rows = [
    { action: 'assistance-requested', assistanceId: 'assist', record: request },
    { action: 'assistance-routed', assistanceId: 'assist', record: routed },
    { action: 'helper-started', assistanceId: 'assist', record: started },
    { action: 'result-returned', assistanceId: 'assist', record: returned },
    { action: 'capability-obligation-settled', obligationId: 'obligation', record: { requestId: 'obligation', status: 'resolved', resolutionRef: 'assist' } },
    { action: 'restart-interrupted', assistanceId: 'restart-assist', record: interrupted },
  ];
  const events = rows.map((payload, seq) => ({ eventId: 'lifecycle-' + seq, projectId: 'p', jobId: 'j', stepId: null, botId: null, seq, at: at(1), kind: 'capability', evidenceClass: 'decision', payload: { ...payload, lifecycleVersion: 1 } })) as MuxBotActivityEvent[];
  const results = [];
  for (let cursor = -1; cursor < events.length; cursor++) {
    const graph = buildReplayDetail(f.detail, f.job, f.invocations, events, cursor).jobs[0].workGraph!;
    assert.equal(graph.assist?.assist?.state, cursor < 0 ? undefined : cursor === 0 ? 'requested' : cursor < 3 ? 'routed' : 'completed');
    assert.equal(graph.assist?.assist?.helperStarted, cursor < 0 ? undefined : cursor >= 2);
    assert.equal(graph.assist?.assist?.resultSummary, cursor < 0 ? undefined : cursor < 3 ? null : 'CAUSAL_RESULT');
    assert.equal(graph.obligations?.obligation?.status, cursor < 4 ? undefined : 'resolved');
    assert.equal(graph.assist?.['restart-assist']?.cause, cursor < 5 ? undefined : 'interrupted');
    results.push({ cursor, action: cursor < 0 ? 'before-first' : rows[cursor].action, graph });
  }
  if (process.env.MUX_R11_EVIDENCE_DIR) writeFileSync(process.env.MUX_R11_EVIDENCE_DIR + '/RAW/ASSISTANCE_REPLAY_RESULTS.json', JSON.stringify({ status: 'PASS', prefixes: results, futureResultLeaked: false }, null, 2));
});
