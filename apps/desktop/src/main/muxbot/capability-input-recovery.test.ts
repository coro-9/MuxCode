import test from 'node:test';
import { syntheticNativeReply as reply, syntheticTradingJournal } from './synthetic-native-result-fixture.js';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { z } from 'zod';
import { JsonStore } from '@muse-code-desktop/persistence';
import fixture from './fixtures/r4-capability-input.json' with { type: 'json' };
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxCapabilityService, capabilityRecoveryEligible, type CapabilityRequestCtx } from './capability.js';
import { MuxBotRunner } from './runner.js';
import { MuxBotInvokeError, type BotInvoker, type InvokeRequest, type InvokeResult } from './invoker.js';
import { publicHttpRead, deterministicMath, muxJsonParse, type PublicHttpHop, type MuxNativeResult, type MuxNativeExecutor } from './mux-native.js';
import { nativeArgumentProvenance, nativeInputContract, nativeInputError, NATIVE_INPUT_SCHEMAS } from './native-input.js';
import { parseCapabilityRequest } from '../../muxbot/office-layer.js';
import { evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';
import { buildReplayDetail } from '../../renderer/muxbot/ledger.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { createTradingRunnerToolsPort } from '../trading/runner-port.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import { TradingVenueRegistry } from '../trading/venue.js';

const output = (name: string, value: unknown) => {
  const dir = process.env.MUX_R12_EVIDENCE_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), JSON.stringify(value, null, 2)); }
};
const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function completed(store: MuxBotStore, p: string, id: string) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const { job } = await store.getJob(p, id);
    if (terminal.has(job.state)) { await new Promise(r => setTimeout(r, 25)); return (await store.getJob(p, id)).job; }
    await new Promise(r => setTimeout(r, 10));
  }
  throw Error('Offline runner did not settle');
}
async function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'mux-r12-'));
  const data = { ...structuredClone(MUXBOT_BLANK), selectedProjectId: fixture.project.id,
    projects: [fixture.project], offices: fixture.offices, bots: fixture.bots } as unknown as MuxBotData;
  const store = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'mux.json'), { version: 1, data: structuredClone(data) }), {});
  const detail = await store.projectDetail(fixture.project.id);
  const transportInputs: Record<string, unknown>[] = [];
  const capability = new MuxCapabilityService({ store, emit: (p, payload, ids) => store.emitActivity(p, 'capability', 'decision', payload, ids) }, {
    'public-http-read': async args => { transportInputs.push(structuredClone(args)); return { ok: true, status: 200, body: 'Offline public-data fixture', finalUrl: args.url }; },
    'deterministic-math': deterministicMath,
  });
  const gateway = new TradingToolGateway({ emit: (p, payload, ids) => store.emitActivity(p, 'tool', 'runtime', payload, ids ?? {}) });
  gateway.bindCapability(async (scope, tool, args, allowedTools) => {
    const result = await capability.surfaceCall({ projectId: scope.projectId, jobId: scope.jobId, invocationId: scope.invocationId, officeId: scope.officeId,
      botId: '', seatRole: scope.seatRole, role: scope.role, workPackageId: scope.workPackageId, allowedTools }, tool, args);
    return { content: [{ type: 'text', text: JSON.stringify(result.result ?? null) }], ...(result.ok ? {} : { isError: true }) };
  });
  const calls: InvokeRequest[] = [], cancellers = new Map<string, () => void>();
  let forge: (req: InvokeRequest) => Promise<InvokeResult> = async req => reply(req, 'offline');
  const invoker = { async invoke(req: InvokeRequest) { calls.push(req); return forge(req); }, async cancel(id: string) { cancellers.get(id)?.(); }, async decide() {}, async preflight() {} };
  const runner = new MuxBotRunner({ store, capability, invoker: invoker as unknown as BotInvoker, coordinator: null, automationInterlock: () => {},
    tradingTools: createTradingRunnerToolsPort({ gateway, serverScript: () => 'offline-never-spawned.mjs' }), workspace: { projectPathFor: async () => dir }, emit: () => {} });
  return { dir, store, detail, capability, gateway, runner, calls, cancellers, transportInputs, setForge: (fn: typeof forge) => { forge = fn; } };
}

