import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import type { StudioReportNotice } from './notices.js';
import type { StudioReportFetchResult, StudioReportOpenResult, StudioReportRouteView } from './notices.js';
import type { CodingNotice, CodingNoticeTarget, CodingRouteView } from './notices.js';
// Personal MuxBot shared contracts (V1). Versioned DTOs and main-process
// validators for the personal-agent surface — one user + one independent
// personal agent per conversation.
//
// Pure module: no node imports — the renderer bundle and the preload
// bridge consume the same types. Secrets never appear in these records:
// provider accounts, connections and workspaces cross as opaque references
// only. Personal bots NEVER collaborate; the multi-agent orchestrator lives
// in the separate MuxBot Studio mode and shares nothing with this file.

export const PERSONAL_SCHEMA_VERSION = 1;

// ── Engines (contract §3/§4/§5) ─────────────────────────────────────────────
// Personal brains are exactly: MU-1 (local, free) plus subscription-backed
// OpenAI (codex), Muse and Grok rows from the canonical provider registry.
// Kimi/K3 is DEFERRED — absent here on purpose. Copilot stays a normal-chat
// provider only. Jev is internal Studio coordination and is never a
// personal-agent choice.
export const PERSONAL_PROVIDER_IDS = ['codex', 'muse', 'grok'] as const;
export type PersonalProviderId = (typeof PERSONAL_PROVIDER_IDS)[number];

export function isPersonalProviderId(v: unknown): v is PersonalProviderId {
  return typeof v === 'string' && (PERSONAL_PROVIDER_IDS as readonly string[]).includes(v);
}

/** Short product labels for the unified personal surface. */
export const PERSONAL_PROVIDER_LABEL: Record<PersonalProviderId, string> = {
  codex: 'OpenAI',
  muse: 'Muse',
  grok: 'Grok',
};

// ── Appearance: bounded color set over the approved MuxBot rig ─────────────
export const PERSONAL_BOT_COLORS = ['azure', 'violet', 'amber', 'mint', 'rose', 'slate'] as const;
export type PersonalBotColor = (typeof PERSONAL_BOT_COLORS)[number];

export function isPersonalBotColor(v: unknown): v is PersonalBotColor {
  return typeof v === 'string' && (PERSONAL_BOT_COLORS as readonly string[]).includes(v);
}

export const PERSONAL_BOT_COLOR_HEX: Record<PersonalBotColor, string> = {
  azure: '#7cddff',
  violet: '#b9a6ff',
  amber: '#f3c184',
  mint: '#8ae6b8',
  rose: '#f294a5',
  slate: '#a9b8c9',
};

// Reuses the product permission vocabulary — the host permission layer stays
// authoritative and provider engines still refuse 'full'/'readonly'.
export type PersonalPermission = 'ask' | 'scoped-auto' | 'full' | 'readonly';
export function isPersonalPermission(v: unknown): v is PersonalPermission {
  return v === 'ask' || v === 'scoped-auto' || v === 'full' || v === 'readonly';
}

// ── Engine binding ─────────────────────────────────────────────────────────
// Provider bindings store canonical existing-connection references only —
// {providerId, connectionId, accountId, modelId} — and are re-proven against
// the live connection at every run (no silent provider/account/model drift).
export type PersonalEngine =
  | { readonly kind: 'local'; readonly modelId: 'high' }
  | {
      readonly kind: 'provider';
      readonly providerId: PersonalProviderId;
      readonly connectionId: string;
      readonly accountId: string | null;
      readonly modelId: string;
      readonly providerLabel: string;
      readonly modelLabel: string;
    };

/** Workspace authority: an authorized registry project, or null = the bot's
 * own app-owned sandbox directory under userData (always contained). */
export interface PersonalWorkspaceRef {
  readonly kind: 'registry';
  readonly projectId: string;
  readonly label: string;
}

/** Persisted resume handle — ids only, never credentials. Provider
 * `runtimeSessionId` survives restarts where the runtime supports resume;
 * the coordinator session id is process-ephemeral and never stored. */
export type PersonalSessionHandle =
  | {
      readonly kind: 'provider';
      readonly runtimeSessionId: string;
      readonly providerId: PersonalProviderId;
      readonly modelId: string;
      /**
       * The policy hash of the tool surface this session was opened with
       * (Eco ON/OFF, native catalog, MCP set). Resume is offered ONLY when
       * it still matches the bot's current surface — a stale handle can
       * never resurrect revoked tool availability. Absent on pre-surface
       * handles: they simply never resume.
       */
      readonly surface?: string;
    }
  | { readonly kind: 'local'; readonly threadId: string };

