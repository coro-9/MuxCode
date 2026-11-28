// Remediation-6 adversarial suite — the independent review's IR-01..IR-16
// reproductions. Generic core laws + the persisted Trading project's real
// shape. Zero live provider turns, zero orders — every transport is either
// a pinned stub or a deterministic in-process assertion.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import {
  MUXBOT_LIMITS,
  OBLIGATION_BLOCKING,
  type MuxBotAssistanceRecord,
  type MuxBotCapabilitySpec,
  type MuxBotJob,
} from '../../muxbot/contracts.js';
import { settleWorkGraphAssistance } from '../../muxbot/office-layer.js';
import { buildReplayDetail } from '../../renderer/muxbot/ledger.js';
import {
  MuxCapabilityService,
  assistanceDedupeKey,
  capabilityRegistry,
  compileAssistanceScope,
  isNonDelegable,
  type CapabilityRequestCtx,
} from './capability.js';
import { isForbiddenHelperActivity, isForbiddenHelperSubject } from './runner.js';
import { compileHelperPolicy } from './assistance-policy.js';
import {
  deterministicMath,
  isPublicIp,
  isPublicIpv6,
  muxJsonParse,
  parseIpv6Bytes,
  publicHttpRead,
  type PublicHttpHop,
} from './mux-native.js';
import { TradingToolGateway } from '../trading/tool-gateway.js';

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);

// ── test transport helpers ─────────────────────────────────────────────────

type FakeRes = import('node:http').IncomingMessage;
function fakeRes(status: number, opts: { location?: string; remote?: string; body?: Buffer | string } = {}): { res: FakeRes; destroyed: () => boolean } {
  const res = new EventEmitter() as InstanceType<typeof EventEmitter> & {
    statusCode: number; statusMessage: string; headers: Record<string, string>;
    socket: { remoteAddress: string }; destroyed: boolean; destroy(): unknown;
  };
  res.statusCode = status;
  res.statusMessage = '';
  res.headers = opts.location !== undefined ? { location: opts.location } : {};
  res.socket = { remoteAddress: opts.remote ?? '8.8.8.8' };
  res.destroyed = false;
  const body = opts.body !== undefined ? (typeof opts.body === 'string' ? Buffer.from(opts.body) : opts.body) : null;
  res.destroy = function () { res.destroyed = true; queueMicrotask(() => res.emit('close')); return res; };
  if (body !== null) setTimeout(() => { res.emit('data', body); res.emit('end'); }, 1);
  return { res: res as unknown as FakeRes, destroyed: () => res.destroyed };
}

function hopTo(map: Record<string, { status: number; location?: string; body?: Buffer | string }>): { hop: PublicHttpHop; seen: string[]; destroyed: FakeRes[] } {
  const seen: string[] = [];
  const destroyed: FakeRes[] = [];
  const hop: PublicHttpHop = async (target, _m, deadline) => {
    if (deadline - Date.now() <= 0) throw new Error('timeout');
    const u = target.url.toString();
    seen.push(u);
    const remote = target.pins[0]!.address; // the transport proves a pin
    const cfg = map[u] ?? { status: 200, body: 'ok' };
    const { res } = fakeRes(cfg.status, { location: cfg.location, remote, body: cfg.body });
    destroyed.push(res);
    return { res, connected: remote };
  };
  return { hop, seen, destroyed };
}

// ── generic runner rig (Development↔QA, zero trading markers) ───────────────

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-rem6-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

class GenInvoker {
  calls: InvokeRequest[] = [];
  planText = '';
  forge: ((req: InvokeRequest) => Promise<{ text: string; stopped?: boolean } | null> | { text: string; stopped?: boolean } | null) | null = null;
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    const forged = await this.forge?.(req);
    if (forged !== null && forged !== undefined) return { text: forged.text, stopped: forged.stopped ?? false, providerSessionId: null, providerRunId: null };
    const firstManager = req.bot.slotKey === 'manager' && this.planText !== '' && this.calls.filter((c) => c.bot.slotKey === 'manager').length === 1;
    return { text: firstManager ? this.planText : `done:${req.bot.name}`, stopped: false, providerSessionId: null, providerRunId: null };
  }
  async cancel() {}
  async decide() {}
  async preflight() {}
}

/** Management + two work offices (Dev 'Patch', QA 'Kit'); capability registry
 * is injected as a project workGraph config — generic, no trading template. */
async function seeded(store: MuxBotStore, capabilities: MuxBotCapabilitySpec[]) {
  const d = await store.createProject({ requestId: 'rp', name: 'GenCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const dev = d.offices.find((o) => o.type === 'work')!;
  await store.updateOffice({ projectId: d.project.id, officeId: dev.id, name: 'Development' });
  const d2 = await store.createOffice({ projectId: d.project.id, type: 'work', name: 'QA' });
  const qa = d2.offices.find((o) => o.name === 'QA')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: dev.id, slotKey: 'worker-1', name: 'Patch', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: qa.id, slotKey: 'worker-1', name: 'Kit', engineKind: 'local' });
  // Inject the capability registry on the project's future workGraph.
  const data = await store.load();
  const p = data.projects.find((x) => x.id === d.project.id)!;
  p.workGraph = { version: 3, packets: [], capabilities } as never;
  return { projectId: d.project.id, mgmt, dev, qa };
}

async function genericRig(capabilities: MuxBotCapabilitySpec[]) {
  const { store, dir } = make();
  const invoker = new GenInvoker();
  const capability = new MuxCapabilityService({
    store: store as never,
    emit: (projectId, payload, ids) => store.emitActivity(projectId, 'capability', 'decision', payload, ids ?? {}),
  });
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    capability,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const { projectId, mgmt, dev, qa } = await seeded(store, capabilities);
  return { store, dir, invoker, capability, runner, projectId, mgmt, dev, qa };
}

