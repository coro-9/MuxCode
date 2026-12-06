import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateFixture } from './app-updates.fixture.js';
import { GitHubRateLimitError } from './github-update-discovery.js';

test('a rate-limited discovery is reported without accepting or downloading a release', async () => {
  const f = updateFixture(), before = f.ledger.read();
  f.beforeHop = async () => { throw Error('github-rate-limited'); };
  assert.deepEqual(await f.controller.check(() => true), { state: 'blocked', reason: 'github-rate-limited' });
  assert.deepEqual(f.ledger.read(), before);
  assert.equal(f.effects.length, 0);
});

test('retries only the public index once and still authenticates the signed offer', async () => {
  const keepAlive = setTimeout(() => {}, 2_000);
  try {
    for (const limitedTwice of [false, true]) {
      const f = updateFixture(), before = f.ledger.read(), reasons: string[] = [];
      f.controller.subscribe(state => { if ('reason' in state) reasons.push(state.reason); });
      let lookups = 0;
      f.beforeHop = async url => {
        if (url.endsWith('/releases/latest') && (++lookups === 1 || limitedTwice)) throw new GitHubRateLimitError(1);
      };
      const result = await f.controller.check(() => true);
      assert.equal(result.state, limitedTwice ? 'blocked' : 'verified-available');
      assert.equal(lookups, 2);
      assert.equal(reasons.filter(r => r === 'waiting-for-github-rate-limit').length, 1);
      assert.deepEqual(f.ledger.read(), before);
      if (limitedTwice) assert.equal(f.requests.length, 2);
    }
  } finally { clearTimeout(keepAlive); }
});

test('cancelling during a rate limit wait stops the retry', async () => {
  const f = updateFixture(), before = f.ledger.read();
  const waiting = new Promise<void>(resolve => f.controller.subscribe(state => {
    if ('reason' in state && state.reason === 'waiting-for-github-rate-limit') resolve();
  }));
  f.beforeHop = async () => { throw new GitHubRateLimitError(60_000); };
  const pass = f.controller.check(() => true);
  await waiting;
  f.controller.invalidate();
  assert.equal((await pass).state, 'blocked');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.ledger.read(), before);
});

async function available() {
  const f = updateFixture(), state = await f.controller.check(() => true);
  assert.equal(state.state, 'verified-available'); if (state.state !== 'verified-available') throw Error('fixture');
  return {f, token: state.offerId, before: f.ledger.read()};
}
test('real same-size artifact digest mismatch publishes only its fixed integrity refusal', async () => {
  const {f, token, before} = await available(); f.payload = Buffer.alloc(f.payload.length, 1);
  const result = await f.controller.action({kind: 'download-install', token, approved: true}, () => true);
  assert.deepEqual(result, {state: 'blocked', reason: 'update-artifact-integrity-invalid'});
  assert.deepEqual(f.ledger.read(), before); assert.ok(f.effects.includes('discard'));
  assert.ok(!f.effects.includes('qualify')); assert.ok(!f.effects.includes('fake-prepare-install'));
});
test('exact transport deadline publishes fixed download deadline with no acceptance', async () => {
  const {f, token, before} = await available();
  f.beforeHop = async url => { if (url.endsWith('.nupkg')) throw Error('update-deadline'); };
  const result = await f.controller.action({kind: 'download-install', token, approved: true}, () => true);
  assert.deepEqual(result, {state: 'blocked', reason: 'update-download-deadline'});
  assert.deepEqual(f.ledger.read(), before); assert.ok(f.effects.includes('discard'));
  assert.ok(!f.effects.includes('qualify')); assert.ok(!f.effects.includes('fake-prepare-install'));
});
for (const [name, error] of [
  ['deadline with extra text', Error('update-deadline C:\\private\\path')],
  ['integrity with extra text', Error('artifact-integrity-invalid: C:\\private\\path')],
  ['unrelated exception', Error('C:\\private\\path')],
  ['thrown string', 'update-deadline'],
  ['plain message object', {message: 'artifact-integrity-invalid'}],
] as const) test('unrecognized action failure stays generic: ' + name, async () => {
  const {f, token, before} = await available();
  f.beforeHop = async url => { if (url.endsWith('.nupkg')) throw error; };
  const result = await f.controller.action({kind: 'download-install', token, approved: true}, () => true);
  assert.deepEqual(result, {state: 'blocked', reason: 'update-action-rejected'});
  assert.deepEqual(f.ledger.read(), before); assert.ok(f.effects.includes('discard')); assert.ok(!f.effects.includes('fake-prepare-install'));
});
test('late exact deadline cannot replace a newer controller epoch', async () => {
  const {f, token, before} = await available();
  f.beforeHop = async url => { if (url.endsWith('.nupkg')) { f.controller.invalidate(); throw Error('update-deadline'); } };
  const result = await f.controller.action({kind: 'download-install', token, approved: true}, () => true);
  assert.deepEqual(result, {state: 'blocked', reason: 'update-context-stale'});
  assert.deepEqual(f.ledger.read(), before); assert.ok(!f.effects.includes('fake-prepare-install'));
});
test('cleanup is still attempted but cannot replace the already invalidated action epoch', async () => {
  const {f, token, before} = await available(), quarantine = f.adapter.quarantine.bind(f.adapter);
  let discarded = 0;
  f.adapter.quarantine = async current => ({...await quarantine(current), discard: async () => { discarded++; throw Error('synthetic-cleanup-failure'); }});
  f.beforeHop = async url => { if (url.endsWith('.nupkg')) throw Error('update-deadline'); };
  const result = await f.controller.action({kind: 'download-install', token, approved: true}, () => true);
  assert.deepEqual(result, {state: 'blocked', reason: 'update-download-deadline'}); assert.equal(discarded, 1);
  assert.deepEqual(f.ledger.read(), before); assert.ok(!f.effects.includes('fake-prepare-install'));
});