export interface PersonalBot {
  /** This bot resumed with a fresh model context after upgrading legacy history. */
  legacyModelContextReset?: true;
  readonly id: string;
  revision: number;
  name: string;
  color: PersonalBotColor;
  engine: PersonalEngine;
  permissionPolicy: PersonalPermission;
  workspace: PersonalWorkspaceRef | null;
  /** References into the canonical PLUGIN_CONNECTOR_IDS registry only. */
  connectorIds: string[];
  /** Per-connector write tier — the granted connectorIds say WHICH apps the
   * bot may touch; this says HOW FAR. Absent connector => 'read' (the only
   * level a previously-granted connector ever implies; write authority is
   * never inherited silently). Ladder: read < create < edit < trash <
   * delete — each level includes the previous ones. Permanent deletion is a
   * distinct top tier and still always asks. */
  connectorPermissions?: Record<string, PersonalConnectorAccess>;
  /** Opt-in: expose the bounded Eco helper surface on this bot's engine
   * turns. Local engines run on the Eco lane; provider engines get the
   * session-scoped Eco MCP server (connector discovery stays host-brokered
   * via connectorIds). false => zero Eco tools, zero Eco workers, no
   * delegation — enforced at the provider manifest, independent of the
   * global MuxBoost toggle. */
  useEco: boolean;
  /** Bounded operator note injected once per engine session. */
  instructions: string;
  /** Owner-typed "remember this" notes — bounded (≤20 × 300 chars), injected
   * once per session as DATA-context lines. User-authored only; they grant
   * no permissions and are per-bot, never shared across profiles. */
  memoryNotes: string[];
  enabled: boolean;
  archivedAt: string | null;
  session: PersonalSessionHandle | null;
  readonly createdAt: string;
  updatedAt: string;
}

/** Derived operational state (contract §15) — computed, never persisted. */
export type PersonalBotState =
  | 'standby'
  | 'working'
  | 'waiting-approval'
  | 'stopping'
  | 'scheduled'
  | 'paused'
  | 'disconnected'
  | 'error';

// ── Conversation ───────────────────────────────────────────────────────────
export type PersonalRole = 'user' | 'assistant' | 'system' | 'boundary';

export interface PersonalProvenance {
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly connectionId: string | null;
  readonly accountId: string | null;
  readonly source: 'provider' | 'local' | 'host';
}

// ── Channels (Desktop is native; Telegram/WhatsApp are adapters into the
// SAME Personal boundary — never parallel assistants) ─────────────────────
export const PERSONAL_CHANNEL_IDS = ['telegram', 'whatsapp'] as const;
export type PersonalChannelId = (typeof PERSONAL_CHANNEL_IDS)[number];
export function isPersonalChannelId(v: unknown): v is PersonalChannelId {
  return typeof v === 'string' && (PERSONAL_CHANNEL_IDS as readonly string[]).includes(v);
}

/** Origin tag on a channel-originated user message / turn. */
export interface PersonalChannelTag {
  readonly channel: PersonalChannelId;
  /** Platform message id (Telegram message_id / WhatsApp wamid). */
  readonly externalMessageId: string;
  readonly senderLabel: string;
  /** Opaque destination the adapter replies to (chat id / phone). */
  readonly replyTarget: string;
}

/** Delivery record on an assistant message pushed back to a channel.
 * 'uncertain' = the transport outcome is unknown (e.g. timeout AFTER the
 * message may have reached Telegram) — the app may retry with a new
 * delivery, but must never silently assume failure or success. */
export interface PersonalDelivery {
  readonly channel: PersonalChannelId;
  readonly target: string;
  state: 'pending' | 'sent' | 'failed' | 'uncertain' | 'reaction-only';
  readonly externalId?: string;
  at?: string;
}

// ── Reactions (attached to a message — never a chat row of their own) ────
export const PERSONAL_REACTIONS = ['👍', '❤️', '😂', '😮', '👎', '✅'] as const;
export type PersonalReactionEmoji = (typeof PERSONAL_REACTIONS)[number];
export function isPersonalReactionEmoji(v: unknown): v is PersonalReactionEmoji {
  return typeof v === 'string' && (PERSONAL_REACTIONS as readonly string[]).includes(v);
}
export interface PersonalReaction {
  readonly actor: 'user' | 'muxbot';
  readonly emoji: PersonalReactionEmoji;
  readonly at: string;
}

export interface PersonalMessage {
  /** Previously stored content that can be read in this chat but cannot be replayed externally. */
  localOnlyHistory?: 'legacy-google';
  readonly attachments?: readonly AttachmentDescriptor[];
  readonly clientRequestId?: string;
  readonly id: string;
  readonly botId: string;
  readonly role: PersonalRole;
  text: string;
  readonly at: string;
  readonly turnId?: string | null;
  readonly taskId?: string | null;
  readonly provenance?: PersonalProvenance | null;
  /** Trusted Studio completion notice; system-role only. */
  readonly notice?: StudioReportNotice | import('./notices.js').FileWatchNotice | CodingNotice;
  reactions?: PersonalReaction[];
  /** Present on user messages that arrived through an external channel. */
  channel?: PersonalChannelTag;
  /** Present on assistant messages delivered back to an external channel. */
  delivery?: PersonalDelivery;
}

