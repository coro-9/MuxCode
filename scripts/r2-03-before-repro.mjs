// R2-03 BEFORE reproduction — the PRE-FIX buildReplayDetail logic (verbatim
// from the pre-remediation ledger.ts) run against the exact Astra Round-2
// same-millisecond fixture. Demonstrates the leaks the fix removes:
//   · receipts gated by `r.at <= cursor event timestamp`  (same-ms leaks)
//   · ANY 'error'-kind event ends the step                (diagnostic ends it)
//   · route/'user-choice'-less ended semantics leak resultText/results early
//
// Run: node scripts/r2-03-before-repro.mjs

function str(p, k) {
  const v = p[k];
  return typeof v === 'string' && v !== '' ? v : null;
}

// ---- PRE-FIX buildReplayDetail (verbatim pre-remediation implementation) --
function buildReplayDetail_BEFORE(detail, job, invocations, events, cursor) {
  const seen = new Set();
  const ended = new Set();
  const approved = new Set();
  let jobDone = false;
  let planSeen = false;
  for (let i = 0; i <= cursor && i < events.length; i++) {
    const e = events[i];
    const a = str(e.payload, 'action');
    if (e.kind === 'job' && a !== 'started') jobDone = true;
    if (e.kind === 'error' && (a === 'failed' || a === 'cancelled')) jobDone = true;
    if (e.kind === 'route' && a === 'dispatch-plan') planSeen = true;
    if (e.kind === 'approval' && a === 'requested' && e.stepId !== null) approved.add(e.stepId);
    if (e.stepId === null) continue;
    seen.add(e.stepId);
    if (e.kind === 'handoff' || e.kind === 'jev' || e.kind === 'route' || e.kind === 'output' || e.kind === 'error')
      ended.add(e.stepId);
    if (e.kind === 'invocation' && a !== 'started') ended.add(e.stepId);
  }
  const started = seen;
  const cursorAtMs = cursor >= 0 && cursor < events.length ? Date.parse(events[cursor].at) : Number.NEGATIVE_INFINITY;
  const inv = invocations
    .filter((i) => i.jobId === job.id && (i.stepId === null || started.has(i.stepId)))
    .map((i) => {
      const receipts = i.toolReceipts.filter((r) => Date.parse(r.at) <= cursorAtMs);
      if (i.stepId !== null && !ended.has(i.stepId)) {
        return { ...i, status: 'running', resultText: null, finishedAt: null, failureCode: null, toolReceipts: receipts, pendingApproval: approved.has(i.stepId) ? i.pendingApproval : null };
      }
      return { ...i, toolReceipts: receipts };
    });
  const activeInv = inv.find((i) => i.status === 'running' || i.status === 'waiting-approval')?.id ?? null;
  const route = job.route
    .filter((s) => s.spliced !== true || started.has(s.stepId) || (s.kind === 'jev-choice' && planSeen))
    .map((s) => {
      if (s.stepId === null || !started.has(s.stepId)) return { ...s, status: 'pending' };
      if (!ended.has(s.stepId)) return { ...s, status: 'running' };
      return s;
    });
  const done = jobDone || (cursor >= events.length - 1 && events.length > 0);
  const replayJob = {
    ...job, route,
    dispatchPlan: planSeen ? (job.dispatchPlan ?? null) : null,
    results: Object.fromEntries(Object.entries(job.results ?? {}).filter(([stepId]) => ended.has(stepId))),
    error: done ? job.error : null,
    finishedAt: done ? job.finishedAt : null,
    activeInvocationId: activeInv,
    state: done ? job.state : 'running',
  };
  return { jobs: [replayJob], invocations: inv, events: events.slice(0, cursor + 1) };
}

