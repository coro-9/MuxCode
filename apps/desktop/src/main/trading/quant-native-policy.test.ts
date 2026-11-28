// Remediation 4 §G-I — Codex/Luna Quant native web-search policy. The real
// bundled Codex 0.158.0 schema is the audit source: thread/start.config is a
// first-class field and WebSearchMode carries 'disabled'. dynamicTools never
// governed the provider-native Responses-API web_search_call lane — that is
// the defect. The compiled surface now disables native search at session
// level AND the host tripwires a forged native item as a role-policy
// violation. Zero provider turns.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { compileTradingToolSurface, type TradingCodexDynamicSurface } from './tool-surface.js';
import { compileTradingRolePolicy } from './tool-policy.js';
import type { TradingOpenedSurface, TradingSurfaceScope, TradingToolGateway } from './tool-gateway.js';
import { isForbiddenRoleToolActivity } from '../muxbot/runner.js';
import { MuxBotStore, MUXBOT_BLANK, type MuxBotData } from '../muxbot/store.js';
import { MuxBotRunner } from '../muxbot/runner.js';
import type { BotInvoker, InvokeRequest } from '../muxbot/invoker.js';
import type { MuxBotJob } from '../../muxbot/contracts.js';
import { CodexProvider } from '../providers/codex.js';
import { FixturePeer } from '../providers/fixtures.js';
import { officialCodexConfig } from '../providers/codex-config.fixture.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-quant-'));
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

// ── SESSION-LEVEL NATIVE POLICY (matrix 22-28) ─────────────────────────────

test('quant surface compiles with the REAL supported control: thread/start config.web_search=disabled', async () => {
  const s = await compileTradingToolSurface({
    providerKind: 'codex', model: 'gpt-6.1-codex-mini', scope: scope('quant'),
    opened: opened('quant'), gateway, workspaceRoot: 'C:\\lab',
  });
  assert.equal(s.kind, 'codex-dynamic');
  if (s.kind !== 'codex-dynamic') return;
  assert.equal(s.config?.web_search, 'disabled', 'native Responses-API search removed from the session, not merely approval-gated');
  // The provider-visible surface still carries the bounded quant toolset.
  const names = s.surface.tools.map((t) => t.name);
  assert.ok(names.length > 0, 'quant keeps its deterministic toolset');
  assert.ok(names.every((n) => /^trading_/.test(n)), 'surface tools are the bounded trading functions only');
  assert.ok(!names.some((n) => /search|browser/i.test(n)), 'no search-shaped function on the quant surface');
});

test('every non-muse trading role disables native web search — research included (its native lane is Muse-only)', async () => {
  for (const role of ['quant', 'execution', 'risk', 'manager', 'research'] as const) {
    const s = await compileTradingToolSurface({
      providerKind: 'codex', model: null, scope: scope(role), opened: opened(role), gateway, workspaceRoot: 'C:\\lab',
    });
    if (s.kind === 'codex-dynamic')
      assert.equal(s.config?.web_search, 'disabled', `role ${role}: native web search absent`);
  }
});

test('the adapter lowers the declared overlay onto the official thread/start config field', async () => {
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({ userAgent: 'muxcode/0.158.0 (Windows; x86_64)', codexHome: 'C:/fixture', platformFamily: 'windows', platformOs: 'windows' }));
  peer.handlers.set('account/read', () => ({ account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' } }));
  peer.handlers.set('config/read', () => ({ config: structuredClone(officialCodexConfig) }));
  peer.handlers.set('thread/start', (p) => ({ thread: { id: 'thread' }, model: p.model ?? 'dynamic', modelProvider: 'openai' }));
  peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
  const provider = new CodexProvider(async () => peer, 'fixture-connection');
  try {
    await provider.inspect();
    const surface: TradingCodexDynamicSurface = {
      tools: [{ type: 'function', name: 'trading_quant_packet', description: 'bounded quant', inputSchema: { type: 'object' } }],
      handle: async () => ({ success: true, text: 'ok' }),
      onCard: () => () => {}, decide: () => false, setApprovalMode: () => {}, dispose: () => {},
    };
    await provider.create('C:\\fixture', undefined, {
      toolSurface: { kind: 'codex-dynamic', surface, config: { web_search: 'disabled' }, policyHash: 'h' },
    });
    const started = peer.calls.filter((c) => c.method === 'thread/start').at(-1)!;
    assert.deepEqual(started.params.config, { web_search: 'disabled' }, 'official config field emitted verbatim');
    assert.ok(Array.isArray(started.params.dynamicTools), 'function surface still present');
    // An unpinned session never invents the overlay.
    await provider.create('C:\\fixture');
    const plain = peer.calls.filter((c) => c.method === 'thread/start').at(-1)!;
    assert.equal(plain.params.config, undefined, 'plain sessions carry no fabricated config');
  } finally {
    await provider.dispose();
  }
});

// ── FORGED-REQUEST DEFENSE (matrix 29-34) ───────────────────────────────────

test('isForbiddenRoleToolActivity: native search/browser items are forbidden for every role except research', () => {
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'webSearch' }, 'quant'), true);
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'web_search_call' }, 'quant'), true);
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'Browser research' }, 'execution'), true);
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'imageGeneration' }, 'risk'), true);
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'webSearch' }, 'research'), false, 'research owns the native search lane');
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'webSearch' }, undefined), false, 'unmarked seats use the generic policy');
  assert.equal(isForbiddenRoleToolActivity({ kind: 'generic', title: 'trading_market_snapshot' }, 'quant'), false, 'bounded trading functions stay legal');
  // R5 (RR-E-D1): terminal/diff/files activity is forbidden for EVERY
  // trading role — the activity lane is no longer only a search gate.
  assert.equal(isForbiddenRoleToolActivity({ kind: 'terminal', title: 'Terminal' }, 'quant'), true, 'native terminal activity is a violation on a quant seat');
  assert.equal(isForbiddenRoleToolActivity({ kind: 'terminal', title: 'Terminal' }, 'research'), true, 'even research may not shell — its lane is search only');
  assert.equal(isForbiddenRoleToolActivity({ kind: 'diff', title: 'File changes' }, 'execution'), true, 'native file writes are violations');
});

