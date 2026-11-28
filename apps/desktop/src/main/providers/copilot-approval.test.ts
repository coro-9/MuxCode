import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CopilotProvider } from './copilot.js';
import { FixturePeer, flush } from './fixtures.js';

function fixture() {
  const peer = new FixturePeer();
  peer.handlers.set('connect', () => ({ ok: true, version: '1.0.83', protocolVersion: 3 }));
  peer.handlers.set('auth.getStatus', () => ({
    isAuthenticated: true,
    authType: 'user',
    login: 'fixture-user',
    host: 'https://github.com',
  }));
  peer.handlers.set('models.list', () => ({ models: [] }));
  peer.handlers.set('session.create', (p) => ({ sessionId: p.sessionId }));
  peer.handlers.set('session.resume', (p) => ({ sessionId: p.sessionId }));
  peer.handlers.set('session.detach', () => ({ success: true }));
  peer.handlers.set('session.model.getCurrent', () => ({ modelId: 'live-model' }));
  peer.handlers.set('session.metadata.activity', () => ({
    hasActiveWork: false,
    abortable: false,
  }));
  peer.handlers.set('session.queue.pendingItems', () => ({ items: [], steeringMessages: [] }));
  peer.handlers.set('session.permissions.handlePendingPermissionRequest', () => ({
    success: true,
  }));
  return { peer, provider: new CopilotProvider(async () => peer, 'fixture') };
}

async function startRun(provider: CopilotProvider, peer: FixturePeer, sessionId: string) {
  peer.handlers.set('session.send', () => ({ messageId: 'sent' }));
  let prompts = 0;
  const details: string[] = [];
  const work = provider.send(
    sessionId,
    { text: 'x' },
    {
      delta: () => {},
      approval: (_id, _title, detail) => {
        prompts++;
        details.push(detail);
      },
      resolved: () => {},
    },
  );
  await flush();
  peer.event('session.event', {
    sessionId,
    event: { id: 'r', parentId: null, type: 'user.message', data: { messageId: 'sent' } },
  });
  return { work, prompts: () => prompts, details };
}

function permission(peer: FixturePeer, sessionId: string, requestId: string, permissionRequest: object, agentId?: string) {
  peer.event('session.event', {
    sessionId,
    event: {
      id: `perm-${requestId}`,
      parentId: 'r',
      type: 'permission.requested',
      data: { requestId, permissionRequest },
      ...(agentId ? { agentId } : {}),
    },
  });
}

async function endRun(provider: CopilotProvider, peer: FixturePeer, sessionId: string, work: Promise<unknown>) {
  peer.event('session.event', {
    sessionId,
    event: { id: 'end', parentId: 'r', type: 'session.idle', data: {} },
  });
  await work;
}

const autoCalls = (peer: FixturePeer) =>
  peer.calls.filter((c) => c.method === 'session.permissions.handlePendingPermissionRequest');

describe('Copilot unified approval modes (beta.12)', () => {
  it('asks by default: every permission surfaces to the user', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      assert.equal(provider.approvalModeOf(s.id), 'ask');
      const run = await startRun(provider, peer, s.id);
      permission(peer, s.id, 'req-1', { kind: 'workspace', path: 'C:\\fixture\\a.ts' });
      await flush();
      assert.equal(run.prompts(), 1);
      assert.equal(autoCalls(peer).length, 0);
      await endRun(provider, peer, s.id, run.work);
    } finally {
      await provider.dispose();
    }
  });
  it('approve-for-me auto-resolves eligible requests without a user click', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      assert.equal(await provider.setApprovalMode(s.id, 'scoped-auto'), 'scoped-auto');
      const run = await startRun(provider, peer, s.id);
      permission(peer, s.id, 'req-1', { kind: 'workspace', path: 'C:\\fixture\\a.ts' });
      await flush();
      await flush();
      assert.equal(run.prompts(), 0);
      assert.equal(autoCalls(peer).length, 1);
      assert.deepEqual(autoCalls(peer)[0].params.result, {
        kind: 'approve-once',
        approvedInteractively: false,
      });
      await endRun(provider, peer, s.id, run.work);
    } finally {
      await provider.dispose();
    }
  });
  it('approve-for-me still surfaces shell execution and managed requests', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      await provider.setApprovalMode(s.id, 'scoped-auto');
      const run = await startRun(provider, peer, s.id);
      permission(peer, s.id, 'req-shell', { kind: 'shell', fullCommandText: 'echo hi' });
      permission(peer, s.id, 'req-managed', {
        kind: 'workspace',
        path: 'C:\\fixture\\a.ts',
        managedApprovalRequired: true,
      });
      permission(peer, s.id, 'req-outside', { kind: 'workspace', path: 'C:\\other\\x.ts' });
      await flush();
      assert.equal(run.prompts(), 3);
      assert.equal(autoCalls(peer).length, 0);
      await endRun(provider, peer, s.id, run.work);
    } finally {
      await provider.dispose();
    }
  });
  it('full access auto-resolves shell requests but never managed-required ones', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      await provider.setApprovalMode(s.id, 'full');
      const run = await startRun(provider, peer, s.id);
      permission(peer, s.id, 'req-shell', { kind: 'shell', fullCommandText: 'echo hi' });
      permission(peer, s.id, 'req-managed', {
        kind: 'workspace',
        path: 'C:\\fixture\\a.ts',
        managedApprovalRequired: true,
      });
      await flush();
      await flush();
      assert.equal(autoCalls(peer).length, 1);
      assert.equal(run.prompts(), 1);
      assert.match(run.details[0], /Managed approval required/);
      await endRun(provider, peer, s.id, run.work);
    } finally {
      await provider.dispose();
    }
  });
  it('resume keeps the selected mode and its permission handler', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      await provider.setApprovalMode(s.id, 'full');
      await provider.resume(s.id, 'C:\\fixture', 'live-model');
      assert.equal(provider.approvalModeOf(s.id), 'full');
      const run = await startRun(provider, peer, s.id);
      permission(peer, s.id, 'req-1', { kind: 'shell', fullCommandText: 'echo hi' });
      await flush();
      await flush();
      assert.equal(run.prompts(), 0);
      assert.equal(autoCalls(peer).length, 1);
      await endRun(provider, peer, s.id, run.work);
    } finally {
      await provider.dispose();
    }
  });
  it('rejects mode changes mid-turn, unknown sessions, and unknown modes', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      const s = await provider.create('C:\\fixture');
      peer.handlers.set('session.send', () => ({ messageId: 'sent' }));
      const work = provider.send(
        s.id,
        { text: 'x' },
        { delta: () => {}, approval: () => {}, resolved: () => {} },
      );
      await flush();
      peer.event('session.event', {
        sessionId: s.id,
        event: { id: 'r', parentId: null, type: 'user.message', data: { messageId: 'sent' } },
      });
      await flush();
      await assert.rejects(provider.setApprovalMode(s.id, 'full'), /busy/);
      await endRun(provider, peer, s.id, work);
      await assert.rejects(provider.setApprovalMode(s.id, 'readonly' as never));
      await assert.rejects(provider.setApprovalMode('missing', 'full'), /stale-binding/);
    } finally {
      await provider.dispose();
    }
  });
});
