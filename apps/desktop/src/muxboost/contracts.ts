export type ModelId = "eco" | "high";
export type DownloadState =
  | "NOT_INSTALLED"
  | "DOWNLOADING"
  | "VERIFYING"
  | "READY"
  | "FAILED"
  | "CANCELLED"
  | "UPDATE_AVAILABLE";
export type Backend = "CPU" | "Vulkan";
export interface MuxBoostEntitlement {
  entitled: boolean;
  expiresAt: string | null;
  offlineUntil: string | null;
  /** free-local describes local capability only, never external paid entitlement. */
  source: "free-local" | "development-test" | "review" | "none" | "verified-license";
  status: "active" | "unconfigured" | "expired";
}
export interface Preferences {
  master: boolean;
  mu1Amplification?: import('./local-amplification-contracts.js').Mu1AmplificationSettings;
  /** Independent from the legacy eco/high keys, which now belong only to helpers. */
  localChat?: {
    high: {gpu:boolean};
    ecoReviewer: {
      enabled:boolean;
      gpu:boolean;
      /**
       * Local review gate for the advisory Eco critic. 'always' (default)
       * preserves the original behavior — every verified MU-1 draft gets
       * one bounded Eco review. 'jev' routes each draft through ONE bounded
       * local-review decision (SKIP_ECO_REVIEW/RUN_ECO_REVIEW) first; any
       * uncertainty fails safe to running the review. Ignored when
       * ecoReviewer.enabled is false.
       */
      gate?: 'always' | 'jev';
    };
  };
  assist?: {
    enabled: boolean;
    mode: import("./pass2-contracts.js").AssistMode;
  };
  /**
   * Eco helper (session-scoped MCP). adaptiveSavings (V0, OFF by
   * default) routes the session-open capability subset through a bounded
   * pre-session decision; it is only meaningful while eco.enabled is ON
   * and never starts Eco on its own.
   */
  eco: { enabled: boolean; gpu: boolean; adaptiveSavings: boolean };
  high: { enabled: boolean; gpu: boolean };
}
export interface Metrics {
  loadMs?: number;
  firstTokenMs?: number;
  tokensPerSecond?: number;
  ramBytes?: number;
  peakRamBytes?: number;
  cpuPercent?: number;
  context?: number;
  threads?: number;
  batchThreads?: number;
  outputTokens?: number;
}
export interface ModelStatus {
  id: ModelId;
  state: DownloadState;
  bytes: number;
  totalBytes: number;
  error?: string;
  verifiedAt?: string;
  runtime: "Stopped" | "Loading" | "Running" | "Stopping" | "Error";
  backend?: Backend;
  gpuUnavailable?: boolean;
  metrics: Metrics;
}
/**
 * Session-scoped MU-1 approval policy (unified beta.12 menu).
 * 'ask' (default) raises the Approval Card per mutation; 'auto'
 * (Approve for me) auto-approves eligible edits after full Host
 * validation but still cards new-file creation; 'full' (Full Access)
 * auto-approves all supported actions after full Host validation.
 * 'readonly' is legacy-retained (existing conversations keep their
 * enforcement; the composer menu no longer offers it). No policy
 * bypasses mandatory Host mutation safety.
 */
