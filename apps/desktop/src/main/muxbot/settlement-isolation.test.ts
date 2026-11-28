// MUXCODE_MUSE_NATIVE_ISOLATION_AND_SETTLEMENT — deterministic remediation
// tests. Zero provider/model turns; every boundary is a fixture seam.
//
//   A. Restricted Muse host: role-scoped (muse-mcp pinned) sessions open on a
//      SEPARATE `muse serve --disable-shell --disable-write` process — the
//      only supported surface that removes native shell/PowerShell/write
//      tools (host-lifetime construction, not a wire knob).
//   B. Role-policy violation: a forbidden native approval subject on a
//      trading-role seat is auto-denied on the wire, the invocation is
//      terminalized with 'role-policy-violation', and no human prompt or
//      durable pendingApproval is ever minted.
//   C. Graceful-shutdown settlement: runner.shutdown() settles
//      running/waiting-approval jobs + invocations + pending approvals
//      before provider teardown; admission freezes.
//   D. TradingService settleShutdown + restart reconciliation: RESEARCHING
//      sessions, AWAITING_APPROVAL/APPROVED attempts and dead-job orphans
//      settle terminally and truthfully.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { nativeRestrictedServeArgs } from '@muse-code-desktop/runtime-manager';
import { HostService } from '../host-service.js';
import type { AuthService } from '../auth-service.js';
import { MuseProvider } from '../providers/muse.js';
import { ProviderFault } from '../providers/core.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from './store.js';
import { MuxBotRunner, isForbiddenRoleSubject } from './runner.js';
import type { BotInvoker, InvokeRequest } from './invoker.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';
import type { MuxBotPendingApproval } from '../../muxbot/contracts.js';
import type { ApprovalPrompt } from '@muse-code-desktop/shared-contracts';

// ── A. Restricted serve argv ────────────────────────────────────────────────

test('restricted serve argv disables shell + write; sandbox posture follows the same readiness decision', () => {
  const ready = nativeRestrictedServeArgs('C:/muse/muse.exe', { ready: true, backend: 'winsandbox', status: 'ready', reason: 'ok', probe: 'ok' });
  assert.deepEqual(ready.args, ['serve', '--disable-shell', '--disable-write']);
  const unready = nativeRestrictedServeArgs('C:/muse/muse.exe', { ready: false, backend: 'none', status: 'unavailable', reason: 'setup_required', probe: 'failed' });
  assert.deepEqual(unready.args, ['serve', '--disable-sandbox', '--disable-shell', '--disable-write']);
  assert.equal(ready.exe, 'C:/muse/muse.exe');
});

// ── B. Adapter restricted-host routing ──────────────────────────────────────

function fakeHost(tag: string, log: string[]) {
  return {
    getStatus: () => ({ state: 'ready' }),
    awake: async () => { log.push(`${tag}:awake`); },
    withLiveHost: async <T>(operation: () => Promise<T>): Promise<T> => { log.push(`${tag}:withLiveHost`); return operation(); },
    hasWork: () => false,
    stopOwnedWork: () => { log.push(`${tag}:stopOwned`); },
    setApprovalSink: () => {},
    openSession: async (p: string) => { log.push(`${tag}:open:${p}`); return { id: `${tag}-plain`, hostSessionId: `${tag}-plain` }; },
    openSessionWithMcp: async (p: string, servers: unknown) => {
      log.push(`${tag}:openMcp:${p}:${Object.keys(servers as object).join(',')}`);
      return { id: `${tag}-role`, hostSessionId: `${tag}-role` };
    },
    modelCatalog: async () => ({ effectiveModelId: 'm', models: [], provider: '', source: 'host', profile: null, unavailable: null }),
    selectModel: async (_s: string, m: string) => ({ applied: true, effectiveModelId: m }),
    sendTurn: async (s: string, text: string) => { log.push(`${tag}:turn:${s}`); return { text, turnId: 't', stopped: false }; },
    stopTurn: (s: string) => { log.push(`${tag}:stopTurn:${s}`); },
    decideApproval: async (id: string, c: string) => { log.push(`${tag}:decide:${id}:${c}`); return { terminal: true }; },
    permissionState: (s: string) => { log.push(`${tag}:permState:${s}`); return { effectiveMode: 'onRequest', requested: 'ask' }; },
    setPermission: async (s: string, m: string) => { log.push(`${tag}:setPerm:${s}:${m}`); return { effectiveMode: 'onRequest', requested: m, applied: true }; },
    sessionUsage: (s: string) => { log.push(`${tag}:usage:${s}`); return { context: null, usage: null }; },
    resumeSession: async (id: string) => { log.push(`${tag}:resume:${id}`); return { id: 'resumed', hostSessionId: id }; },
  } as unknown as HostService;
}

