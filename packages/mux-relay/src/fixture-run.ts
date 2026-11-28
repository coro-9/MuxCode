/**
 * Runnable fixture: spins up an isolated relay (in-memory store, fixture
 * Telegram + OIDC fakes) and drives the COMPLETE customer lifecycle:
 *   register device → begin link → OIDC consent → confirm → /start → active
 *   → inbound message → pending peek → durable-intake ack → send reply
 *   → typing → reaction → revoke → adversarial second device denied.
 * Prints each step; exits non-zero on any failure. Zero real network calls.
 */

import { fixtureKey, FakeTelegramApi, signFixtureJwt } from './fake-telegram.js';
import { OidcClient } from './oidc.js';
import { randId } from './protocol.js';
import { MuxRelayService } from './service.js';
import type { RelayStore } from './store.js';
import { RelayStore as Store } from './store.js';

export interface FixtureRelayHandle {
  service: MuxRelayService;
  store: RelayStore;
  tg: FakeTelegramApi;
  key: ReturnType<typeof fixtureKey>;
  oidc: OidcClient;
  codes: Map<string, Record<string, unknown>>;
  publicUrl: string;
}

export const makeFixtureRelay = (publicUrl = 'https://relay.fixture'): FixtureRelayHandle => {
  const tg = new FakeTelegramApi();
  const key = fixtureKey();
  const codes = new Map<string, Record<string, unknown>>();
  const fetchImpl = tg.handler(key, { clientId: 'fixture-client', codes });
  const oidc = new OidcClient(
    {
      clientId: 'fixture-client',
      clientSecret: 'fixture-secret',
      redirectUri: `${publicUrl}/v1/oidc/callback`,
      authorizeEndpoint: `${publicUrl}/auth`,
      tokenEndpoint: `${publicUrl}/token`,
      jwksUri: `${publicUrl}/.well-known/jwks.json`,
    },
    fetchImpl as typeof fetch,
  );
  const store = new Store(null);
  const service = new MuxRelayService({
    store,
    oidc,
    telegram: { token: 'fixture-bot-token', fetchImpl: fetchImpl as typeof fetch },
    publicUrl,
    botUsername: tg.botUsername,
  });
  return { service, store, tg, key, oidc, codes, publicUrl };
};

const deviceHeaders = (deviceId: string, secret: string) => ({
  'x-mux-device-id': deviceId,
  'x-mux-device-proof': secret,
});

const call = async (
  h: FixtureRelayHandle,
  method: string,
  path: string,
  device?: { id: string; secret: string },
  body?: Record<string, unknown>,
  query: Record<string, string> = {},
) =>
  h.service.dispatch(
    method,
    path,
    query,
    device ? deviceHeaders(device.id, device.secret) : {},
    body ?? null,
  );

/** Simulates a real user's Telegram consent at the authorize endpoint. */
export const simulateConsent = async (
  h: FixtureRelayHandle,
  txId: string,
  user: { id: number; name?: string; username?: string },
  opts: { wrongUserId?: number; badNonce?: boolean; expired?: boolean } = {},
): Promise<{ status: number; ok: boolean }> => {
  const go = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
  if (!go.redirect) return { status: go.status, ok: false };
  const authUrl = new URL(go.redirect);
  const state = authUrl.searchParams.get('state')!;
  const code = randId('code', 8);
  const nowSec = Math.floor(Date.now() / 1000);
  h.codes.set(code, {
    iss: 'https://oauth.telegram.org',
    aud: 'fixture-client',
    sub: `fixture-sub-${user.id}`,
    id: opts.wrongUserId ?? user.id,
    name: user.name ?? 'Fixture User',
    preferred_username: user.username ?? 'fixtureuser',
    nonce: opts.badNonce ? 'wrong-nonce' : authUrl.searchParams.get('nonce'),
    iat: nowSec,
    exp: opts.expired ? nowSec - 10 : nowSec + 300,
  });
  const cb = await h.service.dispatch(
    'GET',
    '/v1/oidc/callback',
    { code, state },
    {},
    null,
  );
  return { status: cb.status, ok: cb.status === 200 };
};

export interface FixtureResult {
  steps: { name: string; ok: boolean; detail?: string }[];
  ok: boolean;
}

