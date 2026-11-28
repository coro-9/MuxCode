// Trading role/tool isolation — deterministic acceptance matrix.
// Zero provider/model turns: the gateway is real, the scoped-invocation
// runner is a fixture that plays the model's tool calls through the same
// gateway surface a real provider surface would land on.

import test from 'node:test';
import assert from 'node:assert/strict';
import { TradingToolGateway, type TradingSurfaceScope } from '../trading/tool-gateway.js';
import { compileTradingRolePolicy, TRADING_ROLE_TOOL_ALLOWLIST, type TradingInvocationPhase } from '../trading/tool-policy.js';
import { compileTradingToolSurface } from '../trading/tool-surface.js';
import { TRADING_TOOL_IDS, isTradingToolId } from '../trading/tool-specs.js';
import { assertTradingAutomationReady } from '../trading/authority.js';
import { TRADING_OFFICES, TRADING_TOPOLOGY, type SymbolRules, type MarketSnapshot, type EvidencePacket } from '../../trading/contracts.js';
import { quant } from '../trading/math.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import { MuxBotRunner } from './runner.js';
import { MUXBOT_BLANK, migrateOfficeLayer } from './store.js';
import { acceptNativeResult } from './accepted-result.js';
import { resultContract, resultSchema } from '../trading/result-contract.js';
import { evaluateDecisionReadiness } from '../../muxbot/decision-readiness.js';

const now = Date.now();
const eventsOf = () => {
  const events: Record<string, unknown>[] = [];
  return { events, emit: async (_p: string, payload: Record<string, unknown>) => { events.push(payload); } };
};
const scope = (over: Partial<TradingSurfaceScope> = {}): TradingSurfaceScope => ({
  projectId: 'p', jobId: 'job', invocationId: `inv-${Math.random()}`, officeId: 'o',
  seatRole: 'researcher', role: 'research', workPackageId: 'research',
  phase: 'pre-approval', environment: 'PAPER', approvalId: null, ...over,
});

// ── POLICY (items 1–7): canonical role surfaces ──────────────────────────────

test('canonical role policy: manager/Jev/research/risk/quant/exec pre+post', () => {
  const allow = (role: (typeof TRADING_ROLE_TOOL_ALLOWLIST) extends Record<infer R, unknown> ? R : never, phase: TradingInvocationPhase) =>
    compileTradingRolePolicy({ jobId: 'j', invocationId: 'i', projectId: 'p', officeId: 'o', seatRole: 'worker', role, workPackageId: 'w', phase, environment: 'PAPER', approval: { approvalId: null } });
  assert.deepEqual(allow('manager', 'pre-approval').allowedToolIds, ['trading_packet_read']);
  assert.deepEqual(allow('manager', 'journal').allowedToolIds, ['trading_packet_read', 'trading_journal_submit']);
  assert.ok(allow('manager', 'journal').deniedCapabilities.includes('execution'));
  // Jev is a coordinator: never a model seat; even a forged scope yields a zero-tool policy.
  const jev = compileTradingRolePolicy({ jobId: 'j', invocationId: 'i', projectId: 'p', officeId: 'o', seatRole: 'coordinator', role: 'coordinator' as never, workPackageId: null, phase: 'pre-approval', environment: null, approval: { approvalId: null } });
  assert.deepEqual(jev.allowedToolIds, []);
  assert.ok(jev.deniedCapabilities.includes('execution'));
  const research = allow('research', 'pre-approval');
  assert.ok(research.allowedToolIds.includes('trading_market_snapshot') && !research.allowedToolIds.includes('trading_execution_request'));
  const risk = allow('risk', 'pre-approval');
  assert.ok(risk.allowedToolIds.includes('trading_risk_check') && risk.allowedToolIds.includes('trading_order_preview') && !risk.allowedToolIds.includes('trading_execution_request'));
  const quantP = allow('quant', 'pre-approval');
  assert.ok(quantP.allowedToolIds.includes('trading_backtest') && !quantP.allowedToolIds.includes('trading_execution_request'));
  const execPre = allow('execution', 'pre-approval');
  assert.ok(!execPre.allowedToolIds.includes('trading_execution_request'));
  assert.equal(execPre.executionCapability, 'none');
  const execPost = compileTradingRolePolicy({ jobId: 'j', invocationId: 'i', projectId: 'p', officeId: 'o', seatRole: 'executor', role: 'execution', workPackageId: 'execution', phase: 'post-approval', environment: 'PAPER', approval: { approvalId: 'a1' } });
  assert.deepEqual(execPost.allowedToolIds, ['trading_execution_request', 'trading_reconcile_status', 'trading_packet_read']);
  assert.equal(execPost.executionCapability, 'approval-bound-single-use');
  // Policy is hashed/frozen identity — receipts cite the hash, not the body.
  assert.match(execPost.policyHash, /^[a-f0-9]{64}$/);
  // Unknown phase for a role = zero tools, never a guess.
  assert.deepEqual(allow('research', 'post-approval').allowedToolIds, []);
});

// ── PROVIDER SURFACE (items 8–14) ────────────────────────────────────────────