function museFixture(withLane: boolean) {
  const log: string[] = [];
  const main = fakeHost('main', log);
  const restricted = fakeHost('restricted', log);
  const restrictedEmpty = fakeHost('restricted-empty', log);
  const ensuredToolsets: string[] = [];
  const auth = {
    status: () => ({ state: 'authenticated', lastProven: true, detail: 'fixture' }),
    isFlowActive: () => false,
    isLogoutUnconfirmed: () => false,
    beginLogin: async () => ({ started: true }),
    cancelLogin: () => {},
    signOut: async () => {},
  } as unknown as AuthService;
  const provider = new MuseProvider(
    main,
    auth,
    async (p) => p,
    'conn-fixture',
    withLane
      ? {
          ensure: async (toolset: readonly string[]) => {
            ensuredToolsets.push([...toolset].sort().join(','));
            return toolset.length === 0 ? restrictedEmpty : restricted;
          },
          hosts: () => [restricted, restrictedEmpty],
        }
      : undefined,
  );
  return { provider, log, ensured: () => ensuredToolsets.length, ensuredToolsets };
}

const PINNED = {
  kind: 'muse-mcp' as const,
  mcpServers: { 'muxcode-trading': { transport: 'stdio' as const, command: 'node', args: ['server.js'] } },
  nativeToolset: ['web_search'] as readonly string[],
  policyHash: 'h',
};

test('role-scoped session opens on the restricted host; per-session calls route there', async () => {
  const { provider, log, ensured } = museFixture(true);
  const session = await provider.create('D:/ws', 'muse-spark-1.3', { toolSurface: PINNED });
  assert.equal(session.id, 'restricted-role');
  assert.equal(ensured(), 1);
  assert.ok(log.includes('restricted:openMcp:D:/ws:muxcode-trading'));
  assert.ok(!log.some((l) => l.startsWith('main:open')), 'main host must not open a role-scoped session');
  // Every subsequent per-session call routes to the owning host.
  await provider.send(session.id, { text: 'work' }, { delta: () => {}, approval: () => {}, resolved: () => {} });
  await provider.cancel(session.id);
  await provider.decide(session.id, 'a1', 'deny');
  assert.ok(log.includes('restricted:turn:restricted-role'));
  assert.ok(log.includes('restricted:stopTurn:restricted-role'));
  assert.ok(log.includes('restricted:decide:a1:deny'));
  assert.ok(!log.some((l) => l.startsWith('main:turn') || l.startsWith('main:decide')));
  // A distinct nativeToolset keys a distinct lane (risk → zero native tools).
  const empty = await provider.create('D:/ws', 'm', { toolSurface: { ...PINNED, nativeToolset: [] } });
  assert.equal(empty.id, 'restricted-empty-role');
});

test('plain session still opens on the main host; missing lane fails role sessions closed', async () => {
  const { provider, log, ensured } = museFixture(true);
  const session = await provider.create('D:/ws');
  assert.equal(session.id, 'main-plain');
  assert.equal(ensured(), 0, 'plain sessions never spawn the restricted host');
  const noLane = museFixture(false);
  await assert.rejects(
    noLane.provider.create('D:/ws', 'm', { toolSurface: PINNED }),
    (e) => e instanceof ProviderFault && e.code === 'unavailable',
  );
});

