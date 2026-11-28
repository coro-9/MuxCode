import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { PersonalAgentRuntime } from './runtime.js';

// Synthetic interpretation adapter, deliberately not evidence of NL quality.
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'mux-mail-runtime-'));
  const facts: any = { providerId: 'codex', providerLabel: 'OpenAI', connectionId: 'c1', generation: 1, accountId: 'p1', accountLabel: 'Synthetic', plan: 'pro', accessState: 'available', provenance: 'subscription', reason: null, models: [{ modelId: 'test-model', displayName: 'Test' }] };
  const store = new PersonalStore(new JsonStore<{ version: 1; data: PersonalData }>(join(dir, 'personal.json'), { version: 1, data: structuredClone(PERSONAL_BLANK) }), { providerFacts: async () => facts });
  const bot = (await store.createBot({ requestId: 'create', name: 'Synthetic', color: 'azure', engine: { kind: 'provider', providerId: 'codex', modelId: 'test-model' }, permissionPolicy: 'ask', connectorIds: ['gmail'] })).detail.bot;
  const sends: string[] = [], creates: any[][] = [], mail: string[] = [], runIds = new Set<string>();
  let reply = 'A normal response.', beforeRead = async () => {}, generation = 1;
  const providers: any = {
    subscribe: () => () => {}, adapter: () => ({ connection: () => ({ state: 'connected', authentication: 'signed-in', accountId: 'p1', accessState: 'available', connectionId: 'c1' }) }),
    create: async (...args: any[]) => { creates.push(args); return { sessionId: `s${creates.length}`, runtimeSessionId: `n${creates.length}`, providerId: 'codex', modelId: 'test-model', connectionId: 'c1', accountId: 'p1', projectPath: dir }; },
    markInternal: () => {}, binding: () => ({}), setApproval: async (_: string, mode: string) => ({ effectiveMode: mode }),
    send: async (_: string, input: { text: string }, runId: string) => { assert.ok(!runIds.has(runId), 'ProviderManager forbids run ID reuse across interpretation and summary'); runIds.add(runId); sends.push(input.text); return { text: input.text.startsWith('Summarize the host') ? 'Verified synthetic result.' : reply, stopped: false }; },
    context: async () => null, release: async () => {}, cancel: async () => {},
  };
  const runtime = new PersonalAgentRuntime({ store, providers, local: null, localReady: async () => ({ ok: false, reason: 'unused' }), projectPathFor: async () => dir, sandboxRoot: dir, emit: e => { if (e.type === "approval" && e.approval.approvalId.startsWith("host-capability:")) queueMicrotask(() => void runtime.decide(e.botId, e.approval.approvalId, "approve")); }, capabilities: {
    mail: { status: async () => ({ connected: true, account: 'owner@example.test', generation }), search: async (provider, query, _limit, _hints, check) => { await check?.(); await beforeRead(); await check?.(); mail.push(query); return { provider, query, account: 'owner@example.test', connectionId: `host:gmail:${generation}`, messages: [], truncated: false }; } }, web: null, files: null, webEnabled: () => false,
  } });
  let n = 0;
  return { store, bot, sends, creates, mail, setReply: (text: string) => { reply = text; }, beforeRead: (fn: () => Promise<void>) => { beforeRead = fn; }, changeIdentity: () => { generation++; },
    run: async (text: string) => { const { turn } = await store.beginTurn({ botId: bot.id, text, clientRequestId: `r${++n}`, source: 'chat' }); await runtime.run(turn.id); return store.turn(turn.id)!; }, cleanup: async () => { runtime.dispose(); await rm(dir, { recursive: true, force: true }); } };
}
const proposal = (q: string) => `<muxcode-mail-task>${JSON.stringify({ provider: 'gmail', query: q, account: 'owner@example.test', operation: 'search' })}</muxcode-mail-task>`;
test('host file notices do not enter automatic provider or mail context', async () => {
  const f = await fixture();
  try {
    const d = await f.store.createWatchTask(f.bot.id, 'Track fixture', {grantId:'grant1',path:'C:/synthetic/fixture.txt',displayName:'PRIVATE-NOTICE-MARKER.txt',parentPath:'C:/synthetic',parentIdentity:'1:2',fingerprint:'before',size:10,modifiedAt:'2026-10-09T00:00:00.000Z',state:'watching',error:null,observedAt:'2026-10-09T00:00:00.000Z'});
    await f.store.observeWatch(f.bot.id,d.tasks[0]!.id,'grant1',{fingerprint:'after',size:20,modifiedAt:'2026-10-09T00:01:00.000Z'});
    await f.run('Discuss mountains.');
    assert.ok(f.sends.length > 0);
    for (const text of f.sends) assert.doesNotMatch(text,/PRIVATE-NOTICE-MARKER/);
    assert.equal(f.mail.length,0);
  } finally {await f.cleanup();}
});
test('accepted query/account survive recap budget and repeat only through a new interpreted request', async () => {
  const f = await fixture();
  try {
    const q = 'subject:"سداد اشتراك" -label:trash ' + 'word '.repeat(110);
    f.setReply(proposal(q));
    const first = await f.run('ابحث في بريدي عن الطلب الذي حددته');
    assert.equal(first.status, 'completed'); assert.equal(first.mailTask?.query, q); assert.equal(first.mailTask?.verifiedAccount, 'owner@example.test');
    await f.run('ابحث مرة ثانية وتأكد');
    const prompt = f.sends.filter(x => x.startsWith('Mail execution protocol')).at(-1)!;
    assert.ok(prompt.includes(JSON.stringify(q))); assert.deepEqual(f.mail, [q, q]);
    assert.ok(f.creates.every(c => c[4]?.toolSurface?.personalNativePolicy === true));
    f.setReply('Let us discuss mountains.');
    await f.run('Now discuss mountains.'); await f.run('again');
    assert.equal(f.mail.length, 2); assert.doesNotMatch(f.sends.at(-1)!, /Recent accepted task/);
  } finally { await f.cleanup(); }
});
test('mail grant revoked during execution prevents IO/delivery and marks failure', async () => {
  const f = await fixture();
  try {
    f.beforeRead(async () => { await f.store.updateBot({ botId: f.bot.id, connectorIds: [] }); });
    const turn = await f.run('gmail search account=owner@example.test q=subject:receipt');
    assert.equal(turn.status, 'failed'); assert.equal(f.mail.length, 0);
    assert.equal(turn.mailTask?.resultState, 'failed'); assert.equal(turn.toolReceipts.at(-1)?.state, 'failed');
  } finally { await f.cleanup(); }
});
test('credential-generation drift recreates session and withholds old mail result from recap', async () => {
  const f = await fixture();
  try {
    await f.run('gmail search account=owner@example.test q=subject:private');
    f.changeIdentity(); await f.run('Explain the previous answer');
    assert.doesNotMatch(f.sends.at(-1)!, /Verified synthetic result/);
    assert.ok(f.creates.length >= 2);
  } finally { await f.cleanup(); }
});
