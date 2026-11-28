import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CodexProvider } from './codex.js';
import { FixturePeer } from './fixtures.js';
import { officialCodexConfig } from './codex-config.fixture.js';
import type { ProviderToolSurface } from './core.js';

function fixture(overrides: Record<string, unknown> = {}) {
  const config = { ...structuredClone(officialCodexConfig), ...overrides };
  if (overrides.features && typeof overrides.features === 'object' && !Array.isArray(overrides.features))
    config.features = { ...officialCodexConfig.features, ...(overrides.features as Record<string, unknown>) };
  const peer = new FixturePeer();
  peer.handlers.set('initialize', () => ({
    userAgent: 'muxcode/0.158.0 (Windows; x86_64) (muxcode; 0.1.0)',
    codexHome: 'C:/fixture', platformFamily: 'windows', platformOs: 'windows',
  }));
  peer.handlers.set('account/read', () => ({ account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'plus' } }));
  peer.handlers.set('config/read', () => ({ config: structuredClone(config) }));
  peer.handlers.set('thread/start', p => ({
    thread: { id: 'fresh-thread' }, model: p.model ?? 'dynamic', modelProvider: 'openai',
  }));
  peer.handlers.set('thread/resume', p => ({
    thread: { id: p.threadId }, model: p.model ?? 'dynamic', modelProvider: 'openai',
  }));
  const provider = new CodexProvider(async () => peer, 'fixture-connection', undefined, 'C:/fixture');
  return { provider, peer };
}

function surface(extra: Partial<Extract<ProviderToolSurface, { kind: 'codex-dynamic' }>> = {}) {
  return {
    kind: 'codex-dynamic' as const,
    surface: {
      tools: [] as const,
      handle: async () => ({ success: true, text: 'fixture' }),
      onCard: () => () => {},
      decide: () => false,
      setApprovalMode: () => {},
      dispose: () => {},
    },
    policyHash: 'synthetic-policy',
    ...extra,
  };
}

describe('Codex Personal native containment', () => {
  it('disables native Apps, configured MCP, shell, and subagents in per-thread config', async () => {
    const { provider, peer } = fixture({
      features: { apps: true, shell_tool: true, multi_agent: true, plugins: false, network_proxy: null },
      apps: {
        _default: { enabled: true, approvals_reviewer: 'auto_review' },
        gmail: { enabled: true, name: 'Synthetic connector' },
      },
      mcp_servers: {
        audit_fake: { enabled: true, command: 'fake-mcp', args: ['--synthetic'], env: { TOKEN: 'synthetic' } },
      },
    });
    await provider.inspect();
    await provider.create('C:/fixture', undefined, {
      toolSurface: surface({ personalNativePolicy: true, config: { web_search: 'disabled' } }),
    });
    const start = peer.calls.find(c => c.method === 'thread/start')!;
    assert.deepEqual(start.params.config, {
      web_search: 'disabled',
      features: {
        plugins: false, remote_plugin: false, skill_search: false,
        skill_mcp_dependency_install: false, apps: false, shell_tool: false, multi_agent: false,
      },
      apps: {
        _default: { enabled: false, approvals_reviewer: 'auto_review' },
        gmail: { enabled: false, name: 'Synthetic connector' },
      },
      mcp_servers: {
        audit_fake: { enabled: false, command: 'fake-mcp', args: ['--synthetic'], env: { TOKEN: 'synthetic' } },
      },
    });
    assert.equal(start.params.approvalPolicy, 'never');
    assert.equal(start.params.sandbox, 'read-only');
    assert.deepEqual(start.params.dynamicTools, []);
    await provider.dispose();
  });

  it('fails closed before thread/start when the effective manifest is malformed', async () => {
    const { provider, peer } = fixture({ mcp_servers: [] });
    await provider.inspect();
    await assert.rejects(
      provider.create('C:/fixture', undefined, { toolSurface: surface({ personalNativePolicy: true }) }),
      /MCP manifest could not be verified/i,
    );
    assert.equal(peer.calls.some(c => c.method === 'thread/start'), false);
    await provider.dispose();
  });

  it('leaves unpinned Codex sessions on their existing thread-start behavior', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    await provider.create('C:/fixture');
    const start = peer.calls.find(c => c.method === 'thread/start')!;
    assert.equal('config' in start.params, false);
    assert.equal('dynamicTools' in start.params, false);
    assert.equal(start.params.approvalPolicy, 'on-request');
    await provider.dispose();
  });

  it('forwards pinned ordinary surfaces on resume without an unsupported dynamicTools field', async () => {
    const { provider, peer } = fixture();
    await provider.inspect();
    const pinned = surface({
      config: { web_search: 'disabled' },
      threadPolicy: { sandbox: 'read-only', approvalPolicy: 'never' },
    });
    await provider.resume('saved-thread', 'C:/fixture', 'fixture-model', { toolSurface: pinned });
    const resume = peer.calls.find(c => c.method === 'thread/resume')!;
    assert.equal(resume.params.threadId, 'saved-thread');
    assert.deepEqual(resume.params.config, { web_search: 'disabled' });
    assert.equal(resume.params.sandbox, 'read-only');
    assert.equal(resume.params.approvalPolicy, 'never');
    assert.equal('dynamicTools' in resume.params, false);
    await assert.rejects(
      provider.resume('old-personal-thread', 'C:/fixture', 'fixture-model', {
        toolSurface: surface({ personalNativePolicy: true }),
      }),
      /must start fresh/i,
    );
    assert.equal(peer.calls.filter(c => c.method === 'thread/resume').length, 1);
    await provider.dispose();
  });
});
