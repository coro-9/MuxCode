import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CapabilityMap, checkSchemaCompat, foldItems, nextTurnState,
  PINNED_FINGERPRINT,
} from './index.js';

describe('compat', () => {
  it('exact match passes silently', () => {
    assert.deepEqual(checkSchemaCompat(PINNED_FINGERPRINT, 1, true), { kind: 'exact' });
  });
  it('mismatch + SDK compatible => nonfatal warning (never block)', () => {
    const v = checkSchemaCompat('sha256:other', 2, true);
    assert.equal(v.kind, 'compatible-warning');
  });
  it('mismatch + SDK incompatible => blocked', () => {
    assert.equal(checkSchemaCompat('sha256:other', 2, false).kind, 'blocked');
  });
});

describe('capabilities', () => {
  it('blocks only ungranted functions', () => {
    const caps = new CapabilityMap(['session.start', 'turn.cancel']);
    caps.require('session.start');
    assert.throws(() => caps.require('session.fork'), /MSP_UNSUPPORTED/);
  });
});

describe('turn machine', () => {
  it('accepts the happy path, rejects double-submit loops', () => {
    let s = nextTurnState('idle', 'accepted');
    s = nextTurnState(s, 'started');
    s = nextTurnState(s, 'running');
    assert.equal(nextTurnState(s, 'completed'), 'completed');
    assert.throws(() => nextTurnState('running', 'accepted'), /MSP_TURN_TRANSITION/);
    assert.throws(() => nextTurnState('completed', 'running'), /MSP_TURN_TRANSITION/);
  });
});

describe('item fold', () => {
  it('higher revision wins, order-independent ids preserved', () => {
    const out = foldItems(
      [{ id: 'a', revision: 1, kind: 't', payload: 'old' }],
      [{ id: 'a', revision: 2, kind: 't', payload: 'new' }, { id: 'b', revision: 1, kind: 't', payload: 1 }],
    );
    assert.equal(out.find((i) => i.id === 'a')?.payload, 'new');
    assert.equal(out.length, 2);
  });
});
