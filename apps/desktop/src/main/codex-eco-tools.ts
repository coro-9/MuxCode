// OpenAI Codex Adaptive Savings bridge (official dynamic-tools surface).
//
// The bundled Codex App Server (0.153.4, experimental API) exposes
// thread/start.dynamicTools + the item/tool/call server request. This
// module binds that official surface to the SAME trusted Eco stack the
// Muse path uses: resolveAdaptiveEcoCapabilities (one bounded Jev
// decision per session-open) -> resolveEcoSessionPolicy (closed
// capability vocabulary, ALL6 on uncertainty) -> buildEcoMcpTools
// (canonical bounded tool declarations) -> TrustedEcoExecutor +
// MuxBoostLocalActionAuthority (the shared mutation authority).
//
// Ownership law matches the Meta bridge: Codex stays the planner and
// final-answer owner; helper work executes inside the owning thread/turn
// with the run's liveness fence; parked authority cards surface through
// the ordinary provider approval channel and are decided by the user —
// this surface never self-approves (hostApprovedCalls: false). No
// filesystem/process logic is reimplemented here and no model prose is
// parsed as commands.

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  buildEcoMcpTools,
  type EcoMcpContext,
  type EcoMcpDeps,
} from "./eco-mcp-tools.js";
import {
  TrustedEcoExecutor,
  type EcoVscodeOpener,
} from "./muxboost/eco-executor.js";
import { MuxBoostLocalActionAuthority } from "./muxboost/local-action-authority.js";
import {
  emitEcoSessionToolExposure,
  resolveEcoSessionPolicy,
} from "./eco-tool-subset.js";
import {
  emitAdaptiveSavingsDecision,
  resolveAdaptiveEcoCapabilities,
  SAVINGS_BUNDLE_CAPABILITIES,
  type SavingsDecisionProvider,
} from "./savings-decision.js";
import type { LocalActionApproval } from "../muxboost/local-action-contracts.js";
import {
  buildConnectorTools,
  type ConnectorToolHost,
} from "./connector-tools.js";

