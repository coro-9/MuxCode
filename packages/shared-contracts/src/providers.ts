/** MUX-02 v1. App-domain metadata only; never a raw provider RPC bridge. */
export type ProviderId = 'muse' | 'codex' | 'copilot' | 'kimi' | 'grok';
export type ConnectionId = string;
export type ProviderConnectionState =
  | 'available'
  | 'not-installed'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'attention'
  | 'unsupported'
  | 'error';
export type Capability =
  | { readonly state: 'supported' }
  | { readonly state: 'unsupported' | 'unavailable'; readonly reason: string };
export interface ProviderCapabilities {
  readonly resume: Capability;
  readonly modelChange: Capability;
  readonly cancellation: Capability;
  readonly approvals: Capability;
  readonly usage: Capability;
  readonly images: Capability;
  readonly files: Capability;
  readonly commands: Capability;
}
export interface ProviderDescriptor {
  readonly id: ProviderId;
  readonly name: string;
  readonly runtime: string;
  /** Muse SDK currently stops local observation only; never imply remote cancellation. */
  readonly stopBehavior?: 'remote-cancel' | 'local-observation';
  readonly usageRefresh?: 'push' | 'poll';
  readonly capabilities: ProviderCapabilities;
}
export interface ProviderScope {
  readonly providerId: ProviderId;
  readonly connectionId: ConnectionId;
  readonly generation: number;
  readonly runtimeId: string;
  readonly accountId?: string;
}
export interface ProviderConnection extends ProviderScope {
  readonly catalogDiagnostics?: ProviderCatalogDiagnostics;
  /** Account/runtime restore is pending; absence of loaded auth is not sign-out. */
  readonly restoring?: boolean;
  readonly state: ProviderConnectionState;
  readonly connectionEnabled?: boolean;
  readonly requiresSignIn?: boolean;
  /** Non-secret official account identity fence for retrying an unconfirmed logout. */
  readonly pendingLogoutAccountId?: string;
  readonly authentication?: 'unknown' | 'signed-out' | 'signing-in' | 'signed-in' | 'error';
  readonly runtimeHealth?: 'stopped' | 'starting' | 'ready' | 'failed' | 'suspending' | 'suspended' | 'waking';
  /** Metadata readiness remains separate from official account authentication. */
  readonly catalogState?: 'unknown'|'loading'|'ready'|'unavailable';
  readonly accessState?: 'unknown'|'available'|'unavailable'|'policy-blocked';
  readonly connectionIssue?: 'auth-unavailable'|'catalog-unavailable'|'access-unavailable'|'policy-blocked';
  readonly setup?: RuntimeSetupSnapshot;
  readonly accountLabel?: string;
  readonly plan?: string;
  readonly detail?: string;
  readonly version?: string;
  readonly login?: {
    readonly attemptId: string;
    readonly url: string;
    readonly code?: string;
  };
}
/** Safe mapping of one real metadata reply; deliberately excludes account/auth payloads. */
export interface ProviderCatalogDiagnostics {
  readonly source: 'Copilot 1.0.83 models.list' | 'Codex model/list' | 'Muse model/list';
  readonly runtimeVersion?: string;
  readonly pages?: number;
  readonly profile?: string | null;
  readonly catalogSource?: string;
  readonly observedAt: string;
  readonly runtimeId: string;
  readonly generation: number;
  readonly rows: readonly { readonly index: number; readonly id?: string; readonly name?: string; readonly decision: 'included'|'policy-disabled'|'invalid-entry'|'duplicate'|'hidden'|'retired'; readonly billingPresent?: boolean; readonly capabilitiesPresent: boolean; readonly reasoningEfforts?: readonly string[]; readonly defaultReasoningEffort?: string }[];
  readonly normalizedModelIds: readonly string[];
  readonly classification: 'UPSTREAM_SINGLE_AVAILABLE_MODEL'|'MULTIPLE_AVAILABLE_MODELS'|'EMPTY_CATALOG';
}
export interface RuntimeSetupSnapshot {
  readonly providerId: 'codex' | 'copilot' | 'kimi' | 'grok';
  readonly phase: 'absent' | 'checking' | 'consent' | 'downloading' | 'verifying' | 'extracting' | 'probing' | 'installed' | 'cancelled' | 'error';
  readonly operationId?: string;
  readonly version?: string;
  readonly publisher?: string;
  readonly destination?: string;
  readonly downloadBytes?: number;
  readonly receivedBytes?: number;
  readonly prerequisite?: string;
  readonly detail?: string;
}
/** Exact per-turn token counters when the runtime reports them (F06).
 * Absent fields mean the runtime did not report that counter — never
 * zero-fill. `promptTokens`/`inputTokens` are the runtime's counted-once
 * input; cacheRead is NEVER added on top of it. */
