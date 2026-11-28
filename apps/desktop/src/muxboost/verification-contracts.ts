import type { Source } from "./contracts.js";
import type { LocalReviewDecisionResult } from "./local-review-contracts.js";

export const VERIFICATION_CODES = [
  "MISSING_EXPLICIT_REQUIREMENT",
  "NONEXISTENT_SOURCE",
  "SOURCE_RANGE_MISMATCH",
  "UNSUPPORTED_FILE_CLAIM",
  "TOOL_RESULT_CONTRADICTION",
  "MISSING_TOOL_FAILURE",
  "MISSING_EXACT_ERROR",
  "STALE_SOURCE_AUTHORITY",
  "FORBIDDEN_MUTATION_CLAIM",
  "OVERSTATED_SUCCESS",
  "UNVERIFIABLE_ASSERTION",
  "TRACE_EVIDENCE_GAP",
  "REVIEW_EVIDENCE_GAP",
] as const;
export interface VerificationIssue {
  code: (typeof VERIFICATION_CODES)[number];
  severity: "error" | "warning";
  message: string;
  sourceRef?: number;
  evidence?: string;
}
export interface VerificationResult {
  status: "PASS" | "NEEDS_REVISION";
  issues: VerificationIssue[];
  checksPassed: number;
  durationMs: number;
}
/** Host truth only. A model cannot construct or authorize these records. */
export interface VerificationToolEvent {
  id: string;
  operation: string;
  target?: string;
  status: "OK" | "FAILED" | "NOT_FOUND" | "DENIED" | "CANCELLED";
  exitCode?: number;
  error?: string;
  summary?: string;
  mutation?: boolean;
  resultHash?: string;
}
export interface ExplicitRequirement {
  id: string;
  description: string;
  check: "mention" | "exact-error" | "citation" | "action" | "semantic";
  /** Accepted alternatives, not a required sentence. Host-supplied, never model-declared coverage. */
  alternatives?: string[];
  toolId?: string;
}
export interface VerificationInput {
  userRequest: string;
  highDraft: string;
  sourceRefs: Array<Source & { exactText?: string }>;
  toolEvents: VerificationToolEvent[];
  explicitRequirements: ExplicitRequirement[];
  projectId: string | null;
  conversationId: string;
  /**
   * Built-in skill selected for this turn (e.g. 'code-trace',
   * 'verify-review'). The verifier derives every skill check from Host
   * tool events, returned source refs, and draft acknowledgment — never
   * from a model self-certification. Absent means no skill-specific
   * contract applies.
   */
  skillId?: string;
}

/**
 * Normalized tool-result outcome (beta.12.1). Lets the planner/verifier
 * distinguish success-with-results from success-empty from failure without
 * relying on the ambiguous `matches: []` shape alone.
 */
export type ToolOutcome =
  | "SUCCESS_WITH_RESULTS"
  | "SUCCESS_EMPTY"
  | "CORRECTABLE_INPUT"
  | "FAILED"
  | "SKIPPED_UNSUPPORTED"
  | "PROJECT_REQUIRED"
  | "POLICY_REJECTED"
  | "CANCELLED";

const SKIPPED_MARKERS = ["SKIPPED_UNSUPPORTED_FILE", "FILTER_FLAG_DENIED", "UNSUPPORTED_FILE"];
// Policy rejections and typed input corrections are not executions: the
// tool never ran, so they are never ordinary tool failures. The consecutive-
// failure breaker counts only true FAILED outcomes.
const POLICY_MARKERS = [
  "TOOL_NOT_APPLICABLE_TO_SKILL",
  "EVIDENCE_ALREADY_SUFFICIENT",
  "SKILL_TOOL_POLICY",
];
const CORRECTABLE_MARKERS = [
  "READ_RANGE_TOO_LARGE",
  "INVALID_READ_RANGE",
  "INVALID_INTEGER",
  "INVALID_RANGE",
  "INVALID_TEXT",
  "UNKNOWN_ARGUMENT",
  "RANGE_OUTSIDE_FILE",
];

/** Deterministic normalization of one Host tool event. */
export function normalizeToolOutcome(
  event: Pick<VerificationToolEvent, "status" | "error">,
  projectId: string | null = "present",
): ToolOutcome {
  if (event.status === "CANCELLED") return "CANCELLED";
  if (projectId === null) return "PROJECT_REQUIRED";
  const error = typeof event.error === "string" ? event.error : "";
  if (SKIPPED_MARKERS.some((m) => error.includes(m))) return "SKIPPED_UNSUPPORTED";
  if (POLICY_MARKERS.some((m) => error.includes(m))) return "POLICY_REJECTED";
  if (CORRECTABLE_MARKERS.some((m) => error.includes(m))) return "CORRECTABLE_INPUT";
  if (event.status === "OK") return "SUCCESS_WITH_RESULTS";
  if (event.status === "NOT_FOUND") return "SUCCESS_EMPTY";
  return "FAILED";
}
export interface LocalVerificationDetails {
  initial: VerificationResult;
  final: VerificationResult;
  revised: boolean;
  revisionMs: number;
  diagnostic?: string;
  critic: {
    status: "OFF" | "NO_ADDITIONAL_ISSUES" | "ADVISORY_ISSUES" | "SKIPPED";
    durationMs: number;
    issues: Array<{ type: string; message: string; sourceRef?: number }>;
    diagnostic?: string;
    failureKind?: "timeout" | "malformed" | "input-limit" | "unavailable";
  };
  /**
   * Local review-gate record (Jev or a later provider): present only when a
   * review decision provider ran for this draft. SKIP_ECO_REVIEW means the
   * advisory critic was not invoked; the deterministic verifier still ran
   * before and remains the final check after any revision.
   */
  reviewDecision?: LocalReviewDecisionResult;
}
