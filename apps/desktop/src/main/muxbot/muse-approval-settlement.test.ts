import {RunIdentityStore} from '../../../../../packages/run-identity/src/index.mjs';
// PCD-0158-01 deterministic remediation tests.
//
// Two real defects from MUXBOT_PERSONAL_COLLAB_DEMO_FAIL:
//   A) Muse approvals never reached MuxBot invocations — ipc.ts emitted only
//      the legacy conversation-bound turn:event; nothing called
//      MuseProvider.approvalRequested/approvalResolved.
//   B) Stop while a Muse turn awaited approval hung forever —
//      HostService.stopTurn only set local flags; the SDK deltas pump stays
//      suspended on the pending approval so sendTurn never returned.
//
// These tests cover the fixed production path end to end at the seams that
// were broken: real HostService + fixture wire, and real ProviderCoordinator
// + MuseProvider + BotInvoker with a parked host turn.

import { describe, it, type TestContext } from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import { HostService } from '../host-service.js';
import { MuseProvider } from '../providers/muse.js';
import { ProviderCoordinator } from '../providers/core.js';
import { BotInvoker, type InvokeRequest } from './invoker.js';
import type { AuthService } from '../auth-service.js';
import type { ApprovalPrompt } from '@muse-code-desktop/shared-contracts';
import type { MuxBotAssignment } from '../../muxbot/contracts.js';

const PROMPT: ApprovalPrompt = {
  approvalId: 'raw-a1',
  sessionId: '',
  toolName: 'powershell',
  turnId: 'turn-1',
  summary: 'powershell — Get-ChildItem fixtures',
  protectedWrite: false,
  judgeEscalated: false,
  choices: [
    { choiceId: 'allow', label: 'Allow', decision: 'approved', scope: 'once' },
    { choiceId: 'deny', label: 'Deny', decision: 'denied', scope: 'once' },
  ],
};

// ── Half 1: HostService settlement ──────────────────────────────────────────

type WireCall = { method: string; params: Record<string, unknown> };

/** A turn whose streams park until released — the exact wire shape of a turn
 * suspended on a pending approval. */
function makeGatedTurn(turnId: string) {
  let open!: () => void;
  let settle!: (outcome: unknown) => void;
  const gate = new Promise<void>((r) => (open = r));
  const completed = new Promise<unknown>((r) => (settle = r));
  const deltas = (async function* () {
    await gate;
    return;
  })();
  const items = (async function* () {
    await gate;
    return;
  })();
  return {
    turnId,
    observedStart: true,
    completed: completed as Promise<{ kind: string; params?: { terminal?: string } }>,
    items: () => items as AsyncIterableIterator<never>,
    deltas: () => deltas as AsyncIterableIterator<never>,
    /** Runtime folded terminal 'cancelled': streams end, wait settles. */
    finishCancelled: () => {
      settle({ kind: 'completed', params: { terminal: 'cancelled', turnId } });
      open();
    },
    /** Runtime emitted a normal terminal with text already streamed. */
    finishCompleted: () => {
      settle({ kind: 'completed', params: { terminal: 'completed', turnId } });
      open();
    },
    /** Host died mid-approval: SDK settles the wait as terminalUnknown. */
    finishHostDeath: () => {
      settle({ kind: 'terminalUnknown' });
      open();
    },
  };
}

interface FixtureSession {
  sessionId: string;
  opening: { result: { pendingRequests: unknown[] } };
  apply(event: unknown): void;
  onApprovalError(fn: (f: { kind: string }) => void): void;
  sendUserTurn(options: unknown): Promise<ReturnType<typeof makeGatedTurn>>;
}

