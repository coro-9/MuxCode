// Run timeline grouping under test (UX3 §§15-16, W02/W06-W08): one
// section per user run, honest timestamp spans, exact terminal labels,
// and nothing hidden. Fake timestamps throughout; never Date.now().

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRunDuration,
  groupRunSegments,
  type TimelineTurn,
} from './run-timeline.js';

const t = (id: string, role: 'user' | 'assistant' | 'status', state: string, at?: string): TimelineTurn =>
  ({ id, role, state, ...(at !== undefined ? { at } : {}) });

describe('groupRunSegments', () => {
  it('opens one section per user turn with attached entries', () => {
    const segs = groupRunSegments([
      t('u1', 'user', 'sent', '2026-01-01T00:00:00.000Z'),
      t('s1', 'status', 'running', '2026-01-01T00:00:01.000Z'),
      t('a1', 'assistant', 'completed', '2026-01-01T00:00:13.000Z'),
      t('u2', 'user', 'sent', '2026-01-01T00:01:00.000Z'),
      t('a2', 'assistant', 'completed', '2026-01-01T00:01:05.000Z'),
    ]);
    assert.equal(segs.length, 2);
    assert.equal(segs[0]?.userTurnId, 'u1');
    assert.equal(segs[0]?.entries.length, 3);
    assert.equal(segs[0]?.state, 'completed');
    assert.equal(segs[0]?.durationMs, 13_000);
    assert.equal(segs[1]?.userTurnId, 'u2');
    assert.equal(segs[1]?.durationMs, 5_000);
  });

  it('keeps running, stopped, and failed states exact', () => {
    const running = groupRunSegments([
      t('u1', 'user', 'sent', '2026-01-01T00:00:00.000Z'),
      t('s1', 'status', 'streaming', '2026-01-01T00:00:01.000Z'),
    ]);
    assert.equal(running[0]?.state, 'running');
    assert.equal(running[0]?.endedAt, null);
    assert.equal(running[0]?.durationMs, null);
    const stopped = groupRunSegments([
      t('u1', 'user', 'sent'),
      t('s1', 'status', 'stopped'),
    ]);
    assert.equal(stopped[0]?.state, 'stopped');
    const failed = groupRunSegments([
      t('u1', 'user', 'sent'),
      t('a1', 'assistant', 'failed'),
    ]);
    assert.equal(failed[0]?.state, 'failed');
    assert.equal(failed[0]?.entries.length, 2, 'failed answers stay visible');
  });

  it('groups leading history as a preamble without inventing spans', () => {
    const segs = groupRunSegments([
      t('a0', 'assistant', 'completed'),
      t('u1', 'user', 'sent'),
    ]);
    assert.equal(segs.length, 2);
    assert.equal(segs[0]?.userTurnId, null);
    assert.equal(segs[0]?.durationMs, null);
    assert.deepEqual(groupRunSegments([]), []);
  });
});

describe('formatRunDuration', () => {
  it('labels honest spans and returns null for unknowns', () => {
    assert.equal(formatRunDuration(12_000), '12s');
    assert.equal(formatRunDuration(185_000), '3m 05s');
    assert.equal(formatRunDuration(null), null);
    assert.equal(formatRunDuration(-5), null);
    assert.equal(formatRunDuration(NaN), null);
  });
});
