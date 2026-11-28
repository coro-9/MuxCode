import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CodexProvider, isUnresumableThreadError } from './codex.js';
import { FixturePeer, flush } from './fixtures.js';
import { officialCodexConfig } from './codex-config.fixture.js';
import { ProviderFault } from './core.js';

function fixture() {
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({
    userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',
    codexHome: 'C:/fixture',
    platformFamily: 'windows',
    platformOs: 'windows',
  }));
  peer.handlers.set('account/read', () => ({
    account: {
      type: 'chatgpt',
      email: 'fixture@example.test',
      planType: 'plus',
    },
  }));
  peer.handlers.set('thread/start', (p) => ({
    thread: { id: 'thread' },
    model: p.model ?? 'dynamic',
    modelProvider: 'openai',
  }));
  peer.handlers.set('thread/resume', (p) => ({
    thread: { id: p.threadId },
    model: 'dynamic',
    modelProvider: 'openai',
  }));
  peer.handlers.set('config/read', () => ({
    config: structuredClone(officialCodexConfig),
  }));
  peer.handlers.set('thread/unsubscribe', () => ({ status: 'unsubscribed' }));
  const provider = new CodexProvider(async () => peer, 'fixture-connection');
  return { provider, peer };
}

function turnHandler(peer: FixturePeer) {
  peer.handlers.set('turn/start', () => ({ turn: { id: 't' } }));
}

async function completeTurn(provider: CodexProvider, peer: FixturePeer, work: Promise<unknown>) {
  peer.event('turn/completed', {
    threadId: 'thread',
    turn: { id: 't', status: 'completed' },
  });
  await work;
}

const sink = () => ({ delta: () => {}, approval: () => {}, resolved: () => {} });
const lastCall = (peer: FixturePeer, method: string) =>
  peer.calls.filter((c) => c.method === method).at(-1)!;

describe('Codex unified approval modes (beta.12)', () => {
  it('starts new threads in Ask for approval with real on-request fields', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      await provider.create('C:\\fixture');
      assert.equal(provider.approvalModeOf('thread'), 'ask');
      const started = lastCall(peer, 'thread/start');
      assert.equal(started.params.approvalPolicy, 'on-request');
      assert.equal(started.params.approvalsReviewer, 'user');
      assert.equal(started.params.sandbox, 'workspace-write');
      turnHandler(peer);
      const work = provider.send('thread', { text: 'hi' }, sink());
      await flush();
      const turn = lastCall(peer, 'turn/start');
      assert.equal(turn.params.approvalPolicy, 'on-request');
      assert.equal(turn.params.approvalsReviewer, 'user');
      assert.equal(turn.params.sandboxPolicy.networkAccess, false);
      await completeTurn(provider, peer, work);
    } finally {
      await provider.dispose();
    }
  });
  it('routes Approve-for-me through the runtime auto reviewer', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      await provider.create('C:\\fixture');
      assert.equal(await provider.setApprovalMode('thread', 'scoped-auto'), 'scoped-auto');
      assert.equal(provider.approvalModeOf('thread'), 'scoped-auto');
      turnHandler(peer);
      const work = provider.send('thread', { text: 'hi' }, sink());
      await flush();
      const turn = lastCall(peer, 'turn/start');
      assert.equal(turn.params.approvalPolicy, 'on-request');
      assert.equal(turn.params.approvalsReviewer, 'auto_review');
      await completeTurn(provider, peer, work);
    } finally {
      await provider.dispose();
    }
  });
  it('sends Full Access as never with a relaxed per-turn sandbox', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      await provider.create('C:\\fixture');
      await provider.setApprovalMode('thread', 'full');
      turnHandler(peer);
      const work = provider.send('thread', { text: 'hi' }, sink());
      await flush();
      const turn = lastCall(peer, 'turn/start');
      assert.equal(turn.params.approvalPolicy, 'never');
      assert.deepEqual(turn.params.sandboxPolicy, { type: 'dangerFullAccess' });
      await completeTurn(provider, peer, work);
    } finally {
      await provider.dispose();
    }
  });
  it('retains the mode across release/resume so UI matches runtime', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      await provider.create('C:\\fixture');
      await provider.setApprovalMode('thread', 'full');
      await provider.release('thread');
      await provider.resume('thread', 'C:\\fixture', 'dynamic');
      assert.equal(provider.approvalModeOf('thread'), 'full');
      const resumed = lastCall(peer, 'thread/resume');
      assert.equal(resumed.params.approvalPolicy, 'never');
      assert.equal(resumed.params.approvalsReviewer, 'user');
      assert.equal(resumed.params.sandbox, 'danger-full-access');
    } finally {
      await provider.dispose();
    }
  });
  it('rejects mode changes mid-turn and unknown modes', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      await provider.create('C:\\fixture');
      turnHandler(peer);
      const work = provider.send('thread', { text: 'hi' }, sink());
      await flush();
      await assert.rejects(provider.setApprovalMode('thread', 'full'), /busy/);
      await completeTurn(provider, peer, work);
      await assert.rejects(provider.setApprovalMode('thread', 'readonly' as never));
      await assert.rejects(provider.setApprovalMode('missing', 'full'), /stale-binding/);
    } finally {
      await provider.dispose();
    }
  });
  it('classifies only explicit dead-thread errors as unresumable', () => {
    for (const message of [
      'Thread not found: abc',
      'thread expired',
      'Unknown thread',
      'No such thread',
      'thread does not exist',
    ])
      assert.equal(isUnresumableThreadError(new Error(message)), true, message);
    for (const message of [
      'transport',
      'Thread artifact not found',
      'Request failed',
      'session not found',
    ])
      assert.equal(isUnresumableThreadError(new Error(message)), false, message);
    assert.equal(isUnresumableThreadError(null), false);
  });
  it('turns a dead native resume into a typed unresumable fault, not transport', async () => {
    const { provider, peer } = fixture();
    try {
      await provider.inspect();
      peer.handlers.set('thread/resume', () => {
        throw new Error('Thread not found: dead-thread');
      });
      await assert.rejects(
        provider.resume('dead-thread', 'C:\\fixture', 'dynamic'),
        (error: unknown) => {
          assert.ok(error instanceof ProviderFault);
          assert.equal(error.code, 'session-unresumable');
          return true;
        },
      );
    } finally {
      await provider.dispose();
    }
  });
});