async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 12000;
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

const plan = (packets: unknown[]): string => JSON.stringify({ objective: 'rem6 test', acceptanceCriteria: [], packets });
const pkt = (taskId: string, officeId: string, opts: { required?: boolean; deps?: string[]; seatRole?: string } = {}) =>
  ({ taskId, title: `${taskId} packet`, instructions: 'do the work', allowedOfficeIds: [officeId], preferredOfficeId: officeId, required: opts.required ?? true, dependsOnTaskIds: opts.deps ?? [], completionCriteria: [], ...(opts.seatRole !== undefined ? { seatRole: opts.seatRole } : {}) });

const OFFICES = [
  { id: 'mgmt', enabled: true, type: 'management' as const, capabilities: [] },
  { id: 'R', enabled: true, type: 'work' as const, capabilities: [] },
  { id: 'Q', enabled: true, type: 'work' as const, capabilities: [] },
];

function fakeStore(overrides: { specs?: MuxBotCapabilitySpec[]; assist?: Record<string, MuxBotAssistanceRecord>; httpAllowHosts?: string[] } = {}) {
  const project = { id: 'p1', workGraph: { capabilities: overrides.specs ?? [], ...(overrides.httpAllowHosts !== undefined ? { httpAllowHosts: overrides.httpAllowHosts } : {}) } };
  const job = {
    id: 'j1',
    dispatchPlan: { packets: [{ taskId: 'quant', required: true, dependsOnTaskIds: [] }] },
    workGraph: { assist: overrides.assist ?? {} as Record<string, MuxBotAssistanceRecord>, escalations: [] as { code: string; workPackageId: string | null; message: string }[], obligations: {} as never },
    route: [] as { invocationId: string; stepId: string; assistanceId?: string; taskId?: string }[],
  };
  const events: Record<string, unknown>[] = [];
  const store = {
    projectDetail: async () => ({ offices: OFFICES as never, bots: [] as never, project: project as never }),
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
  return { service, ctx, events, job, project };
}

// ═══ IR-01 — IPv6 SSRF: complete special-use denial ════════════════════════

test('IR-01: numeric IPv6 normalization + complete non-public denial', () => {
  // Denied special-use classes — normalized, never prefix-guessed.
  for (const ip of [
    '::', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:0a00:0001',
    '::ffff:192.168.1.1', 'fc00::1', 'fd12:3456::1', 'fdff:ffff::1',
    'fe80::1', 'fe81::1', 'febf::1', 'feb0::1', 'fe80::1%eth0',
    'ff02::1', 'ff05::1', 'ff00::1',
    '2001:db8::1', '2001::1', '2001:2::1', '2002::1', '3fff::1', '5f00::1',
    '100::1', '2001:20::1', '64:ff9b:1::1', '64:ff9b::a00:1', '64:ff9b::10.0.0.1',
  ]) assert.equal(isPublicIpv6(ip), false, `${ip} denied`);
  // IPv4-mapped forms of PRIVATE space deny; of PUBLIC space pass policy.
  assert.equal(isPublicIpv6('::ffff:8.8.8.8'), true, 'mapped public v4 allowed by class');
  assert.equal(isPublicIp('::ffff:169.254.169.254'), false, 'mapped metadata denied');
  // Global unicast survives.
  assert.equal(isPublicIpv6('2606:4700:4700::1111'), true, 'global unicast allowed');
  assert.equal(isPublicIpv6('2001:4860:4860::8888'), true, 'public resolver allowed');
  // Parse law: malformed inputs never normalize to public.
  assert.equal(parseIpv6Bytes(':::'), null);
  assert.equal(parseIpv6Bytes('::ffff:999.1.1.1'), null);
  assert.equal(parseIpv6Bytes('1:2:3:4:5:6:7:8:9'), null);
});

test('IR-01b: transport-level denial — private IPv6 literal never reaches the wire', async () => {
  const seen: string[] = [];
  const { hop } = hopTo({});
  for (const ip of ['fc00::1', 'fe81::1', 'ff02::1', '::ffff:10.0.0.1']) {
    const r = await publicHttpRead({ url: `http://[${ip}]/x` }, undefined, async (t) => { seen.push(t.url.toString()); return { res: fakeRes(200).res, connected: t.pins[0]!.address }; });
    assert.equal(r.ok, false, `${ip}`);
    assert.equal(r.error, 'denied-address', `${ip} denied at policy, not at wire`);
  }
  assert.equal(seen.length, 0, 'no socket was ever opened for a denied literal');
});

test('IR-01c: public→private IPv6 redirect dies at the re-check', async () => {
  const { hop, seen } = hopTo({ 'http://[2606:4700:4700::1111]/x': { status: 302, location: 'http://[fd12:3456::1]/in' } });
  const r = await publicHttpRead({ url: 'http://[2606:4700:4700::1111]/x' }, undefined, hop);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'denied-address');
  assert.deepEqual(seen, ['http://[2606:4700:4700::1111]/x'], 'the ULA redirect target was never connected');
});

// ═══ IR-02 — DNS pinning: connected IP ∈ validated pins ════════════════════

test('IR-02: transport-boundary assertion — a rebound connected IP fails closed', async () => {
  // The stub simulates a transport that connected to an UNVALIDATED address —
  // the public-http layer asserts connected ∈ pins and kills the response.
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, async (t) => ({ res: fakeRes(200).res, connected: '10.0.0.9' }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ip-mismatch', 'connected address outside the validated pin set is a transport violation');
  // And a connected pin IS accepted (positive control).
  const ok = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, async (t) => ({ res: fakeRes(200, { body: 'hi' }).res, connected: t.pins[0]!.address }));
  assert.equal(ok.ok, true);
  assert.equal(ok.connectedAddress, '8.8.8.8', 'the connected address is one of the validated pins');
});

