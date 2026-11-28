// Test-sound bounds under test (UX3 §25): short, quiet, finite, and
// honestly unavailable (never throwing) where audio cannot play.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isTestToneValid, playTestTone, TEST_TONE_SPEC } from './sound.js';

describe('test tone', () => {
  it('keeps the deliberate Test action short and quiet', () => {
    assert.ok(isTestToneValid(TEST_TONE_SPEC));
    assert.ok(!isTestToneValid({ frequencyHz: 440, durationMs: 5000, peakGain: 0.2 }));
    assert.ok(!isTestToneValid({ frequencyHz: 440, durationMs: 150, peakGain: 0.9 }));
    assert.ok(!isTestToneValid({ frequencyHz: 40, durationMs: 150, peakGain: 0.2 }));
  });

  it('reports unavailable instead of throwing without audio hardware', () => {
    // Node has no AudioContext: the honest answer is false, not a crash.
    assert.equal(playTestTone(), false);
  });
});