export interface TurnUsageCounters {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
  /** Provider-defined counted-once total when reported (never recomputed). */
  readonly totalTokens?: number;
}
export interface ContextSnapshot extends ProviderScope {
  readonly sessionId: string;
  readonly modelId: string;
  readonly runId?: string;
  readonly source: string;
  readonly observedAt: string;
  readonly state: 'available' | 'partial' | 'stale' | 'unavailable';
  readonly usedTokens?: number;
  readonly capacityTokens?: number;
  readonly usage?: TurnUsageCounters;
}
export interface ProviderModel extends ProviderScope {
  readonly reasoning?:import('./reasoning.js').ReasoningCapability;
  readonly modelId: string;
  readonly displayName: string;
  readonly isDefault: boolean;
  readonly capabilities: {
    readonly images: boolean;
    readonly contextLimit?: number;
  };
}
export interface ProviderSessionBinding extends ProviderScope {
  readonly sessionId: string;
  readonly runtimeSessionId: string;
  readonly modelId: string;
  readonly projectPath: string;
}
/** Persisted main-owned routing. Unknown future records stay present and fail closed. */
export interface ProviderConversationOwner {
  readonly version: 1;
  readonly providerId: ProviderId;
  readonly connectionId: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly projectPath: string;
  readonly runtimeSessionId?: string;
  readonly runtimeId?: string;
  readonly generation?: number;
}
export interface ProviderApprovalRequest {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly choices: readonly { readonly id: string; readonly label: string; readonly decision?: string }[];
  /** Provider-native approval subject (bounded projection) — lets a policy
   * gate classify the request before a human prompt is ever minted. */
  readonly subject?: {
    readonly kind?: string;
    readonly command?: string;
    readonly path?: string;
    readonly url?: string;
    readonly host?: string;
    readonly port?: number;
  };
}
/** Allowlisted presentation facts only. Never execution authority or reasoning. */
export interface ToolActivity {
  readonly invocationId: string;
  readonly kind: 'terminal' | 'diff' | 'files' | 'generic';
  readonly title: string;
  readonly state: 'running' | 'completed' | 'failed' | 'stopped' | 'unknown';
  readonly command?: string;
  readonly cwd?: string;
  readonly output?: string;
  readonly appendOutput?: boolean;
  readonly exitCode?: number | null;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly durationMs?: number;
  readonly outcome?: 'succeeded' | 'failed' | 'timed-out' | 'cancelled' | 'denied' | 'unavailable';
  readonly truncated?: boolean;
  readonly incomplete?: boolean;
  readonly provenance?: 'provider-result' | 'host-event';
  /** Normalized tool output declaration, never an assistant text mention. */
  readonly filePurpose?: 'output' | 'reference';
  /** Expected output bytes from a known completed tool contract; never a file-access grant. */
  readonly fileDigests?: readonly {readonly path:string;readonly sha256:string}[];
  readonly diffState?: 'proposed' | 'applied' | 'read-only';
  readonly changedFiles?: readonly { readonly path: string; readonly kind: 'added' | 'modified' | 'deleted' | 'renamed'; readonly from?: string; readonly added?: number; readonly removed?: number }[];
  readonly progress?: { readonly completed: number; readonly total: number; readonly scope: string };
  readonly plan?: readonly { readonly id?: string; readonly text: string; readonly state: 'pending' | 'running' | 'completed' }[];
  readonly sources?: readonly { readonly id:string; readonly url:string; readonly title?:string }[];
  readonly diff?: string;
  readonly files?: readonly string[];
  readonly error?: string;
}
export type ProviderErrorCode =
  | 'unavailable'
  | 'unsupported'
  | 'auth-required'
  | 'entitlement-required'
  | 'auth-mode-rejected'
  | 'stale-binding'
  | 'workspace-unavailable'
  | 'busy'
  | 'invalid-input'
  | 'unsupported-model'
  | 'invalid-request'
  | 'rate-limit'
  | 'provider-internal'
  | 'cancelled'
  | 'transport'
  | 'timeout';