class ForgeInvoker {
  forged = false;
  async invoke(req: InvokeRequest) {
    if (req.bot.tradingRole === 'quant' && !this.forged) {
      this.forged = true;
      // A forged native item landing mid-turn — what Codex would emit if the
      // session-level disable were bypassed or the schema drifted.
      req.hooks.onTool({ invocationId: req.invocationId, kind: 'generic', title: 'webSearch', state: 'running', at: new Date().toISOString() });
    }
    return { text: `done:${req.bot.name}`, stopped: false, providerSessionId: null, providerRunId: null };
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

test('forged native webSearch on a quant seat: auto-denied, invocation + package terminalized, durable violation, no approval', async () => {
  const { store, dir } = make();
  const d = await store.createProject({ requestId: 'rp', name: 'ForgeCo', templateId: 'coding' });
  const mgmt = d.offices.find((o) => o.type === 'management')!;
  const office = d.offices.find((o) => o.type === 'work')!;
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'manager', name: 'Morgan', engineKind: 'local' });
  await store.assignBot({ projectId: d.project.id, officeId: mgmt.id, slotKey: 'coordinator', name: 'Relay', engineKind: 'coordinator' });
  await store.assignBot({ projectId: d.project.id, officeId: office.id, slotKey: 'worker-1', name: 'Luna', engineKind: 'local', seatRole: 'analyst' });
  // Mark the seat with its trading authority role (what the trading template
  // assigns at creation) — the tripwire reads the marker, not the template.
  const data = (store as unknown as { data: MuxBotData | null }).data!;
  const bot = data.bots.find((b) => b.name === 'Luna')!;
  (bot as { tradingRole?: string }).tradingRole = 'quant';

  const invoker = new ForgeInvoker();
  const runner = new MuxBotRunner({
    store, invoker: invoker as unknown as BotInvoker, coordinator: null,
    workspace: { projectPathFor: async () => { throw new Error('no workspace'); } },
    emit: () => {},
    id: (() => { let n = 0; return () => `job${(++n).toString(36)}`; })(),
  });
  const job = await runner.start({ projectId: d.project.id, clientRequestId: 'c1', objective: 'quant analysis', targetMode: 'bot', targetOfficeId: null, targetBotId: bot.id, selectedWorkerIds: [], advisorIds: [] });
  const done = await untilTerminal(store, d.project.id, job.id);
  assert.equal(done.state, 'failed', 'the job terminalizes under the violation');
  assert.equal(done.error?.code, 'role-policy-violation');
  const inv = (await store.rawData()).invocations.find((i) => i.jobId === done.id)!;
  assert.equal(inv.status, 'failed');
  assert.equal(inv.failureCode, 'role-policy-violation');
  assert.equal(inv.pendingApproval, null, 'no human approval was minted');
  const denied = inv.toolReceipts.find((r) => r.title === 'webSearch')!;
  assert.ok(denied, 'the forged item is on the ledger');
  assert.equal(denied.state, 'failed', 'denied — never an accepted result');
  assert.equal(denied.outcome, 'role-policy-violation');
  // The provider's text stays on the invocation row as forensic evidence;
  // it is never admitted to the results ledger as work product.
  assert.ok(!Object.values(done.results).some((r) => (r.summary ?? '').includes('done:Luna')), 'no result was accepted');
  const events = (await store.rawData()).events.filter((e) => e.payload.action === 'tool-policy-violation' && e.jobId === done.id);
  assert.ok(events.length >= 1, 'durable policy violation event recorded');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});
