import { createHash, randomUUID } from "node:crypto";
import type { Tool } from "@github/copilot-sdk";
import {
  PROVIDER_TOOLS,
  invokeProviderTool,
  type ProviderWorkerContext,
  type ProviderWorkerHost,
} from "./provider-tools.js";
import { taskTerms } from "./provider-assist.js";
import { buildSupplement } from "./supplement.js";
import { projectPath } from "./owned-paths.js";
import { validateDelegatedTask } from "./worker.js";
import {
  SUPPLEMENT_LIMITS,
  type SupplementSource,
} from "../../muxboost/pass2-contracts.js";
import {
  resolveAdaptiveEcoCapabilities,
  type SavingsBundle,
  type SavingsDecisionProvider,
  type SavingsDecisionResult,
} from "../savings-decision.js";
import type { EcoCapability } from "../eco-tool-subset.js";
import type { RpcPeer } from "../providers/rpc.js";
import type { AdapterTurn } from "../providers/core.js";
import {
  buildConnectorTools,
  connectorToolJsonSchemas,
  isConnectorToolName,
  type ConnectorToolHost,
} from "../connector-tools.js";
export interface CopilotToolTrace {toolName:string;taskId:string;durationMs:number;status:string;sourceCount:number}

/** Canonical deterministic read-only assist surface (subset of PROVIDER_TOOLS). */
export const COPILOT_READ_TOOLS: readonly string[] = [
  "muxboost_search",
  "muxboost_outline",
  "muxboost_read",
];
const COPILOT_ALL_TOOLS: readonly string[] = PROVIDER_TOOLS.map((t) => t.name);

/**
 * Adaptive Savings bundle -> exact safe read-only GitHub assist surface.
 * The bridge is read-only by construction (every delegated task carries
 * allowMutation:false and bounded allowedTools): EDIT keeps the read
 * surface because GitHub mutates through its own native capabilities,
 * VERIFY/EDIT_VERIFY add the existing read-only analysis/verify worker,
 * and WINDOWS/VSCODE fall back to the read surface — this bridge has no
 * OS/connector capability. ALL is the un-narrowed bridge surface.
 */
export const COPILOT_SAVINGS_TOOLS: Readonly<
  Record<SavingsBundle, readonly string[]>
> = {
  NONE: [],
  READ: COPILOT_READ_TOOLS,
  EDIT: COPILOT_READ_TOOLS,
  EDIT_VERIFY: COPILOT_ALL_TOOLS,
  VERIFY: COPILOT_ALL_TOOLS,
  WINDOWS: COPILOT_READ_TOOLS,
  VSCODE: COPILOT_READ_TOOLS,
  ALL: COPILOT_ALL_TOOLS,
};

/**
 * Deterministic env-signal channel (MUXCODE_ECO_SESSION_CAPABILITIES)
 * mapped onto the read-only GitHub surface: 'test' adds the verify/analysis
 * worker; every other valid capability keeps the read surface (the helper
 * never mutates — GitHub mutates/tests natively). An empty/invalid signal
 * resolves to the full bridge surface, mirroring the ALL6 fallback law.
 */
export function copilotToolsForCapabilities(
  capabilities: readonly string[],
): readonly string[] {
  const tokens = capabilities.map((t) => t.trim()).filter((t) => t.length > 0);
  const known = new Set(["read", "write", "patch", "test", "windows", "vscode"]);
  const valid = tokens.filter((t) => known.has(t));
  if (tokens.length === 0 || valid.length === 0)
    return [...COPILOT_ALL_TOOLS];
  const names = new Set<string>();
  for (const token of valid)
    for (const name of token === "test" ? COPILOT_ALL_TOOLS : COPILOT_READ_TOOLS)
      names.add(name);
  return COPILOT_ALL_TOOLS.filter((n) => names.has(n));
}

export interface CopilotSavingsDeps {
  /** Canonical Eco toggles (same source the Muse/Codex paths read). */
  ecoSessionPrefs(): Promise<{ enabled: boolean; adaptiveSavings: boolean }>;
  /** Memoized Jev V0 provider (null when unwired). */
  jev(): SavingsDecisionProvider | null;
  /** Deterministic capability signal (MUXCODE_ECO_SESSION_CAPABILITIES). */
  envSignal(): readonly string[] | undefined;
}

