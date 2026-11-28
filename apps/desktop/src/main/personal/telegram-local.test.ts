// Customer-owned Telegram: real Personal store/coordinator, synthetic Bot API.
// No socket, provider, Electron, owner profile, or real credential is used.
// The focused runner owns TMP/TEMP; generated fixture files are retained there.
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import type { PersonalAgentRuntime } from './runtime.js';
import { PersonalChannels } from './channels/runner.js';
import { createMemoryVault } from '../plugins/vault.js';

type Alias = 'A' | 'B' | 'INVALID';
const TOKEN: Record<Alias, string> = {
  A: '710001:synthetic_A_token_not_real_000000000000',
  B: '710002:synthetic_B_token_not_real_000000000000',
  INVALID: '710003:synthetic_invalid_token_not_real_0000',
};
const BOT_ID: Record<Alias, number> = { A: 710001, B: 710002, INVALID: 710003 };
const USER = 810001;
const OTHER = 810002;
type Update = { update_id: number; message: Record<string, unknown> };
type ApiCall = { bot: Alias; method: string; body: Record<string, unknown> };
const pause = (ms = 8) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(condition: () => boolean, label: string, timeout = 6500): Promise<void> {
  const end = Date.now() + timeout;
  while (!condition()) {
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
  const calls: ApiCall[] = [];
  const sent: { bot: Alias; chatId: string; text: string }[] = [];
  const identityHolds = new Map<Alias, { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> }>();
  const state = Object.fromEntries((['A', 'B', 'INVALID'] as const).map((alias) => [alias, {
    updates: [] as Update[], forced: [] as Update[], next: 1, active: 0, maxActive: 0,
    polls: 0, code: 0, outage: false, webhook: '',
    hold: null as null | { entered: ReturnType<typeof deferred<void>>; response: ReturnType<typeof deferred<Update[]>>; aborted: boolean },
  }])) as Record<Alias, {
    updates: Update[]; forced: Update[]; next: number; active: number; maxActive: number;
    polls: number; code: number; outage: boolean; webhook: string;
    hold: null | { entered: ReturnType<typeof deferred<void>>; response: ReturnType<typeof deferred<Update[]>>; aborted: boolean };
  }>;
  const json = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
  const failure = (code: number) => new Response(JSON.stringify({ ok: false, error_code: code, description: 'Synthetic API failure' }), { status: code });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, 'https://api.telegram.org', 'all transport stays on the official Bot API origin');
    const path = url.pathname.split('/');
    const token = decodeURIComponent(path[1] ?? '').replace(/^bot/, '');
    const alias = (Object.keys(TOKEN) as Alias[]).find((key) => TOKEN[key] === token);
    assert.ok(alias, 'only explicitly synthetic credentials may enter this fixture');
    const method = path[2] ?? '';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ bot: alias, method, body });
    const s = state[alias];
    if (method === 'getMe') {
      const held = identityHolds.get(alias);
      if (held) { identityHolds.delete(alias); held.entered.resolve(); await held.release.promise; }
      return alias === 'INVALID' ? failure(401) : json({ id: BOT_ID[alias], is_bot: true, username: `fixture_${alias}_bot` });
    }
    if (method === 'getWebhookInfo') return json({ url: s.webhook, pending_update_count: s.updates.length });
    if (method === 'getUpdates') {
      s.polls += 1;
      s.active += 1;
      s.maxActive = Math.max(s.maxActive, s.active);
      try {
        if (s.hold) {
          const hold = s.hold;
          s.hold = null;
          init?.signal?.addEventListener('abort', () => { hold.aborted = true; }, { once: true });
          hold.entered.resolve();
          // Deliberately ignores abort: a late completion must still be fenced.
          return json(await hold.response.promise);
        }
        await abortablePause(init?.signal);
        if (s.outage) throw new Error('SYNTHETIC_NETWORK_UNAVAILABLE');
        if (s.code) return failure(s.code);
        if (s.forced.length) return json(s.forced.splice(0));
        return json(s.updates.filter((u) => u.update_id >= Number(body.offset ?? 0)).slice(0, 20));
      } finally { s.active -= 1; }
    }
    if (method === 'sendMessage') {
      sent.push({ bot: alias, chatId: String(body.chat_id), text: String(body.text ?? '') });
      return json({ message_id: sent.length });
    }
    if (method === 'sendChatAction' || method === 'setMessageReaction') return json(true);
    throw new Error(`Unexpected synthetic API method: ${method}`);
  }) as typeof fetch;
  function update(alias: Alias, text: string, opts: { sender?: number; chat?: number; type?: string; id?: number; date?: number } = {}): Update {
    const s = state[alias];
    return {
      update_id: opts.id ?? s.next++,
      message: { message_id: opts.id ?? s.next + 100, date: opts.date ?? Math.floor(Date.now() / 1000),
        chat: { id: opts.chat ?? opts.sender ?? USER, type: opts.type ?? 'private' },
        from: { id: opts.sender ?? USER, is_bot: false, first_name: 'Synthetic', username: 'synthetic_owner' }, text },
    };
  }
  return {
    calls, sent, state, fetchImpl, update,
    push(alias: Alias, text: string, opts: Parameters<typeof update>[2] = {}) {
      const u = update(alias, text, opts); state[alias].updates.push(u); return u;
    },
    holdNext(alias: Alias) {
      const hold = { entered: deferred<void>(), response: deferred<Update[]>(), aborted: false };
      state[alias].hold = hold;
      return hold;
    },
    holdIdentity(alias: Alias) {
      const hold = { entered: deferred<void>(), release: deferred<void>() };
      identityHolds.set(alias, hold);
      return hold;
    },
  };
}

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'personal-tg-local-'));
  const file = join(dir, 'personal-muxbot.json');
  const makeInner = () => new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: structuredClone(PERSONAL_BLANK) });
  let inner = makeInner();
  let store = new PersonalStore(inner);
  await store.snapshot();
  const { detail } = await store.createBot({ requestId: 'synthetic-local-bot', name: 'Synthetic Personal', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
  const botId = detail.bot.id;
  const api = botApi();
  const vault = createMemoryVault();
  const opened: string[] = [];
  const events: {pending:boolean; paired:boolean; connected:boolean}[] = [];
  const runs: string[] = [];
  const cancelled: { botId: string; turnId: string | undefined }[] = [];
  const decisions: { botId: string; approvalId: string; choice: string }[] = [];
  const live = new Map<string, string>();
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const heldPrompts = new Set<string>();
  const pendingRuns = new Set<Promise<void>>();
  let manualSequence = 0;
  const runtime = {
    liveTurnId: (id: string) => live.get(id) ?? null,
    run: (turnId: string) => {
      const work = (async () => {
        const turn = store.turn(turnId);
        assert.ok(turn, 'runtime dispatch receives a real admitted turn');
        runs.push(turnId);
        live.set(turn.botId, turn.id);
        await store.patchTurn(turnId, (row) => { row.status = 'running'; });
        const text = store.message(turn.botId, turn.userMessageId)?.text ?? '';
        if (heldPrompts.has(text)) {
          const gate = deferred<void>(); gates.set(turnId, gate); await gate.promise;
        }
        // Intentionally can complete after cancel, exercising outbound fences.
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
      const turnId = live.get(id);
      if (!turnId || (exactTurnId && exactTurnId !== turnId)) return;
      await store.patchTurn(turnId, (row) => { row.status = 'cancelled'; row.finishedAt = new Date().toISOString(); row.pendingApproval = null; });
      live.delete(id);
    },
    decide: async (id: string, approvalId: string, choice: string) => {
      decisions.push({ botId: id, approvalId, choice });
      const turnId = live.get(id);
      assert.ok(turnId, 'approval must have a live turn');
      assert.equal(store.turn(turnId)?.pendingApproval?.approvalId, approvalId, 'approval targets the current real store card');
      await store.patchTurn(turnId, (row) => { row.pendingApproval = null; row.status = 'running'; });
    },
  } as unknown as PersonalAgentRuntime;
  const makeChannels = () => new PersonalChannels({ store, runtime, vault, fetchImpl: api.fetchImpl,
    onEvent: () => events.push({pending:!!store.config().channels.telegram.pendingPair,paired:!!store.config().channels.telegram.paired,connected:channels?.telegram.isConnected()??false}),
    relayUrl: () => null, relayPollIntervalMs: 5, openExternal: async (url) => { opened.push(url); } });
  let channels = makeChannels();
  t.after(async () => {
    for (const gate of gates.values()) gate.resolve();
    await channels.dispose();
    await Promise.allSettled([...pendingRuns]);
    for (const alias of ['A', 'B', 'INVALID'] as const) api.state[alias].hold?.response.resolve([]);
  });
  const config = () => store.config().channels.telegram;
  async function challenge() {
    await channels.mintDeepLink();
    const url = new URL(opened.at(-1)!);
    assert.equal(url.origin, 'https://t.me');
    const payload = url.searchParams.get('start');
    assert.ok(payload && payload.length >= 24, 'pairing challenge has substantial unpredictable material');
    return payload;
  }
  async function pair(alias: 'A' | 'B', switchToken = true) {
    if (switchToken) await channels.setTelegramToken(TOKEN[alias]);
    await channels.bindBot('telegram', botId);
    const payload = await challenge();
    const offered = api.push(alias, `/start ${payload}`);
    await until(() => config().pendingPair != null, 'private owner awaits desktop confirmation');
    await consumed(offered);
    assert.equal(config().paired, null, 'Telegram challenge alone must not grant authority');
    await channels.pairConfirm('telegram');
    await until(() => Math.floor(Date.now()/1000) > config().local!.pairedAfter, 'first post-pair Telegram timestamp');
    await until(() => channels.telegram.isRunning(), 'paired consumer starts');
    assert.equal(config().paired?.id, `${USER}:${USER}`);
  }
  async function consumed(u: Update) {
    await until(() => Number(config().cursor) > u.update_id || !!config().local?.seen[String(u.update_id)], 'durable update receipt');
  }
  async function manualTurn(approvalId?: string, choices = [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }]) {
    const text = `Synthetic held work ${++manualSequence}`;
    heldPrompts.add(text);
    const update = api.push('A', text);
    await until(() => runs.some(id => store.message(botId, store.turn(id)!.userMessageId)?.text === text && gates.has(id)), 'Telegram-owned held work');
    const turn = store.turn(runs.find(id => store.message(botId, store.turn(id)!.userMessageId)?.text === text)!)!;
    await consumed(update);
    await store.patchTurn(turn.id, (row) => {
      row.status = approvalId ? 'waiting-approval' : 'running';
      if (approvalId) row.pendingApproval = { approvalId, title: 'Synthetic permission', detail: 'No external effect', choices, at: new Date().toISOString() };
    });
    live.set(botId, turn.id);
    return turn;
  }
  return {
    get store() { return store; }, get inner() { return inner; }, get channels() { return channels; },
    file, botId, vault, api, opened, events, runs, cancelled, decisions, live, gates, heldPrompts,
    config, challenge, pair, consumed, manualTurn,
    async restart() {
      await channels.dispose();
      inner = makeInner(); store = new PersonalStore(inner); await store.snapshot();
      channels = makeChannels(); await channels.start();
    },
  };
}

describe('customer-owned local Telegram lifecycle', { concurrency: false }, () => {
  it('validates actual bot identity, requires desktop-confirmed private owner, and returns one real-store response', async (t) => {
    const f = await fixture(t);
    await f.pair('A');
    assert.equal(f.config().local?.botId, String(BOT_ID.A));
    assert.ok(f.events.some(e=>e.pending), 'asynchronous owner offer must notify the open setup UI');
    assert.ok(f.events.some(e=>e.connected), 'first healthy poll must notify connectivity UI');
    const command = f.api.push('A', 'hello A');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: hello A'), 'A result');
    await f.consumed(command);
    assert.equal(f.runs.length, 1);
    assert.equal(f.api.sent.filter((m) => m.text === 'Synthetic reply: hello A').length, 1);
    const view = JSON.stringify(await f.channels.view());
    for (const token of Object.values(TOKEN)) {
      assert.equal(view.includes(token), false, 'connectivity projection contains no token');
      assert.equal(readFileSync(f.file, 'utf8').includes(token), false, 'Personal JSON contains no token');
    }
    assert.equal(view.includes(f.config().local!.credentialKey), false, 'vault reference stays MAIN-only');
    assert.equal(view.includes(f.config().local!.generation), false, 'generation stays MAIN-only');
  });

  it('invalid candidate B preserves A credential, owner, generation and working command route', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const before = structuredClone(f.config());
    await assert.rejects(() => f.channels.setTelegramToken(TOKEN.INVALID));
    assert.deepEqual(f.config().local, before.local);
    assert.deepEqual(f.config().paired, before.paired);
    assert.equal(await f.vault.retrieve(before.local!.credentialKey), TOKEN.A);
    f.api.push('A', 'A survives invalid change');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: A survives invalid change'), 'A still works');
    assert.equal(f.api.state.INVALID.polls, 0);
  });

  it('valid B retires held A poll and late A completion; only prior owner can pair B and receive B output', async (t) => {
    const f = await fixture(t); await f.pair('A');
    f.heldPrompts.add('held A work');
    f.api.push('A', 'held A work');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'A runtime held');
    const oldTurn = f.runs[0]!;
    const hold = f.api.holdNext('A'); await hold.entered.promise;
    const oldGeneration = f.config().local!.generation;
    await f.channels.setTelegramToken(TOKEN.B);
    assert.equal(hold.aborted, true, 'old long poll is aborted');
    assert.notEqual(f.config().local!.generation, oldGeneration);
    assert.equal(f.config().local!.botId, String(BOT_ID.B));
    assert.equal(f.config().paired, null, 'new bot requires fresh owner pairing');
    const payload = await f.challenge();
    const stranger = f.api.push('B', `/start ${payload}`, { sender: OTHER });
    await f.consumed(stranger);
    assert.equal(f.config().pendingPair, null, 'replacement cannot transfer owner authority');
    f.api.push('B', `/start ${payload}`);
    await until(() => f.config().pendingPair != null, 'B expected owner offered');
    await f.channels.pairConfirm('telegram');
    await until(() => Math.floor(Date.now()/1000) > f.config().local!.pairedAfter, 'post-pair timestamp');
    hold.response.resolve([f.api.update('A', 'late old A command')]);
    f.gates.get(oldTurn)!.resolve();
    await until(() => f.store.turn(oldTurn)?.status === 'completed', 'late provider completion settled locally');
    f.api.push('B', 'hello B');
    await until(() => f.api.sent.some((m) => m.bot === 'B' && m.text === 'Synthetic reply: hello B'), 'B result');
    assert.equal(f.runs.length, 2, 'late A poll never admits another turn');
    assert.equal(f.api.sent.some((m) => m.text === 'Synthetic reply: held A work'), false, 'late A result is never delivered');
    assert.ok(f.cancelled.some((c) => c.botId === f.botId && c.turnId === oldTurn), 'switch cancels the exact admitted A turn');
  });

  it('rejects group, mismatched private peer, wrong sender, and consumed pairing challenge', async (t) => {
    const f = await fixture(t);
    await f.channels.setTelegramToken(TOKEN.A); await f.channels.bindBot('telegram', f.botId);
    const payload = await f.challenge();
    for (const opts of [{ type: 'group', chat: -500 }, { sender: USER, chat: OTHER }]) {
      const u = f.api.push('A', `/start ${payload}`, opts); await f.consumed(u);
      assert.equal(f.config().pendingPair, null);
    }
    f.api.push('A', `/start ${payload}`);
    await until(() => f.config().pendingPair != null, 'valid pending identity');
    await f.channels.pairConfirm('telegram');
    await until(() => Math.floor(Date.now()/1000) > f.config().local!.pairedAfter, 'post-pair timestamp');
    const replay = f.api.push('A', `/start ${payload}`, { sender: OTHER }); await f.consumed(replay);
    const wrong = f.api.push('A', 'foreign command', { sender: OTHER }); await f.consumed(wrong);
    assert.equal(f.config().paired?.id, `${USER}:${USER}`);
    assert.equal(f.config().pendingPair, null);
    assert.equal(f.runs.length, 0);
  });

  it('restart restores B once, durable cursor and receipts, without replaying accepted text', async (t) => {
    const f = await fixture(t); await f.pair('A'); await f.pair('B');
    const u = f.api.push('B', 'before restart');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: before restart'), 'pre-restart delivery');
    await f.consumed(u);
    const before = structuredClone(f.config().local);
    const aPolls = f.api.state.A.polls;
    await f.restart();
    assert.deepEqual(f.config().local, before, 'credential identity and receipts survive load healing');
    f.api.state.B.forced.push(u);
    const next = f.api.push('B', 'after restart');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: after restart'), 'post-restart delivery');
    await f.consumed(next);
    assert.equal(f.api.state.A.polls, aPolls, 'restart never reactivates A');
    assert.equal(f.runs.length, 2, 'replayed pre-restart text is not dispatched');
    assert.equal(f.api.sent.filter((m) => m.text === 'Synthetic reply: before restart').length, 1);
    assert.equal(f.api.state.B.maxActive, 1, 'one B consumer across restart');
  });

  it('repeated channel starts keep one live polling consumer', async (t) => {
    const f = await fixture(t); await f.pair('A');
    for (let n = 0; n < 5; n += 1) f.channels.telegram.start();
    await Promise.all([f.channels.start(), f.channels.start()]);
    f.api.push('A', 'after repeated start');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: after repeated start'), 'poller remains live');
    assert.equal(f.api.state.A.maxActive, 1);
    assert.equal(f.runs.length, 1);
  });

  it('disconnect preserves local history, removes local authority, and ignores held old updates', async (t) => {
    const f = await fixture(t); await f.pair('A');
    f.api.push('A', 'keep local history');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: keep local history'), 'history seeded');
    const messages = (await f.store.detail(f.botId)).messages.length;
    const hold = f.api.holdNext('A'); await hold.entered.promise;
    await f.channels.disconnect('telegram');
    hold.response.resolve([f.api.update('A', 'after disconnect')]);
    await pause(30);
    assert.equal(f.channels.telegram.isRunning(), false);
    assert.equal(f.config().local, null);
    assert.equal(f.config().paired, null);
    assert.equal(f.config().enabled, false);
    assert.equal(f.runs.length, 1);
    assert.equal((await f.store.detail(f.botId)).messages.length, messages);
    assert.equal(f.api.calls.some((c) => c.method === 'deleteWebhook' || c.method === 'logOut' || c.method === 'close'), false);
  });

  it('active webhook rejects setup without deleting webhook or dropping pending updates', async (t) => {
    const f = await fixture(t); f.api.state.A.webhook = 'https://synthetic-owner.invalid/webhook';
    await assert.rejects(() => f.channels.setTelegramToken(TOKEN.A));
    assert.equal(f.config().local, null);
    assert.equal(f.api.state.A.polls, 0);
    assert.equal(f.api.calls.some((c) => c.method === 'deleteWebhook' || c.body.drop_pending_updates === true), false);
  });

  it('temporary network loss remains distinct from terminal 401 and neither erases owner history', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const owner = structuredClone(f.config().paired);
    f.api.state.A.outage = true;
    await until(() => f.config().lastError != null, 'outage health state');
    assert.deepEqual(f.config().paired, owner);
    assert.ok(f.config().local, 'network loss retains encrypted credential reference');
    f.api.state.A.outage = false;
    f.api.push('A', 'after outage');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: after outage'), 'outage recovery');
    f.api.state.A.code = 401;
    await until(() => !f.channels.telegram.isRunning(), '401 terminates polling');
    const polls = f.api.state.A.polls;
    await pause(40);
    assert.equal(f.api.state.A.polls, polls, 'invalid token does not hot retry');
    assert.match(f.config().lastError ?? '', /401|auth|token|revok/i);
    assert.equal((await f.channels.view()).channels.telegram.connected, false, 'revoked credential is never shown connected');
    assert.ok((await f.store.detail(f.botId)).messages.some((m) => m.text === 'Synthetic reply: after outage'));
  });

  it('409 conflict stops the local consumer and never removes a foreign webhook', async (t) => {
    const f = await fixture(t); await f.pair('A'); f.api.state.A.code = 409;
    await until(() => !f.channels.telegram.isRunning(), '409 terminates local consumer');
    assert.match(f.config().lastError ?? '', /409|conflict|consumer/i);
    assert.equal(f.api.calls.some((c) => c.method === 'deleteWebhook'), false);
  });

  it('durable Stop receipt reaches exact cancellation once and cannot cancel a later turn on replay', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const first = await f.manualTurn();
    const stop = f.api.push('A', '/stop');
    await until(() => f.cancelled.length === 1, 'Stop cancellation'); await f.consumed(stop);
    assert.deepEqual(f.cancelled[0], { botId: f.botId, turnId: first.id });
    const second = await f.manualTurn();
    const polls = f.api.state.A.polls; f.api.state.A.forced.push(stop);
    await until(() => f.api.state.A.polls >= polls + 2, 'Stop replay consumed');
    assert.equal(f.cancelled.length, 1);
    assert.equal(f.store.turn(second.id)?.status, 'running');
    assert.equal(f.runs.length, 2, 'Only the two setup tasks become model prompts; Stop never does');
  });

  it('approval uses the exact pending card once; replay and broad unfamiliar choices never grant permission', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const turn = await f.manualTurn('synthetic-ap-one');
    const approval = f.api.push('A', 'approve');
    await until(() => f.decisions.length === 1, 'exact approval'); await f.consumed(approval);
    assert.deepEqual(f.decisions[0], { botId: f.botId, approvalId: 'synthetic-ap-one', choice: 'approve' });
    await f.store.patchTurn(turn.id, (row) => {
      row.status = 'waiting-approval'; row.pendingApproval = { approvalId: 'synthetic-ap-two', title: 'Second card', detail: '', choices: [{ id: 'always', label: 'Always allow' }, { id: 'deny', label: 'Deny' }], at: new Date().toISOString() };
    });
    f.api.state.A.forced.push(approval);
    const broad = f.api.push('A', 'approve'); await f.consumed(broad); await pause(25);
    assert.equal(f.decisions.length, 1, 'unknown positive choice must require desktop, never first-choice fallback');
    assert.equal(f.store.turn(turn.id)?.pendingApproval?.approvalId, 'synthetic-ap-two');
    const deny = f.api.push('A', 'deny');
    await until(() => f.decisions.length === 2, 'explicit denial'); await f.consumed(deny);
    assert.equal(f.decisions[1]?.choice, 'deny');
    assert.equal(f.runs.length, 1, 'Only the setup task becomes a model prompt; approval never does');
  });

  it('disabled Personal target cannot gain execution authority through Telegram', async (t) => {
    const f = await fixture(t); await f.pair('A');
    await f.store.updateBot({ botId: f.botId, enabled: false });
    const polls = f.api.state.A.polls;
    f.api.push('A', 'run despite disabled target');
    await until(() => f.api.state.A.polls >= polls + 3, 'disabled command observed');
    assert.equal(f.runs.length, 0);
    assert.equal((await f.store.detail(f.botId)).turns.length, 0);
  });

  it('strict switch save failure never adopts B in memory, on deferred flush, or after restart', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const before = structuredClone(f.config().local);
    const save = f.inner.save.bind(f.inner);
    f.inner.save = async (data) => {
      if (data.data.config.channels.telegram.local?.botId === String(BOT_ID.B)) throw new Error('SYNTHETIC_SWITCH_SAVE_FAILURE');
      await save(data);
    };
    await assert.rejects(() => f.channels.setTelegramToken(TOKEN.B));
    assert.deepEqual(f.config().local, before);
    assert.equal(await f.vault.retrieve(before!.credentialKey), TOKEN.A);
    assert.equal(f.api.state.B.polls, 0);
    await f.store.flushIfLagging();
    assert.deepEqual(f.config().local, before, 'failed candidate cannot be deferred into authority');
    await f.restart();
    assert.deepEqual(f.config().local, before, 'restart resolves only the committed identity');
    assert.equal(f.api.state.B.polls, 0);
  });

  it('expired challenge and expired pending confirmation cannot establish an owner', async (t) => {
    const f = await fixture(t);
    await f.channels.setTelegramToken(TOKEN.A); await f.channels.bindBot('telegram', f.botId);
    const expiredPayload = await f.challenge();
    await f.store.updateChannelStrict('telegram', (c) => {
      const expired = new Date(Date.now() - 1000).toISOString();
      c.pairingLink = { payload: expiredPayload, expiresAt: expired }; c.local!.pairExpiresAt = expired;
    });
    f.api.push('A', `/start ${expiredPayload}`);
    await until(() => !f.channels.telegram.isRunning(), 'expired challenge stops polling');
    assert.equal(f.config().pendingPair, null); assert.equal(f.config().paired, null);
    await assert.rejects(() => f.channels.pairConfirm('telegram'));
    const currentPayload = await f.challenge();
    f.api.push('A', `/start ${currentPayload}`);
    await until(() => f.config().pendingPair != null, 'fresh challenge offers pending owner');
    await f.store.updateChannelStrict('telegram', (c) => { c.local!.pairExpiresAt = new Date(Date.now() - 1000).toISOString(); });
    await assert.rejects(() => f.channels.pairConfirm('telegram'));
    assert.equal(f.config().paired, null); assert.equal(f.runs.length, 0);
  });

  it('Cancel wins a held candidate validation and the late getMe cannot replace working A', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const before = structuredClone(f.config().local), owner = structuredClone(f.config().paired);
    const held = f.api.holdIdentity('B');
    const changing = f.channels.setTelegramToken(TOKEN.B).then(() => ({ accepted: true }), () => ({ accepted: false }));
    await held.entered.promise;
    const cancelling = f.channels.linkCancel();
    held.release.resolve();
    assert.deepEqual(await changing, { accepted: false }); await cancelling;
    assert.deepEqual(f.config().local, before); assert.deepEqual(f.config().paired, owner);
    assert.equal(f.api.state.B.polls, 0);
    f.api.push('A', 'A after cancelled validation');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: A after cancelled validation'), 'A retains route after Cancel');
  });

  it('receipt persistence failure prevents dispatch and offset advance, including after a clean restart', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const update = f.api.update('A', 'must not run without durable receipt');
    const beforeCursor = f.config().cursor;
    const save = f.inner.save.bind(f.inner);
    f.inner.save = async (data) => {
      if (data.data.config.channels.telegram.local?.seen[String(update.update_id)]) throw new Error('SYNTHETIC_RECEIPT_SAVE_FAILURE');
      await save(data);
    };
    f.api.state.A.updates.push(update);
    await until(() => !f.channels.telegram.isRunning(), 'failed durable receipt quarantines polling');
    assert.equal(f.runs.length, 0); assert.equal(f.config().cursor, beforeCursor);
    assert.equal(f.config().local!.seen[String(update.update_id)], undefined);
    assert.equal(f.api.calls.some((c) => c.method === 'getUpdates' && Number(c.body.offset) > update.update_id), false);
    assert.equal(f.api.sent.some((m) => m.text.includes('Synthetic reply: must not run')), false);
    f.inner.save = save;
    await f.restart();
    await f.consumed(update); await pause(30);
    assert.equal(f.runs.length, 0, 'cancelled durable admission is not re-executed after restart');
    assert.equal((await f.store.detail(f.botId)).turns.filter((turn) => turn.status === 'queued' || turn.status === 'running').length, 0);
  });

  it('changing the explicit Personal target fences old completion and routes only new work to the new target', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const { detail } = await f.store.createBot({ requestId: 'synthetic-second-personal', name: 'Second Personal', color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask' });
    const second = detail.bot.id;
    f.heldPrompts.add('held old Personal target'); f.api.push('A', 'held old Personal target');
    await until(() => f.runs.length === 1 && f.gates.has(f.runs[0]!), 'old Personal target held');
    const oldTurn = f.runs[0]!;
    await f.channels.bindBot('telegram', second);
    f.gates.get(oldTurn)!.resolve();
    await until(() => f.store.turn(oldTurn)?.status === 'completed', 'old provider completion settled');
    assert.equal(f.api.sent.some((m) => m.text === 'Synthetic reply: held old Personal target'), false);
    assert.ok(f.cancelled.some((c) => c.botId === f.botId && c.turnId === oldTurn));
    f.api.push('A', 'new explicit Personal target');
    await until(() => f.api.sent.some((m) => m.text === 'Synthetic reply: new explicit Personal target'), 'new target response');
    assert.equal(f.runs.length, 2); assert.equal(f.store.turn(f.runs[1]!)?.botId, second);
    assert.equal((await f.store.detail(second)).turns.length, 1);
    assert.equal((await f.store.detail(f.botId)).turns.length, 1);
    assert.equal((await f.store.detail(second)).bot.permissionPolicy, 'ask');
  });

  it('Telegram controls cannot stop or approve a desktop-origin task it does not own', async (t) => {
    const f = await fixture(t); await f.pair('A');
    const { turn } = await f.store.beginTurn({ botId: f.botId, text: 'Desktop-origin protected task', clientRequestId: 'desktop-owned-negative', source: 'chat' });
    await f.store.patchTurn(turn.id, (row) => {
      row.status = 'waiting-approval';
      row.pendingApproval = { approvalId: 'desktop-protected-approval', title: 'Desktop permission', detail: 'Synthetic task', choices: [{ id: 'approve', label: 'Approve' }, { id: 'deny', label: 'Deny' }], at: new Date().toISOString() };
    });
    f.live.set(f.botId, turn.id);
    const stop = f.api.push('A', '/stop'); await f.consumed(stop);
    const approve = f.api.push('A', '/approve'); await f.consumed(approve); await pause(25);
    assert.equal(f.cancelled.length, 0); assert.equal(f.decisions.length, 0); assert.equal(f.runs.length, 0);
    assert.equal(f.store.turn(turn.id)?.status, 'waiting-approval');
    assert.equal(f.store.turn(turn.id)?.pendingApproval?.approvalId, 'desktop-protected-approval');
  });
});
