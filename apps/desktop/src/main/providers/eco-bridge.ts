// Meta Muse → Eco delegation bridge lifecycle (beta.13.3).
//
// Provider-neutral hook: the ProviderCoordinator calls drive() after a
// primary turn completes. The bridge is eligible ONLY for provider 'muse'
// with the existing preferences.eco.enabled control ON (the mounted
// instruction is the "tool registration" — the pinned Muse MSP runtime
// grants no custom-tool primitive, so the planner emits ONE structured
// `muxcode-eco` fenced block per the shared contracts).
//
// Ownership law (every delegation binds Host-minted identity only):
//   conversationId / parentRunId / providerId / generation / projectId /
//   delegationId. Stale generations, wrong conversations/projects,
//   replays, orphans, and late results after stop/cancel are rejected and
//   never enter a newer turn. Eco cannot recurse (the executor holds no
//   bridge handle; at most ECO_MAX_DELEGATIONS_PER_TURN chained rounds per
//   parent turn) and cannot switch providers (follow-ups ride the same
//   adapter instance the coordinator supplies).

import { randomUUID } from "node:crypto";
import {
  ECO_BLOCK_LANG,
  ECO_DELEGATE_TOOL,
  ECO_MAX_DELEGATIONS_PER_TURN,
  ECO_OPERATION_CLASS,
  ecoDelegateInstruction,
  ecoResultPrompt,
  parseEcoDelegateBlock,
  validateEcoDelegateCall,
  type EcoDelegateCall,
  type EcoDelegationBinding,
  type EcoDelegationResult,
  type EcoOperation,
  type EcoOperationClass,
  type EcoTimelineEvent,
} from "../../muxboost/eco-contracts.js";
import type { TrustedEcoExecutor } from "../muxboost/eco-executor.js";

export type EcoProviderId = "muse" | "codex" | "copilot" | "kimi" | "grok";

/** Host-minted parent scope for one primary turn. No identity is accepted from model text. */
export interface EcoParentScope {
  readonly conversationId: string;
  readonly projectId: string;
  readonly providerId: EcoProviderId;
  /** Provider connection generation sampled when the parent turn started. */
  readonly generation: number;
  readonly sessionId: string;
  readonly runId: string;
}

export interface EcoBridgeHost {
  /** Canonical control: existing preferences.eco.enabled (loaded prefs). */
  ecoEnabled(): Promise<boolean>;
  /** Current provider connection generation (stale-generation fence). */
  currentGeneration(): number;
  /** Provider product approval mode mapped for the shared mutation authority. */
  approvalPolicyFor(
    conversationId: string,
  ): Promise<"ask" | "auto" | "full" | "readonly">;
  /** Timeline/telemetry sink (coordinator wraps into the provider event stream). */
  onEcoEvent(event: EcoTimelineEvent): void;
}

export interface EcoDriveOptions {
  readonly scope: EcoParentScope;
  /** Primary turn result text (scanned for at most one block per round). */
  readonly text: string;
  readonly primaryStopped: boolean;
  /** Run ownership + generation + connected, owned by the coordinator. */
  readonly current: () => boolean;
  /** Aborted when the primary turn is stopped/cancelled. */
  readonly signal: AbortSignal;
  /** Follow-up turn through the SAME adapter instance (never a provider switch). */
  readonly sendFollowUp: (text: string) => Promise<{ text: string; stopped: boolean }>;
}

export interface EcoDriveOutcome {
  text: string;
  stopped: boolean;
  /** Delegations executed (0 when OFF, ineligible, or no block emitted). */
  delegations: number;
}

function at(): string {
  return new Date().toISOString();
}

export class EcoBridge {
  /** runId -> minted delegationIds (replay/duplicate guard). */
  private readonly minted = new Map<string, Set<string>>();
  constructor(
    readonly host: EcoBridgeHost,
    readonly executor: TrustedEcoExecutor,
  ) {}

  /** Provider half of eligibility (synchronous). The Eco ON/OFF control is async. */
  providerEligible(providerId: EcoProviderId): boolean {
    return providerId === "muse";
  }

  /** BR-01/BR-02: the capability is offered only when Eco is ON (muse only). */
  async eligible(providerId: EcoProviderId): Promise<boolean> {
    return this.providerEligible(providerId) && (await this.host.ecoEnabled());
  }