test('Muse surface: session mcpServers schema only, no ignored custom keys', async () => {
  const { emit, events } = eventsOf();
  const gw = new TradingToolGateway({ emit });
  const sc = scope({ role: 'research', seatRole: 'researcher' });
  const opened = gw.openSurface(sc);
  const compiled = await compileTradingToolSurface({ providerKind: 'muse', model: 'spark', scope: sc, opened, gateway: gw, serverScript: 'C:/app/trading-mcp-server.js', workspaceRoot: 'C:/w' });
  assert.equal(compiled.kind, 'muse-mcp');
  if (compiled.kind !== 'muse-mcp') return;
  const spec = compiled.mcpServers['muxcode-trading'];
  // Only live-schema SessionMcpServerConfig fields — nothing invented.
  assert.deepEqual(Object.keys(spec).sort(), ['args', 'command', 'env', 'mode', 'transport'].sort());
  assert.equal(spec.transport, 'stdio');
  assert.deepEqual(spec.args, ['C:/app/trading-mcp-server.js']);
  // Env carries ONLY the closed contract — no provider/Binance secrets.
  assert.deepEqual(Object.keys(spec.env ?? {}).sort(), ['ELECTRON_RUN_AS_NODE', 'MUXCODE_TRADING_GATEWAY_URL', 'MUXCODE_TRADING_POLICY_FILE', 'MUXCODE_TRADING_SESSION_TOKEN'].sort());
  assert.match(spec.env!.MUXCODE_TRADING_GATEWAY_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.ok(events.some(e => e.action === 'tool-surface-created' && e.policyHash === compiled.policyHash));
  // tools/list over the surface equals exactly the role allowlist.
  assert.deepEqual(gw.listTools(sc.invocationId), [...TRADING_ROLE_TOOL_ALLOWLIST.research['pre-approval']]);
});

test('Muse surface without a bundled child script fails closed', async () => {
  const gw = new TradingToolGateway({ emit: async () => {} });
  const sc = scope();
  const opened = gw.openSurface(sc);
  const compiled = await compileTradingToolSurface({ providerKind: 'muse', model: 'spark', scope: sc, opened, gateway: gw, workspaceRoot: 'C:/w' });
  assert.equal(compiled.kind, 'unsupported');
});

test('Codex surfaces per role: dynamicTools exactly the policy allowlist', async () => {
  const gw = new TradingToolGateway({ emit: async () => {} });
  for (const [role, seatRole, phase, expectExec] of [
    ['manager', 'manager', 'pre-approval', false],
    ['risk', 'reviewer', 'pre-approval', false],
    ['quant', 'analyst', 'pre-approval', false],
    ['execution', 'executor', 'pre-approval', false],
    ['execution', 'executor', 'post-approval', true],
  ] as const) {
    const sc = scope({ role, seatRole: seatRole as never, phase, approvalId: phase === 'post-approval' ? 'ap1' : null, workPackageId: phase === 'post-approval' ? 'execution' : role });
    const opened = gw.openSurface(sc);
    const compiled = await compileTradingToolSurface({ providerKind: 'codex', model: 'luna', scope: sc, opened, gateway: gw, workspaceRoot: 'C:/w' });
    assert.equal(compiled.kind, 'codex-dynamic', `${role}/${phase}`);
    if (compiled.kind !== 'codex-dynamic') continue;
    const names = compiled.surface.tools.map(t => t.name);
    assert.deepEqual(names, [...opened.policy.allowedToolIds]);
    assert.equal(names.includes('trading_execution_request'), expectExec);
  }
});

test('unsupported providers fail closed — no silent unscoped surface', async () => {
  const gw = new TradingToolGateway({ emit: async () => {} });
  for (const providerKind of ['copilot', 'kimi', 'grok', 'unknown-future']) {
    const sc = scope({ invocationId: `inv-${providerKind}` });
    const opened = gw.openSurface(sc);
    const compiled = await compileTradingToolSurface({ providerKind, model: 'm', scope: sc, opened, gateway: gw, workspaceRoot: 'C:/w' });
    assert.equal(compiled.kind, 'unsupported', providerKind);
  }
});

// ── NEGATIVE AUTHORITY (items 15–28) ─────────────────────────────────────────

test('host authority denies forbidden/bypass calls with zero side effects', async () => {
  const { emit, events } = eventsOf();
  const gw = new TradingToolGateway({ emit });
  const surfaces: [string, TradingSurfaceScope][] = [
    ['manager', scope({ role: 'manager', seatRole: 'manager', workPackageId: 'decision' })],
    ['research', scope({ role: 'research', seatRole: 'researcher' })],
    ['risk', scope({ role: 'risk', seatRole: 'reviewer', workPackageId: 'proposal' })],
    ['quant', scope({ role: 'quant', seatRole: 'analyst', workPackageId: 'quant' })],
    ['exec-pre', scope({ role: 'execution', seatRole: 'executor', workPackageId: 'proposal' })],
  ];
  const opened = surfaces.map(([name, s]) => [name, gw.openSurface(s)] as const);
  for (const [name, s] of surfaces) {
    const r = await gw.call(s.invocationId, 'trading_execution_request', { proposalId: 'x' });
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /TRADING_TOOL_DENIED/);
  }
  // Unknown tool ids are never dispatched.
  for (const bogus of ['trading_private_balance', 'shell', 'trading_execute_now', 'fs_read_secret'])
    assert.match((await gw.call(surfaces[1][1].invocationId, bogus, {})).content[0].text, /TRADING_TOOL_UNKNOWN/);
  // Loopback bypass: no token / forged token cannot reach a surface.
  assert.match((await gw.callByToken('trs_forged', 'trading_market_snapshot', {})).content[0].text, /TRADING_SURFACE_UNKNOWN/);
  // Wrong invocation identity: surface A cannot use B's capability — A has none.
  const post = scope({ role: 'execution', seatRole: 'executor', workPackageId: 'execution', phase: 'post-approval', approvalId: 'approval-A', invocationId: 'inv-A' });
  const other = scope({ role: 'execution', seatRole: 'executor', workPackageId: 'execution', phase: 'post-approval', approvalId: 'approval-B', invocationId: 'inv-B' });
  const oa = gw.openSurface(post), ob = gw.openSurface(other);
  gw.bindExecutor(async () => ({ content: [{ type: 'text', text: 'EXECUTED' }] }));
  const cap = gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'execution', invocationId: 'inv-A', proposalId: 'prop', approvalId: 'approval-A', previewHash: 'h', environment: 'PAPER', symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.1', price: '100', expiresAt: now + 60000 });
  assert.equal(cap.uses, 0);
  // B's invocation cannot consume A's capability (capability is scoped to invocationId).
  assert.match((await gw.call('inv-B', 'trading_execution_request', { proposalId: 'prop' })).content[0].text, /TRADING_CAPABILITY_UNBOUND/);
  // Wrong approval on the surface binding fails.
  assert.match((await gw.call('inv-B', 'trading_execution_request', { proposalId: 'prop' })).content[0].text, /TRADING_CAPABILITY_UNBOUND/);
  // Proposal mismatch on the capable invocation.
  assert.match((await gw.call('inv-A', 'trading_execution_request', { proposalId: 'different' })).content[0].text, /TRADING_CAPABILITY_UNBOUND/);
  // Correct use consumes once; a second request is refused.
  const ok = await gw.call('inv-A', 'trading_execution_request', { proposalId: 'prop' });
  assert.equal(ok.isError, undefined);
  assert.match((await gw.call('inv-A', 'trading_execution_request', { proposalId: 'prop' })).content[0].text, /TRADING_CAPABILITY_CONSUMED/);
  // Closed surface denies everything.
  await gw.closeSurface(other.invocationId, 'test');
  assert.match((await gw.call('inv-B', 'trading_packet_read', { taskId: 'x' })).content[0].text, /TRADING_SURFACE_CLOSED/);
  // Capability ids/tokens never appear in emitted events.
  const raw = JSON.stringify(events);
  assert.ok(!raw.includes('trs_'), 'surface token never serialized');
  assert.ok(events.some(e => e.action === 'execution-capability-issued') && events.some(e => e.action === 'execution-capability-used'));
  void opened; void oa; void ob;
});

