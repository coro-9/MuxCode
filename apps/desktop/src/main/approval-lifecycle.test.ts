import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HostService } from './host-service.js';
import type { ApprovalPrompt } from '@muse-code-desktop/shared-contracts';

/**
 * Multi-stage approval lifecycle (RUN_002 regression): one logical approval,
 * one pending entry, stage-level requirement tokens, and `terminal:false`
 * receipts that must NOT clear the pending state or emit a final resolved.
 */

type WireChoice = {
  choiceId: string; label: string; decision: string; scope: string;
};

const CHOICES: WireChoice[] = [
  { choiceId: 'allow_once', label: 'Allow once', decision: 'approved', scope: 'once' },
  { choiceId: 'deny', label: 'Deny', decision: 'denied', scope: 'once' },
];

function stageParams(
  durableId: string,
  approvalId: string,
  sourceIndex: number,
  choices: WireChoice[] = CHOICES,
) {
  return {
    sessionId: durableId,
    approvalId,
    currentRequirementId: { approvalId, sourceIndex },
    availableChoices: choices,
    toolName: 'powershell',
    turnId: 'turn-1',
    itemId: 'item-1',
    taskId: approvalId,
    toolCallId: 'call-1',
    subject: { kind: 'shell_command', command: 'Get-ChildItem fixtures' },
    protectedWrite: false,
    judgeEscalated: false,
    rawArgs: '{}',
    sourceRange: {},
    viewCursor: 'c' + sourceIndex,
  };
}

function notification(method: string, params: unknown) {
  return { jsonrpc: '2.0', method, params };
}

interface FixtureSession {
  sessionId: string;
  applied: unknown[];
  opening: { result: { pendingRequests: unknown[] } };
  apply(event: unknown): void;
  onApprovalError(fn: (f: { kind: string }) => void): void;
}

function makeSession(durableId: string, pendingRequests: unknown[] = []): FixtureSession {
  return {
    sessionId: durableId,
    applied: [],
    opening: { result: { pendingRequests } },
    apply(event: unknown) { this.applied.push(event); },
    onApprovalError() {},
  };
}

interface DecideCall {
  approvalId: string; choiceId: string;
  requirementId: { approvalId: string; sourceIndex: number } | undefined;
}

