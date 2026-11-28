import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { MuxBotRunner } from './runner.js';
import { CAPABILITY_REQUEST_DESCRIPTION, CAPABILITY_TOOL_INPUT_SCHEMAS, nativeInputContract } from './native-input.js';
import { MuxCapabilityService, compileAssistanceScope, type CapabilityRequestCtx } from './capability.js';
import { parseCapabilityRequest } from '../../muxbot/office-layer.js';
import { assertExplicitSkillText } from '../providers/codex-skills.js';
import { resolve } from 'node:path';

const bot = { id: 'reviewer', engineKind: 'provider', roleId: 'worker', seatRole: 'reviewer', tradingRole: 'research' };
const step = { role: 'worker', stage: 'execute', stepId: 'review-step', officeId: 'research', taskId: 't1' };
const caps = ['public-http-read', 'json-parse', 'deterministic-math'].map(capabilityId => ({ capabilityId, lane: 'mux-native', ...nativeInputContract(capabilityId) }));
async function hint(entries = caps, overrides: Record<string, unknown> = {}) {
  const contexts: Record<string, unknown>[] = [];
  const runner = { deps: { capability: { list: async (ctx: Record<string, unknown>) => { contexts.push(ctx); return entries; } } }, active: { projectId: 'project' } };
  const text = await (MuxBotRunner.prototype as any).capabilityHint.call(runner, { id: 'job' }, { ...step, ...overrides }, bot);
  return { text: text as string, contexts };
}
function snapshot(text: string): typeof caps {
  const prefix = 'Authorized capability snapshot: ';
  const line = text.split('\n').find(line => line.startsWith(prefix));
  assert.ok(line, 'marker-only providers need the same scoped IDs and utility input schemas without another tool call');
  return JSON.parse(line.slice(prefix.length));
}

test('campaign discovery: real runner prompt separates discovery tools from request capability IDs', async () => {
  const { text } = await hint();
  assert.ok(text.includes('mux_list_capabilities with {}'), 'the empty discovery input is explicit');
  assert.ok(text.includes('result.capabilities[]'), 'the provider reads schemas from the actual response path');
  assert.ok(text.includes('Tool names are not capability IDs'), 'tool names cannot be copied into a material request');
  assert.ok(text.includes('Only if mux_request_capability is unavailable'), 'native tool calls have priority over the text fallback');
  assert.deepEqual(snapshot(text), caps, 'the fallback has exact runtime native schemas and constraints');
});

test('campaign discovery: the helper prompt cannot invent capabilities outside its returned scope', async () => {
  const { text, contexts } = await hint(caps.slice(1, 2), { stage: 'follow-up', assistanceId: 'assist-only-json' });
  assert.deepEqual(snapshot(text), caps.slice(1, 2));
  assert.equal(contexts[0]?.assistanceId, 'assist-only-json');
  assert.equal(snapshot(text).some(c => c.capabilityId === 'public-http-read'), false);
  const empty = (await hint([])).text;
  assert.deepEqual(snapshot(empty), []);
  assert.ok(empty.includes('no requestable capability IDs'));
});

test('campaign discovery: helper packet retains its scoped discovery but excludes unrelated objective/history', async () => {
  const { text } = await hint(caps.slice(1, 2), { stage: 'follow-up', assistanceId: 'assist-only-json' });
  const scope = compileAssistanceScope(undefined, { parentWorkPackageId: 't1' });
  const job = { objective: 'OBJECTIVE_CANARY', workGraph: { assist: { 'assist-only-json': { parentWorkPackageId: 't1', requiredCapability: 'review', question: 'check the supplied facts', context: {}, scope } } } };
  const prompt: string = (MuxBotRunner.prototype as any).packet.call({}, {}, job, { ...step, stage: 'follow-up', assistanceId: 'assist-only-json' }, bot, null, 'TRADING_CONTEXT_CANARY', text);
  assert.deepEqual(snapshot(prompt), caps.slice(1, 2));
  assert.equal(prompt.includes('OBJECTIVE_CANARY'), false);
  assert.equal(prompt.includes('TRADING_CONTEXT_CANARY'), false);
});

test('campaign discovery: schema fields and tool instructions describe exact registry IDs', () => {
  const schema = z.toJSONSchema(CAPABILITY_TOOL_INPUT_SCHEMAS.mux_request_capability) as unknown as { properties: { capabilityId: { description?: string } } };
  assert.match(schema.properties.capabilityId.description ?? '', /exact.*capabilityId/);
  assert.match(CAPABILITY_REQUEST_DESCRIPTION, /mux_list_capabilities with \{\}/);
  assert.match(CAPABILITY_REQUEST_DESCRIPTION, /result\.capabilities\[\]/);
});

