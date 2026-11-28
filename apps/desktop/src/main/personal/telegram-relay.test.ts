// Shared-mode Telegram adapter tests: owner commands (stop / approve / deny)
// route through the SAME runtime boundary; turns run detached so the poll
// loop stays live for those commands; approval prompts are pushed to the
// owner. The relay transport is faked at fetch — no secrets, no network.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import type { PersonalAgentRuntime } from './runtime.js';
import { TelegramRelayChannel } from './channels/telegram-relay.js';
import type { PersonalChannelConfig } from '../../personal/contracts.js';

const DEVICE = { deviceId: 'dev_fixture01', secret: 's'.repeat(48) };
const BINDING = 'bind_test';
const OWNER = 'owner-1';

function cfg(botId: string | null): PersonalChannelConfig {
  return {
    enabled: true,
    paired: null,
    botId,
    pairingCode: null,
    cursor: null,
    lastError: null,
    transport: 'shared',
    shared: { bindingId: BINDING, telegramUserId: OWNER, telegramName: null, telegramUsername: 'owner', botUsername: 'TheMuxBot', generation: 1, linkedAt: 'x' },
  };
}

/** Relay wire fake: serves `deliveries` once, then empty. Captures sends. */
function fakeRelay(deliveries: readonly Record<string, unknown>[]) {
  const sent: string[] = [];
  const acked: string[][] = [];
  let served = false;
  const fn = async (url: string | URL | Request, init?: { body?: string }): Promise<Response> => {
    const u = String(url);
    const body = init?.body !== undefined ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const ok = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ ok: true, ...extra }), { status: 200 });
    if (u.endsWith('/v1/device/register')) return ok();
    if (u.endsWith(`/v1/bindings/${BINDING}/state`)) return ok({ state: 'active' });
    if (u.endsWith(`/v1/bindings/${BINDING}/pending`)) {
      if (served) return ok({ deliveries: [], dropped: 0 });
      served = true;
      return ok({ deliveries: [...deliveries], dropped: 0 });
    }
    if (u.endsWith(`/v1/bindings/${BINDING}/ack`)) {
      acked.push((body.ids as string[]) ?? []);
      return ok();
    }
    if (u.endsWith(`/v1/bindings/${BINDING}/send`)) {
      sent.push(String(body.text ?? ''));
      return ok({ state: 'sent', messageId: sent.length });
    }
    if (u.endsWith(`/v1/bindings/${BINDING}/typing`)) return ok();
    return new Response(JSON.stringify({ ok: false, error: { code: 'not_found' } }), { status: 404 });
  };
  return { fn: fn as typeof fetch, sent, acked };
}