test('approvalRequested forwards the host subject + choice decisions', async () => {
  const { provider } = museFixture(true);
  const session = await provider.create('D:/ws', 'm', { toolSurface: PINNED });
  type Captured = { id: string; choices: readonly { id: string; decision?: string }[]; subject?: { kind?: string } };
  const box: { captured: Captured | null } = { captured: null };
  const sending = provider.send(session.id, { text: 'x' }, {
    delta: () => {},
    approval: (id, _t, _d, choices, subject) => { box.captured = { id, choices, subject: subject as { kind?: string } | undefined }; },
    resolved: () => {},
  });
  const prompt: ApprovalPrompt = {
    approvalId: 'a9',
    sessionId: session.id,
    toolName: 'powershell',
    turnId: 't',
    summary: 'powershell — Get-ChildItem',
    protectedWrite: false,
    judgeEscalated: false,
    choices: [
      { choiceId: 'allow', label: 'Allow', decision: 'approved', scope: 'once' },
      { choiceId: 'deny', label: 'Deny', decision: 'denied', scope: 'once' },
    ],
    subject: { kind: 'shell', command: 'Get-ChildItem -Force' },
  };
  provider.approvalRequested(session.id, prompt);
  await sending;
  const captured = box.captured;
  assert.equal(captured?.id, 'a9');
  assert.equal(captured?.subject?.kind, 'shell');
  assert.equal(captured?.choices.find((c) => c.id === 'deny')?.decision, 'denied');
});

// ── C. isForbiddenRoleSubject ────────────────────────────────────────────────

