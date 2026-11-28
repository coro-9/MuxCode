// Local review gate — provider-neutral decision seam between the
// deterministic verifier and the optional Eco advisory critic.
//
// Flow law (architecture): MU-1 draft -> deterministic verifier -> ONE
// bounded review decision -> SKIP_ECO_REVIEW or RUN_ECO_REVIEW -> optional
// Eco critique -> at most one MU-1 revision -> deterministic verifier.
// The decision layer never plans, never answers the user, never approves
// tools, and never overrides the verifier.
//
// Conservative law (mirrors the Eco contract it feeds): every uncertainty
// resolves to RUN_ECO_REVIEW — timeout, malformed answer, low confidence,
// missing key, provider error — so a bad decision can never silently drop
// a review the user enabled. SKIP requires a valid high-confidence
// decision. When the Eco reviewer is OFF the gate is never consulted (no
// provider call, no network).

import {
  isLocalReviewDecision,
  type LocalReviewDecisionInput,
  type LocalReviewDecisionProvider,
  type LocalReviewDecisionResult,
  type LocalReviewFallbackReason,
} from '../../muxboost/local-review-contracts.js';
import type { VerificationToolEvent } from '../../muxboost/verification-contracts.js';
import { normalizeToolOutcome } from '../../muxboost/verification-contracts.js';
import { SavingsDecisionError } from '../savings-decision.js';

/** Same confidence bar as the Adaptive Savings gate (0.70). */
export const LOCAL_REVIEW_MIN_CONFIDENCE = 0.7;

function fallback(
  reason: LocalReviewFallbackReason,
  provider: string,
  seed?: Partial<LocalReviewDecisionResult>,
): LocalReviewDecisionResult {
  return {
    decision: 'RUN_ECO_REVIEW',
    confidence: seed?.confidence ?? null,
    probabilities: seed?.probabilities,
    provider,
    model: seed?.model ?? null,
    latencyMs: seed?.latencyMs ?? null,
    inputTokens: seed?.inputTokens ?? null,
    outputTokens: seed?.outputTokens ?? null,
    fallbackUsed: true,
    fallbackReason: reason,
  };
}

export interface LocalReviewGate {
  /** Canonical Eco reviewer toggle. false => bypassed entirely (null). */
  readonly ecoEnabled: boolean;
  /** Decision provider, or null when unwired (e.g. missing API key). */
  readonly provider: LocalReviewDecisionProvider | null;
  readonly input: LocalReviewDecisionInput;
  readonly minConfidence?: number;
  readonly signal?: AbortSignal;
}

/**
 * One bounded local-review decision. The provider is invoked at most once
 * and only when the Eco reviewer is enabled. Provider errors and any
 * non-abort throw are the caller's RUN fallback; an abort propagates so a
 * Stop always fences the decision too.
 */
export async function resolveLocalReviewDecision(
  gate: LocalReviewGate,
): Promise<LocalReviewDecisionResult | null> {
  gate.signal?.throwIfAborted();
  if (!gate.ecoEnabled) return null;
  const providerId = gate.provider?.id ?? 'none';
  if (gate.provider === null) return fallback('missing-api-key', providerId);
  let result: LocalReviewDecisionResult;
  try {
    result = await gate.provider.decide(gate.input, gate.signal);
    gate.signal?.throwIfAborted();
  } catch (error) {
    gate.signal?.throwIfAborted();
    if (error instanceof SavingsDecisionError && error.reason === 'cancelled') throw error;
    const reason: LocalReviewFallbackReason =
      error instanceof SavingsDecisionError &&
      error.reason !== 'no-initial-request'
        ? (error.reason as LocalReviewFallbackReason)
        : 'provider-error';
    return fallback(reason, providerId);
  }
  if (!isLocalReviewDecision(result?.decision)) {
    return fallback('invalid-response', providerId, result);
  }
  if (result.fallbackUsed) {
    return { ...result, decision: 'RUN_ECO_REVIEW' };
  }
  const minConfidence = gate.minConfidence ?? LOCAL_REVIEW_MIN_CONFIDENCE;
  if (result.confidence === null || result.confidence < minConfidence) {
    return fallback('low-confidence', providerId, result);
  }
  return result;
}

