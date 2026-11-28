// Provider-neutral LOCAL review decision seam (MU-1 draft -> optional Eco
// advisory critic). A decision provider only answers one question: is a
// bounded Eco semantic review of this completed draft likely to be useful?
// It never sees tools, never approves actions, never overrides the
// deterministic verifier, and never writes the final answer. The
// deterministic verifier always runs first and always re-runs last; this
// layer only decides whether the advisory critic is worth one bounded
// local invocation.
//
// Minimal structured state only. No hidden reasoning, no chat history, no
// repository bytes, no credentials: a bounded request excerpt plus counts
// and flags the Host already knows.

export const LOCAL_REVIEW_DECISIONS = [
  'SKIP_ECO_REVIEW',
  'RUN_ECO_REVIEW',
] as const;

export type LocalReviewDecision = (typeof LOCAL_REVIEW_DECISIONS)[number];

export function isLocalReviewDecision(
  value: unknown,
): value is LocalReviewDecision {
  return (
    typeof value === 'string' &&
    (LOCAL_REVIEW_DECISIONS as readonly string[]).includes(value)
  );
}

export interface LocalReviewDecisionInput {
  /** Bounded excerpt of the current user request (already Host-bounded). */
  readonly request: string;
  /** Deterministic chat classification for this turn. */
  readonly taskCategory: 'general-chat' | 'project-task';
  /** First selected built-in skill slug, when any. */
  readonly skillId: string | null;
  readonly projectAttached: boolean;
  /** Renderer inline attachment marker was present in the turn text. */
  readonly attachmentPresent: boolean;
  /** MU-1 requested at least one Host mutation this turn. */
  readonly mutationRequested: boolean;
  /** At least one Host mutation completed (status OK). */
  readonly mutationCompleted: boolean;
  /** At least one mutation was denied, cancelled, or failed. */
  readonly mutationDeniedOrFailed: boolean;
  /** Host tool executions requested by MU-1 (read-only + mutation). */
  readonly toolCalls: number;
  /** True execution failures only (correctable/policy outcomes excluded). */
  readonly toolFailures: number;
  /** Up to 4 normalized outcome kinds observed (e.g. FAILED, DENIED). */
  readonly outcomeKinds: readonly string[];
  /** Deterministic verifier verdict on the draft under review. */
  readonly verifierStatus: 'PASS' | 'NEEDS_REVISION';
  readonly verifierIssueCount: number;
  /** Up to 6 verifier issue codes (deterministic vocabulary only). */
  readonly verifierCodes: readonly string[];
  /** Host source snapshots backing the draft. */
  readonly sourceCount: number;
  /** Source citations parsed out of the draft text. */
  readonly citationCount: number;
  readonly draftBytes: number;
}

export type LocalReviewFallbackReason =
  | 'missing-api-key'
  | 'malformed-api-key'
  | 'invalid-api-key'
  | 'payment-required'
  | 'cancelled'
  | 'credential-revoked'
  | 'vault-unavailable'
  | 'timeout'
  | 'http-error'
  | 'transport-error'
  | 'invalid-response'
  | 'low-confidence'
  | 'provider-error'
  | 'gate-error';

export interface LocalReviewDecisionResult {
  readonly decision: LocalReviewDecision;
  readonly confidence: number | null;
  readonly probabilities?: Record<string, number>;
  readonly provider: string;
  readonly model: string | null;
  readonly latencyMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly fallbackUsed: boolean;
  readonly fallbackReason: LocalReviewFallbackReason | null;
}

/**
 * The seam. Implementations map the structured input to ONE vocabulary
 * choice; they must never fabricate confidence or emit tool calls, plans,
 * prose answers, or approvals. Any thrown error is mapped by the resolver
 * to a safe RUN_ECO_REVIEW fallback — never to a blocked turn.
 */
export interface LocalReviewDecisionProvider {
  readonly id: string;
  decide(
    input: LocalReviewDecisionInput,
    signal?: AbortSignal,
  ): Promise<LocalReviewDecisionResult>;
}
