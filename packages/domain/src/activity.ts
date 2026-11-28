// Activity inbox index (§04): compact pending-approval/unread-completion
// signal across projects, derived from LOCAL facts only — approvals keyed
// by session, conversation bindings, running/failed runs, saved drafts.
// Pure module (no I/O, no node: imports): the renderer imports it directly.
// No model calls, no recommendations: every row cites local evidence.

import type { NotificationCategories } from './preferences.js';

export type ActivityKind = 'approval' | 'failed' | 'running' | 'draft';

export interface ActivityItem {
  readonly conversationId: string;
  readonly projectId: string;
  readonly kind: ActivityKind;
  /** Pending-approval count (1 for every other kind). Never transcript text. */
  readonly count: number;
}

export interface ActivityFacts {
  /** conversationId -> projectId for every known conversation. */
  readonly conversationProjects: Readonly<Record<string, string>>;
  /** conversationId -> host sessionId binding. */
  readonly conversationSessions: Readonly<Record<string, string>>;
  /** Pending approvals: sessionId each prompt waits on. */
  readonly approvalSessions: readonly string[];
  /** Conversation with the live turn right now (null when idle). */
  readonly runningConversationId: string | null;
  /** conversationIds whose last open/run failed. */
  readonly failedConversationIds: readonly string[];
  /** conversationIds holding a non-empty unsent draft. */
  readonly draftConversationIds: readonly string[];
}

const KIND_ORDER: Record<ActivityKind, number> = {
  approval: 0,
  failed: 1,
  running: 2,
  draft: 3,
};

/**
 * Build the inbox index: approvals first (need a decision), then failures,
 * then the running turn, then drafts. Unknown conversations (stale
 * bindings) are dropped — clicking a row always lands on a real
 * conversation. No row mixes streams: each cites its own conversation.
 */
export function buildActivityIndex(facts: ActivityFacts): ActivityItem[] {
  const known = facts.conversationProjects;
  const sessionToConv = new Map<string, string>();
  for (const [convId, sessionId] of Object.entries(facts.conversationSessions)) {
    if (known[convId] !== undefined && !sessionToConv.has(sessionId)) {
      sessionToConv.set(sessionId, convId);
    }
  }
  const items: ActivityItem[] = [];
  const approvalsByConv = new Map<string, number>();
  for (const sessionId of facts.approvalSessions) {
    const convId = sessionToConv.get(sessionId);
    if (convId === undefined) continue;
    approvalsByConv.set(convId, (approvalsByConv.get(convId) ?? 0) + 1);
  }
  for (const [convId, count] of approvalsByConv) {
    items.push({
      conversationId: convId,
      projectId: known[convId] ?? '',
      kind: 'approval',
      count,
    });
  }
  for (const convId of facts.failedConversationIds) {
    if (known[convId] === undefined) continue;
    items.push({
      conversationId: convId,
      projectId: known[convId] ?? '',
      kind: 'failed',
      count: 1,
    });
  }
  const running = facts.runningConversationId;
  if (running !== null && known[running] !== undefined) {
    items.push({
      conversationId: running,
      projectId: known[running] ?? '',
      kind: 'running',
      count: 1,
    });
  }
  for (const convId of facts.draftConversationIds) {
    if (known[convId] === undefined) continue;
    items.push({
      conversationId: convId,
      projectId: known[convId] ?? '',
      kind: 'draft',
      count: 1,
    });
  }
  return items.sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0),
  );
}

/**
 * Badge count under the announcement scope (§08 general): 'none' announces
 * nothing, 'important' counts approvals + failures, 'all' counts every row.
 */
export function countAnnounceable(
  items: readonly ActivityItem[],
  scope: NotificationCategories,
): number {
  return items.filter((i) =>
    (i.kind === 'approval' && scope.approval) ||
    (i.kind === 'failed' && scope.failure) ||
    (i.kind === 'running' && scope.completed) ||
    (i.kind === 'draft' && scope.completed)).length;
}

/**
 * Resume strip (§04): the three most recent unfinished local items — failed
 * runs first (interrupted work), then unsent drafts. conversationIds arrive
 * most-recent-first; output keeps that order, capped at three.
 */
export function pickResumeStrip(
  orderedConversationIds: readonly string[],
  failed: ReadonlySet<string> | readonly string[],
  drafted: ReadonlySet<string> | readonly string[],
): string[] {
  const failedSet = failed instanceof Set ? failed : new Set(failed);
  const draftedSet = drafted instanceof Set ? drafted : new Set(drafted);
  const out: string[] = [];
  for (const id of orderedConversationIds) {
    if (out.length >= 3) break;
    if (failedSet.has(id) || draftedSet.has(id)) out.push(id);
  }
  return out;
}