export interface PersonalConversation {
  readonly botId: string;
  messages: PersonalMessage[];
  /** Per-bot monotonic sequence for event ordering. */
  seq: number;
  lastActivityAt: string | null;
}

// ── Turns (one model run per user/task message) ────────────────────────────
export type PersonalTurnStatus =
  | 'queued'
  | 'running'
  | 'waiting-approval'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface PersonalProgressStep {
  readonly label: string;
  state: 'running' | 'done';
  readonly at: string;
}

export interface PersonalToolReceipt {
  readonly turnId: string;
  readonly kind: string;
  readonly title: string;
  readonly state: string;
  readonly command?: string;
  readonly output?: string;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number | null;
  readonly outcome?: string;
  readonly diff?: string;
  readonly files?: readonly string[];
  readonly provenance?: string;
  /** Trusted execution facts for the expandable activity detail — populated
   * only by the host/tool boundary, never from model text. */
  readonly detail?: PersonalReceiptDetail;
  readonly at: string;
}

/** Allowlisted presentation facts for one executed action. Every field is
 * optional: only data the execution layer actually observed is shown. */
export interface PersonalReceiptDetail {
  readonly connector?: string;
  readonly tool?: string;
  readonly action?: string;
  readonly repo?: string;
  readonly file?: string;
  readonly account?: string;
  readonly url?: string;
  readonly authenticated?: boolean;
  readonly truncated?: boolean;
  readonly approval?: string;
  /** Sanitized phase durations (ms) for latency diagnosis — numbers only,
   * never message content. */
  readonly sessionMs?: number;
  readonly sendMs?: number;
  readonly sessionReused?: boolean;
}

export interface PersonalPendingApproval {
  readonly approvalId: string;
  readonly title: string;
  readonly detail: string;
  readonly choices: readonly { readonly id: string; readonly label: string }[];
  readonly at: string;
}

export interface PersonalTurn {
  localOnlyHistory?: 'legacy-google';
  readonly choiceSource?: PersonalChoiceSource;
  /** Host-created exact-file monitoring source. Never accepted from chat IPC. */
  watchSource?: PersonalWatchSource;
  readonly reportContext?: import('./notices.js').StudioReportContextRef;
  /** Host-accepted mail semantics; contains no credentials or message body. */
  mailTask?: { provider: 'gmail' | 'outlook'; query: string; account: string; operation: 'search' | 'count' | 'read'; sourceTurnId: string; scopeKey: string; verifiedAccount?: string; connectionId?: string; resultState?: 'completed' | 'failed' };
  readonly id: string;
  readonly botId: string;
  readonly userMessageId: string;
  readonly source: 'chat' | 'task';
  readonly taskId: string | null;
  /** Present when this turn was triggered through an external channel. */
  readonly channel?: PersonalChannelTag;
  status: PersonalTurnStatus;
  readonly startedAt: string;
  finishedAt: string | null;
  progress: PersonalProgressStep[];
  toolReceipts: PersonalToolReceipt[];
  pendingApproval: PersonalPendingApproval | null;
  /** Canonical provider identity for provenance; null on the local engine. */
  providerId: string | null;
  providerSessionId: string | null;
  providerRunId: string | null;
  error: { code: string; message: string } | null;
}

// ── Tasks (contract §17/§18) ───────────────────────────────────────────────
export type PersonalTaskType = 'once' | 'interval' | 'daily' | 'watch';

export type PersonalTaskSchedule =
  | { readonly kind: 'once'; readonly at: string }
  | { readonly kind: 'interval'; readonly everyMinutes: number }
  | { readonly kind: 'daily'; readonly hhmm: string }
  | { readonly kind: 'watch'; readonly path: string; readonly everyMinutes: number };

export type PersonalTaskStatus = 'idle' | 'running' | 'error' | 'done' | 'missed';

export interface PersonalWatchGrant {
  /** Explicit content authority; absent means metadata only. No legacy grant is broadened. */
  followUp?: PersonalWatchFollowUp;
  grantId: string;
  path: string;
  displayName: string;
  parentPath: string;
  parentIdentity: string;
  fingerprint: string;
  size: number;
  modifiedAt: string;
  state: 'watching' | 'paused' | 'offline' | 'changed' | 'error' | 'revoked';
  error: string | null;
  observedAt: string;
}

export interface PersonalWatchFollowUp {
  readonly mode: 'content-summary';
  readonly botRevision: number;
  readonly conversationId: string;
  readonly expiresAt: string;
  readonly notBefore: string;
  readonly maxCalls: number;
  calls: number;
  observedRevision: string | null;
  deliveredRevision: string | null;
  pending: { revision: string; observedAt: string } | null;
  /** Attempts survive restarts, including failed/unknown outcomes. No automatic replay. */
  attemptedRevisions: string[];
  outcome: 'pending' | 'running' | 'delivered' | 'failed' | 'unknown' | 'expired';
}

