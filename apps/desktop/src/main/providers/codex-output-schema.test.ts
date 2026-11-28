import test from 'node:test';
import assert from 'node:assert/strict';
import { codexOutputSchema } from './codex-output-schema.js';
import { ProviderFault } from './core.js';
import { resultContract, resultSchema } from '../trading/result-contract.js';
import { intentSchema, validateFilters } from '../trading/risk.js';
import { acceptNativeResult, resultPayloadHash } from '../muxbot/accepted-result.js';
import type { SymbolRules, TradeIntent } from '../../trading/contracts.js';
import rejected from './fixtures/codex-attempt2-rejected-quant-schema.json' with { type: 'json' };

const unsupported = (error: unknown) => error instanceof ProviderFault && error.code === 'invalid-input' && error.message === 'CODEX_OUTPUT_SCHEMA_UNSUPPORTED';
const market = { symbol: 'BTCUSDT', side: 'BUY' as const, type: 'MARKET' as const, quantity: '0.1' };
const rules: SymbolRules = { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, orderTypes: ['LIMIT', 'MARKET'], environment: 'PAPER', fetchedAt: 1000,
  filters: [{ filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.01' }, { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' }, { filterType: 'MIN_NOTIONAL', minNotional: '5', applyToMarket: true, avgPriceMins: 5 }], exchangeFilters: [] };
const context = { now: 1000, referencePrice: '100', openOrders: 0, symbolOpenOrders: 0, weightedAverage: { price: '100', mins: 5 } };

test('exact rejected Quant schema fails locally without inventing a nullable price', () => {
  const before = JSON.stringify(rejected.schema);
  assert.match(rejected.error, /Missing 'price'/);
  assert.throws(() => codexOutputSchema(rejected.schema), unsupported);
  assert.equal(JSON.stringify(rejected.schema), before);
});

test('all declared Trading JSON contracts compile closed strict schemas without mutating host schemas', () => {
  const assertObjects = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(assertObjects); return; }
    const node = value as Record<string, unknown>;
    if (node.type === 'object') { assert.equal(node.additionalProperties, false); assert.deepEqual(node.required, Object.keys(node.properties as object)); }
    Object.values(node).forEach(assertObjects);
  };
  for (const id of ['research', 'quant', 'challenge', 'risk', 'decision', 'intent', 'journal']) {
    const host = resultContract('trading.' + id).jsonSchema!, before = JSON.stringify(host), wire = codexOutputSchema(host);
    assert.equal(wire.type, 'object'); assert.equal(wire.anyOf, undefined); assertObjects(wire);
    assert.equal(JSON.stringify(host), before);
    if (['quant', 'risk', 'decision', 'intent'].includes(id)) {
      const object = id === 'intent' ? wire : ((wire.properties as any).intent.anyOf as any[]).find(s => s.type === 'object');
      assert.ok((object.required as string[]).includes('price'));
      assert.ok((object.properties as any).price.anyOf.some((s: any) => s.type === 'null'));
    }
  }
});

test('unsupported roots, open objects and optional non-nullable properties are refused', () => {
  for (const value of [{ type: 'string' }, { anyOf: [{ type: 'object' }] }, { type: 'object', properties: {}, additionalProperties: true },
    { type: 'object', properties: { price: { type: 'string' } }, required: [], additionalProperties: false },
    { type: 'object', properties: { price: { type: 'string', enum: [null] } }, required: [], additionalProperties: false },
    { type: 'object', properties: {}, required: [], additionalProperties: false, allOf: [] }]) assert.throws(() => codexOutputSchema(value), unsupported);
});

test('MARKET null price has existing absent-price semantics; LIMIT still requires a real positive price', () => {
  const input = { ...market, price: null }, before = JSON.stringify(input);
  const parsed: TradeIntent = intentSchema.parse(input);
  assert.equal(parsed.price, undefined); assert.equal(JSON.stringify(parsed), JSON.stringify(intentSchema.parse(market)));
  assert.deepEqual(validateFilters(parsed, rules, context), []);
  assert.deepEqual(validateFilters(parsed, rules, { ...context, weightedAverage: { price: '1', mins: 5 } }), ['MIN_NOTIONAL_MIN'], 'MARKET notional uses the host weighted quote');
  assert.ok(validateFilters(intentSchema.parse({ ...input, type: 'LIMIT' }), rules, context).includes('LIMIT_PRICE_REQUIRED'));
  assert.deepEqual(validateFilters(intentSchema.parse({ ...input, type: 'LIMIT', price: '100' }), rules, context), []);
  assert.equal(JSON.stringify(input), before);
  for (const invalid of ['0', '-1', 'NaN', '', '1e2', 100]) assert.throws(() => intentSchema.parse({ ...market, price: invalid }));
  for (const invalid of [null, '0', '-1', 'NaN']) assert.throws(() => intentSchema.parse({ ...market, quantity: invalid }));
});

test('host canonicalizes nullable wire price while native text and payload evidence remain unmodified', () => {
  const contract = resultContract('trading.quant'), raw = JSON.stringify({ analysis: 'Synthetic MARKET result', intent: { ...market, price: null } });
  const native = { state: 'completed' as const, text: raw, providerSessionId: 'native-session', providerTurnId: 'native-turn', itemIds: ['native-item'], mechanism: 'codex-item' as const };
  const provenance = { projectId: 'p', jobId: 'j', taskId: 'quant', stepId: 's', invocationId: 'i', botId: 'b', providerId: 'codex', providerSessionId: 'binding', providerRunId: 'i', nativeSessionId: native.providerSessionId, nativeTurnId: native.providerTurnId, itemIds: native.itemIds };
  const before = JSON.stringify(native), accepted = acceptNativeResult(contract, native, provenance, resultSchema(contract.id));
  assert.equal(accepted.state, 'validated'); assert.equal((accepted.payload as any).intent.price, undefined);
  assert.equal(accepted.payloadHash, resultPayloadHash(resultSchema(contract.id)!.parse(JSON.parse(raw))));
  assert.equal(JSON.stringify(native), before); assert.equal(JSON.parse(native.text).intent.price, null);
  assert.notEqual(resultPayloadHash(JSON.parse(raw)), accepted.payloadHash, 'raw and canonical hashes are deliberately distinct');
});