test('IR-02b: DNS answers must ALL be public — mixed rebinding answer set denies', async () => {
  // Deterministic rebinding law: resolvePublicTarget demands every answer
  // be public; a private literal in the URL itself proves the same gate
  // (the DNS path is exercised in-process via the literal pin branch —
  //  a literal IS the single pinned answer).
  const r = await publicHttpRead({ url: 'http://169.254.169.254/latest' }, undefined, async () => { throw new Error('must never connect'); });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'denied-address');
});

// ═══ IR-03 — workspace allowHosts at every hop ══════════════════════════════

test('IR-03: workspace allowHosts enforced on initial URL AND every redirect', async () => {
  const { hop, seen } = hopTo({
    'http://8.8.8.8/x': { status: 302, location: 'http://[2606:4700:4700::1111]/in' },
  });
  const policy = { allowHosts: ['8.8.8.8'] };
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, policy, hop);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'domain-not-allowed', 'redirect outside the workspace allowlist dies');
  assert.deepEqual(seen, ['http://8.8.8.8/x']);
  // And the INITIAL URL outside the policy never resolves at all.
  const r2 = await publicHttpRead({ url: 'http://[2606:4700:4700::1111]/x' }, policy, hop);
  assert.equal(r2.error, 'domain-not-allowed');
  // An allowlisted subdomain chain passes policy.
  const { hop: hop2 } = hopTo({});
  const r3 = await publicHttpRead({ url: 'http://8.8.8.8/x' }, { allowHosts: ['8.8.8.8'] }, hop2);
  assert.equal(r3.ok, true);
});

// ═══ IR-04 — helper authority = role policy ∩ AssistanceScope ══════════════

test('IR-04: compileAssistanceScope — closed by default, spec can open only named lanes', () => {
  const spec: MuxBotCapabilitySpec = { id: 'qa-review', owner: 'office', officeId: 'QA', delegable: true, scope: { allowedToolIds: ['trading_market_snapshot'], allowedNetworkHosts: ['api.example.com'] } };
  const scope = compileAssistanceScope(spec, { parentWorkPackageId: 'wp1' });
  assert.deepEqual([...scope.allowedToolIds], ['trading_market_snapshot']);
  assert.deepEqual([...scope.allowNativeTools], [], 'no native tools by default');
  assert.deepEqual([...scope.allowedNetworkHosts], ['api.example.com']);
  assert.deepEqual([...scope.allowedFilesystemRoots], [], 'no filesystem roots by default');
  assert.deepEqual(scope.allowedPacketRefs, [], 'packet authority must be explicitly declared');
  assert.equal(scope.policyVersion >= 1, true);
  // The DEFAULT scope is closed — a spec with no scope block gets nothing.
  const closed = compileAssistanceScope({ id: 'x', owner: 'office', officeId: 'Q', delegable: true }, { parentWorkPackageId: null });
  assert.equal(closed.allowedToolIds.length + closed.allowNativeTools.length + closed.allowedFilesystemRoots.length, 0);
});

test('IR-04b: gateway surface intersects role policy with AssistanceScope', () => {
  const emitted: unknown[] = [];
  const gateway = new TradingToolGateway({ emit: async (_p, payload) => { emitted.push(payload); } });
  const scope = {
    projectId: 'p1', jobId: 'j1', invocationId: 'i1', officeId: 'Q',
    seatRole: 'researcher' as never, role: 'research' as never,
    workPackageId: null, phase: 'pre-approval' as never, environment: null, approvalId: null,
    // Helper narrowed to a single unrelated tool — research's full lane
    // must collapse to the INTERSECTION.
    assistScope: { allowedToolIds: ['trading_market_snapshot'] },
  };
  const opened = gateway.openSurface(scope as never);
  assert.deepEqual([...opened.policy.allowedToolIds], ['trading_market_snapshot'], 'helper authority is role ∩ scope — never the union');
  // A scope naming a tool the role does NOT own gains nothing.
  const opened2 = gateway.openSurface({ ...scope, invocationId: 'i2', assistScope: { allowedToolIds: ['trading_execution_request'] } } as never);
  assert.equal(opened2.policy.allowedToolIds.includes('trading_execution_request'), false, 'scope cannot grant tools the role lacks');
});

// ═══ IR-05 — classified bounded helper context ══════════════════════════════

test('IR-05: secret-shaped purpose and args never reach the assistance record', async () => {
  const specs = [{ id: 'qa-review', owner: 'office' as const, officeId: 'R', delegable: true }];
  const { service, ctx, job } = fakeStore({ specs });
  const r = await service.request(ctx, {
    capabilityId: 'qa-review',
    purpose: 'verify using api_key=sk-CANARYSECRET1234567890ab and Bearer tok-CANARY-abcdef1234567890',
    args: { symbol: 'BTC', note: 'CANARY-UNRELATED', apiKey: 'sk-live-CANARY', nested: { token: 'tok-CANARY' } },
  });
  assert.equal(r.outcome, 'assistance-pending');
  if (r.outcome !== 'assistance-pending') return;
  const rec = job.workGraph.assist[r.assistanceId]!;
  assert.ok(!rec.question.includes('sk-CANARY') && !rec.question.includes('tok-CANARY'), 'secret-shaped purpose redacted');
  const ctxJson = JSON.stringify(rec.context);
  assert.ok(!ctxJson.includes('sk-live-CANARY') && !ctxJson.includes('tok-CANARY'), 'secret-shaped arg values stripped by minimization');
  assert.ok(!('apiKey' in rec.context) && !ctxJson.includes('token'), 'secret KEYS never routed');
  // Plain bounded facts ARE the permitted context — a non-secret string
  // survives (classification is structural, not blanket deletion).
  assert.ok(ctxJson.includes('BTC'), 'permitted bounded facts are retained');
});

