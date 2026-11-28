// SEC-001 focused synthetic leg — remote-ingress revocation/quiescence.
// Drives the REAL production path: PersonalStore + PersonalChannels +
// TelegramChannel poll loop + ownership/epoch fencing. The Bot API is a
// scripted synthetic fetch (no socket, no credential, no provider) and the
// runtime is a controllable faithful double that honours cancellation
// semantics — an async prelude before live registration and no completing a
// cancelled turn. This proves the LOCAL side of remote quiescence only:
// revocation admission, exact-turn cancellation, fencing of late results,
// honest delivery states, and legitimate continuation. It does NOT certify
// post-dispatch authenticated remote quiescence at a live provider/transport
// — that leg stays NOT_RUN pending explicit owner-authorized live testing.
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import type { PersonalAgentRuntime } from './runtime.js';
import { PersonalChannels } from './channels/runner.js';
import { createMemoryVault } from '../plugins/vault.js';
import { PersonalValidationError } from '../../personal/contracts.js';

type Alias = 'A' | 'B';
const TOKEN: Record<Alias, string> = {
  A: '710001:synthetic_A_token_not_real_000000000000',
  B: '710002:synthetic_B_token_not_real_000000000000',
};
const BOT_ID: Record<Alias, number> = { A: 710001, B: 710002 };
const USER = 810001;
const OTHER = 810002;
const STRANGER = 810003;
type Update = { update_id: number; message: Record<string, unknown> };
const pause = (ms = 8) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean | Promise<boolean>, label: string, timeout = 6500): Promise<void> {
  const end = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() >= end) throw new Error(`Fixture deadline: ${label}`);
    await pause();
  }
}
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function abortablePause(signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, 8);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('SYNTHETIC_ABORT')); };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

