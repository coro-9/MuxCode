// Live Muse→Eco MCP tool surface (beta.13.8).
//
// The REAL live Meta Muse surface is the session-scoped MCP server
// ('muxcode-eco', stdio child of the official host). This module builds the
// full bounded tool set on top of the SAME TrustedEcoExecutor, SAME
// canonical contracts, and SAME MuxBoostLocalActionAuthority as the
// coordinator fenced-block bridge. No filesystem/process/Windows/VS Code
// logic is reimplemented here.
//
// Approval: the official host approval-gates every MCP tool call (proven
// live in beta.13.7). Mutations additionally flow through the real
// authority: its parked diff card is translated 1:1 into an approval if
// and only if the card matches the currently executing host-approved call
// (same action + project-bound path); anything else is never settled by
// this surface. No standing pre-approval, no self-approval beyond the
// host's gate. Policy 'readonly' denies before any card.
//
// Cancellation: each handler binds the MCP request's AbortSignal
// (extra.signal) into the EcoExecutionScope, so a primary stop aborts the
// subordinate action and late results never resolve.
//
// Telemetry: every call emits eco.requested/started/tool.started/
// tool.completed/completed/failed/cancelled JSON lines on stderr with the
// delegation binding; the executor seals byte counts, wall time, status,
// and provenance (null numerics stay null). The host additionally persists
// the tool record (proven beta.13.7 surface behavior).

import { randomUUID } from "node:crypto";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { z } from "zod";
import {
  TrustedEcoExecutor,
  resolveEcoReadTarget,
  type EcoExecutionScope,
  type EcoVscodeOpener,
} from "./muxboost/eco-executor.js";
import type { MuxBoostLocalActionAuthority } from "./muxboost/local-action-authority.js";
import {
  ECO_OPERATION_CLASS,
  validateEcoDelegateCall,
  type EcoDelegateCall,
  type EcoDelegationBinding,
  type EcoDelegationResult,
  type EcoOperation,
} from "../muxboost/eco-contracts.js";
import {
  detectLocalTool,
  fillArgv,
  runLocalTool,
} from "./plugins/local.js";
import {
  pluginConnector,
  pluginLocalTool,
} from "@muse-code-desktop/shared-contracts";

export const ECO_MCP_TOOL_NAMES = [
  "eco_read_file",
  "eco_write_file",
  "eco_patch_file",
  "eco_run_test",
  "eco_windows_os_info",
  "eco_vscode_open",
] as const;
export type EcoMcpToolName = (typeof ECO_MCP_TOOL_NAMES)[number];

export interface EcoMcpContext {
  readonly projectRoot: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly providerId: "muse" | "codex";
  readonly generation: string;
  /** Session approval posture; 'ask' keeps host-card + matched-settle. */
  readonly approvalMode: "ask" | "auto" | "full" | "readonly";
  /**
   * True (default) when the calling host already approval-gated each tool
   * call (the MCP path): a parked mutation card is then settled 1:1 for the
   * live call. False for surfaces where the parked card itself is the user
   * approval (the Codex dynamic-tools bridge surfaces it through the
   * provider approval channel and never self-settles).
   */
  readonly hostApprovedCalls?: boolean;
}

export interface EcoMcpTelemetrySink {
  (event: Record<string, unknown>): void;
}

export interface EcoMcpDeps {
  readonly executor: TrustedEcoExecutor;
  readonly authority: MuxBoostLocalActionAuthority;
  readonly vscode: EcoVscodeOpener;
  readonly onEvent: EcoMcpTelemetrySink;
}

export interface EcoMcpCallSite {
  readonly signal: RequestHandlerExtra<ServerRequest, ServerNotification>["signal"];
  /** False when the owning session/turn is known stopped or moved on. */
  readonly live: () => boolean;
  /** Transport session id supplied by the host, when present. */
  readonly hostSessionId?: string;
}

export interface EcoMcpToolDef {
  readonly name: EcoMcpToolName;
  readonly description: string;
  readonly schema: Record<string, z.ZodTypeAny>;
  readonly handle: (
    args: Record<string, unknown>,
    call: EcoMcpCallSite,
  ) => Promise<CallToolResult>;
}

function stampNow(): string {
  return new Date().toISOString();
}

