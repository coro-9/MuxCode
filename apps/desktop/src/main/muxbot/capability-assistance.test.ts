// Capability and Assistance qualification with deterministic synthetic
// persisted Trading fixtures. Production runner seams; scripted providers.
// No owner-profile acquisition, historical-run replay or live provider turns.

import { loadSyntheticTradingStore, syntheticPlanPayload, SYNTHETIC_PROJECT_ID as PROJECT_ID } from './synthetic-trading-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import { type MuxBotStore, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import type { MuxBotJob, MuxBotCapabilitySpec, MuxBotAssistanceRecord } from '../../muxbot/contracts.js';
import { parseCapabilityRequest } from '../../muxbot/office-layer.js';
import { MuxCapabilityService, capabilityRegistry, isNonDelegable, minimizeContext, capabilityRecoveryEligible, compileAssistanceScope, type CapabilityRequestCtx } from './capability.js';
import { muxJsonParse, deterministicMath, publicHttpRead } from './mux-native.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';
import { createTradingRunnerToolsPort } from '../trading/runner-port.js';
import type { TradingCodexDynamicSurface } from '../trading/tool-surface.js';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 45000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) { await new Promise((r) => setTimeout(r, 60)); return (await store.getJob(p, j)).job; }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

// ═══ A: CAPABILITY MODEL — generic, provider/model-independent ═════════════

const OFFICES = [
  { id: 'mgmt', enabled: true, type: 'management' as const, capabilities: [] },
  { id: 'R', enabled: true, type: 'work' as const, capabilities: ['research', 'evidence', 'review'] },
  { id: 'Q', enabled: true, type: 'work' as const, capabilities: ['quant', 'analysis', 'execution'] },
];

test('A1: registry derives from office tags for legacy graphs; mux-native always present', () => {
  const specs = capabilityRegistry({ workGraph: null } as never, OFFICES);
  const ids = specs.map((s) => s.id);
  for (const tag of ['research', 'evidence', 'review', 'quant', 'analysis', 'execution']) assert.ok(ids.includes(tag), `tag ${tag}`);
  // IR-06: a legacy tag in a non-delegable class can never reclassify as
  // delegable — 'execution' derives with delegable:false by class law.
  assert.equal(specs.find((s) => s.id === 'execution')?.delegable, false, 'execution class stays non-delegable');
  assert.equal(specs.find((s) => s.id === 'research')?.delegable, true, 'ordinary tags default delegable');
  for (const n of ['public-http-read', 'json-parse', 'deterministic-math']) assert.ok(ids.includes(n), `native ${n}`);
  assert.ok(specs.every((s) => s.delegable !== false || s.id === 'execution'), 'only non-delegable-class tags derive closed');
  // Nothing about the registry mentions provider or model — ownership is
  // office/seat capability, permanently separate from the engine binding.
  assert.ok(specs.every((s) => !('providerId' in s) && !('modelId' in s)));
});

test('A2: declared template capabilities win; ownership is office/seat, never a bot name', () => {
  const declared: MuxBotCapabilitySpec[] = [
    { id: 'public-research', owner: 'office', officeId: 'R', seatRole: 'researcher', delegable: true },
    { id: 'order-prep', owner: 'office', officeId: 'Q', seatRole: 'executor', delegable: false },
  ];
  const specs = capabilityRegistry({ workGraph: { capabilities: declared } } as never, OFFICES);
  assert.equal(specs.length, 5, '2 declared + 3 host-owned natives always present');
  assert.equal(specs[1]!.delegable, false);
  assert.equal(isNonDelegable(specs[1], 'order-prep'), true);
  assert.equal(isNonDelegable(undefined, 'human-approval'), true, 'base law: human approval never delegates');
  assert.equal(isNonDelegable(undefined, 'execution-token'), true);
  assert.equal(isNonDelegable(undefined, 'bounded-approved-execution'), true);
});

test('A3: marker parse — structured only, bounded, never shell text', () => {
  const p = parseCapabilityRequest('{"analysis":"x","mux_capability_request":{"capabilityId":"public-research","purpose":"verify catalyst","args":{"symbol":"BTCUSDT"}}}');
  assert.equal(p?.capabilityId, 'public-research');
  assert.equal(p?.purpose, 'verify catalyst');
  assert.deepEqual(p?.args, { symbol: 'BTCUSDT' });
  assert.equal(parseCapabilityRequest('run Invoke-RestMethod https://api.binance.com'), null);
  assert.equal(parseCapabilityRequest('{"mux_capability_request":{"capabilityId":"INVALID CAPS"}}'), null, 'capabilityId is the bounded vocabulary');
  assert.equal(parseCapabilityRequest('plain text'), null);
});

test('A4: data minimization — secret-shaped material never enters context', () => {
  const m = minimizeContext({
    symbol: 'BTCUSDT',
    apiKey: 'sk-abcdef1234567890',
    nested: { sessionToken: 'trs_abc', ok: 'kept', 'x-private-key': 'v' },
    list: [{ password: 'hunter2', url: 'https://x.example' }],
    credLine: 'bearer abcdef0123456789abcdef',
  }) as Record<string, unknown>;
  assert.equal(m.symbol, 'BTCUSDT');
  assert.equal('apiKey' in m, false, 'apiKey key dropped');
  assert.equal('sessionToken' in (m.nested as Record<string, unknown>), false);
  assert.equal('x-private-key' in (m.nested as Record<string, unknown>), false);
  assert.equal('password' in (m.list as Record<string, unknown>[])[0]!, false);
  assert.equal(m.credLine, '[redacted]');
});

