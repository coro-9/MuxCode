// beta.13.12 §05/§06: the exact 4/+3 disclosure law, tested as pure math.
// The same functions drive the global Recent Chats list and every project
// conversation list.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DISCLOSURE_BASE,
  DISCLOSURE_STEP,
  disclosureAllVisible,
  disclosureClamp,
  disclosureLess,
  disclosureMore,
  disclosureNeeded,
  disclosureShown,
} from './disclosure.js';

describe('beta.13.12 disclosure law (4 initial, +3 per Show more)', () => {
  it('exposes the contract constants', () => {
    assert.equal(DISCLOSURE_BASE, 4);
    assert.equal(DISCLOSURE_STEP, 3);
  });

  it('needs no control at or below the base window', () => {
    assert.equal(disclosureNeeded(0), false);
    assert.equal(disclosureNeeded(3), false);
    assert.equal(disclosureNeeded(4), false);
    assert.equal(disclosureNeeded(5), true);
    assert.equal(disclosureNeeded(100), true);
  });

  it('shows the base window initially, clamped to a short list', () => {
    assert.equal(disclosureShown(DISCLOSURE_BASE, 2), 2);
    assert.equal(disclosureShown(DISCLOSURE_BASE, 4), 4);
    assert.equal(disclosureShown(DISCLOSURE_BASE, 9), 4);
  });

  it('each Show more reveals at most three rows and stops at the total', () => {
    let v = DISCLOSURE_BASE;
    v = disclosureMore(v, 10); // 4 → 7
    assert.equal(v, 7);
    v = disclosureMore(v, 10); // 7 → 10 (clamped, not 10+)
    assert.equal(v, 10);
    v = disclosureMore(v, 10); // already all: stays
    assert.equal(v, 10);
    // 5 total: one click reveals the single remaining row.
    assert.equal(disclosureMore(DISCLOSURE_BASE, 5), 5);
    // 6 total: one click reveals 2 more, not a phantom 3.
    assert.equal(disclosureMore(DISCLOSURE_BASE, 6), 6);
    assert.equal(disclosureMore(DISCLOSURE_BASE, 7), 7);
  });

  it('never reveals all remaining rows on the first click', () => {
    // 12 total: first click must show 7, not 12.
    assert.equal(disclosureMore(DISCLOSURE_BASE, 12), 7);
    assert.equal(disclosureMore(7, 12), 10);
    assert.equal(disclosureMore(10, 12), 12);
  });

  it('Show less restores the bounded base window', () => {
    assert.equal(disclosureLess(10), 4);
    assert.equal(disclosureLess(3), 3);
    assert.equal(disclosureLess(0), 0);
  });

  it('clamps stored counts when the list shrinks underneath', () => {
    assert.equal(disclosureClamp(10, 6), 6);
    assert.equal(disclosureClamp(10, 2), 2);
    assert.equal(disclosureClamp(1, 9), 4, 'never below the base window');
    assert.equal(disclosureShown(9, 5), 5);
  });

  it('reports all-visible only once the end is reached', () => {
    assert.equal(disclosureAllVisible(DISCLOSURE_BASE, 4), false);
    assert.equal(disclosureAllVisible(DISCLOSURE_BASE, 5), false);
    assert.equal(disclosureAllVisible(7, 10), false);
    assert.equal(disclosureAllVisible(10, 10), true);
    assert.equal(disclosureAllVisible(30, 6), true);
  });
});