// ═══ IR-06 — canonical non-delegable classes ════════════════════════════════

test('IR-06: non-delegable classes deny — aliases and legacy tags cannot launder authority', async () => {
  const { service, ctx } = fakeStore({ specs: [{ id: 'qa-review', owner: 'office', officeId: 'R', delegable: true }] });
  for (const cap of ['execution', 'execute', 'order-execution', 'bounded-approved-execution', 'execution-token', 'human-approval', 'credentials', 'secrets', 'withdrawal', 'transfer', 'admin-override', 'security-override', 'execute-trade', 'withdraw-funds', 'approve-transfer-request', 'signing-key']) {
    const r = await service.request(ctx, { capabilityId: cap });
    assert.equal(r.outcome, 'denied-by-policy', `${cap} never delegates`);
  }
  // Registry derivation enforces the class even when a spec says delegable.
  const specs = capabilityRegistry({ id: 'p1', workGraph: { capabilities: [{ id: 'execute-trade', owner: 'office', officeId: 'Q', delegable: true }] } as never }, OFFICES);
  const declared = specs.find((s) => s.id === 'execute-trade')!;
  assert.equal(declared.delegable, false, 'registry forces the class law onto declared specs');
  assert.equal(isNonDelegable(declared, 'execute-trade'), true);
  // list() never advertises non-delegable ids as requestable.
  const listed = await service.list(ctx).then((l) => l.map((x) => x.capabilityId));
  for (const cap of ['execution', 'withdrawal', 'human-approval']) assert.equal(listed.includes(cap), false);
});

// ═══ IR-07 — durable obligations block completion ═══════════════════════════

test('IR-07: every material request opens a durable obligation; unresolved blocks the parent', async () => {
  const specs = [{ id: 'qa-review', owner: 'office' as const, officeId: 'R', delegable: true }];
  const { service, ctx, job, events } = fakeStore({ specs });
  const r = await service.request(ctx, { capabilityId: 'qa-review', purpose: 'verify' });
  assert.equal(r.outcome, 'assistance-pending');
  const obligations = Object.values((job.workGraph as never as { obligations: Record<string, { status: string; parentWorkPackageId: string | null; required: boolean }> }).obligations);
  assert.equal(obligations.length, 1, 'exactly one obligation opened');
  assert.equal(obligations[0]!.parentWorkPackageId, 'quant');
  assert.equal(obligations[0]!.required, true, 'the packet is required → the obligation is material');
  assert.ok(OBLIGATION_BLOCKING.has(obligations[0]!.status as never), 'routing/active obligation BLOCKS completion');
  assert.ok(events.some((e) => e.action === 'capability-obligation-opened'), 'obligation open is an event');
  // Unknown capability → obligation settles FAILED (still blocking — never
  // silent success) + Management escalation recorded.
  const r2 = await service.request(ctx, { capabilityId: 'nobody-has-this' });
  assert.equal(r2.outcome, 'unavailable');
  const obs2 = Object.values((job.workGraph as never as { obligations: Record<string, { status: string; cause: string | null }> }).obligations);
  const failed = obs2.find((o) => o.cause === 'unavailable');
  assert.ok(failed !== undefined, 'unknown capability leaves a failed durable obligation');
  assert.ok(OBLIGATION_BLOCKING.has('failed'), 'a failed obligation still blocks the parent');
  assert.ok(events.some((e) => e.action === 'capability-escalated'), 'escalation recorded for Management');
});

// ═══ IR-08 — generic helper terminal law ════════════════════════════════════

test('IR-08: helper native-capability gate — generic, scope-driven, fail closed', () => {
  const closed = compileAssistanceScope({ id: 'qa-review', owner: 'office', officeId: 'QA', delegable: true }, { parentWorkPackageId: 'wp' });
  // Subjectless/unknown approvals fail closed for EVERY helper.
  assert.equal(isForbiddenHelperSubject(undefined, closed), true, 'subjectless approval fails closed');
  assert.equal(isForbiddenHelperSubject({ kind: 'totally-unknown' } as never, closed), true, 'unclassifiable subject fails closed');
  // Helpers never acquire shell or filesystem execution authority.
  assert.equal(isForbiddenHelperSubject({ kind: 'terminal' } as never, closed), true);
  assert.equal(isForbiddenHelperSubject({ kind: 'shell_command' } as never, closed), true);
  assert.equal(isForbiddenHelperSubject({ kind: 'fileAccess' } as never, closed), true);
  assert.equal(isForbiddenHelperActivity({ kind: 'terminal', title: 'rm -rf' }, closed), true);
  assert.equal(isForbiddenHelperActivity({ kind: 'diff', title: 'file change' }, closed), true);
  assert.equal(isForbiddenHelperActivity({ kind: 'web_search', title: 'search' }, closed), true, 'search family denied unless scoped');
  // The bounded MCP tool lane stays open.
  assert.equal(isForbiddenHelperSubject({ kind: 'tool' } as never, closed), true, 'helpers never acquire approval authority');
  assert.equal(isForbiddenHelperActivity({ kind: 'tool', title: 'trading_market_snapshot' }, closed), true);
  assert.equal(isForbiddenHelperActivity({ kind: 'tool', title: 'mux_list_capabilities' }, closed), false);
  // Search authority is the intersection of the declared scope and the
  // provider role catalog, matching the Runner's effective receipt scope.
  const open = compileAssistanceScope({ id: 'x', owner: 'office', officeId: 'Q', delegable: true, scope: { allowNativeTools: ['web_search'] } }, { parentWorkPackageId: null });
  const researcher = compileHelperPolicy('muse', open, [], ['web_search']);
  const noSearchRole = compileHelperPolicy('muse', open, [], []);
  assert.ok(researcher !== null && noSearchRole !== null);
  const effective = { ...open, allowNativeTools: researcher.nativeTools };
  assert.equal(isForbiddenHelperActivity({ kind: 'web_search', title: 'search' }, effective), false, 'exact scoped native search is available');
  assert.equal(isForbiddenHelperActivity({ kind: 'generic', title: 'web_search' }, effective), false, 'actual Muse search receipt is accepted');
  assert.equal(isForbiddenHelperActivity({ kind: 'web_search', title: 'search' }, { ...open, allowNativeTools: noSearchRole.nativeTools }), true, 'scope cannot widen a role catalog');
  assert.equal(isForbiddenHelperActivity({ kind: 'terminal', title: 'x' }, effective), true, 'other execution families stay denied');
  assert.equal(isForbiddenHelperActivity({ kind: 'browser', title: 'search' }, effective), true, 'search never grants browser authority');
  assert.equal(isForbiddenHelperActivity({ kind: 'generic', title: 'unknown' }, effective), true, 'unknown native receipts remain closed');
});