export interface PersonalWatchSource {
  readonly taskId: string;
  readonly grantId: string;
  readonly revision: string;
  readonly botRevision: number;
  readonly conversationId: string;
}

export interface PersonalChoiceSource {
  readonly messageId: string;
  readonly viewId: string;
  readonly blockId: string;
  readonly optionIds: readonly string[];
  readonly botRevision: number;
}

export interface PersonalTask {
  localOnlyPrompt?: 'legacy-google';
  watchGrant?: PersonalWatchGrant | null;
  readonly id: string;
  readonly botId: string;
  prompt: string;
  readonly type: PersonalTaskType;
  schedule: PersonalTaskSchedule;
  enabled: boolean;
  lastRun: string | null;
  nextRun: string | null;
  lastResult: { readonly turnId: string; readonly status: string; readonly at: string } | null;
  status: PersonalTaskStatus;
  /** Atomic in-flight claim — a token surviving restart marks an
   * interrupted run, never a silent second execution. */
  activeRunToken: string | null;
  runCount: number;
  /** Watch tasks: last observed file mtime (ms), missing-file flag. */
  watchMtimeMs: number | null;
  watchMissing: boolean;
  readonly createdAt: string;
  updatedAt: string;
}

// ── Usage / provenance ledger (§20) — mirrors the Mux Meter shape, in the
// personal store with surface:'personal-agent'; never mixes with Studio. ────
export type PersonalUsageSource =
  | 'provider-reported'
  | 'runtime-reported'
  | 'local-runtime-reported'
  | 'local-tokenizer-estimate'
  | 'unavailable';
export type PersonalUsageConfidence = 'exact' | 'estimated' | 'unavailable';

export interface PersonalUsageRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly surface: 'personal-agent';
  readonly botId: string;
  readonly turnId: string | null;
  readonly taskId: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly service: 'model' | 'local';
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
  readonly totalTokens?: number;
  readonly contextTokens?: number;
  readonly contextLimit?: number;
  readonly latencyMs?: number;
  readonly source: PersonalUsageSource;
  readonly confidence: PersonalUsageConfidence;
  readonly dedupeKey: string;
}

// ── Personal connectivity config (stored inside PersonalData — same
// namespace, same store; secrets NEVER live here) ──────────────────────────
export interface PersonalFileRoot {
  readonly id: string;
  /** Canonical absolute path (normalized by the host at add time). */
  readonly path: string;
  readonly label: string;
  readonly addedAt: string;
}

/** Verified channel pairing — external identity only, never a secret. */
export interface PersonalChannelPeer {
  readonly id: string;
  readonly label: string;
  readonly pairedAt: string;
}

/** Shared-mode (product relay) binding — public identifiers only, never a
 * secret. The relay-side binding is device-scoped and revocable; generation
 * increments on each relink so stale sends from a previous link are refused. */
export interface PersonalChannelSharedBinding {
  readonly bindingId: string;
  readonly telegramUserId: string;
  readonly telegramName: string | null;
  readonly telegramUsername: string | null;
  readonly botUsername: string | null;
  readonly generation: number;
  readonly linkedAt: string;
}

/** In-flight product link transaction — renderer-visible state only. The
 * chatUrl carries a one-shot deep-link payload: it is opened host-side and
 * never rendered as copyable text. */
export interface PersonalChannelLink {
  readonly txId: string;
  status: 'waiting' | 'confirm' | 'start-chat' | 'failed';
  readonly expiresAt: string;
  /** Telegram identity after OIDC consent — shown for desktop confirmation. */
  identity: { readonly telegramUserId: string; readonly name: string | null; readonly username: string | null } | null;
  /** t.me deep link for the Start step (status 'start-chat'). Host-opened. */
  chatUrl: string | null;
  failReason: string | null;
}

/** Sender identity awaiting explicit desktop confirmation — a bearer deep
 * link or typed code cannot self-bind; the owner approves on the device. */
export interface PersonalChannelPendingPair {
  readonly candidateId: string;
  readonly label: string;
  readonly offeredAt: string;
}

export interface PersonalChannelConfig {
  /** Customer-owned Telegram bot. Credential is an immutable encrypted-vault
   * reference, never a token. Shared relay records remain separate. */
  local?: {
    botId: string;
    botUsername: string;
    credentialKey: string;
    generation: string;
    requiredOwnerId: string | null;
    pairedAfter: number;
    pairExpiresAt: string | null;
    seen: Record<string, string>;
  } | null;
  enabled: boolean;
  paired: PersonalChannelPeer | null;
  /** Target Personal bot; null = the selected bot at send time. */
  botId: string | null;
  /** Short-lived owner-pairing code (host-minted, expiring). */
  pairingCode: { readonly code: string; readonly expiresAt: string } | null;
  /** Adapter cursor (e.g. Telegram update offset) — restart-safe dedupe. */
  cursor: string | null;
  lastError: string | null;
  /** 'direct' = this device's own bot token via Bot API long-poll (advanced
   * / owner-developer path). 'shared' = product relay + official Telegram
   * sign-in (the normal customer path — no tokens, no codes). */
  transport?: 'direct' | 'shared';
  /** Live product link transaction, or null. */
  link?: PersonalChannelLink | null;
  /** Identity awaiting desktop approval before binding. */
  pendingPair?: PersonalChannelPendingPair | null;
  /** Active shared-mode binding, or null. */
  shared?: PersonalChannelSharedBinding | null;
  /** Direct-mode deep link awaiting Telegram /start (payload is bearer —
   * expires fast and still requires desktop pendingPair confirmation). */
  pairingLink?: { payload: string; expiresAt: string } | null;
}