export type LocalApprovalPolicy = "ask" | "auto" | "full" | "readonly";
export interface Snapshot {
  localConversationId?: string;
  diagnostics?: { models: Record<ModelId, {path:string;sha256:string}>; importWarnings: string[] };
  localApprovals?: import("./local-action-contracts.js").LocalActionApproval[];
  /** Non-default MU-1 approval policies by local conversation id. */
  localApproval?: Record<string, LocalApprovalPolicy>;
  reviewer?: {
    status:string;
    durationMs:number;
    reviewMs:number;
    revisionMs:number;
    issues:number;
    diagnostic?:string;
    /** Last local-review gate outcome (diagnostics only). */
    decision?: string;
    decisionProvider?: string;
    decisionConfidence?: number | null;
    decisionLatencyMs?: number | null;
    decisionFallback?: string | null;
  };
  computePurpose?: "assist" | "localChat";
  lastAssist?: import("./pass2-contracts.js").AssistMetrics;
  memoryRefresh?: {
    state: "complete" | "failed" | "skipped";
    durationMs: number;
    mutations: number;
    reason?: string;
  };
  preferences: Preferences;
  runtimeControl?: {
    desired: "ON" | "OFF";
    state: "OFF" | "STARTING" | "READY" | "STOPPING" | "ERROR";
    model: ModelId;
    backend?: Backend;
    error?: string;
  };
  models: Record<ModelId, ModelStatus>;
  tools: { ready: boolean; version: string; error?: string; astGrep?:{ready:boolean;version:string}; host?: { id: string; version: string; ready: boolean }[] };
  runtimes: { cpu: boolean; vulkan: boolean };
  installingTools: boolean;
  setupError?: string;
  memory: { count: number; error?: string };
  entitlement: MuxBoostEntitlement;
  busy: boolean;
}
export interface Source {
  path: string;
  lineStart: number;
  lineEnd: number;
  hash: string;
  reason?: string;
}
export interface ScoutResult {
  task: string;
  selectedSources: Source[];
  summary: string;
  openQuestions: string[];
  generatedAt: string;
}
export type MemoryCategory =
  | "FACT"
  | "DECISION"
  | "USER_REQUIREMENT"
  | "CURRENT_STATE"
  | "OPEN_QUESTION";
export interface MemoryItem {
  providerContextVersion?: 1;
  subject?: string;
  resolvedAt?: string;
  id: string;
  projectId: string;
  conversationId: string;
  category: MemoryCategory;
  text: string;
  sources: Array<Source | { messageId: string; hash: string }>;
  createdAt: string;
  updatedAt: string;
  origin: "visible-evidence";
}
/** Untrusted submission intent. Only MAIN can turn it into an original receipt. */
export interface LocalOriginalSubmission { id: string; attachmentIds: readonly string[]; authorityEpoch: string; generation?: string; sequence?: number }
export interface LocalOriginalReceipt extends importMessageAttachmentReceipt {
  id: string; runId: string; direction: 'inbound';
  owner: string; conversationId: string; projectId: string | null;
  submissionId: string; messageId: string; authorityEpoch: string;
  originalName: string; extraction: 'text-extracted';
}
type importMessageAttachmentReceipt = import('@muse-code-desktop/shared-contracts').MessageAttachmentReceipt;
export interface LocalOriginalAcceptance {
  id: string; owner: string; projectId: string | null; authorityEpoch: string;
  generation?: string; sequence?: number;
  messageId: string; requestSha256: string; attachmentIds: readonly string[]; acceptedAt: string;
  /** Recovery marker only; LocalChats already owns the accepted message. */
  pendingRegistryCleanup?: boolean;
}
export interface LocalMessage {
  localOnlyHistory?: 'legacy';
  originalSubmission?: LocalOriginalAcceptance;
  attachmentReceipts?: LocalOriginalReceipt[];
  actionResults?: import("./local-action-contracts.js").LocalActionResult[];
  verification?: import('./verification-contracts.js').LocalVerificationDetails;
  toolEvents?: Array<Extract<LocalEvent, {type:'tool'}>>;
  id: string;
  role: "user" | "assistant" | "status";
  text: string;
  at: string;
}
export interface LocalThread {
  providerContextVersion?: 1;
  id: string;
  projectId: string | null;
  messages: LocalMessage[];
  /** Frozen legacy UUID replay index; new fenced submissions do not grow it. */
  submissionHistory?: Array<{id: string; requestSha256: string; messageId: string}>;
  /** MAIN-issued next ticket. All earlier sequences/generations are retired. */
  submissionCursor?: {generation: string; nextSequence: number; nextId: string};
  /** Recoverable reservation intent, never an accepted message or inference request. */
  pendingOriginalReservation?: {messageId:string;submissionId:string;attachmentIds:readonly string[]};
}
export type LocalEvent = { conversationId?: string; runId?: string } & (
  | { type: "status" }
  | { type: "token"; text: string }
  | {
      type: "tool";
      tool: string;
      status: "running" | "complete" | "error";
      detail: string;
    }
);
export interface AssistRequest {
  projectId: string;
  conversationId?: string;
  task: string;
  preferredProfile: "eco" | "high" | "auto";
}
export interface AssistResult {
  scout: ScoutResult;
  memory: MemoryItem[];
  contextPack: string;
}
export interface MuxBoostApi {
  importLocalChats(): Promise<void>;
  newLocalConversation(projectId: string | null, draft?: string): Promise<import('@muse-code-desktop/shared-contracts').ConversationEntry>;
  /** beta.13.1 (F06): per-backend authoritative metadata (message counts). */
  conversationMeta(ids: readonly string[]): Promise<Record<string, { messageCount: number }>>;
  openLocalConversation(id: string): Promise<LocalThread>;
  sendLocalConversation(id: string, text: string, skillSlugs?: string[], submission?: LocalOriginalSubmission): Promise<LocalThread>;
  localSkills(): Promise<Array<{ slug: string; name: string; description: string; builtin: true; enabled: boolean }>>;
  setLocalSkill(slug: string, enabled: boolean): Promise<void>;
  stopLocalConversation(id: string): Promise<void>;

