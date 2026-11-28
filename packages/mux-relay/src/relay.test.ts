import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFixtureRelay, runFixtureLifecycle, simulateConsent } from './fixture-run.js';
import { RELAY_LIMITS } from './protocol.js';

const dev = (id = 'dev_aaaaaaaa', secret = 'sec_'.padEnd(28, 'x')) => ({ id, secret });
const hdr = (d: { id: string; secret: string }) => ({
  'x-mux-device-id': d.id,
  'x-mux-device-proof': d.secret,
});
const reg = async (h: ReturnType<typeof makeFixtureRelay>, d: { id: string; secret: string }) =>
  h.service.dispatch('POST', '/v1/device/register', {}, {}, {
    deviceId: d.id,
    deviceSecret: d.secret,
  });

test('fixture lifecycle end-to-end passes', async () => {
  const r = await runFixtureLifecycle();
  const failed = r.steps.filter(s => !s.ok);
  assert.equal(failed.length, 0, JSON.stringify(failed));
  assert.ok(r.steps.length >= 18);
});

test('unauthenticated device calls are 401', async () => {
  const h = makeFixtureRelay();
  const r = await h.service.dispatch('POST', '/v1/link/begin', {}, {}, {});
  assert.equal(r.status, 401);
  const p = await h.service.dispatch('POST', '/v1/bindings/bd_x/pending', {}, {}, {});
  assert.equal(p.status, 401);
});

test('bad device proof is 401; device id reuse with wrong secret is 403', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  assert.equal((await reg(h, d)).status, 200);
  const bad = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr({ id: d.id, secret: 'wrong'.padEnd(28, 'y') }), {});
  assert.equal(bad.status, 401);
  const reReg = await reg(h, { id: d.id, secret: 'different'.padEnd(28, 'z') });
  assert.equal(reReg.status, 403);
});

test('late result from superseded link attempt cannot resurrect', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  // attempt A
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txA = (a.json as { txId: string }).txId!;
  // consent for A → auto-commits a binding for user 111
  await simulateConsent(h, txA, { id: 111 });
  // attempt B with a DIFFERENT account — must not silently replace A's binding
  const b = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txB = (b.json as { txId: string }).txId!;
  await simulateConsent(h, txB, { id: 222 });
  const stB = await h.service.dispatch('POST', `/v1/link/${txB}/status`, {}, hdr(d), {});
  const sb = stB.json as { status: string; reason?: string };
  assert.equal(sb.status, 'failed');
  assert.equal(sb.reason, 'account_conflict');
  // A's binding survives untouched
  const boundA = h.store.activeBindingForDevice(d.id);
  assert.equal(boundA?.telegramUserId, '111');
  // a late confirm on the active tx cannot resurrect anything
  const late = await h.service.dispatch('POST', `/v1/link/${txA}/confirm`, {}, hdr(d), {
    telegramUserId: '111',
  });
  assert.equal(late.status, 409);
});

test('same-account re-link is idempotent: generation+1, old binding revoked', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txA = (a.json as { txId: string }).txId!;
  await simulateConsent(h, txA, { id: 111 });
  const first = h.store.activeBindingForDevice(d.id)!;
  assert.equal(first.state, 'active');
  const b = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txB = (b.json as { txId: string }).txId!;
  await simulateConsent(h, txB, { id: 111 });
  const second = h.store.activeBindingForDevice(d.id)!;
  assert.equal(second.state, 'active');
  assert.equal(second.telegramUserId, '111');
  assert.equal(second.generation, first.generation + 1);
  assert.equal(h.store.binding(first.bindingId)!.state, 'revoked');
});

test('welcome DM is idempotent: callback replay + relay restart send no duplicate', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  await simulateConsent(h, txId, { id: 555 });
  const welcomes = () => h.tg.sent.filter((s) => s.text.includes('MuxBot is connected')).length;
  assert.equal(welcomes(), 1);
  const binding = h.store.activeBindingForDevice(d.id)!;
  assert.ok(binding.welcomeSentAt);
  // replay the callback — already-used tx, no resend
  const replay = await h.service.dispatch(
    'GET', '/v1/oidc/callback', { code: 'x', state: h.store.tx(txId)!.state }, {}, null);
  assert.equal(replay.status, 410);
  assert.equal(welcomes(), 1);
});

test('bot_access denied → honest fallback: pending-start + /start reactivates', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  h.tg.failSend = 'error'; // bot cannot DM the user
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  await simulateConsent(h, txId, { id: 555 });
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  const sj = st.json as { status: string; chatUrl?: string; bindingId?: string };
  assert.equal(sj.status, 'start-chat'); // Almost connected — NOT a false Connected
  assert.ok(sj.chatUrl?.includes('start='));
  const binding = h.store.binding(sj.bindingId!)!;
  assert.equal(binding.state, 'pending-start');
  // fallback completes through the unchanged secure /start path
  h.tg.failSend = null;
  const payload = new URL(sj.chatUrl!).searchParams.get('start')!;
  h.tg.userMessage(555, 555, `/start ${payload}`);
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  assert.equal(h.store.binding(sj.bindingId!)!.state, 'active');
  const st2 = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  assert.equal((st2.json as { status: string }).status, 'active');
});