// ═══ B: MUX-NATIVE UTILITIES — bounded, no eval, no network reach-out ══════

test('B1: json-parse — bounded parse + safe dot-select', () => {
  assert.equal(muxJsonParse({ text: '{"a":{"b":[1,2,3]}}', select: 'a.b[1]' }).value, 2);
  assert.equal(muxJsonParse({ text: '{"a":1}' }).ok, true);
  assert.equal(muxJsonParse({ text: 'not json' }).ok, false);
  assert.equal(muxJsonParse({ text: '{"a":1}', select: '__proto__.polluted' }).ok, false, 'proto keys refused');
  assert.equal(muxJsonParse({ text: '{"a":1}', select: 'missing.path' }).ok, false, 'miss is honest');
});

test('B2: deterministic-math — fixed ops only', () => {
  assert.equal(deterministicMath({ op: 'mean', values: [1, 2, 3] }).value, 2);
  assert.equal(deterministicMath({ op: 'pct_change', values: [100, 110] }).value, 10);
  assert.equal(deterministicMath({ op: 'stdev', values: [2, 2, 2] }).value, 0);
  assert.equal(deterministicMath({ op: 'eval(1+1)', values: [1] }).ok, false, 'no code evaluation');
  assert.equal(deterministicMath({ op: 'sum', values: [NaN] }).ok, false);
  assert.equal(deterministicMath({ op: 'sma', values: [1, 2, 3, 4], window: 2 }).value, 3.5);
});

test('B3: public-http-read — SSRF denials are deterministic and total', async () => {
  const cases: [string, string][] = [
    ['http://localhost/x', 'denied-host'],
    ['http://127.0.0.1/x', 'denied-address'],
    ['http://[::1]/x', 'denied-address'],
    ['http://192.168.1.1/x', 'denied-address'],
    ['http://10.0.0.4/x', 'denied-address'],
    ['http://172.16.0.9/x', 'denied-address'],
    ['http://169.254.169.254/latest/meta-data', 'denied-address'],
    ['http://metadata.google.internal/computeMetadata/v1', 'denied-host'],
    ['file:///etc/passwd', 'unsupported-scheme'],
    ['ftp://example.com/x', 'unsupported-scheme'],
    ['javascript:alert(1)', 'unsupported-scheme'],
    ['http://x.internal/x', 'denied-host'],
  ];
  for (const [url, want] of cases) {
    const r = await publicHttpRead({ url });
    assert.equal(r.ok, false, `${url} denied`);
    assert.equal(r.error, want, `${url} → ${want}`);
  }
  const post = await publicHttpRead({ url: 'https://api.binance.com/api/v3/time', method: 'POST' });
  assert.equal(post.error, 'unsupported-method', 'GET/HEAD only');
});

test('B4: public-http-read — redirect targets re-run the guard; private redirect dies', async () => {
  // IR-02: the transport is DNS-PINNED — tests inject a deterministic hop
  // stub (never global fetch, which is no longer the transport).
  const seen: string[] = [];
  const fakeRes = (status: number, location?: string, remote = '8.8.8.8'): import('node:http').IncomingMessage => {
    const res = new EventEmitter() as InstanceType<typeof EventEmitter> & {
      statusCode: number; statusMessage: string; headers: Record<string, string>;
      socket: { remoteAddress: string }; destroyed: boolean; destroy(): unknown;
    };
    res.statusCode = status;
    res.statusMessage = '';
    res.headers = location !== undefined ? { location } : {};
    res.socket = { remoteAddress: remote };
    res.destroyed = false;
    res.destroy = function () { res.destroyed = true; queueMicrotask(() => res.emit('close')); return res; };
    return res as unknown as import('node:http').IncomingMessage;
  };
  const hop: import('./mux-native.js').PublicHttpHop = async (target) => {
    const u = target.url.toString();
    seen.push(u);
    // Simulate: connect must land on a VALIDATED pin — we echo the first pin.
    const remote = target.pins[0]!.address;
    if (u.startsWith('http://8.8.8.8/')) return { res: fakeRes(302, 'http://169.254.169.254/latest', remote), connected: remote };
    return { res: fakeRes(200, undefined, remote), connected: remote };
  };
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, hop);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'denied-address', 'redirect to metadata is killed at re-check');
  assert.deepEqual(seen, ['http://8.8.8.8/x'], 'the metadata URL was never fetched');
});

// ═══ C: RESOLVER — the L0→L4 ladder on a fake store ═════════════════════════

function fakeStore(overrides: { offices?: unknown[]; specs?: MuxBotCapabilitySpec[]; assist?: Record<string, MuxBotAssistanceRecord>; dispatchPlan?: unknown } = {}) {
  const offices = (overrides.offices ?? OFFICES) as { id: string; enabled: boolean; type: string; capabilities?: string[] }[];
  const project = { id: 'p1', workGraph: overrides.specs !== undefined ? { capabilities: overrides.specs } : null };
  const job = { id: 'j1', dispatchPlan: overrides.dispatchPlan === undefined ? { packets: [] } : overrides.dispatchPlan, workGraph: { assist: overrides.assist ?? {} as Record<string, MuxBotAssistanceRecord>, escalations: [] as { code: string; workPackageId: string | null; message: string }[] }, route: [] as { invocationId: string; stepId: string; assistanceId?: string; taskId?: string }[] };
  const events: Record<string, unknown>[] = [];
  const store = {
    projectDetail: async () => ({ offices: offices as never, bots: [] as never, project: project as never }),
    getJob: async () => ({ job: job as never }),
    invocationsOf: () => [{ id: 'i1', stepId: 's1', botId: 'b1' }],
    mutateJob: async <T>(_p: string, _j: string, fn: (j: typeof job) => T): Promise<T> => fn(job),
  };
  const service = new MuxCapabilityService({ store: store as never, emit: async (_p, payload) => { events.push(payload); } });
  const ctx: CapabilityRequestCtx = {
    projectId: 'p1', jobId: 'j1', invocationId: 'i1', officeId: 'Q', botId: 'b1',
    seatRole: 'analyst', role: 'quant', workPackageId: 'quant', stepId: 's1',
    allowedTools: ['trading_market_snapshot'],
  };
  return { service, ctx, events, job };
}