/**
 * Bounded telemetry for the GitHub session-open surface decision — same
 * shape as the Eco exposure event, but names the actual read-only
 * muxboost_* tools exposed. Never carries prompt text or credentials.
 */
export function emitCopilotSavingsDecision(record: {
  readonly adaptiveSavingsEnabled: boolean;
  readonly decision: SavingsDecisionResult | null;
  readonly exposedToolNames: readonly string[];
  readonly promptSha256?: string;
  readonly promptBytes?: number;
}): void {
  try {
    const d = record.decision;
    process.stderr.write(
      JSON.stringify({
        event: "copilot_adaptive_savings_decision",
        adaptiveSavingsEnabled: record.adaptiveSavingsEnabled,
        decisionProvider: d?.provider ?? null,
        decisionModel: d?.model ?? null,
        decisionBundle: d?.bundle ?? null,
        decisionConfidence: d?.confidence ?? null,
        decisionLatencyMs: d?.latencyMs ?? null,
        decisionInputTokens: d?.inputTokens ?? null,
        decisionOutputTokens: d?.outputTokens ?? null,
        fallbackUsed: d?.fallbackUsed ?? false,
        fallbackReason: d?.fallbackReason ?? null,
        exposedToolNames: [...record.exposedToolNames],
        ...(record.promptSha256 !== undefined
          ? { promptSha256: record.promptSha256 }
          : {}),
        ...(record.promptBytes !== undefined
          ? { promptBytes: record.promptBytes }
          : {}),
      }) + "\n",
    );
  } catch {
    /* Telemetry must never block session-open. */
  }
}

/**
 * The Adaptive Savings exposure resolver for the GitHub bridge — the
 * ProviderWorkerHost.adaptiveTools implementation. Reuses the SAME
 * provider-neutral decision layer as the Muse/Codex paths (one bounded
 * pre-session Jev decision, ALL on any uncertainty); only the
 * bundle->tool-surface mapping is GitHub-specific. Returns undefined for
 * the ordinary full surface, [] for a valid NONE decision, else the exact
 * narrowed read-only subset.
 */
export function createCopilotSavingsResolver(
  deps: CopilotSavingsDeps,
): (input: { initialRequest?: string; signal?: AbortSignal }) => Promise<readonly string[] | undefined> {
  return async (input) => {
    const prefs = await deps.ecoSessionPrefs();
    const resolution = await resolveAdaptiveEcoCapabilities({
      ecoEnabled: prefs.enabled,
      adaptiveEnabled: prefs.adaptiveSavings,
      envSignal: deps.envSignal(),
      provider: prefs.adaptiveSavings ? deps.jev() : null,
      input,
      signal: input.signal,
    });
    if (resolution.decision === null)
      return resolution.explicitCapabilities === undefined
        ? undefined
        : copilotToolsForCapabilities(resolution.explicitCapabilities);
    const names = [...COPILOT_SAVINGS_TOOLS[resolution.decision.bundle]];
    const requestText = (input.initialRequest ?? "").trim();
    emitCopilotSavingsDecision({
      adaptiveSavingsEnabled: prefs.adaptiveSavings,
      decision: resolution.decision,
      exposedToolNames: names,
      ...(requestText !== ""
        ? {
            promptSha256: createHash("sha256")
              .update(requestText, "utf8")
              .digest("hex"),
            promptBytes: Buffer.byteLength(requestText, "utf8"),
          }
        : {}),
    });
    return names;
  };
}
export interface CopilotContextAssistInput {
  /** Native GitHub session id — the same value passed to session.send. */
  sessionId: string;
  /** Authorized project path bound to this provider session. */
  projectPath: string;
  /** The exact user request text for this turn. */
  text: string;
  /** Owning provider turn cancellation, never renderer-supplied. */
  signal?: AbortSignal;
}

/** A bounded, grounded LocalContextSupplement ready for same-turn injection. */
export interface CopilotContextAssist {
  textForProvider: string;
  byteCount: number;
  sourceCount: number;
  engineUsed: "deterministic" | "eco" | "high";
  durationMs: number;
  truncated: boolean;
}

