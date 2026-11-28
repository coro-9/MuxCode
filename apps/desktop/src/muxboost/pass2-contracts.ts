import type { MemoryItem, Source } from "./contracts.js";
export type AssistMode = "eco" | "balanced" | "high";
export type AssistEngine = "deterministic" | "eco" | "high";
export type AssistProvider = "muse" | "codex" | "copilot" | "kimi" | "grok";
export interface SupplementSource extends Source {
  text: string;
  authority: string;
  cachedSummary?: string;
}
export interface LocalContextSupplement {
  version: 1;
  taskOriginal: string;
  engineUsed: AssistEngine;
  mode: AssistMode;
  generatedAt: string;
  sources: SupplementSource[];
  memory: MemoryItem[];
  currentState: MemoryItem[];
  decisions: MemoryItem[];
  openQuestions: MemoryItem[];
  toolSummary: { text: string; source: Source }[];
  textForProvider: string;
  byteCount: number;
  truncated: boolean;
  sourceHashes: string[];
}
export interface AssistMetrics {
  modeRequested: AssistMode;
  engineUsed: AssistEngine | null;
  deterministicOnly: boolean;
  prepDurationMs: number;
  rawCandidateBytes: number;
  supplementBytes: number;
  sourceCount: number;
  cacheHits: number;
  cacheMisses: number;
  escalatedToHigh: boolean;
  failureReason?: string;
  providerTarget: AssistProvider;
  generatedAt: string;
  routeReasons: string[];
}
export interface TurnAssistRequest {
  projectId: string;
  conversationId: string;
  generation: string;
  taskOriginal: string;
  providerTarget: AssistProvider;
}
export interface TurnAssistResult {
  generation: string;
  status: "off" | "preview-only" | "unavailable" | "cancelled";
  supplement?: LocalContextSupplement;
  metrics?: AssistMetrics;
}
export interface VisibleTurn {
  projectId: string;
  conversationId: string;
  user: { id: string; text: string };
  assistant: { id: string; text: string };
}
export interface VisibleTurnRequest {
  projectId: string;
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
}
export const PROVIDER_ASSIST_STATUS = {
  muse: "PREVIEW_ONLY",
  codex: "PREVIEW_ONLY",
  copilot: "PREVIEW_ONLY",
  kimi: "PREVIEW_ONLY",
  grok: "PREVIEW_ONLY",
} as const;
export const SUPPLEMENT_LIMITS = {
  eco: { bytes: 4096, sources: 4 },
  balanced: { bytes: 8192, sources: 6 },
  high: { bytes: 12288, sources: 10 },
} as const;