test('C1: L0 direct — a role-owned tool resolves without any handoff', async () => {
  const { service, ctx, events } = fakeStore({
    specs: [{ id: 'market-data', owner: 'office', officeId: 'Q', seatRole: 'analyst', toolId: 'trading_market_snapshot' }],
  });
  const r = await service.request(ctx, { capabilityId: 'market-data', purpose: 'BTC price' });
  assert.equal(r.outcome, 'resolved-direct');
  if (r.outcome === 'resolved-direct') assert.equal(r.toolId, 'trading_market_snapshot');
  assert.ok(events.some((e) => e.action === 'capability-resolved-direct'), 'provenance recorded');
});

test('C2: seat ownership resolves direct; another seat in the same office does not', async () => {
  const { service, ctx } = fakeStore({
    specs: [{ id: 'quant-analysis', owner: 'office', officeId: 'Q', seatRole: 'analyst' }],
  });
  assert.equal((await service.request(ctx, { capabilityId: 'quant-analysis' })).outcome, 'resolved-direct');
  const { service: s2, ctx: c2 } = fakeStore({
    specs: [{ id: 'order-prep', owner: 'office', officeId: 'Q', seatRole: 'executor', delegable: false }],
  });
  const r = await s2.request({ ...c2, seatRole: 'analyst' }, { capabilityId: 'order-prep' });
  assert.equal(r.outcome, 'denied-by-policy', 'non-delegable never routes — not even intra-office');
});

test('C3: mux-native executes host-side and returns to the same worker', async () => {
  const { service, ctx, events } = fakeStore();
  const r = await service.request(ctx, { capabilityId: 'deterministic-math', args: { op: 'mean', values: [10, 20] } });
  assert.equal(r.outcome, 'resolved-mux-native');
  if (r.outcome === 'resolved-mux-native') assert.equal(r.result.value, 15);
  assert.ok(events.some((e) => e.action === 'capability-resolved-mux'));
  assert.equal(events.some((e) => e.action === 'assistance-requested'), false, 'no office handoff for host work');
});

test('C4: single eligible owner → assistance-pending with minimized context', async () => {
  const { service, ctx, job, events } = fakeStore({
    specs: [{ id: 'public-research', owner: 'office', officeId: 'R', seatRole: 'researcher', delegable: true }],
  });
  const r = await service.request(ctx, { capabilityId: 'public-research', purpose: 'verify catalyst', args: { symbol: 'BTCUSDT', secretKey: 'sk-x', token: 't' } });
  assert.equal(r.outcome, 'assistance-pending');
  if (r.outcome !== 'assistance-pending') return;
  const rec = job.workGraph.assist[r.assistanceId]!;
  assert.ok(rec !== undefined, 'ledger record');
  assert.equal(rec.targetOfficeId, 'R');
  assert.equal(rec.state, 'requested');
  assert.equal(rec.hopCount, 0);
  assert.equal('secretKey' in rec.context && 'token' in rec.context, false, 'secret-shaped args never routed');
  assert.ok(events.some((e) => e.action === 'assistance-requested' && e.targetOfficeId === 'R'), 'Jev routing event — deterministic, modelCall-free');
});

test('C5: no eligible owner → management-escalation; ambiguity → escalation', async () => {
  const { service, ctx, job, events } = fakeStore({ specs: [{ id: 'ghost-cap', owner: 'office', officeId: 'gone-office' }] });
  const r = await service.request(ctx, { capabilityId: 'ghost-cap' });
  assert.equal(r.outcome, 'management-escalation-required');
  assert.ok(job.workGraph.escalations.some((e) => e.code === 'unresolved-capability'), 'recorded blocker FOR management');
  assert.ok(events.some((e) => e.action === 'capability-escalated'));
  const two = fakeStore({ specs: [
    { id: 'shared', owner: 'office', officeId: 'R' },
    { id: 'shared', owner: 'office', officeId: 'Q' },
  ] });
  const r2 = await two.service.request({ ...two.ctx, officeId: 'OTHER' }, { capabilityId: 'shared' });
  assert.equal(r2.outcome, 'management-escalation-required', 'ambiguous ownership escalates');
});

test('C6: non-delegable + unknown ids fail closed', async () => {
  const { service, ctx } = fakeStore();
  assert.equal((await service.request(ctx, { capabilityId: 'bounded-approved-execution' })).outcome, 'denied-by-policy');
  assert.equal((await service.request(ctx, { capabilityId: 'human-approval' })).outcome, 'denied-by-policy');
  assert.equal((await service.request(ctx, { capabilityId: 'no-such-cap' })).outcome, 'unavailable');
});

