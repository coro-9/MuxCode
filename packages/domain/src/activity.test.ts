// Activity inbox index under test (§04): ordering, stale-binding drops,
// scope counts, and the three-row resume strip — all from local facts.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActivityIndex, countAnnounceable, pickResumeStrip,
  type ActivityFacts,
} from './activity.js';

function facts(overrides: Partial<ActivityFacts> = {}): ActivityFacts {
  return {
    conversationProjects: { c1: 'p1', c2: 'p1', c3: 'p2' },
    conversationSessions: { c1: 's1', c2: 's2' },
    approvalSessions: [],
    runningConversationId: null,
    failedConversationIds: [],
    draftConversationIds: [],
    ...overrides,
  };
}

describe('activity index', () => {
  it('orders approvals, failures, running, drafts — one row per stream', () => {
    const rows = buildActivityIndex(facts({
      approvalSessions: ['s2'],
      failedConversationIds: ['c3'],
      runningConversationId: 'c1',
      draftConversationIds: ['c2'],
    }));
    assert.deepEqual(rows.map((r) => r.kind), ['approval', 'failed', 'running', 'draft']);
    assert.equal(rows[0]?.conversationId, 'c2');
    assert.equal(rows[0]?.projectId, 'p1');
    assert.equal(rows[0]?.count, 1);
  });

  it('aggregates several approvals per conversation and drops stale sessions', () => {
    const rows = buildActivityIndex(facts({
      approvalSessions: ['s1', 's1', 'ghost-session'],
    }));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.conversationId, 'c1');
    assert.equal(rows[0]?.count, 2);
  });

  it('drops unknown conversations from every source', () => {
    const rows = buildActivityIndex(facts({
      failedConversationIds: ['ghost'],
      runningConversationId: 'ghost',
      draftConversationIds: ['ghost'],
    }));
    assert.equal(rows.length, 0);
  });

  it('counts the badge under per-category switches', () => {
    const rows = buildActivityIndex(facts({
      approvalSessions: ['s1'],
      failedConversationIds: ['c3'],
      runningConversationId: 'c1',
      draftConversationIds: ['c2'],
    }));
    assert.equal(countAnnounceable(rows, { approval: false, completed: false, failure: false }), 0);
    assert.equal(countAnnounceable(rows, { approval: true, completed: false, failure: true }), 2);
    assert.equal(countAnnounceable(rows, { approval: true, completed: true, failure: true }), 4);
  });

  it('picks at most three resume rows, failures before drafts in recency order', () => {
    assert.deepEqual(
      pickResumeStrip(['c1', 'c2', 'c3', 'c4'], ['c3'], ['c1', 'c2', 'c4']),
      ['c1', 'c2', 'c3'],
    );
    assert.deepEqual(pickResumeStrip(['c1'], [], []), []);
    assert.deepEqual(pickResumeStrip(['c1', 'c2'], new Set(['c2']), new Set()), ['c2']);
  });
});
