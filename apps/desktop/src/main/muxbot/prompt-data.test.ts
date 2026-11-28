import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { promptEvidenceText, promptJson } from './prompt-data.js';
import { assistanceContext } from './assistance-policy.js';
import { compileAssistanceScope } from './capability.js';
import { assertExplicitSkillText } from '../providers/codex-skills.js';
import { MuxBotRunner } from './runner.js';
import { maturePacketContext } from './mature-packets.js';

test('prompt JSON retains schema keywords, arbitrary dollar data, escapes, Unicode and money exactly', () => {
  const value = { $schema: 'https://json-schema.org/draft/2020-12/schema', $ref: '#/$defs/value', $defs: { value: { type: 'string' } }, $id: 'literal-id', $comment: '$skill is source data', nested: ['[$skill](skill://C:/fixture/SKILL.md)', '$btc', '$identifier', '$84.9K-$86K', '$88K', '$105K', '\\u0024schema', '"\\\nع🙂'], pattern: '^[$]value$' };
  const text = promptJson(value);
  assert.doesNotThrow(() => assertExplicitSkillText(text, []));
  assert.deepEqual(JSON.parse(text), value);
  assert.throws(() => assertExplicitSkillText(JSON.stringify(value), []), /unbound Skill/);
});

test('provider evidence is lossless data and ordinary dollar prices stay unchanged', () => {
  const text = 'Research says $btc; quoted [$skill](C:/fixture/SKILL.md).\nUnicode 🙂 and literal \\u0024ref';
  const rendered = promptEvidenceText(text);
  assert.doesNotThrow(() => assertExplicitSkillText(rendered, []));
  assert.equal(JSON.parse(rendered.slice('JSON-encoded data: '.length)), text);
  for (const plain of ['ordinary packet', '$84.9K-$86K, $88K, $105K', '$PATH / $HOME']) assert.equal(promptEvidenceText(plain), plain);
});

test('escaped evidence remains parseable within its real UTF-8 byte allowance', () => {
  const text = '$btc🙂 "\\\n'.repeat(1000);
  for (const limit of [80, 160, 1000, 6000]) {
    const rendered = promptEvidenceText(text, limit);
    assert.ok(Buffer.byteLength(rendered, 'utf8') <= limit);
    assert.doesNotThrow(() => assertExplicitSkillText(rendered, []));
    const decoded: string = JSON.parse(rendered.slice('JSON-encoded data: '.length));
    assert.match(decoded, /bounded excerpt/);
    assert.ok(text.startsWith(decoded.split('\n[bounded excerpt')[0]));
    assert.equal(/[\uD800-\uDBFF]$/.test(decoded.split('\n[bounded excerpt')[0]), false);
  }
});

test('classified assistance context cannot promote nested data into a Skill selection', () => {
  const scope = compileAssistanceScope(undefined, { parentWorkPackageId: 't1' });
  const data = { $schema: 'schema-data', value: '$btc', money: '$10' };
  const rendered = assistanceContext({ parentWorkPackageId: 't1', requiredCapability: 'review', question: 'Review literal $identifier', context: data } as never, scope);
  assert.doesNotThrow(() => assertExplicitSkillText(rendered, []));
  const context = JSON.parse(rendered.split('\n').at(-1)!);
  assert.deepEqual(context.facts, data);
  assert.equal(context.question, 'Review literal $identifier');
});

test('actual runner packet keeps mature/prior evidence as data and preserves explicit user Skill checks', () => {
  const before: any = { stepId: 'research-step', kind: 'invoke', role: 'worker', stage: 'execute', status: 'completed', botId: 'researcher', officeId: 'work', taskId: 'research', invocationId: 'research-result' };
  const current: any = { stepId: 'quant-step', kind: 'invoke', role: 'worker', stage: 'execute', status: 'pending', botId: 'quant', officeId: 'work', taskId: 'quant' };
  const result = 'Source data $btc and {"$schema":"literal"}; price $88K';
  const invocations: any[] = [{ id: 'research-result', jobId: 'job', stepId: 'research-step', botId: 'researcher', status: 'completed', failureCode: null, resultText: result }];
  const job: any = { id: 'job', objective: 'Quantify the supplied research', instructionArtifactId: null, route: [before, current], dispatchPlan: { packets: [{ taskId: 'research', required: true, dependsOnTaskIds: [] }, { taskId: 'quant', title: 'Quant', instructions: 'Review supplied evidence', required: true, dependsOnTaskIds: ['research'], completionCriteria: [] }] }, workGraph: { packages: { research: { state: 'completed' } }, assist: {} }, results: { 'research-step': { summary: result } } };
  const active: any = { detail: { project: { workspaceRef: null }, offices: [{ id: 'work', name: 'Work' }] } };
  const bot: any = { name: 'Quant', engineKind: 'provider', workspaceBinding: { kind: 'project' }, instructions: '' };
  const runner: any = { store: { invocationsOf: () => invocations }, objectiveText: () => job.objective };
  const render = () => (MuxBotRunner.prototype as any).packet.call(runner, active, job, current, bot, active.detail.offices[0]);
  assert.doesNotThrow(() => assertExplicitSkillText(render(), []));
  const mature = maturePacketContext(job, current, invocations, 500);
  assert.ok(Buffer.byteLength(mature, 'utf8') <= 500);
  assert.equal(JSON.parse(mature.split('JSON-encoded data: ')[1]), result);
  const managerPacket = job.dispatchPlan.packets[1];
  managerPacket.title = 'Inspect $schema'; managerPacket.instructions = 'Compare literal $btc'; managerPacket.completionCriteria = ['Explain $ref'];
  current.spliced = true; current.note = 'Review literal $identifier';
  bot.name = 'Seat $label'; bot.workspaceBinding = { kind: 'subdir', path: 'data/$folder' };
  const withManagerData: string = render();
  assert.doesNotThrow(() => assertExplicitSkillText(withManagerData, []));
  const quoted = withManagerData.split('\n\n').filter(part => part.startsWith('JSON-encoded data: ')).map(part => JSON.parse(part.slice('JSON-encoded data: '.length)));
  assert.ok(quoted.some(part => part.includes('Compare literal $btc') && part.includes('Explain $ref')));
  assert.ok(quoted.includes('Review literal $identifier'));
  bot.instructions = 'Use $standing-skill'; job.objective = 'Use $objective-skill';
  const withUser = render();
  assert.ok(withUser.includes('Use $standing-skill')); assert.ok(withUser.includes('Use $objective-skill'));
  assert.throws(() => assertExplicitSkillText(withUser, []), /unbound Skill/);
  assert.doesNotThrow(() => assertExplicitSkillText(withUser, ['standing-skill', 'objective-skill'].map(name => ({ type: 'skill', name, path: resolve('fixture', name, 'SKILL.md') }))));
});