function setup(opts?: {
  decideScript?: Array<{ terminal: boolean } | { error: { code: number } }>;
  listPending?: () => unknown;
}) {
  const host = new HostService();
  const raw = host as unknown as {
    status: unknown;
    client: unknown;
    connection: unknown;
    sessions: Map<string, { session: FixtureSession; hostSessionId: string }>;
    pendingApprovals: Map<string, { awaitingAdvance: boolean; requirementId: { sourceIndex: number } | null }>;
  };
  raw.status = { state: 'ready', museVersion: '1.3.0' };
  const sessionsById = new Map<string, FixtureSession[]>();
  const decideCalls: DecideCall[] = [];
  const receipts = [...(opts?.decideScript ?? [{ terminal: true }])];
  let receiptIndex = 0;
  raw.connection = {
    command: async (method: string, params: { approvalId?: string; choiceId?: string; requirementId?: { approvalId: string; sourceIndex: number } }) => {
      if (method === 'approval/decide') {
        decideCalls.push({
          approvalId: params.approvalId ?? '',
          choiceId: params.choiceId ?? '',
          requirementId: params.requirementId,
        });
        const next = receipts[Math.min(receiptIndex++, receipts.length - 1)];
        if ('error' in next) {
          const err = new Error('stale requirement') as Error & { code: number; data: unknown };
          err.code = next.error.code;
          err.data = { kind: 'approvalRequirementStale' };
          throw err;
        }
        return { commandId: 'cmd', status: 'accepted', approvalId: params.approvalId, terminal: next.terminal };
      }
      throw new Error('unexpected command ' + method);
    },
    request: async (method: string) => {
      if (method === 'approval/listPending') return opts?.listPending?.() ?? { approvals: [], userInputs: [] };
      throw new Error('unexpected request ' + method);
    },
    onServerRequest() {},
  };
  raw.client = {
    resumeSession: async ({ sessionId }: { sessionId: string }) => {
      const list = sessionsById.get(sessionId) ?? [];
      const pending = (list as unknown as { _pending?: unknown[] })._pending;
      const s = makeSession(sessionId, pending ?? []);
      list.push(s);
      sessionsById.set(sessionId, list);
      return s;
    },
  };
  const events: { requested: Array<{ sessionId: string; approval: ApprovalPrompt }>; resolved: Array<{ sessionId: string; approvalId: string; choiceId: string }> } = { requested: [], resolved: [] };
  host.setApprovalSink({
    requested: (sessionId, approval) => events.requested.push({ sessionId, approval }),
    resolved: (sessionId, approvalId, choiceId) => events.resolved.push({ sessionId, approvalId, choiceId }),
  });
  return { host, raw, events, decideCalls, sessionsById };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

describe('multi-stage approval lifecycle', () => {
  it('A/B: terminal:false retains the entry; the next stage resolves and only then fires resolved once', async () => {
    const { host, events, decideCalls } = setup({ decideScript: [{ terminal: false }, { terminal: true }] });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    assert.equal(events.requested.length, 1);
    assert.equal(events.requested[0]!.approval.approvalId, 'a1');
    const first = await host.decideApproval('a1', 'allow_once');
    assert.equal(first.terminal, false);
    assert.equal(decideCalls[0]!.requirementId!.sourceIndex, 0);
    assert.equal(events.resolved.length, 0, 'nonterminal receipt must not emit resolved');
    assert.equal((host as any).pendingApprovals.size, 1, 'nonterminal receipt must retain the pending entry');
    // The host re-issues the next stage for the SAME approval id.
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 1)));
    assert.equal(events.requested.length, 2, 'stage advance re-projects the card');
    const second = await host.decideApproval('a1', 'allow_once');
    assert.equal(second.terminal, true);
    assert.equal(decideCalls[1]!.requirementId!.sourceIndex, 1);
    assert.equal(events.resolved.length, 1);
    assert.equal(events.resolved[0]!.choiceId, 'allow_once');
    assert.equal((host as any).pendingApprovals.size, 0);
    await assert.rejects(() => host.decideApproval('a1', 'allow_once'), /APPROVAL_UNKNOWN/);
  });

  it('C: re-resuming one durable session rebinds one handle; a superseded session cannot project or clear approvals', async () => {
    const { host, events, sessionsById } = setup();
    const first = await host.resumeSession('durable-1');
    const second = await host.resumeSession('durable-1');
    assert.equal(second.id, first.id, 'canonical handle law: one durable session owns one local handle');
    assert.equal((host as any).sessions.size, 1);
    const [stale, live] = sessionsById.get('durable-1')!;
    // The superseded session object still receives routed notifications but
    // must not touch the pending map.
    stale.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    assert.equal(events.requested.length, 0, 'stale handle projection is dropped');
    live.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    // An exact replay through the same live handle is not a second card.
    live.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    assert.equal(events.requested.length, 1, 'one logical projection for one durable approval');
    await host.decideApproval('a1', 'allow_once');
    assert.equal(events.resolved.length, 1);
  });

  it('D: single-stage approval regression — terminal decide clears once and resolves once', async () => {
    const { host, events } = setup({ decideScript: [{ terminal: true }] });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    const r = await host.decideApproval('a1', 'allow_once');
    assert.equal(r.terminal, true);
    assert.equal(events.resolved.length, 1);
    assert.equal((host as any).pendingApprovals.size, 0);
  });

  it('E: unknown ids reject; a stale requirement reconciles the stage from listPending', async () => {
    const { host, decideCalls } = setup({
      decideScript: [{ error: { code: -32053 } }, { terminal: true }],
      listPending: () => ({ approvals: [stageParams('durable-1', 'a1', 1)], userInputs: [] }),
    });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    await assert.rejects(() => host.decideApproval('nope', 'allow_once'), /APPROVAL_UNKNOWN/);
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    await assert.rejects(() => host.decideApproval('a1', 'allow_once'), /stale requirement/);
    const pending = (host as any).pendingApprovals.get('a1');
    assert.equal(pending.requirementId.sourceIndex, 1, 'stale rejection reconciled to the host-current stage');
    const r = await host.decideApproval('a1', 'allow_once');
    assert.equal(r.terminal, true);
    assert.equal(decideCalls[1]!.requirementId!.sourceIndex, 1);
  });

  it('F: deny resolves terminally through the same path', async () => {
    const { host, events } = setup({ decideScript: [{ terminal: true }] });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    const r = await host.decideApproval('a1', 'deny');
    assert.equal(r.terminal, true);
    assert.equal(events.resolved[0]!.choiceId, 'deny');
  });

  it('G: approvals on different durable sessions stay isolated', async () => {
    const { host, events } = setup();
    const a = await host.resumeSession('durable-A');
    const b = await host.resumeSession('durable-B');
    const sA = (host as any).sessions.get(a.id).session as FixtureSession;
    const sB = (host as any).sessions.get(b.id).session as FixtureSession;
    sA.apply(notification('approval/requested', stageParams('durable-A', 'a1', 0)));
    sB.apply(notification('approval/requested', stageParams('durable-B', 'a2', 0)));
    assert.equal((host as any).pendingApprovals.size, 2);
    await host.decideApproval('a1', 'allow_once');
    assert.equal((host as any).pendingApprovals.size, 1);
    assert.ok((host as any).pendingApprovals.has('a2'));
    assert.equal(events.resolved[0]!.sessionId, a.id);
    // Cleanup: leave no pending approval holding its decision timer open.
    const r2 = await host.decideApproval('a2', 'allow_once');
    assert.equal(r2.terminal, true);
    assert.equal(events.resolved[1]!.sessionId, b.id);
  });

  it('H: re-resume (mounted-shell rebind) keeps the pending approval actionable', async () => {
    const { host, sessionsById } = setup({ decideScript: [{ terminal: true }] });
    const first = await host.resumeSession('durable-1');
    const s1 = sessionsById.get('durable-1')![0]!;
    s1.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    // Conversation remount resumes the same durable session — same handle.
    const second = await host.resumeSession('durable-1');
    assert.equal(second.id, first.id);
    const r = await host.decideApproval('a1', 'allow_once');
    assert.equal(r.terminal, true);
  });

  it('approval/updated advances the stage without a new entry or resolved event', async () => {
    const { host, events } = setup({ decideScript: [{ terminal: false }, { terminal: true }] });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    await host.decideApproval('a1', 'allow_once');
    session.apply(notification('approval/updated', stageParams('durable-1', 'a1', 1)));
    assert.equal(events.requested.length, 2);
    assert.equal(events.resolved.length, 0);
    const r = await host.decideApproval('a1', 'allow_once');
    assert.equal(r.terminal, true);
    assert.equal(events.resolved.length, 1);
  });

  it('approval/resolved notification finalizes the entry', async () => {
    const { host, events } = setup();
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    session.apply(notification('approval/resolved', { sessionId: 'durable-1', approvalId: 'a1' }));
    assert.equal((host as any).pendingApprovals.size, 0);
    assert.equal(events.resolved.length, 1);
    await assert.rejects(() => host.decideApproval('a1', 'allow_once'), /APPROVAL_UNKNOWN/);
  });

  it('a retry while awaitingAdvance pulls the next stage and decides it', async () => {
    const { host, events, decideCalls } = setup({
      decideScript: [{ terminal: false }, { terminal: true }],
      listPending: () => ({ approvals: [stageParams('durable-1', 'a1', 1)], userInputs: [] }),
    });
    const opened = await host.resumeSession('durable-1');
    const session = (host as any).sessions.get(opened.id).session as FixtureSession;
    session.apply(notification('approval/requested', stageParams('durable-1', 'a1', 0)));
    const first = await host.decideApproval('a1', 'allow_once');
    assert.equal(first.terminal, false);
    // No stage-2 frame arrived (the RUN_002 shape); the user retries — the
    // pull reconciles to the host's current stage and the click lands there.
    const second = await host.decideApproval('a1', 'allow_once');
    assert.equal(second.terminal, true);
    assert.equal(decideCalls[1]!.requirementId!.sourceIndex, 1);
    assert.equal(events.requested.length, 2, 'advanced stage re-projected');
    assert.equal(events.resolved.length, 1);
  });

  it('resume surfaces pendingRequests via listPending', async () => {
    const { host, sessionsById } = setup({
      listPending: () => ({ approvals: [stageParams('durable-9', 'a9', 2)], userInputs: [] }),
    });
    // Pre-seed the fixture client so the next resume reports a pending approval.
    const pending = [{ kind: 'approval', approvalId: 'a9', viewCursor: 'c' }];
    const orig = (host as any).client.resumeSession.bind((host as any).client);
    (host as any).client.resumeSession = async ({ sessionId }: { sessionId: string }) => {
      let list = sessionsById.get(sessionId);
      if (list === undefined) { list = []; sessionsById.set(sessionId, list); }
      (list as unknown as { _pending?: unknown[] })._pending = pending;
      return orig({ sessionId });
    };
    const opened = await host.resumeSession('durable-9');
    await tick(); await tick();
    assert.ok((host as any).pendingApprovals.has('a9'));
    const r = await host.decideApproval('a9', 'allow_once');
    assert.equal(r.terminal, true);
    assert.equal((host as any).sessions.get(opened.id)!.hostSessionId, 'durable-9');
  });
});
