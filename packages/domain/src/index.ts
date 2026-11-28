// Framework-independent domain state: sessions, approvals, questions,
// todos, model catalog. Reducers are pure; the Electron renderer subscribes.

// ── Sessions ────────────────────────────────────────────────────────────────

export type SessionRunState =
  | 'running' | 'waiting' | 'failed' | 'completed' | 'disconnected';

export interface SessionMeta {
  readonly id: string;
  readonly projectId: string;
  /** Local display title; never mutates official data. */
  readonly title: string;
  readonly modelId?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly lastActivityAt: string;
  readonly runState: SessionRunState;
  readonly unreadCompleted: boolean;
}

export function reconcileSessions(
  local: readonly SessionMeta[],
  officialIds: readonly string[],
): { keep: SessionMeta[]; orphaned: SessionMeta[] } {
  const official = new Set(officialIds);
  return {
    keep: local.filter((s) => official.has(s.id)),
    orphaned: local.filter((s) => !official.has(s.id)),
  };
}

// ── Approvals (decide-once, stale-proof) ────────────────────────────────────

export interface Approval {
  readonly id: string;
  readonly action: string;
  readonly commandOrPath: string;
  readonly reason: string;
  readonly scope: 'one-time' | 'session' | 'project';
  readonly decided: boolean;
}

export type RiskLevel = 'low' | 'medium' | 'high';

const HIGH_RISK = [/rm\s+-rf/i, /mkfs/i, /:\(\)\s*{\s*:\|/, /del\s+\/[fs]/i, /format\s+[a-z]:/i];

export function assessRisk(commandOrPath: string): RiskLevel {
  if (HIGH_RISK.some((re) => re.test(commandOrPath))) return 'high';
  if (/sudo|rm\s|chmod|chown|registry|HKLM/i.test(commandOrPath)) return 'medium';
  return 'low';
}

/** Returns decided approval, or throws on double/stale decision. */
export function decideApproval(a: Approval, decision: 'approve' | 'deny'): Approval {
  if (a.decided) throw new Error('APPROVAL_STALE: already decided');
  return { ...a, decided: true, reason: `${a.reason} [${decision}]` };
}

// ── Model catalog (official names only, no invented privacy labels) ─────────

export interface ModelEntry {
  readonly id: string;
  readonly label: string;
  /** True only when official metadata verifiably marks contributor/data-use. */
  readonly contributorMarked: boolean;
}

export function defaultModel(models: readonly ModelEntry[]): ModelEntry | undefined {
  return models.find((m) => !m.contributorMarked) ?? models[0];
}

// ── Todos ───────────────────────────────────────────────────────────────────

export interface Todo { readonly id: string; readonly text: string; readonly done: boolean }

export function todoProgress(todos: readonly Todo[]): { done: number; total: number } {
  return { done: todos.filter((t) => t.done).length, total: todos.length };
}