  githubReviewPrepare(projectId:string,modelId?:string):Promise<{consentId:string;projectId:string;modelId?:string;prompt:string;providerTurns:number;notice:string}>;
  githubReviewRun(consentId:string,consent:"RUN_ONE_READ_ONLY_COPILOT_TURN"):Promise<{status:string;durationMs:number;sessionId:string;trace:unknown;markerMatched:boolean;projectUnchanged:boolean;connectionUnchanged:boolean;permissionRequested:boolean}>;

  // Inspect (beta.12.5): provider-neutral read-only second opinion. The Host
  // collects a bounded evidence bundle, embeds it in the reviewer prompt, and
  // runs ONE isolated reviewer turn — never the original chat session.
  inspectAvailability(request?:{providerId:MuxBoostInspectProviderId;modelId?:string}):Promise<MuxBoostInspectAvailability>;
  inspectPrepare(request: MuxBoostInspectPrepareRequest): Promise<MuxBoostInspectPrepareResult>;
  inspectRun(request: MuxBoostInspectRunRequest): Promise<MuxBoostInspectResult>;
  /** Requests local cancellation; acknowledgement does not prove remote quiescence. */
  inspectCancel(request: {consentId:string}): Promise<void>;
  /** Bounded message listing for the Cross-Review pickers (beta.12.8). */
  inspectMessages(conversationId: string): Promise<MuxBoostInspectMessageList>;
  decideLocalAction(binding: import("./local-action-contracts.js").LocalActionBinding, choice: "approve" | "deny"): Promise<void>;
  localApprovalPolicy(id: string): Promise<LocalApprovalPolicy>;
  setLocalApprovalPolicy(id: string, policy: LocalApprovalPolicy): Promise<LocalApprovalPolicy>;
  prepareTurn(
    request: import("./pass2-contracts.js").TurnAssistRequest,
  ): Promise<import("./pass2-contracts.js").TurnAssistResult>;
  cancelAssist(generation: string): Promise<void>;
  refreshVisibleTurn(
    request: import("./pass2-contracts.js").VisibleTurnRequest,
  ): Promise<void>;
  snapshot(): Promise<Snapshot>;
  configure(patch: Partial<Preferences>): Promise<void>;
  download(id: ModelId): Promise<void>;
  cancelDownload(id: ModelId): Promise<void>;
  remove(id: ModelId): Promise<void>;
  setupTools(): Promise<void>;
  load(id: ModelId): Promise<void>;
  unload(id: ModelId): Promise<void>;
  benchmark(id: ModelId): Promise<Metrics>;
  stop(): Promise<void>;
  thread(projectId: string | null): Promise<LocalThread>;
  chat(projectId: string | null, text: string): Promise<LocalThread>;
  assist(request: AssistRequest): Promise<AssistResult>;
  preview(projectId: string, task: string): Promise<string>;
  remember(
    projectId: string,
    messageId: string,
    category: MemoryCategory,
  ): Promise<MemoryItem>;
  clearCache(): Promise<void>;
  clearMemory(): Promise<void>;
  onEvent(listener: (event: LocalEvent) => void): () => void;
}

// ── Inspect (beta.12.5) ────────────────────────────────────────────────────

export type MuxBoostInspectTargetKind =
  | "last-response"
  | "conversation"
  | "code-file"
  | "project-changes";