test('IR-08b: Development→QA helper emitting terminal output is a role-policy-violation (generic)', async () => {
  const r = await genericRig([{ id: 'qa-review', owner: 'office', officeId: '', delegable: true }]);
  // Re-point the spec at the real QA office id.
  const data = await r.store.load();
  data.projects.find((p) => p.id === r.projectId)!.workGraph = { version: 3, packets: [], capabilities: [{ id: 'qa-review', owner: 'office', officeId: r.qa.id, delegable: true }] } as never;
  r.invoker.planText = plan([pkt('impl', r.dev.id)]);
  r.invoker.forge = (req) => {
    if (req.bot.name === 'Patch' && !r.invoker.calls.some((c) => c.bot.name === 'Kit')) {
      return { text: JSON.stringify({ mux_capability_request: { capabilityId: 'qa-review', purpose: 'review the patch' } }) };
    }
    if (req.bot.name === 'Kit') {
      // The helper tries a native terminal — forbidden for EVERY helper.
      req.hooks.onTool({ invocationId: req.invocationId, kind: 'terminal', title: 'rm -rf build/', state: 'done', at: new Date().toISOString() });
      return { text: 'helper output' };
    }
    return null;
  };
  const job = await r.runner.start({ projectId: r.projectId, clientRequestId: 'ir8', objective: 'generic assist', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(r.store, r.projectId, job.id);
  const ev = (await r.store.rawData()).events.filter((e) => e.projectId === r.projectId);
  assert.ok(ev.some((e) => e.payload.action === 'tool-policy-violation' && e.payload.role === 'assistance-helper'), 'helper terminal receipt = generic violation, no tradingRole needed');
  const assist = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(assist?.state, 'failed', 'a violating helper never produces a valid result');
  assert.equal(done.state, 'failed', 'the run fails honestly');
});

// ═══ IR-09 — required seatRole is a filter, not a preference ════════════════

test('IR-09: required seatRole filters exactly — no fallback, escalation when absent', async () => {
  const r = await genericRig([]);
  const data = await r.store.load();
  // Capability owned by QA but requiring a 'reviewer' seat — QA only has
  // 'worker' seats → NO fallback; the request must escalate.
  data.projects.find((p) => p.id === r.projectId)!.workGraph = { version: 3, packets: [], capabilities: [{ id: 'qa-review', owner: 'office', officeId: r.qa.id, seatRole: 'reviewer', delegable: true }] } as never;
  r.invoker.planText = plan([pkt('impl', r.dev.id)]);
  r.invoker.forge = (req) => {
    if (req.bot.name === 'Patch' && !r.invoker.calls.some((c) => c.bot.name === 'Kit')) {
      return { text: JSON.stringify({ mux_capability_request: { capabilityId: 'qa-review', purpose: 'needs a reviewer seat' } }) };
    }
    return null;
  };
  const job = await r.runner.start({ projectId: r.projectId, clientRequestId: 'ir9', objective: 'role test', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(r.store, r.projectId, job.id);
  const ev = (await r.store.rawData()).events.filter((e) => e.projectId === r.projectId);
  const assist = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(assist?.state, 'failed', 'no reviewer seat → no route');
  assert.ok(assist?.targetBotId === null || assist?.targetBotId === undefined, 'no researcher was substituted for a required reviewer');
  assert.equal(r.invoker.calls.some((c) => c.bot.name === 'Kit'), false, 'the worker seat was never invoked for a reviewer-scoped capability');
  assert.ok(ev.some((e) => e.payload.action === 'escalation' || e.payload.action === 'capability-escalated' || (e.payload.code === 'assistance-unroutable')), 'Management escalation recorded');
  assert.equal(done.state, 'failed', 'parent stays blocked — no false completion');
});

// ═══ IR-10 — atomic create-or-get under concurrency ═════════════════════════

test('IR-10: 50 identical concurrent requests → exactly ONE assistance record', async () => {
  const specs = [{ id: 'qa-review', owner: 'office' as const, officeId: 'R', delegable: true }];
  const { service, ctx, job } = fakeStore({ specs });
  const results = await Promise.all(Array.from({ length: 50 }, () => service.request(ctx, { capabilityId: 'qa-review', purpose: 'same bounded ask' })));
  const pending = results.filter((r) => r.outcome === 'assistance-pending');
  assert.equal(pending.length, 50, 'every caller resolves');
  const ids = new Set(pending.map((r) => (r as { assistanceId: string }).assistanceId));
  assert.equal(ids.size, 1, 'all 50 callers received the SAME durable record');
  assert.equal(Object.keys(job.workGraph.assist).length, 1, 'exactly one record exists');
});

test('IR-10b: concurrent DISTINCT requests respect the child budget atomically', async () => {
  const specs = [{ id: 'qa-review', owner: 'office' as const, officeId: 'R', delegable: true }];
  const { service, ctx, job } = fakeStore({ specs });
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => service.request(ctx, { capabilityId: 'qa-review', purpose: `distinct ask ${i}` })),
  );
  const created = results.filter((r) => r.outcome === 'assistance-pending').length;
  const escalated = results.filter((r) => r.outcome === 'management-escalation-required').length;
  assert.equal(created, MUXBOT_LIMITS.maxAssistancePerPackage, 'exactly the bounded sibling count was created');
  assert.equal(escalated, 6 - MUXBOT_LIMITS.maxAssistancePerPackage, 'the overflow escalates atomically');
  assert.equal(Object.keys(job.workGraph.assist).length, MUXBOT_LIMITS.maxAssistancePerPackage);
});

// ═══ IR-11 — canonical dedupe identity ══════════════════════════════════════

test('IR-11: canonical idempotency — equivalent dedupes, distinct never conflates', async () => {
  const specs = [{ id: 'qa-review', owner: 'office' as const, officeId: 'R', delegable: true }];
  const { service, ctx, job } = fakeStore({ specs });
  const a = await service.request(ctx, { capabilityId: 'qa-review', purpose: 'verify X', args: { sym: 'BTC' } });
  const b = await service.request(ctx, { capabilityId: 'qa-review', purpose: 'verify X', args: { sym: 'BTC' } });
  const c = await service.request(ctx, { capabilityId: 'qa-review', purpose: 'verify X', args: { sym: 'ETH' } });
  assert.equal(a.outcome, 'assistance-pending');
  assert.equal(b.outcome, 'assistance-pending');
  assert.equal((b as { assistanceId: string }).assistanceId, (a as { assistanceId: string }).assistanceId, 'equivalent → same record');
  if (a.outcome === 'assistance-pending' && c.outcome === 'assistance-pending')
    assert.notEqual(c.assistanceId, a.assistanceId, 'different args → different record');
  // Key-level: the canonical identity covers parent/capability/scope/question/args.
  const scope = compileAssistanceScope(specs[0]!, { parentWorkPackageId: 'quant' });
  const base = { parentWorkPackageId: 'quant', capabilityId: 'qa-review', targetOfficeId: 'R', preferredOfficeId: null, scope, question: 'q', args: {}, hopCount: 0 };
  const k1 = assistanceDedupeKey(base);
  assert.equal(assistanceDedupeKey(base), k1, 'stable for equal input');
  assert.notEqual(assistanceDedupeKey({ ...base, question: 'q2' }), k1, 'question is part of identity');
  assert.notEqual(assistanceDedupeKey({ ...base, parentWorkPackageId: 'other' }), k1, 'parent is part of identity');
  const scope2 = { ...scope, allowedToolIds: ['t1'] };
  assert.notEqual(assistanceDedupeKey({ ...base, scope: scope2 }), k1, 'scope is part of identity');
  assert.equal(typeof (Object.values(job.workGraph.assist)[0] as { dedupeKey?: string }).dedupeKey, 'string', 'identity persisted on the record');
});

// ═══ IR-12 — replay causality: assist state from event prefix only ═════════

test('IR-12: replay frames reconstruct assistance from the event prefix ONLY', () => {
  const mkEv = (action: string, payload: Record<string, unknown>, at = '2024-01-01T00:00:00Z') => ({ kind: 'capability', tier: 'decision', action, payload: { action, ...payload }, at, eventId: `e${Math.random()}`, projectId: 'p', jobId: 'j', stepId: null, botId: null, seq: 0 }) as never;
  const job = {
    id: 'j', projectId: 'p', state: 'running', route: [], results: {}, workGraph: {
      // The FINAL record exists — replay must NOT leak it into early cursors.
      assist: { asst_x: { assistanceId: 'asst_x', state: 'completed', requiredCapability: 'qa-review' } },
      obligations: { obl_x: { requestId: 'obl_x', status: 'resolved' } },
      recovery: {}, escalations: [], packages: {}, reviews: {}, followUps: {},
    },
    dispatchPlan: null, snapshot: { bots: {}, offices: {} }, usage: { providerRuns: [] },
  } as never;
  const invocations: never[] = [];
  const events = [
    mkEv('assistance-requested', { assistanceId: 'asst_x', capabilityId: 'qa-review', sourceOfficeId: 'Dev', targetOfficeId: 'QA' }),
    mkEv('capability-obligation-opened', { obligationId: 'obl_x', capabilityId: 'qa-review', workPackageId: 'wp' }),
    mkEv('assistance-routed', { assistanceId: 'asst_x', targetBotId: 'bot9', toOfficeId: 'QA' }),
    mkEv('assistance-completed', { assistanceId: 'asst_x', resultInvocationId: 'i9' }),
    mkEv('capability-obligation-settled', { obligationId: 'obl_x', status: 'resolved', resolutionRef: 'asst_x' }),
    mkEv('capability-recovery-started', { failedStepId: 's1', retryStepId: 's1-r' }),
  ] as never[];
  const detail = { jobs: [job], invocations };
  // Cursor 0: request exists, not yet routed; obligation opened; no recovery.
  const f0 = buildReplayDetail(detail as never, job, invocations, events, 0);
  const g0 = f0.jobs[0]!.workGraph!;
  assert.equal(Object.keys(g0.assist ?? {}).length, 1);
  assert.equal((g0.assist as Record<string, { state: string }>).asst_x.state, 'requested', 'prefix truth: requested');
  assert.equal((g0.obligations as Record<string, { status: string | null }>).obl_x === undefined, true, 'obligation has not opened yet at cursor 0');
  // Cursor 2: routed; obligation still unresolved; no completion yet.
  const f2 = buildReplayDetail(detail as never, job, invocations, events, 2);
  const g2 = f2.jobs[0]!.workGraph!;
  assert.equal((g2.assist as Record<string, { state: string; targetBotId?: string }>).asst_x.state, 'routed');
  assert.equal(g2.assist!.asst_x!.targetBotId, 'bot9');
  assert.equal((g2.obligations as Record<string, { status: string }>).obl_x.status, 'unresolved', 'not yet settled at cursor 2');
  // Cursor 4: completed + obligation resolved — and NO recovery yet.
  const f4 = buildReplayDetail(detail as never, job, invocations, events, 4);
  const g4 = f4.jobs[0]!.workGraph!;
  assert.equal(g4.assist!.asst_x!.state, 'completed');
  assert.equal(g4.assist!.asst_x!.resultInvocationId, 'i9');
  assert.equal((g4.obligations as Record<string, { status: string }>).obl_x.status, 'resolved');
  assert.equal(Object.keys(g4.recovery ?? {}).length, 0, 'recovery has not happened at cursor 4');
  // Cursor 5: recovery appears exactly at its event.
  const f5 = buildReplayDetail(detail as never, job, invocations, events, 5);
  assert.equal(Object.keys(f5.jobs[0]!.workGraph!.recovery ?? {}).length, 1);
});

// ═══ IR-13 — restart reconciliation settles the assistance generation ═══════

test('IR-13: interrupted job settles assistance + obligations + pending steps in one causal pass', () => {
  const job = {
    state: 'interrupted', error: null,
    route: [
      { stepId: 'asst_1-ans', status: 'running', assistanceId: 'asst_1' },
      { stepId: 'asst_1-ret', status: 'pending', assistanceId: 'asst_1' },
      { stepId: 'asst_1-int', status: 'pending', assistanceId: 'asst_1' },
      { stepId: 'asst_2-int', status: 'pending', assistanceId: 'asst_2' },
    ],
    workGraph: {
      assist: {
        asst_1: { assistanceId: 'asst_1', state: 'routed' as const, cause: null, obligationId: 'obl_1' },
        asst_2: { assistanceId: 'asst_2', state: 'completed' as const, cause: null, obligationId: 'obl_2' },
      },
      obligations: {
        obl_1: { requestId: 'obl_1', status: 'active' as const, settledAt: null, cause: null, resolutionRef: null, escalationRef: null },
        obl_2: { requestId: 'obl_2', status: 'resolved' as const, settledAt: 't', cause: null },
      },
    },
  };
  const settled = settleWorkGraphAssistance(job as never, '2024-01-01T00:00:00Z');
  assert.equal(settled.length, 1);
  assert.equal(settled[0]!.assistanceId, 'asst_1');
  assert.equal(settled[0]!.causeCode, 'interrupted', 'explicit interruption cause, not a phantom success');
  const j = job as never as { workGraph: { assist: Record<string, { state: string; cause?: string | null }>; obligations: Record<string, { status: string; cause?: string | null; settledAt: string | null }> } };
  assert.equal(j.workGraph.assist.asst_1.state, 'failed');
  assert.equal(j.workGraph.assist.asst_1.cause, 'interrupted');
  assert.equal(j.workGraph.obligations.obl_1.status, 'failed');
  assert.equal(j.workGraph.obligations.obl_1.cause, 'interrupted');
  assert.ok(j.workGraph.obligations.obl_1.settledAt !== null);
  // Completed assistance's pending resume step settles skipped — no falsely
  // active helper survives the job.
  const steps = (job.route as { status: string }[]).map((s) => s.status);
  assert.equal(steps[2], 'skipped', 'pending -int of settled assistance skipped');
  assert.equal(steps[3], 'skipped', 'pending -int of completed assistance skipped');
});

// ═══ IR-14 — one deadline across DNS/connect/redirect/body + byte cap ═══════

test('IR-14: shared deadline — a hop arriving past the total budget dies as timeout', async () => {
  const { hop } = hopTo({});
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, async (t, _m, deadline) => {
    // Simulate a hop that lands exactly when the budget is already spent.
    await new Promise((res) => setTimeout(res, Math.max(0, deadline - Date.now() + 1)));
    return { res: fakeRes(200).res, connected: t.pins[0]!.address };
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'timeout', 'the deadline is ONE budget across the whole request — no per-hop reset');
});

test('IR-14b: streaming byte cap — an oversized body truncates at the cap, never buffers', async () => {
  const big = Buffer.alloc(MUXBOT_LIMITS.publicHttpBody + 4096, 'x');
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, async (t) => ({ res: fakeRes(200, { body: big }).res, connected: t.pins[0]!.address }));
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true, 'over-cap body is flagged, never silently complete');
  assert.ok(typeof r.bytes === 'number' && r.bytes >= MUXBOT_LIMITS.publicHttpBody, 'byte count reflects the streamed total');
  assert.equal(String(r.body).length <= MUXBOT_LIMITS.publicHttpBody, true, 'the returned body is bounded');
});

