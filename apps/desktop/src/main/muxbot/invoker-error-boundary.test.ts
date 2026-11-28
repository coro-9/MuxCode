import test from 'node:test';
import assert from 'node:assert/strict';
import { BotInvoker, MuxBotInvokeError, type InvokeRequest } from './invoker.js';
import { ProviderFault } from '../providers/core.js';

function fixture(send: () => Promise<never>) {
  const calls: string[] = [];
  const providers = {
    adapter: () => ({ connection: () => ({ state: 'connected', authentication: 'signed-in', accountId: 'account', accessState: 'available', connectionId: 'connection' }) }),
    create: async () => { calls.push('create'); return { sessionId: 'native-session', runtimeSessionId: 'native-runtime', providerId: 'codex', modelId: 'model' }; },
    markInternal: () => { calls.push('internal'); },
    subscribe: () => () => { calls.push('unsubscribe'); },
    setApproval: async () => ({ effectiveMode: 'ask' }), binding: () => ({}),
    send: async () => { calls.push('send'); return send(); },
    release: async (id: string) => { calls.push(`release:${id}`); },
    cancel: async (id: string) => { calls.push(`cancel:${id}`); },
  };
  const invoker = new BotInvoker({ providers: providers as never, local: null });
  const request: InvokeRequest = { invocationId: 'invocation', bot: { engineKind: 'provider', name: 'Quant', providerId: 'codex', connectionId: 'connection', accountId: 'account', modelId: 'model', permissionPolicy: 'ask' } as never,
    prompt: 'offline fixture', workspacePath: 'C:/fixture', registryProjectId: null, scopeDir: null, signal: new AbortController().signal,
    hooks: { onDelta: () => {}, onTool: () => {}, onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} } };
  const clean = () => {
    assert.equal(calls.filter(c => c === 'unsubscribe').length, 1);
    assert.equal(calls.filter(c => c === 'release:native-session').length, 1);
    assert.equal((invoker as any).live.size, 0);
    assert.equal((invoker as any).controllers.size, 0);
    assert.equal((invoker as any).cancelledInvocations.size, 0);
  };
  return { invoker, request, calls, clean };
}

for (const [error, code] of [
  [new ProviderFault('invalid-input', 'This text contains an unbound Skill reference.'), 'invalid-input'],
  [new ProviderFault('transport', 'fixture connection dropped'), 'transport'],
  [new ProviderFault('rate-limit', 'fixture quota exhausted'), 'rate-limit'],
  [new Error('unknown fixture send failure'), 'transport'],
] as const) test(`send failure retains ${code} truth and releases the opened session`, async () => {
  const f = fixture(async () => { throw error; });
  await assert.rejects(f.invoker.invoke(f.request), caught => {
    assert.ok(caught instanceof MuxBotInvokeError);
    assert.equal(caught.code, code); assert.equal(caught.message, error.message);
    return true;
  });
  assert.ok(f.calls.indexOf('send') > f.calls.indexOf('create'));
  f.clean();
});

test('known MuxBot invocation error keeps exact object/message and still cleans up', async () => {
  const error = new MuxBotInvokeError('role-policy-violation', 'owned diagnostic');
  const f = fixture(async () => { throw error; });
  await assert.rejects(f.invoker.invoke(f.request), caught => caught === error);
  f.clean();
});

test('cancellation during send retains cancellation identity and drains all invocation tracking', async () => {
  let rejectSend!: (error: unknown) => void, started!: () => void;
  const gate = new Promise<void>(resolve => { started = resolve; });
  const pending = new Promise<never>((_resolve, reject) => { rejectSend = reject; });
  const f = fixture(() => { started(); return pending; });
  const work = f.invoker.invoke(f.request);
  const checked = assert.rejects(work, caught => caught instanceof MuxBotInvokeError && caught.code === 'cancelled' && caught.message === 'fixture cancellation');
  await gate; await f.invoker.cancel(f.request.invocationId);
  assert.ok(f.calls.includes('cancel:native-session'));
  rejectSend(new ProviderFault('cancelled', 'fixture cancellation'));
  await checked;
  f.clean();
});