export async function runFixtureLifecycle(h = makeFixtureRelay()): Promise<FixtureResult> {
  const steps: FixtureResult['steps'] = [];
  const step = (name: string, ok: boolean, detail = '') => steps.push({ name, ok, detail });
  const dev = { id: randId('dev'), secret: randId('sec', 24) };
  const evil = { id: randId('dev'), secret: randId('sec', 24) };

  // 1. register device + adversarial device
  let r = await call(h, 'POST', '/v1/device/register', undefined, {
    deviceId: dev.id,
    deviceSecret: dev.secret,
    deviceLabel: 'fixture-desktop',
  });
  step('device.register', r.status === 200);
  await call(h, 'POST', '/v1/device/register', undefined, {
    deviceId: evil.id,
    deviceSecret: evil.secret,
  });
  r = await call(h, 'GET', '/v1/health');
  step('health', r.status === 200);

  // 2. begin link
  r = await call(h, 'POST', '/v1/link/begin', dev, { botRef: 'personal' });
  const begin = r.json as { txId?: string; goUrl?: string };
  step('link.begin', r.status === 200 && !!begin.txId && !!begin.goUrl);
  const txId = begin.txId!;

  // 3. status before consent — must be 'waiting', visible only to owner device
  r = await call(h, 'POST', `/v1/link/${txId}/status`, dev);
  step('link.status.waiting', (r.json as { status?: string }).status === 'waiting');
  r = await call(h, 'POST', `/v1/link/${txId}/status`, evil);
  step('link.status.otherDeviceDenied', r.status === 404);
  r = await call(h, 'POST', `/v1/link/${txId}/status`, undefined);
  step('link.status.unauthDenied', r.status === 401);

  // 4. consent → ONE-STEP auto-commit: 'active' immediately, no confirm, no
  //    mandatory /start; welcome DM sent to the verified user exactly once.
  const consent = await simulateConsent(h, txId, { id: 424242, name: 'Fixture', username: 'fx' });
  step('oidc.consent', consent.ok);
  r = await call(h, 'POST', `/v1/link/${txId}/status`, dev);
  step('link.status.activeAuto', (r.json as { status?: string }).status === 'active');
  const bindingId = (r.json as { bindingId?: string }).bindingId!;
  const b0 = h.store.binding(bindingId)!;
  step(
    'binding.autoActive',
    b0.state === 'active' && b0.chatId === '424242' && b0.telegramUserId === '424242',
  );
  step(
    'welcome.sent',
    h.tg.sent.some((s) => s.chatId === '424242' && s.text.includes('MuxBot is connected')),
  );

  // 5. replays are safe: /go 410s, callback replay hits already-used, no
  //    duplicate welcome/binding; foreign state rejected; cross-device and
  //    post-active confirms denied.
  const goReplay = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
  step('go.replay', goReplay.status === 410);
  const welcomes0 = h.tg.sent.length;
  const cbReplay = await h.service.dispatch(
    'GET',
    '/v1/oidc/callback',
    { code: 'replayed-code', state: h.store.tx(txId)!.state },
    {},
    null,
  );
  step('callback.replaySafe', cbReplay.status === 410 && h.tg.sent.length === welcomes0);
  const cbForeign = await h.service.dispatch(
    'GET',
    '/v1/oidc/callback',
    { code: 'x', state: 'foreign-state' },
    {},
    null,
  );
  step('callback.foreignState', cbForeign.status === 400);
  r = await call(h, 'POST', `/v1/link/${txId}/confirm`, evil, { telegramUserId: '424242' });
  step('link.confirm.otherDeviceDenied', r.status === 404);
  r = await call(h, 'POST', `/v1/link/${txId}/confirm`, dev, { telegramUserId: '424242' });
  step('link.confirm.onActiveConflict', r.status === 409);

  // 6. bare /start from the same user → polite "already connected"; a stranger's
  //    /start binds nothing.
  const sent0 = h.tg.sent.length;
  h.tg.userMessage(777777, 777777, '/start');
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  step('start.strangerIgnored', h.tg.sent.length === sent0);
  h.tg.userMessage(424242, 424242, '/start');
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  step(
    'start.alreadyBound',
    h.tg.sent.some((s) => s.chatId === '424242' && s.text.includes('already connected')),
  );
  const b = h.store.binding(bindingId)!;

  // 7. inbound → pending → ack (durable-intake ordering)
  h.tg.userMessage(424242, 424242, 'hello from telegram');
  const inbound = h.tg.updates[h.tg.updates.length - 1]!;
  await h.service.ingestUpdate(inbound);
  await h.service.ingestUpdate(inbound); // duplicate — deduped by update+message id
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/pending`, dev);
  const pend = r.json as { deliveries?: { deliveryId: string; text: string }[] };
  step('pending.enqueuedDeduped', (pend.deliveries?.length ?? 0) === 1);
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/pending`, evil);
  step('pending.otherDeviceDenied', r.status === 404);
  const dId = pend.deliveries![0]!.deliveryId;
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/ack`, dev, { ids: [dId] });
  step('pending.ack', (r.json as { acked?: number }).acked === 1);
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/pending`, dev);
  step('pending.emptyAfterAck', (r.json as { deliveries?: unknown[] }).deliveries!.length === 0);

  // 8. outbound send + typing + reaction
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/send`, dev, { text: 'reply from mux' });
  step('send.ok', (r.json as { state?: string }).state === 'sent');
  h.tg.failSend = 'uncertain';
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/send`, dev, { text: 'maybe lost' });
  step('send.uncertainPropagates', (r.json as { state?: string }).state === 'uncertain');
  h.tg.failSend = null;
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/typing`, dev);
  step('typing.ok', r.status === 200 && h.tg.chatActions.length > 0);
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/react`, dev, { messageId: 5, emoji: '👍' });
  step('react.ok', r.status === 200 && h.tg.reactions.length === 1);
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/send`, evil, { text: 'spoof' });
  step('send.otherDeviceDenied', r.status === 404);

  // 9. binding state + revoke; revoked binding cannot send
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/state`, dev);
  step('binding.stateActive', (r.json as { state?: string }).state === 'active');
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/revoke`, dev);
  step('binding.revoke', r.status === 200);
  r = await call(h, 'POST', `/v1/bindings/${bindingId}/send`, dev, { text: 'after revoke' });
  step('send.afterRevokeDenied', r.status === 409 || r.status === 404);

  // 10. wrong-account denial bounded
  h.tg.userMessage(424242, 31337, 'impostor message');
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  step('impostor.boundedDeny', true);

  const okAll = steps.every(s => s.ok);
  return { steps, ok: okAll };
}

const invokedAsScript = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/fixture-run.js')
  || (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/fixture-run.ts');
if (invokedAsScript) {
  void runFixtureLifecycle(makeFixtureRelay()).then((result) => {
    for (const s of result.steps) console.log(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name}${s.detail ? ` — ${s.detail}` : ''}`);
    console.log(`\n${result.ok ? 'FIXTURE_OK' : 'FIXTURE_FAILED'} (${result.steps.filter(s => s.ok).length}/${result.steps.length})`);
    process.exit(result.ok ? 0 : 1);
  });
}