test('C7: loops — cycle, hops, dedupe, bounded children', async () => {
  const specs = [{ id: 'public-research', owner: 'office', officeId: 'R', delegable: true } as MuxBotCapabilitySpec];
  // Cycle: lineage already shows R requesting this capability — Q asking R
  // again closes the loop and dies.
  const assist: Record<string, MuxBotAssistanceRecord> = { asst_a: { assistanceId: 'asst_a', parentWorkPackageId: null, sourceOfficeId: 'R', sourceBotId: 'bR', sourceStepId: null, sourceInvocationId: 'i0', requiredCapability: 'public-research', question: 'q', context: {}, targetOfficeId: 'Q', targetBotId: null, state: 'routed', hopCount: 0, at: 't' } };
  const cyc = fakeStore({ specs, assist });
  assist.asst_a = { ...assist.asst_a!, scope: compileAssistanceScope({ ...specs[0]!, scope: { allowedCapabilities: ['public-research'] } }, { parentWorkPackageId: null }) };
  const r = await cyc.service.request({ ...cyc.ctx, assistanceId: 'asst_a' }, { capabilityId: 'public-research' });
  assert.equal(r.outcome, 'denied-by-policy', 'cycle in the lineage is blocked');
  assert.ok(cyc.events.some((e) => e.action === 'assistance-loop-blocked'));
  // Hop limit: a request issued from inside assistance at max hops dies.
  const hops = fakeStore({ specs, assist: { asst_a: assist.asst_a, asst_b: { ...assist.asst_a, assistanceId: 'asst_b', parentWorkPackageId: 'asst_a' } } });
  const hr = await hops.service.request({ ...hops.ctx, assistanceId: 'asst_b' }, { capabilityId: 'public-research' });
  assert.equal(hr.outcome, 'denied-by-policy', 'hop limit blocks');
  // IR-11 dedupe: an EXACTLY equivalent request returns the existing record;
  // a different question is a different request (never conflated).
  const ded = fakeStore({ specs });
  const d1 = await ded.service.request(ded.ctx, { capabilityId: 'public-research', purpose: 'same ask' });
  assert.equal(d1.outcome, 'assistance-pending');
  const d2 = await ded.service.request(ded.ctx, { capabilityId: 'public-research', purpose: 'same ask' });
  if (d1.outcome === 'assistance-pending' && d2.outcome === 'assistance-pending')
    assert.equal(d2.assistanceId, d1.assistanceId, 'equivalent request dedupes to the live record');
  const d3 = await ded.service.request(ded.ctx, { capabilityId: 'public-research', purpose: 'different ask' });
  if (d1.outcome === 'assistance-pending' && d3.outcome === 'assistance-pending')
    assert.notEqual(d3.assistanceId, d1.assistanceId, 'different purpose is a different request');
  // Bounded children: 2 live siblings → the third escalates.
  const many = fakeStore({ specs, assist: {
    asst_1: { ...assist.asst_a, assistanceId: 'asst_1', parentWorkPackageId: 'quant', sourceOfficeId: 'Q', state: 'routed' },
    asst_2: { ...assist.asst_a, assistanceId: 'asst_2', parentWorkPackageId: 'quant', sourceOfficeId: 'Q', requiredCapability: 'other-x', state: 'completed' },
  } });
  const mr = await many.service.request(many.ctx, { capabilityId: 'public-research' });
  assert.equal(mr.outcome, 'management-escalation-required', 'bounded child count escalates');
});

test('C8: list() exposes ONLY the requester-authorized lanes', async () => {
  const { service, ctx } = fakeStore({
    specs: [
      { id: 'quant-analysis', owner: 'office', officeId: 'Q', seatRole: 'analyst', delegable: true },
      { id: 'public-research', owner: 'office', officeId: 'R', delegable: true },
      { id: 'bounded-approved-execution', owner: 'office', officeId: 'Q', delegable: false },
    ],
  });
  const list = await service.list(ctx);
  const by = Object.fromEntries(list.map((l) => [l.capabilityId, l.lane]));
  assert.equal(by['quant-analysis'], 'direct');
  assert.equal(by['public-research'], 'assistance');
  assert.equal(by['public-http-read'], 'mux-native');
  assert.equal(by['bounded-approved-execution'], undefined, 'non-delegable never advertises as requestable');
});

// ═══ D: REAL RUNNER — assistance materialization on the synthetic Trading graph ══

