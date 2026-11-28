import test from 'node:test';
import { syntheticNativeReply as reply, syntheticResearchEvidence, syntheticTradingJournal } from './synthetic-native-result-fixture.js';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MUXBOT_BLANK, MuxBotStore, type MuxBotData } from './store.js';
import { MuxBotRunner, isForbiddenHelperActivity } from './runner.js';
import { MuxBotInvokeError, type BotInvoker, type InvokeRequest, type InvokeResult } from './invoker.js';
import { MuxCapabilityService, compileAssistanceScope, type CapabilityRequestCtx } from './capability.js';
import { compileHelperPolicy } from './assistance-policy.js';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { createTradingRunnerToolsPort } from '../trading/runner-port.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import { TradingVenueRegistry } from '../trading/venue.js';

const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
const output = (name: string, value: unknown) => {
  const dir = process.env.MUX_R8_EVIDENCE_DIR;
  if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), JSON.stringify(value, null, 2)); }
};
async function completed(store: MuxBotStore, p: string, id: string) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const { job } = await store.getJob(p, id);
    if (terminal.has(job.state)) { await new Promise(r => setTimeout(r, 25)); return (await store.getJob(p, id)).job; }
    await new Promise(r => setTimeout(r, 10));
  }
  throw Error('Deterministic runner did not settle');
}
async function rig(executors?: ConstructorParameters<typeof MuxCapabilityService>[1]) {
  const dir = mkdtempSync(join(tmpdir(), 'mux-r8-'));
  const store = new MuxBotStore(new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'mux.json'), { version: 1, data: structuredClone(MUXBOT_BLANK) }), {});
  let detail = await store.createProject({ requestId: 'r8-project', name: 'R8 Offline Studio', templateId: 'trading', workspaceRef: { kind: 'registry', projectId: 'offline-fixture', label: 'Offline temporary workspace' } });
  for (const b of detail.bots.filter(b => b.engineKind !== 'coordinator'))
    await store.updateBot({ projectId: detail.project.id, botId: b.id, name: b.name, seatRole: b.seatRole,
      engineKind: 'provider', providerId: b.seatRole === 'researcher' || b.seatRole === 'reviewer' ? 'muse' : 'codex', connectionId: 'fake-connection', modelId: 'fake-model', enabled: true });
  detail = await store.projectDetail(detail.project.id);
  const capability = new MuxCapabilityService({ store, emit: (p, payload, ids) => store.emitActivity(p, 'capability', 'decision', payload, ids) }, executors);
  const gateway = new TradingToolGateway({ emit: (p, payload, ids) => store.emitActivity(p, 'tool', 'runtime', payload, ids ?? {}) });
  gateway.bindCapability(async (scope, tool, args, allowedTools) => {
    const result = await capability.surfaceCall({ projectId: scope.projectId, jobId: scope.jobId, invocationId: scope.invocationId, officeId: scope.officeId,
      botId: '', seatRole: scope.seatRole, role: scope.role, workPackageId: scope.workPackageId, allowedTools }, tool, args);
    return { content: [{ type: 'text', text: JSON.stringify(result.result ?? null) }], ...(result.ok ? {} : { isError: true }) };
  });
  const calls: InvokeRequest[] = [];
  const cancellers = new Map<string, () => void>();
  let forge: (req: InvokeRequest) => Promise<InvokeResult>;
  const invoker = { async invoke(req: InvokeRequest) { calls.push(req); return forge(req); }, async cancel(id: string) { cancellers.get(id)?.(); }, async decide() {}, async preflight() {} };
  const runner = new MuxBotRunner({ store, capability, invoker: invoker as unknown as BotInvoker, coordinator: null, automationInterlock: () => {},
    tradingTools: createTradingRunnerToolsPort({ gateway, serverScript: () => 'offline-never-spawned.mjs' }), workspace: { projectPathFor: async () => dir }, emit: () => {} });
  return { dir, store, detail, capability, gateway, runner, calls, cancellers, setForge: (fn: typeof forge) => { forge = fn; } };
}

