// Meta Muse → Eco delegation bridge contracts (beta.13.3).
//
// The pinned Muse MSP runtime grants no custom-tool registration primitive,
// so the supported bridge is: the planner emits ONE structured
// `muxcode-eco` fenced block, the Host tool router parses/validates it,
// executes it against bounded Host tools only, and returns the bounded
// result through an official queued/steered turn. Eco is the subordinate
// executor; the provider remains planner and final-answer owner.
//
// Pure contracts + validation helpers only. No Node/Electron imports here so
// the same file stays safe for preload/renderer surfaces. The timeline
// event shape is canonical in @muse-code-desktop/shared-contracts (the
// provider event stream); this file re-exports it type-only so there is
// exactly one definition.
import type {
  EcoOperationClass as SharedEcoOperationClass,
  EcoTimelineEventPayload as SharedEcoTimelineEvent,
  EcoTimelineEventType as SharedEcoTimelineEventType,
  EcoTimelinePhase as SharedEcoTimelinePhase,
} from "@muse-code-desktop/shared-contracts";
export type EcoTimelinePhase = SharedEcoTimelinePhase;
export type EcoTimelineEventType = SharedEcoTimelineEventType;
export type EcoOperationClass = SharedEcoOperationClass;
export type EcoTimelineEvent = SharedEcoTimelineEvent;

/** Canonical provider-neutral tool name. */
export const ECO_DELEGATE_TOOL = "eco_delegate" as const;

/** Delimiter Muse emits to request a delegation. Parsed by the Host only. */
export const ECO_BLOCK_LANG = "muxcode-eco";

export const ECO_OPERATIONS = [
  "read_file",
  "apply_patch",
  "write_file",
  "run_test",
  "windows_os_info",
  "vscode_open",
  "compress",
] as const;
export type EcoOperation = (typeof ECO_OPERATIONS)[number];

/** Timeline operation classes (evidence + event binding; canonical shape in shared-contracts). */
export const ECO_OPERATION_CLASS: Record<EcoOperation, EcoOperationClass> = {
  read_file: "file_read",
  apply_patch: "file_write",
  write_file: "file_write",
  run_test: "test",
  windows_os_info: "windows",
  vscode_open: "vscode",
  compress: "compression",
};

/** Allowlisted test runners (never an arbitrary executable, never a shell). */
export const ECO_TEST_RUNNERS = [
  "node",
  "npm",
  "npx",
  "python",
  "pytest",
  "go",
  "cargo",
  "deno",
  "bun",
  "dotnet",
] as const;
export type EcoTestRunner = (typeof ECO_TEST_RUNNERS)[number];

/** What the planner emits inside the fenced block (JSON). */
export interface EcoDelegateCall {
  readonly operation: EcoOperation;
  /** read_file / apply_patch / write_file / vscode_open file target. */
  readonly path?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
  /** write_file body. */
  readonly content?: string;
  /** apply_patch unified diff. */
  readonly patch?: string;
  /** Mutation base-hash guard (required for apply_patch). */
  readonly expectedOldHash?: string;
  /** Reason recorded on the approval card for mutations. */
  readonly reason?: string;
  /** run_test runner allowlist id. */
  readonly runner?: EcoTestRunner;
  /** run_test argv tokens (bounded; never a shell string). */
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  /** vscode_open target kind. */
  readonly target?: "project" | "file";
  /** vscode_open file line (code -g file:line). */
  readonly line?: number;
  /** compress source text or instruction. */
  readonly text?: string;
  readonly instruction?: string;
}

/** Host-minted parent binding. No identity is accepted from model args. */
export interface EcoDelegationBinding {
  readonly delegationId: string;
  readonly conversationId: string;
  /** The host turn that emitted the call (primary run). */
  readonly parentRunId: string;
  readonly providerId: "muse" | "codex" | "copilot" | "kimi" | "grok";
  /** Provider connection generation sampled when the parent turn started. */
  readonly generation: number;
  readonly projectId: string;
  readonly operationClass: EcoOperationClass;
  readonly createdAt: string;
}

export type TelemetryProvenance =
  | "PROVIDER_REPORTED"
  | "MUXCODE_EXACT"
  | "DETERMINISTIC_ESTIMATE"
  | "UNAVAILABLE";

/** Per-delegation telemetry. Unavailable values are null, never 0. */
export interface EcoDelegationTelemetry {
  readonly delegation_id: string;
  readonly parent_run_id: string;
  /** Local engine model when the Eco lane ran (compress), else null. */
  readonly eco_model: string | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly file_read_calls: number;
  readonly file_read_bytes: number;
  readonly file_write_calls: number;
  readonly file_write_bytes: number;
  readonly windows_actions: number;
  readonly vs_code_actions: number;
  readonly test_actions: number;
  readonly raw_tool_output_bytes: number;
  readonly returned_to_primary_bytes: number;
  readonly wall_time_ms: number;
  readonly status: "OK" | "DENIED" | "FAILED" | "CANCELLED";
  readonly provenance: Record<string, TelemetryProvenance>;
}