/** Official FunctionDynamicToolSpec wire shape (thread/start.dynamicTools). */
export interface CodexDynamicToolSpec {
  readonly type: "function";
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/** One parked authority card translated for the provider approval channel. */
export interface CodexEcoApprovalCard {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
}

export interface CodexEcoToolCallSite {
  readonly signal: AbortSignal;
  /** False once the owning run/turn stopped, moved on, or changed generation. */
  readonly live: () => boolean;
  /** Owning Codex thread id (telemetry correlation only). */
  readonly hostSessionId?: string;
}

export interface CodexEcoSurface {
  /** Serialized dynamicTools for thread/start ([] never reaches the wire). */
  readonly tools: readonly CodexDynamicToolSpec[];
  /** Execute one item/tool/call against the bounded Eco surface. */
  handle(
    tool: string,
    args: unknown,
    call: CodexEcoToolCallSite,
  ): Promise<{ success: boolean; text: string }>;
  /** Subscribe to parked mutation cards; fires for cards parked so far too. */
  onCard(fn: (card: CodexEcoApprovalCard) => void): () => void;
  /** Decide a surfaced card. false => unknown/stale card. */
  decide(key: string, choice: "approve" | "deny"): boolean;
  /** Sync the conversation's product approval mode into the shared authority. */
  setApprovalMode(mode: "ask" | "auto" | "full" | "readonly"): void;
  dispose(): void;
}

export interface CodexEcoToolsHost {
  /**
   * Resolve the Adaptive Savings tool surface for ONE fresh thread. null =>
   * plain thread/start (Eco OFF or a valid high-confidence NONE decision).
   * Resumed threads never resolve a surface (thread/resume has no
   * dynamicTools field in the 0.153.4 schema).
   */
  resolveThreadTools(input: {
    readonly projectPath: string;
    readonly initialRequest?: string;
    readonly approvalMode: "ask" | "auto" | "full" | "readonly";
    /** Provider connection generation sampled at session-open. */
    readonly generation: number;
  }): Promise<CodexEcoSurface | null>;
}

export interface CodexEcoToolsDeps {
  /** Canonical Eco product toggles (same source the Muse path reads). */
  ecoSessionPrefs(): Promise<{ enabled: boolean; adaptiveSavings: boolean }>;
  /** Synchronous MAIN admission fence, also consulted after parked approval. */
  ecoLive(): boolean;
  /** Memoized Jev V0 provider (null when unwired). */
  jev(): SavingsDecisionProvider | null;
  /** Deterministic capability signal (MUXCODE_ECO_SESSION_CAPABILITIES). */
  envSignal(): readonly string[] | undefined;
  /** Existing VS Code connector opener (official code CLI). */
  vscode: EcoVscodeOpener;
  /** Bounded JSON telemetry sink (stderr channel, same as the MCP server). */
  onEvent(event: Record<string, unknown>): void;
  /**
   * Provider-neutral plugin connector store (REAL_CONNECTOR_ONBOARDING):
   * when present, the SAME canonical connector tools (plugin_list/read/
   * write, local_tool_info/run) join this thread's dynamic surface —
   * mutations stage ordinary plugin approval cards, never self-approve.
   */
  connectors?: ConnectorToolHost;
}

const CARD_KEY_PREFIX = "eco-card:";

export function createCodexEcoToolsHost(deps: CodexEcoToolsDeps): CodexEcoToolsHost {
  return {
    resolveThreadTools: async (input) => {
      const prefs = await deps.ecoSessionPrefs();
      if (!prefs.enabled) return null;
      // One bounded pre-session decision, identical gate to the Muse path:
      // Adaptive OFF or a deterministic env signal short-circuits the Jev
      // call; every uncertainty resolves to ALL6 upstream of this point.
      const resolution = await resolveAdaptiveEcoCapabilities({
        ecoEnabled: prefs.enabled,
        adaptiveEnabled: prefs.adaptiveSavings,
        envSignal: deps.envSignal(),
        provider: prefs.adaptiveSavings ? deps.jev() : null,
        input:
          input.initialRequest !== undefined
            ? { initialRequest: input.initialRequest }
            : undefined,
      });
      if (resolution.decision !== null) {
        const requestText = (input.initialRequest ?? "").trim();
        emitAdaptiveSavingsDecision({
          adaptiveSavingsEnabled: prefs.adaptiveSavings,
          decision: resolution.decision,
          resolvedCapabilities:
            SAVINGS_BUNDLE_CAPABILITIES[resolution.decision.bundle],
          ...(requestText !== ""
            ? {
                promptSha256: createHash("sha256")
                  .update(requestText, "utf8")
                  .digest("hex"),
                promptBytes: Buffer.byteLength(requestText, "utf8"),
              }
            : {}),
        });
      }
      if (resolution.suppressEcoServer) {
        deps.onEvent({
          event: "codex_eco_surface",
          suppressed: true,
          reason: "adaptive-none",
        });
        return null;
      }
      if (!deps.ecoLive()) return null;
      const policy = resolveEcoSessionPolicy({
        ecoEnabled: true,
        projectPresent: true,
        explicitCapabilities: resolution.explicitCapabilities,
      });
      emitEcoSessionToolExposure(policy, policy.toolNames);
      if (policy.toolNames.length === 0) return null;

      // Single-root confinement, same shape as the Eco MCP server child:
      // the thread's project root is the only authorized project.
      const projectId = `codex-eco:${randomUUID()}`;
      const conversationId = projectId;
      const resolveProject = async (id: string): Promise<string> => {
        if (id !== projectId) throw new Error("ECO_PROJECT_DENIED");
        return input.projectPath;
      };
      const surfaced = new Set<string>();
      const listeners = new Set<(card: CodexEcoApprovalCard) => void>();
      const cards = new Map<string, LocalActionApproval>();
      let authority!: MuxBoostLocalActionAuthority;
      const publish = (): void => {
        for (const card of authority.approvals()) {
          const key = CARD_KEY_PREFIX + card.binding.approvalId;
          if (surfaced.has(key)) continue;
          surfaced.add(key);
          cards.set(key, card);
          const detail = `${card.reason}\n\n${card.diff}`.slice(0, 4000);
          for (const fn of listeners) {
            try {
              fn({ key, title: "Eco file change", detail });
            } catch {
              /* Observer isolation: the card stays parked regardless. */
            }
          }
        }
      };
      authority = new MuxBoostLocalActionAuthority(resolveProject, [], publish);
      const executor = new TrustedEcoExecutor({
        resolveProject,
        actions: authority,
        vscode: deps.vscode,
      });
      const ctx: EcoMcpContext = {
        projectRoot: input.projectPath,
        projectId,
        conversationId,
        providerId: "codex",
        generation: String(input.generation),
        approvalMode: input.approvalMode,
        // The app-server does not pre-approve dynamic tool calls; the parked
        // authority card IS the user approval, surfaced through the provider
        // approval channel. Never auto-settle it for this surface.
        hostApprovedCalls: false,
      };
      const ecoDeps: EcoMcpDeps = {
        executor,
        authority,
        vscode: deps.vscode,
        onEvent: deps.onEvent,
      };
      const defs = buildEcoMcpTools(ecoDeps, ctx).filter((d) =>
        (policy.toolNames as readonly string[]).includes(d.name),
      );
      // Canonical provider-neutral connector tools ride the same dynamic
      // surface — one Host store, same approval law as every other surface.
      const connectorDefs =
        deps.connectors !== undefined
          ? buildConnectorTools({
              host: deps.connectors,
              binding: {
                providerId: "codex",
                conversationId,
                generation: String(input.generation),
              },
              onEvent: (e) => deps.onEvent({ ...e }),
            })
          : [];
      if (defs.length === 0 && connectorDefs.length === 0) return null;
      const allDefs = [
        ...defs,
        ...connectorDefs.map((d) => ({
          name: d.name,
          description: d.description,
          schema: d.schema,
          handle: async (
            args: unknown,
            call: { signal: AbortSignal; live: () => boolean },
          ) => {
            if (!call.live())
              return {
                content: [{ type: "text" as const, text: "ECO_STALE" }],
                isError: true,
              };
            return d.handle(args);
          },
        })),
      ];
      const tools: CodexDynamicToolSpec[] = allDefs.map((d) => ({
        type: "function",
        name: d.name,
        description: d.description,
        inputSchema: z.toJSONSchema(z.object(d.schema)),
      }));
      deps.onEvent({
        event: "codex_eco_surface",
        suppressed: false,
        projectId,
        capabilities: [...policy.capabilities],
        tools: allDefs.map((d) => d.name),
        connectorTools: connectorDefs.map((d) => d.name),
        approvalMode: input.approvalMode,
      });
      let disposed = false;
      const activeCalls = new Set<AbortController>();
      return {
        tools,
        handle: async (tool, args, call) => {
          const def = allDefs.find((d) => d.name === tool);
          if (!def || disposed)
            return {
              success: false,
              text: `ECO_UNKNOWN_TOOL ${String(tool).slice(0, 64)}`,
            };
          const safeArgs =
            typeof args === "object" && args !== null && !Array.isArray(args)
              ? (args as Record<string, unknown>)
              : {};
          try {
            // A thread's advertised tools can outlive Settings changes. Deny
            // new calls after Eco/master/access is revoked, before any file read.
            if (!(await deps.ecoSessionPrefs()).enabled)
              return { success: false, text: 'ECO_DISABLED' };
            if (disposed || call.signal.aborted || !call.live())
              return { success: false, text: 'ECO_STALE' };
            const controller = new AbortController();
            activeCalls.add(controller);
            const cancel = () => controller.abort();
            call.signal.addEventListener('abort', cancel, { once: true });
            // Admission is an in-memory MAIN check. Revocation must settle a
            // parked card as cancelled, rather than leave its promise waiting.
            const fence = setInterval(() => {
              if (disposed || !deps.ecoLive() || !call.live()) cancel();
            }, 100);
            fence.unref();
            let result;
            try {
              result = await def.handle(safeArgs, {
                signal: controller.signal,
                live: () => !disposed && deps.ecoLive() && call.live(),
                ...(call.hostSessionId !== undefined ? { hostSessionId: call.hostSessionId } : {}),
              });
            } finally {
              clearInterval(fence);
              call.signal.removeEventListener('abort', cancel);
              activeCalls.delete(controller);
            }
            const text = result.content
              .map((c) =>
                (c as { type?: string }).type === "text"
                  ? String((c as { text?: string }).text ?? "")
                  : "",
              )
              .join("\n")
              .slice(0, 60_000);
            return { success: result.isError !== true, text };
          } catch (e) {
            return {
              success: false,
              text: `ECO_DENIED ${e instanceof Error ? e.message : "failed"}`.slice(0, 2000),
            };
          }
        },
        onCard: (fn) => {
          listeners.add(fn);
          publish();
          return () => {
            listeners.delete(fn);
          };
        },
        decide: (key, choice) => {
          const card = cards.get(key);
          if (!card) return false;
          try {
            authority.decide({ ...card.binding }, choice);
          } catch {
            return false;
          }
          cards.delete(key);
          return true;
        },
        setApprovalMode: (mode) => {
          authority.setPolicy(conversationId, mode);
        },
        dispose: () => {
          disposed = true;
          for (const controller of activeCalls) controller.abort();
          // A released/invalidated thread cannot keep a parked card: settle
          // every survivor as denied so no executor call hangs open.
          for (const card of authority.approvals()) {
            try {
              authority.decide({ ...card.binding }, "deny");
            } catch {
              /* Already settled or aborted: nothing left to do. */
            }
          }
          listeners.clear();
          cards.clear();
        },
      };
    },
  };
}