test('campaign discovery: listing uses its own surface and never dispatches a material request', async () => {
  let requests = 0;
  const service = { list: async () => caps, request: async () => { requests++; throw Error('discovery must not request work'); } };
  const result = await MuxCapabilityService.prototype.surfaceCall.call(service as never, {} as never, 'mux_list_capabilities', {});
  assert.deepEqual(result, { ok: true, result: { capabilities: caps } });
  assert.equal(requests, 0);
});

test('campaign discovery: utility tool spelling remains an unknown material request, never an alias grant', () => {
  for (const id of ['mux-list-capabilities', 'mux_list_capabilities', 'mux_request_capability', 'packet-read', 'trading_packet_read']) {
    const request = parseCapabilityRequest(JSON.stringify({ mux_capability_request: { capabilityId: id, purpose: 'discover schemas', args: {} } }));
    assert.equal(request?.capabilityId, id);
    assert.equal(nativeInputContract(id), undefined);
  }
});

test('campaign discovery: unknown request remains one failed required obligation and cannot borrow input recovery', async () => {
  let executions = 0;
  const ctx: CapabilityRequestCtx = { projectId: 'project', jobId: 'job', invocationId: 'owner', officeId: 'research', botId: 'reviewer', seatRole: 'reviewer', role: 'research', workPackageId: 't1', stepId: 'review-step' };
  const job: any = { id: 'job', dispatchPlan: { packets: [{ taskId: 't1', required: true }] }, route: [], workGraph: { obligations: {}, assist: {}, escalations: [] } };
  const store = { getJob: async () => ({ job }), projectDetail: async () => ({ project: { id: 'project', workGraph: null }, offices: [] }), invocationsOf: () => [], mutateJob: async (_p: string, _j: string, mutate: (j: any) => unknown) => mutate(job) };
  const service = new MuxCapabilityService({ store: store as never, emit: async () => {} }, { 'public-http-read': () => { executions++; return { ok: true }; } });
  const request = { capabilityId: 'mux-list-capabilities', purpose: 'discover exact inputSchema for public-http-read and packet-read tools', args: {} };
  assert.equal((await service.request(ctx, request)).outcome, 'unavailable');
  assert.equal((await service.request(ctx, request)).outcome, 'failed');
  const obligations: any[] = Object.values(job.workGraph.obligations);
  assert.equal(obligations.length, 1);
  assert.equal(obligations[0].status, 'failed');
  assert.equal(obligations[0].required, true);
  assert.equal(obligations[0].inputRecovery, undefined);
  assert.equal(job.workGraph.escalations.length, 1);
  assert.equal((await service.request(ctx, { capabilityId: 'public-http-read', args: { url: 'https://example.org/' }, recoveryObligationId: obligations[0].requestId })).outcome, 'denied-by-policy');
  assert.equal(Object.keys(job.workGraph.obligations).length, 1);
  assert.equal(executions, 0);
});

test('campaign discovery: exact runner capability hint crosses the real Codex Skill validator as data', async () => {
  for (const entries of [caps, caps.slice(1, 2), []]) {
    const { text } = await hint(entries);
    assert.doesNotThrow(() => assertExplicitSkillText(text, []));
    assert.deepEqual(snapshot(text), entries);
  }
});

test('campaign discovery: schema keywords and descriptor dollar text round-trip without Skill dispatch', async () => {
  const entries = caps.map(c => ({ ...c, description: 'Literal $skill and $btc; prices $84.9K-$86K, $88K, $105K', inputSchema: { ...c.inputSchema as object, $ref: '#/$defs/payload', $defs: { payload: { type: 'string' } }, $id: 'schema-id', $comment: 'literal $identifier', pattern: '^[$]value$' } }));
  const { text } = await hint(entries);
  assert.doesNotThrow(() => assertExplicitSkillText(text, []));
  assert.deepEqual(snapshot(text), entries);
  assert.throws(() => assertExplicitSkillText('Use $skill', []), /unbound Skill/);
  assert.doesNotThrow(() => assertExplicitSkillText('Use $skill', [{ type: 'skill', name: 'skill', path: resolve('fixture', 'SKILL.md') }]));
});
