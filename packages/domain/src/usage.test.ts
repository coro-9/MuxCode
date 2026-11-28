// Usage normalization + scheduler policy tests (UX3 sections 20-21).
// Covers acceptance U04-U08 (math), U11 (stale), U14-U17 (scheduler).
// Fake time throughout: `now` is an explicit number, never Date.now().

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  USAGE_BACKOFF_MS,
  USAGE_MAX_OUTPUT_BYTES,
  USAGE_MENU_REFRESH_AFTER_MS,
  USAGE_MIN_SPACING_MS,
  USAGE_PERIODIC_MS,
  USAGE_POST_TURN_DELAY_MS,
  USAGE_READ_TIMEOUT_MS,
  coalesceDue,
  createSchedulerState,
  normalizeUsageWindow,
  onAuthGenerationChanged,
  onReadFinished,
  onReadStarted,
  onTrigger,
  onWake,
  shouldStart,
  windowFreshness,
} from './usage.js';

const here = dirname(fileURLToPath(import.meta.url));

function known(input: Parameters<typeof normalizeUsageWindow>[0]): number {
  const r = normalizeUsageWindow(input);
  assert.equal(r.state, 'known');
  return (r as { remainingPercent: number }).remainingPercent;
}

function unknown(input: Parameters<typeof normalizeUsageWindow>[0]): string {
  const r = normalizeUsageWindow(input);
  assert.equal(r.state, 'unknown');
  return (r as { reason: string }).reason;
}

describe('usage math (U04 inversion)', () => {
  it('inverts usedPercent 0/1/50/100 to 100/99/50/0', () => {
    assert.equal(known({ convention: 'usedPercent', value: 0 }), 100);
    assert.equal(known({ convention: 'usedPercent', value: 1 }), 99);
    assert.equal(known({ convention: 'usedPercent', value: 50 }), 50);
    assert.equal(known({ convention: 'usedPercent', value: 100 }), 0);
  });

  it('keeps fractional precision without false rounding', () => {
    assert.equal(known({ convention: 'remainingPercent', value: 0.4 }), 0.4);
    assert.equal(known({ convention: 'remainingPercent', value: 99.6 }), 99.6);
  });
});

describe('usage conventions (U05)', () => {
  it('uses remainingPercent directly without double inversion', () => {
    assert.equal(known({ convention: 'remainingPercent', value: 30 }), 30);
  });

  it('derives counts from a positive finite denominator with correct units', () => {
    assert.equal(known({ convention: 'counts', used: 25, limit: 100 }), 75);
    assert.equal(known({ convention: 'counts', used: 0, limit: 40 }), 100);
  });
});

describe('malformed metrics (U06)', () => {
  it('returns unknown for null/NaN/Infinity/negative/ambiguous/out-of-range', () => {
    assert.ok(unknown({ convention: 'usedPercent', value: null }).length > 0);
    assert.ok(unknown({ convention: 'usedPercent', value: NaN }).length > 0);
    assert.ok(unknown({ convention: 'usedPercent', value: Infinity }).length > 0);
    assert.ok(unknown({ convention: 'usedPercent', value: -1 }).length > 0);
    assert.ok(unknown({ convention: 'usedPercent', value: 101 }).length > 0);
    assert.ok(unknown({ convention: 'remainingPercent', value: -5 }).length > 0);
    assert.ok(unknown({ convention: 'remainingPercent', value: 120 }).length > 0);
    assert.ok(unknown({ convention: 'remainingPercent', value: 'lots' }).length > 0);
    assert.ok(unknown({ convention: 'counts', used: 5, limit: -2 }).length > 0);
    assert.ok(unknown({ convention: 'counts', used: NaN, limit: 10 }).length > 0);
    assert.ok(unknown({ convention: 'missing', reason: 'no supported source' }).length > 0);
  });
});