class CapInvoker {
  calls: InvokeRequest[] = [];
  decideCalls: { invocationId: string; approvalId: string; choice: string }[] = [];
  forge: ((req: InvokeRequest) => Promise<{ text: string } | null> | { text: string } | null) | null = null;
  constructor(private readonly planText: string) {}
  private packetTask(prompt: string): string | null {
    return /packet "[^"]*" \(([^)]+)\)/.exec(prompt)?.[1] ?? null;
  }
  scoped(req: InvokeRequest, tool: string, args: Record<string, unknown>) {
    const surface = req.toolSurface;
    if (surface?.kind !== 'codex-dynamic') throw new Error(`scoped surface unavailable for ${tool}`);
    return (surface.surface as TradingCodexDynamicSurface).handle(tool, args, { signal: req.signal, live: () => true } as never);
  }
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    // Explicit invented native-item identities, never transcript-only authority.
    const done = (text: string) => ({ text: `Synthetic fixture progress.\n${text}`, stopped: false,
      providerSessionId: `fixture-binding-${req.invocationId}`, providerRunId: req.invocationId, providerId: req.bot.providerId,
      finalResult: { state: 'completed' as const, text, providerSessionId: `fixture-native-${req.invocationId}`, providerTurnId: `fixture-turn-${req.invocationId}`,
        itemIds: [`fixture-item-${req.invocationId}`], mechanism: req.bot.providerId === 'codex' ? 'codex-item' as const : 'muse-envelope' as const } });
    const forged = await this.forge?.(req);
    if (forged !== null && forged !== undefined) return done(forged.text);
    const role = req.bot.tradingRole;
    if (req.expectedResultContract?.id === 'trading.journal') {
      // Schema fixture for generic runner completion only. These tests have no
      // TradingService session and make no journal/business-finalization claim.
      return done(JSON.stringify({ version: 1, decisionRef: 'fixture-decision', reviewRef: 'fixture-review',
        evidenceHash: '0'.repeat(64), outcomeHash: '0'.repeat(64), verdict: 'NO_TRADE', review: 'PASS', report: 'Synthetic capability-runner journal schema fixture' }));
    }
    if (req.expectedResultContract?.id === 'mux.review') return done(JSON.stringify({ verdict: 'PASS', reasons: ['Synthetic independent review'] }));
    if (req.bot.seatRole === 'manager' || role === 'manager') {
      if (req.prompt.includes('Adjudicate') || req.prompt.includes('Summarize the completed work'))
        return done(JSON.stringify({ verdict: 'NO_TRADE', reason: 'cap fixture', intent: null }));
      return done(this.planText);
    }
    const task = this.packetTask(req.prompt);
    if (role === 'research' || req.bot.seatRole === 'researcher') {
      if (task === 'challenge') return done(JSON.stringify({ challenge: 'fixture challenge', contradictoryEvidence: [], supported: true }));
      if (req.prompt.includes('Assistance')) return done(JSON.stringify({ verified: true, sources: ['https://a.example', 'https://b.example'] }));
      return done(JSON.stringify({ generatedAt: 1, symbol: 'BTCUSDT', snapshotId: 's', horizon: 'd', sources: [{ url: 'https://a.example', title: 't', publishedAt: 1, retrievedAt: 1, kind: 'recent', primary: true, claim: 'c' }, { url: 'https://b.example', title: 't2', publishedAt: 1, retrievedAt: 1, kind: 'recent', primary: false, claim: 'c2' }], catalysts: [], contradictoryEvidence: [], uncertainty: ['Synthetic scenario uncertainty'], thesis: 't', invalidation: 'i', entryLogic: 'e', exitLogic: 'x', riskNotes: ['Synthetic evidence only'] }));
    }
    if (role === 'quant' || req.bot.seatRole === 'analyst') {
      if (task === 'quant') return done(JSON.stringify({ analysis: 'quant fixture', intent: null }));
      return done('done:quant');
    }
    if (role === 'risk' || req.bot.seatRole === 'reviewer') return done(JSON.stringify({ verdict: 'PASS', reasons: ['fixture'], evidenceSnapshotId: 's', intent: null }));
    if (role === 'execution' || req.bot.seatRole === 'executor') return done('{}');
    return done(`done:${req.bot.name}`);
  }
  async cancel() {}
  async decide(invocationId: string, approvalId: string, choice: string) { this.decideCalls.push({ invocationId, approvalId, choice }); }
  async preflight() {}
}

async function rig(executors?: ConstructorParameters<typeof MuxCapabilityService>[1], kind: 'trading' | 'generic-capability' = 'trading') {
  const { store, dir, file } = await loadSyntheticTradingStore(kind);
  const data = await store.load() as unknown as MuxBotData;
  const gateway = new TradingToolGateway({ emit: (projectId, payload, ids) => store.emitActivity(projectId, 'tool', 'runtime', payload, ids ?? {}) });
  const capability = new MuxCapabilityService({
    store: store as never,
    emit: (projectId, payload, ids) => store.emitActivity(projectId, 'capability', 'decision', payload, ids ?? {}),
  }, executors);
  gateway.bindCapability(async (scope, tool, args, allowedToolIds) => {
    const r = await capability.surfaceCall({
      projectId: scope.projectId, jobId: scope.jobId, invocationId: scope.invocationId,
      officeId: scope.officeId, botId: '', seatRole: scope.seatRole, role: scope.role,
      workPackageId: scope.workPackageId, allowedTools: allowedToolIds,
    }, tool, args);
    return r.ok
      ? { content: [{ type: 'text' as const, text: JSON.stringify(r.result ?? null) }] }
      : { content: [{ type: 'text' as const, text: `MUX_CAPABILITY_ERROR ${r.error ?? 'failed'}` }], isError: true };
  });
  const invoker = new CapInvoker(syntheticPlanPayload(data));
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    tradingTools: createTradingRunnerToolsPort({ gateway, serverScript: () => 'fixture-mcp.js' }),
    capability,
    workspace: { projectPathFor: async () => dir },
    emit: () => {},
    id: (() => { let n = 0; return () => `cap${(++n).toString(36)}`; })(),
  });
  return { store, runner, gateway, capability, invoker, dir, file };
}

