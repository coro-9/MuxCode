import { it } from 'node:test';
import assert from 'node:assert/strict';
import { quitNeedsConfirmation } from './quit-guard.js';
it('unknown, missing and failed ownership reads require confirmation', () => {
  assert.equal(quitNeedsConfirmation(null), true);
  assert.equal(quitNeedsConfirmation(() => { throw Error('unavailable'); }), true);
  assert.equal(quitNeedsConfirmation(() => ({ known: false, work: { running: false, approvalPending: false, pendingSend: false } })), true);
});
it('each work owner blocks silent quit; only known idle skips the dialog', () => {
  const work = { running: false, approvalPending: false, pendingSend: false };
  assert.equal(quitNeedsConfirmation(() => ({ known: true, work })), false);
  for (const key of Object.keys(work)) assert.equal(quitNeedsConfirmation(() => ({ known: true, work: { ...work, [key]: true } })), true);
});