/**
 * Bounded stderr telemetry for the pre-turn context assist — the same
 * channel and discipline as emitCopilotSavingsDecision: counts, ids and
 * a prompt sha256 only; never carries prompt or supplement content.
 */
export function emitCopilotContextAssist(record: {
  readonly sessionId: string;
  readonly status: string;
  readonly promptSha256: string;
  readonly engineUsed?: string;
  readonly supplementBytes?: number;
  readonly sourceCount?: number;
  readonly durationMs?: number;
  readonly truncated?: boolean;
  readonly surfaceToolCount?: number;
  readonly error?: string;
}): void {
  try {
    process.stderr.write(
      JSON.stringify({ event: "copilot_context_assist", ...record }) + "\n",
    );
  } catch {
    /* Telemetry must never block a provider turn. */
  }
}

/** Official SDK 1.0.13 declaration-only custom tools + pending-tool RPC on the existing owned transport. */
export class CopilotMuxBoostTools {
  private traces:CopilotToolTrace[]=[];
  constructor(readonly host: ProviderWorkerHost, readonly reviewerDiagnostic=false, readonly connectors?: ConnectorToolHost) {}
  diagnostics():CopilotToolTrace[]{return this.traces.map(t=>({...t}));}
  diagnosticSessionOptions():{availableTools:string[]}|undefined {
    return this.reviewerDiagnostic?{availableTools:PROVIDER_TOOLS.map(t=>t.name)}:undefined;
  }
  private trace(value:CopilotToolTrace):void {this.traces.push(value);this.traces=this.traces.slice(-32);}
  async registration(signal?: {
    initialRequest?: string;
    signal?: AbortSignal;
  }): Promise<Tool[] | undefined> {
    // defineTool is a declaration convenience. Importing the SDK barrel eagerly bundles
    // its second transport/native host. The official SDK accepts these same typed Tool
    // declarations directly; existing protocol-3 ownership remains the sole transport.
    if (!(await this.host.enabled())) return undefined;
    // Adaptive Savings (V0): the host may narrow this session-open's surface
    // to an exact read-only subset. undefined => ordinary full surface.
    const allowed = this.host.adaptiveTools
      ? await this.host.adaptiveTools(signal ?? {})
      : undefined;
    const tools =
      allowed === undefined
        ? PROVIDER_TOOLS
        : PROVIDER_TOOLS.filter((t) => allowed.includes(t.name));
    // Canonical provider-neutral connector tools ride the same dynamic
    // surface — one Host store, same approval law as every other surface.
    const connectorSpecs =
      this.connectors !== undefined ? connectorToolJsonSchemas() : [];
    const specs: Tool[] = [
      ...tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        skipPermission: true,
        defer: "never" as const,
      })),
      ...connectorSpecs.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        skipPermission: true,
        defer: "never" as const,
      })),
    ];
    return specs.length ? specs : undefined;
  }
  async respond(
    data: Record<string, any>,
    context: ProviderWorkerContext,
    peer: RpcPeer,
    sink: AdapterTurn,
    signal: AbortSignal,
    current: () => boolean,
    registered: readonly string[],
  ): Promise<void> {
    if (
      !current() ||
      signal.aborted ||
      typeof data.requestId !== "string" ||
      data.requestId.length > 200 ||
      typeof data.toolCallId !== "string" ||
      data.toolCallId.length > 200
    )
      return;
    const id = data.toolCallId;
    const title =
      data.toolName === "muxboost_worker"
        ? `MuxBoost · ${data.arguments?.profile === "HIGH" ? "High" : "Eco"} worker`
        : data.toolName === "muxboost_outline"
          ? "MuxBoost · code outline"
          : data.toolName === "muxboost_read"
            ? "MuxBoost · read"
            : data.arguments?.kind === "structure"
              ? "MuxBoost · structural search"
              : "MuxBoost · text search";
    const started = performance.now();
    let submitted=false;
    sink.activity?.({
      invocationId: id,
      kind: "generic",
      title,
      state: "running",
    });
    try {
      // Session-scoped authority: only names actually declared at
      // session.create may execute (a narrowed surface rejects the rest).
      if (!registered.includes(data.toolName))
        throw Error("MUXBOOST_NOT_REGISTERED");
      // Provider-neutral connector tools: same Host store, same bounded
      // result law. Mutations only stage plugin approval cards.
      if (isConnectorToolName(data.toolName)) {
        if (this.connectors === undefined) throw Error('UNKNOWN_MUXBOOST_TOOL');
        const scope = await this.host.resolve(context);
        const defs = buildConnectorTools({
          host: this.connectors,
          binding: {
            providerId: "copilot",
            conversationId: scope.conversationId,
            runId: context.turnId,
            hostSessionId: context.sessionId,
          },
        });
        const def = defs.find((d) => d.name === data.toolName);
        if (def === undefined) throw Error('UNKNOWN_MUXBOOST_TOOL');
        const result = await def.handle(
          typeof data.arguments === 'object' && data.arguments !== null
            ? data.arguments
            : {},
        );
        const text = result.content
          .map((c) =>
            (c as { type?: string }).type === 'text'
              ? String((c as { text?: string }).text ?? '')
              : '',
          )
          .join('\n')
          .slice(0, 60_000);
        if (!current() || signal.aborted) return;
        this.trace({toolName:data.toolName,taskId:'connector',durationMs:performance.now()-started,status:result.isError===true?'FAILED':'OK',sourceCount:0});
        submitted=true;
        await peer.call("session.tools.handlePendingToolCall", {
          sessionId: context.sessionId,
          requestId: data.requestId,
          result: text,
        });
        return;
      }
      if(!PROVIDER_TOOLS.some(t=>t.name===data.toolName))throw Error('UNKNOWN_MUXBOOST_TOOL');
      const result = await invokeProviderTool(
        this.host,
        data.toolName,
        data.arguments,
        context,
        signal,
      );
      if (!current() || signal.aborted) return;
      this.trace({toolName:data.toolName,taskId:result.taskId,durationMs:result.durationMs,status:result.status,sourceCount:result.sources.length});
      if (!(await this.host.enabled())) throw Error("MUXBOOST_OFF");
      if (!current() || signal.aborted) return;
      // The local task is complete now. The CLI may publish external_tool.completed
      // (and abort its controller) before the response RPC promise acknowledges.
      if (current() && !signal.aborted)
        sink.activity?.({
          invocationId: id,
          kind: "generic",
          title,
          state: result.status === "OK" ? "completed" : "failed",
          output: `${result.status} · ${Math.round(result.durationMs)} ms · ${result.sources.length} sources\n${result.summary}`,
        });
      submitted=true;
      await peer.call("session.tools.handlePendingToolCall", {
        sessionId: context.sessionId,
        requestId: data.requestId,
        result: JSON.stringify(result),
      });
    } catch {
      if (!current() || signal.aborted) return;
      this.trace({toolName:PROVIDER_TOOLS.some(t=>t.name===data.toolName)?data.toolName:'rejected',taskId:'unaccepted',durationMs:performance.now()-started,status:submitted?'DELIVERY_UNCERTAIN':'REJECTED',sourceCount:0});
      if(!submitted)await peer
        .call("session.tools.handlePendingToolCall", {
          sessionId: context.sessionId,
          requestId: data.requestId,
          error: "MuxBoost unavailable or delegated arguments rejected.",
        })
        .catch(() => undefined);
      if (current())
        sink.activity?.({
          invocationId: id,
          kind: "generic",
          title,
          state: "failed",
          output: `Unavailable · ${Math.round(performance.now() - started)} ms`,
        });
    }
  }
  /**
   * Adaptive Savings pre-turn context assist. Reuses the SAME
   * SavingsDecisionProvider/Jev surface decision for THIS turn's request
   * (undefined surface => assist off or bypassed; [] => a confident NONE
   * bundle — both keep the ordinary request), gathers bounded grounded
   * current-source evidence through the existing delegated read-only
   * worker (CONTEXT_PREP, deterministic profile, allowMutation:false),
   * and wraps it in the canonical LocalContextSupplement under the eco
   * byte budget. Returns undefined — the byte-identical ordinary request
   * — whenever assist is off, the bundle is NONE, preparation fails or
   * times out, or no grounded source exists.
   */
  async turnContext(
    input: CopilotContextAssistInput,
  ): Promise<CopilotContextAssist | undefined> {
    const promptSha256 = createHash("sha256")
      .update(input.text, "utf8")
      .digest("hex");
    const emit = (status: string, extra: Record<string, unknown> = {}) =>
      emitCopilotContextAssist({
        sessionId: input.sessionId,
        status,
        promptSha256,
        ...extra,
      });
    try {
      input.signal?.throwIfAborted();
      if (!(await this.host.enabled())) return emit("disabled"), undefined;
      input.signal?.throwIfAborted();
      const surface = this.host.adaptiveTools
        ? await this.host.adaptiveTools({ initialRequest: input.text, signal: input.signal })
        : undefined;
      input.signal?.throwIfAborted();
      if (surface === undefined || surface.length === 0)
        return (
          emit(surface === undefined ? "savings_inactive" : "none_bundle"),
          undefined
        );
      const terms = taskTerms(input.text);
      if (!terms.length) return emit("no_terms"), undefined;
      const scope = await this.host.resolve({
        providerId: "copilot",
        sessionId: input.sessionId,
        turnId: "pre-turn",
        projectPath: input.projectPath,
      });
      input.signal?.throwIfAborted();
      // Explicitly named files are read directly when they exist inside the
      // authorized project (same containment law as read_file_range);
      // unverified mentions are dropped rather than aborting the worker.
      const verifiedPaths: string[] = [];
      for (const mention of [
        ...new Set(
          input.text.match(
            /(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:tsx?|jsx?|py|rs|go|md|json|css|txt|log|ya?ml|toml|csv|ini|sh|ps1)\b/g,
          ) ?? [],
        ),
      ].slice(0, 4)) {
        input.signal?.throwIfAborted();
        if (verifiedPaths.length >= 3) break;
        try {
          verifiedPaths.push(
            (await projectPath(input.projectPath, mention)).relative,
          );
        } catch {
          /* Missing or out-of-scope mention — the query still applies. */
        }
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
      const started = performance.now();
      try {
        const result = await this.host.execute(
          validateDelegatedTask({
            version: 1,
            taskId: randomUUID(),
            providerId: "copilot",
            conversationId: scope.conversationId,
            turnId: "pre-turn",
            operation: "CONTEXT_PREP",
            profile: "DETERMINISTIC",
            instruction:
              "Gather bounded current-project context for the user request.",
            projectId: scope.projectId,
            inputs: {
              ...(verifiedPaths.length ? { paths: verifiedPaths } : {}),
              query: terms
                .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                .join("|"),
            },
            sourceBudget: SUPPLEMENT_LIMITS.eco.bytes - 1024,
            outputBudget: 6000,
            allowedTools: ["search_repo", "read_file_range"],
            allowMutation: false,
            createdAt: new Date().toISOString(),
          }),
          signal,
        );
        signal.throwIfAborted();
        if (result.status !== "OK")
          return (
            emit("worker_" + result.status.toLowerCase(), {
              error: result.error ?? undefined,
            }),
            undefined
          );
        const seen = new Set<string>();
        const sources: SupplementSource[] = result.facts
          .filter(
            (f) =>
              typeof f.sourceRef === "number" && result.sources[f.sourceRef],
          )
          .map((f) => ({
            ...result.sources[f.sourceRef as number],
            text: f.text,
            authority: "current-source",
          }))
          .filter((s) => {
            const key = `${s.path}:${s.lineStart}-${s.lineEnd}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        if (!sources.length) return emit("no_sources"), undefined;
        const supplement = buildSupplement({
          taskOriginal: input.text,
          mode: "eco",
          engineUsed: result.engineUsed,
          sources,
          memory: [],
        });
        if (
          !supplement.sources.length ||
          supplement.byteCount <= 0 ||
          supplement.byteCount > SUPPLEMENT_LIMITS.eco.bytes
        )
          return emit("invalid_supplement"), undefined;
        const durationMs = Math.round(performance.now() - started);
        emit("injected", {
          engineUsed: result.engineUsed,
          supplementBytes: supplement.byteCount,
          sourceCount: supplement.sources.length,
          durationMs,
          truncated: supplement.truncated,
          surfaceToolCount: surface.length,
        });
        return {
          textForProvider: supplement.textForProvider,
          byteCount: supplement.byteCount,
          sourceCount: supplement.sources.length,
          engineUsed: result.engineUsed,
          durationMs,
          truncated: supplement.truncated,
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      emit("error", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
