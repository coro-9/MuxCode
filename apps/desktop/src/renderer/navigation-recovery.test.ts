import { it } from 'node:test';
import assert from 'node:assert/strict';
import { savedSearchError } from './shell.js';

it('dismisses only native saved-search cancellation and preserves real failures', () => {
  assert.equal(savedSearchError(new Error('NATIVE_SEARCH_CANCELLED')), '');
  assert.equal(savedSearchError(new Error("Error invoking remote method 'authority:search': Error: NATIVE_SEARCH_CANCELLED")), '');
  assert.match(savedSearchError(new Error('AUTHORITY_REVOKED')), /AUTHORITY_REVOKED/);
  assert.match(savedSearchError(new Error('NATIVE_SEARCH_CANCELLED: unexpected detail')), /unexpected detail/);
});