export interface ProviderError {
  readonly code: ProviderErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}
export interface ProviderUsageBucket {
  readonly id: string;
  readonly label: string;
  readonly unlimited: boolean;
  readonly remainingPercent?: number;
  readonly used?: number;
  readonly limit?: number;
  readonly windowMinutes?: number;
  readonly resetsAt?: string;
  readonly scope?: string;
  readonly period?: string;
  readonly unit?: 'percent' | 'requests';
  readonly direction?: 'used' | 'remaining';
  readonly measuredPercent?: number;
  readonly anomaly?: string;
  /** Exact provider mapping; never inferred from model or pool names. */
  readonly modelId?: string;
  readonly poolId?: string;
  readonly overageAllowed?: boolean;
  readonly usageAllowedWithExhaustedQuota?: boolean;
  readonly overQuota?: boolean;
}
export interface ProviderUsageSnapshot extends ProviderScope {
  readonly state:
    | 'available'
    | 'partial'
    | 'stale'
    | 'unavailable'
    | 'unlimited'
    | 'error';
  readonly fetchedAt: string;
  readonly buckets: readonly ProviderUsageBucket[];
  readonly detail?: string;
  readonly source?: string;
  readonly sourceMethod?: string;
  readonly runtimeVersion?: string;
  /** Receipt time is not a claim that the provider remeasured usage. */
  readonly receivedAt?: string;
  readonly observedAt?: string;
  readonly freshness?: 'provider-response' | 'last-observed' | 'unknown';
  readonly unavailableReason?: 'not-exposed' | 'not-observed' | 'invalid-response' | 'disconnected';
  readonly updateKind?: 'snapshot' | 'patch';
  readonly tier?: string;
}
/**
 * Eco delegation timeline event (beta.13.3). Emitted by the Meta→Eco
 * bridge on the canonical provider event stream so qualification can
 * prove Muse requested, Eco executed, and the result returned to the
 * correct parent. Carries counts and byte accounting only — never file
 * contents, prompts, or credentials.
 */
export type EcoTimelinePhase =
  | 'requested'
  | 'started'
  | 'tool.started'
  | 'tool.completed'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'reachability';
export type EcoTimelineEventType = `eco.${EcoTimelinePhase}`;
export type EcoOperationClass =
  | 'file_read'
  | 'file_write'
  | 'test'
  | 'windows'
  | 'vscode'
  | 'compression'
  | 'diagnostic';