function hostSetup() {
  const host = new HostService();
  const raw = host as unknown as {
    status: unknown;
    client: unknown;
    connection: unknown;
    sessions: Map<string, { session: FixtureSession; hostSessionId: string }>;
    pendingApprovals: Map<string, unknown>;
    pendingApprovalsList: unknown;
  };
  raw.status = { state: 'ready', museVersion: '1.3.0' };
  const wire: WireCall[] = [];
  const sessions = new Map<string, FixtureSession>();
  raw.connection = {
    command: async (method: string, params: Record<string, unknown>) => {
      wire.push({ method, params });
      if (method === 'approval/decide')
        return { commandId: 'cmd', status: 'accepted', terminal: true };
      if (method === 'turn/interrupt')
        return { commandId: 'cmd', status: 'accepted', turnId: params.turnId };
      throw new Error('unexpected command ' + method);
    },
    request: async () => ({ approvals: [], userInputs: [] }),
    onServerRequest() {},
  };
  const turns = new Map<string, ReturnType<typeof makeGatedTurn>>();
  raw.client = {
    resumeSession: async ({ sessionId }: { sessionId: string }) => {
      const s: FixtureSession = {
        sessionId,
        opening: { result: { pendingRequests: [] } },
        apply() {},
        onApprovalError() {},
        sendUserTurn: async () => {
          const t = makeGatedTurn(`turn-${sessions.size}`);
          turns.set(sessionId, t);
          return t;
        },
      };
      sessions.set(sessionId, s);
      return s;
    },
  };
  const events = {
    requested: [] as ApprovalPrompt[],
    resolved: [] as { sessionId: string; approvalId: string; choiceId: string }[],
  };
  host.setApprovalSink({
    requested: (_s, a) => events.requested.push(a),
    resolved: (sessionId, approvalId, choiceId) => events.resolved.push({ sessionId, approvalId, choiceId }),
  });
  return { host, wire, events, sessions, turns, raw };
}

const approvalFrame = (durableId: string, approvalId: string) => ({
  jsonrpc: '2.0',
  method: 'approval/requested',
  params: {
    sessionId: durableId,
    approvalId,
    currentRequirementId: { approvalId, sourceIndex: 0 },
    availableChoices: PROMPT.choices,
    toolName: 'powershell',
    turnId: 'turn-0',
    subject: { kind: 'shell_command', command: 'Get-ChildItem fixtures' },
  },
});

