import type { Source } from "./contracts.js";
export const WORKER_OPERATIONS = [
  "SEARCH",
  "STRUCTURAL_SEARCH",
  "OUTLINE",
  "READ",
  "SUMMARIZE",
  "COMPRESS",
  "REPO_MAP",
  "ANALYZE",
  "VERIFY",
  "CONTEXT_PREP",
] as const;
export const WORKER_TOOLS = [
  "search_repo",
  "structural_search",
  "code_outline",
  "read_file_range",
  "list_project_files",
] as const;
export type WorkerOperation = (typeof WORKER_OPERATIONS)[number];
export type WorkerProfile = "DETERMINISTIC" | "ECO" | "HIGH";
export interface WorkerInputs {
  path?: string;
  paths?: string[];
  query?: string;
  pattern?: string;
  language?: string;
  globs?: string[];
  view?: "names" | "signatures" | "digest";
  text?: string;
  lineStart?: number;
  lineEnd?: number;
  maxResults?: number;
}
export interface MuxBoostDelegatedTask {
  version: 1;
  taskId: string;
  providerId: "muse" | "codex" | "copilot" | "kimi" | "grok";
  conversationId: string;
  turnId: string;
  operation: WorkerOperation;
  profile: WorkerProfile;
  instruction: string;
  projectId: string;
  inputs: WorkerInputs;
  sourceBudget: number;
  outputBudget: number;
  allowedTools: Array<(typeof WORKER_TOOLS)[number]>;
  allowMutation: false;
  createdAt: string;
}
export interface WorkerToolEvent {
  tool: string;
  status: "complete" | "error";
  durationMs: number;
  sourceCount: number;
}
export interface MuxBoostDelegatedResult {
  version: 1;
  taskId: string;
  status: "OK" | "REJECTED" | "ERROR" | "CANCELLED";
  engineUsed: "deterministic" | "eco" | "high";
  sources: Source[];
  summary: string;
  facts: Array<{ text: string; sourceRef?: number }>;
  uncertainties: string[];
  toolEvents: WorkerToolEvent[];
  inputBytes: number;
  outputBytes: number;
  durationMs: number;
  truncated: boolean;
  error: string | null;
}
export const PROVIDER_TOOL_STATUS = {
  copilot: {
    label: "GitHub Copilot",
    status: "Ready",
    detail:
      "Read-only custom tools · SDK 1.0.13. Available on new or resumed sessions when Assist is enabled.",
  },
  codex: {
    label: "OpenAI Codex",
    status: "Preview ready",
    detail:
      "Automatic tool bridge deferred for installed App Server 0.158.0 (DEFERRED_EXACT_RUNTIME).",
  },
  muse: {
    label: "Meta Muse",
    status: "Preview ready",
    detail:
      "Automatic tool bridge unavailable in current official runtime (DEFERRED_OFFICIAL_EXTENSION_PATH).",
  },
  kimi: {
    label: "Kimi Code",
    status: "Ready",
    detail:
      "Adaptive Savings grounded-context hook on the shared ACP integration; ACP exposes no client tool registration.",
  },
  grok: {
    label: "Grok Build",
    status: "Ready",
    detail:
      "Adaptive Savings grounded-context hook on the shared ACP integration; ACP exposes no client tool registration.",
  },
} as const;
