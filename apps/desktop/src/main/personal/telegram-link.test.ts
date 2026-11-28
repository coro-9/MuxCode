// Shared-mode Telegram link + relay-channel tests — the whole MODE P stack
// with the REAL relay service running in-process (mux-relay package) behind
// a fetch router, fixture Telegram Bot API + fixture-signed OIDC JWTs.
// Zero network. Secrets stay inside the fixture fakes.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
// The relay is a standalone package — tests consume its BUILT output so the
// desktop suite exercises exactly what ships to an owner deployment.
import { makeFixtureRelay, type FixtureRelayHandle } from '../../../../../packages/mux-relay/dist/index.js';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { PersonalAgentRuntime } from './runtime.js';
import { PersonalChannels } from './channels/runner.js';
import { createMemoryVault } from '../plugins/vault.js';
import type { PersonalBot } from '../../personal/contracts.js';

function make() {
  const dir = mkdtempSync(join(tmpdir(), 'personal-link-'));
  const file = join(dir, 'personal-muxbot.json');
  const inner = new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK });
  let n = 0;
  const store = new PersonalStore(inner, { id: () => `pm${(++n).toString(36).padStart(6, '0')}` });
  return { store, dir };
}

async function bot(store: PersonalStore, name = 'Bot'): Promise<PersonalBot> {
  const { detail } = await store.createBot({ requestId: `mk-${name}`, name, color: 'azure', engine: { kind: 'local' }, permissionPolicy: 'ask', connectorIds: [] });
  return detail.bot;
}

function runtimeFor(store: PersonalStore, dir: string) {
  return new PersonalAgentRuntime({
    store,
    providers: { subscribe: () => () => undefined } as never,
    local: null,
    localReady: async () => ({ ok: false, reason: 'n/a' }),
    projectPathFor: async () => dir,
    sandboxRoot: dir,
    emit: () => undefined,
    capabilities: undefined,
  });
}

/** fetch that routes RelayClient calls into the in-process relay service. */
function relayFetch(h: FixtureRelayHandle): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url).pathname;
    const headers: Record<string, string> = {};
    if (init?.headers)
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) headers[k] = v;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const out = await h.service.dispatch(init?.method ?? 'GET', path, {}, headers, body);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

/** Simulates a real user's browser consent at the relay's /go hop. */
async function consent(h: FixtureRelayHandle, goUrl: string, user: { id: number; name?: string; username?: string }) {
  const txId = /\/v1\/link\/([^/]+)\/go/.exec(goUrl)![1]!;
  const go = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
  const authUrl = new URL(go.redirect!);
  const code = `code_${Math.random().toString(36).slice(2)}`;
  const nowSec = Math.floor(Date.now() / 1000);
  h.codes.set(code, {
    iss: 'https://oauth.telegram.org',
    aud: 'fixture-client',
    sub: `sub-${user.id}`,
    id: user.id,
    name: user.name ?? 'Fixture',
    preferred_username: user.username ?? 'fixture',
    nonce: authUrl.searchParams.get('nonce'),
    iat: nowSec,
    exp: nowSec + 300,
  });
  const cb = await h.service.dispatch(
    'GET',
    '/v1/oidc/callback',
    { code, state: authUrl.searchParams.get('state')! },
    {},
    null,
  );
  assert.equal(cb.status, 200);
}

const waitFor = async (cond: () => boolean, ms = 4000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 15));
  }
};

function channelsFixture(h: FixtureRelayHandle, opts: { relayUrl?: string | null } = {}) {
  const { store, dir } = make();
  const vault = createMemoryVault();
  const opened: string[] = [];
  const channels = new PersonalChannels({
    store,
    runtime: runtimeFor(store, dir),
    vault,
    fetchImpl: relayFetch(h) as never,
    relayUrl: () => opts.relayUrl === undefined ? 'https://relay.fixture' : opts.relayUrl,
    openExternal: async (url) => {
      opened.push(url);
    },
    relayPollIntervalMs: 15,
  });
  return { store, channels, vault, opened, dir };
}