test('R8: live-turn assistance yields, both exact Research helpers return, same Quant resumes, reviewer waits and NO_TRADE journals', async () => {
  const r = await rig();
  const p = r.detail.project.id;
  const researchOffice = r.detail.bots.find(b => b.seatRole === 'researcher')!.officeId;
  let requested = false;
  let resumed = false;
  const snapshots: Record<string, unknown>[] = [];
  const sources = ['https://primary.example/btc', 'https://independent.example/btc'];
  r.setForge(async req => {
    const j = (await r.store.getJob(p, (await r.store.rawData()).jobs.at(-1)!.id)).job;
    const st = j.route.find(s => s.invocationId === req.invocationId)!;
    if (req.expectedResultContract?.id === 'trading.journal') return reply(req, syntheticTradingJournal(j, r.store.invocationsOf(j.id)));
    if (st.stage === 'plan') {
      const graph = r.detail.project.workGraph!;
      return reply(req, { objective: 'Offline failed-run shape', acceptanceCriteria: [], packets: [
        ...graph.packets.filter(x => ['research', 'quant'].includes(x.taskId)),
        { taskId: 't2', title: 'Independent Risk Review', instructions: 'Review mature Research and Quant', required: true, allowedOfficeIds: [researchOffice], preferredOfficeId: researchOffice, seatRole: 'reviewer', capability: 'review', dependsOnTaskIds: ['quant'], completionCriteria: [] },
      ] });
    }
    if (req.assistancePolicy !== undefined) {
      assert.equal(req.bot.seatRole, 'researcher');
      assert.equal(req.bot.officeId, researchOffice);
      assert.deepEqual(req.assistancePolicy.nativeTools, ['web_search']);
      assert.equal(req.assistancePolicy.filesystem, 'DENY_ALL');
      assert.equal(req.toolSurface?.kind, 'muse-mcp');
      if (req.toolSurface?.kind === 'muse-mcp') assert.deepEqual(req.toolSurface.nativeToolset, ['web_search']);
      assert.equal(req.workspacePath, null);
      req.hooks.onTool({ invocationId: req.invocationId, at: new Date().toISOString(), kind: 'generic', title: 'web_search', state: 'completed', output: JSON.stringify({ results: sources.map(url => ({ url, title: 'Offline source', page_last_modified: 1 })) }) });
      return reply(req, { verified: true, sources, evidence: req.prompt.includes('source-verification') ? 'source verification result' : 'public research result' });
    }
    if (st.taskId === 'quant' && !requested) {
      requested = true;
      assert.equal(req.toolSurface?.kind, 'codex-dynamic');
      if (req.toolSurface?.kind !== 'codex-dynamic') throw Error('No bounded capability surface');
      const surface = req.toolSurface.surface;
      const wait = new Promise<InvokeResult>((_resolve, reject) => r.cancellers.set(req.invocationId, () => reject(new MuxBotInvokeError('cancelled', 'yield fixture'))));
      void wait.catch(() => undefined); // cancellation can precede both tool responses
      await Promise.all(['public-research', 'source-verification'].map(capabilityId => surface.handle('mux_request_capability', { capabilityId, purpose: `Verify ${capabilityId}`, args: { symbol: 'BTCUSDT', sources } }, { signal: req.signal, live: () => true })));
      const current = (await r.store.getJob(p, j.id)).job;
      snapshots.push({ at: 'parent-still-running', requests: Object.values(current.workGraph!.assist!).map(a => ({ id: a.assistanceId, state: a.state, sourceInvocation: a.sourceInvocationId })) });
      // This promise NEVER naturally completes. The regression cannot pass
      // by falling through the old after-completed-step-only route.
      return wait;
    }
    if (st.taskId === 'quant') {
      const requests = Object.values(j.workGraph!.assist!);
      assert.equal(requests.length, 2);
      assert.ok(requests.every(a => a.state === 'completed' && a.returned && a.resultInvocationId));
      for (const a of requests) { assert.equal(req.bot.id, a.sourceBotId); assert.ok(req.prompt.includes(a.assistanceId)); assert.ok(req.prompt.includes(a.resultSummary!)); }
      resumed = true;
      return reply(req, { analysis: 'Quant integrates both scoped durable results', intent: null });
    }
    if (st.taskId === 'research') {
      req.hooks.onTool({ invocationId: req.invocationId, at: new Date().toISOString(), kind: 'generic', title: 'web_search', state: 'completed', output: JSON.stringify({ results: sources.map(url => ({ url, title: 'Offline source', page_last_modified: 1 })) }) });
      return reply(req, { generatedAt: 1, symbol: 'BTCUSDT', snapshotId: 'fixture-snapshot', horizon: '1d', sources: sources.map(url => ({ url, title: 'Offline source', publishedAt: 1, retrievedAt: 1, kind: 'recent', primary: true, claim: 'fixture fact' })), catalysts: [], contradictoryEvidence: [], uncertainty: ['Deterministic fixture, no live data'], thesis: 'offline', invalidation: 'missing evidence', entryLogic: 'none', exitLogic: 'none', riskNotes: ['No trading authority requested'] });
    }
    if (req.bot.seatRole === 'reviewer') {
      assert.equal(resumed, true, 'reviewer cannot run while Quant waits for assistance');
      const packet = j.dispatchPlan!.packets.find(x => x.taskId === st.taskId)!;
      assert.ok(packet.dependsOnTaskIds.includes('research') && packet.dependsOnTaskIds.includes('quant'));
      assert.ok(req.prompt.includes('Packet research · invocation') && req.prompt.includes('Packet quant · invocation'));
      assert.ok(req.prompt.includes('Quant integrates both scoped durable results'));
      snapshots.push({ at: 'review-start', taskId: st.taskId, dependencies: packet.dependsOnTaskIds, packageStates: j.workGraph!.packages });
      return reply(req, req.expectedResultContract?.id === 'mux.review'
        ? { verdict: 'PASS', reasons: ['offline mature evidence'] }
        : { verdict: 'PASS', reasons: ['offline mature evidence'], evidenceSnapshotId: 'fixture-snapshot', intent: null });
    }
    if (st.taskId === 'challenge') return reply(req, { challenge: 'offline challenge', contradictoryEvidence: [], supported: true });
    if (req.bot.seatRole === 'manager') {
      assert.ok(r.calls.some(c => c.bot.seatRole === 'reviewer'));
      for (const task of ['research', 'quant', 'challenge', 'risk', 't2']) assert.ok(req.prompt.includes(`Packet ${task} · invocation`), `Manager mandatory mature ${task}`);
      return reply(req, { verdict: 'NO_TRADE', reason: 'Offline qualification; no execution requested', intent: null });
    }
    throw Error(`Unexpected invocation ${st.taskId}/${st.stage}`);
  });
  try {
    const job = await r.runner.start({ projectId: p, clientRequestId: 'r8-exact', objective: 'Offline assistance exact-run qualification', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    const done = await completed(r.store, p, job.id);
    assert.equal(done.state, 'completed', JSON.stringify(done.error));
    assert.equal(resumed, true);
    const records = Object.values(done.workGraph!.assist!);
    assert.equal(records.length, 2);
    assert.equal(done.route.filter(s => s.taskId === 'quant' && s.assistanceId && s.stage === 'execute').length, 1, 'one owner resume after both helpers');
    const invocations = r.store.invocationsOf(job.id);
    assert.equal(invocations.filter(i => i.failureCode === 'capability-yield').length, 1, 'original provider cancellation is recorded truthfully');
    const d: TradingData = structuredClone(TRADING_BLANK);
    d.sessions.push({ jobId: job.id, projectId: p, environment: 'PAPER', snapshot: { id: 'fixture-snapshot', symbol: 'BTCUSDT' }, quant: {}, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null } as never);
    const service = new TradingService({ persistence: new JsonStore<TradingData>(join(r.dir, 'trading.json'), structuredClone(TRADING_BLANK)), store: r.store, runner: r.runner, gateway: r.gateway, venues: new TradingVenueRegistry([]) });
    await service.state(p); // initialize restart reconciliation before seeding this fresh fixture session
    await (service as unknown as { commit(value: TradingData): Promise<void> }).commit(d);
    const final = await service.prepare(p, job.id);
    assert.equal(final.sessions[0]!.verdict, 'NO_TRADE', final.sessions[0]!.reason ?? 'no reason');
    assert.equal(final.sessions[0]!.review, 'PASS', 'NO_TRADE journal retains completed pre-decision independent review');
    assert.equal(final.attempts.length, 0);
    const events = (await r.store.rawData()).events.filter(e => e.jobId === job.id);
    assert.ok(events.some(e => e.payload.action === 'trading-journal-completed'));
    const data = { passed: true, deterministicProviderFakes: true, productionRunnerStoreOfficeLayer: true, realProviderTurns: 0, orders: 0, job: done, invocations, snapshots, journal: final.sessions[0], events };
    output('OFFLINE_EXACT_RUN_RESULTS.json', data);
    output('ASSISTANCE_ROUTING_RESULTS.json', { passed: true, records, routingEvents: events.filter(e => ['assistance-requested', 'assistance-routed', 'helper-started'].includes(String(e.payload.action))) });
    output('ASSISTANCE_RETURN_RESUME_RESULTS.json', { passed: true, records, parent: 'quant', originalYield: invocations.filter(i => i.failureCode === 'capability-yield'), resumes: done.route.filter(s => s.taskId === 'quant' && s.assistanceId), events: events.filter(e => ['result-returned', 'assistance-completed', 'capability-owner-yielded'].includes(String(e.payload.action))) });
  } finally { await r.runner.shutdown(); await r.gateway.dispose(); }
});

test('R8: one native semantic timeout survives 250 scheduler retries without attempts, obligations or escalation churn', async () => {
  const r = await rig();
  r.setForge(async req => {
    const job = (await r.store.rawData()).jobs.at(-1)!;
    const step = job.route.find(s => s.invocationId === req.invocationId)!;
    if (step.stage === 'plan') return reply(req, { objective: 'Synthetic timeout graph', packets: r.detail.project.workGraph!.packets });
    if (req.expectedResultContract?.id === 'trading.research') return reply(req, syntheticResearchEvidence());
    if (req.expectedResultContract?.id === 'trading.quant') return reply(req, { analysis: 'Synthetic Quant', intent: null });
    if (req.expectedResultContract?.id === 'trading.challenge') return reply(req, { challenge: 'Synthetic challenge', contradictoryEvidence: [], supported: true });
    if (req.expectedResultContract?.id === 'trading.risk') return reply(req, { verdict: 'PASS', reasons: ['Synthetic risk review'], evidenceSnapshotId: 'fixture-snapshot', intent: null });
    if (req.expectedResultContract?.id === 'mux.review') return reply(req, { verdict: 'PASS', reasons: ['Synthetic independent review'] });
    if (req.expectedResultContract?.id === 'trading.decision') return reply(req, { verdict: 'NO_TRADE', reason: 'Synthetic timeout setup', intent: null });
    if (req.expectedResultContract?.id === 'trading.journal') return reply(req, syntheticTradingJournal(job, r.store.invocationsOf(job.id)));
    return reply(req, 'Synthetic work complete');
  });
  // A durable production Store job; requests execute outside a running
  // provider so 250 explicit ticks can challenge terminal deduplication.
  const job = await r.runner.start({ projectId: r.detail.project.id, clientRequestId: 'r8-churn', objective: 'offline', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  await completed(r.store, r.detail.project.id, job.id);
  let attempts = 0;
  const svc = new MuxCapabilityService({ store: r.store, emit: (p, payload, ids) => r.store.emitActivity(p, 'capability', 'decision', payload, ids) }, { 'public-http-read': async () => { attempts++; return { ok: false, error: 'timeout' }; } });
  const quant = r.detail.bots.find(b => b.seatRole === 'analyst')!;
  const ctx: CapabilityRequestCtx = { projectId: r.detail.project.id, jobId: job.id, invocationId: 'fake-tick', officeId: quant.officeId, botId: quant.id, seatRole: 'analyst', role: 'quant', workPackageId: 'quant' };
  for (let tick = 0; tick < 250; tick++) await svc.request({ ...ctx, invocationId: `fake-tick-${tick}`, stepId: `tick-${tick}` }, { capabilityId: 'public-http-read', purpose: `Retry provider wording ${tick}`, args: { url: 'https://offline.example/evidence', method: 'GET' } });
  const after = (await r.store.getJob(ctx.projectId, job.id)).job;
  const obligations = Object.values(after.workGraph!.obligations!);
  const escalations = after.workGraph!.escalations.filter(e => e.code === 'capability-failed');
  assert.equal(attempts, 1);
  assert.equal(obligations.length, 1);
  assert.equal(obligations[0]!.status, 'failed');
  assert.equal(obligations[0]!.attempts, 1);
  assert.equal(escalations.length, 1);
  const stable = JSON.stringify(after.workGraph);
  const recreated = new MuxCapabilityService({ store: r.store, emit: async () => {} }, { 'public-http-read': async () => { attempts++; throw Error('retry must never execute'); } });
  await recreated.request(ctx, { capabilityId: 'public-http-read', args: { method: 'GET', url: 'https://offline.example/evidence' } });
  assert.equal(attempts, 1, 'restart cannot reset a terminal attempt');
  assert.equal(JSON.stringify((await r.store.getJob(ctx.projectId, job.id)).job.workGraph), stable);
  // Budget overflow is one durable sentinel and one equivalent escalation.
  await r.store.mutateJob(ctx.projectId, job.id, j => {
    for (let n = 1; n < MUXBOT_LIMITS.maxObligationsPerJob; n++) j.workGraph!.obligations![`seed-${n}`] = { ...obligations[0]!, requestId: `seed-${n}`, semanticKey: `seed-${n}` };
  });
  for (let tick = 0; tick < 100; tick++) await recreated.request(ctx, { capabilityId: 'public-http-read', args: { url: `https://offline.example/new-${tick}` } });
  const budget = (await r.store.getJob(ctx.projectId, job.id)).job.workGraph!;
  assert.equal(Object.values(budget.obligations!).filter(o => o.capabilityId === 'obligation-budget-exhausted').length, 1);
  assert.equal(budget.escalations.filter(e => e.code === 'obligation-budget-exhausted').length, 1);
  assert.equal(attempts, 1);
  output('OBLIGATION_CHURN_RESULTS.json', { passed: true, extendedTicks: 250, budgetTicks: 100, attempts, timeoutObligations: obligations, timeoutEscalations: escalations, budgetObligation: budget.obligations!.budget_quant, budgetEscalations: budget.escalations.filter(e => e.code === 'obligation-budget-exhausted'), realProviderTurns: 0, orders: 0 });
  await r.runner.shutdown(); await r.gateway.dispose();
});

test('R8: helper web search requires explicit scope AND role; every other native family remains closed', () => {
  const scope = { ...compileAssistanceScope(undefined, { parentWorkPackageId: 'quant' }), allowNativeTools: ['web_search', 'shell'] };
  assert.deepEqual(compileHelperPolicy('muse', scope, [], [])!.nativeTools, []);
  assert.deepEqual(compileHelperPolicy('muse', scope, [], ['web_search', 'shell'])!.nativeTools, ['web_search']);
  assert.equal(compileHelperPolicy('muse', { ...scope, allowedNetworkHosts: ['only.example'] }, [], ['web_search']), null);
  assert.equal(compileHelperPolicy('muse', scope, [], ['web_search'], true), null, 'workspace allowlists cannot be widened by native search');
  assert.equal(isForbiddenHelperActivity({ kind: 'web_search', title: 'web_search' }, scope), false);
  assert.equal(isForbiddenHelperActivity({ kind: 'generic', title: 'web_search' }, scope), false, 'actual Muse receipt shape');
  for (const kind of ['terminal', 'browser', 'image_generation', 'collab_agent', 'deep_research', 'unknown']) assert.equal(isForbiddenHelperActivity({ kind }, scope), true);
});

test('R8: concurrent equivalent native requests share the scoped result, never the oversized raw value', async () => {
  const scope = { ...compileAssistanceScope(undefined, { parentWorkPackageId: 'owner' }), allowNativeUtilities: true, allowedCapabilities: ['public-http-read'], maxResultBytes: 100 };
  const job = { id: 'job', dispatchPlan: { packets: [] }, route: [], workGraph: { obligations: {}, assist: { helper: { assistanceId: 'helper', scope } }, escalations: [] } } as unknown as import('../../muxbot/contracts.js').MuxBotJob;
  let attempts = 0;
  const svc = new MuxCapabilityService({ store: {
    projectDetail: async () => ({ project: null, offices: [], bots: [] }), getJob: async () => ({ job }), invocationsOf: () => [],
    mutateJob: async (_p, _j, change) => change(job),
  }, emit: async () => {} }, { 'public-http-read': async () => { attempts++; await new Promise(resolve => setTimeout(resolve, 20)); return { ok: true, text: 'x'.repeat(1000) }; } });
  const ctx: CapabilityRequestCtx = { projectId: 'p', jobId: 'job', invocationId: 'fake-helper', officeId: 'office', botId: 'bot', seatRole: 'researcher', role: null, workPackageId: 'helper', assistanceId: 'helper' };
  const answers = await Promise.all(Array.from({ length: 20 }, () => svc.request(ctx, { capabilityId: 'public-http-read', args: { url: 'https://offline.example/' } })));
  assert.equal(attempts, 1);
  for (const answer of answers) {
    assert.equal(answer.outcome, 'resolved-mux-native');
    if (answer.outcome === 'resolved-mux-native') assert.deepEqual(answer.result, { ok: false, error: 'assistance-result-too-large' });
  }
  assert.equal(Object.keys(job.workGraph!.obligations!).length, 1);
  assert.equal(job.workGraph!.escalations.length, 1);
});

test('R8: live-turn HTTP timeout yields to a terminal blocker and cannot start dependent review or synthesis', async () => {
  let attempts = 0;
  const r = await rig({ 'public-http-read': async () => { attempts++; return { ok: false, error: 'timeout' }; } });
  r.setForge(async req => {
    const j = (await r.store.rawData()).jobs.at(-1)!;
    const st = j.route.find(s => s.invocationId === req.invocationId)!;
    if (st.stage === 'plan') return reply(req, { objective: 'Synthetic HTTP timeout', packets: r.detail.project.workGraph!.packets });
    if (st.taskId === 'quant') {
      if (req.toolSurface?.kind !== 'codex-dynamic') throw Error('No capability surface');
      const wait = new Promise<InvokeResult>((_resolve, reject) => r.cancellers.set(req.invocationId, () => reject(new MuxBotInvokeError('cancelled', 'terminal blocker fixture'))));
      void wait.catch(() => undefined);
      await req.toolSurface.surface.handle('mux_request_capability', { capabilityId: 'public-http-read', purpose: 'Required evidence', args: { url: 'https://offline.example/timeout' } }, { signal: req.signal, live: () => true });
      return wait;
    }
    if (req.expectedResultContract?.id === 'trading.research') return reply(req, syntheticResearchEvidence());
    if (req.expectedResultContract?.id === 'trading.challenge') return reply(req, { challenge: 'Synthetic challenge', contradictoryEvidence: [], supported: true });
    if (req.expectedResultContract?.id === 'mux.review') return reply(req, { verdict: 'PASS', reasons: ['Synthetic independent review'] });
    return reply(req, 'Research completed');
  });
  try {
    const job = await r.runner.start({ projectId: r.detail.project.id, clientRequestId: 'r8-live-timeout', objective: 'offline timeout', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
    const done = await completed(r.store, r.detail.project.id, job.id);
    assert.equal(done.state, 'failed');
    assert.equal(attempts, 1);
    assert.equal(done.workGraph!.escalations.filter(e => e.code === 'capability-failed').length, 1);
    assert.equal(r.calls.filter(c => c.bot.seatRole === 'reviewer').length, 0);
    assert.equal(r.calls.filter(c => c.bot.seatRole === 'manager').length, 1, 'only the initial planning turn may run');
    const count = r.calls.length;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(r.calls.length, count, 'the terminal scheduler does not spin');
    output('OBLIGATION_TIMEOUT_RUNNER_RESULTS.json', { passed: true, attempts, providerFakes: r.calls.length, realProviderTurns: 0, orders: 0, job: done });
  } finally { await r.runner.shutdown(); await r.gateway.dispose(); }
});

test('R8: current persisted Trading graph backfill is additive and idempotent; seats and historical runs remain exact', async () => {
  const r = await rig();
  r.setForge(async req => reply(req, ''));
  const job = await r.runner.start({ projectId: r.detail.project.id, clientRequestId: 'r8-history', objective: 'offline history', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  await completed(r.store, r.detail.project.id, job.id);
  await (r.store as unknown as { mutate(change: (data: MuxBotData) => void): Promise<void> }).mutate(d => {
    const p = d.projects.find(p => p.id === r.detail.project.id)!;
    p.workGraph = { ...p.workGraph!, packets: p.workGraph!.packets.filter(x => x.taskId !== 'risk').map(x => ({ ...x, dependsOnTaskIds: x.dependsOnTaskIds.filter(id => id !== 'risk') })),
      capabilities: p.workGraph!.capabilities!.map(c => { const { scope: _scope, ...legacy } = c; return legacy; }) };
  });
  const before = structuredClone(await r.store.rawData());
  const result = await r.store.upgradeProjectWorkGraph(r.detail.project.id);
  assert.equal(result.state, 'upgraded');
  const first = structuredClone(await r.store.rawData());
  assert.deepEqual(first.bots, before.bots);
  assert.deepEqual(first.jobs, before.jobs);
  assert.deepEqual(first.invocations, before.invocations);
  assert.deepEqual(first.offices, before.offices);
  const p = first.projects.find(p => p.id === r.detail.project.id)!;
  assert.deepEqual(p.workGraph!.packets.find(x => x.taskId === 'risk')!.dependsOnTaskIds, ['research', 'quant']);
  assert.deepEqual(p.workGraph!.capabilities!.find(c => c.id === 'public-research')!.scope!.allowNativeTools, ['web_search']);
  assert.equal((await r.store.upgradeProjectWorkGraph(r.detail.project.id)).state, 'current');
  const second = await r.store.rawData();
  assert.deepEqual(second.projects, first.projects);
  output('ASSISTANCE_REVIEW_MIGRATION_RESULTS.json', { passed: true, migration: result, idempotent: true, seatsUnchanged: true, officesUnchanged: true, historicalJobsUnchanged: true, historicalInvocationsUnchanged: true, graph: p.workGraph });
  await r.runner.shutdown(); await r.gateway.dispose();
});

test('R8: reconnecting to a pending semantic assistance request still wakes its current owner', async () => {
  const job = { id: 'job', dispatchPlan: { packets: [] }, route: [], workGraph: { obligations: {}, assist: {}, escalations: [] } } as unknown as import('../../muxbot/contracts.js').MuxBotJob;
  const svc = new MuxCapabilityService({ store: {
    projectDetail: async () => ({ project: null, offices: [{ id: 'research', name: 'Research', type: 'work', enabled: true, capabilities: ['public-research'] }], bots: [] }),
    getJob: async () => ({ job }), invocationsOf: () => [], mutateJob: async (_p, _j, change) => change(job),
  }, emit: async () => {} });
  const ctx: CapabilityRequestCtx = { projectId: 'p', jobId: 'job', invocationId: 'previous', officeId: 'quant', botId: 'owner', seatRole: 'analyst', role: null, workPackageId: 'quant' };
  const request = { capabilityId: 'public-research', purpose: 'Bounded facts', args: { symbol: 'BTCUSDT' } };
  const first = await svc.request(ctx, request);
  const notifications: string[] = [];
  const unsubscribe = svc.observeInvocation('resumed', reason => notifications.push(reason));
  const again = await svc.request({ ...ctx, invocationId: 'resumed', stepId: 'resumed-step' }, request);
  unsubscribe();
  assert.equal(first.outcome, 'assistance-pending');
  assert.deepEqual(again, first);
  assert.deepEqual(notifications, ['assistance']);
  assert.equal(Object.keys(job.workGraph!.obligations!).length, 1);
  assert.equal(Object.keys(job.workGraph!.assist!).length, 1);
});
