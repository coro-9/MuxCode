import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { hostPolicy, intersectHostPolicy, hostPermitted } from './host-policy.js';
import { assistanceDedupeKey, compileAssistanceScope, isNonDelegable } from './capability.js';
import { assistanceContext, compileHelperPolicy } from './assistance-policy.js';
import { pinnedHop, publicHttpRead } from './mux-native.js';
import { parseCapabilityRequest } from '../../muxbot/office-layer.js';

test('R7: disjoint/empty host authority is deny-all; subdomain intersection narrows', () => {
  assert.equal(intersectHostPolicy(hostPolicy(['a.example']), hostPolicy(['b.example'])).kind, 'DENY_ALL');
  assert.equal(hostPermitted(hostPolicy([]), 'a.example'), false);
  assert.deepEqual(intersectHostPolicy(hostPolicy(['example.com']), hostPolicy(['api.example.com'])), hostPolicy(['api.example.com']));
  assert.deepEqual(intersectHostPolicy(hostPolicy(undefined), hostPolicy(['a.example'])), hostPolicy(['a.example']));
});

test('R7: full typed argument and reference identity survives display clipping', () => {
  const scope = compileAssistanceScope(undefined, { parentWorkPackageId: 'p' });
  const input = { parentWorkPackageId: 'p', capabilityId: 'review', targetOfficeId: 'q', preferredOfficeId: null, scope, question: 'q', args: { text: 'x'.repeat(5000) + 'A' }, hopCount: 0 };
  const key = assistanceDedupeKey(input);
  assert.equal(key, assistanceDedupeKey(structuredClone(input)));
  assert.notEqual(key, assistanceDedupeKey({ ...input, args: { text: 'x'.repeat(5000) + 'B' } }));
  assert.notEqual(key, assistanceDedupeKey({ ...input, requiredSeatRole: 'reviewer' }));
  for (const field of ['allowedEvidenceRefs', 'allowedPacketRefs', 'allowedNetworkHosts'])
    assert.notEqual(key, assistanceDedupeKey({ ...input, scope: { ...scope, [field]: ['different'] } }));
});

test('R7: execution aliases cannot override their effects with a read-only declaration', () => {
  for (const id of ['exec', 'orderExecution', 'execution.v1', 'order_execute', 'place-order', 'submit-order', 'trade-execution', 'withdraw', 'transfer', 'approve', 'admin'])
    assert.equal(isNonDelegable({ id, owner: 'office', effect: 'READ_ONLY', delegable: true }, id), true, id);
  assert.equal(isNonDelegable({ id: 'generic-side-effect', owner: 'office', effect: 'WRITE' }, 'generic-side-effect'), true);
});

test('R7: helper provider policy closes native/filesystem/plugins and unsupported runtimes', () => {
  const scope = compileAssistanceScope(undefined, { parentWorkPackageId: 'p' });
  assert.equal(compileHelperPolicy('codex', scope), null);
  assert.equal(compileHelperPolicy('unknown', scope), null);
  const policy = compileHelperPolicy('muse', scope)!;
  assert.deepEqual(policy.nativeTools, []);
  assert.deepEqual(policy.tools, []);
  assert.equal(policy.filesystem, 'DENY_ALL');
  assert.equal(policy.connectors, 'DENY_ALL');
  assert.equal(policy.actions, 'DENY_ALL');
});

test('R7: classified context cannot append objective/history or secret-shaped nested values', () => {
  const scope = compileAssistanceScope(undefined, { parentWorkPackageId: 'p' });
  const record = { parentWorkPackageId: 'p', requiredCapability: 'review', question: 'approval-token=PURPOSE_CANARY', context: { token: 'ARGS_CANARY', nested: [{ password: 'ARRAY_CANARY' }], allowed: 'PERMITTED' }, objective: 'OBJECTIVE_CANARY', history: 'HISTORY_CANARY' };
  const prompt = assistanceContext(record as never, scope);
  for (const canary of ['PURPOSE_CANARY', 'ARGS_CANARY', 'ARRAY_CANARY', 'OBJECTIVE_CANARY', 'HISTORY_CANARY']) assert.equal(prompt.includes(canary), false);
  assert.ok(prompt.includes('PERMITTED'));
});

test('R7: a long unknown nested marker remains a material request; purpose identity is uncut', () => {
  const purpose = 'x'.repeat(5000) + 'tail';
  const request = parseCapabilityRequest(JSON.stringify({ mux_capability_request: { capabilityId: 'unknown-required-helper-capability', purpose } }));
  assert.equal(request?.capabilityId, 'unknown-required-helper-capability');
  assert.equal(request?.purpose, purpose);
});

test('R7: actual Node hostname lookup uses the supplied pin and preserves Host', async () => {
  let observedHost: string | undefined;
  const server = createServer((req, res) => { observedHost = req.headers.host; res.end('socket-proof'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const url = new URL(`http://validated.example:${port}/`);
    // Internal transport-only fixture. The public entry point still rejects
    // loopback; no public network or DNS request is made by this test.
    const { res, connected } = await pinnedHop({ url, host: url.hostname, pins: [{ address: '127.0.0.1', family: 4 }] }, 'GET', Date.now() + 2000);
    let body = ''; for await (const c of res) body += c;
    assert.equal(body, 'socket-proof');
    assert.equal(connected, '127.0.0.1');
    assert.equal(observedHost, url.host);
    assert.equal((await publicHttpRead({ url: 'http://127.0.0.1/' })).ok, false);
  } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
});
