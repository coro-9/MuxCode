import type { ProviderId, ProviderScope } from "./providers.js";
import type { SkillSelection } from "./provider-skills.js";

export interface CommandContext extends ProviderScope {
  readonly conversationId: string;
  readonly sessionId: string;
  readonly modelId: string;
  /** Native session id when the binding carries one (ACP runtime commands). */
  readonly runtimeSessionId?: string;
}
export interface ProviderCommand {
  readonly commandId: string;
  readonly providerId: ProviderId;
  readonly name: string;
  readonly description: string;
  readonly source:
    | "PROVIDER_RUNTIME"
    | "PROVIDER_SKILL"
    | "MUXCODE_BRIDGE"
    | "MUXCODE_UI_ALIAS";
  readonly executionKind:
    | "LOCAL_UI"
    | "LOCAL_METADATA"
    | "NATIVE_RPC"
    | "PROVIDER_COMMAND"
    | "PROVIDER_SKILL"
    | "SAFE_ACCOUNT_PROBE"
    | "AGENT_TASK";
  readonly requiresArguments: boolean;
  readonly argumentHint?: string;
  readonly availability: "available" | "unavailable";
  readonly unavailableReason?: string;
  readonly mayInvokeModel: boolean | null;
  readonly scope: "session" | "account" | "local";
  readonly runtimeProvenance: string;
}
export interface CommandSnapshot {
  readonly context: CommandContext;
  readonly revision: string;
  readonly commands: readonly ProviderCommand[];
  readonly limitation?: string;
}
export interface CommandRequest {
  readonly context: CommandContext;
  readonly revision: string;
  readonly commandId: string;
  readonly arguments: string;
  readonly mode: "insert" | "execute";
}
export type CommandResolution =
  | {
      readonly kind: "local";
      readonly action: "model" | "skills" | "usage" | "status";
      readonly context: CommandContext;
    }
  | {
      readonly kind: "skill";
      readonly marker: string;
      readonly selection?: SkillSelection;
      readonly skillId: string;
      readonly context: CommandContext;
      readonly text: string;
    }
  | {
      /** Provider-native runtime command: literal slash text submitted as
       * the prompt; the official runtime interprets it. */
      readonly kind: "command";
      readonly commandId: string;
      readonly context: CommandContext;
      readonly text: string;
    };

export interface ResponseOrigin {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly userMessageId: string;
  readonly runId: string;
  readonly replaySafety: "unknown" | "plain-response" | "tools-or-approval";
  readonly hadAttachments: boolean;
}
export type ResponseRating = "positive" | "negative";
export function cleanResponseOrigin(
  value: unknown,
): ResponseOrigin | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  if (
    !["muse", "codex", "copilot", "kimi", "grok"].includes(
      String(r.providerId),
    ) ||
    !["modelId", "userMessageId", "runId"].every(
      (k) =>
        typeof r[k] === "string" &&
        (r[k] as string).length > 0 &&
        (r[k] as string).length <= 256,
    ) ||
    !["unknown", "plain-response", "tools-or-approval"].includes(
      String(r.replaySafety),
    ) ||
    typeof r.hadAttachments !== "boolean"
  )
    return undefined;
  return {
    providerId: r.providerId as ProviderId,
    modelId: r.modelId as string,
    userMessageId: r.userMessageId as string,
    runId: r.runId as string,
    replaySafety: r.replaySafety as ResponseOrigin["replaySafety"],
    hadAttachments: r.hadAttachments,
  };
}