export interface LocalReviewTurnFacts {
  readonly request: string;
  readonly taskCategory: 'general-chat' | 'project-task';
  readonly skillId: string | null;
  readonly projectAttached: boolean;
  readonly attachmentPresent: boolean;
  readonly toolEvents: readonly VerificationToolEvent[];
  readonly mutationRequested: boolean;
  readonly mutationCompleted: boolean;
  readonly mutationDeniedOrFailed: boolean;
  readonly verifierStatus: 'PASS' | 'NEEDS_REVISION';
  readonly verifierIssues: readonly { code: string }[];
  readonly sourceCount: number;
  readonly citationCount: number;
  readonly draft: string;
}

/**
 * Structured-input assembly from Host-known turn facts only. Tool outcome
 * kinds are normalized through the same taxonomy the verifier uses;
 * correctable-input and policy-rejected events are not failures here
 * either — the decision should see real risk shape, not bookkeeping noise.
 */
export function localReviewInput(
  facts: LocalReviewTurnFacts,
): LocalReviewDecisionInput {
  const outcomes = facts.toolEvents.map((e) =>
    normalizeToolOutcome(e, facts.projectAttached ? 'present' : null),
  );
  // True execution failures only: DENIED normalizes to FAILED but is a
  // user decision already carried by mutationDeniedOrFailed; correctable
  // and policy outcomes never ran at all.
  const failures = facts.toolEvents.filter(
    (e, i) => e.status === 'CANCELLED' || (e.status === 'FAILED' && outcomes[i] === 'FAILED'),
  ).length;
  const kinds = [
    ...new Set(
      facts.toolEvents.map((e) => e.status).filter((s) => s !== 'OK'),
    ),
  ].slice(0, 4);
  return {
    request: facts.request.slice(0, 800),
    taskCategory: facts.taskCategory,
    skillId: facts.skillId,
    projectAttached: facts.projectAttached,
    attachmentPresent: facts.attachmentPresent,
    mutationRequested: facts.mutationRequested,
    mutationCompleted: facts.mutationCompleted,
    mutationDeniedOrFailed: facts.mutationDeniedOrFailed,
    toolCalls: facts.toolEvents.length,
    toolFailures: failures,
    outcomeKinds: kinds,
    verifierStatus: facts.verifierStatus,
    verifierIssueCount: facts.verifierIssues.length,
    verifierCodes: [...new Set(facts.verifierIssues.map((i) => i.code))].slice(
      0,
      6,
    ),
    sourceCount: facts.sourceCount,
    citationCount: facts.citationCount,
    draftBytes: Buffer.byteLength(facts.draft),
  };
}

/**
 * Minimum local-review telemetry: one bounded JSON line on stderr (the
 * same channel as the Adaptive Savings decision event). Carries decision
 * facts plus a SHA-256 + byte count of the routed state — never the state
 * text, never credentials.
 */
export function emitLocalReviewDecision(record: {
  readonly gateEnabled: boolean;
  readonly decision: LocalReviewDecisionResult | null;
  readonly stateSha256?: string;
  readonly stateBytes?: number;
}): void {
  try {
    const d = record.decision;
    process.stderr.write(
      JSON.stringify({
        event: 'local_review_decision',
        gateEnabled: record.gateEnabled,
        decisionProvider: d?.provider ?? null,
        decisionModel: d?.model ?? null,
        decision: d?.decision ?? null,
        decisionConfidence: d?.confidence ?? null,
        decisionLatencyMs: d?.latencyMs ?? null,
        decisionInputTokens: d?.inputTokens ?? null,
        decisionOutputTokens: d?.outputTokens ?? null,
        fallbackUsed: d?.fallbackUsed ?? false,
        fallbackReason: d?.fallbackReason ?? null,
        ...(record.stateSha256 !== undefined
          ? { stateSha256: record.stateSha256 }
          : {}),
        ...(record.stateBytes !== undefined
          ? { stateBytes: record.stateBytes }
          : {}),
      }) + '\n',
    );
  } catch {
    /* Telemetry must never block a turn. */
  }
}