test('capability lifecycle: approval binding, expiry, job-terminal revoke', async () => {
  let clock = now;
  const { emit, events } = eventsOf();
  const gw = new TradingToolGateway({ emit, now: () => clock });
  // No approval on the surface => no capability can be issued.
  const pre = scope({ role: 'execution', seatRole: 'executor', workPackageId: 'execution', phase: 'post-approval', approvalId: null, invocationId: 'inv-no' });
  gw.openSurface(pre);
  assert.throws(() => gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'execution', invocationId: 'inv-no', proposalId: 'p1', approvalId: 'a', previewHash: 'h', environment: 'PAPER', symbol: 'S', side: 'BUY', type: 'LIMIT', quantity: '1', price: null, expiresAt: clock + 60000 }), /TRADING_CAPABILITY_APPROVAL_UNBOUND/);
  // Non-executor roles cannot hold a capability even post-approval.
  const mgr = scope({ role: 'manager', seatRole: 'manager', phase: 'post-approval', approvalId: 'a', invocationId: 'inv-mgr', workPackageId: 'x' });
  gw.openSurface(mgr);
  assert.throws(() => gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'x', invocationId: 'inv-mgr', proposalId: 'p1', approvalId: 'a', previewHash: 'h', environment: 'PAPER', symbol: 'S', side: 'BUY', type: 'LIMIT', quantity: '1', price: null, expiresAt: clock + 60000 }), /TRADING_CAPABILITY_ROLE_DENIED/);
  // Environment mismatch is denied at consume time.
  const envS = scope({ role: 'execution', seatRole: 'executor', phase: 'post-approval', approvalId: 'a2', invocationId: 'inv-env', workPackageId: 'execution', environment: 'PAPER' });
  gw.openSurface(envS);
  gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'execution', invocationId: 'inv-env', proposalId: 'p2', approvalId: 'a2', previewHash: 'h', environment: 'SPOT_TESTNET', symbol: 'S', side: 'BUY', type: 'LIMIT', quantity: '1', price: null, expiresAt: clock + 60000 });
  assert.match((await gw.call('inv-env', 'trading_execution_request', { proposalId: 'p2' })).content[0].text, /TRADING_CAPABILITY_ENV_MISMATCH/);
  // Expiry: advance past expiresAt => expired, event emitted, stays denied.
  const ex = scope({ role: 'execution', seatRole: 'executor', phase: 'post-approval', approvalId: 'a3', invocationId: 'inv-exp', workPackageId: 'execution' });
  gw.openSurface(ex);
  gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'execution', invocationId: 'inv-exp', proposalId: 'p3', approvalId: 'a3', previewHash: 'h', environment: 'PAPER', symbol: 'S', side: 'BUY', type: 'LIMIT', quantity: '1', price: null, expiresAt: clock + 1000 });
  clock += 2000;
  assert.match((await gw.call('inv-exp', 'trading_execution_request', { proposalId: 'p3' })).content[0].text, /TRADING_CAPABILITY_EXPIRED/);
  assert.ok(events.some(e => e.action === 'execution-capability-expired'));
  // Job-terminal revoke closes surfaces and issued capabilities.
  const term = scope({ role: 'execution', seatRole: 'executor', phase: 'post-approval', approvalId: 'a4', invocationId: 'inv-term', workPackageId: 'execution' });
  gw.openSurface(term);
  gw.issueExecutionCapability({ projectId: 'p', jobId: 'job', workPackageId: 'execution', invocationId: 'inv-term', proposalId: 'p4', approvalId: 'a4', previewHash: 'h', environment: 'PAPER', symbol: 'S', side: 'BUY', type: 'LIMIT', quantity: '1', price: null, expiresAt: clock + 60000 });
  await gw.revokeForJob('job', 'terminal');
  assert.match((await gw.call('inv-term', 'trading_execution_request', { proposalId: 'p4' })).content[0].text, /TRADING_SURFACE_CLOSED/);
  assert.ok(events.some(e => e.action === 'execution-capability-revoked' && e.reason === 'terminal'));
});

