import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { AcpProvider, KIMI_SPEC, GROK_SPEC, type AcpSpec } from './acp.js';
import { FixturePeer } from './fixtures.js';
import { ProviderFault, type AdapterTurn } from './core.js';
import type { RpcObject } from './rpc.js';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export const sink = (): AdapterTurn => ({ delta() {}, approval() {}, resolved() {}, activity() {} });
export function acpFixture(t: TestContext, spec: AcpSpec = KIMI_SPEC) {
  const root = mkdtempSync(join(tmpdir(), 'mux-acp-offline-'));
  const peers: FixturePeer[] = [];
  const remote = new Map<string, RpcObject>();
  let counter = 0;
  const state = { authed: true, login: async () => { state.authed = true; }, configure: (_peer: FixturePeer) => {} };
  const response = (id: string): RpcObject => ({
    sessionId: id,
    modes: { currentModeId: spec.modes.full[0], availableModes: [...new Set(Object.values(spec.modes).flat())].map(id => ({ id, name: id })) },
    configOptions: [
      { id: 'model', name: 'Model', currentValue: 'model-a', options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] },
      { id: 'reasoning', name: 'Reasoning', currentValue: 'high', options: ['high', 'low'] },
    ],
  });
  const factory = async () => {
    const peer = new FixturePeer();
    peer.handlers.set('initialize', () => ({ protocolVersion: 1, agentInfo: { name: spec.id, version: 'fixture' } }));
    peer.handlers.set('session/new', () => {
      if (!state.authed) throw new ProviderFault('auth-required');
      const data = response(`session-${++counter}`); remote.set(data.sessionId, data); return structuredClone(data);
    });
    peer.handlers.set('session/close', () => ({}));
    peer.handlers.set('session/delete', ({ sessionId }) => { remote.delete(sessionId); return {}; });
    peer.handlers.set('session/resume', ({ sessionId }) => {
      if (!remote.has(sessionId)) throw new ProviderFault('session-unresumable');
      return structuredClone(remote.get(sessionId)!);
    });
    peer.handlers.set('session/set_mode', () => ({}));
    peer.handlers.set('session/set_model', () => ({}));
    peer.handlers.set('session/set_config_option', () => ({}));
    peer.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
    peer.handlers.set('logout', () => { state.authed = false; return {}; });
    state.configure(peer); peers.push(peer); return peer;
  };
  const options = {
    home: root, probeDir: root,
    login: () => { const done = deferred<void>(); void state.login().then(done.resolve, done.reject); return { completion: done.promise, cancel: async () => { done.reject(new ProviderFault('cancelled')); } }; },
    logout: async () => { state.authed = false; },
  };
  const adapter = new AcpProvider(factory, `${spec.id}-fixture`, spec, options);
  t.after(async () => { await adapter.dispose(); rmSync(root, { recursive: true, force: true }); });
  return { root, adapter, peers, remote, state, factory, options, response };
}
export { KIMI_SPEC, GROK_SPEC };