describe('stop settlement while a Muse approval is pending (PCD-0158-01.B)', () => {
  it('stop during pending approval: deny rides the wire, turn/interrupt fires, approval invalidated, sendTurn settles stopped', async () => {
    const f = hostSetup();
    const opened = await f.host.resumeSession('durable-1');
    const session = f.sessions.get('durable-1')!;
    const send = f.host.sendTurn(opened.id, 'work', () => {});
    await new Promise((r) => setImmediate(r));
    session.apply(approvalFrame('durable-1', 'a1'));
    assert.equal(f.events.requested.length, 1);
    assert.equal((f.host as unknown as { pendingApprovals: Map<string, unknown> }).pendingApprovals.size, 1);
    f.host.stopTurn(opened.id);
    // The approval is invalidated locally immediately — resolved surfaces once.
    assert.equal((f.host as unknown as { pendingApprovals: Map<string, unknown> }).pendingApprovals.size, 0);
    assert.equal(f.events.resolved.length, 1);
    const interrupt = f.wire.find((c) => c.method === 'turn/interrupt');
    assert.ok(interrupt, 'stopTurn must interrupt the native turn');
    assert.equal(interrupt!.params.sessionId, 'durable-1');
    assert.equal(interrupt!.params.turnId, 'turn-1');
    const deny = f.wire.find((c) => c.method === 'approval/decide');
    assert.ok(deny, 'stopTurn must deny the pending approval on the wire');
    assert.equal(deny!.params.choiceId, 'deny');
    // The runtime then folds terminal 'cancelled': streams end and the send settles.
    f.turns.get('durable-1')!.finishCancelled();
    const result = await send;
    assert.equal(result.stopped, true);
  });

  it('stop before any approval: only the interrupt is sent, nothing to deny', async () => {
    const f = hostSetup();
    const opened = await f.host.resumeSession('durable-2');
    const send = f.host.sendTurn(opened.id, 'work', () => {});
    await new Promise((r) => setImmediate(r));
    f.host.stopTurn(opened.id);
    assert.equal(f.wire.filter((c) => c.method === 'approval/decide').length, 0);
    assert.equal(f.wire.filter((c) => c.method === 'turn/interrupt').length, 1);
    f.turns.get('durable-2')!.finishCancelled();
    const result = await send;
    assert.equal(result.stopped, true);
  });

  it('stop with no turn in flight sends nothing and throws nothing', async () => {
    const f = hostSetup();
    const opened = await f.host.resumeSession('durable-3');
    f.host.stopTurn(opened.id);
    assert.equal(f.wire.length, 0);
  });

  it('stop after approve-equivalent decide: interrupt still settles the turn', async () => {
    const f = hostSetup();
    const opened = await f.host.resumeSession('durable-4');
    const session = f.sessions.get('durable-4')!;
    const send = f.host.sendTurn(opened.id, 'work', () => {});
    await new Promise((r) => setImmediate(r));
    session.apply(approvalFrame('durable-4', 'a4'));
    const decided = await f.host.decideApproval('a4', 'allow');
    assert.equal(decided.terminal, true);
    assert.equal((f.host as unknown as { pendingApprovals: Map<string, unknown> }).pendingApprovals.size, 0);
    f.host.stopTurn(opened.id);
    assert.equal(f.wire.filter((c) => c.method === 'turn/interrupt').length, 1);
    assert.equal(f.wire.filter((c) => c.method === 'approval/decide' && c.params.choiceId === 'deny').length, 0, 'already-resolved approval must not be re-denied');
    f.turns.get('durable-4')!.finishCancelled();
    assert.equal((await send).stopped, true);
  });

  it('stop is session-scoped: another session pending approval survives untouched', async () => {
    const f = hostSetup();
    const a = await f.host.resumeSession('durable-A');
    const b = await f.host.resumeSession('durable-B');
    f.sessions.get('durable-A')!.apply(approvalFrame('durable-A', 'aa'));
    f.sessions.get('durable-B')!.apply(approvalFrame('durable-B', 'bb'));
    f.host.stopTurn(a.id);
    const pending = (f.host as unknown as { pendingApprovals: Map<string, { sessionId: string }> }).pendingApprovals;
    assert.equal(pending.size, 1);
    assert.equal(pending.get('bb')!.sessionId, b.id);
    assert.equal(f.wire.filter((c) => c.method === 'approval/decide').length, 1);
    assert.equal(f.events.resolved.length, 1);
    assert.equal(f.events.resolved[0]!.sessionId, a.id);
    // Cleanup B's pending entry the honest way.
    await f.host.decideApproval('bb', 'deny');
    assert.equal(pending.size, 0);
  });

  it('provider exit while approval pending settles the send (terminalUnknown propagates)', async () => {
    const f = hostSetup();
    const opened = await f.host.resumeSession('durable-5');
    const session = f.sessions.get('durable-5')!;
    const send = f.host.sendTurn(opened.id, 'work', () => {});
    await new Promise((r) => setImmediate(r));
    session.apply(approvalFrame('durable-5', 'a5'));
    f.turns.get('durable-5')!.finishHostDeath();
    await assert.rejects(send, /HOST_TURN_UNSETTLED:terminalUnknown/);
  });
});

// ── Half 2: coordinator + adapter + invoker chain ───────────────────────────

