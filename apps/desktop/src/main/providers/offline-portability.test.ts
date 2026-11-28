import { it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { acpFixture } from './acp-fixtures.js';
import { proofRoot } from './offline-portability.js';

it('M03/M08: portable proof state is absolute, isolated and outside the replaceable payload', t => {
  const f = acpFixture(t), payload = join(f.root, 'payload');
  assert.throws(() => proofRoot('relative', payload), /absolute/);
  assert.throws(() => proofRoot(payload, payload), /outside/);
  assert.throws(() => proofRoot(join(payload, 'state'), payload), /outside/);
  assert.equal(proofRoot(join(f.root, 'proof'), payload), join(f.root, 'proof'));
});