test('R12 exact retained R4 requests array fails at publicHttpRead before DNS or transport', async () => {
  let calls = 0;
  const result = await publicHttpRead(fixture.request.args, undefined, async () => { calls++; throw Error('forbidden'); });
  assert.deepEqual(result, { ok: false, error: 'invalid-url' }); assert.equal(calls, 0);
  const marker = parseCapabilityRequest(JSON.stringify({ mux_capability_request: fixture.request }))!;
  assert.deepEqual(marker.args, fixture.request.args);
  assert.deepEqual(nativeArgumentProvenance('public-http-read', marker.args).argumentKeys, ['requests']);
  output('EXACT_R4_REPRODUCTION.json', { passed: true, sourceRun: fixture.sourceRunId, sourceObligation: fixture.sourceObligationId, retainedArgs: fixture.request.args, parsed: marker, provenance: nativeArgumentProvenance('public-http-read', marker.args), result, networkCalls: calls });
});

test('R12 native schema is shared by discovery and validator; valid URL meaning survives marker and transport', async () => {
  const args = { url: 'https://8.8.8.8/a%2Fb?symbol=BTCUSDT&limit=20', method: 'HEAD' };
  const parsed = parseCapabilityRequest(JSON.stringify({ mux_capability_request: { capabilityId: 'public-http-read', args } }))!;
  assert.deepEqual(parsed.args, args);
  const seen: string[] = [];
  const hop: PublicHttpHop = async target => {
    seen.push(target.url.toString());
    const res = new EventEmitter() as any; res.statusCode = 200; res.headers = {}; res.destroy = () => {};
    return { res, connected: '8.8.8.8' };
  };
  assert.equal((await publicHttpRead(parsed.args, undefined, hop)).ok, true);
  assert.deepEqual(seen, [args.url]);
  assert.deepEqual(nativeInputContract('public-http-read')!.inputSchema, z.toJSONSchema(NATIVE_INPUT_SCHEMAS['public-http-read']));
  const schema = nativeInputContract('public-http-read')!.inputSchema as any;
  for (const url of ['https://8.8.8.8', 'HTTP://8.8.8.8', 'hTtPs://8.8.8.8/a']) {
    assert.equal(new RegExp(schema.properties.url.pattern).test(url), true);
    assert.equal(nativeInputError('public-http-read', { url }), null);
  }
  for (const input of [{}, { requests: [] }, { url: 1 }, { url: 'ftp://8.8.8.8' }, { url: 'https://8.8.8.8', method: 'POST' }, { ...args, headers: {} }])
    assert.notEqual(nativeInputError('public-http-read', input), null);
  output('PUBLIC_HTTP_SCHEMA_RESULTS.json', { passed: true, contract: nativeInputContract('public-http-read'), transportInput: seen, exactlyPreserved: true });
});

test('R12 provenance never contains credentials, query values, paths, unknown keys or nested secrets', () => {
  const secret = 'UNIQUE_PRIVATE_SENTINEL';
  for (const id of ['public-http-read', 'json-parse', 'deterministic-math']) {
    const args = { url: `https://user:${secret}@8.8.8.8/${secret}?api_key=${secret}`, text: secret, values: [secret], [secret]: secret, requests: [{ token: secret }] };
    const trace = JSON.stringify(nativeArgumentProvenance(id, args));
    assert.equal(trace.includes(secret), false); assert.equal(trace.includes('api_key'), false);
  }
});

