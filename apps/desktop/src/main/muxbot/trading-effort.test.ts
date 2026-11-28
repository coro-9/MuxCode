import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MuxBotStore, MUXBOT_BLANK } from './store.js';
import { BotInvoker } from './invoker.js';
import { catalogFingerprint } from './catalog.js';
import type { ReasoningCapability } from '@muse-code-desktop/shared-contracts';

const cap: ReasoningCapability = { status: 'supported', kind: 'effort', options: [{ nativeValue: 'low', label: 'Low' }, { nativeValue: 'max', label: 'Max' }], defaultNativeValue: 'low', appliesTo: 'nextTurn', source: 'liveCatalog', runtimeVersion: 'fixture', reset: 'perTurnOmission' };
const model = (modelId: string, connectionId: string) => ({ modelId, displayName: modelId, connectionId, accountId: 'account', isDefault: false, reasoning: cap });
function storeFixture() {
  let data = { version: 1, data: structuredClone(MUXBOT_BLANK) };
  const persistence: any = { load: async () => ({ data: structuredClone(data), recovered: false }), save: async (v: typeof data) => { data = structuredClone(v); } };
  const deps: any = { tradingCatalog: async () => ({ providers: [
    { providerId: 'codex', auth: { provenance: 'subscription' }, models: [model('gpt-6-astra', 'codex'), model('gpt-6-luna', 'codex')] },
    { providerId: 'muse', auth: { provenance: 'subscription' }, models: [model('muse-spark-1.3', 'muse')] },
  ] }) };
  return { store: new MuxBotStore(persistence, deps), restart: () => new MuxBotStore(persistence, deps) };
}
test('Trading topology keeps six distinct seats and highest catalog effort across restart', async () => {
  const f = storeFixture(), d = await f.store.createProject({ requestId: 'fixture', templateId: 'trading', name: 'Lab' });
  // Office Operating Layer law: exactly THREE offices — the control plane
  // holds Astra + Jev ONLY, no domain workers in Management.
  assert.equal(d.offices.length, 3);
  assert.equal(d.bots.length, 6);
  const mgmt = d.offices.find(o => o.type === 'management')!;
  const research = d.offices.find(o => o.type === 'work' && o.name === 'Research & Risk')!;
  const quant = d.offices.find(o => o.type === 'work' && o.name === 'Quant & Execution')!;
  assert.ok(mgmt && research && quant, 'management + Research & Risk + Quant & Execution');
  const seats = (officeId: string) => d.bots.filter(b => b.officeId === officeId);
  assert.deepEqual(seats(mgmt.id).map(b => b.tradingRole ?? b.slotKey).sort(), ['coordinator', 'manager']);
  assert.deepEqual(seats(research.id).map(b => b.tradingRole).sort(), ['research', 'risk']);
  assert.deepEqual(seats(quant.id).map(b => b.tradingRole).sort(), ['execution', 'quant']);
  assert.ok(seats(research.id).every(b => b.providerId === 'muse'), 'Research & Risk = 2× Muse');
  assert.ok(seats(quant.id).every(b => b.providerId === 'codex' && /luna/i.test(b.modelId ?? b.name)), 'Quant & Execution = 2× Luna');
  assert.deepEqual(d.bots.filter(b => b.tradingRole).map(b => b.tradingRole).sort(), ['execution', 'manager', 'quant', 'research', 'risk']);
  assert.notEqual(d.bots.find(b => b.tradingRole === 'research')!.id, d.bots.find(b => b.tradingRole === 'risk')!.id);
  assert.ok(d.bots.filter(b => b.tradingRole).every(b => b.reasoning?.mode === 'native' && b.reasoning.nativeValue === 'max'));
  const persisted = await f.restart().projectDetail(d.project.id);
  assert.deepEqual(persisted.bots.map(b => b.reasoning), d.bots.map(b => b.reasoning));
});
test('generic bot effort edit persists without changing provider, model, or seat', async () => {
  const f = storeFixture(), d = await f.store.createProject({ requestId: 'fixture', templateId: 'trading', name: 'Lab' }), b = d.bots.find(b => b.tradingRole === 'quant')!;
  await f.store.updateBot({ projectId: d.project.id, botId: b.id, revision: b.revision, reasoning: { mode: 'native', nativeValue: 'low' } });
  const saved = (await f.restart().projectDetail(d.project.id)).bots.find(bot => bot.id === b.id)!;
  assert.deepEqual(saved.reasoning, { mode: 'native', nativeValue: 'low' });
  assert.deepEqual([saved.providerId, saved.modelId, saved.officeId, saved.slotKey], [b.providerId, b.modelId, b.officeId, b.slotKey]);
});
test('capability-only catalog changes invalidate the renderer catalog fingerprint', () => {
  const a: any = { providers: [{ auth: {}, models: [model('m', 'c')] }], workspaces: [], local: {}, jev: {} };
  const b = structuredClone(a); b.providers[0].models[0].reasoning.options.pop(); assert.notEqual(catalogFingerprint(a), catalogFingerprint(b));
});
test('generic provider invocation transmits exact selected effort; unsupported selection cannot preflight', async () => {
  const sent: unknown[] = [];
  const providers: any = {
    adapter: () => ({ connection: () => ({ state: 'connected', authentication: 'signed-in', accountId: 'account', connectionId: 'codex' }), models: async () => [model('gpt-6-luna', 'codex')] }),
    create: async () => ({ modelId: 'gpt-6-luna', sessionId: 'owned', providerId: 'codex', runtimeSessionId: 'runtime' }),
    release: async () => {}, markInternal: () => {}, subscribe: () => () => {}, setApproval: async () => ({ effectiveMode: 'ask' }), binding: () => ({}),
    send: async (_id: string, input: unknown) => { sent.push(input); return { text: 'Fixture completed', stopped: false }; }, context: async () => null,
  };
  const invoker = new BotInvoker({ providers, local: null });
  const bot: any = { engineKind: 'provider', providerId: 'codex', connectionId: 'codex', accountId: 'account', modelId: 'gpt-6-luna', permissionPolicy: 'ask', reasoning: { mode: 'native', nativeValue: 'max' } };
  await invoker.preflight(bot);
  await invoker.invoke({ bot, invocationId: 'fixture', prompt: 'Public fixture', workspacePath: 'D:/fixture', registryProjectId: 'fixture', scopeDir: null, signal: new AbortController().signal, hooks: { onDelta() {}, onTool() {}, onApproval() {}, onApprovalResolved() {}, onLimitation() {} } });
  assert.deepEqual((sent[0] as any).reasoning, bot.reasoning);
  bot.reasoning = { mode: 'native', nativeValue: 'invented' }; await assert.rejects(invoker.preflight(bot), /no longer supported/); assert.equal(sent.length, 1);
});