test('forged scope: seatRole that maps to a different authority role cannot open a surface', () => {
  const gw = new TradingToolGateway({ emit: async () => {} });
  // A 'worker' seatRole claims the 'execution' authority role — refused.
  assert.throws(() => gw.openSurface(scope({ seatRole: 'worker' as never, role: 'execution' })), /TRADING_SCOPE_ROLE_MISMATCH/);
  // A coordinator seatRole can never carry a trading authority role.
  assert.throws(() => gw.openSurface(scope({ seatRole: 'coordinator' as never, role: 'manager' })), /TRADING_SCOPE_ROLE_MISMATCH/);
});

test('interlock: only the wired isolation stack lifts it', () => {
  assert.throws(() => assertTradingAutomationReady(false), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
  assertTradingAutomationReady(true);
});

// ── OFFICE INTEGRATION / POST-APPROVAL / FINAL MANAGER (items 36–49) ─────────

const rules = (): SymbolRules => ({ symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, orderTypes: ['LIMIT', 'MARKET'], environment: 'PAPER', fetchedAt: now,
  filters: [{ filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' }, { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' }, { filterType: 'MIN_NOTIONAL', minNotional: '5', applyToMarket: true, avgPriceMins: 0 }], exchangeFilters: [] });
const intent = { symbol: 'BTCUSDT', side: 'BUY' as const, type: 'LIMIT' as const, quantity: '0.1', price: '100' };
const snapshot = (): MarketSnapshot => ({ id: 'snapshot', symbol: 'BTCUSDT', venue: 'BINANCE_SPOT', researchMarket: 'LIVE_PUBLIC', capturedAt: now, serverTime: now, price: '100', bid: '99.99', ask: '100', volume: '1000', quoteVolume: '100000', spreadBps: 1,
  candles: Array.from({ length: 100 }, (_, i) => ({ openTime: now - (101 - i) * 3600000, closeTime: now - (100 - i) * 3600000 - 1, open: 99 + i / 100, close: 99.5 + i / 100, high: 101, low: 98, volume: 10 })), bids: [['99.99', '10']], asks: [['100', '10']] });
const evidence = (): EvidencePacket => ({ generatedAt: now, symbol: 'BTCUSDT', snapshotId: 'snapshot', horizon: 'One day', sources: [
  { url: 'https://project.example/news', title: 'Primary announcement', publishedAt: now - 1000, retrievedAt: now, primary: true, kind: 'recent', claim: 'A fixture announcement' },
  { url: 'https://independent.example.org/news', title: 'Independent challenge', publishedAt: now - 2000, retrievedAt: now, primary: false, kind: 'recent', claim: 'A fixture contradiction' },
], catalysts: [{ fact: 'Fixture fact', sourceUrls: ['https://project.example/news', 'https://independent.example.org/news'] }], contradictoryEvidence: ['Fixture counterpoint'], uncertainty: ['Future is unknown'], thesis: 'Fixture thesis', invalidation: 'Break below 90', entryLogic: 'Limit', exitLogic: 'Manual review', riskNotes: ['Maximum notional 10'] });

/** Service fixture with the REAL gateway and a fake scoped-invocation lane
 * that plays the model's gateway calls — zero provider turns. */
function isolatedFixture(opts: { environment?: 'PAPER' | 'SPOT_TESTNET'; noteMarkers?: boolean; decision?: unknown } = {}) {
  const environment = opts.environment ?? 'PAPER';
  let disk: TradingData = structuredClone(TRADING_BLANK), calls = 0;
  const observed: Record<string, unknown>[] = [];
  const s = { projectId: 'project', jobId: 'job', environment, snapshot: snapshot(), quant: quant(snapshot()), evidence: null, verdict: 'RESEARCHING' as const, review: 'PENDING' as const, reason: null, proposalId: null };
  disk.sessions.push(s);
  const packets: Record<string, unknown> = {
    research: evidence(), quant: { analysis: 'Fixture deterministic quant interpretation', intent },
    challenge: { challenge: 'Fixture independent challenge', contradictoryEvidence: ['Downside'], supported: true },
    risk: { verdict: 'PASS', reasons: ['Fixture bounded risk'], evidenceSnapshotId: 'snapshot', intent },
    decision: opts.decision ?? { verdict: environment === 'PAPER' ? 'PAPER_TRADE_REQUEST' : 'TESTNET_TRADE_REQUEST', reason: 'Fixture', intent },
    proposal: intent,
  };
  packets['predecision-risk'] = packets.risk;
  const specs = [['research', 'research'], ['quant', 'quant'], ['challenge', 'research'], ['predecision-risk', 'risk'], ['risk', 'risk'], ['decision', 'manager'], ['proposal', 'execution']];
  const invocations: any[] = specs.map(([name, role]) => ({ id: name, jobId: 'job', stepId: `step-${name}`, botId: role, engineKind: 'provider', status: 'completed', failureCode: null, providerId: 'codex', providerRunId: name, providerSessionId: `fixture-session-${name}`, resultText: JSON.stringify(packets[name]), toolReceipts: name === 'research' ? [{ kind: 'webSearch', title: 'Public web search and source fetch', state: 'completed', sources: evidence().sources.map((x, n) => ({ id: String(n), url: x.url })) }] : [] }));
  const offices = [
    { id: 'office-management', type: 'management', name: 'Management', department: null, capabilities: [] },
    { id: 'office-research', type: 'work', name: 'Research & Risk', department: 'research', capabilities: ['research', 'evidence', 'review'] },
    { id: 'office-quant', type: 'work', name: 'Quant & Execution', department: 'quant', capabilities: ['quant', 'analysis', 'execution'] },
  ];
  const stepOf = (name: string, botId: string, extra: Record<string, unknown>) =>
    ({ stepId: `step-${name}`, kind: 'invoke', stage: 'execute', status: 'completed', invocationId: name, botId, ...(opts.noteMarkers === true ? { note: `trading:${name}` } : {}), ...extra });
  const job: any = {
    id: 'job', projectId: 'project', state: 'completed',
    snapshot: { offices: Object.fromEntries(offices.map(o => [o.id, o])), bots: Object.fromEntries(specs.map(([, role]) => [role, { engineKind: 'provider', providerId: 'codex', tradingRole: role, slotKey: 'worker-1', officeId: role === 'manager' ? 'office-management' : ['quant', 'execution'].includes(role) ? 'office-quant' : 'office-research', seatRole: ({ manager: 'manager', research: 'researcher', quant: 'analyst', risk: 'reviewer', execution: 'executor' } as Record<string, string>)[role] }])) },
    route: opts.noteMarkers === true
      // Legacy shape: notes present, generic identity ABSENT — must not resolve.
      ? specs.map(([name, role]) => ({ stepId: `step-${name}`, kind: 'invoke', status: 'completed', invocationId: name, botId: role, note: `trading:${name}` }))
      : [
        stepOf('research', 'research', { taskId: 'research', officeId: 'office-research' }),
        stepOf('quant', 'quant', { taskId: 'quant', officeId: 'office-quant' }),
        stepOf('challenge', 'research', { taskId: 'challenge', officeId: 'office-research' }),
        stepOf('predecision-risk', 'risk', { taskId: 'risk', officeId: 'office-research' }),
        stepOf('risk', 'risk', { taskId: 'proposal', stage: 'review', officeId: 'office-research' }),
        stepOf('proposal', 'execution', { taskId: 'proposal', officeId: 'office-quant' }),
        stepOf('decision', 'manager', { stage: 'decide', role: 'manager', decisionKey: 'management', officeId: 'office-management' }),
      ],
  };
  job.dispatchPlan = { packets: ['research', 'quant', 'challenge', 'risk'].map(taskId => ({ taskId, required: true,
    seatRole: taskId === 'risk' ? 'reviewer' : taskId === 'quant' ? 'analyst' : 'researcher',
    dependsOnTaskIds: taskId === 'risk' ? ['research', 'quant'] : [], allowedOfficeIds: [taskId === 'quant' ? 'office-quant' : 'office-research'] })) };
  job.results = Object.fromEntries(job.route.map((st: any) => [st.stepId, { summary: 'Synthetic admitted packet', limitations: null }]));
  job.workGraph = { version: 1, packages: Object.fromEntries(job.dispatchPlan.packets.map((p: any) => [p.taskId, { state: 'completed', ownerOfficeId: p.allowedOfficeIds[0] }])), reviews: {}, obligations: {}, assist: {}, decisions: {} };
  // Synthetic protocol identities only: accepted by the production boundary,
  // never represented as retained or live provider evidence.
  function admit(inv: any, payload: unknown, contractId: string) {
    inv.resultText = JSON.stringify(payload); inv.expectedResultContract = resultContract(contractId);
    inv.nativeFinalResult = { state: 'completed', text: inv.resultText, providerSessionId: `fixture-native-${inv.id}`, providerTurnId: `fixture-turn-${inv.id}`, itemIds: [`fixture-item-${inv.id}`], mechanism: 'codex-item' };
    inv.acceptedResult = acceptNativeResult(inv.expectedResultContract, inv.nativeFinalResult, {
      projectId: 'project', jobId: inv.jobId, taskId: job.route.find((st: any) => st.stepId === inv.stepId)?.taskId ?? null,
      stepId: inv.stepId, invocationId: inv.id, botId: inv.botId, providerId: inv.providerId, providerSessionId: inv.providerSessionId,
      providerRunId: inv.providerRunId, nativeSessionId: inv.nativeFinalResult.providerSessionId, nativeTurnId: inv.nativeFinalResult.providerTurnId, itemIds: inv.nativeFinalResult.itemIds,
    }, resultSchema(contractId));
    assert.equal(inv.acceptedResult.state, 'validated', contractId);
  }
  for (const inv of invocations) admit(inv, packets[inv.id], 'trading.' + (inv.id === 'proposal' ? 'intent' : inv.id === 'predecision-risk' ? 'risk' : inv.id));
  const decision = invocations.find(i => i.id === 'decision');
  job.workGraph.decisions.management = { value: (packets.decision as any).verdict, invocationId: decision.id, stepId: decision.stepId, at: new Date(now).toISOString(),
    readiness: evaluateDecisionReadiness(job, job.route.find((st: any) => st.stepId === decision.stepId), invocations),
    resultRef: { contractId: decision.expectedResultContract.id, contractVersion: 1, invocationId: decision.id, payloadHash: decision.acceptedResult.payloadHash } };
  const market: any = { snapshot: async () => snapshot(), getSymbolRules: async () => ({ ...rules(), fetchedAt: now }), average: async () => ({ price: '100', mins: 5 }), get: async () => ({ price: '100' }) };
  const adapter: any = { environment, market, getSymbolRules: async () => ({ ...rules(), environment, fetchedAt: now }), getOpenOrders: async () => [], getBalances: async () => ({ USDT: '1000' }), validateOrder: async () => {}, placeOrder: async (_p: unknown, id: string) => { calls++; return { clientOrderId: id, orderId: '1', status: 'NEW', executedQty: '0', cumulativeQuoteQty: '0', averageFillPrice: null, fee: null, feeAsset: null, observedAt: now }; }, getOrder: async (_s: string, id: string) => ({ clientOrderId: id, orderId: '1', status: 'FILLED', executedQty: '0.1', cumulativeQuoteQty: '10', averageFillPrice: '100', fee: null, feeAsset: null, observedAt: now }) };
  const bots: any[] = [
    { id: 'manager', officeId: 'office-management', seatRole: 'manager', tradingRole: 'manager', slotKey: 'manager', enabled: true, engineKind: 'provider', providerId: 'codex', modelId: 'astra', name: 'Astra', permissionPolicy: 'ask' },
    { id: 'execution', officeId: 'office-quant', seatRole: 'executor', tradingRole: 'execution', slotKey: 'worker-1', enabled: true, engineKind: 'provider', providerId: 'codex', modelId: 'luna', name: 'Luna', permissionPolicy: 'ask' },
  ];
  const eventIds = new Set<string>();
  const store: any = { projectDetail: async () => ({ project: { templateId: 'trading' }, jobs: [], offices, bots }), getJob: async () => ({ job, invocations }), emitActivity: async (_p: string, _k: string, _e: string, payload: Record<string, unknown>) => { observed.push(payload); },
    emitTradingActivityOnce: async (_project: string, _job: string, id: string, payload: Record<string, unknown>) => { if (!eventIds.has(id)) { observed.push(payload); eventIds.add(id); } } };
  const persistence: any = { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (d: TradingData) => { disk = structuredClone(d); } };
  const scopedCalls: any[] = [];
  const gateway = new TradingToolGateway({ emit: async (_p: string, payload: Record<string, unknown>) => { observed.push(payload); } });
  const runner: any = {
    start: async () => ({ id: 'job' }),
    runScopedInvocation: async (input: any) => {
      scopedCalls.push(input);
      if (input.phase === 'post-approval') {
        const pid = disk.attempts.at(-1)?.preview.proposalId;
        const r = await gateway.call(input.invocationId, 'trading_execution_request', { proposalId: pid });
        await gateway.call(input.invocationId, 'trading_reconcile_status', {});
        return { id: input.invocationId, status: 'completed', resultText: r.content[0].text };
      }
      const facts = JSON.parse(input.instructions.slice(input.instructions.indexOf('Host facts: ') + 'Host facts: '.length));
      const journal = { version: 1, decisionRef: facts.decisionRef, reviewRef: facts.reviewRef, evidenceHash: facts.evidenceHash, outcomeHash: facts.outcomeHash, verdict: facts.verdict, review: facts.review, report: 'Synthetic Manager report: ' + JSON.stringify(facts.outcome) };
      const inv = { id: input.invocationId, jobId: input.jobId, stepId: input.stepId, botId: input.botId, stage: 'journal', engineKind: 'provider', status: 'completed', failureCode: null, providerId: 'codex', providerSessionId: `fixture-session-${input.invocationId}`, providerRunId: input.invocationId };
      admit(inv, journal, 'trading.journal'); invocations.push(inv);
      return inv;
    },
  };
  const service = new TradingService({ persistence, store, runner, market, testnet: adapter, gateway, now: () => now } as any);
  return { service, observed, scopedCalls, job, calls: () => calls, disk: () => structuredClone(disk) };
}

test('trading:* notes carry no authority — generic identity required', async () => {
  const f = isolatedFixture({ noteMarkers: true });
  const state = await f.service.prepare('project', 'job');
  assert.equal(state.sessions[0].verdict, 'RESEARCHING');
  assert.equal(state.sessions[0].finalization?.status, 'validation_failed');
  assert.equal(state.attempts.length, 0);
  assert.equal(f.scopedCalls.length, 0);
  assert.ok(!f.observed.some(e => e.action === 'trading-journal-completed'));
});

test('approved → new scoped executor invocation consumes capability; rejected → none', async () => {
  const f = isolatedFixture({ environment: 'SPOT_TESTNET' });
  const a = (await f.service.prepare('project', 'job')).attempts[0];
  const st = await f.service.approve('project', a.preview.proposalId, a.preview.hash, 'approve');
  assert.equal(st.attempts[0].state, 'SETTLED');
  assert.equal(f.calls(), 1);
  const exec = f.scopedCalls.find(c => c.phase === 'post-approval');
  assert.ok(exec, 'post-approval invocation scheduled');
  assert.equal(exec.seatRole, 'executor');
  assert.equal(exec.workPackageId, 'execution');
  assert.equal(exec.approvalId, st.attempts[0].approvalId);
  assert.equal(f.disk().attempts[0].executionCapabilityId !== undefined, true);
  assert.equal(f.disk().attempts[0].executionRef, exec.invocationId);
  // ExecutionResultPacket → Management → real journal invocation.
  const journal = f.scopedCalls.find(c => c.phase === 'journal');
  assert.ok(journal, 'final manager journal invocation scheduled');
  assert.equal(journal.seatRole, 'manager');
  const done = f.observed.find(e => e.action === 'trading-journal-completed');
  assert.ok(done && done.managerRef === journal.invocationId, 'journal records the real manager invocation');
  assert.ok(f.observed.some(e => e.action === 'execution-capability-issued') && f.observed.some(e => e.action === 'execution-capability-used'));
  assert.ok(f.observed.some(e => e.action === 'execution-result-packet'));
  // Rejected approval: zero EXECUTION scoped invocations — the final Manager
  // journal still runs on the rejection branch and records the truth.
  const r = isolatedFixture();
  const ra = (await r.service.prepare('project', 'job')).attempts[0];
  await r.service.approve('project', ra.preview.proposalId, ra.preview.hash, 'reject');
  assert.equal(r.calls(), 0);
  assert.equal(r.scopedCalls.filter(c => c.phase === 'post-approval').length, 0, 'no executor invocation after reject');
  assert.equal(r.scopedCalls.filter(c => c.phase === 'journal').length, 1, 'journal lane runs on rejection');
  assert.equal(r.disk().attempts[0].state, 'REJECTED');
});

test('NO_TRADE → separate authored journal binds the canonical decision; no execution lane opens', async () => {
  const f = isolatedFixture({ decision: { verdict: 'NO_TRADE', reason: 'Conflicting evidence', intent: null } });
  const state = await f.service.prepare('project', 'job');
  assert.equal(state.sessions[0].verdict, 'NO_TRADE');
  assert.equal(state.attempts.length, 0);
  assert.equal(f.scopedCalls.length, 1);
  assert.equal(f.scopedCalls[0].phase, 'journal');
  assert.equal(state.sessions[0].finalization?.status, 'completed');
  const done = f.observed.find(e => e.action === 'trading-journal-completed');
  assert.ok(done && done.managerRef === f.scopedCalls[0].invocationId && done.managerRef !== 'decision', 'journal has its own durable Manager invocation');
  assert.equal(done.decisionRef, 'decision');
});

test('missing packet withholds prepare; a host receipt never substitutes the Manager turn', async () => {
  const f = isolatedFixture();
  // Break the reviewer packet — the proposal's review step fails to resolve.
  f.job.route.find((s: any) => s.stage === 'review').status = 'failed';
  const state = await f.service.prepare('project', 'job');
  assert.equal(state.sessions[0].verdict, 'RESEARCHING');
  assert.equal(state.sessions[0].finalization?.status, 'validation_failed');
  assert.equal(state.attempts.length, 0);
  assert.equal(f.scopedCalls.length, 0);
  assert.ok(!f.observed.some(e => e.action === 'trading-journal-completed'));
});

test('scoped invocation lane requires the compiled surface (interlock stays fail-closed)', async () => {
  const runner = new MuxBotRunner({ store: { findJobByRequest: async () => null, projectDetail: async () => ({ project: { templateId: 'trading' } }) } } as any);
  await assert.rejects(runner.start({ projectId: 'p', clientRequestId: 'c', objective: 'x', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] }), /TRADING_PROVIDER_TOOL_ISOLATION_UNAVAILABLE/);
});