async function graphScenario(mode: 'valid' | 'invalid', lane: 'tool' | 'marker' = 'tool') {
  const r = await rig(), p = r.detail.project.id;
  const observations: Record<string, unknown>[] = [];
  let originalOwner: string | null = null, obligationId = '', first: MuxNativeResult | undefined, second: MuxNativeResult | undefined, t1Turns = 0;
  r.setForge(async req => {
    const job = (await r.store.rawData()).jobs.at(-1)!;
    const st = job.route.find(s => s.invocationId === req.invocationId)!;
    if (st.stage === 'plan') return reply(req, fixture.managerPlan);
    if (req.expectedResultContract?.id === 'trading.journal') return reply(req, syntheticTradingJournal(job, r.store.invocationsOf(job.id)));
    if (req.expectedResultContract?.id === 'mux.review') return reply(req, { verdict: 'PASS', reasons: ['Synthetic independent review'] });
    if (st.taskId === 't1') {
      t1Turns++;
      originalOwner ??= req.bot.id; assert.equal(req.bot.id, originalOwner);
      const ctx: CapabilityRequestCtx = { projectId: p, jobId: job.id, invocationId: req.invocationId, officeId: req.bot.officeId, botId: req.bot.id, seatRole: 'analyst', role: 'quant', workPackageId: 't1', stepId: st.stepId };
      if (lane === 'marker') {
        if (t1Turns === 1) return reply(req, { mux_capability_request: fixture.request });
        const obligation = Object.values(job.workGraph!.obligations!)[0]!; obligationId = obligation.requestId;
        assert.ok(req.prompt.includes('CapabilityRecoveryNotice') || req.prompt.includes('Mux resolved'));
        if (t1Turns === 2) {
          first = obligation.result as MuxNativeResult;
          return reply(req, { mux_capability_request: { capabilityId: 'public-http-read', recoveryObligationId: obligationId, args: { url: 'https://8.8.8.8/offline', method: 'GET' } } });
        }
        second = obligation.result as MuxNativeResult;
        return reply(req, { analysis: 't1 integrates corrected read', intent: null });
      }
      assert.equal(req.toolSurface?.kind, 'codex-dynamic');
      if (req.toolSurface?.kind !== 'codex-dynamic') throw Error('missing tool surface');
      const surface = req.toolSurface.surface;
      const call = async (args: Record<string, unknown>) => JSON.parse((await surface.handle('mux_request_capability', args, { signal: req.signal, live: () => true })).text).result as MuxNativeResult;
      const list = await r.capability.list(ctx);
      assert.deepEqual(list.find(x => x.capabilityId === 'public-http-read')!.inputSchema, nativeInputContract('public-http-read')!.inputSchema);
      first = await call(fixture.request);
      assert.equal(first.error, 'invalid-url'); assert.equal(first.retryableByOwner, true); assert.equal(first.attempt, 1);
      obligationId = first.obligationId as string;
      const halfway = (await r.store.getJob(p, job.id)).job;
      const initial = halfway.workGraph!.obligations![obligationId]!;
      assert.equal(initial.status, 'unresolved'); assert.equal(initial.settledAt, null); assert.equal(initial.attempts, 1);
      assert.equal(halfway.workGraph!.escalations.length, 0);
      observations.push({ stage: 'recovery-notice', obligation: structuredClone(initial) });
      const wrong = await r.capability.request({ ...ctx, botId: 'foreign-owner' }, { capabilityId: 'public-http-read', recoveryObligationId: obligationId, args: { url: 'https://8.8.8.8' } });
      assert.equal(wrong.outcome, 'denied-by-policy');
      // Duplicate initial deliveries do not spend the correction budget.
      await Promise.all([call(fixture.request), call(fixture.request)]);
      assert.equal((await r.store.getJob(p, job.id)).job.workGraph!.obligations![obligationId]!.attempts, 1);
      const corrected = { capabilityId: 'public-http-read', recoveryObligationId: obligationId, args: mode === 'valid' ? { url: 'https://8.8.8.8/offline', method: 'GET' } : fixture.request.args };
      if (mode === 'invalid') {
        const wait = new Promise<InvokeResult>((_resolve, reject) => r.cancellers.set(req.invocationId, () => reject(new MuxBotInvokeError('cancelled', 'second input failure'))));
        // Attach rejection immediately while the capability settles.
        void wait.catch(() => {});
        second = await call(corrected);
        return wait;
      }
      const [a, b] = await Promise.all([call(corrected), call(corrected)]); second = a;
      assert.equal(a.ok, true); assert.deepEqual(a, b);
      assert.equal((await r.store.getJob(p, job.id)).job.workGraph!.obligations![obligationId]!.attempts, 2);
      return reply(req, { analysis: 't1 integrates corrected read', intent: null });
    }
    if (st.taskId === 't2') {
      assert.equal(job.workGraph!.packages.t1.state, 'completed');
      assert.ok(req.prompt.includes('t1 integrates corrected read'));
      observations.push({ stage: 't2-start', packageStates: structuredClone(job.workGraph!.packages) });
    }
    if (st.stage === 'decide') {
      assert.equal(mode, 'valid');
      const ready = evaluateDecisionReadiness(job, st, r.store.invocationsOf(job.id)); assert.equal(ready.ready, true);
      assert.deepEqual(ready.requiredPackageIds, ['challenge', 'quant', 'research', 'risk', 't1', 't2']);
      observations.push({ stage: 'manager-start', readiness: ready });
      return reply(req, { verdict: 'NO_TRADE', reason: 'Offline qualification', intent: null });
    }
    if (st.taskId === 'research') {
      req.hooks.onTool({ invocationId: req.invocationId, at: new Date().toISOString(), kind: 'generic', title: 'web_search', state: 'completed', output: JSON.stringify({ results: [{ url: 'https://primary.example/offline', title: 'Offline primary', page_last_modified: 1 }] }) });
      return reply(req, { generatedAt: 1, symbol: 'BTCUSDT', snapshotId: 'fixture-snapshot', horizon: '1d', sources: [{ url: 'https://primary.example/offline', title: 'Offline primary', publishedAt: 1, retrievedAt: 1, kind: 'recent', primary: true, claim: 'offline' }], catalysts: [], contradictoryEvidence: [], uncertainty: ['offline'], thesis: 'offline', invalidation: 'missing', entryLogic: 'none', exitLogic: 'none', riskNotes: ['Offline only'] });
    }
    if (st.taskId === 'challenge') return reply(req, { challenge: 'Offline challenge', contradictoryEvidence: [], supported: true });
    if (req.bot.seatRole === 'manager') return reply(req, { verdict: 'NO_TRADE', reason: 'Offline qualification', intent: null });
    if (req.bot.seatRole === 'reviewer') return reply(req, { verdict: 'PASS', reasons: ['offline'], evidenceSnapshotId: 'fixture-snapshot', intent: null });
    return reply(req, { analysis: 'Offline mature ' + st.taskId, intent: null });
  });
  try {
    const started = await r.runner.start({ projectId: p, clientRequestId: `r12-${mode}-${lane}`, objective: 'Offline R4 reproduction', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    const done = await completed(r.store, p, started.id);
    assert.deepEqual(done.dispatchPlan!.packets, fixture.packets, 'exact retained R4 packet graph');
    const obligations = Object.values(done.workGraph!.obligations!); assert.equal(obligations.length, 1);
    const obligation = obligations[0]!;
    assert.equal(obligation.requestId, fixture.sourceObligationId, 'exact R4 semantic identity preserved');
    assert.equal(obligation.requestId, obligationId); assert.equal(obligation.attempts, 2);
    assert.equal(obligation.sourceBotId, originalOwner);
    assert.deepEqual(obligation.attemptHistory!.map(x => x.status), ['failed', mode === 'valid' ? 'succeeded' : 'failed']);
    const invocations = r.store.invocationsOf(done.id);
    const events = (await r.store.rawData()).events.filter(e => e.jobId === done.id);
    if (mode === 'valid') {
      assert.equal(done.state, 'completed', JSON.stringify(done.error)); assert.equal(obligation.status, 'resolved');
      assert.equal(r.transportInputs.length, 1); assert.equal(done.workGraph!.escalations.length, 0);
      assert.equal(t1Turns, lane === 'tool' ? 1 : 3);
      assert.equal(invocations.filter(i => i.failureCode === 'capability-yield').length, 0);
      assert.equal(r.calls.filter(c => done.route.some(s => s.invocationId === c.invocationId && s.taskId === 't2')).length, 1);
      const service = new TradingService({ persistence: new JsonStore<TradingData>(join(r.dir, 'trading.json'), structuredClone(TRADING_BLANK)), store: r.store, runner: r.runner, gateway: r.gateway, venues: new TradingVenueRegistry([]) });
      await service.state(p);
      const d: TradingData = structuredClone(TRADING_BLANK);
      d.sessions.push({ jobId: done.id, projectId: p, environment: 'PAPER', snapshot: { id: 'fixture-snapshot', symbol: 'BTCUSDT' }, quant: {}, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null } as never);
      await (service as any).commit(d);
      const final = await service.prepare(p, done.id);
      assert.equal(final.sessions[0]!.verdict, 'NO_TRADE', final.sessions[0]!.reason ?? '');
      assert.equal(final.attempts.length, 0);
      assert.ok((await r.store.rawData()).events.some(e => e.jobId === done.id && e.payload.action === 'trading-journal-completed'));
      observations.push({ stage: 'journal', session: final.sessions[0] });
    } else {
      assert.equal(done.state, 'failed'); assert.equal(obligation.status, 'failed'); assert.equal(r.transportInputs.length, 0);
      assert.equal(done.workGraph!.escalations.filter(e => e.code === 'capability-failed').length, 1);
      assert.equal(evaluateDecisionReadiness(done, done.route.find(s => s.stage === 'decide')!, invocations).ready, false);
      assert.equal(r.calls.some(c => done.route.some(s => s.invocationId === c.invocationId && s.stage === 'decide')), false);
      const ctx: CapabilityRequestCtx = { projectId: p, jobId: done.id, invocationId: 'late-delivery', officeId: obligation.sourceOfficeId, botId: obligation.sourceBotId, seatRole: 'analyst', role: 'quant', workPackageId: 't1' };
      for (let i = 0; i < 100; i++) await r.capability.request(ctx, { capabilityId: 'public-http-read', args: { url: `https://8.8.8.8/no-third-${i}` } });
      const latest = (await r.store.getJob(p, done.id)).job;
      assert.equal(Object.keys(latest.workGraph!.obligations!).length, 1); assert.equal(latest.workGraph!.obligations![obligationId]!.attempts, 2);
      assert.equal(latest.workGraph!.escalations.filter(e => e.code === 'capability-failed').length, 1);
    }
    // Every replay cursor uses the last durable event snapshot, never final
    // obligations. Attempt two's pending state has no successful result.
    const prefixes = events.map((event, cursor) => {
      const projected = buildReplayDetail(r.detail, done, invocations, events, cursor).jobs[0]!.workGraph!.obligations?.[obligationId];
      const admitted = events.slice(0, cursor + 1).filter(e => e.payload.lifecycleVersion === 1 && e.payload.obligationId === obligationId && e.payload.record).at(-1)?.payload.record;
      if (admitted) assert.deepEqual(projected, admitted);
      else assert.ok(!projected || projected.result?.ok !== true);
      if (projected?.attemptHistory?.at(-1)?.status === 'pending') assert.notEqual(projected.result?.ok, true);
      return { cursor, action: event.payload.action, attempts: projected?.attempts ?? 0, status: projected?.status ?? 'absent', resultOk: projected?.result?.ok ?? null, history: projected?.attemptHistory?.map(a => ({ attempt: a.attempt, status: a.status, code: a.code })) ?? [] };
    });
    const result = { passed: true, lane, mode, historicalRun: fixture.sourceRunId, first, second, obligation, invocations, observations, done, events, t1Turns, realProviderTurns: 0, networkCalls: 0 };
    output(lane === 'marker' ? 'MARKER_RECOVERY_RESULTS.json' : mode === 'valid' ? 'INVALID_THEN_VALID_RESULTS.json' : 'INVALID_TWICE_RESULTS.json', result);
    if (mode === 'valid' && lane === 'tool') {
      output('OBLIGATION_IDENTITY_RESULTS.json', { passed: true, historical: fixture.sourceObligationId, actual: obligation.requestId, attempts: obligation.attemptHistory, obligations: obligations.length });
      output('OWNER_RESUME_RESULTS.json', { passed: true, owner: originalOwner, t1Turns, sameInvocationContinuation: true, duplicatedCompletion: false });
      output('GRAPH_CONTINUATION_RESULTS.json', { passed: true, observations, graph: done.workGraph, decision: done.workGraph!.decisions });
      output('REPLAY_CAPABILITY_ATTEMPT_RESULTS.json', { passed: true, prefixes });
    }
  } finally { await r.runner.shutdown(); await r.gateway.dispose(); }
}

test('R12 exact R4 invalid then valid: same owner/obligation, concurrent dedupe, t1/t2/Manager/journal progress', () => graphScenario('valid'));
test('R12 exact R4 invalid twice: one escalation, no third attempt across 100 changed-argument deliveries, Manager blocked', () => graphScenario('invalid'));
test('R12 marker lane: bounded correction and one result integration by original owner', () => graphScenario('valid', 'marker'));

test('R12 correction whitelist excludes side effects and transport/policy errors; Terminal law remains separate', async () => {
  for (const id of ['execution', 'order-submission', 'human-approval', 'withdrawal', 'transfer', 'filesystem-write', 'admin', 'secrets']) assert.equal(nativeInputContract(id), undefined);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'execution' }, { seatRole: 'executor' }), false);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'quant' }, { seatRole: 'analyst' }), true);
  for (const args of [{ url: 'http://127.0.0.1' }, { url: 'http://169.254.169.254' }, { url: 'http://localhost' }]) {
    const result = await publicHttpRead(args, undefined, async () => { throw Error('denied targets must not reach transport'); });
    assert.equal(result.ok, false); assert.equal(nativeInputError('public-http-read', args), null);
  }
  assert.equal(nativeInputError('deterministic-math', { op: 'mean', values: '1,2' }), 'invalid-values');
  assert.equal(nativeInputError('json-parse', {}), 'empty-input');
});