describe('overage and unlimited (U07)', () => {
  it('yields 0 only for documented overage, else unknown', () => {
    assert.equal(known({ convention: 'counts', used: 120, limit: 100, allowsOverage: true }), 0);
    assert.ok(unknown({ convention: 'counts', used: 120, limit: 100 }).includes('over-limit'));
    assert.ok(unknown({ convention: 'counts', used: 120, limit: 100, allowsOverage: false }).includes('over-limit'));
  });

  it('treats limit 0 as unknown and unlimited as distinct', () => {
    assert.ok(unknown({ convention: 'counts', used: 0, limit: 0 }).includes('limit 0'));
    assert.equal(normalizeUsageWindow({ convention: 'unlimited' }).state, 'unlimited');
  });
});

describe('reset behavior (U08)', () => {
  it('accepts a higher actual remaining without local refill or clamping', () => {
    // A reset/adjustment may legitimately raise remaining; the normalizer
    // takes each official reading at face value and never forces monotonic
    // decrease. Timer expiry alone produces no reading here by construction
    // (no clock inside the normalizer).
    assert.equal(known({ convention: 'remainingPercent', value: 12 }), 12);
    assert.equal(known({ convention: 'remainingPercent', value: 98 }), 98);
  });
});

describe('freshness (U11)', () => {
  it('classifies fresh/stale/expired/none with explicit age', () => {
    const t = 1_000_000;
    assert.equal(windowFreshness(t, t + 119_000).status, 'fresh');
    const stale = windowFreshness(t, t + 121_000);
    assert.equal(stale.status, 'stale');
    assert.equal((stale as { ageMs: number }).ageMs, 121_000);
    assert.equal(windowFreshness(t, t + 30 * 60_000 + 1).status, 'expired');
    assert.equal(windowFreshness(null, t).status, 'none');
  });
});

describe('scheduler spacing and dedupe (U14/U15)', () => {
  it('starts first auth read immediately, then enforces 15s spacing', () => {
    let s = createSchedulerState();
    assert.equal(shouldStart(s, 'auth-ready', 0).start, true);
    s = onReadStarted(s, 0, 'auth-ready');
    s = onReadFinished(s, 1, true);
    const d = shouldStart(s, 'manual', 2_000);
    assert.equal(d.start, false);
    assert.equal((d as { reason: string }).reason, 'min-spacing');
    assert.equal(shouldStart(s, 'manual', USAGE_MIN_SPACING_MS + 1).start, true);
  });

  it('coalesces turn-terminal into one trailing refresh and dedupes in-flight', () => {
    let s = createSchedulerState({ lastStartAt: -100_000, lastKnownAt: -100_000 });
    assert.equal(shouldStart(s, 'turn-terminal', 0).start, false);
    s = onTrigger(s, 'turn-terminal', 0);
    assert.equal(coalesceDue(s, USAGE_POST_TURN_DELAY_MS - 1), false);
    assert.equal(coalesceDue(s, USAGE_POST_TURN_DELAY_MS), true);
    s = onReadStarted(s, USAGE_POST_TURN_DELAY_MS, 'turn-terminal-due');
    // A menu open coinciding with the in-flight read does not start another.
    assert.equal(shouldStart(s, 'menu-open', USAGE_POST_TURN_DELAY_MS + 1).start, false);
    s = onReadFinished(s, USAGE_POST_TURN_DELAY_MS + 2, true);
    // Cache just refreshed: menu serves cache.
    assert.equal(shouldStart(s, 'menu-open', USAGE_POST_TURN_DELAY_MS + 3).start, false);
  });

  it('holds the 120s periodic cadence while visible', () => {
    let s = createSchedulerState({ lastStartAt: 0, lastKnownAt: 0 });
    const early = shouldStart(s, 'periodic', USAGE_PERIODIC_MS - 1);
    assert.equal(early.start, false);
    assert.equal(shouldStart(s, 'periodic', USAGE_PERIODIC_MS + 1).start, true);
  });

  it('refreshes menu/usage opens only when cache is older than 30s', () => {
    const s = createSchedulerState({ lastStartAt: -100_000, lastKnownAt: 0 });
    assert.equal(shouldStart(s, 'menu-open', USAGE_MENU_REFRESH_AFTER_MS - 1).start, false);
    assert.equal(shouldStart(s, 'menu-open', USAGE_MENU_REFRESH_AFTER_MS + 1).start, true);
  });
});

