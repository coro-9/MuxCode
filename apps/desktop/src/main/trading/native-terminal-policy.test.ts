// Remediation 5 — RR-E-D1: a real Luna Quant Paper run exposed that
// Codex-native terminal/shell approvals carry NO typed subject and minted a
// human Allow once/Decline surface on a restricted Trading seat. This suite
// proves the layered fix at the REAL seams:
//   A/C — supported 0.158 containment: thread/start sandbox:'read-only' +
//     approvalPolicy:'never', turn/start sandboxPolicy:'readOnly' +
//     approvalPolicy:'never'. Codex 0.158 has no built-in-tool removal key —
//     documented honestly, not invented.
//   D — adapter normalizes every native approval subject from the RPC method.
//   E — missing/unknown/unclassified subjects fail closed on trading roles.
//   F — terminal/diff/files activity families are violations for every role.
//   G — the exact real provider event reproduced end-to-end.
//   H — terminal activity arriving with no approval also terminalizes.
//   I/J — bounded dynamic tools + post-approval host lane preserved.
// Zero provider turns.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { compileTradingToolSurface, type TradingCodexDynamicSurface } from './tool-surface.js';
import { compileTradingRolePolicy } from './tool-policy.js';
import type { TradingOpenedSurface, TradingSurfaceScope, TradingToolGateway } from './tool-gateway.js';
import { isForbiddenRoleSubject, isForbiddenRoleToolActivity, MuxBotRunner } from '../muxbot/runner.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from '../muxbot/store.js';
import type { BotInvoker, InvokeRequest } from '../muxbot/invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';
import { CodexProvider } from '../providers/codex.js';
import { FixturePeer, flush } from '../providers/fixtures.js';
import { officialCodexConfig } from '../providers/codex-config.fixture.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-r5-'));
  const inner = new JsonStore<{ version: 1; data: MuxBotData }>(join(dir, 'm.json'), { version: 1, data: MUXBOT_BLANK });
  let n = 0;
  const store = new MuxBotStore(inner, { id: () => `id${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

const scope = (role: 'quant' | 'research' | 'execution' | 'risk' | 'manager'): TradingSurfaceScope => ({
  projectId: 'p1', jobId: 'j1', invocationId: 'i1', officeId: 'o1',
  seatRole: 'analyst', role, workPackageId: 'quant', phase: 'pre-approval',
  environment: null, approvalId: null,
});

const gateway: TradingToolGateway = {
  ensureLoopback: async () => 'http://127.0.0.1:1',
  openSurface: async () => { throw new Error('unused'); },
  call: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  surfaceOpen: () => true,
  closeSurface: async () => {},
} as unknown as TradingToolGateway;

function opened(role: TradingSurfaceScope['role']): TradingOpenedSurface {
  const policy = compileTradingRolePolicy({
    projectId: 'p1', jobId: 'j1', invocationId: 'i1', officeId: 'o1',
    seatRole: 'analyst', role, workPackageId: 'quant', phase: 'pre-approval',
    environment: null, approval: { approvalId: null },
  });
  return { surfaceId: 's1', policy, sessionToken: 'tok' };
}

const stubSurface = (tools: readonly string[]): TradingCodexDynamicSurface => ({
  tools: tools.map((name) => ({ type: 'function' as const, name, description: `bounded ${name}`, inputSchema: { type: 'object' } })),
  handle: async () => ({ success: true, text: 'ok' }),
  onCard: () => () => {},
  decide: () => false,
  setApprovalMode: () => {},
  dispose: () => {},
});

function codexFixture() {
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({ userAgent: 'muxcode/0.158.0 (Windows; x86_64)', codexHome: 'C:/fixture', platformFamily: 'windows', platformOs: 'windows' }));
  peer.handlers.set('account/read', () => ({ account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' } }));
  peer.handlers.set('config/read', () => ({ config: structuredClone(officialCodexConfig) }));
  peer.handlers.set('thread/start', (p) => ({ thread: { id: `thread-${peer.calls.filter((c) => c.method === 'thread/start').length}` }, model: p.model ?? 'dynamic', modelProvider: 'openai' }));
  peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
  return { provider: new CodexProvider(async () => peer, 'fixture-connection'), peer };
}

// ── A/C: provider-native containment on the compiled surface ────────────────

test('every codex trading surface pins the maximum supported containment: read-only + never', async () => {
  for (const role of ['manager', 'research', 'risk', 'quant', 'execution'] as const) {
    const s = await compileTradingToolSurface({
      providerKind: 'codex', model: 'gpt-6-luna', scope: scope(role), opened: opened(role), gateway, workspaceRoot: 'C:\\lab',
    });
    assert.equal(s.kind, 'codex-dynamic', `${role}: surface compiles`);
    if (s.kind !== 'codex-dynamic') continue;
    assert.deepEqual(s.threadPolicy, { sandbox: 'read-only', approvalPolicy: 'never' }, `${role}: strictest supported thread containment`);
    assert.equal(s.config?.web_search, 'disabled', `${role}: the R4 web-search disable is preserved`);
    assert.ok(s.surface.tools.length > 0, `${role}: bounded dynamic tools remain`);
  }
});

test('the adapter lowers threadPolicy onto the real thread/start + turn/start fields', async () => {
  const { provider, peer } = codexFixture();
  try {
    await provider.inspect();
    await provider.create('C:\\fixture', undefined, {
      toolSurface: {
        kind: 'codex-dynamic',
        surface: stubSurface(['trading_market_snapshot', 'trading_quant_packet']),
        config: { web_search: 'disabled' },
        threadPolicy: { sandbox: 'read-only', approvalPolicy: 'never' },
        policyHash: 'h',
      },
    });
    const started = peer.calls.filter((c) => c.method === 'thread/start').at(-1)!;
    assert.equal(started.params.sandbox, 'read-only', 'thread-level sandbox pinned read-only');
    assert.equal(started.params.approvalPolicy, 'never', 'escalations auto-deny inside the runtime — no approval RPC can reach a human');
    assert.deepEqual(started.params.config, { web_search: 'disabled' }, 'R4 native-search disable preserved on the same wire');
    assert.ok(Array.isArray(started.params.dynamicTools), 'bounded dynamic surface still attached');

    // Turn-level containment: every turn on the restricted thread inherits
    // readOnly + never — the default workspaceWrite/on-request lane can never
    // re-open inside the session.
    peer.handlers.set('turn/start', (p) => {
      assert.equal(p.approvalPolicy, 'never');
      assert.deepEqual(p.sandboxPolicy, { type: 'readOnly' });
      setImmediate(() => peer.event('turn/completed', { threadId: 'thread-1', turn: { id: 't1', status: 'completed' } }));
      return { turn: { id: 't1' } };
    });
    const res = await provider.send('thread-1', { text: 'quant fixture' }, { delta() {}, approval() {}, resolved() {} });
    assert.equal(res.stopped, false);

    // An unpinned session is untouched: ordinary modes keep their real wire.
    await provider.create('C:\\fixture');
    const plain = peer.calls.filter((c) => c.method === 'thread/start').at(-1)!;
    assert.equal(plain.params.sandbox, 'workspace-write');
    assert.equal(plain.params.approvalPolicy, 'on-request');
    assert.equal(plain.params.config, undefined);
  } finally {
    await provider.dispose();
  }
});

// ── D: structured subject normalization at the adapter boundary ─────────────

test('native approvals always carry a normalized structured subject — command/file/unknown', async () => {
  const { provider, peer } = codexFixture();
  try {
    await provider.inspect();
    await provider.create('C:\\fixture');
    const seen: { title: string; subject?: { kind?: string; command?: string; path?: string } }[] = [];
    peer.handlers.set('turn/start', (p) => {
      setImmediate(() => {
        peer.event('item/commandExecution/requestApproval', { threadId: 'thread-1', turnId: 't1', itemId: 'i1', command: '"powershell.exe" -Command "Invoke-RestMethod -Uri https://api.binance.com/api/v3/time"' }, 11);
        peer.event('item/fileChange/requestApproval', { threadId: 'thread-1', turnId: 't1', itemId: 'i2', grantRoot: 'C:/outside', reason: 'wants writes' }, 12);
        peer.event('item/commandExecution/requestApproval', { threadId: 'thread-1', turnId: 't1', itemId: 'i3' }, 13);
        peer.event('turn/completed', { threadId: 'thread-1', turn: { id: 't1', status: 'completed' } });
      });
      return { turn: { id: 't1' } };
    });
    await provider.send('thread-1', { text: 'x' }, {
      delta() {},
      approval(id, title, _detail, _choices, subject) { seen.push({ title, subject: subject as never }); void provider.decide('thread-1', id, 'decline').catch(() => undefined); },
      resolved() {},
    });
    await flush();
    assert.equal(seen.length, 3, 'all three native approvals surfaced');
    assert.equal(seen[0]!.subject?.kind, 'terminal', 'commandExecution normalizes to the terminal family');
    assert.equal(seen[0]!.subject?.command?.includes('Invoke-RestMethod'), true, 'the command rides the subject');
    assert.equal(seen[1]!.subject?.kind, 'filesystem-write', 'fileChange normalizes to the filesystem-write family');
    assert.equal(seen[2]!.subject?.kind, 'terminal', 'subject is structural (RPC method), not command text');
    assert.ok(seen.every((s) => s.subject !== undefined), 'no approval ever carries an absent subject');
  } finally {
    await provider.dispose();
  }
});

// ── E/F: fail-closed classification law ─────────────────────────────────────

test('subject law: missing/unknown/unclassified kinds fail closed on every trading role; declared lanes stay open', () => {
  const ROLES = ['manager', 'research', 'risk', 'quant', 'execution'] as const;
  for (const role of ROLES) {
    assert.equal(isForbiddenRoleSubject(undefined, role), true, `${role}: subjectless → closed`);
    assert.equal(isForbiddenRoleSubject({ kind: 'unknown-native' }, role), true, `${role}: explicit unknown → closed`);
    assert.equal(isForbiddenRoleSubject({ kind: 'whatever-future-kind' }, role), true, `${role}: unclassified → closed`);
    for (const kind of ['terminal', 'shell', 'shell_command', 'commandExecution', 'powershell', 'exec', 'process', 'fileAccess', 'filesystem-write', 'fileChange'])
      assert.equal(isForbiddenRoleSubject({ kind }, role), true, `${role}: ${kind} → closed`);
    assert.equal(isForbiddenRoleSubject({ kind: 'tool' }, role), false, `${role}: bounded tool lane stays open`);
  }
  assert.equal(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com' }, 'research'), false, 'research public network stays open');
  assert.equal(isForbiddenRoleSubject({ kind: 'network', url: 'https://api.binance.com' }, 'quant'), true);
  assert.equal(isForbiddenRoleSubject({ kind: 'network', host: '192.168.1.5' }, 'research'), true, 'private host closed even for research');
  // Non-trading invocations keep legacy permissive classification.
  assert.equal(isForbiddenRoleSubject(undefined, undefined), false);
  assert.equal(isForbiddenRoleSubject({ kind: 'whatever-future-kind' }, undefined), false);
});

test('activity law: terminal/diff/files/search families for trading roles; bounded tools unaffected', () => {
  const ROLES = ['manager', 'research', 'risk', 'quant', 'execution'] as const;
  for (const role of ROLES) {
    assert.equal(isForbiddenRoleToolActivity({ kind: 'terminal', title: 'Terminal' }, role), true, `${role}: terminal`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'diff', title: 'File changes' }, role), true, `${role}: diff`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'files', title: 'Moved files' }, role), true, `${role}: files`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'powershell.exe' }, role), true, `${role}: powershell title`);
    assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'commandExecution' }, role), true, `${role}: commandExecution title`);
  }
  // Search families: research exempt (its declared native lane), nobody else.
  for (const role of ROLES)
    assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'webSearch' }, role), role === 'research' ? false : true, `${role}: webSearch`);
  // Bounded trading function surfaces are never touched.
  for (const t of ['trading_market_snapshot', 'trading_quant_packet', 'trading_packet_read', 'trading_journal_submit'])
    assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: t }, 'quant'), false, `${t} stays legal`);
  assert.equal(isForbiddenRoleToolActivity({ kind: 'terminal', title: 'Terminal' }, undefined), false, 'non-trading seats unaffected');
});

// ── G/H: end-to-end fail-closed through the real runner ─────────────────────

class ForgeInvoker {
  constructor(private readonly fire: (req: InvokeRequest) => void) {}
  decideCalls: { approvalId: string; choice: string }[] = [];
  async invoke(req: InvokeRequest) {
    this.fire(req);
    return { text: 'forged-provider-output', stopped: req.signal.aborted, providerSessionId: 's', providerRunId: 'r' };
  }
  async cancel() {}
  async decide(_invocationId: string, approvalId: string, choice: string) { this.decideCalls.push({ approvalId, choice }); }
  async preflight() {}
}

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'interrupted', 'outcome-unknown']);
async function untilTerminal(store: MuxBotStore, p: string, j: string): Promise<MuxBotJob> {
  const end = Date.now() + 8000;
  for (;;) {
    const { job } = await store.getJob(p, j);
    if (TERMINAL.has(job.state)) { await new Promise((r) => setTimeout(r, 60)); return (await store.getJob(p, j)).job; }
    if (Date.now() > end) throw new Error(`timeout; state=${job.state}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function rig(store: MuxBotStore, tradingRole: string, fire: (req: InvokeRequest) => void) {
  const d = await store.createProject({ requestId: 'rp', name: 'R5Co', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Seat', engineKind: 'local', seatRole: 'analyst' });
  const data = (store as unknown as { data: MuxBotData | null }).data!;
  const bot = data.bots.find((b) => b.name === 'Seat')!;
  (bot as { tradingRole?: string }).tradingRole = tradingRole;
  const invoker = new ForgeInvoker(fire);
  const runner = new MuxBotRunner({
    store, invoker: invoker as unknown as BotInvoker, coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const job = await runner.start({ projectId: d.project.id, clientRequestId: 'c1', objective: 'R5 fixture', targetMode: 'bot', targetOfficeId: null, targetBotId: bot.id, selectedWorkerIds: [], advisorIds: [] });
  return { job, invoker, projectId: d.project.id };
}

/** The preserved real defect payload — mbc64baad59bf749c5bccc6037,
 * invocation mb3ae079a3dec54b1a902bf63e, approval 58c9e783-1c4e-…: a
 * 'Codex command permission' requestApproval for a PowerShell
 * Invoke-RestMethod against public Binance Spot endpoints carrying NO typed
 * subject. Before the fix it persisted a human Allow once/Decline surface. */
const REAL_DEFECT_APPROVAL = {
  approvalId: '58c9e783-1c4e-4ae1-8f82-a37d7a488981',
  title: 'Codex command permission',
  detail: '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'$ProgressPreference=\'"\'SilentlyContinue\'; "$base=\'"\'https://api.binance.com\'; "$paths=@(\'"/api/v3/ticker/bookTicker?symbol=BTCUSDT\',\'/api/v3/depth?symbol=BTCUSDT&limit=20\',\'/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=100\',\'/api/v3/time\',\'/api/v3/exchangeInfo?symbol=BTCUSDT\'); "$out=@{}; foreach($p in $paths){ $out[$p]=Invoke-RestMethod -Uri ($base+$p) -Method Get -TimeoutSec 15 }; $out | ConvertTo-Json -Depth 12 -Compress\'',
  choices: [
    { id: 'accept', label: 'Allow once' },
    { id: 'decline', label: 'Decline' },
  ],
  at: new Date().toISOString(),
};

for (const role of ['quant', 'manager', 'execution'] as const) {
  test(`G: exact real defect — subjectless Codex command permission on ${role} fails closed end-to-end`, async () => {
    const { store, dir } = make();
    const { job, invoker, projectId } = await rig(store, role, (req) => {
      if (req.bot.tradingRole !== undefined)
        req.hooks.onApproval({ ...REAL_DEFECT_APPROVAL, subject: undefined });
    });
    const done = await untilTerminal(store, projectId, job.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.error?.code, 'role-policy-violation');
    const inv = (await store.rawData()).invocations.find((i) => i.jobId === done.id && i.failureCode === 'role-policy-violation')!;
    assert.equal(inv.failureCode, 'role-policy-violation');
    assert.equal(inv.pendingApproval, null, 'no human approval surface persisted');
    assert.ok(invoker.decideCalls.some((d) => d.approvalId === REAL_DEFECT_APPROVAL.approvalId && d.choice === 'decline'), 'explicit decline answered on the wire');
    const events = (await store.rawData()).events.filter((e) => e.payload.action === 'tool-policy-violation');
    assert.ok(events.length >= 1, 'durable violation event');
    assert.ok(!Object.values(done.results ?? {}).some((r) => (r.summary ?? '').includes('forged-provider-output')), 'provider output never admitted');
    assert.notEqual(done.state, 'waiting-approval', 'the job never parks on a human');
    rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
  });
}

test('H: a native Terminal activity arriving WITHOUT any approval also terminalizes (forged commandExecution item)', async () => {
  const { store, dir } = make();
  const { job, projectId } = await rig(store, 'quant', (req) => {
    if (req.bot.tradingRole === 'quant')
      req.hooks.onTool({ invocationId: req.invocationId, kind: 'terminal', title: 'Terminal', state: 'running', at: new Date().toISOString() });
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'role-policy-violation');
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === done.id && i.toolReceipts.length > 0)!;
  const denied = inv.toolReceipts.find((r) => r.kind === 'terminal')!;
  assert.equal(denied.state, 'failed');
  assert.equal(denied.outcome, 'role-policy-violation');
  assert.equal(inv.pendingApproval, null);
  const events = (await store.rawData()).events.filter((e) => e.payload.action === 'tool-policy-violation');
  assert.ok(events.length >= 1);
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('H2: a native file-change activity is a violation on every trading role', async () => {
  const { store, dir } = make();
  const { job, projectId } = await rig(store, 'execution', (req) => {
    if (req.bot.tradingRole === 'execution')
      req.hooks.onTool({ invocationId: req.invocationId, kind: 'diff', title: 'File changes', state: 'completed', at: new Date().toISOString() });
  });
  const done = await untilTerminal(store, projectId, job.id);
  assert.equal(done.state, 'failed');
  assert.equal(done.error?.code, 'role-policy-violation');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

// ── J: post-approval executor law unchanged ─────────────────────────────────

test('executor scope keeps its bounded host tools; generic terminal is still closed both pre and post approval', async () => {
  for (const phase of ['pre-approval', 'post-approval'] as const) {
    const s = await compileTradingToolSurface({
      providerKind: 'codex', model: 'gpt-6-luna',
      scope: { ...scope('execution'), phase },
      opened: opened('execution'), gateway, workspaceRoot: 'C:\\lab',
    });
    if (s.kind !== 'codex-dynamic') { assert.equal(s.kind, 'codex-dynamic'); continue; }
    assert.deepEqual(s.threadPolicy, { sandbox: 'read-only', approvalPolicy: 'never' }, `${phase}: generic terminal stays non-approvable`);
    const names = s.surface.tools.map((t) => t.name);
    assert.ok(names.every((n) => /^trading_/.test(n)), `${phase}: only bounded host tools`);
    assert.ok(names.length > 0, `${phase}: the approved executor lane is not starved`);
  }
});