function botApi() {
  const sent: { bot: Alias; chatId: string; text: string }[] = [];
  const state = Object.fromEntries((['A', 'B'] as const).map((alias) => [alias, {
    updates: [] as Update[], next: 1, polls: 0,
    holdSend: null as null | { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<number>> },
  }])) as Record<Alias, {
    updates: Update[]; next: number; polls: number;
    holdSend: null | { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<number>> };
  }>;
  const json = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, 'https://api.telegram.org', 'all transport stays on the official Bot API origin');
    const path = url.pathname.split('/');
    const token = decodeURIComponent(path[1] ?? '').replace(/^bot/, '');
    const alias = (Object.keys(TOKEN) as Alias[]).find((key) => TOKEN[key] === token);
    assert.ok(alias, 'only explicitly synthetic credentials may enter this fixture');
    const method = path[2] ?? '';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    const s = state[alias];
    if (method === 'getMe') return json({ id: BOT_ID[alias], is_bot: true, username: `fixture_${alias}_bot` });
    if (method === 'getWebhookInfo') return json({ url: '' });
    if (method === 'getUpdates') {
      s.polls += 1;
      await abortablePause(init?.signal);
      return json(s.updates.filter((u) => u.update_id >= Number(body.offset ?? 0)).splice(0, 20));
    }
    if (method === 'sendMessage') {
      if (s.holdSend) {
        const hold = s.holdSend;
        s.holdSend = null;
        hold.entered.resolve();
        const mid = await hold.release.promise;
        // The response completing after a local revoke must be fenced by the
        // adapter's own current() checks; the fixture faithfully reports it.
        sent.push({ bot: alias, chatId: String(body.chat_id), text: String(body.text ?? '') });
        return json({ message_id: mid });
      }
      sent.push({ bot: alias, chatId: String(body.chat_id), text: String(body.text ?? '') });
      return json({ message_id: sent.length });
    }
    throw new Error(`Unexpected synthetic API method: ${method}`);
  }) as typeof fetch;
  function update(alias: Alias, text: string, opts: { sender?: number; chat?: number; id?: number; date?: number } = {}): Update {
    const s = state[alias];
    return {
      update_id: opts.id ?? s.next++,
      message: { message_id: (opts.id ?? s.next) + 100, date: opts.date ?? Math.floor(Date.now() / 1000),
        chat: { id: opts.chat ?? opts.sender ?? USER, type: 'private' },
        from: { id: opts.sender ?? USER, is_bot: false, first_name: 'Synthetic' }, text },
    };
  }
  return {
    sent, state, fetchImpl, update,
    push(alias: Alias, text: string, opts: Parameters<typeof update>[2] = {}) {
      const u = update(alias, text, opts); state[alias].updates.push(u); return u;
    },
    pushBatch(alias: Alias, rows: { text: string; sender?: number }[]) {
      return rows.map((r) => { const u = update(alias, r.text, { sender: r.sender }); state[alias].updates.push(u); return u; });
    },
    holdNextSend(alias: Alias) {
      const hold = { entered: deferred<void>(), release: deferred<number>() };
      state[alias].holdSend = hold;
      return hold;
    },
  };
}

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'sec001-tg-quiescence-'));
  const file = join(dir, 'personal-muxbot.json');
  const inner = new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: structuredClone(PERSONAL_BLANK) });
  const store = new PersonalStore(inner);
  await store.snapshot();
  const { detail } = await store.createBot({ requestId: 'synthetic-sec001-bot', name: 'Synthetic SEC', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
  const botId = detail.bot.id;
  const api = botApi();
  const vault = createMemoryVault();
  const opened: string[] = [];
  const runs: string[] = [];
  const cancelled: { botId: string; turnId: string | undefined }[] = [];
  const live = new Map<string, string>();
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const heldPrompts = new Set<string>();
  const pendingRuns = new Set<Promise<void>>();
  // Faithful controllable runtime: registration happens one microtask after
  // dispatch (like the real runtime's async prelude), and a cancelled turn is
  // never resurrected or completed.
  const runtime = {
    liveTurnId: (id: string) => live.get(id) ?? null,
    run: (turnId: string) => {
      const work = (async () => {
        await new Promise<void>((r) => setTimeout(r, 15)); // async prelude — a queued /stop can land first
        const turn = store.turn(turnId);
        assert.ok(turn, 'runtime dispatch receives a real admitted turn');
        if (turn.status === 'cancelled') return; // cancelled before dispatch: never runs
        runs.push(turnId);
        live.set(turn.botId, turn.id);
        await store.patchTurn(turnId, (row) => { row.status = 'running'; });
        const text = store.message(turn.botId, turn.userMessageId)?.text ?? '';
        if (heldPrompts.has(text)) {
          const gate = deferred<void>(); gates.set(turnId, gate); await gate.promise;
        }
        if (store.turn(turnId)?.status === 'cancelled') return; // real runtime never finishes cancelled work
        await store.appendAssistant(turn.botId, `Synthetic reply: ${text}`, turnId, null, null);
        await store.patchTurn(turnId, (row) => { row.status = 'completed'; row.finishedAt = new Date().toISOString(); });
        if (live.get(turn.botId) === turnId) live.delete(turn.botId);
      })();
      pendingRuns.add(work);
      void work.then(() => pendingRuns.delete(work), () => pendingRuns.delete(work));
      return work;
    },
    cancel: async (id: string, exactTurnId?: string) => {
      cancelled.push({ botId: id, turnId: exactTurnId });
      const turnId = exactTurnId ?? live.get(id);
      if (!turnId) return;
      const row = store.turn(turnId);
      if (!row || ['cancelled', 'completed', 'failed'].includes(row.status)) return;
      await store.patchTurn(turnId, (r) => { r.status = 'cancelled'; r.finishedAt = new Date().toISOString(); r.pendingApproval = null; });
      if (live.get(id) === turnId) live.delete(id);
    },
    decide: async () => { throw new Error('synthetic: remote approvals are out of scope for this suite'); },
  } as unknown as PersonalAgentRuntime;
  const channels = new PersonalChannels({ store, runtime, vault, fetchImpl: api.fetchImpl,
    relayUrl: () => null, relayPollIntervalMs: 5, openExternal: async (url) => { opened.push(url); } });
  t.after(async () => {
    for (const gate of gates.values()) gate.resolve();
    await channels.dispose();
    await Promise.allSettled([...pendingRuns]);
    for (const alias of ['A', 'B'] as const) api.state[alias].holdSend?.release.resolve(0);
  });
  const config = () => store.config().channels.telegram;
  async function challenge() {
    await channels.mintDeepLink();
    const payload = new URL(opened.at(-1)!).searchParams.get('start');
    assert.ok(payload && payload.length >= 24, 'pairing challenge has substantial unpredictable material');
    return payload;
  }
  async function pair(alias: Alias, sender = USER) {
    await channels.setTelegramToken(TOKEN[alias]);
    await channels.bindBot('telegram', botId);
    const payload = await challenge();
    const offered = api.push(alias, `/start ${payload}`, { sender });
    await until(() => config().pendingPair != null, 'owner offer pending');
    await consumed(offered);
    await channels.pairConfirm('telegram');
    await until(() => Math.floor(Date.now() / 1000) > (config().local?.pairedAfter ?? 0), 'post-pair timestamp');
    await until(() => channels.telegram.isRunning(), 'paired consumer running');
    assert.equal(config().paired?.id, `${sender}:${sender}`);
  }
  async function consumed(u: Update) {
    await until(() => Number(config().cursor) > u.update_id || !!config().local?.seen[String(u.update_id)], 'durable update receipt');
  }
  return { store, channels, botId, vault, api, opened, runs, cancelled, gates, heldPrompts, config, pair, consumed };
}

const replies = (f: Awaited<ReturnType<typeof fixture>>) => f.api.sent.filter((m) => m.text.startsWith('Synthetic reply:'));

describe('SEC-001 remote-ingress quiescence — synthetic production-path leg', { concurrency: false }, () => {

  it('RQ1 in-flight remote /stop cancels the exact turn; the late result is never delivered', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held owner work');
    const u = f.api.push('A', 'held owner work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'turn held in runtime');
    const turnId = f.runs[0]!;
    f.api.push('A', '/stop');
    await until(() => f.api.sent.some((m) => m.text === 'Stop requested.'), 'stop acknowledgement sent');
    assert.deepEqual(f.cancelled, [{ botId: f.botId, turnId }], 'exactly the admitted in-flight turn is cancelled');
    f.gates.get(turnId)!.resolve();
    await f.consumed(u);
    await until(() => ['cancelled', 'completed'].includes(f.store.turn(turnId)?.status ?? ''), 'turn settles');
    await pause(60);
    assert.equal(replies(f).length, 0, 'a stopped task never produces remote output');
    // Legitimate continuation: a NEW owner task still runs and replies.
    f.api.push('A', 'after stop');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: after stop'), 'new task still works');
  });

  it('RQ2 text and /stop in the same poll batch: the queued task is cancelled before it runs', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('queued work');
    f.api.pushBatch('A', [{ text: 'queued work' }, { text: '/stop' }]);
    await until(() => f.api.sent.some((m) => m.text === 'Stop requested.'), 'stop acknowledgement sent');
    assert.equal(f.cancelled.length, 1, 'the single admitted turn is cancelled');
    const turnId = f.cancelled[0]!.turnId!;
    assert.equal(f.runs.length, 0, 'a task stopped in the queued window never starts running');
    f.gates.get(turnId)?.resolve();
    await pause(60);
    assert.equal(replies(f).length, 0, 'no late output escapes');
  });

  it('RQ3 disconnect during in-flight work revokes the session and fences the late result', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held pre-revoke work');
    const u = f.api.push('A', 'held pre-revoke work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'turn held in runtime');
    const turnId = f.runs[0]!;
    assert.equal(f.cancelled.length, 0, 'nothing has been cancelled before the owner revokes');
    const disconnecting = f.channels.disconnect('telegram');
    // F-001: disconnect() -> TelegramChannel.stop() -> cancelOwned() must issue the exact-turn runtime
    // cancel synchronously, before yielding. The poll-loop teardown (.finally -> cancelOwned(s)) is a
    // later, redundant issuer and cannot satisfy this check; later records may repeat the same pair, so
    // only this synchronous point is asserted exactly.
    assert.deepEqual(f.cancelled, [{ botId: f.botId, turnId }], 'disconnect itself cancels the exact owned in-flight turn');
    await disconnecting;
    assert.ok(f.cancelled.every((c) => c.botId === f.botId && c.turnId === turnId), 'every disconnect-time cancel targets only this bot\'s owned turn');
    assert.equal(f.store.turn(turnId)?.status, 'cancelled', 'the in-flight turn is stopped in the store, not merely muted');
    assert.equal(f.config().enabled, false, 'revocation disables the channel');
    assert.equal(f.config().paired, null, 'owner binding revoked');
    assert.equal(f.config().local, null, 'local-bot session state revoked');
    f.gates.get(turnId)!.resolve();
    await f.consumed(u).catch(() => undefined);
    await pause(60);
    assert.equal(replies(f).length, 0, 'late result of a revoked session is never delivered');
    assert.equal(f.api.sent.some((m) => /held pre-revoke/.test(m.text)), false);
  });

  it('RQ4 after full disconnect a new owner can only bind through a fresh verified pairing — old work stays dead', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held old-association work');
    f.api.push('A', 'held old-association work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'old turn held');
    const oldTurn = f.runs[0]!;
    await f.channels.disconnect('telegram');
    // Fresh association: new token setup + new deep link. The prior owner is
    // not restored; whoever completes the new challenge is OFFERED, and only
    // the desktop confirm binds.
    await f.channels.setTelegramToken(TOKEN.A);
    await f.channels.bindBot('telegram', f.botId);
    const payload = await (async () => { await f.channels.mintDeepLink(); return new URL(f.opened.at(-1)!).searchParams.get('start')!; })();
    const offered = f.api.push('A', `/start ${payload}`, { sender: STRANGER });
    await until(() => f.config().pendingPair != null, 'new association offers the new sender');
    assert.equal(f.config().pendingPair?.candidateId, `${STRANGER}:${STRANGER}`);
    assert.equal(f.config().paired, null, 'offer alone never binds — desktop confirm required');
    await f.channels.pairConfirm('telegram');
    assert.equal(f.config().paired?.id, `${STRANGER}:${STRANGER}`, 'post-revoke owner change requires the full fresh flow');
    f.gates.get(oldTurn)!.resolve();
    await pause(80);
    assert.equal(replies(f).length, 0, 'the old session result never reaches the new pairing');
  });

  it('RQ5 deliverMessage after disconnect is refused and stamps nothing', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    const { turn } = await f.store.beginTurn({ botId: f.botId, text: 'hi', clientRequestId: 'dv-sec1', source: 'chat' });
    await f.store.appendAssistant(f.botId, 'sensitive result', turn.id, null, null);
    const conv = await f.store.detail(f.botId);
    const msg = conv.messages.find((m) => m.role === 'assistant')!;
    const sentBefore = f.api.sent.length;
    await f.channels.disconnect('telegram');
    await assert.rejects(
      () => f.channels.deliverMessage('telegram', f.botId, msg.id),
      (e) => e instanceof PersonalValidationError && e.code === 'channel-setup-required',
    );
    assert.equal(f.api.sent.length, sentBefore, 'nothing leaves through a revoked session');
    assert.equal((await f.store.detail(f.botId)).messages.find((m) => m.id === msg.id)!.delivery, undefined, 'no delivery stamp');
  });

  it('RQ6 mid-flight send + revoke resolves uncertain — never stamped sent', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    const { turn } = await f.store.beginTurn({ botId: f.botId, text: 'hi', clientRequestId: 'dv-sec2', source: 'chat' });
    await f.store.appendAssistant(f.botId, 'invoice total is 42', turn.id, null, null);
    const conv = await f.store.detail(f.botId);
    const msg = conv.messages.find((m) => m.role === 'assistant')!;
    const hold = f.api.holdNextSend('A');
    const outcome = f.channels.deliverMessage('telegram', f.botId, msg.id)
      .then(() => ({ ok: true as const }), (e: unknown) => ({ ok: false as const, e }));
    await hold.entered.promise; // transport call genuinely in flight
    await f.channels.disconnect('telegram'); // revoke while the send is held
    hold.release.resolve(777);
    const res = await outcome;
    assert.equal(res.ok, false, 'a revoked delivery must not report success');
    if (!res.ok) assert.ok(res.e instanceof PersonalValidationError && res.e.code === 'delivery-uncertain',
      'mid-flight revoke surfaces the honest uncertain state');
    const stamped = (await f.store.detail(f.botId)).messages.find((m) => m.id === msg.id)!;
    assert.notEqual(stamped.delivery?.state, 'sent', 'a revoked send is never stamped sent');
  });

  it('RQ7 a foreign /stop cancels nothing — the live owner task completes and replies to the owner', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held owner-only work');
    f.api.push('A', 'held owner-only work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'turn held in runtime');
    const turnId = f.runs[0]!;
    const foreign = f.api.push('A', '/stop', { sender: OTHER });
    await f.consumed(foreign);
    assert.equal(f.cancelled.length, 0, 'a foreign stop cannot reach the owner task');
    assert.equal(f.api.sent.some((m) => m.text === 'Stop requested.'), false, 'no stop acknowledgement to anyone');
    f.gates.get(turnId)!.resolve();
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: held owner-only work'), 'owner task still completes');
    assert.equal(f.api.sent.at(-1)!.chatId, String(USER), 'reply lands on the paired owner only');
  });

  it('RQ8 a second remote text while busy gets the honest retry-later reply — never silently executed', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held first task');
    const u1 = f.api.push('A', 'held first task');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'first task held');
    const u2 = f.api.push('A', 'second task');
    await until(() => f.api.sent.some((m) => /busy or unavailable/i.test(m.text)), 'honest busy reply');
    await f.consumed(u2);
    assert.equal(f.runs.length, 1, 'the busy task is not silently queued for later execution');
    assert.equal((await f.store.snapshot()).turns.length, 1, 'exactly one turn exists');
    f.gates.get(f.runs[0]!)!.resolve();
    await f.consumed(u1);
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: held first task'), 'first task completes');
    assert.equal(f.api.sent.some((m) => m.text === 'Synthetic reply: second task'), false);
  });

  it('RQ9 remote /stop during a pending approval cancels the exact turn — the approval never continues', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    f.heldPrompts.add('held approval work');
    f.api.push('A', 'held approval work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'turn held in runtime');
    const turnId = f.runs[0]!;
    await f.store.patchTurn(turnId, (row) => {
      row.status = 'waiting-approval';
      row.pendingApproval = { approvalId: 'ap-1', title: 'Synthetic permission', detail: 'No external effect',
        choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }], at: new Date().toISOString() };
    });
    f.api.push('A', '/stop');
    await until(() => f.api.sent.some((m) => m.text === 'Stop requested.'), 'stop acknowledgement sent');
    assert.deepEqual(f.cancelled, [{ botId: f.botId, turnId }], 'exact approval-waiting turn cancelled');
    assert.equal(f.store.turn(turnId)?.pendingApproval ?? null, null, 'pending approval cleared');
    f.gates.get(turnId)!.resolve();
    await pause(60);
    assert.equal(replies(f).length, 0, 'no late output after stop');
    assert.equal(f.api.sent.some((m) => /Approved — continuing/.test(m.text)), false, 'the approval path never fires');
  });
});