/** Canonical VS Code opener: the connector spec, executed in-process. */
export function createVscodeOpener(hooks?: {
  readonly detect?: typeof detectLocalTool;
  readonly run?: typeof runLocalTool;
}): EcoVscodeOpener {
  const detect = hooks?.detect ?? detectLocalTool;
  const runTool = hooks?.run ?? runLocalTool;
  const descriptor = pluginConnector("vscode");
  const spec = descriptor.local;
  if (spec === undefined) throw new Error("ECO_VSCODE_UNAVAILABLE");
  let cachedExe: string | null = null;
  const exe = (): string => {
    if (cachedExe !== null) return cachedExe;
    const det = detect(spec);
    if (!det.installed || det.exe === undefined) throw new Error("ECO_VSCODE_UNAVAILABLE");
    cachedExe = det.exe;
    return cachedExe;
  };
  const launch = async (toolName: string, args: Record<string, string | number>, signal: AbortSignal): Promise<void> => {
    if (signal.aborted) throw new Error("ECO_CANCELLED");
    // The canonical connector tool object: argv template, executable set,
    // and launchMode (gui_fire_and_forget per the connector spec) all come
    // from here — never a hand-built command line.
    const tool = pluginLocalTool("vscode", toolName);
    const argv = fillArgv(tool, exe(), args);
    // argv[0] is the {exe} slot. GUI-mode runLocalTool resolves on launch
    // success (spawn-ok + grace survival or handoff exit 0) and rejects on
    // spawn/early-startup failure — any resolve is success.
    try {
      await runTool(argv[0] as string, argv.slice(1), tool);
    } catch {
      throw new Error("ECO_VSCODE_FAILED");
    }
  };
  return {
    openProject: async (projectPath, signal) => {
      await launch("open_project", { path: projectPath }, signal);
      return { opened: true as const };
    },
    openFile: async (projectPath, relativePath, line, signal) => {
      const base =
        projectPath.endsWith("/") || projectPath.endsWith("\\") ? projectPath.slice(0, -1) : projectPath;
      const location = `${base}\\${relativePath.replace(/\//g, "\\")}${line !== undefined ? `:${line}` : ""}`;
      await launch("open_file", { location }, signal);
      return { opened: true as const };
    },
  };
}

/**
 * Host-card approval translation. The official host approval-gates the MCP
 * tool call itself; when the authority parks the matching diff card for the
 * live call, settle exactly that card as user-approved. Cards for any other
 * action/path are never touched; stale settles are ignored (decide() also
 * enforces binding equality and throws on mismatch).
 */
export function settleMatchingCard(
  authority: MuxBoostLocalActionAuthority,
  operation: "write_file" | "apply_patch",
  relativePath: string,
): void {
  for (const card of authority.approvals()) {
    if (card.binding.action !== (operation === "write_file" ? "WRITE_FILE" : "APPLY_PATCH")) continue;
    if (card.binding.relativePath !== relativePath) continue;
    try {
      authority.decide({ ...card.binding }, "approve");
    } catch {
      /* Already settled, stale, or mismatched: never force it. */
    }
  }
}

const OK_PREFIX: Record<EcoOperation, string> = {
  read_file: "ECO_READ_OK",
  write_file: "ECO_WRITE_OK",
  apply_patch: "ECO_PATCH_OK",
  run_test: "ECO_TEST_OK",
  windows_os_info: "ECO_OSINFO_OK",
  vscode_open: "ECO_VSCODE_OK",
  compress: "ECO_COMPRESS_OK",
};

function renderResultText(result: EcoDelegationResult): string {
  const d = result.data as Record<string, unknown>;
  switch (result.operation) {
    case "read_file":
      return `${OK_PREFIX.read_file} path=${String(d["path"] ?? "")}\n${typeof d["text"] === "string" ? (d["text"] as string) : ""}`;
    case "write_file":
    case "apply_patch":
      return `${result.operation === "write_file" ? OK_PREFIX.write_file : OK_PREFIX.apply_patch} path=${String(d["path"] ?? "")} added=${String(d["added"] ?? 0)} removed=${String(d["removed"] ?? 0)} newHash=${String(d["newHash"] ?? "")}`;
    case "run_test":
      return `${OK_PREFIX.run_test} runner=${String(d["runner"] ?? "")} exe=${String(d["resolvedExecutable"] ?? "")} exit=${String(d["exitCode"] ?? "?")}${d["timedOut"] === true ? " timeout" : ""}\n${typeof d["output"] === "string" ? (d["output"] as string) : ""}`;
    case "windows_os_info":
      return `${OK_PREFIX.windows_os_info} Caption=${String(d["Caption"] ?? "")} Version=${String(d["Version"] ?? "")} BuildNumber=${String(d["BuildNumber"] ?? "")}`;
    case "vscode_open":
      return `${OK_PREFIX.vscode_open} target=${String(d["target"] ?? "")}${d["path"] !== undefined ? ` path=${String(d["path"])}` : ""}`;
    default:
      return `${OK_PREFIX.compress} ${result.summary}`;
  }
}