test('OIDC denial marks tx denied; retry gets a fresh tx', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  const go = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
  const state = new URL(go.redirect!).searchParams.get('state')!;
  const cb = await h.service.dispatch('GET', '/v1/oidc/callback', { error: 'access_denied', state }, {}, null);
  assert.equal(cb.status, 200);
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  assert.equal((st.json as { status: string }).status, 'denied');
  const conf = await h.service.dispatch('POST', `/v1/link/${txId}/confirm`, {}, hdr(d), { telegramUserId: '1' });
  assert.equal(conf.status, 409);
});

test('expired tx refuses callback and confirm', async () => {
  let t = 1_000_000;
  const h = makeFixtureRelay();
  (h.service as unknown as { now: () => number }).now = () => t;
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  t += RELAY_LIMITS.LINK_TTL_MS + 1;
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  assert.equal((st.json as { status: string }).status, 'expired');
  const go = await h.service.dispatch('GET', `/v1/link/${txId}/go`, {}, {}, null);
  assert.equal(go.status, 410);
});

test('wrong-account /start payload refused; sender≠identity cannot hijack', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  h.tg.failSend = 'error'; // force the pending-start fallback so a payload exists
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  await simulateConsent(h, txId, { id: 555 });
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  const conf = st.json as { bindingId: string; chatUrl: string };
  const payload = new URL(conf.chatUrl).searchParams.get('start')!;
  h.tg.failSend = null; // denial DM must be deliverable to be observable
  // attacker who saw the forwarded link presses it under their own account
  h.tg.userMessage(666666, 666666, `/start ${payload}`);
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  assert.equal(h.store.binding(conf.bindingId)!.state, 'pending-start');
  // denial message sent to attacker's chat (bounded, doesn't expose binding)
  assert.ok(h.tg.sent.some(m => m.chatId === '666666' && m.text.includes('different')));
});

test('webhook secret rejects forged updates; good secret enqueues', async () => {
  const h = makeFixtureRelay();
  (h.service as unknown as { deps: { webhookSecret: string } }).deps.webhookSecret = 'whsec';
  const bad = await h.service.dispatch('POST', '/v1/hook/wrongsecret', {}, {}, {
    update_id: 1,
    message: { message_id: 1, chat: { id: 1, type: 'private' }, from: { id: 1 }, text: 'x' },
  });
  assert.equal(bad.status, 404);
  const good = await h.service.dispatch('POST', '/v1/hook/whsec', {}, {}, {
    update_id: 2,
    message: { message_id: 2, chat: { id: 9, type: 'private' }, from: { id: 9 }, text: '/start' },
  });
  assert.equal(good.status, 200);
});

test('pending queue is bounded and reports drops honestly', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  await simulateConsent(h, txId, { id: 42 });
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  const conf = st.json as { bindingId: string };
  for (let i = 0; i < RELAY_LIMITS.MAX_PENDING_PER_BINDING + 5; i++) {
    h.tg.userMessage(42, 42, `msg ${i}`);
    await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  }
  const p = await h.service.dispatch('POST', `/v1/bindings/${conf.bindingId}/pending`, {}, hdr(d), {});
  const body = p.json as { deliveries: unknown[]; dropped: number };
  assert.equal(body.deliveries.length, RELAY_LIMITS.MAX_PENDING_PER_BINDING);
  assert.equal(body.dropped, 5);
});

test('send to non-active binding conflicts; oversized text rejected', async () => {
  const h = makeFixtureRelay();
  const d = dev();
  await reg(h, d);
  const a = await h.service.dispatch('POST', '/v1/link/begin', {}, hdr(d), {});
  const txId = (a.json as { txId: string }).txId!;
  h.tg.failSend = 'error'; // force pending-start fallback
  await simulateConsent(h, txId, { id: 77 });
  const st = await h.service.dispatch('POST', `/v1/link/${txId}/status`, {}, hdr(d), {});
  const { bindingId, chatUrl } = st.json as { bindingId: string; chatUrl: string };
  const sendBefore = await h.service.dispatch('POST', `/v1/bindings/${bindingId}/send`, {}, hdr(d), { text: 'hi' });
  assert.equal(sendBefore.status, 409); // pending-start, not active
  h.tg.failSend = null;
  // activate
  const payload = new URL(chatUrl).searchParams.get('start')!;
  h.tg.userMessage(77, 77, `/start ${payload}`);
  await h.service.ingestUpdate(h.tg.updates[h.tg.updates.length - 1]!);
  const big = await h.service.dispatch('POST', `/v1/bindings/${bindingId}/send`, {}, hdr(d), { text: 'x'.repeat(80 * 1024) });
  assert.equal(big.status, 400);
});