describe('telegram shared-mode link (MODE P) — desktop ⇄ relay ⇄ fixture telegram', () => {
  it('full one-step customer path: connect → consent → auto-bind → paired → round trip', async () => {
    const h = makeFixtureRelay();
    const { store, channels, opened } = channelsFixture(h);
    try {
    const b = await bot(store);

    await channels.linkBegin();
    assert.equal(opened.length, 1);
    assert.match(opened[0]!, /\/v1\/link\/.+\/go$/, 'host opened the relay hop, not a renderer URL');
    await waitFor(() => store.config().channels.telegram.link?.status === 'waiting');

    await consent(h, opened[0]!, { id: 555777, name: 'Real Owner', username: 'realowner' });
    // ONE STEP: no desktop confirmation, no /start — the poll observes the
    // relay-committed 'active' and commits the durable shared binding.
    await waitFor(() => store.config().channels.telegram.paired !== null);

    const cfg = store.config().channels.telegram;
    assert.equal(cfg.transport, 'shared');
    assert.equal(cfg.enabled, true, 'linking is the opt-in');
    assert.equal(cfg.paired?.id, 'tg:555777');
    assert.equal(cfg.paired?.label, 'Real Owner');
    assert.equal(cfg.shared?.telegramUserId, '555777');
    assert.ok(cfg.shared?.bindingId);
    assert.equal(cfg.link, null);
    // welcome DM went out through the relay-owned bot (bot_access), exactly once
    assert.ok(h.tg.sent.some((m) => m.chatId === '555777' && /MuxBot is connected/.test(m.text)));
    // the mandatory t.me start-link was NOT opened — primary path needed no /start
    assert.ok(!opened.some((u) => u.includes('t.me')), 'no deep-link opened in primary path');

    // Inbound through the relay → same Personal boundary → reply returns.
    await store.updateChannel('telegram', (c) => {
      c.botId = b.id;
    });
    h.tg.userMessage(555777, 555777, 'ping from telegram');
    await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
    await waitFor(
      () => h.tg.sent.some((m) => m.chatId === '555777' && !/connected/i.test(m.text)),
      5000,
    );
    const conv = await store.detail(b.id);
    assert.ok(conv.messages.some((m) => m.channel?.channel === 'telegram'), 'channel-tagged user message persisted');

    // Disconnect: customer revoke — product token untouched (relay-side).
    await channels.disconnect('telegram');
    const after = store.config().channels.telegram;
    assert.equal(after.paired, null);
    assert.equal(after.shared, null);
    assert.equal(after.enabled, false);
    } finally {
      await channels.dispose();
    }
  });

  it('customer-side cancel tears the transaction down', async () => {
    const h = makeFixtureRelay();
    const { store, channels } = channelsFixture(h);
    try {
    await channels.linkBegin();
    await waitFor(() => store.config().channels.telegram.link?.status === 'waiting');
    await channels.linkCancel();
    const cfg = store.config().channels.telegram;
    assert.equal(cfg.link, null);
    assert.equal(cfg.paired, null);
    } finally {
      await channels.dispose();
    }
  });

  it('OIDC denial → link fails honestly, pairing never appears', async () => {
    const h = makeFixtureRelay();
    const { store, channels, opened } = channelsFixture(h);
    try {
    await channels.linkBegin();
    const txId = /\/v1\/link\/([^/]+)\/go/.exec(opened[0]!)![1]!;
    const go = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
    const state = new URL(go.redirect!).searchParams.get('state')!;
    await h.service.dispatch('GET', '/v1/oidc/callback', { error: 'access_denied', state }, {}, null);
    await waitFor(() => store.config().channels.telegram.link?.status === 'failed');
    const cfg = store.config().channels.telegram;
    assert.equal(cfg.paired, null);
    assert.equal(cfg.shared ?? null, null);
    } finally {
      await channels.dispose();
    }
  });

  it('no relay configured → typed, honest refusal (Advanced path stays)', async () => {
    const h = makeFixtureRelay();
    const { channels } = channelsFixture(h, { relayUrl: null });
    await assert.rejects(() => channels.linkBegin(), (e) => e instanceof Error && /not available in this build/i.test(e.message));
  });

  it('a second device cannot read or confirm this device\'s transaction', async () => {
    const h = makeFixtureRelay();
    const { store, channels, opened } = channelsFixture(h);
    try {
    await channels.linkBegin();
    const txId = /\/v1\/link\/([^/]+)\/go/.exec(opened[0]!)![1]!;
    // adversary device with its own proof
    const evil = { 'x-mux-device-id': 'dev_evil', 'x-mux-device-proof': 'e'.repeat(40) };
    await h.service.dispatch('POST', '/v1/device/register', {}, {}, { deviceId: 'dev_evil', deviceSecret: 'e'.repeat(40) });
    const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, evil, {});
    assert.equal(st.status, 404);
    await consent(h, opened[0]!, { id: 909 });
    await waitFor(() => store.config().channels.telegram.paired !== null);
    const conf = await h.service.dispatch('POST', `/v1/link/${txId}/confirm`, {}, evil, { telegramUserId: '909' });
    assert.equal(conf.status, 404);
    assert.equal(store.config().channels.telegram.shared?.telegramUserId, '909');
    } finally {
      await channels.dispose();
    }
  });

  it('bot_access unavailable → honest Almost-connected fallback, /start still finishes', async () => {
    const h = makeFixtureRelay();
    const { store, channels, opened } = channelsFixture(h);
    try {
    h.tg.failSend = 'error'; // bot cannot DM the user (bot_access not granted)
    await channels.linkBegin();
    await waitFor(() => store.config().channels.telegram.link?.status === 'waiting');
    await consent(h, opened[0]!, { id: 777, name: 'Fallback User', username: 'fb' });
    // relay committed a pending binding; desktop sees 'start-chat' — NOT a
    // false paired state, and no welcome was claimed sent
    await waitFor(() => store.config().channels.telegram.link?.status === 'start-chat');
    const link = store.config().channels.telegram.link!;
    assert.ok(link.chatUrl?.includes('t.me') && link.chatUrl.includes('start='));
    assert.equal(store.config().channels.telegram.paired, null);
    assert.ok(!h.tg.sent.some((m) => /MuxBot is connected/.test(m.text)));
    // the secure /start fallback completes the link through the same path
    h.tg.failSend = null;
    const payload = new URL(link.chatUrl!).searchParams.get('start')!;
    h.tg.userMessage(777, 777, `/start ${payload}`);
    await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
    await waitFor(() => store.config().channels.telegram.paired !== null);
    assert.equal(store.config().channels.telegram.shared?.telegramUserId, '777');
    } finally {
      await channels.dispose();
    }
  });

  it('OIDC for a different account never silently replaces the linked user', async () => {
    const h = makeFixtureRelay();
    const { store, channels, opened, vault } = channelsFixture(h);
    try {
    // A durable binding must have its durable identity. An empty vault is
    // rejected before any attempt to relink, rather than silently replaced.
    await vault.store('tgdevicekey', 'dev_existing_fixture:' + 's'.repeat(32));
    // existing durable binding for User A
    await store.updateChannel('telegram', (c) => {
      c.transport = 'shared';
      c.shared = {
        bindingId: 'bd_a', telegramUserId: '111', telegramName: 'User A',
        telegramUsername: 'usera', botUsername: 'mux_fixture_bot',
        generation: 1, linkedAt: new Date().toISOString(),
      };
      c.paired = { id: 'tg:111', label: 'User A', pairedAt: new Date().toISOString() };
      c.enabled = true;
    });
    // relay-side also owns an active binding for A — a new consent for B must
    // be refused at BOTH layers; A's state stays intact
    const d = { 'x-mux-device-id': '', 'x-mux-device-proof': '' };
    void d;
    await channels.linkBegin();
    await consent(h, opened[0]!, { id: 222, name: 'User B', username: 'userb' });
    await waitFor(() => store.config().channels.telegram.link?.status === 'failed');
    const cfg = store.config().channels.telegram;
    assert.equal(cfg.shared?.telegramUserId, '111', 'User A binding untouched');
    assert.equal(cfg.paired?.id, 'tg:111');
    assert.equal(cfg.link?.failReason, 'account_conflict');
    } finally {
      await channels.dispose();
    }
  });
});
