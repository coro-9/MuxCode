import test from 'node:test';
import assert from 'node:assert/strict';
import { JevSavingsProvider } from './jev-savings-provider.js';
import { CopilotMuxBoostTools, createCopilotSavingsResolver } from './muxboost/copilot-tools.js';
import { AcpMuxBoostTools } from './muxboost/acp-tools.js';
import type { ProviderWorkerHost } from './muxboost/provider-tools.js';
import { CopilotProvider } from './providers/copilot.js';
import { FixturePeer } from './providers/fixtures.js';
import { CodexProvider } from './providers/codex.js';
import { officialCodexConfig } from './providers/codex-config.fixture.js';
import { withConversationOperation } from './conversation-operation.js';

for (const providerId of ['copilot', 'kimi', 'grok'] as const) {
  test(`${providerId}: owning Stop aborts the actual Jev request before local assistance`, async () => {
    const controller = new AbortController();
    let start!: () => void, finish!: (r: Response) => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    let transportSignal: AbortSignal | null | undefined;
    let effects = 0;
    const provider = new JevSavingsProvider({ apiKey: 'synthetic-customer-stop-fixture', fetchFn: (_url, init) => {
      transportSignal = init?.signal; start(); return new Promise(resolve => { finish = resolve; });
    } });
    const host: ProviderWorkerHost = {
      enabled: async () => true,
      adaptiveTools: createCopilotSavingsResolver({ ecoSessionPrefs: async () => ({ enabled: true, adaptiveSavings: true }), jev: () => provider, envSignal: () => undefined }),
      resolve: async () => { effects++; return { projectId: 'fixture-project', conversationId: 'fixture-owner' }; },
      execute: async () => { effects++; throw Error('unexpected work'); },
    };
    const bridge = providerId === 'copilot' ? new CopilotMuxBoostTools(host) : new AcpMuxBoostTools(host, providerId);
    const work = bridge.turnContext({ sessionId: 'fixture-session', projectPath: 'C:/synthetic-fixture', text: 'Read the fixture configuration', signal: controller.signal });
    await started; controller.abort();
    await assert.rejects(work);
    assert.equal(transportSignal?.aborted, true);
    finish(new Response(JSON.stringify({ answers: { capability_bundle: { type: 'choice', choice: 'READ', confidence: 0.9 } } })));
    await Promise.resolve();
    assert.equal(effects, 0);
  });
}

test('actual Copilot provider sends zero session.send after Stop during a late assistance result', async () => {
  const peer = new FixturePeer();
  peer.handlers.set('connect', () => ({ ok: true, version: '1.0.83', protocolVersion: 3 }));
  peer.handlers.set('auth.getStatus', () => ({ isAuthenticated: true, authType: 'user', login: 'fixture-user', host: 'https://github.com' }));
  peer.handlers.set('models.list', () => ({ models: [] }));
  peer.handlers.set('session.create', p => ({ sessionId: p.sessionId }));
  peer.handlers.set('session.detach', () => ({ success: true }));
  peer.handlers.set('session.model.getCurrent', () => ({ modelId: 'fixture-model' }));
  peer.handlers.set('session.metadata.activity', () => ({ hasActiveWork: false, abortable: false }));
  peer.handlers.set('session.queue.pendingItems', () => ({ items: [], steeringMessages: [] }));
  const provider = new CopilotProvider(async () => peer, 'fixture');
  let start!: () => void, finish!: () => void, signal: AbortSignal | undefined;
  const started = new Promise<void>(resolve => { start = resolve; });
  provider.configureMuxBoost({
    registration: async () => undefined,
    turnContext: (input: { signal?: AbortSignal }) => {
      signal = input.signal; start(); return new Promise<void>(resolve => { finish = resolve; });
    },
  } as never);
  try {
    await provider.inspect(); const session = await provider.create('C:/synthetic-fixture');
    const work = provider.send(session.id, { text: 'Read the fixture' }, { delta: () => {}, approval: () => {}, resolved: () => {} });
    await started; await provider.cancel(session.id);
    assert.equal(signal?.aborted, true);
    finish();
    assert.equal((await work).stopped, true);
    assert.equal(peer.calls.filter(c => c.method === 'session.send').length, 0);
  } finally { await provider.dispose(); }
});

test('Codex optional decision failure preserves fallback only while MAIN ownership is current', async () => {
  for (const revoke of [false, true]) {
    const peer = new FixturePeer();
    peer.handlers.set('initialize', () => ({ userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)', codexHome: 'C:/fixture', platformFamily: 'windows', platformOs: 'windows' }));
    peer.handlers.set('account/read', () => ({ account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' } }));
    peer.handlers.set('config/read', () => ({ config: structuredClone(officialCodexConfig) }));
    peer.handlers.set('thread/start', () => ({ thread: { id: 'fixture-thread' }, model: 'fixture-model', modelProvider: 'openai' }));
    const provider = new CodexProvider(async () => peer, 'fixture-connection');
    let current = true;
    provider.configureEcoTools({ resolveThreadTools: async () => { current = !revoke; throw Error('synthetic decision unavailable'); } });
    try {
      await provider.inspect();
      const work = withConversationOperation({ owner: 'fixture-owner', project: 'fixture-project', route: 'provider:open',
        check: () => { if (!current) throw Error('FIXTURE_MAIN_REVOKED'); }, confirm: async () => false, dispatch: async () => undefined,
      }, () => provider.create('C:/fixture'));
      if (revoke) await assert.rejects(work, /FIXTURE_MAIN_REVOKED/);
      else assert.equal((await work).id, 'fixture-thread');
      assert.equal(peer.calls.filter(c => c.method === 'thread/start').length, revoke ? 0 : 1);
    } finally { await provider.dispose(); }
  }
});