// ── TOPOLOGY (items 50–56) ───────────────────────────────────────────────────

test('template topology: 3 offices, Management = Astra+Jev only, 2 Muse + 2 Luna work seats', () => {
  assert.equal(TRADING_OFFICES.length, 3);
  const mgmt = TRADING_OFFICES.find(o => o.type === 'management');
  assert.equal(mgmt?.name, 'Management');
  const mgmtSeats = TRADING_TOPOLOGY.filter(t => t.office === 'management');
  assert.deepEqual(mgmtSeats.map(s => s.name), ['Astra', 'Jev']);
  assert.deepEqual(mgmtSeats.map(s => s.seatRole), ['manager', 'coordinator']);
  const research = TRADING_TOPOLOGY.filter(t => t.office === 'research-risk');
  assert.equal(research.length, 2);
  assert.ok(research.every(s => s.provider === 'muse' && s.model === 'spark'));
  assert.deepEqual(research.map(s => s.role), ['research', 'risk']);
  const quantExec = TRADING_TOPOLOGY.filter(t => t.office === 'quant-execution');
  assert.equal(quantExec.length, 2);
  assert.ok(quantExec.every(s => s.provider === 'codex' && s.model === 'luna'));
  assert.deepEqual(quantExec.map(s => s.role), ['quant', 'execution']);
  // Jev never invokes a model — coordinator has no provider/model binding.
  const jev = TRADING_TOPOLOGY.find(t => t.name === 'Jev');
  assert.equal(jev?.provider, null);
  assert.equal(jev?.model, null);
});

