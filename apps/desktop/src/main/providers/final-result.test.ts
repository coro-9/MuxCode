import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { codexFinalResult, museFinalResult, museResultInstruction } from './final-result.js';
import { acceptNativeResult } from '../muxbot/accepted-result.js';
import type { MuxResultContract, MuxResultProvenance } from '../../muxbot/result-contracts.js';
import { extractSkillMentions } from '@muse-code-desktop/shared-contracts';
import retainedMuseFailure from './fixtures/muse-attempt1-malformed-final.json' with { type: 'json' };

const contract: MuxResultContract = { id: 'trading.quant', version: 1, kind: 'json', jsonSchema: { type: 'object', $schema: 'https://json-schema.org/draft/2020-12/schema', properties: { analysis: { type: 'string' }, intent: { type: 'null' } }, required: ['analysis', 'intent'], additionalProperties: false } };
const schema = z.object({ analysis: z.string().min(1), intent: z.null() }).strict();
const payload = { analysis: 'Wait; literal braces { } and quoted "examples" are data.', intent: null };
const text = JSON.stringify(payload);
const provenance: MuxResultProvenance = { projectId: 'p', jobId: 'j', taskId: 'quant', stepId: 's', invocationId: 'i', botId: 'b', providerId: 'codex', providerSessionId: 'binding', providerRunId: 'i', nativeSessionId: 'thread', nativeTurnId: 'turn', itemIds: ['final'] };

test('only native final is authority; commentary, braces and tool-like examples do not enter payload', () => {
  const candidate = codexFinalResult('thread', 'turn', [{ itemId: 'progress', phase: 'commentary', text: 'I am working. {"analysis":"fake","intent":null}' }, { itemId: 'final', phase: 'final_answer', text }], false, contract);
  const accepted = acceptNativeResult(contract, candidate, provenance, schema);
  assert.equal(accepted.state, 'validated'); assert.deepEqual(accepted.payload, payload); assert.match(accepted.payloadHash!, /^[a-f0-9]{64}$/);
});

test('whole-item plain/fenced JSON works; prose, multiple objects, malformed and empty finals fail closed', () => {
  for (const [body, expected] of [[text, 'validated'], ['```json\n' + text + '\n```', 'validated'], ['Progress\n' + text, 'invalid'], [text + '\n' + text, 'invalid'], ['{"analysis":', 'invalid'], ['', 'invalid']] as const) {
    const candidate = codexFinalResult('thread', 'turn', [{ itemId: 'final', phase: 'final_answer', text: body }], false, contract);
    assert.equal(acceptNativeResult(contract, candidate, provenance, schema).state, expected);
  }
});

test('missing, duplicate, unknown phase and interrupted turns never acquire authority by schema search', () => {
  assert.equal(codexFinalResult('t', 'r', [], false, contract).state, 'missing');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', phase: 'final_answer', text }, { itemId: 'b', phase: 'final_answer', text }], false, contract).state, 'ambiguous');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', text }, { itemId: 'b', text: 'progress' }], false, contract).state, 'ambiguous');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', text }], false).state, 'missing');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', text }], false, { id: 'n', version: 1, kind: 'narrative' }).state, 'missing');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', text }], false, contract).state, 'completed');
  assert.equal(codexFinalResult('t', 'r', [{ itemId: 'a', phase: 'final_answer', text }], true, contract).state, 'interrupted');
});

test('strict host schema and exact native provenance independently gate acceptance', () => {
  const candidate = codexFinalResult('thread', 'turn', [{ itemId: 'final', phase: 'final_answer', text }], false, contract);
  for (const changed of [{ nativeTurnId: 'other' }, { nativeSessionId: 'other' }, { itemIds: ['other'] }, { providerId: 'muse' }, { providerRunId: 'other' }, { jobId: '' }]) {
    assert.equal(acceptNativeResult(contract, candidate, { ...provenance, ...changed }, schema).state, 'invalid');
  }
  assert.equal(acceptNativeResult(contract, candidate, provenance).errorCode, 'RESULT_SCHEMA_MISSING');
  assert.equal(acceptNativeResult(contract, { ...candidate, text: JSON.stringify({ ...payload, injected: true }) }, provenance, schema).state, 'invalid');
  assert.equal(acceptNativeResult(contract, { ...candidate, text: 'x'.repeat(65537) }, provenance, schema).errorCode, 'RESULT_PAYLOAD_TOO_LARGE');
});

const envelope = (scopeId = 'i', p: unknown = payload) => JSON.stringify({ muxResult: { contractId: contract.id, version: 1, scopeId }, payload: p });
test('Muse explicit scoped envelope uses completed item, preserving ordinary commentary', () => {
  const result = museFinalResult('thread', 'turn', [{ itemId: 'progress', text: 'I am working.' }, { itemId: 'example', text: JSON.stringify({ analysis: 'example', intent: null }) }, { itemId: 'final', text: envelope() }], false, contract, 'i');
  assert.equal(result.state, 'completed'); assert.equal(result.text, text); assert.equal(result.rawText, envelope());
  assert.equal(acceptNativeResult(contract, result, { ...provenance, providerId: 'muse' }, schema).state, 'validated');
  assert.deepEqual(extractSkillMentions(museResultInstruction(contract, 'i')), []);
});

