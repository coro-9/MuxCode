import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessRisk, decideApproval, defaultModel, reconcileSessions, todoProgress,
  type SessionMeta,
} from './index.js';

const meta = (id: string): SessionMeta => ({
  id, projectId: 'p', title: id, pinned: false, archived: false,
  lastActivityAt: '', runState: 'completed', unreadCompleted: false,
});

describe('domain', () => {
  it('reconciles local index against official list', () => {
    const { keep, orphaned } = reconcileSessions([meta('a'), meta('b')], ['a']);
    assert.deepEqual(keep.map((s) => s.id), ['a']);
    assert.deepEqual(orphaned.map((s) => s.id), ['b']);
  });
  it('approvals decide once; risk rules are transparent and local', () => {
    assert.equal(assessRisk('rm -rf /tmp/x'), 'high');
    assert.equal(assessRisk('ls src'), 'low');
    const decided = decideApproval({ id: '1', action: 'run', commandOrPath: 'ls', reason: 'r', scope: 'one-time', decided: false }, 'approve');
    assert.ok(decided.decided);
    assert.throws(() => decideApproval(decided, 'deny'), /APPROVAL_STALE/);
  });
  it('defaults to safest non-contributor model; no invented labels', () => {
    const m = defaultModel([
      { id: 'm1', label: 'M1', contributorMarked: true },
      { id: 'm2', label: 'M2', contributorMarked: false },
    ]);
    assert.equal(m?.id, 'm2');
    assert.equal(defaultModel([]), undefined);
  });
  it('todo progress is counts, never fake percent', () => {
    assert.deepEqual(todoProgress([{ id: '1', text: 'a', done: true }, { id: '2', text: 'b', done: false }]), { done: 1, total: 2 });
  });
});