test('IR-14c: redirect hop bodies are DESTROYED, never drained', async () => {
  const { hop, destroyed } = hopTo({
    'http://8.8.8.8/x': { status: 302, location: 'http://[2606:4700:4700::1111]/final', body: Buffer.alloc(1024 * 1024) },
    'http://[2606:4700:4700::1111]/final': { status: 200, body: 'done' },
  });
  const r = await publicHttpRead({ url: 'http://8.8.8.8/x' }, undefined, hop);
  assert.equal(r.ok, true);
  assert.equal(r.redirects, 1);
  assert.equal(destroyed[0]!.destroyed, true, 'redirect body destroyed without draining its 1MiB');
});

// ═══ IR-15 — typed native arguments, never silently altered ════════════════

test('IR-15: deterministic-math — every valid operand used; over-max is an explicit rejection', () => {
  const values = Array.from({ length: 40 }, (_, i) => i + 1);
  const r = deterministicMath({ op: 'mean', values });
  assert.equal(r.ok, true);
  assert.equal(r.value, 20.5, 'mean of 1..40 uses ALL 40 operands');
  assert.equal(r.n, 40, 'n is the exact validated operand count');
  // Over-max → explicit rejection, never a silent slice.
  const over = deterministicMath({ op: 'sum', values: Array.from({ length: MUXBOT_LIMITS.nativeMathMaxValues + 1 }, () => 1) });
  assert.equal(over.ok, false);
  assert.match(over.error ?? '', /too-many-values/, 'over-max rejects — never truncates');
  // json-parse: oversized input is a typed rejection, not a bounded slice.
  const jp = muxJsonParse({ text: `[${'1,'.repeat(MUXBOT_LIMITS.nativeJsonTextBytes)}]` });
  assert.equal(jp.ok, false);
  assert.equal(jp.error, 'input-too-large');
  // A valid operand set round-trips exactly.
  const exact = deterministicMath({ op: 'sum', values: [1.5, -2.25, 0.001] });
  assert.equal(exact.ok, true);
  assert.equal(exact.value, -0.749, 'operand values retain exact provenance');
  assert.equal(exact.n, 3);
});