describe('scheduler backoff and offline (U16)', () => {
  it('applies the 240/480/960s ladder capped, honoring retry-after', () => {
    let s = createSchedulerState({ lastStartAt: -100_000 });
    s = onReadStarted(s, 0, 'manual');
    s = onReadFinished(s, 1, false);
    let d = shouldStart(s, 'manual', 2);
    assert.equal(d.start, false);
    assert.equal((d as { retryAt?: number }).retryAt, 1 + USAGE_BACKOFF_MS[0]);
    s = onReadStarted(s, 1 + USAGE_BACKOFF_MS[0], 'manual');
    s = onReadFinished(s, 1 + USAGE_BACKOFF_MS[0] + 1, false);
    d = shouldStart(s, 'manual', 3);
    assert.equal((d as { retryAt?: number }).retryAt, 1 + USAGE_BACKOFF_MS[0] + 1 + USAGE_BACKOFF_MS[1]);
    // Fourth failure stays capped at the ladder top.
    let t = 1 + USAGE_BACKOFF_MS[0] + 1 + USAGE_BACKOFF_MS[1] + 1;
    s = onReadStarted(s, t, 'manual');
    s = onReadFinished(s, t + 1, false);
    s = onReadStarted(s, t + 1 + USAGE_BACKOFF_MS[2], 'manual');
    s = onReadFinished(s, t + 2 + USAGE_BACKOFF_MS[2], false);
    d = shouldStart(s, 'manual', t + 3 + USAGE_BACKOFF_MS[2]);
    assert.equal((d as { retryAt?: number }).retryAt, t + 2 + USAGE_BACKOFF_MS[2] + USAGE_BACKOFF_MS[2]);
    // Success clears backoff.
    s = onReadStarted(s, t + 2 + 2 * USAGE_BACKOFF_MS[2], 'manual');
    s = onReadFinished(s, t + 3 + 2 * USAGE_BACKOFF_MS[2], true);
    assert.equal(s.backoffUntil, null);
    assert.equal(s.consecutiveErrors, 0);
  });

  it('suppresses reads while signed out or offline', () => {
    assert.equal(shouldStart(createSchedulerState({ authed: false }), 'manual', 0).start, false);
    assert.equal(shouldStart(createSchedulerState({ online: false }), 'manual', 0).start, false);
  });
});

describe('suspend and hidden behavior (U17)', () => {
  it('pauses periodic reads while hidden-idle and never replays missed ticks', () => {
    const s = createSchedulerState({ hidden: true, lastStartAt: -10_000_000, lastKnownAt: -10_000_000 });
    const d = shouldStart(s, 'periodic', 0);
    assert.equal(d.start, false);
    assert.equal((d as { reason: string }).reason, 'paused-while-hidden-idle');
    // A hidden task-active run is still eligible.
    assert.equal(shouldStart({ ...s, taskActive: true }, 'periodic', USAGE_PERIODIC_MS + 1).start, true);
    // Wake cancels the trailing timer; at most one refocus check follows.
    const armed = onTrigger(createSchedulerState(), 'turn-terminal', 0);
    assert.equal(coalesceDue(onWake(armed), USAGE_POST_TURN_DELAY_MS), false);
  });
});

describe('auth generation race (U12)', () => {
  it('drops cache and pending work on generation change', () => {
    const s = onAuthGenerationChanged(
      createSchedulerState({ lastKnownAt: 5, inFlight: true, authGeneration: 7 }),
      8,
    );
    assert.equal(s.lastKnownAt, null);
    assert.equal(s.inFlight, false);
    assert.equal(s.pendingTurnCoalesceAt, null);
  });
});

describe('reader bounds (U18)', () => {
  it('pins a 15s deadline and 256KiB output cap', () => {
    assert.equal(USAGE_READ_TIMEOUT_MS, 15_000);
    assert.equal(USAGE_MAX_OUTPUT_BYTES, 256 * 1024);
  });
});

describe('module hygiene', () => {
  it('stays renderer-safe: no node: imports', () => {
    for (const f of ['../src/usage.ts', './usage.js']) {
      const text = readFileSync(join(here, f), 'utf8');
      assert.ok(!/(?:from|import\(|require\()\s*['"]node:/.test(text), f);
    }
  });
});