const delivery = (id: string, text: string, senderId = OWNER) => ({
  deliveryId: id,
  updateId: 1,
  messageId: Number(id.replace(/\D/g, '')) || 1,
  chatId: 'chat-1',
  senderId,
  text,
  at: new Date().toISOString(),
});

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'personal-tgr-'));
  const inner = new JsonStore<{ version: 1; data: PersonalData }>(join(dir, 'p.json'), { version: 1, data: PERSONAL_BLANK });
  let n = 0;
  const store = new PersonalStore(inner, { id: () => `pm${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function makeChannel(opts: {
  deliveries: Record<string, unknown>[];
  store: PersonalStore;
  runtime: Partial<PersonalAgentRuntime>;
}) {
  const relay = fakeRelay(opts.deliveries);
  const channel = new TelegramRelayChannel({
    store: opts.store,
    runtime: opts.runtime as PersonalAgentRuntime,
    cfg: () => cfg((opts.store as unknown as { _botId?: string | null })._botId ?? null),
    saveCfg: async () => undefined,
    setError: async () => undefined,
    relayUrl: () => 'https://relay.test',
    deviceProof: async () => DEVICE,
    fetchImpl: relay.fn,
    pollIntervalMs: 30,
  });
  return { channel, relay };
}

async function runOnce(channel: TelegramRelayChannel): Promise<void> {
  channel.start();
  await sleep(120); // register → state → pending → handleDelivery
  await channel.stop();
}

describe('telegram relay owner commands', () => {
  it('"stop" cancels the live turn via runtime.cancel and never queues a turn', async () => {
    const { store } = makeStore();
    const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    (store as unknown as { _botId: string })._botId = detail.bot.id;
    // Fabricate a running turn row so the stop path reports honestly.
    const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'work', clientRequestId: 'c1', source: 'chat' });
    await store.patchTurn(turn.id, (t) => { t.status = 'running'; });
    const calls: { cancel: number; run: number } = { cancel: 0, run: 0 };
    const { channel, relay } = await makeChannel({
      deliveries: [delivery('d1', '/stop')],
      store,
      runtime: {
        cancel: async () => { calls.cancel += 1; await store.patchTurn(turn.id, (t) => { t.status = 'cancelled'; }); },
        run: async () => { calls.run += 1; },
        liveTurnId: () => turn.id,
      },
    });
    await runOnce(channel);
    assert.equal(calls.cancel, 1, 'stop reached runtime.cancel');
    assert.equal(calls.run, 0, 'stop never became a turn');
    assert.ok(relay.sent.some((t) => /Stopped\./.test(t)), `expected Stopped., got ${JSON.stringify(relay.sent)}`);
    assert.ok(relay.acked.flat().includes('d1'), 'stop delivery acked');
  });

  it('"deny" resolves the live pending approval via runtime.decide (same boundary as the card)', async () => {
    const { store } = makeStore();
    const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    (store as unknown as { _botId: string })._botId = detail.bot.id;
    const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'write file', clientRequestId: 'c2', source: 'chat' });
    await store.patchTurn(turn.id, (t) => {
      t.status = 'waiting-approval';
      t.pendingApproval = { approvalId: 'ap1', title: 'Write src/x.ts', detail: 'd', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }], at: 'x' };
    });
    const decided: { approvalId: string; choice: string }[] = [];
    const { channel, relay } = await makeChannel({
      deliveries: [delivery('d2', 'deny')],
      store,
      runtime: {
        liveTurnId: () => turn.id,
        decide: async (_b: string, approvalId: string, choice: string) => { decided.push({ approvalId, choice }); },
        cancel: async () => undefined,
        run: async () => undefined,
      },
    });
    await runOnce(channel);
    assert.deepEqual(decided, [{ approvalId: 'ap1', choice: 'deny' }]);
    assert.ok(relay.sent.some((t) => /Denied\./.test(t)));
    assert.ok(relay.acked.flat().includes('d2'));
  });

  it('a decide reply with nothing pending says so honestly', async () => {
    const { store } = makeStore();
    const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    (store as unknown as { _botId: string })._botId = detail.bot.id;
    const { channel, relay } = await makeChannel({
      deliveries: [delivery('d3', 'yes')],
      store,
      runtime: { liveTurnId: () => null, decide: async () => undefined, cancel: async () => undefined, run: async () => undefined },
    });
    await runOnce(channel);
    assert.ok(relay.sent.some((t) => /No pending approval/.test(t)), `got ${JSON.stringify(relay.sent)}`);
  });

  it('a waiting-approval turn pushes the prompt and the detached run still delivers', async () => {
    const { store } = makeStore();
    const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    (store as unknown as { _botId: string })._botId = detail.bot.id;
    const { channel, relay } = await makeChannel({
      deliveries: [delivery('d4', 'summarize the repo')],
      store,
      runtime: {
        liveTurnId: () => null,
        decide: async () => undefined,
        cancel: async () => undefined,
        run: async (turnId: string) => {
          // Simulate the engine parking on an approval mid-run.
          await store.patchTurn(turnId, (t) => {
            t.status = 'waiting-approval';
            t.pendingApproval = { approvalId: 'ap9', title: 'Write src/a.ts', detail: 'd', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }], at: 'x' };
          });
          await sleep(1600); // let the 1.5s approval watcher fire once
          await store.appendAssistant(detail.bot.id, 'Done after approval', turnId, null, null);
          await store.patchTurn(turnId, (t) => { t.status = 'completed'; t.pendingApproval = null; });
        },
      },
    });
    channel.start();
    await sleep(3000);
    await channel.stop();
    assert.ok(relay.sent.some((t) => /needs your approval/.test(t) && /Write src\/a\.ts/.test(t)), `prompt pushed: ${JSON.stringify(relay.sent)}`);
    assert.ok(relay.sent.some((t) => t === 'Done after approval'), 'settled result still delivered from the detached run');
  });

  it('extended stop forms cancel ("stop this task", "cancel the research", "وقف المهمة", "خلاص وقف")', async () => {
    for (const text of ['stop this task', 'cancel the research', 'وقف المهمة', 'خلاص وقف']) {
      const { store } = makeStore();
      const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      (store as unknown as { _botId: string })._botId = detail.bot.id;
      const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'work', clientRequestId: 'c1', source: 'chat' });
      await store.patchTurn(turn.id, (t) => { t.status = 'running'; });
      const calls = { cancel: 0 };
      const { channel, relay } = await makeChannel({
        deliveries: [delivery('d1', text)],
        store,
        runtime: { cancel: async () => { calls.cancel += 1; }, run: async () => undefined, liveTurnId: () => turn.id },
      });
      await runOnce(channel);
      assert.equal(calls.cancel, 1, `"${text}" must reach runtime.cancel`);
      assert.ok(relay.acked.flat().includes('d1'));
    }
  });

  it('non-command wording never cancels — quoted text, questions, other objects', async () => {
    for (const text of ['stop the presses', 'كيف أوقف مهمة؟', 'how do I stop a task', 'please stop sending me these emails about the merger', 'cannot stop thinking']) {
      const { store } = makeStore();
      const { detail } = await store.createBot({ requestId: 'r1', name: 'Nova', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
      (store as unknown as { _botId: string })._botId = detail.bot.id;
      const { turn } = await store.beginTurn({ botId: detail.bot.id, text: 'work', clientRequestId: 'c1', source: 'chat' });
      await store.patchTurn(turn.id, (t) => { t.status = 'running'; });
      const calls = { cancel: 0 };
      const { channel, relay } = await makeChannel({
        deliveries: [delivery('d1', text)],
        store,
        runtime: {
          cancel: async () => { calls.cancel += 1; },
          run: async () => undefined,
          liveTurnId: () => turn.id,
        },
      });
      await runOnce(channel);
      assert.equal(calls.cancel, 0, `"${text}" must NOT cancel`);
      const conv = await store.detail(detail.bot.id);
      assert.equal(conv.turns.length, 1, `"${text}" hits the busy gate — stays pending, no parallel turn`);
      assert.ok(relay.sent.some((t) => /busy/i.test(t)), `"${text}" gets the honest busy notice`);
      assert.equal(relay.acked.flat().includes('d1'), false, `"${text}" is not acked — retried on the next poll`);
    }
  });
});