function resolverFixture(executors: Record<string, MuxNativeExecutor>, specs?: unknown[]) {
  const bot = fixture.bots.find(b => b.seatRole === 'analyst')!;
  const ctx: CapabilityRequestCtx = { projectId: fixture.project.id, jobId: 'offline', invocationId: 'offline-owner', officeId: bot.officeId, botId: bot.id, seatRole: 'analyst', role: 'quant', workPackageId: 't1', stepId: 's2102' };
  const job: any = { id: ctx.jobId, projectId: ctx.projectId, dispatchPlan: { packets: fixture.packets },
    snapshot: { bots: { [bot.id]: bot } }, route: [{ stepId: ctx.stepId, invocationId: ctx.invocationId, botId: ctx.botId, officeId: ctx.officeId, taskId: 't1', kind: 'invoke', stage: 'execute', status: 'completed' }], routeRevision: 0,
    workGraph: { obligations: {}, assist: {}, escalations: [] } };
  const events: Record<string, unknown>[] = [], wakes: string[] = [];
  let text = '';
  const store = { projectDetail: async () => ({ project: specs ? { ...fixture.project, workGraph: { ...fixture.project.workGraph, capabilities: specs } } : fixture.project, offices: fixture.offices, bots: fixture.bots }),
    getJob: async () => ({ job }), invocationsOf: () => [{ id: ctx.invocationId, stepId: ctx.stepId, botId: ctx.botId, resultText: text }],
    mutateJob: async <T>(_p: string, _j: string, fn: (j: any) => T) => fn(job) };
  const create = () => new MuxCapabilityService({ store: store as never, emit: async (_p, event) => { events.push(event); } }, executors);
  const service = create(); service.observeInvocation(ctx.invocationId, reason => wakes.push(reason));
  return { ctx, job, store, events, wakes, service, create, setText: (value: string) => { text = value; } };
}