export interface EcoTimelineEventPayload {
  readonly type: EcoTimelineEventType;
  readonly delegationId: string;
  readonly parentRunId: string;
  readonly conversationId: string;
  readonly projectId: string;
  readonly operationClass: EcoOperationClass;
  readonly at: string;
  readonly detail?: string;
}
export type ProviderEvent = (
  | { readonly type:'reasoning'; readonly binding:ProviderSessionBinding;readonly runId:string;readonly receipt:import('./reasoning.js').ReasoningReceipt }
  | { readonly type: 'tool'; readonly binding: ProviderSessionBinding; readonly runId: string; readonly activity: ToolActivity }
  | { readonly type: 'eco'; readonly binding: ProviderSessionBinding; readonly runId: string; readonly event: EcoTimelineEventPayload }
  | { readonly type: 'skills-changed'; readonly scope: ProviderScope }
  | { readonly type: 'connection'; readonly connection: ProviderConnection }
  | { readonly type: 'usage'; readonly usage: ProviderUsageSnapshot }
  | { readonly type: 'context'; readonly context: ContextSnapshot }
  | {
      readonly type: 'delta';
      readonly binding: ProviderSessionBinding;
      readonly runId: string;
      readonly text: string;
    }
  | {
      readonly type: 'approval';
      readonly binding: ProviderSessionBinding;
      readonly runId: string;
      readonly approval: ProviderApprovalRequest;
    }
  | {
      readonly type: 'approval-resolved';
      readonly binding: ProviderSessionBinding;
      readonly runId: string;
      readonly approvalId: string;
    }
  | {
      readonly type: 'completed';
      readonly binding: ProviderSessionBinding;
      readonly runId: string;
      readonly text: string;
      readonly stopped: boolean;
    }
  | {
      readonly type: 'failed';
      readonly binding: ProviderSessionBinding;
      readonly runId: string;
      readonly error: ProviderError;
    }
) & { readonly sequence?: number };
export const PROVIDER_IDS: readonly ProviderId[] = ['muse', 'codex', 'copilot', 'kimi', 'grok'];
export function isProviderId(v: unknown): v is ProviderId {
  return (
    typeof v === 'string' && (PROVIDER_IDS as readonly string[]).includes(v)
  );
}
export function sameProviderScope(a: ProviderScope, b: ProviderScope): boolean {
  return (
    a.providerId === b.providerId &&
    a.connectionId === b.connectionId &&
    a.generation === b.generation &&
    a.runtimeId === b.runtimeId &&
    a.accountId === b.accountId
  );
}
export function modelIdentity(
  m: Pick<ProviderModel, 'providerId' | 'connectionId' | 'modelId'> &
    Partial<ProviderScope>,
): string {
  return JSON.stringify([
    m.providerId,
    m.connectionId,
    m.accountId,
    m.generation,
    m.runtimeId,
    m.modelId,
  ]);
}

// ── Direct OpenAI/Codex new-selection catalog (Pass-04 §10) ─────────────────
// The direct picker offers only the GPT-6 family for NEW selections; legacy
// ids stay resolvable for historical conversations (they are never deleted —
// only filtered from new-selection surfaces).
export const CODEX_DIRECT_MODEL_IDS = ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna'] as const;
export type CodexDirectModelId = (typeof CODEX_DIRECT_MODEL_IDS)[number];

export const CODEX_DIRECT_MODEL_LABELS: Record<CodexDirectModelId, string> = {
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-luna': 'GPT-6 Luna',
};

/** Legacy direct ids → migration target ('__default__' = catalog default row,
 * falling back to gpt-6.1-sol when no default exists). */
const CODEX_DIRECT_MIGRATION: Record<string, CodexDirectModelId | '__default__'> = {
  'gpt-5.6-sol': 'gpt-6.1-sol',
  'gpt-6-sol': 'gpt-6.1-sol',
  'gpt-5.6-luna': 'gpt-6-luna',
  'gpt-5.6-terra': '__default__',
  'gpt-5.5': '__default__',
};

/** True when a direct Codex model id is no longer a valid NEW selection. */
export function codexDirectDeprecated(modelId: string): boolean {
  return modelId in CODEX_DIRECT_MIGRATION;
}

/**
 * Map a persisted direct-Codex preference to a current selection.
 * Returns the migrated id, '__default__' for the catalog default row, or
 * null when the id is still current. Historical conversations keep their
 * stored model — this only migrates preference-style state.
 */
export function codexDirectMigration(modelId: string): CodexDirectModelId | '__default__' | null {
  return CODEX_DIRECT_MIGRATION[modelId] ?? null;
}