function providerFixture(t: TestContext) {
  const identityRoot = mkdtempSync(join(tmpdir(), 'muse-approval-identity-'));
  t.after(() => rmSync(identityRoot, {recursive:true,force:true}));
  const calls: string[] = [];
  let seq = 0;
  const gates = new Map<
    string,
    { resolve: (r: { text: string; stopped: boolean }) => void; reject: (e: Error) => void }
  >();
  const host = {
    awake: async () => {},
    withLiveHost: async (fn:()=>Promise<unknown>) => fn(),
    getStatus: () => ({ state: 'ready', museVersion: '1.3.0' }),
    nativeSessionIdentity: (id: string) => ({ runtimeSessionId: id, sessionGeneration: `fixture-${id}` }),
    openSession: async () => ({ id: `muse-${++seq}`, hostSessionId: `host-${seq}` }),
    resumeSession: async (id: string) => ({ id, hostSessionId: id }),
    anyLiveSessionId: () => null,
    modelCatalog: async () => ({
      effectiveModelId: 'muse-spark',
      models: [{ id: 'muse-spark', label: 'Muse Spark', isDefault: true, contextLimit: 100 }],
      provider: '',
      source: 'host',
      profile: null,
      unavailable: null,
    }),
    selectModel: async (_s: string, m: string) => ({ applied: true, effectiveModelId: m }),
    permissionState: () => ({
      requested: 'ask',
      effectiveMode: 'onRequest',
      effectiveSource: 'fixture',
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: null,
    }),
    setPermission: async (_s: string, p: string) => ({
      requested: p,
      effectiveMode: 'onRequest',
      effectiveSource: 'fixture',
      sandbox: { rendererSandbox: true, hostSandboxDefaultOn: true },
      unavailable: null,
    }),
    sendTurn: (s: string, text: string, delta: (t: string) => void) =>
      new Promise<{ text: string; stopped: boolean }>((resolve, reject) => {
        gates.set(s, {
          resolve: (r) => {
            delta(r.text);
            resolve(r);
          },
          reject,
        });
      }),
    stopTurn: (s: string) => {
      calls.push(`stop:${s}`);
      gates.get(s)?.resolve({ text: '', stopped: true });
    },
    decideApproval: async (id: string, c: string) => {
      calls.push(`decide:${id}:${c}`);
      return { terminal: true };
    },
    hasWork: () => false,
    stopOwnedWork: () => {},
  } as unknown as HostService;
  const auth = {
    status: () => ({ state: 'authenticated', lastProven: true, detail: 'fixture' }),
    isFlowActive: () => false,
    beginLogin: async () => ({ started: true }),
    cancelLogin: () => {},
  } as unknown as AuthService;
  const restrictedHost = { ...host, openSessionWithMcp: host.openSession, stop: async () => {} } as unknown as HostService;
  const muse = new MuseProvider(host, auth, async (p) => p, undefined, {
    ensure: async () => restrictedHost, hosts: () => [restrictedHost],
  });
  const providers = new ProviderCoordinator(new RunIdentityStore(join(identityRoot, 'run-identity')));
  providers.register(muse);
  const sendStarted = () =>
    new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => { clearInterval(t); reject(Error('Fixture turn did not start')); }, 4000);
      const t = setInterval(() => {
        if (gates.size > 0) {
          clearInterval(t);
          clearTimeout(deadline);
          resolve();
        }
      }, 2);
    });
  return { muse, providers, calls, gates, sendStarted };
}

function providerBot(connectionId: string, id: string, name: string): MuxBotAssignment {
  return {
    id,
    projectId: 'p1',
    officeId: 'o1',
    slotKey: 'worker-1',
    roleId: 'worker',
    name,
    engineKind: 'provider',
    providerId: 'muse',
    providerLabel: 'Meta Muse',
    connectionId,
    accountId: 'meta-official-profile',
    modelId: 'muse-spark',
    modelLabel: 'Muse Spark',
    specialization: null,
    instructions: '',
    connectorSelection: [],
    permissionPolicy: 'ask',
    workspaceBinding: { kind: 'inherit' },
    enabled: true,
    createdAt: 't',
    updatedAt: 't',
    revision: 1,
  } as MuxBotAssignment;
}

function invokeReq(
  invocationId: string,
  bot: MuxBotAssignment,
  workspacePath: string,
  signal: AbortSignal,
  hooks: InvokeRequest['hooks'],
): InvokeRequest {
  return {
    invocationId,
    bot,
    prompt: 'review the workspace',
    workspacePath,
    registryProjectId: null,
    scopeDir: null,
    signal,
    hooks,
  };
}