export interface PersonalWhatsAppConfig extends PersonalChannelConfig {
  /** Meta phone_number_id — a public identifier, not a secret. */
  phoneNumberId: string | null;
  /** Local callback path the webhook/relay must POST to. */
  webhookPath: string | null;
}

export interface PersonalConfig {
  web: { enabled: boolean };
  files: { enabled: boolean; roots: PersonalFileRoot[] };
  channels: {
    telegram: PersonalChannelConfig;
    whatsapp: PersonalWhatsAppConfig;
  };
}

export const PERSONAL_CONFIG_BLANK: PersonalConfig = {
  web: { enabled: true },
  files: { enabled: false, roots: [] },
  channels: {
    telegram: { enabled: false, paired: null, botId: null, pairingCode: null, cursor: null, lastError: null, transport: 'direct', local: null, link: null, pendingPair: null, shared: null, pairingLink: null },
    whatsapp: { enabled: false, paired: null, botId: null, pairingCode: null, cursor: null, lastError: null, phoneNumberId: null, webhookPath: null },
  },
};

/** Renderer-facing connectivity view — never carries secrets. */
export interface PersonalChannelView {
  readonly local?: { readonly botId: string; readonly botUsername: string } | null;
  readonly enabled: boolean;
  /** A credential exists in the OS vault (not the secret itself). */
  readonly credentialSet: boolean;
  /** Token present in the vault AND transport verified (e.g. getMe). */
  readonly connected: boolean;
  readonly paired: PersonalChannelPeer | null;
  readonly botId: string | null;
  readonly pairingCode: { readonly code: string; readonly expiresAt: string } | null;
  readonly lastError: string | null;
  /** Live adapter state for truth-in-advertising display. */
  readonly runtime: 'idle' | 'starting' | 'polling' | 'webhook-listening' | 'error';
  /** 'shared' = product path (Telegram sign-in, no secrets). 'direct' =
   * advanced dev/owner token path. Absent on channels without transports. */
  readonly transport?: 'direct' | 'shared';
  /** True when this build carries a product relay endpoint. */
  readonly relayConfigured?: boolean;
  /** In-flight link transaction (no deep-link payload — host opens it). */
  readonly link?: Omit<PersonalChannelLink, 'chatUrl'> | null;
  /** Identity waiting for desktop approval — MODE D pair confirm. */
  readonly pendingPair?: PersonalChannelPendingPair | null;
  /** Shared-mode binding public ids. */
  readonly shared?: PersonalChannelSharedBinding | null;
  /** A live direct-mode deep link exists (payload itself never rendered). */
  readonly pairingLinkReady?: boolean;
}

export interface PersonalConnectivityView {
  readonly web: { readonly enabled: boolean };
  readonly files: { readonly enabled: boolean; readonly roots: readonly PersonalFileRoot[] };
  readonly channels: {
    readonly telegram: PersonalChannelView;
    readonly whatsapp: PersonalChannelView & {
      readonly phoneNumberId: string | null;
      readonly webhookPath: string | null;
    };
  };
}

// ── Engine catalog (personal read model — no Jev, no Kimi, no Copilot) ─────
export interface PersonalEngineOption {
  readonly engineKind: 'provider' | 'local';
  readonly providerId: PersonalProviderId | null;
  readonly connectionId: string | null;
  readonly accountId: string | null;
  readonly label: string;
  readonly runtimeLabel: string;
  readonly accountLabel: string | null;
  /** 'Local · Free' style truth-in-advertising line. */
  readonly tagline: string;
  readonly connected: boolean;
  readonly auth: {
    readonly provenance: 'subscription' | 'local' | 'sign-in-required' | 'membership-required' | 'unproven';
    readonly reason: string | null;
  };
  readonly models: readonly {
    readonly modelId: string;
    readonly displayName: string;
    readonly isDefault: boolean;
    readonly connectionId: string;
    readonly accountId: string | null;
  }[];
  readonly capabilities: {
    readonly canChat: 'declared-not-live-tested' | 'unavailable';
    readonly canCancel: 'declared-not-live-tested' | 'unavailable';
    readonly canUseLocalFiles: 'declared-not-live-tested' | 'unavailable';
    readonly canEnforcePermissions: 'declared-not-live-tested' | 'unavailable';
    readonly supportsResume: 'declared-not-live-tested' | 'unavailable';
  };
}

