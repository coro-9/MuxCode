import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateFixture } from './app-updates.fixture.js';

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

