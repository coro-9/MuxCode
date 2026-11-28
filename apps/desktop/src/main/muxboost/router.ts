import type {
  AssistEngine,
  AssistMode,
} from "../../muxboost/pass2-contracts.js";
/** Initial CPU bounds: 2–3 candidates pass; the 4-candidate cross-file case and 8-candidate discovery fail on Eco. */
export const ROUTER_THRESHOLDS = Object.freeze({
  ecoCandidates: 3,
  ecoInputBytes: 768,
  shortOutputBytes: 402,
  maxCandidates: 8,
  ecoTimeoutMs: 5000,
  highTimeoutMs: 10000,
  maxSchemaRetries: 1,
  maxEscalations: 1,
});
export interface RouteInput {
  kind:
    | "exact"
    | "inventory"
    | "ranking"
    | "compression"
    | "memory"
    | "context"
    | "planning"
    | "actions"
    | "none";
  inputBytes: number;
  candidateCount: number;
  toolComplexity: number;
  mode: AssistMode;
  available: { eco: boolean; high: boolean };
  busy: boolean;
  lowMemory?: boolean;
  resident?: "eco" | "high" | null;
  quality?: {
    exactHit?: boolean;
    requirementsPassed?: boolean;
    schemaFailures?: number;
    ambiguity?: boolean;
  };
  prior?: { engine: AssistEngine; escalations: number };
}
export interface RouteDecision {
  engine: AssistEngine;
  reasons: string[];
  fallback?: boolean;
  escalated: boolean;
}
export class MuxBoostRouter {
  route(i: RouteInput): RouteDecision {
    const d = (
      engine: AssistEngine,
      reasons: string[],
      fallback = false,
    ): RouteDecision => ({
      engine,
      reasons,
      fallback,
      escalated: engine === "high" && i.mode === "balanced",
    });
    if (
      i.kind === "none" ||
      i.kind === "inventory" ||
      (i.kind === "exact" && i.quality?.exactHit) ||
      i.quality?.requirementsPassed ||
      (i.kind === "compression" &&
        i.inputBytes <= ROUTER_THRESHOLDS.shortOutputBytes)
    )
      return d("deterministic", ["deterministic-requirements-satisfied"]);
    if (i.busy || i.lowMemory)
      return d(
        "deterministic",
        [i.busy ? "runtime-busy-no-queue" : "resource-pressure"],
        true,
      );
    if (i.prior?.engine === "high" || (i.prior?.escalations ?? 0) >= 1)
      return d("deterministic", ["bounded-escalation-exhausted"], true);
    const triggers: string[] = [];
    if (i.candidateCount > ROUTER_THRESHOLDS.ecoCandidates)
      triggers.push("candidate-set-above-measured-eco-bound");
    if (i.inputBytes > ROUTER_THRESHOLDS.ecoInputBytes)
      triggers.push("input-above-measured-eco-bound");
    if (i.kind === "actions" || i.toolComplexity > 1)
      triggers.push("multi-step-or-action-planning");
    if ((i.quality?.schemaFailures ?? 0) > ROUTER_THRESHOLDS.maxSchemaRetries)
      triggers.push("eco-schema-failed-after-one-retry");
    if (i.quality?.ambiguity) triggers.push("unresolved-ambiguity");
    if (i.mode !== "eco" && (i.mode === "high" || triggers.length))
      return i.available.high
        ? d(
            "high",
            i.mode === "high" ? ["user-high-mode", ...triggers] : triggers,
          )
        : d(
            "deterministic",
            ["high-unavailable-original-provider-fallback"],
            true,
          );
    if (i.prior?.engine === "eco")
      return d("deterministic", ["eco-only-bounded-attempt-failed"], true);
    return i.available.eco
      ? d("eco", [
          i.mode === "eco"
            ? "user-eco-no-high-escalation"
            : "bounded-eco-helper",
        ])
      : d(
          "deterministic",
          ["eco-unavailable-original-provider-fallback"],
          true,
        );
  }
}