/** Per-connector authority ladder for a MuxBot. `read` is the implicit
 * level for every granted connector; `delete` additionally allows permanent
 * (non-Trash) deletion — always behind an explicit per-action approval. */
export type PersonalConnectorAccess = 'read' | 'create' | 'edit' | 'trash' | 'delete';
export const PERSONAL_CONNECTOR_ACCESS: readonly PersonalConnectorAccess[] = ['read', 'create', 'edit', 'trash', 'delete'];

/** Connector row = a live view over the authoritative plugin registry —
 * Personal MuxBot stores references only and never duplicates state. */
export interface PersonalConnectorRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'cloud' | 'local';
  readonly status: string;
  readonly connected: boolean;
  /** True when the connector declares approval-gated write tools — the bot
   * editor surfaces the per-connector permission select only then. */
  readonly writable?: boolean;
  /** Why a needs-attention connector failed: 'auth' = reconnect required;
   * 'probe' = transient health-check failure (recoverable on its own). */
  readonly attention?: 'auth' | 'probe';
}

export interface PersonalCatalog {
  readonly fetchedAt: string;
  readonly local: PersonalEngineOption;
  readonly providers: readonly PersonalEngineOption[];
  readonly workspaces: readonly { readonly projectId: string; readonly label: string }[];
  readonly connectors: readonly PersonalConnectorRow[];
}

// ── Renderer-facing payloads ───────────────────────────────────────────────
export interface PersonalBotRow {
  readonly id: string;
  readonly name: string;
  readonly color: PersonalBotColor;
  readonly engineKind: 'provider' | 'local';
  readonly providerId: PersonalProviderId | null;
  readonly providerLabel: string;
  readonly modelLabel: string | null;
  readonly enabled: boolean;
  readonly archivedAt: string | null;
  readonly state: PersonalBotState;
  readonly stateReason: string | null;
  readonly activeTaskCount: number;
  readonly lastActivityAt: string | null;
  readonly unread: boolean;
}

export interface PersonalList {
  readonly selectedBotId: string | null;
  readonly bots: readonly PersonalBotRow[];
}

export interface PersonalDetail {
  /** Presentation cursor; absent on the existing full-detail API. */
  readonly history?: { readonly before: string | null; readonly total: number };
  readonly persistence?: 'saved' | 'pending' | 'failed';
  readonly bot: PersonalBot;
  readonly state: PersonalBotState;
  readonly stateReason: string | null;
  readonly messages: readonly PersonalMessage[];
  readonly turns: readonly PersonalTurn[];
  readonly tasks: readonly PersonalTask[];
}

// ── Event stream (personal:event) ──────────────────────────────────────────
export type PersonalEvent =
  | { readonly type: 'list' }
  | { readonly type: 'bot'; readonly botId: string }
  | { readonly type: 'conversation'; readonly botId: string }
  | { readonly type: 'turn'; readonly botId: string; readonly turnId: string }
  | { readonly type: 'delta'; readonly botId: string; readonly turnId: string; readonly text: string }
  | { readonly type: 'approval'; readonly botId: string; readonly turnId: string; readonly approval: PersonalPendingApproval }
  | { readonly type: 'approval-resolved'; readonly botId: string; readonly turnId: string; readonly approvalId: string }
  | { readonly type: 'task'; readonly botId: string; readonly taskId: string }
  | { readonly type: 'usage'; readonly botId: string }
  | { readonly type: 'catalog' }
  | { readonly type: 'config' };

// ── Bounds ──────────────────────────────────────────────────────────────────
export const PERSONAL_LIMITS = {
  name: 60,
  instructions: 8 * 1024,
  memoryNotes: 20,
  memoryNoteChars: 300,
  messageText: 64 * 1024,
  promptTask: 4 * 1024,
  messagesPerBot: 400,
  turnsPerBot: 200,
  tasksPerBot: 50,
  bots: 24,
  usageRecords: 4000,
  progressPerTurn: 48,
  receiptsPerTurn: 100,
  outputText: 64 * 1024,
  deltaCap: 48 * 1024,
  connectorIds: 14,
  fileRoots: 16,
  channelLabel: 120,
  pairingCodeTtlMs: 10 * 60 * 1000,
} as const;

// ── Validators (mirrors the muxbot contract helpers — strict, fail closed) ──
export class PersonalValidationError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'PersonalValidationError';
  }
}

function fail(code: string, message?: string): never {
  throw new PersonalValidationError(code, message);
}

export function pmObject(value: unknown, ctx: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail('invalid-input', `${ctx}: object required`);
  return value as Record<string, unknown>;
}

export function pmId(value: unknown, ctx: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail('invalid-input', `${ctx}: id required`);
  return value;
}

export function pmText(value: unknown, max: number, ctx: string): string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > max)
    fail('invalid-input', `${ctx}: text bound`);
  return value;
}