// ---- the exact Astra R2-03 same-millisecond fixture -----------------------
const T = '2026-09-27T00:00:00.000Z';
const ev = (id, kind, action, stepId = null, extra = {}) => ({
  eventId: id, projectId: 'p1', jobId: 'j1', botId: 'b1', stepId,
  seq: 0, at: T, kind, evidenceClass: 'runtime', payload: { action, ...extra },
});
const EVENTS = [
  ev('e1', 'invocation', 'started', 's1'),
  ev('e2', 'tool', 'receipt', 's1', { title: 'receipt-A' }),
  ev('e3', 'error', 'diagnostic', 's1', { code: 'diagnostic', message: 'retry hint' }),
  ev('e4', 'tool', 'receipt', 's1', { title: 'receipt-B' }),
  ev('e5', 'output', 'result', 's1', { bytes: 42 }),
  ev('e6', 'job', 'completed'),
];
const INV = {
  id: 'inv-1', jobId: 'j1', botId: 'b1', stepId: 's1', stage: 'execute',
  engineKind: 'local', status: 'completed', startedAt: T, finishedAt: T,
  providerId: null, providerSessionId: null, providerRunId: null,
  resultText: 'FUTURE_FINAL_R2', failureCode: null, cancellationState: 'none',
  toolReceipts: [
    { invocationId: 'inv-1', kind: 'file', title: 'receipt-A', state: 'ok', at: T },
    { invocationId: 'inv-1', kind: 'file', title: 'receipt-B', state: 'ok', at: T },
  ],
  pendingApproval: null,
};
const JOB = {
  id: 'j1', projectId: 'p1', projectRevision: 1, routeRevision: 1, clientRequestId: 'c1',
  objective: 'obj', instructionArtifactId: null, targetMode: 'bot',
  targetOfficeId: null, targetBotId: 'b1', ownerOfficeId: null, ownerBotId: null,
  selectedWorkerIds: [], advisorIds: [], snapshot: { bots: {}, offices: {} },
  route: [{ stepId: 's1', kind: 'invoke', stage: 'execute', botId: 'b1', officeId: 'o1', role: 'worker', status: 'completed', invocationId: 'inv-1' }],
  dispatchPlan: null, state: 'completed', createdAt: T, updatedAt: T, finishedAt: T,
  activeInvocationId: null, nextStepIndex: 1,
  results: { s1: { summary: 'FUTURE_FINAL_R2', limitations: null } },
  pendingUser: null, interruptionReason: null, error: null,
  budget: { maxInvocations: 20, maxJev: 2 },
  usage: { invocations: 1, jevDecisions: 0, providerRuns: [] },
};
const detail = { jobs: [JOB], invocations: [INV] };

// ---- frames at each prefix, flagging every leak ---------------------------
const out = [];
for (let i = 0; i < EVENTS.length; i++) {
  const f = buildReplayDetail_BEFORE(detail, JOB, [INV], EVENTS, i);
  const iv = f.invocations[0];
  const leaks = [];
  if (iv && iv.toolReceipts.length > 0 && i < 1) leaks.push('FUTURE_RECEIPT@' + iv.toolReceipts.map((r) => r.title).join(','));
  if (iv && iv.toolReceipts.some((r) => r.title === 'receipt-B') && i < 3) leaks.push('FUTURE_RECEIPT_B');
  if (iv && iv.resultText !== null && i < 4) leaks.push('FUTURE_RESULTTEXT');
  if (iv && iv.status === 'completed' && i < 4) leaks.push('PREMATURE_INVOCATION_COMPLETED@E' + (i + 1));
  if (Object.keys(f.jobs[0].results).length > 0 && i < 4) leaks.push('FUTURE_JOB_RESULTS');
  if (f.jobs[0].state !== 'running' && i < 5) leaks.push('PREMATURE_JOB_' + f.jobs[0].state.toUpperCase());
  out.push({
    cursor: i, event: EVENTS[i].eventId,
    invStatus: iv?.status ?? null,
    receipts: iv ? iv.toolReceipts.map((r) => r.title) : [],
    resultText: iv?.resultText ?? null,
    jobState: f.jobs[0].state,
    resultsKeys: Object.keys(f.jobs[0].results),
    leaks,
  });
}
const totalLeaks = out.reduce((n, f) => n + f.leaks.length, 0);
console.log(JSON.stringify({ impl: 'PRE-FIX buildReplayDetail', frames: out, leakCount: totalLeaks }, null, 1));
console.log(totalLeaks > 0 ? `\nBEFORE REPRO: ${totalLeaks} causal-prefix leaks observed` : 'BEFORE: no leaks (unexpected)');
