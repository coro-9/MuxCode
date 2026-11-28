// Quota mapping boundaries (MUX-04 §07/T12): consumed-vs-remaining
// semantics, 0/100 edges, missing/NaN, unlimited and server windows.
// Chromium-free: pure mapping functions over fixture payloads.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { codexQuota, copilotQuota } from './quota.js';

const scope = {
  providerId: 'codex' as const,
  connectionId: 'c',
  runtimeId: 'r',
  generation: 1,
};

describe('codex quota mapping', () => {
  it('maps remaining = 100 - valid usedPercent', () => {
    const snap = codexQuota(scope, {
      rateLimits: { primary: { usedPercent: 30 } },
    });
    assert.equal(snap.state, 'available');
    assert.equal(snap.buckets[0]?.remainingPercent, 70);
  });

  it('keeps valid 0/100 boundaries and rejects invalid percentages', () => {
    const full = codexQuota(scope, {
      rateLimits: { primary: { usedPercent: 100 } },
    });
    assert.equal(full.buckets[0]?.remainingPercent, 0);
    const over = codexQuota(scope, {
      rateLimits: { primary: { usedPercent: 140 } },
    });
    assert.equal(over.buckets[0]?.remainingPercent, undefined);
    assert.equal(over.state, 'partial');
    const nan = codexQuota(scope, {
      rateLimits: { primary: { usedPercent: Number.NaN } },
    });
    assert.equal(nan.state, 'partial', 'unknown window, not unavailable');
    assert.equal(nan.buckets.length, 1, 'window kept as unknown');
    assert.equal(
      nan.buckets[0]?.remainingPercent,
      undefined,
      'NaN never propagates as a percentage',
    );
  });

  it('keeps server windows and resets verbatim', () => {
    const snap = codexQuota(scope, {
      rateLimitsByLimitId: {
        plan: {
          primary: {
            usedPercent: 10,
            windowDurationMins: 300,
            resetsAt: Date.parse('2026-09-09T12:00:00.000Z') / 1000,
          },
        },
      },
    });
    assert.equal(snap.buckets[0]?.windowMinutes, 300);
    assert.equal(snap.buckets[0]?.resetsAt, '2026-09-09T12:00:00.000Z');
  });

  it('reports unavailable instead of a fake bar when absent', () => {
    const snap = codexQuota(scope, {});
    assert.equal(snap.state, 'unavailable');
    assert.equal(snap.buckets.length, 0);
  });
});

describe('copilot quota mapping', () => {
  const cscope = { ...scope, providerId: 'copilot' as const };

  it('keeps remainingPercentage as remaining (never inverted)', () => {
    const snap = copilotQuota(cscope, {
      quotaSnapshots: { premium: { remainingPercentage: 42 } },
    });
    assert.equal(snap.state, 'available');
    assert.equal(snap.buckets[0]?.remainingPercent, 42);
  });

  it('treats entitlementRequests -1 as unlimited, not 100%', () => {
    const snap = copilotQuota(cscope, {
      quotaSnapshots: { chat: { entitlementRequests: -1 } },
    });
    assert.equal(snap.state, 'unlimited');
    assert.equal(snap.buckets[0]?.unlimited, true);
  });

  it('handles missing snapshots without fabrication', () => {
    const snap = copilotQuota(cscope, {});
    assert.equal(snap.state, 'unavailable');
    assert.equal(snap.buckets.length, 0);
  });
});