test('tool vocabulary is closed — no secret-bearing or generic-bypass tools exist', () => {
  assert.equal(new Set(TRADING_TOOL_IDS).size, TRADING_TOOL_IDS.length);
  for (const id of TRADING_TOOL_IDS) assert.ok(isTradingToolId(id));
  assert.ok(!isTradingToolId('trading_execute_direct') && !isTradingToolId('shell') && !isTradingToolId('account_balance'));
});

test('historical two-office trading project is preserved — migration normalizes fields only', () => {
  const data = structuredClone(MUXBOT_BLANK);
  data.projects.push({ id: 'old-p', schemaVersion: 1, revision: 1, name: 'Old Trading', templateId: 'trading', workspaceRef: null, connectorRefs: [], officeIds: ['m-old', 'w-old'], enabledToolIds: [], camera: { x: 0, y: 0, scale: 1 }, createdAt: 't', updatedAt: 't' } as any);
  data.offices.push({ id: 'm-old', projectId: 'old-p', revision: 1, type: 'management', name: 'Management', description: '', workflowProfile: 'custom', position: { x: 0, y: 0 }, parentManagementOfficeId: null, slots: {}, enabled: true } as any);
  data.offices.push({ id: 'w-old', projectId: 'old-p', revision: 1, type: 'work', name: 'Old Unified Office', description: '', workflowProfile: 'trading', position: { x: 0, y: 0 }, parentManagementOfficeId: 'm-old', slots: {}, enabled: true } as any);
  data.bots.push({ id: 'old-bot', projectId: 'old-p', officeId: 'w-old', slotKey: 'worker-1', revision: 1, name: 'Old Bot', enabled: true, engineKind: 'provider', providerId: 'muse', connectionId: 'c', accountId: 'a', modelId: 'm', providerLabel: null, modelLabel: null, roleId: 'worker', specialization: null, instructions: '', workspaceBinding: { kind: 'inherit' }, permissionPolicy: 'ask', connectorSelection: [] } as any);
  data.events.push({ eventId: 'hist-1', projectId: 'old-p', jobId: null, botId: null, stepId: null, seq: 1, at: 't', kind: 'project', payload: { action: 'created' }, evidenceClass: 'runtime' } as any);
  migrateOfficeLayer(data);
  assert.equal(data.offices.filter(o => o.projectId === 'old-p').length, 2, 'both historical offices survive');
  assert.equal(data.projects[0].templateId, 'trading');
  assert.deepEqual(data.events.map(e => e.eventId), ['hist-1'], 'history untouched');
  assert.equal(data.bots[0].seatRole, 'worker', 'seat role defaulted, seat preserved');
});