for (const [id, bad, good] of [
  ['deterministic-math', { op: 'mean', values: '1,2' }, { op: 'mean', values: [1, 2] }],
  ['deterministic-math', { op: 'pct_change', values: [0, 2] }, { op: 'pct_change', values: [1, 2] }],
  ['json-parse', {}, { text: '{"a":1}', select: 'a' }],
  ['json-parse', { text: '{"a":1}', select: '!!!' }, { text: '{"a":1}', select: 'a' }],
  ['public-http-read', { url: 'https://8.8.8.8', method: 'POST' }, { url: 'https://8.8.8.8', method: 'GET' }],
] as const) test(`R12 generic ${id} ${nativeInputError(id, bad)} input correction survives service recreation on the same durable obligation`, async () => {
  const r = resolverFixture({ 'deterministic-math': deterministicMath, 'json-parse': muxJsonParse, 'public-http-read': () => ({ ok: true }) });
  const first = await r.service.request(r.ctx, { capabilityId: id, args: bad });
  assert.equal(first.outcome, 'resolved-mux-native'); if (first.outcome !== 'resolved-mux-native') return;
  assert.equal(first.result.retryableByOwner, true); assert.equal(r.wakes.length, 0);
  const recreated = r.create();
  const second = await recreated.request(r.ctx, { capabilityId: id, recoveryObligationId: first.obligationId, args: good });
  assert.equal(second.outcome, 'resolved-mux-native'); if (second.outcome !== 'resolved-mux-native') return;
  assert.equal(second.result.ok, true); assert.equal(second.obligationId, first.obligationId);
  assert.equal(Object.keys(r.job.workGraph.obligations).length, 1);
  const same = await recreated.request(r.ctx, { capabilityId: id, args: good }); assert.deepEqual(same, second);
  assert.equal(r.job.workGraph.obligations[first.obligationId].attempts, 2);
});

