// F07 regression — exact replay cursor + no future data.
// Astra proved a timestamp-only cursor cannot distinguish same-millisecond
// events and that early frames expose the FINAL result. These tests pin:
// index-based addressing, deterministic seek, and prefix-only frames.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReplayDetail, replayCaption, replaySignalsAt, type LedgerContext } from './ledger.js';
import { cursorToIndex } from './replay.js';
import type { MuxBotActivityEvent, MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';

const T = '2025-06-01T12:00:00.500Z'; // ALL events share this millisecond.

let seqCounter = 0;
function ev(eventId: string, kind: MuxBotActivityEvent['kind'], action: string, extra: Record<string, unknown> = {}, stepId: string | null = null): MuxBotActivityEvent {
  return {
    eventId,
    projectId: 'p1',
    jobId: 'j1',
    botId: null,
    stepId,
    seq: seqCounter++,
    at: T,
    kind,
    evidenceClass: 'runtime',
    payload: { action, ...extra },
  };
}

// The mandatory fixture: start + error + complete at ONE millisecond.
const SAME_MS: MuxBotActivityEvent[] = [
  ev('e-start', 'job', 'started'),
  ev('e-err', 'error', 'failed', { code: 'transport', message: 'engine offline' }),
  ev('e-done', 'job', 'completed'),
];

const INVOCATION: MuxBotInvocation = {
  id: 'inv-1',
  jobId: 'j1',
  botId: 'b1',
  stepId: 's1',
  stage: 'execute',
  engineKind: 'local',
  status: 'completed',
  startedAt: T,
  finishedAt: T,
  providerId: null,
  providerSessionId: null,
  providerRunId: null,
  resultText: 'THE-FUTURE-FINAL-RESULT',
  failureCode: null,
  cancellationState: 'none',
  toolReceipts: [
    { invocationId: 'inv-1', kind: 'file', title: 'read', state: 'ok', at: '2025-06-01T12:00:00.499Z' },
    { invocationId: 'inv-1', kind: 'file', title: 'write', state: 'ok', at: '2025-06-01T12:00:00.900Z' }, // future receipt
  ],
  pendingApproval: null,
};

const JOB: MuxBotJob = {
  id: 'j1',
  projectId: 'p1',
  projectRevision: 1,
  routeRevision: 1,
  clientRequestId: 'c1',
  objective: 'obj',
  instructionArtifactId: null,
  targetMode: 'bot',
  targetOfficeId: null,
  targetBotId: 'b1',
  ownerOfficeId: null,
  ownerBotId: null,
  selectedWorkerIds: [],
  advisorIds: [],
  snapshot: { bots: {}, offices: {} },
  route: [
    { stepId: 's1', kind: 'invoke', stage: 'execute', botId: 'b1', officeId: 'o1', role: 'worker', status: 'completed', invocationId: 'inv-1' },
    { stepId: 's1-d1', kind: 'jev-choice', stage: 'dispatch', botId: null, officeId: 'o1', role: 'coordinator', status: 'completed', invocationId: null, spliced: true, taskId: 't1' },
    { stepId: 's1-d1-x', kind: 'invoke', stage: 'execute', botId: 'b2', officeId: 'o2', role: 'worker', status: 'completed', invocationId: 'inv-2', spliced: true, taskId: 't1' },
  ],
  dispatchPlan: { source: 'manager', objective: 'obj', acceptanceCriteria: [], packets: [{ taskId: 't1', title: 'T', instructions: '', allowedOfficeIds: ['o2'], preferredOfficeId: 'o2', required: true, dependsOnTaskIds: [], completionCriteria: [] }] },
  state: 'failed',
  createdAt: T,
  updatedAt: T,
  finishedAt: T,
  activeInvocationId: null,
  nextStepIndex: 3,
  results: { s1: { summary: 'THE-FUTURE-FINAL-RESULT', limitations: null } },
  pendingUser: null,
  interruptionReason: null,
  error: { code: 'transport', message: 'engine offline' },
  budget: { maxInvocations: 20, maxJev: 2 },
  usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
} as MuxBotJob;

const detail = { jobs: [JOB], invocations: [INVOCATION] };

describe('F07 — exact cursor identity', () => {
  it('timestamp seek is a deterministic last-at-or-before mapping', () => {
    // Same-ms cluster: a timestamp seek lands on the LAST event at that ms —
    // deterministic, and the ONLY honest ms mapping. Individual events are
    // then reached by index stepping.
    assert.equal(cursorToIndex(SAME_MS, Date.parse(T)), 2);
    assert.equal(cursorToIndex(SAME_MS, Date.parse(T) - 1), -1);
    assert.equal(cursorToIndex(SAME_MS, Date.parse(T) + 5000), 2);
  });

  it('same-ms events are independently addressable by index cursor', () => {
    const at = (i: number) => buildReplayDetail(detail, JOB, [INVOCATION], SAME_MS, i);
    const f0 = at(0);
    assert.equal(f0.jobs[0].state, 'running', 'frame 0: only the start event has landed');
    assert.equal(f0.jobs[0].error, null, 'frame 0: no future error');
    assert.equal(f0.events.length, 1);
    const f1 = at(1);
    assert.equal(f1.jobs[0].state, 'failed', 'frame 1: the error event ends the job');
    assert.equal(f1.jobs[0].error?.code, 'transport', 'frame 1: error now visible');
    const f2 = at(2);
    assert.equal(f2.jobs[0].state, 'failed');
    assert.equal(f2.events.length, 3);
  });

  it('open invocations expose NO future resultText, receipts, or finishedAt', () => {
    // Invocation event stream: only 'started' within the window.
    const events: MuxBotActivityEvent[] = [
      ev('a', 'invocation', 'started', {}, 's1'),
      ev('b', 'output', 'result', { bytes: 42 }, 's1'),
    ];
    const frame = buildReplayDetail(detail, JOB, [INVOCATION], events, 0);
    const inv = frame.invocations[0];
    assert.equal(inv.status, 'running');
    assert.equal(inv.resultText, null, 'NO future resultText at cursor');
    assert.equal(inv.finishedAt, null, 'NO future finishedAt');
    assert.equal(inv.failureCode, null);
    // Receipts are causally gated by their own 'tool' events — with zero tool
    // events in the prefix, no receipt is visible (the 12:00:00.499 receipt
    // predating the start event was itself a timestamp-comparison leak).
    assert.equal(inv.toolReceipts.length, 0, 'no receipt without its tool event');
    // job.results holds the final result — the frame must not expose it.
    assert.deepEqual(frame.jobs[0].results, {}, 'no future job.results');
    // Spliced steps invisible before their first event.
    assert.ok(!frame.jobs[0].route.some((s) => s.stepId === 's1-d1-x'), 'undispatched spliced step hidden');
    // The dispatch plan itself is future data until its event lands.
    assert.equal(frame.jobs[0].dispatchPlan, null, 'dispatchPlan hidden before the dispatch-plan event');
  });

  it('ended steps surface their own data — and nothing earlier than that', () => {
    const events: MuxBotActivityEvent[] = [
      ev('a', 'invocation', 'started', {}, 's1'),
      ev('b', 'output', 'result', { bytes: 42 }, 's1'),
    ];
    const frame = buildReplayDetail(detail, JOB, [INVOCATION], events, 1);
    const inv = frame.invocations[0];
    assert.equal(inv.status, 'completed');
    assert.equal(inv.resultText, 'THE-FUTURE-FINAL-RESULT', 'result belongs to the frame once its event landed');
    assert.ok(frame.jobs[0].results['s1'] !== undefined, 'result visible for the ended step');
    // Still zero tool events in the prefix → still zero receipts.
    assert.equal(inv.toolReceipts.length, 0, 'receipt without a tool event stays hidden');
  });
});

// R2-03 — the exact Astra same-millisecond adversarial sequence.
// E1 start · E2 receipt-A · E3 diagnostic-error · E4 receipt-B · E5 output ·
// E6 complete — all sharing one millisecond. Frame k may contain ONLY facts
// from events[0..k]. Timestamp is display metadata, not causal identity.
const ASTRA_R2: MuxBotActivityEvent[] = [
  ev('r2-e1', 'invocation', 'started', {}, 's1'),
  ev('r2-e2', 'tool', 'receipt', { title: 'read' }, 's1'),
  ev('r2-e3', 'error', 'diagnostic', { code: 'diagnostic', message: 'retry hint' }, 's1'),
  ev('r2-e4', 'tool', 'receipt', { title: 'write' }, 's1'),
  ev('r2-e5', 'output', 'result', { bytes: 42 }, 's1'),
  ev('r2-e6', 'job', 'completed'),
];

describe('R2-03 — same-ms causal prefix, no future leaks', () => {
  const at = (i: number) => buildReplayDetail(detail, JOB, [INVOCATION], ASTRA_R2, i);

  it('E1 start only: no receipt, no error, no output, no completion', () => {
    const f = at(0);
    const inv = f.invocations[0];
    assert.equal(inv.status, 'running');
    assert.equal(inv.toolReceipts.length, 0, 'no receipt at E1');
    assert.equal(inv.resultText, null);
    assert.equal(f.jobs[0].state, 'running');
    assert.deepEqual(f.jobs[0].results, {});
  });

  it('E2: receipt-A only — receipt-B, output and completion still absent', () => {
    const f = at(1);
    const inv = f.invocations[0];
    assert.equal(inv.toolReceipts.length, 1, 'exactly receipt-A');
    assert.equal(inv.toolReceipts[0].title, 'read');
    assert.equal(inv.resultText, null, 'no future output');
    assert.equal(f.jobs[0].state, 'running');
  });

  it('E3: diagnostic error does NOT end the step — still running, no receipt-B', () => {
    const f = at(2);
    const inv = f.invocations[0];
    assert.equal(inv.status, 'running', 'diagnostic error must not mark invocation completed');
    assert.equal(inv.finishedAt, null);
    assert.equal(inv.resultText, null);
    assert.equal(inv.toolReceipts.length, 1, 'receipt-B is still in the future');
    const step = f.jobs[0].route.find((s) => s.stepId === 's1');
    assert.equal(step?.status, 'running', 'route step not ended by a diagnostic error');
    assert.deepEqual(f.jobs[0].results, {}, 'job.results still withheld');
    assert.equal(f.jobs[0].state, 'running', 'diagnostic error never ends the job');
  });

  it('E4: receipt-A + receipt-B — still no output or completion', () => {
    const f = at(3);
    const inv = f.invocations[0];
    assert.equal(inv.toolReceipts.length, 2);
    assert.equal(inv.resultText, null);
    assert.equal(f.jobs[0].state, 'running');
  });

  it('E5: output visible — result lands only with its own event', () => {
    const f = at(4);
    const inv = f.invocations[0];
    assert.equal(inv.status, 'completed');
    assert.equal(inv.resultText, 'THE-FUTURE-FINAL-RESULT');
    assert.ok(f.jobs[0].results['s1'] !== undefined);
    assert.equal(f.jobs[0].state, 'running', 'output event does not complete the JOB');
  });

  it('E6: completed visible at the terminal job event', () => {
    const f = at(5);
    assert.equal(f.jobs[0].state, 'completed', 'job event marks completion — not the leaked fixture state');
    assert.equal(f.events.length, 6);
  });
});

// R3-F03 — causal projection: receipts, approvals, and output must come from
// the EVENT PREFIX, never from the retained/live invocation record.

// CASE A — receipt cap. The retained toolReceipts list is capped at 100
// (receiptsPerInvocation). With 105 emitted receipts the retained tail holds
// 005..104. A cursor at the first receipt must show receipt 000 — and MUST
// NOT show a future retained receipt (production 'tool' event payloads carry
// { action: <receipt title>, kind, state }).
it('CASE A — receipt at cursor 000, no future retained receipt', () => {
  const events: MuxBotActivityEvent[] = [ev('a-start', 'invocation', 'started', {}, 's1')];
  for (let i = 0; i < 105; i++) {
    events.push(ev(`a-tool-${i}`, 'tool', `tool-${String(i).padStart(3, '0')}`, { kind: 'file', state: 'ok' }, 's1'));
  }
  events.push(ev('a-out', 'output', 'result', { bytes: 1 }, 's1'));
  const inv105: MuxBotInvocation = {
    ...INVOCATION,
    toolReceipts: Array.from({ length: 100 }, (_, k) => ({
      invocationId: 'inv-1', kind: 'file' as const, title: `tool-${String(k + 5).padStart(3, '0')}`, state: 'ok' as const, at: T,
    })),
  };
  const job105: MuxBotJob = { ...JOB, results: {} };
  const frame = buildReplayDetail({ jobs: [job105], invocations: [inv105] }, job105, [inv105], events, 1);
  const receipts = frame.invocations[0].toolReceipts;
  assert.equal(receipts.length, 1, 'exactly the one receipt whose event landed');
  assert.equal(receipts[0].title, 'tool-000', 'receipt 000 visible');
  assert.ok(!receipts.some((r) => r.title === 'tool-005'), 'future RETAINED receipt must not leak');
});

// CASE B — approval A at cursor, live record holds future approval B.
it('CASE B — approval A visible, approval B withheld', () => {
  const events: MuxBotActivityEvent[] = [
    ev('b-start', 'invocation', 'started', {}, 's1'),
    ev('b-appr-a', 'approval', 'requested', { approvalId: 'appr-A', title: 'approve A' }, 's1'),
    ev('b-appr-b', 'approval', 'requested', { approvalId: 'appr-B', title: 'approve B' }, 's1'),
    ev('b-out', 'output', 'result', { bytes: 1 }, 's1'),
  ];
  const invB: MuxBotInvocation = {
    ...INVOCATION,
    pendingApproval: { approvalId: 'appr-B', title: 'approve B', detail: 'future', choices: [], at: T },
  };
  const frame = buildReplayDetail(detail, JOB, [invB], events, 1); // cursor at approval A
  assert.equal(frame.invocations[0].pendingApproval?.approvalId, 'appr-A', 'approval A at its own event');
  assert.notEqual(frame.invocations[0].pendingApproval?.approvalId, 'appr-B', 'no future approval identity');
});

// CASE C/D — resultText and Completed withheld until the output event.
it('CASE C — before output event: no final text, no Completed', () => {
  const events: MuxBotActivityEvent[] = [
    ev('c-start', 'invocation', 'started', {}, 's1'),
    ev('c-out', 'output', 'result', { bytes: 1 }, 's1'),
  ];
  const frame = buildReplayDetail(detail, JOB, [INVOCATION], events, 0);
  assert.equal(frame.invocations[0].resultText, null);
  assert.equal(frame.invocations[0].status, 'running', 'not Completed before its output event');
});

// pendingUser reconstructs from the request event — not the live job record.
it('pendingUser options come from the user-choice-requested event', () => {
  const events: MuxBotActivityEvent[] = [
    ev('u-start', 'invocation', 'started', {}, 's1'),
    ev('u-wait', 'route', 'user-choice-requested', { choiceKey: 'office', options: [{ id: 'o1', label: 'Office One' }, { id: 'o2', label: 'Office Two' }] }, 's1'),
    ev('u-pick', 'route', 'pick', {}, 's1'),
  ];
  const jobWait: MuxBotJob = {
    ...JOB,
    pendingUser: { kind: 'choose-worker', options: [{ id: 'WRONG-LIVE', label: 'Wrong' }] },
    results: {},
  };
  const frame = buildReplayDetail({ jobs: [jobWait], invocations: [INVOCATION] }, jobWait, [INVOCATION], events, 1);
  const pu = frame.jobs[0].pendingUser;
  assert.equal(pu?.kind, 'choose-office', 'event-derived choice kind');
  assert.deepEqual(pu?.options.map((o) => o.id), ['o1', 'o2'], 'event-derived options — not the live record');
});

// Whole-workspace: Replay must feed the PROJECTION to Tasks/Output/Drawer —
// not the live detail object.
it('workspace wiring — replay panels consume the projection, not live detail', () => {
  const src = readFileSync('apps/desktop/src/renderer/muxbot/workspace.tsx', 'utf8');
  const drawers = src.match(/<ContextDrawer\b/g) ?? [];
  assert.equal(drawers.length, 1, 'one shared settings drawer across views');
  const drawerSource=src.slice(src.indexOf('<ContextDrawer'),src.indexOf('/>',src.indexOf('<ContextDrawer')));
  assert.ok(drawerSource.includes('detail={frameDetail ?? detail}')&&drawerSource.includes('readOnly={replay !== null}'),'shared drawer uses the causal projection and replay fence');
  for (const panel of ['TasksPanel', 'OutputPanel', 'ActivityPanel', 'FilesPanel', 'TestsPanel']) {
    assert.ok(!new RegExp(`<${panel}[^>]*detail=\\{detail\\}`).test(src), `${panel} must not receive live detail during replay`);
  }
});

// ── Part E — visual-replay presentation additions ───────────────────────────
// waiting-approval is a REAL invocation status the character maps to the
// 'waiting' pose + '?' face — the frame must surface it, not mask it as
// 'running'. Captions must be human-readable; outcome glyphs deterministic.

const CTX = {
  bots: [
    { id: 'b1', name: 'Nova' },
    { id: 'b2', name: 'Milo' },
  ],
  offices: [
    { id: 'o1', name: 'Development' },
    { id: 'o2', name: 'Independent Review' },
  ],
  links: [],
  jobs: [JOB],
  jobIndex: [],
} as unknown as LedgerContext;

/** ev() with a bot attribution (botId is readonly — set at construction). */
function evb(eventId: string, kind: MuxBotActivityEvent['kind'], action: string, botId: string, extra: Record<string, unknown> = {}, stepId: string | null = null): MuxBotActivityEvent {
  const e = ev(eventId, kind, action, extra, stepId);
  return { ...e, botId };
}

describe('Part E — waiting-approval is a visible replay state', () => {
  const events: MuxBotActivityEvent[] = [
    ev('w1', 'invocation', 'started', { bot: 'Nova' }, 's1'),
    ev('w2', 'approval', 'requested', { approvalId: 'ap-1', title: 'powershell' }, 's1'),
    ev('w3', 'tool', 'powershell', { title: 'powershell', state: 'ok' }, 's1'),
    ev('w4', 'output', 'result', { bytes: 10 }, 's1'),
  ];

  it('cursor at the request → invocation + step show waiting-approval', () => {
    const f = buildReplayDetail(detail, JOB, [INVOCATION], events, 1);
    assert.equal(f.invocations[0].status, 'waiting-approval', 'invocation waits on approval');
    assert.equal(f.invocations[0].pendingApproval?.approvalId, 'ap-1');
    const step = f.jobs[0].route.find((s) => s.stepId === 's1');
    assert.equal(step?.status, 'waiting-approval', 'route step waits on approval');
    assert.equal(f.jobs[0].activeInvocationId, 'inv-1', 'still the active invocation');
  });

  it('a tool receipt proves the turn resumed — back to running', () => {
    const f = buildReplayDetail(detail, JOB, [INVOCATION], events, 2);
    assert.equal(f.invocations[0].status, 'running', 'resumed after the approval window');
    assert.equal(f.invocations[0].pendingApproval, null, 'request no longer pending once work continues');
  });

  it('output ends the step — completed', () => {
    const f = buildReplayDetail(detail, JOB, [INVOCATION], events, 3);
    assert.equal(f.invocations[0].status, 'completed');
  });
});

describe('Part E — human-readable timeline captions', () => {
  it('names bots and offices; never raw ids or kind codes', () => {
    assert.equal(replayCaption(evb('c1', 'invocation', 'started', 'b1', { model: 'GPT-6', role: 'worker' }, 's1'), CTX), 'Nova started working — GPT-6');
    assert.equal(replayCaption(evb('c2', 'approval', 'requested', 'b1', { title: 'powershell' }, 's1'), CTX), 'Nova asked for approval — powershell');
    assert.equal(replayCaption(evb('c3', 'output', 'result', 'b1', { bytes: 5 }, 's1'), CTX), 'Nova delivered a result');
    assert.equal(replayCaption(ev('c4', 'handoff', 'relay', { fromOfficeId: 'o1', toOfficeId: 'o2' }), CTX), 'Handoff Development → Independent Review');
    assert.equal(replayCaption(ev('c5', 'handoff', 'relay', { note: 'Dispatch plan → Coordinator' }), CTX), 'Dispatch plan → Coordinator');
    assert.equal(replayCaption(ev('c6', 'route', 'dispatch-resolved', { packetTitle: 'Review patch', officeId: 'o2' }), CTX), 'Review patch → Independent Review');
    assert.equal(replayCaption(ev('c7', 'job', 'completed'), CTX), 'Job completed');
    assert.equal(replayCaption(evb('c8', 'error', 'invocation-failed', 'b2', { message: 'transport' }, 's1'), CTX), 'Milo — run failed: transport');
    assert.equal(replayCaption(evb('c9', 'project', 'bot-moved', 'b1', { bot: 'Nova', to: 'Independent Review' }), CTX), 'Nova moved to Independent Review');
  });
});

describe('Part E — deterministic face signals', () => {
  it('result → success, failure → failure, keyed by the event', () => {
    const events: MuxBotActivityEvent[] = [
      evb('s1', 'invocation', 'started', 'b1', { bot: 'Nova' }, 'st1'),
      evb('s2', 'output', 'result', 'b1', { bytes: 5 }, 'st1'),
      evb('s3', 'error', 'invocation-failed', 'b2', { message: 'x' }, 'st1'),
    ];
    const ok = replaySignalsAt(events, 1);
    assert.equal(ok.get('b1')?.kind, 'success');
    assert.equal(ok.get('b1')?.key, 'ev:s2');
    const bad = replaySignalsAt(events, 2);
    assert.equal(bad.get('b2')?.kind, 'failure');
    assert.equal(bad.get('b1'), undefined, 'signals only for the event at the cursor');
    const none = replaySignalsAt(events, 0);
    assert.equal(none.size, 0, 'a start event is not an outcome');
  });
});
