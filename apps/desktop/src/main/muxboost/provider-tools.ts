import { randomUUID } from "node:crypto";
import { object, keys, textArg, intArg } from "./tools.js";
import { validateStructural } from "./structural-tools.js";
import { validateWorkerInputs, validateDelegatedTask } from "./worker.js";
import type {
  MuxBoostDelegatedTask,
  MuxBoostDelegatedResult,
  WorkerInputs,
} from "../../muxboost/worker-contracts.js";
export interface ProviderWorkerContext {
  providerId: "copilot" | "codex" | "muse" | "kimi" | "grok";
  sessionId: string;
  turnId: string;
  projectPath: string;
}
export interface ProviderWorkerHost {
  enabled(): Promise<boolean>;
  /**
   * Optional Adaptive Savings surface decision for THIS session-open.
   * Returns the exact PROVIDER_TOOLS names the session may expose:
   * undefined => the ordinary full surface (Adaptive OFF or bypassed),
   * [] => no assist tools (a valid NONE decision), otherwise the narrowed
   * subset. Names outside PROVIDER_TOOLS are ignored. Session-open only;
   * never re-narrows mid-session and never grants authority.
   */
  adaptiveTools?(input: {
    initialRequest?: string;
    signal?: AbortSignal;
  }): Promise<readonly string[] | undefined>;
  resolve(
    context: ProviderWorkerContext,
  ): Promise<{ projectId: string; conversationId: string }>;
  execute(
    task: MuxBoostDelegatedTask,
    signal: AbortSignal,
  ): Promise<MuxBoostDelegatedResult>;
}
const string = { type: "string", maxLength: 512 },
  integer = { type: "integer", minimum: 1, maximum: 50 };