function collectingHooks() {
  const approvals: { approvalId: string; title: string; detail: string; choices: readonly { id: string; label: string }[] }[] = [];
  const resolved: string[] = [];
  return {
    approvals,
    resolved,
    hooks: {
      onDelta: () => {},
      onTool: () => {},
      onApproval: (p: { approvalId: string; title: string; detail: string; choices: readonly { id: string; label: string }[] }) => approvals.push(p),
      onApprovalResolved: (id: string) => resolved.push(id),
      onLimitation: () => {},
    } satisfies InvokeRequest['hooks'],
  };
}

const musePrompt = (runtimeSessionId: string): ApprovalPrompt => ({
  ...PROMPT,
  sessionId: runtimeSessionId,
});

describe('MuxBot Muse approval delivery (PCD-0158-01.A)', () => {
  it('approval requested on a marked internal session reaches the invocation hooks with run-scoped opaque id', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const c1 = collectingHooks();
    const pending = invoker.invoke(
      invokeReq('inv-A', providerBot(connId, 'b1', 'Muse'), 'D:/wsA', new AbortController().signal, c1.hooks),
    );
    await f.sendStarted();
    // The ipc.ts sink forwards only marked-internal runtime sessions.
    assert.equal(f.providers.isInternalRuntimeSession('muse-1'), true);
    f.muse.approvalRequested!('muse-1', musePrompt('muse-1'));
    assert.equal(c1.approvals.length, 1);
    const card = c1.approvals[0]!;
    assert.notEqual(card.approvalId, 'raw-a1', 'coordinator must re-mint the approval id opaque to the run');
    assert.equal(card.title, 'powershell');
    assert.equal(card.detail, 'powershell — Get-ChildItem fixtures');
    assert.deepEqual(card.choices.map((c) => c.id), ['allow', 'deny']);
    // Resolution back to the correct Muse turn through the canonical path.
    await invoker.decide('inv-A', card.approvalId, 'allow');
    assert.ok(f.calls.includes('decide:raw-a1:allow'));
    assert.deepEqual(c1.resolved, [card.approvalId]);
    f.gates.get('muse-1')!.resolve({ text: 'done', stopped: false });
    const result = await pending;
    assert.equal(result.stopped, false);
    // Session released: the internal mark dies with the binding.
    assert.equal(f.providers.isInternalRuntimeSession('muse-1'), false);
  });

  it('deny resolves the exact provider request once; a second decide is stale', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const c1 = collectingHooks();
    const pending = invoker.invoke(
      invokeReq('inv-D', providerBot(connId, 'b2', 'Muse'), 'D:/wsD', new AbortController().signal, c1.hooks),
    );
    await f.sendStarted();
    f.muse.approvalRequested!('muse-1', musePrompt('muse-1'));
    const card = c1.approvals[0]!;
    await invoker.decide('inv-D', card.approvalId, 'deny');
    assert.ok(f.calls.includes('decide:raw-a1:deny'));
    await assert.rejects(invoker.decide('inv-D', card.approvalId, 'allow'), /stale-binding/);
    assert.equal(c1.resolved.length, 1);
    f.gates.get('muse-1')!.resolve({ text: '', stopped: false });
    await pending;
  });

  it('duplicate approval resolutions are idempotent', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const c1 = collectingHooks();
    const pending = invoker.invoke(
      invokeReq('inv-E', providerBot(connId, 'b3', 'Muse'), 'D:/wsE', new AbortController().signal, c1.hooks),
    );
    await f.sendStarted();
    f.muse.approvalRequested!('muse-1', musePrompt('muse-1'));
    const card = c1.approvals[0]!;
    f.muse.approvalResolved!('muse-1', 'raw-a1');
    f.muse.approvalResolved!('muse-1', 'raw-a1');
    assert.deepEqual(c1.resolved, [card.approvalId], 'the resolved hook fires exactly once');
    await assert.rejects(invoker.decide('inv-E', card.approvalId, 'allow'), /stale-binding/);
    f.gates.get('muse-1')!.resolve({ text: '', stopped: false });
    await pending;
  });

  it('approvals never cross invocation/session boundaries', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const cA = collectingHooks();
    const cB = collectingHooks();
    const pendingA = invoker.invoke(
      invokeReq('inv-isolation-A', providerBot(connId, 'b4', 'A'), 'D:/isoA', new AbortController().signal, cA.hooks),
    );
    await f.sendStarted();
    const pendingB = invoker.invoke(
      invokeReq('inv-isolation-B', providerBot(connId, 'b5', 'B'), 'D:/isoB', new AbortController().signal, cB.hooks),
    );
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => { clearInterval(t); reject(Error('Second fixture turn did not start')); }, 4000);
      const t = setInterval(() => { if (f.gates.size === 2) { clearInterval(t); clearTimeout(deadline); resolve(); } }, 2);
    });
    // Approval on session B's runtime id only reaches invocation B.
    f.muse.approvalRequested!('muse-2', musePrompt('muse-2'));
    assert.equal(cA.approvals.length, 0);
    assert.equal(cB.approvals.length, 1);
    // A's decide on B's approval id must fail — no cross-invocation authority.
    await assert.rejects(invoker.decide('inv-isolation-A', cB.approvals[0]!.approvalId, 'allow'), /stale-binding/);
    f.gates.get('muse-1')!.resolve({ text: 'a', stopped: false });
    f.gates.get('muse-2')!.resolve({ text: 'b', stopped: false });
    await pendingA;
    await pendingB;
  });

  it('unmarked runtime sessions are not internal — no forwarding route exists for them', async (t) => {
    const f = providerFixture(t);
    const session = await f.providers.create('muse', 'D:/plain', 'muse-spark');
    assert.equal(f.providers.isInternalRuntimeSession(session.runtimeSessionId), false);
    await f.providers.release(session.sessionId);
  });

  it('stop while approval pending: cancel settles the invocation terminal-stopped and clears the card', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const c1 = collectingHooks();
    const pending = invoker.invoke(
      invokeReq('inv-S', providerBot(connId, 'b6', 'Muse'), 'D:/wsS', new AbortController().signal, c1.hooks),
    );
    await f.sendStarted();
    f.muse.approvalRequested!('muse-1', musePrompt('muse-1'));
    const card = c1.approvals[0]!;
    await invoker.cancel('inv-S');
    assert.ok(f.calls.includes('stop:muse-1'), 'cancel must reach the provider runtime session');
    const result = await pending;
    assert.equal(result.stopped, true);
    assert.deepEqual(c1.resolved, [card.approvalId], 'the run teardown clears the pending approval once');
    // A late approval event cannot resurrect a dead run.
    f.muse.approvalRequested!('muse-1', { ...musePrompt('muse-1'), approvalId: 'late-a9' });
    assert.equal(c1.approvals.length, 1);
  });

  it('stop before the turn starts: tombstoned cancel rejects the invoke as cancelled', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    await invoker.cancel('inv-early');
    await assert.rejects(
      invoker.invoke(
        invokeReq('inv-early', providerBot(connId, 'b7', 'Muse'), 'D:/wsT', new AbortController().signal, collectingHooks().hooks),
      ),
      (e: unknown) => (e as { code?: string }).code === 'cancelled',
    );
  });

  it('provider exit while approval pending: send fails, card is cleared, nothing hangs', async (t) => {
    const f = providerFixture(t);
    const invoker = new BotInvoker({ providers: f.providers, local: null });
    const connId = f.muse.connection().connectionId!;
    const c1 = collectingHooks();
    const pending = invoker.invoke(
      invokeReq('inv-X', providerBot(connId, 'b8', 'Muse'), 'D:/wsX', new AbortController().signal, c1.hooks),
    );
    await f.sendStarted();
    f.muse.approvalRequested!('muse-1', musePrompt('muse-1'));
    const card = c1.approvals[0]!;
    f.gates.get('muse-1')!.reject(new Error('runtime exited'));
    await assert.rejects(pending);
    assert.deepEqual(c1.resolved, [card.approvalId], 'the run teardown resolves the stranded card');
  });
});
