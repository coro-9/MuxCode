import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { CAPABILITY_LIST_DESCRIPTION, CAPABILITY_REQUEST_DESCRIPTION, CAPABILITY_TOOL_INPUT_SCHEMAS, NATIVE_INPUT_SCHEMAS, nativeInputError } from './native-input.js';
import { MuxCapabilityService } from './capability.js';
import { deterministicMath, muxJsonParse } from './mux-native.js';
import { TradingToolGateway, type TradingSurfaceScope } from '../trading/tool-gateway.js';
import { compileTradingToolSurface } from '../trading/tool-surface.js';
import { TRADING_TOOL_SPECS, tradingToolInputSchema } from '../trading/tool-specs.js';

function gatewayFixture() {
  const deliveries: { tool: string; args: Record<string, unknown> }[] = [];
  const gateway = new TradingToolGateway({ emit: async () => {} });
  const scope: TradingSurfaceScope = { projectId: 'offline', jobId: 'contract-sweep', invocationId: 'inv', officeId: 'quant', seatRole: 'analyst', role: 'quant', workPackageId: 'quant', phase: 'pre-approval', environment: 'PAPER', approvalId: null };
  const opened = gateway.openSurface(scope);
  gateway.bindCapability(async (_scope, tool, args) => {
    deliveries.push({ tool, args });
    return { content: [{ type: 'text', text: 'offline capability seam' }] };
  });
  return { gateway, scope, opened, deliveries };
}

test('campaign: capability envelopes reject shape drift before the real gateway lane', async () => {
  const r = gatewayFixture();
  const invalid: unknown[] = [null, [], 4, 'request', {}, { capabilityId: '' },
    { capabilityId: 'deterministic-math', args: [] },
    { capabilityId: 'deterministic-math', args: null },
    { capabilityId: 'deterministic-math', purpose: 42 },
    { capabilityId: 'deterministic-math', preferredOfficeId: 42 },
    { capabilityId: 'deterministic-math', recoveryObligationId: 42 },
    { capabilityId: 'deterministic-math', typo: 'ignored-before' }];
  for (const input of invalid) {
    assert.equal(CAPABILITY_TOOL_INPUT_SCHEMAS.mux_request_capability.safeParse(input).success, false);
    const result = await r.gateway.call(r.scope.invocationId, 'mux_request_capability', input);
    assert.equal(result.isError, true, JSON.stringify(input));
  }
  for (const input of [null, [], { extra: true }]) assert.equal((await r.gateway.call(r.scope.invocationId, 'mux_list_capabilities', input)).isError, true);
  assert.equal((await r.gateway.call(r.scope.invocationId, 'mux_forged', {})).isError, true);
  assert.equal(r.deliveries.length, 0);
});

test('campaign: valid envelopes preserve operands and keep operand errors in same-owner recovery', async () => {
  const r = gatewayFixture();
  const inputs = [
    { capabilityId: 'deterministic-math', args: { op: 'mean', values: Array.from({ length: 80 }, (_, i) => i) }, recoveryObligationId: 'obl_same_owner' },
    { capabilityId: 'public-http-read', args: { requests: [{ url: 'https://public.example/path?x=1' }] } },
  ];
  for (const input of inputs) {
    assert.equal((await r.gateway.call(r.scope.invocationId, 'mux_request_capability', input)).isError, undefined);
    assert.deepEqual(r.deliveries.at(-1)?.args, input);
  }
  assert.equal((await r.gateway.call(r.scope.invocationId, 'mux_list_capabilities', undefined)).isError, undefined);
  assert.deepEqual(r.deliveries.at(-1)?.args, {});
});

test('campaign: direct capability surface cannot coerce a malformed provider envelope', async () => {
  let requests = 0, lists = 0;
  const service = { request: async () => { requests++; return { outcome: 'offline' }; }, list: async () => { lists++; return []; } };
  for (const input of [{ capabilityId: 'json-parse', args: [] }, { capabilityId: 'json-parse', purpose: 42 }, { capabilityId: 'json-parse', surprise: true }]) {
    const result = await MuxCapabilityService.prototype.surfaceCall.call(service as never, {} as never, 'mux_request_capability', input);
    assert.equal(result.ok, false);
  }
  assert.equal((await MuxCapabilityService.prototype.surfaceCall.call(service as never, {} as never, 'mux_list_capabilities', { extra: true })).ok, false);
  assert.equal(requests, 0); assert.equal(lists, 0);
});

