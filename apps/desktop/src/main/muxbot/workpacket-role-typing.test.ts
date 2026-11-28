// Real-run remediation — role-typed WorkPackets, bounded Trading context and
// source telemetry. The live run proved an untyped Manager packet fans out
// over every authoring seat (analyst AND executor) and that roles reported
// truncated input with no risk policy. Zero provider turns: fixture engines
// and a scripted Manager plan only.

import test from 'node:test';
import { syntheticNativeReply, syntheticResearchEvidence, syntheticTradingJournal } from './synthetic-native-result-fixture.js';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotInvocation } from '../../muxbot/contracts.js';
import { packetReceiptSources } from '../../muxbot/contracts.js';
import { eligibleOffices, resolvePacketRole, validatePlan } from '../../muxbot/office-layer.js';
import type { TradingRunnerContextRequest, TradingRunnerToolsPort } from '../trading/runner-port.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import type { TradingSession } from '../../trading/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-roles-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class PlanInvoker {
  calls: InvokeRequest[] = [];
  planText = '';
  constructor(private readonly store?: MuxBotStore) {}
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const firstManager = req.bot.slotKey === 'manager' && this.calls.filter((c) => c.bot.slotKey === 'manager').length === 1;
    let text = firstManager && this.planText !== ''
        ? this.planText
        // DECISION GATE: the generic adjudication step asks Management for the
        // structured verdict that activates execution prep — answer with a
        // request so the dormant packet can activate (the gate itself is
        // covered by decision-gated-execution.test.ts).
        : req.prompt.includes('Decision values that activate conditional work: PAPER_TRADE_REQUEST.')
          ? JSON.stringify({ verdict: 'PAPER_TRADE_REQUEST', reason: 'fixture adjudication', intent: null })
          : `done:${req.bot.name}`;
    if (req.expectedResultContract) {
      // Trading seats retain provider authority and emit only their stage's schema.
      const contract = req.expectedResultContract.id;
      if (contract === 'trading.research') text = JSON.stringify(syntheticResearchEvidence('snap'));
      if (contract === 'trading.quant') text = JSON.stringify({ analysis: 'Synthetic Quant', intent: null });
      if (contract === 'trading.challenge') text = JSON.stringify({ challenge: 'Synthetic challenge', contradictoryEvidence: [], supported: true });
      if (contract === 'trading.risk') text = JSON.stringify({ verdict: 'PASS', reasons: ['Synthetic risk review'], evidenceSnapshotId: 'snap', intent: null });
      if (contract === 'mux.review') text = JSON.stringify({ verdict: 'PASS', reasons: ['Synthetic independent review'] });
      if (contract === 'trading.decision') text = JSON.stringify({ verdict: 'NO_TRADE', reason: 'Prompt context fixture only', intent: null });
      if (contract === 'trading.journal') {
        if (!this.store) throw Error('Synthetic journal requires the real fixture ledger');
        const job = (await this.store.rawData()).jobs.at(-1)!;
        text = JSON.stringify(syntheticTradingJournal(job, this.store.invocationsOf(job.id), 'snap'));
      }
      return syntheticNativeReply(req, text);
    }
    return { text, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) {
      await new Promise((r) => setTimeout(r, 60));
      return (await store.getJob(p, j)).job;
    }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Management + one Work office carrying both an analyst and an executor seat —
 * the same multi-role profile the failed run hit in Quant & Execution. */
async function seededMultiRole(store: MuxBotStore) {
  const d = await store.createProject({ requestId: 'rp', name: 'RoleCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Analyst', engineKind: 'local', seatRole: 'analyst' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-2', name: 'Executor', engineKind: 'local', seatRole: 'executor' });
  return { projectId: d.project.id, office };
}

function runnerFor(store: MuxBotStore, invoker: PlanInvoker, extra: Record<string, unknown> = {}) {
  return new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
    ...extra,
  });
}

const packetJson = (over: Record<string, unknown>) => JSON.stringify({
  objective: 'role typing',
  packets: [{ taskId: 't1', title: 'Packet', instructions: 'Work.', required: true, dependsOnTaskIds: [], completionCriteria: [], ...over }],
});
const startTeam = (runner: MuxBotRunner, projectId: string) =>
  runner.start({ projectId, clientRequestId: `c${Math.random()}`, objective: 'role typing', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });

// ── ROLE TYPING (matrix 20–29) ──────────────────────────────────────────────

test('untyped packet into a multi-role office fails closed at plan — zero seat invocations', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seededMultiRole(store);
  invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id });
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed', 'an ambiguous role-less packet must fail closed');
  assert.equal(done.error?.code, 'no-eligible-office');
  assert.ok(!invoker.calls.some((c) => c.bot.name === 'Analyst' || c.bot.name === 'Executor'), 'neither analyst nor executor may be invoked');
  assert.ok(!done.route.some((s) => s.kind === 'invoke' && s.stage === 'execute'), 'no execution step was materialized');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('explicit analyst packet schedules the analyst seat only', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seededMultiRole(store);
  invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id, seatRole: 'analyst' });
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const workerCalls = invoker.calls.filter((c) => c.bot.name === 'Analyst' || c.bot.name === 'Executor');
  assert.deepEqual(workerCalls.map((c) => c.bot.name), ['Analyst'], 'exactly the analyst seat executes');
  const execute = done.route.find((s) => s.kind === 'invoke' && s.stage === 'execute')!;
  assert.equal(execute.seatRole, 'analyst');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('explicit executor packet schedules the executor seat only', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seededMultiRole(store);
  invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id, seatRole: 'executor',
    activation: { kind: 'decision', source: 'management', accept: ['PAPER_TRADE_REQUEST'] } });
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const workerCalls = invoker.calls.filter((c) => c.bot.name === 'Analyst' || c.bot.name === 'Executor');
  assert.deepEqual(workerCalls.map((c) => c.bot.name), ['Executor'], 'exactly the executor seat executes');
  const decision = done.workGraph!.decisions!.management;
  assert.equal(decision.value, 'PAPER_TRADE_REQUEST');
  assert.equal(decision.readiness!.ready, true);
  const decisionIndex = invoker.calls.findIndex(c => c.invocationId === decision.invocationId);
  const executorIndex = invoker.calls.findIndex(c => c.bot.name === 'Executor');
  assert.ok(decisionIndex >= 0, 'Management decision invocation was observed');
  assert.ok(executorIndex >= 0, 'Executor invocation was observed');
  assert.ok(decisionIndex < executorIndex, 'Management decision precedes executor work');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('oversized packet instructions are bounded with a truthful marker, never silently clipped', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seededMultiRole(store);
  invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id, seatRole: 'analyst', instructions: `prefix ${'x'.repeat(9000)} suffix` });
  const job = await startTeam(runner, projectId);
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'completed');
  const worker = invoker.calls.find((c) => c.bot.name === 'Analyst')!;
  assert.match(worker.prompt, /packet instructions bounded to \d+ characters/, 'a cut says so plainly');
  assert.ok(!worker.prompt.includes('suffix'), 'the withheld tail is genuinely absent');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('execution capability without an executor seatRole rejects the plan', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const { projectId, office } = await seededMultiRole(store);
  for (const seatRole of ['analyst', undefined] as const) {
    invoker.calls = [];
    invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id, capability: 'execution', ...(seatRole !== undefined ? { seatRole } : {}) });
    const job = await startTeam(runner, projectId);
    const done = await untilTerminal(store, projectId, job.id);
    assert.equal(done.state, 'failed', `capability=execution with seatRole=${String(seatRole)}`);
    assert.equal(done.error?.code, 'capability-role-mismatch');
    assert.ok(!invoker.calls.some((c) => c.bot.name === 'Analyst' || c.bot.name === 'Executor'), 'no worker session was created');
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('deterministic single-role inference: untyped packet onto a one-role office schedules that role and records it', async () => {
  const { store, dir } = make();
  const invoker = new PlanInvoker();
  const runner = runnerFor(store, invoker);
  const d = await store.createProject({ requestId: 'rp', name: 'OneRole', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  // A researcher author plus a reviewer: reviewers never author generic work,
  // so the authoring pool holds exactly ONE role — inference is safe.
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Scout', engineKind: 'local', seatRole: 'researcher' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-2', name: 'Judge', engineKind: 'local', seatRole: 'reviewer' });
  invoker.planText = packetJson({ allowedOfficeIds: [office.id], preferredOfficeId: office.id });
  const job = await startTeam(runner, d.project.id);
  const done = await untilTerminal(store, d.project.id, job.id);
  assert.equal(done.state, 'completed');
  const workerCalls = invoker.calls.filter((c) => c.bot.name === 'Scout' || c.bot.name === 'Judge');
  assert.deepEqual(workerCalls.map((c) => c.bot.name), ['Scout'], 'the single authoring role is inferred deterministically');
  const events = await store.listActivity(d.project.id, job.id);
  const resolved = events.find((e) => e.payload.action === 'dispatch-resolved')!;
  assert.equal(resolved.payload.targetRole, 'researcher');
  assert.equal(resolved.payload.roleInferred, true, 'inference is recorded on the dispatch record');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('pure layer: untyped packet over an executor-only office is role-required, over mixed roles ambiguous', () => {
  const mk = (seatRole: string) => ({ id: seatRole, projectId: 'p', officeId: 'w', slotKey: 'worker-1', revision: 1, name: seatRole, enabled: true, engineKind: 'local', providerId: null, connectionId: null, accountId: null, modelId: null, providerLabel: null, modelLabel: null, roleId: 'worker', seatRole, specialization: null, instructions: '', workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [] }) as never;
  const execOnly = [mk('executor')];
  const mixed = [mk('analyst'), mk('executor')];
  assert.equal(resolvePacketRole(execOnly, 'w', null).kind, 'executor-explicit-required', 'executor is never inferred');
  const amb = resolvePacketRole(mixed, 'w', null);
  assert.equal(amb.kind, 'ambiguous');
  if (amb.kind === 'ambiguous') assert.deepEqual(amb.roles, ['analyst', 'executor']);
  assert.deepEqual(resolvePacketRole(mixed, 'w', 'analyst'), { kind: 'resolved', role: 'analyst', inferred: false });
  const office = { id: 'w', projectId: 'p', revision: 1, type: 'work', officeClass: 'WORK', department: 'quant', capabilities: ['quant', 'execution'], name: 'w', description: '', workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: null, slots: {}, enabled: true } as never;
  const untyped = { allowedOfficeIds: ['w'], capability: null, seatRole: null };
  assert.equal(eligibleOffices(untyped, [office], mixed).rejected[0]?.reason, 'role-ambiguous');
  assert.equal(eligibleOffices(untyped, [office], execOnly).rejected[0]?.reason, 'role-required');
  assert.equal(eligibleOffices(untyped, [office], []).eligible.length, 1, 'an unstaffed office keeps the runtime staffing bypass');
  // Plan-level: the execution capability requires the executor role.
  const plan = { source: 'manager' as const, objective: '', acceptanceCriteria: [], packets: [{ taskId: 't', title: 't', instructions: 'i', allowedOfficeIds: ['w'], preferredOfficeId: 'w', required: true, dependsOnTaskIds: [], completionCriteria: [], capability: 'execution', seatRole: 'analyst' as const }] };
  assert.equal(validatePlan(plan, [office], mixed).rejection?.code, 'capability-role-mismatch');
});

// ── TRADING CONTEXT / POLICY (matrix 30–36) ─────────────────────────────────

/** Trading fixture: real store topology, provider seats enabled with a fake
 * binding (engine never runs — PlanInvoker answers), real TradingService for
 * promptContext + a stub tools port. */
async function tradingFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-trading-ctx-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}`, defaultWorkspaceRef: async () => ({ kind: 'registry' as const, projectId: 'rp', label: 'WS' }) });
  const d = await store.createProject({ requestId: 'rp', name: 'Lab', templateId: 'trading' });
  const detail = await store.projectDetail(d.project.id);
  for (const b of detail.bots)
    if (b.engineKind === 'provider') await store.updateBot({ projectId: d.project.id, botId: b.id, enabled: true, connectionId: 'conn-fixture', modelId: 'fixture-model' });
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.policies[d.project.id] = { maxOrderNotional: '10', maxDailyExecutedNotional: '20', maxOpenOrders: 1, allowedSymbols: ['BTCUSDT', 'ETHUSDT'], allowedQuoteAssets: ['USDT'], orderTypes: ['LIMIT'], humanApprovalRequired: true, marketMaxAgeMs: 60000, sourceMaxAgeMs: 259200000 };
  const session = { projectId: d.project.id, jobId: '__LIVE__', environment: 'PAPER', snapshot: { id: 'snap', symbol: 'BTCUSDT', capturedAt: 1, price: '100', spreadBps: 1 }, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null } as unknown as TradingSession;
  disk.sessions.push(session);
  const service = new TradingService({
    persistence: {
      load: async () => {
        const data = structuredClone(disk);
        // Bind the fixture session to the project's most recent job — the run
        // mints its id inside runner.start, so resolve lazily at read time.
        const live = (await store.projectDetail(d.project.id)).jobs.at(-1)?.id ?? null;
        for (const s of data.sessions) if (s.jobId === '__LIVE__' && live !== null) s.jobId = live;
        return { data, recovered: false };
      },
      save: async (nd: TradingData) => { disk = structuredClone(nd); },
    },
    store, runner: {} as never, market: {} as never, testnet: {} as never, gateway: undefined,
  });
  return { store, dir, projectId: d.project.id, detail, service };
}

const stubPort = (service: TradingService): TradingRunnerToolsPort => ({
  compile: async () => ({ kind: 'codex-dynamic', surface: { tools: [] } as never, policyHash: 'fixture' }),
  context: (req: TradingRunnerContextRequest) => service.promptContext(req),
  close: async () => {}, revokeForJob: async () => {},
});

test('trading prompt context: each role receives its bounded policy subset, never secrets', async () => {
  const { store, dir, projectId, detail, service } = await tradingFixture();
  const invoker = new PlanInvoker(store);
  // A nonempty native Manager plan declares the actual Trading work graph.
  invoker.planText = JSON.stringify({ objective: 'Synthetic Trading prompt context', packets: detail.project.workGraph!.packets });
  const runner = runnerFor(store, invoker, { tradingTools: stubPort(service), workspace: { projectPathFor: async () => dir } });
  const job = await runner.start({ projectId, clientRequestId: 'ctx', objective: 'research BTCUSDT', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(store, projectId, job.id);
  const manager = invoker.calls.find((c) => c.bot.tradingRole === 'manager')?.prompt ?? '';
  const research = invoker.calls.find((c) => c.bot.tradingRole === 'research')?.prompt ?? '';
  const quant = invoker.calls.find((c) => c.bot.tradingRole === 'quant')?.prompt ?? '';
  const risk = invoker.calls.find((c) => c.bot.tradingRole === 'risk')?.prompt ?? '';
  const prompts = [manager, research, quant, risk];
  assert.ok(manager.length > 0 && research.length > 0 && quant.length > 0 && risk.length > 0, `trading roles invoked before the run settles (state=${done.state}, error=${done.error?.code ?? 'none'})`);
  for (const p of prompts) assert.ok(p.includes('Trading Studio host facts'), 'every trading-role prompt carries the host facts block');
  // Manager: bounded risk policy including caps and approval law.
  assert.match(manager, /max notional per order 10 USDT/);
  assert.match(manager, /risk policy hash: [a-f0-9]{12}/);
  // Quant + risk receive the required limits.
  assert.match(quant, /required limits: max notional per order 10 USDT, max executed notional per day 20 USDT/);
  assert.match(risk, /required limits: max notional per order 10 USDT/);
  // Research receives the allowed subset — bounds and the approval law, not the caps.
  assert.match(research, /research bounds: allowed symbols BTCUSDT\/ETHUSDT/);
  assert.match(research, /human approval is REQUIRED/);
  assert.doesNotMatch(research, /max notional per order/);
  // Symbol/environment land; no credential material ever appears.
  assert.match(research, /symbol: BTCUSDT/);
  assert.match(research, /PAPER \(simulated\)/);
  for (const p of prompts) assert.doesNotMatch(p, /api[_ -]?key|secret|HMAC/i);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('trading topology: untyped Manager-added packet into Quant & Execution fails closed before any Luna seat', async () => {
  const { store, dir, projectId, detail, service } = await tradingFixture();
  const quantOffice = detail.offices.find((o) => o.name === 'Quant & Execution')!;
  const invoker = new PlanInvoker(store);
  invoker.planText = packetJson({ allowedOfficeIds: [quantOffice.id], preferredOfficeId: quantOffice.id });
  const runner = runnerFor(store, invoker, { tradingTools: stubPort(service), workspace: { projectPathFor: async () => dir } });
  const job = await runner.start({ projectId, clientRequestId: 'untyped', objective: 'repro t2', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'no-eligible-office', 'analyst+executor office cannot accept a role-less packet');
  assert.ok(!invoker.calls.some((c) => c.bot.tradingRole === 'quant' || c.bot.tradingRole === 'execution'), 'Luna never receives the ambiguous packet');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── SOURCE TELEMETRY (matrix 37–41) ─────────────────────────────────────────

test('session sources derive from completed research receipts — deduped, completed only, citations remain separate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-sources-'));
  const store = {
    projectDetail: async () => ({ project: { templateId: 'trading' }, jobs: [] }),
    getJob: async () => ({
      job: { route: [
        { kind: 'invoke', taskId: 'research', invocationId: 'inv-r1' },
        { kind: 'invoke', taskId: 'quant', invocationId: 'inv-q' },
      ] },
      invocations: [
        { id: 'inv-r1', status: 'completed', toolReceipts: [
          { kind: 'web', title: 'search', state: 'completed', sources: [{ id: '1', url: 'https://a.example' }, { id: '2', url: 'https://b.example', title: 'B' }, { id: '3', url: 'https://a.example' }] },
          { kind: 'web', title: 'fetch still running', state: 'running', sources: [{ id: '4', url: 'https://unverified.example' }] },
        ] },
        // Non-research packets never feed the research source count.
        { id: 'inv-q', status: 'completed', toolReceipts: [{ kind: 'web', title: 'x', state: 'completed', sources: [{ id: '5', url: 'https://quant.example' }] }] },
      ] as unknown as MuxBotInvocation[],
    }),
    emitActivity: async () => {},
  };
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.sessions.push({ projectId: 'lab', jobId: 'job', environment: 'PAPER', snapshot: {} as never, quant: {} as never, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null });
  const service = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: store as never, runner: {} as never, market: {} as never, testnet: {} as never,
  });
  const s = await service.state('lab');
  // Completed receipts only: a.example deduped to one, running fetch excluded,
  // the quant packet's sources stay out of the research count.
  assert.deepEqual(s.sessions[0].sources?.map((x) => x.url), ['https://a.example', 'https://b.example']);
  // Provider citations are deduped separately and cannot replace observed receipts.
  disk = structuredClone(disk);
  disk.sessions[0].evidence = { sources: [{ url: 'https://a.example' }, { url: 'https://a.example' }, { url: 'https://c.example' }] } as never;
  const service2 = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async () => {} },
    store: store as never, runner: {} as never, market: {} as never, testnet: {} as never,
  });
  const s2 = await service2.state('lab');
  assert.deepEqual(s2.sessions[0].citedSources?.map((x) => x.url), ['https://a.example', 'https://c.example']);
  assert.deepEqual(s2.sessions[0].sources?.map((x) => x.url), ['https://a.example', 'https://b.example']);
  assert.deepEqual(s2.sessions[0].observedSources?.map((x) => x.url), ['https://a.example', 'https://b.example']);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('packetReceiptSources: Replay and Mission Control count the same completed-receipt ledger', () => {
  const job = { route: [{ kind: 'invoke', taskId: 'research', invocationId: 'a' }, { kind: 'invoke', taskId: 'research', invocationId: 'b' }, { kind: 'invoke', taskId: 'quant', invocationId: 'c' }] };
  const invocations = [
    { id: 'a', toolReceipts: [{ state: 'completed', sources: [{ id: '1', url: 'https://source.example/u1' }, { id: '2', url: 'https://source.example/u2' }] }] },
    { id: 'b', toolReceipts: [{ state: 'completed', sources: [{ id: '3', url: 'https://source.example/u2' }, { id: '4', url: 'https://source.example/u3' }] }] },
    { id: 'c', toolReceipts: [{ state: 'completed', sources: [{ id: '5', url: 'https://source.example/u4' }] }] },
  ] as unknown as MuxBotInvocation[];
  assert.deepEqual(packetReceiptSources(job as never, invocations, 'research').map((s) => s.url), ['https://source.example/u1', 'https://source.example/u2', 'https://source.example/u3'], 'u2 dedupes across receipts; quant stays out');
  assert.deepEqual(packetReceiptSources(null, invocations, 'research'), []);
});