test('Muse wrong scope, duplicate identity, malformed, truncated, cancellation and absent envelopes fail closed', () => {
  for (const [items, stopped, expected] of [
    [[{ itemId: 'f', text: envelope('other') }], false, 'invalid'],
    [[{ itemId: 'a', text: envelope() }, { itemId: 'b', text: envelope() }], false, 'ambiguous'],
    [[{ itemId: 'a', text: envelope('other') }, { itemId: 'b', text: envelope() }], false, 'ambiguous'],
    [[{ itemId: 'f', text: '{"muxResult":' }], false, 'invalid'],
    [[{ itemId: 'f', text: envelope(), truncated: true }], false, 'invalid'],
    [[{ itemId: 'f', text: envelope() }], true, 'interrupted'],
    [[{ itemId: 'f', text }], false, 'missing'],
    [[{ itemId: 'f', text: 'prefix ' + envelope() }], false, 'missing'],
  ] as const) assert.equal(museFinalResult('thread', 'turn', items, stopped, contract, 'i').state, expected);
});

test('explicit narrative envelope is independent of JSON packet contracts', () => {
  const narrative: MuxResultContract = { id: 'mux.narrative', version: 1, kind: 'narrative' };
  const result = museFinalResult('thread', 'turn', [{ itemId: 'final', text: JSON.stringify({ muxResult: { contractId: narrative.id, version: 1, scopeId: 'i' }, payload: 'Narrative with {braces}' }) }], false, narrative, 'i');
  assert.equal(acceptNativeResult(narrative, result, { ...provenance, providerId: 'muse' }).state, 'validated');
});

test('Muse final instruction gives one complete envelope schema with direct typed payload and exact identity', () => {
  const instruction = museResultInstruction(contract, 'i');
  const marker = 'The entire final envelope must satisfy this JSON schema data: ';
  const full = JSON.parse(instruction.slice(instruction.indexOf(marker) + marker.length));
  assert.equal(full.type, 'object'); assert.equal(full.additionalProperties, false);
  assert.deepEqual(full.required, ['muxResult', 'payload']);
  assert.deepEqual(full.properties.muxResult.properties, { contractId: { const: contract.id }, version: { const: 1 }, scopeId: { const: 'i' } });
  assert.equal(full.properties.muxResult.additionalProperties, false);
  assert.deepEqual(full.properties.payload, contract.jsonSchema);
  assert.match(instruction, /Task-specific output requirements apply to payload/);
  assert.match(instruction, /do not serialize it into an escaped JSON string/);
  assert.match(instruction, /indented multi-line JSON/);
  assert.deepEqual(extractSkillMentions(instruction), []);
  const encoded = museResultInstruction({ ...contract, id: '$unauthorized-skill', jsonSchema: { ...contract.jsonSchema, description: '$another-skill' } }, '$untrusted-scope');
  assert.deepEqual(extractSkillMentions(encoded), [], 'schema metadata remains lower-authority encoded data');
  const narrative = museResultInstruction({ id: 'mux.narrative', version: 1, kind: 'narrative' }, 'i');
  assert.deepEqual(JSON.parse(narrative.slice(narrative.indexOf(marker) + marker.length)).properties.payload, { type: 'string', minLength: 1 });
});

test('exact real Muse Attempt 1 malformed completed item stays rejected and byte-preserved', () => {
  const fixture = retainedMuseFailure, raw = fixture.native.rawText;
  assert.equal(raw.length, 6562);
  assert.equal(createHash('sha256').update(raw).digest('hex'), '89efa179c919ae45a3d809f47009e3443a488dc76cdd325aa61e66efaa34641d');
  assert.throws(() => JSON.parse(raw), SyntaxError);
  const result = museFinalResult(fixture.native.providerSessionId, fixture.native.providerTurnId,
    [{ itemId: fixture.native.itemIds[0], text: raw }], false, fixture.contract as MuxResultContract, fixture.invocationId);
  assert.equal(result.state, 'invalid'); assert.equal(result.errorCode, 'RESULT_ENVELOPE_INVALID');
  assert.equal(result.text, null); assert.equal(result.rawText, raw);
  assert.deepEqual(result.itemIds, fixture.native.itemIds);
  const accepted = acceptNativeResult(fixture.contract as MuxResultContract, result, fixture.provenance);
  assert.equal(accepted.state, 'invalid'); assert.equal(accepted.errorCode, 'RESULT_ENVELOPE_INVALID');
  assert.equal(Object.hasOwn(accepted, 'payload'), false); assert.equal(Object.hasOwn(accepted, 'payloadHash'), false);
});