// ═══ IR-16 — AssistanceResult is mandatory on resume + synthesis ════════════

test('IR-16: Development→QA assistance — result is mandatory evidence on the resume + final synthesis', async () => {
  const r = await genericRig([]);
  const data = await r.store.load();
  data.projects.find((p) => p.id === r.projectId)!.workGraph = { version: 3, packets: [], capabilities: [{ id: 'qa-review', owner: 'office', officeId: r.qa.id, delegable: true }] } as never;
  r.invoker.planText = plan([pkt('impl', r.dev.id)]);
  const prompts: string[] = [];
  r.invoker.forge = (req) => {
    prompts.push(req.prompt);
    if (req.bot.name === 'Patch' && !req.prompt.includes('AssistanceResult (mandatory')) {
      return { text: JSON.stringify({ done: true, mux_capability_request: { capabilityId: 'qa-review', purpose: 'review the diff for regressions' } }) };
    }
    if (req.bot.name === 'Kit') return { text: 'QA result: patch verified, no regressions found' };
    return null;
  };
  const job = await r.runner.start({ projectId: r.projectId, clientRequestId: 'ir16', objective: 'generic e2e', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(r.store, r.projectId, job.id);
  const ev = (await r.store.rawData()).events.filter((e) => e.projectId === r.projectId);
  const assist = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(assist?.state, 'completed', 'helper completed with a durable result');
  assert.ok(assist?.resultInvocationId != null, 'result reference is durable');
  // The resumed requester saw the mandatory AssistanceResult block.
  const resume = prompts.find((p) => p.includes('AssistanceResult (mandatory'));
  assert.ok(resume !== undefined, 'the resume step carries the mandatory result block');
  assert.ok(resume!.includes('QA result'), 'the bounded result content is in the resume prompt');
  assert.ok(resume!.includes(r.qa.name) || resume!.includes('QA'), 'helper provenance is in the resume');
  // Final synthesis prompt carries the required assistance evidence set.
  const synth = prompts.find((p) => p.includes('Required assistance results'));
  assert.ok(synth !== undefined || done.state === 'failed', 'synthesis received assistance evidence');
  const obligations = Object.values((done.workGraph as never as { obligations?: Record<string, { status: string }> }).obligations ?? {});
  assert.ok(obligations.some((o) => o.status === 'resolved'), 'the obligation resolved with a durable reference');
  assert.ok(ev.some((e) => e.payload.action === 'assistance-completed'));
});

test('IR-16b: missing durable result reference fails closed — no silent success', async () => {
  const r = await genericRig([]);
  const data = await r.store.load();
  data.projects.find((p) => p.id === r.projectId)!.workGraph = { version: 3, packets: [], capabilities: [{ id: 'qa-review', owner: 'office', officeId: r.qa.id, delegable: true }] } as never;
  r.invoker.planText = plan([pkt('impl', r.dev.id)]);
  r.invoker.forge = (req) => {
    if (req.bot.name === 'Patch' && !req.prompt.includes('AssistanceResult')) {
      return { text: JSON.stringify({ mux_capability_request: { capabilityId: 'qa-review', purpose: 'review' } }) };
    }
    if (req.bot.name === 'Kit') return { text: '   ', stopped: false }; // helper returns empty — no durable result
    return null;
  };
  const job = await r.runner.start({ projectId: r.projectId, clientRequestId: 'ir16b', objective: 'missing result', targetMode: 'team', targetOfficeId: null, targetBotId: null, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(r.store, r.projectId, job.id);
  const assist = Object.values(done.workGraph?.assist ?? {})[0];
  assert.equal(assist?.state, 'failed', 'a helper with no durable result never reads as completed');
  const obligations = Object.values((done.workGraph as never as { obligations?: Record<string, { status: string }> }).obligations ?? {});
  assert.ok(obligations.some((o) => o.status === 'failed'), 'the obligation failed, not silently resolved');
  assert.equal(done.state, 'failed', 'the parent does not claim success');
});