test('campaign: provider declarations and host strict schemas share one contract', async () => {
  const r = gatewayFixture();
  const compiled = await compileTradingToolSurface({ providerKind: 'codex', model: 'offline', scope: r.scope, opened: r.opened, gateway: r.gateway, workspaceRoot: '' });
  assert.equal(compiled.kind, 'codex-dynamic');
  if (compiled.kind !== 'codex-dynamic') return;
  assert.equal(compiled.surface.tools.find(t => t.name === 'mux_list_capabilities')?.description, CAPABILITY_LIST_DESCRIPTION);
  assert.equal(compiled.surface.tools.find(t => t.name === 'mux_request_capability')?.description, CAPABILITY_REQUEST_DESCRIPTION);
  for (const [name, schema] of Object.entries(CAPABILITY_TOOL_INPUT_SCHEMAS))
    assert.deepEqual(compiled.surface.tools.find(t => t.name === name)?.inputSchema, z.toJSONSchema(schema));
  for (const spec of TRADING_TOOL_SPECS) {
    const schema = tradingToolInputSchema(spec);
    assert.equal(schema.safeParse({ surprise: true }).success, false, spec.name);
    const declaration: { inputSchema: unknown } | undefined = compiled.surface.tools.find(t => t.name === spec.name);
    if (declaration) assert.deepEqual(declaration.inputSchema, z.toJSONSchema(schema));
  }
  const malformed = await r.gateway.call(r.scope.invocationId, 'trading_backtest', { fastPeriod: '20' });
  assert.equal(malformed.isError, true);
  assert.equal((await r.gateway.call(r.scope.invocationId, 'trading_quant_packet', null)).isError, true);
});

test('campaign: invalid percent-change operands are recoverable input errors; arithmetic overflow is honest failure', () => {
  for (const values of [[0, 1], [1], [-0, 1]]) {
    const args = { op: 'pct_change', values };
    assert.equal(nativeInputError('deterministic-math', args), 'invalid-percent-change');
    assert.deepEqual(deterministicMath(args), { ok: false, error: 'invalid-percent-change' });
  }
  for (const args of [
    { op: 'sum', values: [Number.MAX_VALUE, Number.MAX_VALUE] },
    { op: 'mean', values: [Number.MAX_VALUE, Number.MAX_VALUE] },
    { op: 'median', values: [Number.MAX_VALUE, Number.MAX_VALUE] },
    { op: 'range', values: [-Number.MAX_VALUE, Number.MAX_VALUE] },
    { op: 'stdev', values: [1e200, -1e200] },
    { op: 'sma', values: [Number.MAX_VALUE, Number.MAX_VALUE], window: 2 },
  ]) {
    assert.equal(nativeInputError('deterministic-math', args), null);
    assert.deepEqual(deterministicMath(args), { ok: false, error: 'non-finite-result' });
  }
  assert.equal(deterministicMath({ op: 'pct_change', values: [100, 110] }).value, 10);
  assert.equal(deterministicMath({ op: 'mean', values: [1, 2, 3] }).value, 2);
});

test('campaign: selectors are whole validated paths and never inherited properties', () => {
  const text = '{"a":{"b":[1,2,3]}}';
  const schema = NATIVE_INPUT_SCHEMAS['json-parse'];
  const advertised = z.toJSONSchema(schema) as unknown as { properties: { select: { pattern: string } } };
  const pattern = new RegExp(advertised.properties.select.pattern);
  for (const select of ['!!!', 'a..b', 'a.b[1.2]', '.a', 'a.', 'a/b', 'a[no]', 'a.__proto__', '\nconstructor', 'a.prototype']) {
    assert.equal(pattern.test(select), false, select);
    assert.equal(schema.safeParse({ text, select }).success, false, select);
    assert.equal(nativeInputError('json-parse', { text, select }), 'invalid-select', select);
    assert.deepEqual(muxJsonParse({ text, select }), { ok: false, error: 'invalid-select' });
  }
  for (const select of ['a.toString', 'a.valueOf', 'a.hasOwnProperty']) assert.deepEqual(muxJsonParse({ text, select }), { ok: false, error: 'select-miss' });
  assert.equal(muxJsonParse({ text, select: ' a.b[1] ' }).value, 2);
  assert.equal(muxJsonParse({ text, select: 'a.b[001]' }).value, 2);
  assert.deepEqual(muxJsonParse({ text, select: '' }).value, JSON.parse(text));
  assert.equal(muxJsonParse({ text: '[{"x":4}]', select: '[0].x' }).value, 4);
  assert.equal(muxJsonParse({ text: '{"toString":5}', select: 'toString' }).value, 5, 'own JSON property remains readable');
  assert.equal(muxJsonParse({ text: '{"9007199254740992":"wrong","9007199254740993":"exact"}', select: '[9007199254740993]' }).value, 'exact');
});

test('campaign: parsed JSON numeric overflow cannot become successful null evidence', () => {
  for (const text of ['1e400', '-1e400', '{"nested":[1e400]}'])
    assert.deepEqual(muxJsonParse({ text }), { ok: false, error: 'non-finite-result' });
  assert.equal(muxJsonParse({ text: '{"large":1e400,"finite":3}', select: 'finite' }).value, 3);
  assert.equal(muxJsonParse({ text: 'null' }).value, null, 'literal null is distinct from numeric overflow');
});