/** beta.12.8 scope metadata: how a conversation target was bounded. */
export type MuxBoostInspectScope =
  | "last_response"
  | "selected_messages"
  | "message_range"
  | "entire_conversation";
/** Message-level selection for conversation targets (stable ids only —
 * full bodies are never duplicated into the request or history). */
export type MuxBoostInspectSelection =
  | { readonly kind: "selected"; readonly messageIds: readonly string[] }
  | { readonly kind: "range"; readonly startId: string; readonly endId: string };
export type MuxBoostInspectFocus =
  | "general"
  | "correctness"
  | "bugs"
  | "quality"
  | "security"
  | "performance"
  | "requirements";
export type MuxBoostInspectMode = "review" | "suggest-fix";
export interface MuxBoostInspectAvailability {
  readonly registered:boolean;readonly entitled:boolean;readonly enabled:boolean;readonly busy:boolean;
  readonly reason:'local-unavailable'|'busy'|'unsupported'|'disconnected'|'runtime-unqualified'|'model-unavailable'|null;
  readonly eligibleProviderIds:readonly MuxBoostInspectProviderId[];
}
export type MuxBoostInspectProviderId =
  | "muse"
  | "codex"
  | "copilot"
  | "kimi"
  | "grok"
  | "muxboost-local";
export interface MuxBoostInspectTarget {
  readonly kind: MuxBoostInspectTargetKind;
  /** Required for last-response/conversation targets. */
  readonly conversationId?: string;
  /** Required for code-file/project-changes; optional project binding for conversation targets. */
  readonly projectId?: string;
  /** Required for code-file: project-relative paths, max 4. */
  readonly paths?: readonly string[];
  /** Optional message-level bound for kind 'conversation' (beta.12.8):
   * selected ids or an inclusive id range. Absent = entire conversation. */
  readonly selection?: MuxBoostInspectSelection;
}
export interface MuxBoostInspectPrepareRequest {
  readonly target: MuxBoostInspectTarget;
  readonly providerId: MuxBoostInspectProviderId;
  /** Cloud reviewers only; omitted means the provider default model. */
  readonly modelId?: string;
  readonly focus: MuxBoostInspectFocus;
  readonly mode: MuxBoostInspectMode;
}
export interface MuxBoostInspectPrepareResult {
  readonly consentId: string;
  /** Exact bounded reviewer prompt — shown verbatim on the consent card. */
  readonly prompt: string;
  readonly evidenceBytes: number;
  readonly targetSummary: string;
  readonly notice?: string;
}
export type MuxBoostInspectConsent = "RUN_ONE_READ_ONLY_INSPECT_TURN";
export interface MuxBoostInspectRunRequest {
  readonly consentId: string;
  readonly consent: MuxBoostInspectConsent;
}
export interface MuxBoostInspectDiagnostics {
  /** Evidence digest re-collected after the run (project targets only). */
  readonly targetUnchanged: boolean | null;
  readonly permissionRequested: boolean;
  readonly evidenceChars: number;
  readonly notice?: string;
}
export interface MuxBoostInspectResult {
  readonly status: "OK" | "FAILED" | "CANCELLED";
  readonly durationMs: number;
  readonly providerId: MuxBoostInspectProviderId;
  readonly modelId: string;
  readonly targetSummary: string;
  readonly responseText: string;
  readonly error?: string;
  readonly diagnostics: MuxBoostInspectDiagnostics;
  /** beta.12.8: scope + stable message refs of the captured snapshot —
   * persisted in history for evidence; transcript bodies are not stored. */
  readonly scope?: MuxBoostInspectScope;
  readonly messageIds?: readonly string[];
}
/** Bounded message listing for the Cross-Review source/scope pickers —
 * previews are truncated single-line text; chars feed the deterministic
 * context estimate. */
export interface MuxBoostInspectMessageItem {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly at: string;
  readonly preview: string;
  readonly chars: number;
}
export interface MuxBoostInspectMessageList {
  readonly conversationId: string;
  readonly title: string;
  readonly messages: readonly MuxBoostInspectMessageItem[];
  readonly totalChars: number;
}
declare global {
  interface Window {
    muxBoost?: MuxBoostApi;
  }
}