const globs = {
  type: "array",
  maxItems: 8,
  items: { type: "string", maxLength: 128 },
};
const view = { type: "string", enum: ["names", "signatures", "digest"] };
const schema = (
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({ type: "object", properties, required, additionalProperties: false });
export const PROVIDER_TOOLS = [
  {
    name: "muxboost_search",
    description:
      "Search the current project. Text uses ripgrep; structure uses ast-grep patterns. Read-only, deterministic, no local model.",
    parameters: schema(
      {
        query: { type: "string", maxLength: 1000 },
        kind: { type: "string", enum: ["text", "structure"] },
        language: string,
        globs,
        maxResults: integer,
      },
      ["query"],
    ),
  },
  {
    name: "muxboost_outline",
    description:
      "Read a bounded code outline and signatures in the current project. Deterministic ast-grep, no local model.",
    parameters: schema({ path: string, globs, view, maxResults: integer }),
  },
  {
    name: "muxboost_read",
    description:
      "Read at most 120 lines from one current project file, with a source hash. Read-only, no local model.",
    parameters: schema(
      {
        path: string,
        lineStart: { type: "integer", minimum: 1, maximum: 100000 },
        lineEnd: { type: "integer", minimum: 1, maximum: 100119 },
      },
      ["path"],
    ),
  },
  {
    name: "muxboost_worker",
    description:
      "Delegate exactly one bounded read-only task to Eco or High. You remain the planner; the worker returns grounded facts once. Supply relevant paths or text. No mutations or recursive delegation.",
    parameters: schema(
      {
        operation: {
          type: "string",
          enum: ["SUMMARIZE", "COMPRESS", "ANALYZE", "VERIFY", "CONTEXT_PREP"],
        },
        profile: { type: "string", enum: ["ECO", "HIGH"] },
        instruction: { type: "string", maxLength: 2000 },
        inputs: schema({
          path: string,
          paths: { type: "array", maxItems: 4, items: string },
          text: { type: "string", maxLength: 12000 },
          query: { type: "string", maxLength: 256 },
          lineStart: { type: "integer", minimum: 1, maximum: 100000 },
          lineEnd: { type: "integer", minimum: 1, maximum: 100119 },
        }),
      },
      ["operation", "profile", "instruction", "inputs"],
    ),
  },
] as const;
export function providerTask(
  name: string,
  value: unknown,
  context: ProviderWorkerContext,
  scope: { projectId: string; conversationId: string },
): MuxBoostDelegatedTask {
  const a = object(value);
  let operation: MuxBoostDelegatedTask["operation"],
    profile: MuxBoostDelegatedTask["profile"] = "DETERMINISTIC",
    inputs: WorkerInputs,
    instruction: string;
  if (name === "muxboost_search") {
    keys(a, ["query", "kind", "language", "globs", "maxResults"]);
    textArg(a.query, 1000);
    intArg(a.maxResults, 10, 1, 50);
    if (a.kind !== undefined && !["text", "structure"].includes(String(a.kind)))
      throw Error("INVALID_SEARCH_KIND");
    operation = a.kind === "structure" ? "STRUCTURAL_SEARCH" : "SEARCH";
    inputs =
      operation === "SEARCH"
        ? {
            query: textArg(a.query, 256),
            maxResults: a.maxResults as number | undefined,
          }
        : {
            pattern: String(a.query),
            language: a.language as string | undefined,
            globs: a.globs as string[] | undefined,
            maxResults: a.maxResults as number | undefined,
          };
    // Text filtering is intentionally only available through the structural scope until ignore-preserving narrowing is implemented.
    if (
      operation === "SEARCH" &&
      (a.language !== undefined || a.globs !== undefined)
    )
      throw Error("TEXT_SEARCH_SCOPE_UNSUPPORTED");
    instruction = `${operation}: ${a.query}`;
  } else if (name === "muxboost_outline") {
    validateStructural("code_outline", a);
    operation = "OUTLINE";
    inputs = a as WorkerInputs;
    instruction = "Return the requested bounded outline.";
  } else if (name === "muxboost_read") {
    keys(a, ["path", "lineStart", "lineEnd"]);
    textArg(a.path, 512);
    operation = "READ";
    inputs = validateWorkerInputs(a);
    instruction = "Return the requested source range.";
  } else if (name === "muxboost_worker") {
    keys(a, ["operation", "profile", "instruction", "inputs"]);
    if (
      !["SUMMARIZE", "COMPRESS", "ANALYZE", "VERIFY", "CONTEXT_PREP"].includes(
        String(a.operation),
      )
    )
      throw Error("WORKER_UNKNOWN_OPERATION");
    if (a.profile !== "ECO" && a.profile !== "HIGH")
      throw Error("WORKER_UNKNOWN_PROFILE");
    operation = a.operation as MuxBoostDelegatedTask["operation"];
    profile = a.profile;
    instruction = textArg(a.instruction, 2000);
    inputs = validateWorkerInputs(a.inputs);
    keys(inputs as Record<string, unknown>, [
      "path",
      "paths",
      "text",
      "query",
      "lineStart",
      "lineEnd",
    ]);
    if (!inputs.text && !inputs.path && !inputs.paths?.length && !inputs.query)
      throw Error("WORKER_MISSING_INPUT");
  } else throw Error("WORKER_UNKNOWN_TOOL");
  const allowed: MuxBoostDelegatedTask["allowedTools"] =
    operation === "SEARCH"
      ? ["search_repo"]
      : operation === "STRUCTURAL_SEARCH"
        ? ["structural_search"]
        : operation === "OUTLINE"
          ? ["code_outline"]
          : operation === "READ"
            ? ["read_file_range"]
            : ["search_repo", "read_file_range"];
  return validateDelegatedTask({
    version: 1,
    taskId: randomUUID(),
    providerId: context.providerId,
    conversationId: scope.conversationId,
    turnId: context.turnId,
    projectId: scope.projectId,
    operation,
    profile,
    instruction,
    inputs,
    allowedTools: allowed,
    allowMutation: false,
    createdAt: new Date().toISOString(),
    sourceBudget: profile === "ECO" ? 1800 : profile === "HIGH" ? 5000 : 12000,
    outputBudget: 6000,
  });
}
export async function invokeProviderTool(
  host: ProviderWorkerHost,
  name: string,
  value: unknown,
  context: ProviderWorkerContext,
  signal: AbortSignal,
): Promise<MuxBoostDelegatedResult> {
  signal.throwIfAborted();
  if (!(await host.enabled())) throw Error("MUXBOOST_OFF");
  // Authority is Host-owned. No project/session/account identity is accepted in model arguments.
  const scope = await host.resolve(context);
  signal.throwIfAborted();
  return host.execute(providerTask(name, value, context, scope), signal);
}