for (const id of ['execution', 'order-submission', 'human-approval', 'withdrawal', 'transfer', 'filesystem-write', 'admin', 'secrets'])
  test(`R12 ${id} cannot acquire the safe utility correction path even when registry labels it native`, async () => {
    let executed = 0;
    const r = resolverFixture({ [id]: () => { executed++; return { ok: false, error: 'invalid-url' }; } }, [{ id, owner: 'mux-native', delegable: true, effect: 'READ_ONLY' }]);
    const result = await r.service.request(r.ctx, { capabilityId: id, args: {} });
    assert.equal(result.outcome, 'denied-by-policy'); assert.equal(executed, 0);
    assert.equal(Object.values(r.job.workGraph.obligations).some((o: any) => o.inputRecovery !== undefined), false);
  });

test('R12 timeout/SSRF failures do not enter input recovery or execute again', async () => {
  for (const error of ['timeout', 'domain-not-allowed', 'denied-address', 'ip-mismatch', 'redirect-limit']) {
    let executed = 0;
    const r = resolverFixture({ 'public-http-read': () => { executed++; return { ok: false, error }; } });
    const req = { capabilityId: 'public-http-read', args: { url: 'https://8.8.8.8' } };
    await r.service.request(r.ctx, req); await r.create().request(r.ctx, req);
    assert.equal(executed, 1); assert.equal(r.job.workGraph.escalations.length, 1);
    assert.equal(Object.values(r.job.workGraph.obligations).some((o: any) => o.inputRecovery !== undefined), false);
  }
});