test('role-law subject classification: shell/process/fileAccess forbidden for every role; network is research-public-only', () => {
  for (const role of ['research', 'risk', 'quant', 'execution', 'manager']) {
    assert.ok(isForbiddenRoleSubject({ kind: 'shell' }, role), `${role}: shell`);
    assert.ok(isForbiddenRoleSubject({ kind: 'shell_command', command: 'Get-ChildItem -Force' }, role), `${role}: shell_command`);
    assert.ok(isForbiddenRoleSubject({ kind: 'process' }, role), `${role}: process`);
    assert.ok(isForbiddenRoleSubject({ kind: 'fileAccess', path: 'C:/x' }, role), `${role}: fileAccess`);
    assert.ok(isForbiddenRoleSubject({ kind: 'network', host: 'localhost' }, role), `${role}: loopback`);
    assert.ok(isForbiddenRoleSubject({ kind: 'network', url: 'http://127.0.0.1:8/x' }, role), `${role}: 127`);
    assert.ok(isForbiddenRoleSubject({ kind: 'network', host: '10.0.0.4' }, role), `${role}: rfc1918`);
    assert.equal(isForbiddenRoleSubject({ kind: 'tool' }, role), false, `${role}: MCP tool lane stays open`);
  }
  // Public network: research only.
  assert.equal(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com/x' }, 'research'), false);
  assert.ok(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com/x' }, 'risk'));
  assert.ok(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com/x' }, 'quant'));
  // Unspecified role => treat like the strictest lane (loopback-only).
  assert.ok(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com/x' }));
  // R5 (RR-E-D1): a subjectless provider-native approval on ANY restricted
  // trading role fails closed — this is the exact defect the real Luna
  // Quant run exposed (codex commandExecution approval carried no subject).
  assert.equal(isForbiddenRoleSubject(undefined, 'research'), true);
  assert.equal(isForbiddenRoleSubject(undefined, 'quant'), true);
  assert.equal(isForbiddenRoleSubject(undefined, 'manager'), true);
  assert.equal(isForbiddenRoleSubject({ kind: 'unknown-native' }, 'quant'), true);
});

// ── Runner fixtures ──────────────────────────────────────────────────────────

function makeStore(deps: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-iso-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  return {
    store: new MuxBotStore(inner, {
      id: () => `id${(++n).toString(36).padStart(6, '0')}`,
      defaultWorkspaceRef: async () => ({ kind: 'registry', projectId: 'ws-lab', label: 'Lab' }),
      ...deps,
    }),
    dir,
  };
}

class ViolationInvoker {
  calls: InvokeRequest[] = [];
  decideCalls: { invocationId: string; approvalId: string; choice: string }[] = [];
  cancelCalls: (string | undefined)[] = [];
  approval: MuxBotPendingApproval | null = null;
  private waiters = new Map<string, () => void>();
  private released = new Set<string>();
  async invoke(req: InvokeRequest) {
    this.calls.push(req);
    if (this.approval !== null) {
      req.hooks.onApproval?.(this.approval);
      if (!this.released.has(req.invocationId))
        await new Promise<void>((r) => this.waiters.set(req.invocationId, r));
      req.hooks.onApprovalResolved?.(this.approval.approvalId);
    }
    if (req.signal?.aborted) return { text: '', stopped: true, providerSessionId: 's', providerRunId: 'r' };
    return { text: 'done', stopped: false, providerSessionId: 's', providerRunId: 'r' };
  }
  async decide(invocationId: string, approvalId: string, choice: string) {
    this.decideCalls.push({ invocationId, approvalId, choice });
    this.released.add(invocationId);
    this.waiters.get(invocationId)?.();
  }
  async cancel(invocationId?: string) {
    this.cancelCalls.push(invocationId ?? null as never);
    for (const release of this.waiters.values()) release();
    if (invocationId !== undefined) {
      // Mirror a provider-side interrupt: the parked invocation settles.
      this.waiters.get(invocationId)?.();
    }
  }
  async preflight() {}
}

const SHELL_APPROVAL: MuxBotPendingApproval = {
  approvalId: 'ap-shell',
  title: 'powershell — Get-ChildItem -Force',
  detail: 'shell command',
  choices: [
    { id: 'allow', label: 'Allow', decision: 'approved' },
    { id: 'deny', label: 'Deny', decision: 'denied' },
  ],
  subject: { kind: 'shell', command: 'Get-ChildItem -Force' },
  at: new Date().toISOString(),
};

const TOOL_APPROVAL: MuxBotPendingApproval = {
  approvalId: 'ap-tool',
  title: 'trading_market_snapshot',
  detail: 'role MCP tool',
  choices: [
    { id: 'allow', label: 'Allow', decision: 'approved' },
    { id: 'deny', label: 'Deny', decision: 'denied' },
  ],
  subject: { kind: 'tool' },
  at: new Date().toISOString(),
};

const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilState(store: MuxBotStore, projectId: string, jobId: string, ms = 5000): Promise<MuxBotData['jobs'][number]> {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL_STATES.has(job.state) || job.state === 'waiting-approval') return job;
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
async function untilTerminal(store: MuxBotStore, projectId: string, jobId: string, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const { job } = await store.getJob(projectId, jobId);
    if (TERMINAL_STATES.has(job.state)) return job;
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const tradingCatalog = async () => ({
  providers: [
    { providerId: 'codex', auth: { provenance: 'subscription' }, models: [{ modelId: 'gpt-6-astra', displayName: 'a', connectionId: 'c', accountId: 'acct', isDefault: false, reasoning: { status: 'supported', kind: 'effort', options: [], defaultNativeValue: 'low', appliesTo: 'nextTurn', source: 'liveCatalog', runtimeVersion: 'f', reset: 'perTurnOmission' } }] },
    { providerId: 'muse', auth: { provenance: 'subscription' }, models: [{ modelId: 'muse-spark-1.3', displayName: 'm', connectionId: 'c2', accountId: 'acct', isDefault: false, reasoning: { status: 'supported', kind: 'effort', options: [], defaultNativeValue: 'low', appliesTo: 'nextTurn', source: 'liveCatalog', runtimeVersion: 'f', reset: 'perTurnOmission' } }] },
  ],
});

const fakePort = () => ({
  compile: async () => ({ kind: 'muse-mcp' as const, mcpServers: {}, policyHash: 'h' }),
  close: async () => {},
  revokeForJob: async () => {},
});

// ── D. Role-policy violation kills the invocation, no human prompt ──────────

test('forbidden native subject on a trading-role seat: auto-denied, invocation failed, never presented', async () => {
  const { store, dir } = makeStore({
    tradingCatalog,
    providerFacts: () => ({ provenance: 'subscription', connectionId: 'c2', accountId: 'acct' }),
  });
  const d = await store.createProject({ requestId: 'r1', name: 'T', templateId: 'trading' });
  const researchBot = d.bots.find((b) => b.tradingRole === 'research')!;
  const invoker = new ViolationInvoker();
  invoker.approval = SHELL_APPROVAL;
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    tradingTools: fakePort(),
    workspace: { projectPathFor: async () => dir },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const job = await runner.start({
    projectId: d.project.id, clientRequestId: 'c1', objective: 'research',
    targetMode: 'bot', targetOfficeId: null, targetBotId: researchBot.id, selectedWorkerIds: [], advisorIds: [],
  });
  const done = await untilTerminal(store, d.project.id, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'role-policy-violation');
  const detail = await store.projectDetail(d.project.id);
  const inv = detail.invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.status, 'failed');
  assert.equal(inv.failureCode, 'role-policy-violation');
  assert.equal(inv.pendingApproval, null, 'a forbidden approval never persists a human-actionable row');
  assert.ok(invoker.decideCalls.some((c) => c.approvalId === 'ap-shell' && c.choice === 'deny'), 'denied on the wire');
  const events = await store.rawData();
  assert.ok(events.events.some((e) => e.payload?.action === 'tool-policy-violation'), 'durable violation event');
});

test('allowed subject on a trading-role seat keeps the human approval lane', async () => {
  const { store, dir } = makeStore({ tradingCatalog, providerFacts: () => ({ provenance: 'subscription', connectionId: 'c2', accountId: 'acct' }) });
  const d = await store.createProject({ requestId: 'r2', name: 'T', templateId: 'trading' });
  const researchBot = d.bots.find((b) => b.tradingRole === 'research')!;
  const invoker = new ViolationInvoker();
  invoker.approval = TOOL_APPROVAL;
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    tradingTools: fakePort(),
    workspace: { projectPathFor: async () => dir },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const job = await runner.start({
    projectId: d.project.id, clientRequestId: 'c2', objective: 'research',
    targetMode: 'bot', targetOfficeId: null, targetBotId: researchBot.id, selectedWorkerIds: [], advisorIds: [],
  });
  const waiting = await untilState(store, d.project.id, job.id);
  assert.equal(waiting.state, 'waiting-approval');
  const detail = await store.projectDetail(d.project.id);
  const inv = detail.invocations.find((i) => i.jobId === job.id)!;
  assert.equal(inv.pendingApproval?.approvalId, 'ap-tool');
  assert.equal(invoker.decideCalls.length, 0, 'no auto-deny for an allowed subject');
  await runner.shutdown({ timeoutMs: 2000 });
});

// ── E. Graceful shutdown settlement ─────────────────────────────────────────

test('shutdown settles a waiting-approval job + invocation and freezes admission', async () => {
  const { store } = makeStore();
  const d = await store.createProject({ requestId: 'r3', name: 'P', templateId: 'coding' });
  const work = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: work.id, slotKey: 'worker-1', name: 'W1', engineKind: 'local' });
  const detail = await store.projectDetail(d.project.id);
  const worker = detail.bots.find((b) => b.name === 'W1')!;
  const invoker = new ViolationInvoker();
  invoker.approval = TOOL_APPROVAL;
  const runner = new MuxBotRunner({
    store,
    invoker: invoker as unknown as BotInvoker,
    coordinator: null,
    workspace: { projectPathFor: async () => 'C:/ws' },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const job = await runner.start({
    projectId: d.project.id, clientRequestId: 'c3', objective: 'task',
    targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [],
  });
  const waiting = await untilState(store, d.project.id, job.id);
  assert.equal(waiting.state, 'waiting-approval');
  await runner.shutdown({ timeoutMs: 3000 });
  const settled = await untilTerminal(store, d.project.id, job.id);
  assert.equal(settled.state, 'cancelled');
  const after = await store.projectDetail(d.project.id);
  const inv = after.invocations.find((i) => i.jobId === job.id)!;
  assert.ok(TERMINAL_STATES.has(inv.status));
  assert.equal(inv.pendingApproval, null, 'no durable pending approval survives shutdown');
  await assert.rejects(
    runner.start({ projectId: d.project.id, clientRequestId: 'c4', objective: 'x', targetMode: 'bot', targetOfficeId: null, targetBotId: worker.id, selectedWorkerIds: [], advisorIds: [] }),
    (e: { code?: string }) => e.code === 'shutting-down',
  );
});

// ── F. Trading settlement + restart reconciliation ──────────────────────────

function tradingFixture(disk: TradingData, jobs: { id: string; state: string }[]) {
  const observed: Record<string, unknown>[] = [];
  const store: never = {
    projectDetail: async () => ({ project: { templateId: 'trading' }, jobs, offices: [], bots: [] }),
    getJob: async (_projectId: string, jobId: string) => ({ job: { ...jobs.find(j => j.id === jobId), projectId: 'p', route: [], snapshot: { bots: {}, offices: {} } }, invocations: [] }),
    emitActivity: async (_p: string, _k: string, _c: string, payload: Record<string, unknown>) => { observed.push(payload); return payload; },
  } as never;
  const persistence = {
    load: async () => ({ data: structuredClone(disk), recovered: false }),
    save: async (d: TradingData) => { disk.sessions = structuredClone(d.sessions); disk.attempts = structuredClone(d.attempts); },
  };
  const market: never = { snapshot: async () => ({}), getSymbolRules: async () => ({ filters: [] }), get: async () => ({}) } as never;
  const service = new TradingService({ persistence, store, runner: { start: async () => ({}), runScopedInvocation: async () => ({}) } as never, market, testnet: market, now: () => Date.now() });
  return { service, observed, disk };
}

const sessionFixture = (jobId: string) => ({
  projectId: 'p', jobId, environment: 'PAPER' as const,
  snapshot: {} as never, quant: {} as never, evidence: null,
  verdict: 'RESEARCHING' as const, review: 'PENDING' as const, reason: null, proposalId: null,
});
const attemptFixture = (jobId: string, state: 'AWAITING_APPROVAL' | 'APPROVED') => ({
  preview: { jobId, environment: 'PAPER' as const, proposalId: 'prop', createdAt: Date.now(), notional: '10' } as never,
  approvalId: state === 'APPROVED' ? 'ap1' : null, state, clientOrderId: 'cid', result: null, reason: null,
});

test('settleShutdown: RESEARCHING settles WAIT, open approvals expire, cause is durable', async () => {
  const disk = structuredClone(TRADING_BLANK);
  disk.sessions.push(sessionFixture('j1') as never);
  disk.attempts.push(attemptFixture('j1', 'AWAITING_APPROVAL') as never, attemptFixture('j1', 'APPROVED') as never);
  const f = tradingFixture(disk, [{ id: 'j1', state: 'running' }]);
  const r = await f.service.settleShutdown('APP_SHUTDOWN');
  // The APPROVED attempt was already expired by the pre-existing
  // RESTART_CAPABILITY_LOST law at load() — settleShutdown owns what is
  // still open: the RESEARCHING session and the AWAITING_APPROVAL attempt.
  assert.deepEqual(r, { sessions: 1, attempts: 1 });
  const st = await f.service.state('p');
  assert.equal(st.sessions[0].verdict, 'WAIT');
  assert.equal(st.sessions[0].reason, 'APP_SHUTDOWN_BEFORE_DECISION');
  assert.equal(st.attempts[0].state, 'EXPIRED');
  assert.equal(st.attempts[0].reason, 'APP_SHUTDOWN');
  assert.equal(st.attempts[1].state, 'EXPIRED');
  assert.equal(st.attempts[1].reason, 'RESTART_CAPABILITY_LOST');
  assert.ok(st.attempts.every((a) => !['AWAITING_APPROVAL', 'APPROVED'].includes(a.state)), 'no open approval survives shutdown');
  assert.ok(f.observed.some((e) => e.action === 'session-shutdown-settled'));
});

test('restart reconcile: RESEARCHING with a dead job settles WAIT; live-job sessions untouched', async () => {
  const disk = structuredClone(TRADING_BLANK);
  disk.sessions.push(sessionFixture('dead-job') as never, sessionFixture('live-job') as never);
  disk.attempts.push(attemptFixture('dead-job', 'AWAITING_APPROVAL') as never, attemptFixture('live-job', 'AWAITING_APPROVAL') as never);
  const f = tradingFixture(disk, [
    { id: 'dead-job', state: 'interrupted' },
    { id: 'live-job', state: 'waiting-approval' },
  ]);
  const st = await f.service.state('p');
  const dead = st.sessions.find((s) => s.jobId === 'dead-job')!;
  const live = st.sessions.find((s) => s.jobId === 'live-job')!;
  assert.equal(dead.verdict, 'WAIT');
  assert.equal(dead.reason, 'RESTART_INTERRUPTED');
  assert.equal(live.verdict, 'RESEARCHING', 'a session whose job is still live is never reconciled');
  const deadAttempt = st.attempts.find((a) => (a.preview as { jobId: string }).jobId === 'dead-job')!;
  assert.equal(deadAttempt.state, 'EXPIRED');
  assert.equal(deadAttempt.reason, 'RESTART_RUN_SETTLED');
  const liveAttempt = st.attempts.find((a) => (a.preview as { jobId: string }).jobId === 'live-job')!;
  assert.equal(liveAttempt.state, 'AWAITING_APPROVAL');
});