export function buildEcoMcpTools(deps: EcoMcpDeps, ctx: EcoMcpContext): EcoMcpToolDef[] {
  if (ctx.approvalMode === "readonly") {
    deps.authority.setPolicy(ctx.conversationId, "readonly");
  } else if (ctx.approvalMode === "auto" || ctx.approvalMode === "full") {
    deps.authority.setPolicy(ctx.conversationId, ctx.approvalMode);
  }

  const runOp = async (
    name: EcoMcpToolName,
    rawCall: Record<string, unknown>,
    call: EcoMcpCallSite,
  ): Promise<CallToolResult> => {
    const requestedAt = stampNow();
    const operation = rawCall["operation"] as EcoOperation;
    const delegationId = randomUUID();
    const parentRunId = randomUUID();
    const binding: EcoDelegationBinding = {
      delegationId,
      conversationId: ctx.conversationId,
      parentRunId,
      providerId: ctx.providerId,
      generation: Number(ctx.generation) || 0,
      projectId: ctx.projectId,
      operationClass: ECO_OPERATION_CLASS[operation],
      createdAt: requestedAt,
    };
    const base = {
      delegationId,
      parentRunId,
      conversationId: ctx.conversationId,
      projectId: ctx.projectId,
      operation,
      operationClass: binding.operationClass,
      ...(call.hostSessionId !== undefined ? { hostSessionId: call.hostSessionId } : {}),
    };
    deps.onEvent({ event: "eco.requested", ...base, stamp: requestedAt });
    const controller = new AbortController();
    const forward = (): void => controller.abort();
    // An already-aborted MCP signal never re-fires: forward it immediately so
    // a pre-cancelled call fences before any executor, spawn, or approval.
    if (call.signal.aborted) controller.abort();
    else call.signal.addEventListener("abort", forward, { once: true });
    const live = (): boolean => !controller.signal.aborted && !call.signal.aborted && call.live();
    const scope: EcoExecutionScope = {
      conversationId: ctx.conversationId,
      runId: parentRunId,
      generation: ctx.generation,
      signal: controller.signal,
      current: live,
    };
    deps.onEvent({ event: "eco.started", ...base, stamp: stampNow() });
    deps.onEvent({ event: "eco.tool.started", ...base, stamp: stampNow() });
    try {
      // Single validation source for every live op: raw shell-shaped input
      // dies here, before any executor, spawn, or approval is touched.
      const validated: EcoDelegateCall = validateEcoDelegateCall(rawCall);
      // Mutations translate the host's tool-call approval into the parked
      // authority card (exact action+path match only; see settleMatchingCard).
      const needsSettle = validated.operation === "write_file" || validated.operation === "apply_patch";
      const settleTimer =
        needsSettle &&
        ctx.approvalMode === "ask" &&
        ctx.hostApprovedCalls !== false
          ? setInterval(
              () => settleMatchingCard(deps.authority, validated.operation as "write_file" | "apply_patch", String(validated.path ?? "")),
              25,
            )
          : undefined;
      try {
        const result = await deps.executor.execute(validated, binding, scope);
        if (controller.signal.aborted || !call.live()) {
          deps.onEvent({ event: "eco.cancelled", ...base, stamp: stampNow() });
          return { content: [{ type: "text" as const, text: "ECO_CANCELLED" }], isError: true };
        }
        const t = result.telemetry as unknown as Record<string, unknown>;
        deps.onEvent({ event: "eco.tool.completed", ...base, status: result.status, stamp: stampNow(), telemetry: t });
        const done = result.status === "OK" ? "eco.completed" : result.status === "CANCELLED" ? "eco.cancelled" : result.status === "DENIED" ? "eco.failed" : "eco.failed";
        deps.onEvent({ event: done, ...base, status: result.status, stamp: stampNow(), telemetry: t });
        if (result.status !== "OK") {
          // A failing test must stay a failure (never OK) AND still carry
          // its bounded evidence: without the failure output the planner
          // cannot diagnose anything. Other operations keep the bare code.
          let text = `ECO_DENIED ${result.error ?? result.status}`;
          if (operation === "run_test") {
            const out = (result.data as Record<string, unknown>)["output"];
            if (typeof out === "string" && out !== "") text += `\n${out}`;
          }
          return {
            content: [{ type: "text" as const, text }],
            isError: true,
          };
        }
        // The bounded result returns to Muse (the MCP caller) for its final
        // answer — never directly to the user.
        return { content: [{ type: "text" as const, text: renderResultText(result) }] };
      } finally {
        if (settleTimer !== undefined) clearInterval(settleTimer);
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : String(err);
      const cancelled = code === "ECO_CANCELLED" || controller.signal.aborted || !call.live();
      deps.onEvent({ event: cancelled ? "eco.cancelled" : "eco.failed", ...base, code, stamp: stampNow() });
      return {
        content: [{ type: "text" as const, text: `${cancelled ? "ECO_CANCELLED" : "ECO_DENIED"} ${code}` }],
        isError: true,
      };
    } finally {
      call.signal.removeEventListener("abort", forward);
    }
  };

  const wrap = (name: EcoMcpToolName, operation: EcoOperation) =>
    async (args: Record<string, unknown>, call: EcoMcpCallSite): Promise<CallToolResult> =>
      runOp(name, { ...args, operation }, call);

  const boundedInt = (desc: string): z.ZodOptional<z.ZodNumber> =>
    z.number().int().min(1).max(100000).optional().describe(desc);

  return [
    {
      name: "eco_read_file",
      description:
        "Read a project-root-bounded file through the trusted Eco reader (bounded lines/bytes; absolute paths, escapes, and blocked segments are denied). Returns the file text.",
      schema: {
        path: z.string().min(1).max(512).describe("Project-relative file path (POSIX or Windows separators)"),
        lineStart: boundedInt("First line (1-based, default 1)"),
        lineEnd: boundedInt("Last line inclusive (default: end of capped range)"),
      },
      handle: wrap("eco_read_file", "read_file"),
    },
    {
      name: "eco_write_file",
      description:
        "Write (create or replace) a project-root-bounded text file through the trusted Eco executor with the shared approval authority (host approval card + project fence + protected paths). Returns evidence, not the file.",
      schema: {
        path: z.string().min(1).max(512).describe("Project-relative file path"),
        content: z.string().min(1).max(32768).describe("Full replacement text content"),
        reason: z.string().min(1).max(500).describe("Why this write is needed (recorded on the approval card)"),
      },
      handle: wrap("eco_write_file", "write_file"),
    },
    {
      name: "eco_patch_file",
      description:
        "Apply a unified-diff patch to a project-root-bounded text file through the trusted Eco executor with the shared approval authority (mutation base-hash guard + host approval card + project fence). Returns evidence.",
      schema: {
        path: z.string().min(1).max(512).describe("Project-relative file path"),
        patch: z.string().min(1).max(65536).describe("Unified diff to apply"),
        expectedOldHash: z.string().min(1).max(256).describe("Base-hash guard: patch applies only onto this content hash"),
        reason: z.string().min(1).max(500).describe("Why this patch is needed (recorded on the approval card)"),
      },
      handle: wrap("eco_patch_file", "apply_patch"),
    },
    {
      name: "eco_run_test",
      description:
        "Run a bounded test command through the trusted Eco executor: allowlisted runner + structured argv only (never a shell string), fixed project cwd, timeout, output cap. Returns exit code and capped output.",
      schema: {
        runner: z.enum(["node", "npm", "npx", "python", "pytest", "go", "cargo", "deno", "bun", "dotnet"]).describe("Allowlisted test runner"),
        args: z.array(z.string().min(1).max(512)).max(32).optional().describe("Structured argv tokens (no shell, no -e/-c evaluators)"),
        timeoutMs: z.number().int().min(1000).max(120000).optional().describe("Timeout in ms (default and max 120000)"),
      },
      handle: wrap("eco_run_test", "run_test"),
    },
    {
      name: "eco_windows_os_info",
      description:
        "Read Windows OS metadata through the trusted Eco executor: one fixed Host-owned query returning exactly Caption, Version, BuildNumber. No model-supplied script.",
      schema: {},
      handle: wrap("eco_windows_os_info", "windows_os_info"),
    },
    {
      name: "eco_vscode_open",
      description:
        "Open the project or a project file in VS Code through the official code CLI (detected executable, fixed argv, timeout). File targets stay inside the project root.",
      schema: {
        target: z.enum(["project", "file"]).describe("Open the project folder or a single file"),
        path: z.string().min(1).max(512).optional().describe("Project-relative file path (required for target=file)"),
        line: z.number().int().min(1).max(1000000).optional().describe("Line to reveal (file target only)"),
      },
      handle: wrap("eco_vscode_open", "vscode_open"),
    },
  ];
}

/** Resolve a VS Code file target inside the root before opening (shared resolver). */
export function resolveVscodeTarget(root: string, relPath: string): string {
  return resolveEcoReadTarget(root, relPath);
}