test('R12 malformed transport envelope fails closed; raw marker argument provenance remains secret-safe', async () => {
  const r = resolverFixture({ 'public-http-read': () => { throw Error('must not execute'); } });
  const rejected = await r.service.surfaceCall(r.ctx, 'mux_request_capability', { capabilityId: 'public-http-read', args: [{ url: 'https://8.8.8.8?token=secret-value' }] });
  assert.equal(rejected.ok, false);
  assert.equal(Object.keys(r.job.workGraph.obligations).length, 0, 'invalid envelopes never become a different capability request');
  assert.equal(JSON.stringify(r.events).includes('secret-value'), false);
  const marker = parseCapabilityRequest(JSON.stringify({ mux_capability_request: { capabilityId: 'public-http-read', args: [{ url: 'https://8.8.8.8?token=secret-value' }] } }))!;
  await r.service.request(r.ctx, marker);
  const markerTrace = r.events.filter(e => e.action === 'capability-requested').at(-1)!.argumentProvenance as any;
  assert.equal(markerTrace.raw.inputType, 'array'); assert.equal(markerTrace.parsed.inputType, 'object');
  assert.equal(JSON.stringify(r.events).includes('secret-value'), false);
});

test('R12 re-emitting the same marker cannot create a second owner resume or spend another attempt', async () => {
  const r = resolverFixture({ 'public-http-read': () => { throw Error('invalid input cannot execute'); } });
  r.setText(JSON.stringify({ mux_capability_request: fixture.request }));
  const runner = new MuxBotRunner({ store: r.store, capability: r.service } as never) as any;
  runner.mutateJob = async (_id: string, fn: (j: unknown) => unknown) => fn(r.job);
  const active = { projectId: r.ctx.projectId, detail: await r.store.projectDetail() };
  const step = r.job.route[0], packet = fixture.packets.find(p => p.taskId === 't1');
  for (let i = 0; i < 20; i++) await runner.maybeAssist(active, r.job, step, packet);
  assert.equal(r.job.route.length, 2);
  const o = Object.values(r.job.workGraph.obligations)[0] as any;
  assert.deepEqual(o.markerResumeAttempts, [1]); assert.equal(o.attempts, 1);
});