  /** Canonical tool name when offered, else null (OFF offers nothing). */
  async toolName(providerId: EcoProviderId): Promise<typeof ECO_DELEGATE_TOOL | null> {
    return (await this.eligible(providerId)) ? ECO_DELEGATE_TOOL : null;
  }

  /** Turn-input instruction part when offered, else null. */
  async instruction(providerId: EcoProviderId): Promise<string | null> {
    return (await this.eligible(providerId)) ? ecoDelegateInstruction() : null;
  }

  private emit(
    scope: EcoParentScope,
    delegationId: string,
    operationClass: EcoOperationClass,
    type: EcoTimelineEvent["type"],
    detail?: string,
  ): void {
    this.host.onEcoEvent({
      type,
      delegationId,
      parentRunId: scope.runId,
      conversationId: scope.conversationId,
      projectId: scope.projectId,
      operationClass,
      at: at(),
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  private mintBinding(scope: EcoParentScope, operation: EcoOperation): EcoDelegationBinding {
    const delegationId = randomUUID();
    let set = this.minted.get(scope.runId);
    if (!set) {
      set = new Set();
      this.minted.set(scope.runId, set);
    }
    // Host-minted UUIDs cannot collide; the guard below documents the
    // replay law (a duplicate id for one parent run is never executed twice).
    if (set.has(delegationId)) throw new Error("ECO_REPLAY_REJECTED");
    set.add(delegationId);
    if (set.size > ECO_MAX_DELEGATIONS_PER_TURN * 2) throw new Error("ECO_BUDGET_EXCEEDED");
    return {
      delegationId,
      conversationId: scope.conversationId,
      parentRunId: scope.runId,
      providerId: scope.providerId,
      generation: scope.generation,
      projectId: scope.projectId,
      operationClass: ECO_OPERATION_CLASS[operation],
      createdAt: at(),
    };
  }

  /** Drop per-run registries so a later turn can never accept an older result. */
  releaseRun(runId: string): void {
    this.minted.delete(runId);
  }

  async drive(options: EcoDriveOptions): Promise<EcoDriveOutcome> {
    const { scope } = options;
    // OFF, wrong provider, or already-stopped primary: zero Eco events.
    if (!(await this.eligible(scope.providerId)) || options.primaryStopped) {
      return { text: options.text, stopped: options.primaryStopped, delegations: 0 };
    }
    let text = options.text;
    let stopped = false;
    let delegations = 0;
    try {
      for (let round = 0; round < ECO_MAX_DELEGATIONS_PER_TURN; round++) {
        if (options.signal.aborted || !options.current()) {
          stopped = true;
          break;
        }
        // Stale-generation fence: the provider reconnected mid-turn.
        if (this.host.currentGeneration() !== scope.generation) {
          stopped = true;
          break;
        }
        let raw: unknown | null;
        try {
          raw = parseEcoDelegateBlock(text);
        } catch {
          // Malformed block is never executed and never silently dropped
          // into a tool: the planner keeps its own text with no Eco events.
          break;
        }
        if (raw === null) break;
        let call: EcoDelegateCall;
        try {
          call = validateEcoDelegateCall(raw);
        } catch (e) {
          // Invalid arguments are reported back to the planner as a bounded
          // failure result so it can correct within the round budget.
          const binding = this.mintBinding(scope, "read_file");
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.requested", ECO_BLOCK_LANG);
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.started");
          this.emit(
            scope,
            binding.delegationId,
            binding.operationClass,
            "eco.failed",
            (e as Error).message,
          );
          if (options.signal.aborted || !options.current()) {
            stopped = true;
            break;
          }
          const follow = await options.sendFollowUp(
            ecoResultPrompt({
              ...failedValidationResult(binding),
              error: (e as Error).message,
            }),
          );
          text = follow.text;
          if (follow.stopped) {
            stopped = true;
            break;
          }
          continue;
        }
        const binding = this.mintBinding(scope, call.operation);
        this.emit(scope, binding.delegationId, binding.operationClass, "eco.requested", ECO_BLOCK_LANG);
        if (options.signal.aborted || !options.current()) {
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.cancelled", "stop-before-start");
          stopped = true;
          break;
        }
        this.emit(scope, binding.delegationId, binding.operationClass, "eco.started");
        // Sync the conversation's product approval mode into the shared
        // mutation authority (same cards MU-1 local actions raise).
        try {
          const policy = await this.host.approvalPolicyFor(scope.conversationId);
          this.executor.deps.actions.setPolicy(scope.conversationId, policy);
        } catch {
          this.executor.deps.actions.setPolicy(scope.conversationId, "ask");
        }
        this.emit(scope, binding.delegationId, binding.operationClass, "eco.tool.started", call.operation);
        const controller = new AbortController();
        const onAbort = (): void => controller.abort();
        options.signal.addEventListener("abort", onAbort, { once: true });
        let result: EcoDelegationResult;
        try {
          result = await this.executor.execute(
            call,
            binding,
            {
              conversationId: scope.conversationId,
              runId: scope.runId,
              generation: String(scope.generation),
              signal: controller.signal,
              current: options.current,
            },
          );
        } finally {
          options.signal.removeEventListener("abort", onAbort);
        }
        this.emit(
          scope,
          binding.delegationId,
          binding.operationClass,
          "eco.tool.completed",
          `${call.operation}:${result.status}`,
        );
        // Late result after stop/cancel: discarded, never enters a newer turn.
        if (options.signal.aborted || !options.current()) {
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.cancelled", "late-result-discarded");
          stopped = true;
          break;
        }
        if (result.status === "OK" || result.status === "DENIED")
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.completed", result.status);
        else if (result.status === "CANCELLED") {
          this.emit(scope, binding.delegationId, binding.operationClass, "eco.cancelled");
          stopped = true;
          break;
        } else this.emit(scope, binding.delegationId, binding.operationClass, "eco.failed", result.error ?? "FAILED");
        delegations++;
        const follow = await options.sendFollowUp(ecoResultPrompt(result));
        text = follow.text;
        if (follow.stopped) {
          stopped = true;
          break;
        }
      }
    } finally {
      this.releaseRun(scope.runId);
    }
    return { text, stopped, delegations };
  }
}

/** Minimal bounded failure result for argument-validation rejections. */
function failedValidationResult(binding: EcoDelegationBinding): EcoDelegationResult {
  const telemetry = {
    delegation_id: binding.delegationId,
    parent_run_id: binding.parentRunId,
    eco_model: null,
    input_tokens: null,
    output_tokens: null,
    file_read_calls: 0,
    file_read_bytes: 0,
    file_write_calls: 0,
    file_write_bytes: 0,
    windows_actions: 0,
    vs_code_actions: 0,
    test_actions: 0,
    raw_tool_output_bytes: 0,
    returned_to_primary_bytes: 0,
    wall_time_ms: 0,
    status: "FAILED" as const,
    provenance: {
      eco_model: "UNAVAILABLE" as const,
      input_tokens: "UNAVAILABLE" as const,
      output_tokens: "UNAVAILABLE" as const,
      file_read_calls: "MUXCODE_EXACT" as const,
      file_read_bytes: "MUXCODE_EXACT" as const,
      file_write_calls: "MUXCODE_EXACT" as const,
      file_write_bytes: "MUXCODE_EXACT" as const,
      windows_actions: "MUXCODE_EXACT" as const,
      vs_code_actions: "MUXCODE_EXACT" as const,
      test_actions: "MUXCODE_EXACT" as const,
      raw_tool_output_bytes: "MUXCODE_EXACT" as const,
      returned_to_primary_bytes: "MUXCODE_EXACT" as const,
      wall_time_ms: "MUXCODE_EXACT" as const,
      status: "MUXCODE_EXACT" as const,
    },
  };
  return {
    version: 1,
    taskId: binding.delegationId,
    delegationId: binding.delegationId,
    status: "FAILED",
    operation: "read_file",
    operationClass: binding.operationClass,
    binding,
    data: {},
    summary: "Delegated arguments rejected.",
    sources: [],
    filesRead: [],
    filesWritten: [],
    hostActions: [],
    tests: [],
    rawOutputBytes: 0,
    returnedToPrimaryBytes: 0,
    durationMs: 0,
    truncated: false,
    telemetry,
    error: "ECO_INVALID_CALL",
  };
}
