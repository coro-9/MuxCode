import test from 'node:test';
import assert from 'node:assert/strict';
import { BotInvoker, type InvokeRequest } from './invoker.js';
import type { ProviderInput } from '../providers/core.js';
import type { ProviderEvent } from '@muse-code-desktop/shared-contracts';
import type { MuxBotToolReceipt } from '../../muxbot/contracts.js';

test('invoker preserves declared contract and final identity; normalized sources use actual receipt indexes', async () => {
  let listener: ((event: ProviderEvent) => void) | undefined;
  const received: MuxBotToolReceipt[] = [];
  const contract = { id: 'trading.quant', kind: 'json' as const, version: 1 as const, jsonSchema: { type: 'object' } };
  const finalResult = { state: 'completed' as const, text: '{"analysis":"WAIT","intent":null}', providerSessionId: 'native', providerTurnId: 'turn', itemIds: ['final'], mechanism: 'codex-item' as const };
  const providers = {
    adapter: () => ({ connection: () => ({ state: 'connected', authentication: 'signed-in', accountId: 'account', accessState: 'available', connectionId: 'connection' }) }),
    create: async () => ({ sessionId: 'binding', runtimeSessionId: 'native', providerId: 'codex', modelId: 'model' }),
    markInternal: () => {}, subscribe: (fn: typeof listener) => { listener = fn; return () => {}; },
    setApproval: async () => ({ effectiveMode: 'ask' }), binding: () => ({}), context: async () => null,
    send: async (_id: string, input: ProviderInput, runId: string) => {
      assert.deepEqual(input.expectedResultContract, contract); assert.equal(input.resultScopeId, runId);
      for (let index = 0; index < 3; index++) listener!({ type: 'tool', binding: { sessionId: 'binding' }, runId, activity: { kind: 'web-search', state: 'completed', title: 'search', output: JSON.stringify({ results: [{ url: 'https://example.test/' + index }] }) } } as unknown as ProviderEvent);
      return { text: 'Progress. ' + finalResult.text, stopped: false, finalResult };
    },
    release: async () => {},
  };
  const request: InvokeRequest = { invocationId: 'invocation', expectedResultContract: contract, bot: { engineKind: 'provider', name: 'Quant', providerId: 'codex', connectionId: 'connection', accountId: 'account', modelId: 'model', permissionPolicy: 'ask' } as never,
    prompt: 'offline fixture', workspacePath: 'C:/fixture', registryProjectId: null, scopeDir: null, signal: new AbortController().signal,
    hooks: { onDelta: () => {}, onTool: receipt => received.push(receipt), onApproval: () => {}, onApprovalResolved: () => {}, onLimitation: () => {} } };
  const result = await new BotInvoker({ providers: providers as never, local: null }).invoke(request);
  assert.deepEqual(result.finalResult, finalResult); assert.ok(result.text.startsWith('Progress.'));
  assert.deepEqual(received.map(receipt => receipt.sources?.[0].receiptId), ['invocation#0', 'invocation#1', 'invocation#2']);
});
