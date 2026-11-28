import { abortable, checkAbort } from '../providers/run-cancellation.js';
import { createHash, randomUUID } from "node:crypto";
import type { ProviderId } from "@muse-code-desktop/shared-contracts";
import type { ProviderWorkerHost } from "./provider-tools.js";
import { taskTerms } from "./provider-assist.js";
import { buildSupplement } from "./supplement.js";
import { projectPath } from "./owned-paths.js";
import { validateDelegatedTask } from "./worker.js";
import {
  SUPPLEMENT_LIMITS,
  type SupplementSource,
} from "../../muxboost/pass2-contracts.js";

export interface AcpContextAssistInput {
  sessionId: string;
  projectPath: string;
  text: string;
  signal?: AbortSignal;
}
export interface AcpContextAssist {
  textForProvider: string;
  byteCount: number;
  sourceCount: number;
  engineUsed: string;
  durationMs: number;
  truncated?: boolean;
}

/**
 * Adaptive Savings (V0) for ACP providers (Kimi Code / Grok Build).
 *
 * This is the SAME bounded pre-session decision and the SAME delegated
 * read-only worker as the accepted GitHub path (copilot-tools.ts
 * turnContext): the host's adaptiveTools() gates whether the savings
 * surface is active, a read-only CONTEXT_PREP delegation gathers
 * source-cited project evidence, and the grounded supplement is appended
 * to the model-facing prompt. Any failure or abstention returns
 * undefined so the caller keeps the byte-identical original request.
 * ACP has no client-registered tool surface, so the savings hook is the
 * supplement only — no provider tool authority is added.
 */
export class AcpMuxBoostTools {
  constructor(
    readonly host: ProviderWorkerHost,
    private readonly providerId: ProviderId,
  ) {}

  async turnContext(input: AcpContextAssistInput): Promise<AcpContextAssist | undefined> {
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    input.signal?.addEventListener('abort', stop, { once: true });
    if (input.signal?.aborted) stop();
    const timer = setTimeout(stop, 15_000);
    try {
      checkAbort(controller.signal);
      return await abortable(this.prepare(input, controller.signal), controller.signal);
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', stop);
    }
  }
  private async prepare(input: AcpContextAssistInput, signal: AbortSignal): Promise<AcpContextAssist | undefined> {
    const promptSha256 = createHash("sha256")
      .update(input.text, "utf8")
      .digest("hex");
    const emit = (status: string, extra: Record<string, unknown> = {}) => {
      try {
        process.stderr.write(
          JSON.stringify({
            event: "acp_context_assist",
            providerId: this.providerId,
            sessionId: input.sessionId,
            status,
            promptSha256,
            ...extra,
          }) + "\n",
        );
      } catch {
        /* Telemetry must never block a provider turn. */
      }
    };
    try {
      if (!(await abortable(this.host.enabled(), signal))) return emit("disabled"), undefined;
      const surface = this.host.adaptiveTools
        ? await abortable(this.host.adaptiveTools({ initialRequest: input.text, signal }), signal)
        : undefined;
      if (surface === undefined || surface.length === 0)
        return (
          emit(surface === undefined ? "savings_inactive" : "none_bundle"),
          undefined
        );
      const terms = taskTerms(input.text);
      if (!terms.length) return emit("no_terms"), undefined;
      const scope = await abortable(this.host.resolve({
        providerId: this.providerId,
        sessionId: input.sessionId,
        turnId: "pre-turn",
        projectPath: input.projectPath,
      }), signal);
      const verifiedPaths: string[] = [];
      for (const mention of [
        ...new Set(
          input.text.match(
            /(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:tsx?|jsx?|py|rs|go|md|json|css|txt|log|ya?ml|toml|csv|ini|sh|ps1)\b/g,
          ) ?? [],
        ),
      ].slice(0, 4)) {
        if (verifiedPaths.length >= 3) break;
        try {
          verifiedPaths.push(
            (await projectPath(input.projectPath, mention)).relative,
          );
        } catch {
          /* Missing or out-of-scope mention — the query still applies. */
        }
      }
      checkAbort(signal);
      const started = performance.now();
      try {
        const result = await abortable(this.host.execute(
          validateDelegatedTask({
            version: 1,
            taskId: randomUUID(),
            providerId: this.providerId,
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
        ), signal);
        checkAbort(signal);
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
        // The parent bounds the complete hook, including host preparation.
      }
    } catch (error) {
      if (signal.aborted) return undefined;
      emit("error", {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
