import test from 'node:test';
import assert from 'node:assert/strict';
import type { MuxBotInvocation, MuxBotJob } from '../../muxbot/contracts.js';
import { acceptNativeResult } from './accepted-result.js';
import { resultContract, resultSchema } from '../trading/result-contract.js';
import { acceptedTradingPayload, TradingResultError } from '../trading/terminal-facts.js';

// Synthetic, fully coherent native results: the negative cases vary only the
// independent frozen seat binding. No provider calls or historical tape claims.
function fixture(providerId: 'codex' | 'muse' = 'codex') {
  const payload = { analysis: 'Synthetic bounded Quant result', intent: null };
  const schema = resultSchema('trading.quant')!;
  const contract = resultContract('trading.quant');
  const native = { state: 'completed' as const, text: JSON.stringify(payload), providerSessionId: 'fixture-native', providerTurnId: 'fixture-turn', itemIds: ['fixture-item'], mechanism: providerId === 'codex' ? 'codex-item' as const : 'muse-envelope' as const };
  const accepted = acceptNativeResult(contract, native, { projectId: 'project', jobId: 'job', taskId: 'quant', stepId: 'step', invocationId: 'invocation', botId: 'quant', providerId, providerSessionId: 'fixture-binding', providerRunId: 'invocation', nativeSessionId: native.providerSessionId, nativeTurnId: native.providerTurnId, itemIds: native.itemIds }, schema);
  assert.equal(accepted.state, 'validated');
  const invocation: MuxBotInvocation = { id: 'invocation', jobId: 'job', botId: 'quant', stepId: 'step', stage: 'execute', engineKind: 'provider', status: 'completed', startedAt: 'fixture-time', finishedAt: 'fixture-time', providerId, providerSessionId: 'fixture-binding', providerRunId: 'invocation', resultText: 'Progress is not authority', expectedResultContract: contract, acceptedResult: accepted, nativeFinalResult: native, failureCode: null, cancellationState: 'none', toolReceipts: [], pendingApproval: null };
  const job = { id: 'job', projectId: 'project', snapshot: { bots: { quant: { id: 'quant', engineKind: 'provider', providerId } } }, route: [{ stepId: 'step', taskId: 'quant', botId: 'quant', invocationId: 'invocation' }] } as unknown as MuxBotJob;
  return { payload, schema, invocation, job, read: () => acceptedTradingPayload(job, invocation, contract.id, schema) };
}

for (const provider of ['codex', 'muse'] as const) test(`terminal consumer accepts exact frozen ${provider} engine/provider binding`, () => {
  const f = fixture(provider); assert.deepEqual(f.read(), f.payload);
});

test('coherent Muse result cannot replace the frozen Codex provider binding', () => {
  const f = fixture('muse'); f.job.snapshot.bots.quant.providerId = 'codex';
  assert.equal(f.invocation.acceptedResult?.state, 'validated', 'the receipt itself remains coherent');
  assert.throws(f.read, (e: unknown) => e instanceof TradingResultError && e.code === 'TRADING_RESULT_PROVIDER_BINDING_INVALID');
});

for (const mutation of ['missing-seat', 'missing-provider', 'snapshot-local-engine', 'invocation-local-engine'] as const) test(`terminal consumer rejects ${mutation}`, () => {
  const f = fixture();
  if (mutation === 'missing-seat') Reflect.deleteProperty(f.job.snapshot.bots, 'quant');
  if (mutation === 'missing-provider') f.job.snapshot.bots.quant.providerId = null;
  if (mutation === 'snapshot-local-engine') Object.assign(f.job.snapshot.bots.quant, { engineKind: 'local' });
  if (mutation === 'invocation-local-engine') Object.assign(f.invocation, { engineKind: 'local' });
  assert.throws(f.read, (e: unknown) => e instanceof TradingResultError && e.code === 'TRADING_RESULT_PROVIDER_BINDING_INVALID');
});