/** Bounded structured result returned to the planner. */
export interface EcoDelegationResult {
  readonly version: 1;
  /** Mirrors the worker contract field name for shared plumbing. */
  readonly taskId: string;
  readonly delegationId: string;
  readonly status: "OK" | "DENIED" | "FAILED" | "CANCELLED";
  readonly operation: EcoOperation;
  readonly operationClass: EcoOperationClass;
  readonly binding: EcoDelegationBinding;
  /** Bounded op-specific payload (read text, diff receipt, OS fields…). */
  readonly data: Record<string, unknown>;
  readonly summary: string;
  readonly sources: readonly [];
  /** Project-relative paths actually read during this delegation. */
  readonly filesRead: readonly string[];
  /** Project-relative paths actually written during this delegation. */
  readonly filesWritten: readonly string[];
  /** Structured Host actions performed (e.g. "windows_os_info", "vscode_open"). */
  readonly hostActions: readonly string[];
  /** Test executions performed (runner + exit code only, never raw shell). */
  readonly tests: readonly { readonly runner: string; readonly exitCode: number | null }[];
  /** Raw Host output bytes before Eco compression. */
  readonly rawOutputBytes: number;
  /** Bytes actually returned to the primary planner. */
  readonly returnedToPrimaryBytes: number;
  readonly durationMs: number;
  readonly truncated: boolean;
  readonly telemetry: EcoDelegationTelemetry;
  readonly error: string | null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function boundedText(v: unknown, max: number, code: string): string {
  if (typeof v !== "string" || v.length === 0 || v.length > max || v.includes("\0"))
    throw new Error(code);
  return v;
}
function boundedInt(v: unknown, min: number, max: number, code: string): number {
  if (!Number.isInteger(v) || (v as number) < min || (v as number) > max)
    throw new Error(code);
  return v as number;
}

/** Maximum delegations one parent turn may chain (no recursive loops). */
export const ECO_MAX_DELEGATIONS_PER_TURN = 4;
export const ECO_TEST_MAX_OUTPUT_BYTES = 64000;
export const ECO_TEST_MAX_TIMEOUT_MS = 120000;
export const ECO_RESULT_MAX_BYTES = 6000;

/**
 * Validate a model-supplied eco_delegate argument object. Bounds only —
 * identity/authority fields are Host-minted and rejected if supplied.
 */
export function validateEcoDelegateCall(value: unknown): EcoDelegateCall {
  const v = value;
  if (!isObject(v)) throw new Error("ECO_INVALID_CALL");
  const allowed = [
    "operation",
    "path",
    "lineStart",
    "lineEnd",
    "content",
    "patch",
    "expectedOldHash",
    "reason",
    "runner",
    "args",
    "timeoutMs",
    "target",
    "line",
    "text",
    "instruction",
  ];
  if (!ECO_OPERATIONS.includes(v.operation as EcoOperation))
    throw new Error("ECO_UNKNOWN_OPERATION");
  for (const k of Object.keys(v))
    if (!allowed.includes(k)) throw new Error("ECO_UNKNOWN_ARGUMENT");
  const op = v.operation as EcoOperation;
  const out: Record<string, unknown> = { operation: op };
  if (v.path !== undefined) out.path = boundedText(v.path, 512, "ECO_PATH_DENIED");
  if (v.lineStart !== undefined)
    out.lineStart = boundedInt(v.lineStart, 1, 100000, "ECO_RANGE_DENIED");
  if (v.lineEnd !== undefined)
    out.lineEnd = boundedInt(v.lineEnd, 1, 100119, "ECO_RANGE_DENIED");
  if (v.content !== undefined)
    out.content = boundedText(v.content, 32768, "ECO_CONTENT_DENIED");
  if (v.patch !== undefined)
    out.patch = boundedText(v.patch, 65536, "ECO_PATCH_DENIED");
  if (v.expectedOldHash !== undefined) {
    const h = boundedText(v.expectedOldHash, 64, "ECO_HASH_DENIED");
    if (!/^[a-f0-9]{64}$/.test(h)) throw new Error("ECO_HASH_DENIED");
    out.expectedOldHash = h;
  }
  if (v.reason !== undefined)
    out.reason = boundedText(v.reason, 500, "ECO_REASON_DENIED");
  if (v.runner !== undefined) {
    if (!ECO_TEST_RUNNERS.includes(v.runner as EcoTestRunner))
      throw new Error("ECO_RUNNER_DENIED");
    out.runner = v.runner;
  }
  if (v.args !== undefined) {
    if (!Array.isArray(v.args) || v.args.length > 16)
      throw new Error("ECO_ARGS_DENIED");
    for (const a of v.args) {
      const s = boundedText(a, 256, "ECO_ARGS_DENIED");
      // Shell-free argv tokens only; metacharacters are rejected outright.
      if (!/^[A-Za-z0-9@_.,=:+\\/[\]{}()'~*?-]+$/i.test(s))
        throw new Error("ECO_ARGS_DENIED");
    }
    out.args = v.args;
  }
  if (v.timeoutMs !== undefined)
    out.timeoutMs = boundedInt(v.timeoutMs, 1000, ECO_TEST_MAX_TIMEOUT_MS, "ECO_TIMEOUT_DENIED");
  if (v.target !== undefined) {
    if (v.target !== "project" && v.target !== "file")
      throw new Error("ECO_VSCODE_TARGET_DENIED");
    out.target = v.target;
  }
  if (v.line !== undefined)
    out.line = boundedInt(v.line, 1, 1000000, "ECO_LINE_DENIED");
  if (v.text !== undefined)
    out.text = boundedText(v.text, 24000, "ECO_TEXT_DENIED");
  if (v.instruction !== undefined)
    out.instruction = boundedText(v.instruction, 2000, "ECO_INSTRUCTION_DENIED");
  // Per-operation required arguments.
  if (op === "read_file" && out.path === undefined)
    throw new Error("ECO_MISSING_ARGUMENT");
  if (op === "apply_patch") {
    if (out.path === undefined || out.patch === undefined || out.expectedOldHash === undefined)
      throw new Error("ECO_MISSING_ARGUMENT");
  }
  if (op === "write_file" && (out.path === undefined || out.content === undefined))
    throw new Error("ECO_MISSING_ARGUMENT");
  if (op === "run_test" && out.runner === undefined)
    throw new Error("ECO_MISSING_ARGUMENT");
  if (op === "vscode_open" && out.target === undefined)
    throw new Error("ECO_MISSING_ARGUMENT");
  if (op === "vscode_open" && out.target === "file" && out.path === undefined)
    throw new Error("ECO_MISSING_ARGUMENT");
  if (op === "compress" && out.text === undefined && out.path === undefined)
    throw new Error("ECO_MISSING_ARGUMENT");
  return out as unknown as EcoDelegateCall;
}

/**
 * Extract the planner's delegation block. Returns null when no block exists.
 * Throws on a malformed block so the failure is surfaced, never silently
 * executed or silently dropped.
 */
export function parseEcoDelegateBlock(text: string): unknown | null {
  if (typeof text !== "string" || !text.includes(ECO_BLOCK_LANG)) return null;
  const m = new RegExp(
    "```" + ECO_BLOCK_LANG + "[ \\t]*\\r?\\n([\\s\\S]*?)```",
  ).exec(text);
  if (!m) {
    // Language tag mentioned but no complete fence → malformed request.
    if (text.includes("```" + ECO_BLOCK_LANG)) throw new Error("ECO_BLOCK_MALFORMED");
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[1] as string);
  } catch {
    throw new Error("ECO_BLOCK_JSON");
  }
  return parsed;
}

/** Instruction part appended to a Muse turn when the bridge is ON. It is a
 * bounded turn-input part (official `turn/start` input), never a transcript
 * or assistant forgery. */
export function ecoDelegateInstruction(): string {
  return [
    "[MuxCode Eco delegation — available this turn]",
    "You may delegate at most " +
      ECO_MAX_DELEGATIONS_PER_TURN +
      " bounded subtask(s) to the local Eco executor.",
    "To delegate, output ONLY a fenced block and stop:",
    "```" + ECO_BLOCK_LANG,
    '{"operation":"read_file","path":"relative/path.ts","lineStart":1,"lineEnd":40}',
    "```",
    'Operations: read_file{path,lineStart,lineEnd} · apply_patch{path,patch,expectedOldHash,reason} · write_file{path,content,reason} · run_test{runner,args,timeoutMs} · windows_os_info{} · vscode_open{target:"project"|"file",path?,line?} · compress{text|path,instruction}',
    "After the block the host executes it and returns a `muxcode-eco-result` turn. You remain the planner: integrate the result and write the final answer yourself. Eco cannot delegate, switch provider, or run a shell.",
  ].join("\n");
}

/** Bounded prompt that carries one structured result back to the planner. */
export function ecoResultPrompt(result: EcoDelegationResult): string {
  const body = JSON.stringify(
    {
      delegationId: result.delegationId,
      status: result.status,
      operation: result.operation,
      data: result.data,
      summary: result.summary,
      error: result.error,
      truncated: result.truncated,
      rawOutputBytes: result.rawOutputBytes,
      returnedToPrimaryBytes: result.returnedToPrimaryBytes,
    },
    null,
    0,
  );
  return (
    "```" +
    "muxcode-eco-result\n" +
    body.slice(0, ECO_RESULT_MAX_BYTES) +
    "\n```\n" +
    "The bounded Eco delegation above has completed. Integrate it and continue as the planner; write the final answer yourself."
  );
}