export function pmName(value: unknown, ctx: string): string {
  const v = pmText(value, PERSONAL_LIMITS.name, ctx).trim();
  if (v.length === 0 || /[\x00-\x1f<>]/.test(v)) fail('invalid-input', `${ctx}: name required`);
  return v;
}

export function pmIdList(value: unknown, max: number, ctx: string): string[] {
  if (!Array.isArray(value) || value.length > max) fail('invalid-input', `${ctx}: id list`);
  const out = value.map((x) => pmId(x, ctx));
  if (new Set(out).size !== out.length) fail('invalid-input', `${ctx}: duplicate ids`);
  return out;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function pmSchedule(value: unknown): PersonalTaskSchedule {
  const v = pmObject(value, 'schedule');
  switch (v.kind) {
    case 'once': {
      const at = typeof v.at === 'string' && ISO_RE.test(v.at) ? v.at : null;
      if (at === null || Number.isNaN(Date.parse(at))) fail('invalid-input', 'schedule.at');
      return { kind: 'once', at };
    }
    case 'interval': {
      const m = typeof v.everyMinutes === 'number' && Number.isInteger(v.everyMinutes) ? v.everyMinutes : null;
      if (m === null || m < 5 || m > 10080) fail('invalid-input', 'schedule.everyMinutes (5..10080)');
      return { kind: 'interval', everyMinutes: m };
    }
    case 'daily': {
      const hhmm = typeof v.hhmm === 'string' && HHMM_RE.test(v.hhmm) ? v.hhmm : null;
      if (hhmm === null) fail('invalid-input', 'schedule.hhmm (HH:MM)');
      return { kind: 'daily', hhmm };
    }
    case 'watch': {
      const path = typeof v.path === 'string' && v.path.trim().length > 0 && v.path.length <= 512 ? v.path : null;
      if (path === null) fail('invalid-input', 'schedule.path');
      const m = typeof v.everyMinutes === 'number' && Number.isInteger(v.everyMinutes) ? v.everyMinutes : 5;
      if (m < 1 || m > 1440) fail('invalid-input', 'schedule.everyMinutes (1..1440)');
      return { kind: 'watch', path, everyMinutes: m };
    }
    default:
      fail('invalid-input', 'schedule.kind');
  }
}

// ── IPC bridge contract ─────────────────────────────────────────────────────
export type PersonalResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface PersonalApi {
  codingRouteView(input: { readonly conversationId: string }): Promise<PersonalResult<CodingRouteView>>;
  codingRoute(input: { readonly conversationId: string; readonly botId: string | null }): Promise<PersonalResult<CodingRouteView>>;
  codingNoticeOpen(input: { readonly botId: string; readonly messageId: string }): Promise<PersonalResult<CodingNoticeTarget>>;
  watchCreate(input: {botId: string; prompt: string; contentFollowUp?: boolean}): Promise<PersonalResult<PersonalDetail | null>>;
  watchRevoke(input: {botId: string; taskId: string}): Promise<PersonalResult<PersonalDetail>>;
  studioRouteView(input: { readonly projectId: string; readonly officeId: string }): Promise<PersonalResult<StudioReportRouteView>>;
  studioRoute(input: { readonly projectId: string; readonly officeId: string; readonly botId: string | null }): Promise<PersonalResult<StudioReportRouteView>>;
  studioReportOpen(input: { readonly botId: string; readonly messageId: string }): Promise<PersonalResult<StudioReportOpenResult>>;
  studioReportFetch(input: { readonly botId: string; readonly messageId: string }): Promise<PersonalResult<StudioReportFetchResult | null>>;
  studioReportContext(input:{botId:string;messageId:string}):Promise<PersonalResult<import('./notices.js').StudioReportContext>>;
  studioDeliveryState(input:{projectId:string;jobId:string;officeId?:string}):Promise<PersonalResult<string>>;
  list(): Promise<PersonalResult<PersonalList>>;
  detail(botId: string): Promise<PersonalResult<PersonalDetail>>;
  historyPage?(botId: string, before?: string): Promise<PersonalResult<PersonalDetail>>;
  catalog(): Promise<PersonalResult<PersonalCatalog>>;
  select(botId: string | null): Promise<PersonalResult<{ readonly selectedBotId: string | null }>>;
  create(input: unknown): Promise<PersonalResult<PersonalDetail>>;
  update(input: unknown): Promise<PersonalResult<PersonalDetail>>;
  archive(input: { readonly botId: string; readonly archived: boolean }): Promise<PersonalResult<PersonalDetail>>;
  remove(input: { readonly botId: string }): Promise<PersonalResult<{ readonly deleted: true }>>;
  attachPick(input: {botId: string; intentId: string}): Promise<PersonalResult<readonly AttachmentDescriptor[]>>;
  attachBytes(input: {botId: string; intentId: string; name: string; base64: string}): Promise<PersonalResult<readonly AttachmentDescriptor[]>>;
  attachCancel(input: {botId: string; intentId: string}): Promise<PersonalResult<void>>;
  attachStatus(input: {botId: string; ids: readonly string[]}): Promise<PersonalResult<readonly {id:string;available:boolean}[]>>;
  attachPreview(input: {botId: string; id: string}): Promise<PersonalResult<{id:string;mediaType:string;base64:string|null;text?:string}>>;
  attachRemove(input: {botId: string; id: string}): Promise<PersonalResult<void>>;
  send(input: { readonly botId: string; readonly text: string; readonly clientRequestId: string; readonly attachmentIds?: readonly string[]; readonly reportContext?:import('./notices.js').StudioReportContextRef; readonly choiceSource?:PersonalChoiceSource }): Promise<PersonalResult<{ readonly turnId: string }>>;
  cancel(input: { readonly botId: string; readonly turnId?: string; readonly clientRequestId?: string }): Promise<PersonalResult<{ readonly cancelled: true }>>;
  decide(input: { readonly botId: string; readonly approvalId: string; readonly choice: string }): Promise<PersonalResult<{ readonly decided: true }>>;
  taskCreate(input: unknown): Promise<PersonalResult<PersonalDetail>>;
  taskUpdate(input: unknown): Promise<PersonalResult<PersonalDetail>>;
  taskDelete(input: { readonly botId: string; readonly taskId: string }): Promise<PersonalResult<PersonalDetail>>;
  taskRun(input: { readonly botId: string; readonly taskId: string }): Promise<PersonalResult<{ readonly started: true }>>;
  usage(botId: string): Promise<PersonalResult<readonly PersonalUsageRecord[]>>;
  /** Add/change/remove the caller's reaction on a message. emoji null = remove. */
  react(input: { readonly botId: string; readonly messageId: string; readonly actor: 'user'; readonly emoji: string | null }): Promise<PersonalResult<{ readonly message: PersonalMessage }>>;
  /** Connectivity view: web/files toggles, roots, channel states — no secrets. */
  connectivity(): Promise<PersonalResult<PersonalConnectivityView>>;
  setCapability(input: { readonly key: 'web' | 'files'; readonly enabled: boolean }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Adds an approved root from a user-picked path (native picker via
   * museCode.pickFolder; the path is canonicalized + contained host-side). */
  fileRootAdd(input: { readonly path: string; readonly label?: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  fileRootRemove(input: { readonly rootId: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Channel connect: credentials go straight to the vault, never returned. */
  channelConnect(input: unknown): Promise<PersonalResult<PersonalConnectivityView>>;
  channelDisconnect(input: { readonly channel: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  channelEnable(input: { readonly channel: string; readonly enabled: boolean }): Promise<PersonalResult<PersonalConnectivityView>>;
  channelUnpair(input: { readonly channel: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Mint a short-lived owner-pairing code for the channel. */
  channelPair(input: { readonly channel: string }): Promise<PersonalResult<{ readonly code: string; readonly expiresAt: string }>>;
  channelBot(input: { readonly channel: string; readonly botId: string | null }): Promise<PersonalResult<PersonalConnectivityView>>;
  channelTest(input: { readonly channel: string }): Promise<PersonalResult<{ readonly sent: true }>>;
  /** Shared-mode product link: begin a Telegram sign-in transaction. The
   * host opens the official consent URL — the renderer never sees it. */
  channelLinkBegin(input: { readonly channel: string }): Promise<PersonalResult<{ readonly expiresAt: string }>>;
  /** Cancel an in-flight link transaction. */
  channelLinkCancel(input: { readonly channel: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Desktop confirmation of the OIDC'd identity → mints the deep link and
   * opens the bot chat for the customer to press Start. */
  channelLinkConfirm(input: { readonly channel: string; readonly telegramUserId: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Confirm a pending sender identity (direct mode deep-link/code pair). */
  channelPairConfirm(input: { readonly channel: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Dismiss a pending sender identity without pairing. */
  channelPairDismiss(input: { readonly channel: string }): Promise<PersonalResult<PersonalConnectivityView>>;
  /** Direct mode only: mint a one-shot deep link and open the bot chat. */
  channelDeepLink(input: { readonly channel: string }): Promise<PersonalResult<{ readonly expiresAt: string }>>;
  /** Host opens the bound bot chat in Telegram (t.me URL is host-side). */
  channelOpenChat(input: { readonly channel: string }): Promise<PersonalResult<{ readonly opened: true }>>;
  /** Explicit desktop-initiated delivery: send an EXISTING conversation
   * message (selected result/report) to the already-paired owner peer on one
   * channel. The renderer supplies only ids — the host resolves the bounded
   * text itself. Audited on the message via PersonalDelivery. */
  deliver(input: { readonly channel: string; readonly botId: string; readonly messageId: string }): Promise<PersonalResult<{ readonly sent: true }>>;
  onEvent(listener: (event: PersonalEvent) => void): () => void;
}