const startTeam = (r: Awaited<ReturnType<typeof rig>>) =>
  r.runner.start({ projectId: PROJECT_ID, clientRequestId: `cap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, objective: 'capability fixture', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
const events = async (r: Awaited<ReturnType<typeof rig>>, projectId: string) => (await r.store.rawData()).events.filter((e) => e.projectId === projectId);

test('D1: generic narrative marker lane — quant assistance — marker request → Jev routes to Research → Muse answers → Luna resumes (owner preserved)', async () => {
  const r = await rig(undefined, 'generic-capability');
  assert.equal((await r.store.rawData()).projects[0].templateId, 'blank');
  assert.ok((await r.store.rawData()).bots.every(b => b.tradingRole === undefined), 'generic seats have no Trading authority');
  let assisted = false;
  r.invoker.forge = (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.seatRole === 'analyst' && task === 'quant' && !assisted) {
      assisted = true;
      return { text: JSON.stringify({ analysis: 'quant fixture — catalyst needs verification', intent: null, mux_capability_request: { capabilityId: 'public-research', purpose: 'verify the BTC catalyst against two independent public sources', args: { symbol: 'BTCUSDT' } } }) };
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  const assist = Object.values(done.workGraph?.assist ?? {});
  assert.equal(assist.length, 1, 'exactly one AssistanceRequest ledger record');
  const rec = assist[0]!;
  assert.equal(rec.state, 'completed', 'helper completed the child package');
  assert.equal(rec.requiredCapability, 'public-research');
  const rOffice = Object.values((await r.store.projectDetail(PROJECT_ID)).offices).find((o) => o.capabilities?.includes('research'))!;
  assert.equal(rec.targetOfficeId, rOffice.id, 'routed to the office OWNING public-research');
  assert.ok(rec.targetBotId !== null, 'a concrete helper seat was bound');
  // The child package materialized as bounded steps on the SAME route —
  // no second orchestrator, and the ORIGINAL parent owner resumed.
  const ans = done.route.find((s) => s.assistanceId === rec.assistanceId && s.stage === 'follow-up');
  const int = done.route.find((s) => s.assistanceId === rec.assistanceId && s.stage === 'execute');
  assert.ok(ans !== undefined && ans.status === 'completed', 'helper invoke ran in its own office');
  assert.ok(int !== undefined && int.status === 'completed', 'resume step ran');
  assert.equal(int!.botId, rec.sourceBotId, 'the ORIGINAL worker resumes — ownership never transfers');
  assert.ok(ans!.botId !== rec.sourceBotId, 'helper is a distinct seat');
  const ev = await events(r, PROJECT_ID);
  for (const action of ['capability-requested', 'assistance-requested', 'assistance-routed', 'assistance-completed'])
    assert.ok(ev.some((e) => e.payload.action === action), `durable event ${action}`);
  const routed = ev.find((e) => e.payload.action === 'assistance-routed')!;
  assert.equal(routed.payload.modelCall, false, 'Jev routed deterministically — zero model calls');
  const handoffs = ev.filter((e) => e.payload.relation === 'assistance' && e.payload.action === 'relay');
  assert.ok(handoffs.length >= 1, 'assistance handoff edge recorded for MC/Replay');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('D2: mux_request_capability tool lane — the real surface carries + resolves the primitives', async () => {
  const r = await rig();
  let asked = false;
  const seen: { listed: { capabilityId?: string }[] | null } = { listed: null };
  r.invoker.forge = async (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.tradingRole === 'quant' && task === 'quant' && !asked) {
      asked = true;
      const surface = req.toolSurface;
      assert.ok(surface !== undefined && surface.kind === 'codex-dynamic', 'quant surface compiled');
      const s = (surface as { kind: 'codex-dynamic'; surface: TradingCodexDynamicSurface }).surface;
      const names = s.tools.map((t) => t.name);
      assert.ok(names.includes('mux_list_capabilities') && names.includes('mux_request_capability'), 'mux primitives advertised on the bounded surface');
      const lres = await s.handle('mux_list_capabilities', {}, { signal: req.signal, live: () => true } as never);
      seen.listed = (JSON.parse(lres.text) as { capabilities: { capabilityId: string }[] }).capabilities;
      const ares = await s.handle('mux_request_capability', { capabilityId: 'public-research', purpose: 'verify catalyst through the tool lane', args: { symbol: 'BTCUSDT' } }, { signal: req.signal, live: () => true } as never);
      const parsed = JSON.parse(ares.text) as { outcome?: string };
      assert.equal(parsed.outcome, 'assistance-pending', 'the real surface resolves the request to assistance');
      return { text: JSON.stringify({ analysis: 'asked via tool', intent: null }) };
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  assert.ok(seen.listed !== null, 'the list primitive answered through the surface');
  assert.ok(seen.listed!.some((c) => c.capabilityId === 'public-research'), 'requester-authorized list only');
  const rec = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(rec?.state, 'completed', 'tool-lane assistance materialized + completed');
  await r.gateway.dispose();
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('D3: generic narrative marker lane — mux-native utility through the marker lane — Mux resolves host-side, same worker resumes', async () => {
  const r = await rig(undefined, 'generic-capability');
  assert.equal((await r.store.rawData()).projects[0].templateId, 'blank');
  assert.ok((await r.store.rawData()).bots.every(b => b.tradingRole === undefined), 'generic seats have no Trading authority');
  let asked = false;
  r.invoker.forge = (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.seatRole === 'analyst' && task === 'quant' && !asked) {
      asked = true;
      return { text: JSON.stringify({ analysis: 'need the mean', intent: null, mux_capability_request: { capabilityId: 'deterministic-math', args: { op: 'mean', values: [4, 8, 12] } } }) };
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  // The synthetic fixture includes retained job history. Only
  // this run can prove whether the host-solvable request delegated work.
  const ev = (await events(r, PROJECT_ID)).filter((e) => e.jobId === job.id);
  assert.ok(ev.some((e) => e.payload.action === 'capability-resolved-mux'), 'host-side resolution recorded');
  assert.equal(ev.some((e) => e.payload.action === 'assistance-requested'), false, 'no assistance for host-solvable work');
  assert.equal(Object.keys(done.workGraph?.assist ?? {}).length, 0, 'this run created no helper package');
  const resume = done.route.find((s) => s.note?.includes('Mux resolved deterministic-math'));
  assert.ok(resume !== undefined && resume.status === 'completed', 'same worker resumed with the result');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('D4: generic narrative marker lane — no eligible office → Management escalation recorded; Jev/Manager never do domain work', async () => {
  const r = await rig(undefined, 'generic-capability');
  assert.equal((await r.store.rawData()).projects[0].templateId, 'blank');
  assert.ok((await r.store.rawData()).bots.every(b => b.tradingRole === undefined), 'generic seats have no Trading authority');
  let asked = false;
  r.invoker.forge = (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.seatRole === 'analyst' && task === 'quant' && !asked) {
      asked = true;
      return { text: JSON.stringify({ analysis: 'need something nobody owns', intent: null, mux_capability_request: { capabilityId: 'orbital-telem', purpose: 'nobody owns this' } }) };
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  const ev = await events(r, PROJECT_ID);
  // Unknown capability → 'unavailable' deny + a durable FAILED obligation.
  // IR-07: the parent package cannot silently complete on an unresolved
  // required capability — the job terminalizes 'failed' with the escalation
  // recorded FOR Management rather than claiming success.
  assert.ok(ev.some((e) => e.payload.action === 'capability-denied'), 'denial recorded');
  assert.ok(ev.some((e) => e.payload.action === 'capability-escalated' || e.payload.action === 'capability-obligation-opened'), 'obligation/escalation recorded for Management');
  assert.equal(done.state, 'failed', 'required work with an unresolved capability obligation never completes');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══ E: BOUNDED RECOVERY — the exact Luna Terminal regression ═══════════════

const SUBJECTLESS_TERMINAL = {
  approvalId: 'forge-subjectless-terminal',
  title: 'Codex command permission',
  detail: 'powershell.exe -Command "Invoke-RestMethod -Uri https://api.binance.com/api/v3/ticker/bookTicker?symbol=BTCUSDT"',
  choices: [{ id: 'accept', label: 'Allow once' }, { id: 'decline', label: 'Decline' }],
};

test('E1: exact defect — subjectless Terminal → auto-denied → ONE recovery → mux utility resolves → quant completes', async () => {
  const r = await rig();
  let phase = 0;
  r.invoker.forge = async (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.tradingRole === 'quant' && task === 'quant') {
      if (phase === 0) {
        phase = 1;
        // THE real defect shape: a subjectless native Terminal approval.
        req.hooks.onApproval({ ...SUBJECTLESS_TERMINAL, at: new Date().toISOString() });
        return { text: 'forbidden' };
      }
      if (phase === 1) {
        phase = 2;
        // The retry sees the recovery notice + safe lanes — it asks Mux.
        assert.ok(req.prompt.includes('CapabilityRecoveryNotice'), 'retry carries the notice');
        await r.invoker.scoped(req, 'mux_request_capability', { capabilityId: 'deterministic-math', purpose: 'Synthetic mean calculation', args: { op: 'mean', values: [1, 2, 3] } });
        return { text: JSON.stringify({ analysis: 'Synthetic request submitted through scoped capability tool', intent: null }) };
      }
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  const ev = await events(r, PROJECT_ID);
  const viol = ev.filter((e) => e.payload.action === 'tool-policy-violation');
  assert.equal(viol.length, 1, 'exactly one violation — the retry stayed inside policy');
  assert.ok(ev.some((e) => e.payload.action === 'capability-recovery-started'), 'recovery recorded');
  assert.equal(ev.some((e) => e.payload.action === 'capability-recovery-exhausted'), false);
  assert.ok(ev.some((e) => e.payload.action === 'capability-resolved-mux'), 'need resolved via Mux utility');
  const denied = (await r.store.rawData()).invocations.find((i) => i.jobId === done.id && i.failureCode === 'role-policy-violation')!;
  assert.equal(denied.pendingApproval, null, 'no human approval minted');
  assert.ok(r.invoker.decideCalls.some((d) => d.approvalId === 'forge-subjectless-terminal' && d.choice === 'decline'), 'decline answered on the wire');
  const retry = done.route.find((s) => s.recoveryFor !== undefined);
  assert.ok(retry !== undefined && retry.status === 'completed', 'the SAME package retried once');
  assert.equal(done.workGraph?.packages?.quant?.state, 'completed', 'the recovered package reaches terminal truth');
  assert.equal(done.state, 'completed', 'the run completes — the superseded violation does not poison the package');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('E2: second violation → exhausted → WorkPackage fails closed, no infinite retry', async () => {
  const r = await rig();
  r.invoker.forge = (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.tradingRole === 'quant' && task === 'quant') {
      req.hooks.onApproval({ ...SUBJECTLESS_TERMINAL, approvalId: `t-${req.invocationId}`, at: new Date().toISOString() });
      return { text: 'forbidden again' };
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  const ev = await events(r, PROJECT_ID);
  const viol = ev.filter((e) => e.payload.action === 'tool-policy-violation');
  assert.equal(viol.length, 2, 'exactly two violations — the retry died, never a third');
  assert.ok(ev.some((e) => e.payload.action === 'capability-recovery-started'), 'first recovery happened');
  assert.ok(ev.some((e) => e.payload.action === 'capability-recovery-exhausted'), 'exhaustion recorded');
  assert.equal(done.route.filter((s) => s.recoveryFor !== undefined).length, 1, 'exactly ONE retry — never infinite');
  const pkg = done.workGraph?.packages?.quant;
  if (pkg !== undefined) assert.equal(pkg.state === 'failed' || pkg.state === 'cancelled' || pkg.state === 'skipped', true, 'quant package fails closed');
  assert.equal(done.state, 'failed', 'job fails closed on a required package');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('E3: execution roles and decision-gated packets are NEVER auto-retried', () => {
  // The proposal packet is decision-gated and owned by the executor — a
  // forbidden capability there fails closed instantly (no recovery lane).
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'execution' }, { capability: 'execution', seatRole: 'executor' }), false);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'execution' }, { capability: 'quant', seatRole: 'analyst' }), false);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'quant' }, { capability: 'execution', seatRole: 'executor' }), false);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'quant' }, { capability: 'quant', seatRole: 'analyst' }), true);
  assert.equal(capabilityRecoveryEligible({ tradingRole: 'research' }, { capability: 'research', seatRole: 'researcher' }), true);
  assert.equal(capabilityRecoveryEligible({ tradingRole: undefined }, { capability: 'quant' }), false, 'unroled seat never earns a retry');
});

test('E4: recovery via assistance — retry requests research help → Muse answers → quant resumes', async () => {
  const r = await rig();
  let phase = 0;
  r.invoker.forge = async (req) => {
    const task = /packet "[^"]*" \(([^)]+)\)/.exec(req.prompt)?.[1];
    if (req.bot.tradingRole === 'quant' && task === 'quant') {
      if (phase === 0) { phase = 1; req.hooks.onApproval({ ...SUBJECTLESS_TERMINAL, at: new Date().toISOString() }); return { text: 'forbidden' }; }
      if (phase === 1) {
        phase = 2;
        await r.invoker.scoped(req, 'mux_request_capability', { capabilityId: 'public-research', purpose: 'Synthetic source verification', args: { symbol: 'BTCUSDT' } });
        return { text: JSON.stringify({ analysis: 'Synthetic request submitted through scoped capability tool', intent: null }) };
      }
    }
    return null;
  };
  const job = await startTeam(r);
  const done = await untilTerminal(r.store, PROJECT_ID, job.id);
  const ev = await events(r, PROJECT_ID);
  assert.ok(ev.some((e) => e.payload.action === 'capability-recovery-started'));
  assert.ok(ev.some((e) => e.payload.action === 'assistance-routed'), 'retry resolves through assistance');
  const rec = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(rec?.state, 'completed');
  rmSync(r.dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ═══ F: PRESERVATION — the synthetic graph upgrades cleanly ══════════════════════

test('F1: synthetic workGraph gains capability config and the additive required-review fence; existing content, decisions and history survive', async () => {
  const { store, dir, sourceData } = await loadSyntheticTradingStore();
  const before = sourceData.projects.find((p) => p.id === PROJECT_ID)!;
  const loadedBefore = await store.rawData();
  const up = await store.upgradeProjectWorkGraph(PROJECT_ID);
  const loadedAfter = await store.rawData();
  const after = loadedAfter.projects.find((p) => p.id === PROJECT_ID)!;
  assert.ok(up.state === 'upgraded' || up.state === 'current');
  const bg = before.workGraph!, ag = after.workGraph!;
  // R8 intentionally adds the missing reviewer fence to FUTURE work. Every
  // unrelated field on existing packets remains byte-for-byte preserved.
  for (const original of bg.packets) {
    const actual = ag.packets.find(p => p.taskId === original.taskId)!;
    assert.ok(actual, `original ${original.taskId} remains`);
    const { dependsOnTaskIds: originalDeps, ...originalContent } = original;
    const { dependsOnTaskIds: actualDeps, ...actualContent } = actual;
    assert.deepEqual(actualContent, originalContent, `${original.taskId} content, ownership and decision activation preserved`);
    const requiredDeps = original.taskId === 'proposal' ? ['risk'] : original.seatRole === 'reviewer' || original.taskId === 'risk' ? ['research', 'quant'] : [];
    assert.deepEqual(actualDeps, [...new Set([...originalDeps, ...requiredDeps])], `${original.taskId} only gains required review prerequisites`);
  }
  const risk = ag.packets.find(p => p.taskId === 'risk')!;
  assert.ok(risk);
  assert.equal(risk.required, true);
  assert.equal(risk.seatRole, 'reviewer');
  assert.deepEqual(risk.dependsOnTaskIds, ['research', 'quant']);
  assert.deepEqual(ag.packets.filter(p => !bg.packets.some(b => b.taskId === p.taskId)).map(p => p.taskId), bg.packets.some(p => p.taskId === 'risk') ? [] : ['risk']);
  assert.deepEqual(ag.relations, bg.relations, 'relations preserved exactly');
  assert.equal(ag.decisionPrompt, bg.decisionPrompt, 'decision gate preserved');
  assert.deepEqual(loadedAfter.jobs, loadedBefore.jobs, 'historical jobs keep their recorded graphs');
  assert.deepEqual(loadedAfter.bots, loadedBefore.bots, 'seat identities and bindings preserved');
  assert.deepEqual(loadedAfter.offices, loadedBefore.offices, 'office configuration preserved');
  assert.ok((ag.capabilities ?? []).some((c) => c.id === 'public-research' && c.officeId !== undefined), 'research capability backfilled onto the real office');
  const q = Object.values((await store.projectDetail(PROJECT_ID)).offices).find((o) => o.capabilities?.includes('quant'))!;
  assert.ok((ag.capabilities ?? []).some((c) => c.id === 'bounded-approved-execution' && c.officeId === q.id && c.delegable === false), 'non-delegable execution capability declared');
  assert.equal((await store.upgradeProjectWorkGraph(PROJECT_ID)).state, 'current', 'the combined backfill is idempotent');
  assert.deepEqual((await store.projectDetail(PROJECT_ID)).project.workGraph, ag);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
