// MuxBot shared contracts (V1). Versioned DTOs and main-process validators.
// Pure module: no node imports — the renderer bundle and the preload bridge
// consume the same types. Secrets never appear in these records: accounts,
// providers and workspaces cross as opaque references only.

export const MUXBOT_SCHEMA_VERSION = 1;

// ── Fixed seat vocabulary (contract §11) ────────────────────────────────────
export const MANAGEMENT_SLOTS = [
  'manager',
  'meeting-1',
  'meeting-2',
  'meeting-3',
  'meeting-4',
  'meeting-5',
  'coordinator',
] as const;
export const WORK_SLOTS = [
  'supervisor',
  'worker-1',
  'worker-2',
  'worker-3',
  'worker-4',
  'worker-5',
  'worker-6',
  'coordinator',
] as const;
export type ManagementSlot = (typeof MANAGEMENT_SLOTS)[number];
export type WorkSlot = (typeof WORK_SLOTS)[number];
export type SlotKey = ManagementSlot | WorkSlot;

export function slotsFor(type: MuxBotOfficeType): readonly SlotKey[] {
  return type === 'management' ? MANAGEMENT_SLOTS : WORK_SLOTS;
}

/** Seat → default role identity. Bounded specialization stays user text. */
export function defaultRoleFor(slot: SlotKey): string {
  if (slot === 'manager') return 'manager';
  if (slot === 'supervisor') return 'supervisor';
  if (slot === 'coordinator') return 'coordinator';
  if (slot.startsWith('meeting-')) return 'advisor';
  return 'worker';
}

export type MuxBotOfficeType = 'management' | 'work';

// ── Office Operating Layer vocabulary (core runtime law) ────────────────────
// Three axes stay permanently separate: OFFICE FUNCTION (officeClass +
// department + capabilities), SEAT ROLE (responsibility), and MODEL (the
// provider/model/effort assigned to the seat). The model never implies a role.
export const MUXBOT_OFFICE_LAYER_VERSION = 1;
export type MuxBotOfficeClass = 'MANAGEMENT' | 'WORK';
export const MUXBOT_DEPARTMENTS = ['research', 'review', 'development', 'qa', 'security', 'execution', 'quant', 'operations', 'custom'] as const;
export type MuxBotDepartment = (typeof MUXBOT_DEPARTMENTS)[number];
export const MUXBOT_SEAT_ROLES = ['manager', 'coordinator', 'advisor', 'lead', 'worker', 'researcher', 'reviewer', 'analyst', 'executor', 'qa', 'security', 'custom'] as const;
export type MuxBotSeatRole = (typeof MUXBOT_SEAT_ROLES)[number];
/** Control-plane roles: the only roles a Management office may seat. */
export const MANAGEMENT_SEAT_ROLES: readonly MuxBotSeatRole[] = ['manager', 'coordinator', 'advisor'];
/** Bounded capability tag: lowercase word, custom tags allowed. */
export const MUXBOT_CAPABILITY_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MUXBOT_MAX_CAPABILITIES = 12;

export function isMuxBotDepartment(v: unknown): v is MuxBotDepartment {
  return typeof v === 'string' && (MUXBOT_DEPARTMENTS as readonly string[]).includes(v);
}
export function isMuxBotSeatRole(v: unknown): v is MuxBotSeatRole {
  return typeof v === 'string' && (MUXBOT_SEAT_ROLES as readonly string[]).includes(v);
}
export function officeClassFor(type: MuxBotOfficeType): MuxBotOfficeClass {
  return type === 'management' ? 'MANAGEMENT' : 'WORK';
}

/** Typed relation between two offices inside one work graph. */
export type MuxBotRelationKind = 'dispatch' | 'dependency' | 'follow-up' | 'review' | 'review-challenge' | 'return' | 'escalation' | 'collaboration' | 'assistance';

/** A declared, plan-authorized Work↔Work relation (horizontal flow). */
export interface MuxBotPlanRelation {
  readonly fromOfficeId: string;
  readonly toOfficeId: string;
  readonly kind: 'collaboration' | 'follow-up' | 'dependency' | 'review';
  /** Collaboration relations may be declared bidirectional (A↔B). */
  readonly bidirectional: boolean;
  /** Optional scope: the relation only authorizes this package's traffic. */
  readonly workPackageId: string | null;
  readonly reason: string;
}

/** Independent review requirement on one work package. */
export interface MuxBotReviewRequirement {
  readonly required: boolean;
  /** Office that must review (distinct from the author office where possible). */
  readonly reviewerOfficeId: string | null;
  readonly reviewerRole: MuxBotSeatRole;
  /** Bounded CHALLENGE → correction rounds before the review stays unresolved. */
  readonly maxCorrections: number;
  readonly instructions: string;
}

/** Current work-graph contract version. v1 = pre-decision-gate graphs
 * (executor packets could exist runnable before Management adjudication);
 * v2 = decision-gated graph (decision-activated packets + recorded decide
 * step). Persisted project graphs older than this are upgraded at admission —
 * never silently executed. */
export const MUXBOT_WORKGRAPH_VERSION = 2;

/** Template-declared work graph (configuration over the generic layer). */
export interface MuxBotWorkGraphTemplate {
  readonly version: number;
  readonly packets: readonly MuxBotWorkPacket[];
  readonly relations: readonly MuxBotPlanRelation[];
  /** Management synthesis contract text (e.g. a strict decision schema). */
  readonly synthesisInstructions: string;
  /** Mid-route Management adjudication contract — the prompt for the 'decide'
   * step that gates decision-activated packets. Absent = generic
   * {"decision":"..."} contract applies. */
  readonly decisionPrompt?: string;
  /** Generic capability ownership map — workspace configuration over the
   * Mux Capability & Assistance layer. Absent = the registry derives
   * ownership from office `capabilities` tags (legacy default). */
  readonly capabilities?: readonly MuxBotCapabilitySpec[];
  /** Workspace network policy for `public-http-read`: when present, only
   * these host names (exact or subdomain) may be reached — enforced on the
   * initial URL AND every redirect hop, at every capability entry point.
   * Absent = public-only (SSRF law still applies). */
  readonly httpAllowHosts?: readonly string[];
}

// ── Mux Capability & Assistance layer (generic safe-utility resolution) ─────
// Capability ownership is INDEPENDENT of provider/model — a capability is a
// bounded ability an office, seat-role, or the Mux host itself owns. The
// ladder: direct role capability → Mux-native safe utility → AssistanceRequest
// (child WorkPackage via Jev) → Management escalation → fail closed.
export type MuxBotCapabilityEffect = 'READ_ONLY' | 'RESEARCH' | 'COMPUTE' | 'REVIEW' | 'WRITE' | 'EXECUTE' | 'APPROVE' | 'SECRET_ACCESS' | 'ADMIN';
export interface MuxBotCapabilitySpec {
  /** Canonical authority class. Legacy aliases are classified before use. */
  readonly effect?: MuxBotCapabilityEffect;
  /** Capability id — matches MUXBOT_CAPABILITY_RE vocabulary. */
  readonly id: string;
  /** 'mux-native' = safe host-side utility; 'office' = domain capability
   * owned by a Work office (delegable only through assistance). */
  readonly owner: 'mux-native' | 'office';
  /** Owning office id when owner === 'office'. */
  readonly officeId?: string;
  /** Owning seat-role constraint inside the office (null = any worker). */
  readonly seatRole?: MuxBotSeatRole | null;
  /** false = NEVER delegable through assistance (human approval, execution
   * tokens, order side-effects, secrets — see NON_DELEGABLE). */
  readonly delegable?: boolean;
  /** Bounded tool id that directly satisfies this capability for a role
   * that already owns the tool (LEVEL 0 direct resolution). */
  readonly toolId?: string;
  readonly description?: string;
  /** Workspace-declared partial AssistanceScope override — can only OPEN
   * lanes the workspace explicitly names; it can never re-enable a
   * non-delegable class or grant authority the helper role lacks. */
  readonly scope?: Partial<Pick<MuxBotAssistanceScope,
    'allowedToolIds' | 'allowNativeUtilities' | 'allowNativeTools' |
    'allowedNetworkHosts' | 'allowedFilesystemRoots' | 'allowedPacketRefs' |
    'allowedEvidenceRefs' | 'allowedCapabilities' | 'maxResultBytes' |
    'dataClassification'>>;
}

/** Structured worker-facing capability request (mux_request_capability). */
export interface MuxBotCapabilityRequest {
  readonly requestId: string;
  readonly projectId: string;
  readonly jobId: string;
  readonly invocationId: string;
  readonly parentWorkPackageId: string | null;
  readonly sourceOfficeId: string;
  readonly sourceBotId: string;
  readonly sourceSeatRole: string | null;
  readonly capabilityId: string;
  readonly purpose: string;
  /** Bounded structured arguments — never shell text. */
  readonly args: Record<string, unknown>;
  readonly preferredOfficeId?: string | null;
  readonly dataClassification: 'public' | 'internal';
  readonly hopCount: number;
  readonly at: string;
}

export type MuxBotCapabilityOutcome =
  | 'resolved-direct'
  | 'resolved-mux-native'
  | 'assistance-pending'
  | 'assistance-completed'
  | 'management-escalation-required'
  | 'denied-by-policy'
  | 'unavailable'
  | 'failed';

/** Typed assistance authority scope (IR-04): the helper's effective
 * authority is its OWN role policy INTERSECT this scope — never a union.
 * Compiled at request time from the capability spec, frozen on the record,
 * and enforced at surface-open / prompt-build / settle time. */
export interface MuxBotAssistanceScope {
  /** Domain/gateway tool ids the helper may call — intersected with the
   * helper role's own allowlist at policy-compile time. */
  readonly allowedToolIds: readonly string[];
  /** Mux-native host utilities the helper may use (public-http-read etc). */
  readonly allowNativeUtilities: boolean;
  /** Provider-native tool names permitted to the helper (e.g. 'web_search').
   * A native execution family token ('terminal','shell','process',
   * 'filesystem-write','browser','web-search') may ONLY ever appear here —
   * it is what makes that family permitted for this helper. */
  readonly allowNativeTools: readonly string[];
  /** Network host narrowing for helper-originated utility calls — applied
   * ON TOP OF the workspace httpAllowHosts policy at every hop. */
  readonly allowedNetworkHosts: readonly string[];
  /** Filesystem roots the helper may read/write — empty = none. */
  readonly allowedFilesystemRoots: readonly string[];
  /** Parent/packet ids whose evidence the helper may read. */
  readonly allowedPacketRefs: readonly string[];
  readonly allowedEvidenceRefs: readonly string[];
  /** Exact onward capabilities, including native utility ids. Empty = deny. */
  readonly allowedCapabilities: readonly string[];
  readonly maxResultBytes: number;
  readonly dataClassification: 'public' | 'internal';
  readonly policyVersion: number;
}

/** Durable material obligation (IR-07): EVERY capability request opens one.
 * The parent package cannot complete while an obligation is in a BLOCKING
 * status — resolution requires exactly one terminal disposition. */
export type MuxBotObligationStatus =
  | 'unresolved'
  | 'routing'
  | 'active'
  | 'resolved'
  | 'escalated'
  | 'denied'
  | 'failed'
  | 'waived';

export interface MuxBotCapabilityObligation {
  /** Bounded attempt count and durable host result for semantic replay. */
  attempts?: number;
  /** Separate from forbidden Terminal recovery. Only safe operand errors
   * can enter this bounded same-owner correction state. */
  inputRecovery?: { state: 'pending' | 'retrying' | 'resolved' | 'exhausted'; maxAttempts: number };
  attemptHistory?: { attempt: number; invocationId: string; at: string; status: 'pending' | 'succeeded' | 'failed'; provenance: Record<string, unknown>; code: string | null }[];
  /** Original and admitted corrected operand fingerprints; no raw secrets. */
  inputSemanticKeys?: string[];
  /** Output-marker delivery is at most once per actual utility attempt. */
  markerResumeAttempts?: number[];
  result?: Record<string, unknown>;
  readonly semanticKey?: string;
  readonly requestId: string;
  readonly parentAssistanceId?: string | null;
  assistanceId?: string | null;
  readonly parentWorkPackageId: string | null;
  readonly sourceOfficeId: string;
  readonly sourceBotId: string;
  readonly sourceStepId: string | null;
  readonly capabilityId: string;
  /** Material obligation — required work must not complete on its absence. */
  readonly required: boolean;
  status: MuxBotObligationStatus;
  /** assistanceId | 'direct:<toolId>' | 'mux-native:<id>' | decisionRef. */
  resolutionRef: string | null;
  escalationRef: string | null;
  cause: string | null;
  readonly createdAt: string;
  settledAt: string | null;
}

/** Obligation statuses that still BLOCK parent/package completion — only
 * 'resolved' (a real result landed), 'denied' (policy adjudicated the
 * request away) and 'waived' (Management explicitly declined optional
 * work) release the parent. */
export const OBLIGATION_BLOCKING: ReadonlySet<MuxBotObligationStatus> = new Set([
  'unresolved', 'routing', 'active', 'escalated', 'failed', 'denied',
]);

/** First-class AssistanceRequest ledger record — materializes as a bounded
 * child WorkPackage (relation 'assistance') on the route. */
export interface MuxBotAssistanceRecord {
  readonly assistanceId: string;
  readonly parentWorkPackageId: string | null;
  readonly sourceOfficeId: string;
  readonly sourceBotId: string;
  readonly sourceStepId: string | null;
  readonly sourceInvocationId: string;
  readonly requiredCapability: string;
  /** Minimized bounded question handed to the helper. */
  readonly question: string;
  /** Minimized context refs (data-minimization law applied at write). */
  readonly context: Record<string, unknown>;
  /** IR-04: the frozen helper-authority scope for this request. */
  readonly scope?: MuxBotAssistanceScope;
  /** IR-11: canonical idempotency identity — equivalent requests dedupe. */
  readonly dedupeKey?: string;
  /** IR-07: the durable obligation this request opened. */
  readonly obligationId?: string | null;
  /** Many callers may depend on one semantic assistance result. */
  obligationIds?: string[];
  returned?: boolean;
  helperStarted?: boolean;
  targetOfficeId: string | null;
  targetBotId: string | null;
  state: 'requested' | 'routed' | 'completed' | 'failed' | 'loop-blocked';
  readonly hopCount: number;
  readonly at: string;
  /** Terminal cause (interruption/settlement) — IR-13 restart truth. */
  cause?: string | null;
  resultInvocationId?: string | null;
  resultSummary?: string | null;
  /** The retry route step this record already materialized (dedupe). */
  routedSteps?: string;
}

/** CapabilityRecoveryNotice ledger — a forbidden native capability was
 * auto-denied and the same WorkPackage was re-invoked at most once with only
 * authorized Mux capabilities exposed. */
export interface MuxBotRecoveryRecord {
  readonly state?: 'started' | 'exhausted' | 'completed' | 'interrupted';
  readonly settledAt?: string;
  readonly cause?: string | null;
  readonly retryStepId?: string;
  readonly failedStepId: string;
  readonly workPackageId: string | null;
  readonly notice: string;
  attempts: number;
  readonly at: string;
}

/** A persisted graph is stale when its version predates the current contract
 * or its structural shape violates the current law: an executor-capable
 * packet without decision activation may NEVER exist runnable pre-decision,
 * in any graph — version spoofing can't bypass it. */
export function isExecutionPacket(p: { seatRole?: string | null; capability?: string | null }): boolean {
  return p.capability === 'execution' || p.seatRole === 'executor';
}

export function isPacketDecisionActivation(value: unknown): value is MuxBotPacketActivation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const a = value as Record<string, unknown>;
  return a.kind === 'decision' && a.source === 'management' && Array.isArray(a.accept) && a.accept.length > 0 && a.accept.every(v => typeof v === 'string' && v.trim().length > 0);
}

export function isStaleWorkGraph(g: { version: number; packets: readonly { activation?: { kind?: string; source?: string; accept?: readonly string[] } | null; seatRole?: string | null; capability?: string | null }[] } | null | undefined): boolean {
  if (g === null || g === undefined) return false;
  if (g.version < MUXBOT_WORKGRAPH_VERSION) return true;
  return g.packets.some((p) => isExecutionPacket(p) && !isPacketDecisionActivation(p.activation));
}

export type MuxBotWorkPackageState =
  | 'queued'
  | 'ready'
  | 'running'
  | 'waiting-dependency'
  | 'waiting-review'
  | 'waiting-user'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'skipped';

export type MuxBotReviewVerdict = 'PASS' | 'CHALLENGE' | 'REJECT';
export interface MuxBotReviewState {
  readonly workPackageId: string;
  state: 'pending' | 'in-review' | 'challenged' | 'passed' | 'rejected' | 'unresolved' | 'blocked';
  reviewerOfficeId: string | null;
  reviewerBotId: string | null;
  authorOfficeId: string | null;
  authorBotIds: string[];
  rounds: number;
  lastVerdict: MuxBotReviewVerdict | null;
}

/** Causal terminal-settlement record on a WorkPackage projection — written
 * when the job terminalizes (or restart recovery reconciles an old stale
 * projection) with the package still nonterminal. previousState is preserved;
 * causeCode is the exact terminal reason ('dependency-blocked', the job cause
 * code, 'branch-declined', …); relatedTaskId names the blocking dependency
 * when relevant. No silent deletion, no blanket 'completed'. */
export interface MuxBotPackageSettlement {
  readonly previousState: MuxBotWorkPackageState;
  readonly causeCode: string;
  readonly relatedTaskId: string | null;
  readonly jobState: string;
  readonly at: string;
}

/** Runtime work-graph ledger on the job (mirrors recorded events). */
export interface MuxBotWorkGraphState {
  readonly version: 1;
  packages: Record<string, { state: MuxBotWorkPackageState; ownerOfficeId: string | null; settlement?: MuxBotPackageSettlement }>;
  reviews: Record<string, MuxBotReviewState>;
  followUps: Record<string, number>;
  escalations: { code: string; workPackageId: string | null; message: string; escalationId?: string }[];
  /** Structured Management decisions recorded by 'decide' steps, keyed by
   * activation source ('management'). value null = the output was malformed
   * (fail closed — gated packets may not activate). */
  decisions?: Record<string, { value: string | null; invocationId: string | null; stepId: string | null; at: string; readiness?: import('./decision-readiness.js').DecisionReadiness; resultRef?: import('./result-contracts.js').MuxResultRef }>;
  /** Packets whose decision gate recorded a non-accepted value — honestly
   * skipped, NOT missing work (a declined packet satisfies finalization). */
  declined?: Record<string, { decision: string; decisionRef: string | null; at: string }>;
  /** Capability & Assistance layer: AssistanceRequest ledger (child
   * WorkPackage identity, lineage, hop budget, result reference). */
  assist?: Record<string, MuxBotAssistanceRecord>;
  /** Bounded forbidden-capability recovery ledger (failedStepId → notice). */
  recovery?: Record<string, MuxBotRecoveryRecord>;
  /** IR-07: durable material-capability obligations — every request opens
   * one; parent packages cannot complete while theirs stay BLOCKING. */
  obligations?: Record<string, MuxBotCapabilityObligation>;
}

export type MuxBotTemplateId = 'blank' | 'coding' | 'trading';
export type MuxBotEngineKind = 'provider' | 'local' | 'coordinator';
export type MuxBotPermission = 'ask' | 'scoped-auto' | 'full' | 'readonly';

// ── Work-office workflow profiles (Pass-04 §13) ─────────────────────────────
// Template metadata only: seeds purpose text, suggested seat specializations
// and suggested tools. Never connects providers or spends quota on its own.
export type MuxBotWorkflowProfile = 'custom' | 'coding' | 'trading' | 'research' | 'learning';

export interface MuxBotProfileSpec {
  readonly id: MuxBotWorkflowProfile;
  readonly label: string;
  readonly supervisorTitle: string;
  /** Suggested specialization labels for worker-1..worker-6 (display only). */
  readonly workerLabels: readonly string[];
  readonly suggestedToolIds: readonly MuxBotToolId[];
  readonly purpose: string;
}

export const MUXBOT_PROFILES: readonly MuxBotProfileSpec[] = [
  {
    id: 'custom',
    label: 'Custom',
    supervisorTitle: 'Supervisor',
    workerLabels: ['Worker', 'Worker', 'Worker', 'Worker', 'Worker', 'Worker'],
    suggestedToolIds: ['files', 'output'],
    purpose: 'General work office.',
  },
  {
    id: 'coding',
    label: 'Coding',
    supervisorTitle: 'Tech Lead',
    workerLabels: ['Implementer', 'Reviewer', 'Tester', 'Researcher', 'Refactor / Performance', 'Documentation'],
    suggestedToolIds: ['files', 'editor-planned', 'terminal-planned', 'tests', 'git-planned'],
    purpose: 'Implementation, review and verification of software changes.',
  },
  {
    id: 'trading',
    label: 'Trading',
    supervisorTitle: 'Trading Lead',
    workerLabels: ['Market / Data Analyst', 'News / Fundamental Research', 'Technical Analyst', 'Risk Analyst', 'Execution Proposal', 'Reporter / Journal'],
    suggestedToolIds: ['trading-chart', 'trading-portfolio', 'trading-positions', 'trading-orders', 'trading-risk'],
    purpose: 'Market analysis and risk review. Analysis blueprint only — no live orders.',
  },
  {
    id: 'research',
    label: 'Research',
    supervisorTitle: 'Research Lead',
    workerLabels: ['Source Researcher', 'Data Analyst', 'Critic', 'Fact Checker', 'Synthesizer', 'Reporter'],
    suggestedToolIds: ['files', 'output'],
    purpose: 'Sourced investigation and synthesis.',
  },
  {
    id: 'learning',
    label: 'Learning',
    supervisorTitle: 'Tutor Lead',
    workerLabels: ['Explainer', 'Researcher', 'Exercise Builder', 'Checker', 'Reviewer', 'Coach'],
    suggestedToolIds: ['files', 'output'],
    purpose: 'Explanation, practice and review for learning goals.',
  },
];

export function profileSpec(id: MuxBotWorkflowProfile | undefined): MuxBotProfileSpec {
  return MUXBOT_PROFILES.find((p) => p.id === id) ?? MUXBOT_PROFILES[0];
}

/** Suggested seat label for an empty worker seat under a profile (1-based). */
export function suggestedWorkerLabel(profile: MuxBotWorkflowProfile | undefined, slotKey: SlotKey): string {
  const n = Number(slotKey.split('-')[1]);
  return profileSpec(profile).workerLabels[Number.isFinite(n) ? n - 1 : 0] ?? 'Worker';
}

export interface MuxBotCamera {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export interface MuxBotWorkspaceRef {
  /** Existing authorized local-project/root reference; never a raw path. */
  readonly kind: 'registry';
  readonly projectId: string;
  readonly label: string;
}

export interface MuxBotProject {
  readonly id: string;
  readonly schemaVersion: number;
  revision: number;
  name: string;
  readonly templateId: MuxBotTemplateId;
  workspaceRef: MuxBotWorkspaceRef | null;
  readonly connectorRefs: readonly string[];
  officeIds: string[];
  enabledToolIds: string[];
  camera: MuxBotCamera;
  /** Template-declared work graph (Office Operating Layer). Absent = the
   * Manager's plan alone defines the graph. */
  workGraph?: MuxBotWorkGraphTemplate | null;
  readonly createdAt: string;
  updatedAt: string;
}

export interface MuxBotOffice {
  readonly id: string;
  readonly projectId: string;
  revision: number;
  readonly type: MuxBotOfficeType;
  /** Normalized office class — always consistent with `type`. */
  officeClass?: MuxBotOfficeClass;
  /** Work-office department (null for Management). */
  department?: MuxBotDepartment | null;
  /** Bounded capability tags used by planning/eligibility. Empty = general. */
  capabilities?: string[];
  name: string;
  description: string;
  /** Work-office template metadata ('custom' when unset). */
  workflowProfile: MuxBotWorkflowProfile;
  position: { x: number; y: number };
  parentManagementOfficeId: string | null;
  /** Fixed slot keys → botId | null. Unique occupancy is enforced in main. */
  slots: Record<string, string | null>;
  enabled: boolean;
}

// ── Office-to-office links (Pass-05 §12) ────────────────────────────────────
// A directed, user-created handoff edge between two Work offices of the same
// project. 'handoff' is the only V1 kind: after A produces its aggregate, B
// receives it as explicit earlier-result context before B executes. Transfer
// is code-only (a relay step) — no model call ever moves a packet.
export type MuxBotLinkKind = 'handoff';

export interface MuxBotOfficeLink {
  readonly id: string;
  readonly projectId: string;
  readonly fromOfficeId: string;
  readonly toOfficeId: string;
  readonly kind: MuxBotLinkKind;
  enabled: boolean;
  readonly createdAt: string;
}

export interface MuxBotAssignment {
  readonly id: string;
  readonly projectId: string;
  officeId: string;
  slotKey: SlotKey;
  revision: number;
  name: string;
  enabled: boolean;
  engineKind: MuxBotEngineKind;
  /** PROVIDER engine only — canonical existing-connection references. */
  providerId: string | null;
  connectionId: string | null;
  accountId: string | null;
  modelId: string | null;
  reasoning?: import('@muse-code-desktop/shared-contracts').ReasoningSelection;
  tradingRole?: import('../trading/contracts.js').TradingRole;
  providerLabel: string | null;
  modelLabel: string | null;
  /** Structural seat identity derived from the slot (manager/supervisor/…). */
  roleId: string;
  /** Explicit responsibility (Office Operating Layer) — independent of the
   * provider/model; normalized from the slot for legacy rows. */
  seatRole?: MuxBotSeatRole;
  specialization: string | null;
  instructions: string;
  workspaceBinding: { readonly kind: 'inherit' } | { readonly kind: 'subdir'; readonly path: string };
  permissionPolicy: MuxBotPermission;
  connectorSelection: readonly string[];
}

// ── Instruction artifacts (Pass-04 §06) ─────────────────────────────────────
// Long Studio commands stage as durable artifacts owned by the app — never
// silently truncated, inspectable before Run, and consumed verbatim by the
// runner packet (bounded by the same context rules as any brief).
export type MuxBotArtifactKind = 'studio-instruction';

export interface MuxBotArtifact {
  readonly id: string;
  readonly projectId: string;
  readonly kind: MuxBotArtifactKind;
  name: string;
  readonly mimeType: 'text/markdown';
  readonly bytes: number;
  readonly sha256: string;
  readonly content: string;
  readonly createdAt: string;
}

export type MuxBotTargetMode = 'team' | 'office' | 'bot';
export type MuxBotJobState =
  | 'draft'
  | 'queued'
  | 'running'
  | 'waiting-approval'
  | 'waiting-user'
  | 'pause-requested'
  | 'paused'
  | 'cancelling'
  | 'cancelled'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'outcome-unknown';

export type MuxBotStepRole =
  | 'coordinator'
  | 'advisor'
  | 'manager'
  | 'supervisor'
  | 'worker'
  | 'aggregator'
  | 'reviewer'
  | 'relay';

export type MuxBotStepStatus =
  | 'pending'
  | 'running'
  | 'waiting-approval'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface MuxBotRouteStep {
  readonly stepId: string;
  /** 'invoke' = real model turn; 'jev-choice' = bounded decision; 'relay' =
   * pure code packet move (zero model calls). */
  readonly kind: 'invoke' | 'jev-choice' | 'relay';
  readonly stage: string;
  readonly botId: string | null;
  readonly officeId: string;
  readonly role: MuxBotStepRole;
  status: MuxBotStepStatus;
  invocationId: string | null;
  /** jev-choice only: the closed offered-ID set recorded at compile time. */
  readonly offeredIds?: readonly string[];
  readonly choiceKey?: 'target-office' | 'worker' | 'dispatch';
  /** Dispatch jev-choice only: the Manager-preferred office — the
   * deterministic fallback whenever the coordinator cannot decide. */
  readonly preferredId?: string;
  /** The office id this choice actually resolved to (persisted evidence). */
  resolvedId?: string;
  /** Dispatch jev-choice only: the Manager-owned work packet being routed. */
  readonly packetId?: string;
  readonly packetTitle?: string;
  /** Dispatch materialization: marks the Management→Coordinator relay where
   * the Manager's parsed DispatchPlan becomes jev-choice steps (F03). */
  readonly dispatchAnchor?: boolean;
  /** Manager packet identity stamped on the jev-choice and every tail step it
   * produced — lets the completion guard and packets trace back to the plan. */
  readonly taskId?: string;
  readonly required?: boolean;
  readonly dependsOnTaskIds?: readonly string[];
  /** Handoff relay only: the office link this packet move rides on
   * (frozen topology snapshot — recorded at compile time). */
  readonly linkId?: string;
  /** F13: the relay's origin/destination offices when semantically known —
   * pulses need explicit endpoints on non-link (management) edges too;
   * officeId alone is only the recording office. */
  readonly fromOfficeId?: string;
  readonly toOfficeId?: string;
  /** Runtime-spliced step (F07): created by a resolved choice or the dispatch
   * plan — replay must not show it before its first recorded event. */
  readonly spliced?: boolean;
  /** Office Operating Layer: typed cross-office relation this step carries. */
  readonly relation?: MuxBotRelationKind;
  /** Source work package for horizontal handoffs (dependency/follow-up). */
  readonly sourceTaskId?: string;
  /** Seat-role constraint used when the office tail was compiled. */
  readonly seatRole?: MuxBotSeatRole;
  /** Review loop round (1-based) for review/correction steps. */
  readonly reviewRound?: number;
  /** Bounded follow-up identity (requester package + ordinal). */
  readonly followUpOf?: string;
  /** Assistance child-package identity — set on the -req/-ans/-ret/-int
   * steps a routed AssistanceRequest materializes. */
  readonly assistanceId?: string;
  /** IR-04: the frozen AssistanceScope a helper '-ans' step runs under —
   * the surface compiler intersects it with the helper's role policy. */
  readonly assistScope?: MuxBotAssistanceScope;
  /** Nested helper continuation consumes this child's durable result. */
  readonly assistanceResultId?: string;
  readonly capabilityResult?: string;
  /** Capability-recovery retry: points at the superseded failed step so
   * package execution truth reads the retry, not the violation. */
  readonly recoveryFor?: string;
  /** 'decide' stage only: completed work packages the adjudication requires
   * before it may run. */
  readonly requiresTaskIds?: readonly string[];
  /** 'decide' stage only: the decisions-ledger key its output records under. */
  readonly decisionKey?: string;
  /** The authoritative decision invocation that activated this packet's tail
   * (causal reference — execution work traces to a recorded decision). */
  readonly decisionRef?: string;
  note?: string;
}

export type MuxBotInvocationStatus =
  | 'queued'
  | 'running'
  | 'waiting-approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MuxBotToolReceipt {
  readonly receiptId?: string;
  readonly invocationId: string;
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
  readonly sources?: readonly MuxBotReceiptSource[];
  readonly provenance?: string;
  readonly at: string;
}

/** One normalized research source on a tool receipt. Provider-structured
 * fields are preserved; the host never invents timestamps the provider did
 * not structurally return (publishedAt stays null). */
export interface MuxBotReceiptSource {
  readonly id: string;
  readonly url: string;
  readonly title?: string;
  readonly domain?: string;
  readonly tool?: string;
  /** Receipt identity: <invocationId>#<receipt index>. */
  readonly receiptId?: string;
  /** Host receipt time — when the host recorded the tool result. */
  readonly retrievedAt?: string;
  /** Provider-structural publication/update time (epoch ms), or null. */
  readonly publishedAt?: number | null;
}

export interface ObservedSource {
  readonly url: string;
  readonly title?: string;
  readonly domain?: string;
  readonly tool?: string;
  readonly retrievedAt?: string;
  readonly publishedAt?: number | null;
}

/**
 * Normalize a native search-receipt's structured result items into the shared
 * source schema — the ONE implementation consumed at the ingestion boundary
 * (invoker) and by the ledger for receipts persisted without `sources`.
 * Handles `{ results: [{ url, title, page_last_modified, ... }] }` output;
 * anything else normalizes to []. Only well-formed http(s) URLs count;
 * `page_last_modified` (epoch s) maps to publishedAt (epoch ms); retrieval
 * time is the host receipt `at`, never a model-claimed time.
 */
export function normalizeSearchResultSources(
  receipt: Pick<MuxBotToolReceipt, 'invocationId' | 'kind' | 'title' | 'output' | 'at'>,
  receiptIndex = 0,
): MuxBotReceiptSource[] {
  if (typeof receipt.output !== 'string' || receipt.output === '') return [];
  let parsed: unknown;
  try { parsed = JSON.parse(receipt.output); } catch { return []; }
  const items = (parsed as { results?: unknown } | null)?.results;
  if (!Array.isArray(items)) return [];
  const out: MuxBotReceiptSource[] = [];
  const seen = new Set<string>();
  for (const [i, item] of items.entries()) {
    const url = typeof (item as { url?: unknown } | null)?.url === 'string' ? (item as { url: string }).url : null;
    if (url === null || seen.has(url)) continue;
    let domain: string;
    try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol)) continue; domain = parsed.hostname; } catch { continue; }
    if (domain === '') continue;
    seen.add(url);
    const it = item as { title?: unknown; page_last_modified?: unknown };
    const publishedAt = typeof it.page_last_modified === 'number' && Number.isFinite(it.page_last_modified) && it.page_last_modified > 0
      ? Math.round(it.page_last_modified * 1000)
      : null;
    out.push({
      id: `${receipt.invocationId}:${receiptIndex}:${i}`,
      url,
      ...(typeof it.title === 'string' && it.title !== '' ? { title: it.title } : {}),
      domain,
      tool: receipt.title,
      receiptId: `${receipt.invocationId}#${receiptIndex}`,
      retrievedAt: receipt.at,
      publishedAt,
    });
  }
  return out;
}

/** Completed-receipt source accounting — the one count Mission Control,
 * Replay and the Trading ledger share. Only 'completed' receipts count a
 * URL; duplicates dedupe by URL, first record wins. Receipts carrying only a
 * structured search `output` are normalized through the same law. */
export function receiptSources(invocations: readonly Pick<MuxBotInvocation, 'toolReceipts'>[]): ObservedSource[] {
  const seen = new Map<string, ObservedSource>();
  for (const inv of invocations)
    for (const [index, r] of inv.toolReceipts.entries()) {
      if (r.state !== 'completed') continue;
      const sources = r.sources ?? normalizeSearchResultSources(r, index);
      for (const s of sources) {
        try { if (!['http:', 'https:'].includes(new URL(s.url).protocol)) continue; } catch { continue; }
        if (!seen.has(s.url)) seen.set(s.url, {
          url: s.url,
          ...(s.title !== undefined ? { title: s.title } : {}),
          ...(s.domain !== undefined ? { domain: s.domain } : {}),
          ...(s.tool !== undefined ? { tool: s.tool } : {}),
          ...(s.retrievedAt !== undefined ? { retrievedAt: s.retrievedAt } : {}),
          ...(s.publishedAt !== undefined && s.publishedAt !== null ? { publishedAt: s.publishedAt } : {}),
        });
      }
    }
  return [...seen.values()];
}

/** Sources observed by the invocations of one work packet (generic packet
 * identity: route step taskId → invocationId). */
export function packetReceiptSources(
  job: Pick<MuxBotJob, 'route'> | null,
  invocations: readonly Pick<MuxBotInvocation, 'id' | 'toolReceipts'>[],
  taskId: string,
): ObservedSource[] {
  if (job === null) return [];
  const ids = new Set(job.route.filter((st) => st.taskId === taskId && st.kind === 'invoke').map((st) => st.invocationId));
  return receiptSources(invocations.filter((i) => ids.has(i.id)));
}

export interface MuxBotPendingApproval {
  readonly approvalId: string;
  readonly title: string;
  readonly detail: string;
  readonly choices: readonly { readonly id: string; readonly label: string; readonly decision?: string }[];
  /**
   * Provider-native approval subject (MSP kind + bounded target fields) —
   * present when the host declared one. The runner's role-policy gate reads
   * `subject.kind` to refuse forbidden capability surfaces before any human
   * prompt exists.
   */
  readonly subject?: {
    readonly kind?: string;
    readonly command?: string;
    readonly path?: string;
    readonly url?: string;
    readonly host?: string;
    readonly port?: number;
  };
  readonly at: string;
}

export interface MuxBotInvocation {
  readonly id: string;
  readonly jobId: string;
  readonly botId: string;
  readonly stepId: string;
  readonly stage: string;
  readonly engineKind: MuxBotEngineKind;
  status: MuxBotInvocationStatus;
  readonly startedAt: string;
  finishedAt: string | null;
  /** Canonical provider session/run identity for provenance. */
  providerId: string | null;
  providerSessionId: string | null;
  providerRunId: string | null;
  resultText: string | null;
  /** Absent on historical invocations. Never inferred from resultText. */
  expectedResultContract?: import('./result-contracts.js').MuxResultContract;
  acceptedResult?: import('./result-contracts.js').MuxAcceptedResult;
  nativeFinalResult?: import('./result-contracts.js').NativeFinalResult;
  failureCode: string | null;
  cancellationState: 'none' | 'requested' | 'confirmed';
  toolReceipts: MuxBotToolReceipt[];
  pendingApproval: MuxBotPendingApproval | null;
}

/** One Manager-owned unit of dispatch work (F03): the coordinator may only
 * ASSIGN packets inside allowedOfficeIds — never create, rewrite, or drop. */
export interface MuxBotWorkPacket {
  readonly taskId: string;
  readonly title: string;
  readonly instructions: string;
  readonly allowedOfficeIds: readonly string[];
  readonly preferredOfficeId: string | null;
  readonly required: boolean;
  readonly dependsOnTaskIds: readonly string[];
  readonly completionCriteria: readonly string[];
  /** Office Operating Layer (optional; absent on legacy plans). */
  /** Required office capability (domain). Management can never satisfy it. */
  readonly capability?: string | null;
  /** Optional seat-role constraint inside the owning office. */
  readonly seatRole?: MuxBotSeatRole | null;
  /** Independent review requirement. */
  readonly review?: MuxBotReviewRequirement | null;
  /** Result returns to Management for adjudication/synthesis (default true). */
  readonly returnToManagement?: boolean;
  /** Conditional activation: the packet is declared in the graph but stays
   * DORMANT — never materialized into an executable tail — until the named
   * Management decision is recorded with an accepted value. */
  readonly activation?: MuxBotPacketActivation | null;
}

/** Decision-gated packet activation (generic Office Operating Layer law, not
 * Trading-specific): a recorded Management decision of an accepted value is
 * the ONLY thing that makes the packet dispatchable. */
export interface MuxBotPacketActivation {
  readonly kind: 'decision';
  /** Decision scope — 'management' = the Management office's adjudication. */
  readonly source: 'management';
  /** Structured decision values that activate the packet (strict match). */
  readonly accept: readonly string[];
}

/** The Manager's parsed plan. 'source' discloses whether it came from the
 * manager seat or the deterministic per-office fallback. */
export interface MuxBotDispatchPlan {
  readonly source: 'manager' | 'fallback' | 'manager+template' | 'template';
  readonly objective: string;
  readonly acceptanceCriteria: readonly string[];
  readonly packets: readonly MuxBotWorkPacket[];
  /** Plan-authorized horizontal relations (absent on legacy plans). */
  readonly relations?: readonly MuxBotPlanRelation[];
  /** Template structure applied to this plan (configuration, recorded). */
  readonly templateApplied?: boolean;
}

export interface MuxBotJob {
  /** Set only when MAIN creates a new job under the protected Workspace read policy. */
  readonly workspaceReadPolicyVersion?: 1;
  readonly id: string;
  readonly projectId: string;
  readonly projectRevision: number;
  routeRevision: number;
  readonly clientRequestId: string;
  readonly objective: string;
  /** Long commands run from a staged artifact; the concise objective stays
   * inline. When set, the artifact content is the authoritative brief. */
  readonly instructionArtifactId: string | null;
  /** F09: pinned runs are exempt from job retention sweeps. */
  pinned?: boolean;
  readonly targetMode: MuxBotTargetMode;
  targetOfficeId: string | null;
  readonly targetBotId: string | null;
  /** Studio command ownership (Pass-05 §11): the Management office and
   * Manager bot the root instruction belongs to — recorded at Start, no
   * extra model call. Null for direct office/bot targets or no manager. */
  readonly ownerOfficeId: string | null;
  readonly ownerBotId: string | null;
  readonly selectedWorkerIds: readonly string[];
  readonly advisorIds: readonly string[];
  /** Immutable assignment snapshot captured at Start (contract §06). */
  readonly snapshot: {
    readonly bots: Readonly<Record<string, MuxBotAssignment>>;
    readonly offices: Readonly<Record<string, MuxBotOffice>>;
  };
  route: MuxBotRouteStep[];
  /** Manager-authoritative dispatch plan (F03): materialized at the dispatch
   * anchor relay — absent/null until the Manager's plan exists. */
  dispatchPlan?: MuxBotDispatchPlan | null;
  /** Office Operating Layer runtime ledger (dispatch jobs only). */
  workGraph?: MuxBotWorkGraphState | null;
  state: MuxBotJobState;
  readonly createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  activeInvocationId: string | null;
  nextStepIndex: number;
  /** Step-level text results keyed by stepId (bounded, final artifacts). */
  results: Record<string, { summary: string; limitations: string | null }>;
  pendingUser: { readonly kind: 'choose-office' | 'choose-worker'; readonly options: readonly { id: string; label: string }[] } | null;
  interruptionReason: string | null;
  error: { code: string; message: string } | null;
  budget: { readonly maxInvocations: number; readonly maxJev: number };
  usage: { invocations: number; jevDecisions: number; providerRuns: readonly string[] };
}

export type MuxBotActivityKind =
  | 'project'
  | 'job'
  | 'route'
  | 'handoff'
  | 'invocation'
  | 'output'
  | 'tool'
  | 'approval'
  | 'jev'
  | 'capability'
  | 'error'
  | 'system';

export interface MuxBotActivityEvent {
  readonly eventId: string;
  readonly projectId: string;
  readonly jobId: string | null;
  readonly botId: string | null;
  readonly stepId: string | null;
  readonly seq: number;
  readonly at: string;
  readonly kind: MuxBotActivityKind;
  /** Bounded, redacted payload; assistant text marked lower-authority. */
  readonly payload: Record<string, unknown>;
  readonly evidenceClass: 'runtime' | 'receipt' | 'decision' | 'fixture' | 'info';
}

// ── Mux Meter / normalized usage ledger (final observability pass §12-13) ───
/** Where a usage value came from. 'provider' = the remote service's own
 * response fields; 'runtime' = the connected client runtime's counters;
 * 'local' = the on-device runtime; 'estimate' = a local tokenizer estimate —
 * NEVER labelled exact; 'unavailable' = nothing truthfully reported. */
export type MuxUsageSource =
  | 'provider-reported'
  | 'runtime-reported'
  | 'local-runtime-reported'
  | 'local-tokenizer-estimate'
  | 'unavailable';
export type MuxUsageConfidence = 'exact' | 'estimated' | 'unavailable';
export type MuxUsageService = 'model' | 'jev' | 'local';

/** One canonical usage observation per model call / bounded decision. Token
 * fields are OPTIONAL by design: absent means the source did not report it —
 * the UI renders `—`, never an invented zero. `confidence` applies to the
 * numeric fields present; a record with no token fields is 'unavailable'. */
export interface MuxUsageRecord {
  readonly id: string;
  readonly timestamp: string;
  readonly projectId: string;
  readonly jobId: string | null;
  readonly stepId: string | null;
  readonly invocationId: string | null;
  readonly botId: string | null;
  readonly officeId: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  /** 'jev' keeps coordinator decisions attributed separately from workers. */
  readonly service: MuxUsageService;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
  /** Provider-defined counted-once total when reported (never recomputed). */
  readonly totalTokens?: number;
  /** Session context occupancy counters (not per-call input/output). */
  readonly contextTokens?: number;
  readonly contextLimit?: number;
  readonly latencyMs?: number;
  readonly providerCost?: number;
  readonly providerCredits?: number;
  readonly providerQuotaUnit?: string;
  readonly source: MuxUsageSource;
  readonly confidence: MuxUsageConfidence;
  /** Idempotent identity: providerId+sessionId+turn/invocation — one record
   * per provider call; live snapshots upsert over the same key. */
  readonly dedupeKey: string;
  /** Reference to the underlying runtime observation (never the payload). */
  readonly rawUsageRef?: string;
}

// ── Catalog / capability surface (contract §15/§17) ─────────────────────────
export type MuxBotUsageSource =
  | 'subscription'
  | 'on-device'
  | 'jev-service'
  | 'unavailable'
  | 'not-connected'
  | 'membership-required';

export type MuxBotCapabilityState =
  | 'verified'
  | 'declared-not-live-tested'
  | 'unavailable'
  | 'blocked';

/**
 * Normalized public auth facts for one engine choice. Never carries tokens,
 * cookies or credentials — only what the official adapter already publishes.
 * 'subscription' means a signed-in official account identity is proven;
 * anything else is not assignable/runnable for provider seats.
 */
export type MuxBotAuthProvenance =
  | 'subscription'
  | 'local'
  | 'jev'
  | 'sign-in-required'
  | 'membership-required'
  | 'unproven';

export interface MuxBotAuthFacts {
  readonly provenance: MuxBotAuthProvenance;
  readonly accountId: string | null;
  readonly accountLabel: string | null;
  readonly plan: string | null;
  readonly reason: string | null;
}

export interface MuxBotEngineOption {
  readonly engineKind: MuxBotEngineKind;
  readonly providerId: string | null;
  readonly connectionId: string | null;
  readonly accountId: string | null;
  readonly label: string;
  readonly runtimeLabel: string;
  readonly accountLabel: string | null;
  readonly connected: boolean;
  readonly usageSource: MuxBotUsageSource;
  readonly unavailableReason: string | null;
  readonly auth: MuxBotAuthFacts;
  readonly models: readonly {
    readonly modelId: string;
    readonly displayName: string;
    readonly isDefault: boolean;
    readonly connectionId: string;
    readonly accountId: string | null;
    readonly reasoning?: import('@muse-code-desktop/shared-contracts').ReasoningCapability;
  }[];
  readonly capabilities: {
    readonly canChat: MuxBotCapabilityState;
    readonly canCancel: MuxBotCapabilityState;
    readonly canUseLocalFiles: MuxBotCapabilityState;
    readonly canRunTests: MuxBotCapabilityState;
    readonly canEnforcePermissions: MuxBotCapabilityState;
    readonly supportsOwnedSession: MuxBotCapabilityState;
    readonly supportsResume: MuxBotCapabilityState;
    readonly runtimePlatform: string;
  };
}

export interface MuxBotCatalog {
  readonly fetchedAt: string;
  readonly providers: readonly MuxBotEngineOption[];
  readonly local: MuxBotEngineOption;
  readonly jev: { readonly configured: boolean; readonly usageSource: MuxBotUsageSource; readonly note: string };
  readonly workspaces: readonly { readonly projectId: string; readonly label: string; readonly windowsPath: string }[];
}

// ── Task request / preview ──────────────────────────────────────────────────
export interface MuxBotTaskRequest {
  readonly projectId: string;
  readonly clientRequestId: string;
  readonly objective: string;
  readonly instructionArtifactId?: string | null;
  readonly targetMode: MuxBotTargetMode;
  readonly targetOfficeId: string | null;
  readonly targetBotId: string | null;
  readonly selectedWorkerIds: readonly string[];
  readonly advisorIds: readonly string[];
}

export interface MuxBotRoutePreview {
  readonly ok: boolean;
  readonly error: string | null;
  readonly steps: readonly {
    readonly kind: MuxBotRouteStep['kind'];
    readonly stage: string;
    readonly role: MuxBotStepRole;
    readonly botId: string | null;
    readonly botName: string | null;
    readonly officeId: string;
    readonly officeName: string;
    readonly usageSource: MuxBotUsageSource | null;
  }[];
  readonly participantCount: number;
  readonly invocationCount: number;
  readonly jevCount: number;
}

// ── Event stream ────────────────────────────────────────────────────────────
export type MuxBotEvent =
  | { readonly type: 'project'; readonly projectId: string }
  | { readonly type: 'list' }
  | { readonly type: 'job'; readonly projectId: string; readonly jobId: string }
  | { readonly type: 'invocation'; readonly projectId: string; readonly jobId: string; readonly invocationId: string }
  | { readonly type: 'activity'; readonly projectId: string; readonly jobId: string | null; readonly event: MuxBotActivityEvent }
  | {
      readonly type: 'approval';
      readonly projectId: string;
      readonly jobId: string;
      readonly invocationId: string;
      readonly botId: string;
      readonly approval: MuxBotPendingApproval;
    }
  | {
      readonly type: 'delta';
      readonly projectId: string;
      readonly jobId: string;
      readonly invocationId: string;
      readonly text: string;
    }
  | { readonly type: 'usage'; readonly projectId: string; readonly jobId: string | null }
  | { readonly type: 'catalog' };

// ── Payload bounds (contract §07) ───────────────────────────────────────────
export const MUXBOT_LIMITS = {
  name: 80,
  officeDescription: 512,
  instructions: 8 * 1024,
  objective: 16 * 1024,
  specialization: 64,
  eventsPerProject: 2000,
  usagePerProject: 2000,
  receiptsPerInvocation: 100,
  outputText: 64 * 1024,
  priorContext: 12 * 1024,
  /** Total prompt packet budget per engine kind (Pass-04 §06 bounded context):
   * local stays under the engine's 12k transport limit; provider engines get
   * a larger but still bounded context. */
  packetLocal: 11500,
  packetProvider: 48 * 1024,
  maxInvocationsPerJob: 20,
  maxJevPerJob: 2,
  /** Work packages per plan. Single-office (pinned) packages resolve
   * deterministically and never consume a coordinator decision. */
  maxPacketsPerPlan: 8,
  /** Bounded horizontal follow-ups per requesting package. */
  maxFollowUpsPerPackage: 1,
  /** Hard ceiling on review CHALLENGE → correction rounds. */
  maxReviewCorrections: 2,
  /** Capability & Assistance layer bounds. */
  maxAssistancePerPackage: 2,
  maxAssistanceHops: 2,
  maxCapabilityRecovery: 1,
  capabilityQuestion: 2 * 1024,
  capabilityContext: 4 * 1024,
  publicHttpBody: 256 * 1024,
  /** IR-14: ONE absolute deadline across DNS + connect + every redirect
   * hop + body streaming — never a per-hop reset. */
  publicHttpTimeoutMs: 10 * 1000,
  publicHttpRedirects: 3,
  /** IR-15: typed utility operand caps — exceeded = explicit rejection,
   * never silent truncation. */
  nativeMathMaxValues: 1024,
  nativeJsonTextBytes: 1024 * 1024,
  /** IR-07: obligation ledger bound. */
  maxObligationsPerJob: 32,
  artifactBytes: 64 * 1024,
  artifactsPerProject: 24,
  /** F09: durable run retention — terminal unpinned jobs are pruned
   * oldest-first beyond this count; each pruned run leaves a compact index
   * entry (immutable attribution) capped per project. */
  jobsPerProject: 100,
  runIndexPerProject: 200,
  /** Bounded step-result copy in job.results — the canonical full output
   * stays once on invocation.resultText, referenced via step.invocationId. */
  resultSummary: 4 * 1024,
  scaleMin: 0.45,
  scaleMax: 2.4,
} as const;

// ── Validators ──────────────────────────────────────────────────────────────
export class MuxBotValidationError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'MuxBotValidationError';
  }
}

function fail(code: string, message?: string): never {
  throw new MuxBotValidationError(code, message);
}

export function mbObject(value: unknown, ctx: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail('invalid-input', `${ctx}: object required`);
  return value as Record<string, unknown>;
}

export function mbId(value: unknown, ctx: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail('invalid-input', `${ctx}: id required`);
  return value;
}

export function mbText(value: unknown, max: number, ctx: string): string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > max)
    fail('invalid-input', `${ctx}: text bound`);
  return value;
}

export function mbName(value: unknown, ctx: string): string {
  const v = mbText(value, MUXBOT_LIMITS.name, ctx).trim();
  if (v.length === 0 || /[\x00-\x1f<>]/.test(v)) fail('invalid-input', `${ctx}: name required`);
  return v;
}

export function mbFinite(value: unknown, ctx: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('invalid-input', `${ctx}: finite number required`);
  return value;
}

export function mbCamera(value: unknown): MuxBotCamera {
  const v = mbObject(value, 'camera');
  const scale = mbFinite(v.scale, 'camera.scale');
  if (scale < MUXBOT_LIMITS.scaleMin || scale > MUXBOT_LIMITS.scaleMax)
    fail('invalid-input', 'camera.scale out of range');
  return { x: mbFinite(v.x, 'camera.x'), y: mbFinite(v.y, 'camera.y'), scale };
}

export function mbPosition(value: unknown): { x: number; y: number } {
  const v = mbObject(value, 'position');
  const x = mbFinite(v.x, 'position.x');
  const y = mbFinite(v.y, 'position.y');
  if (Math.abs(x) > 1e6 || Math.abs(y) > 1e6) fail('invalid-input', 'position range');
  return { x, y };
}

export function isMuxBotPermission(v: unknown): v is MuxBotPermission {
  return v === 'ask' || v === 'scoped-auto' || v === 'full' || v === 'readonly';
}

export function isMuxBotOfficeType(v: unknown): v is MuxBotOfficeType {
  return v === 'management' || v === 'work';
}

export function isMuxBotWorkflowProfile(v: unknown): v is MuxBotWorkflowProfile {
  return (
    v === 'custom' || v === 'coding' || v === 'trading' || v === 'research' || v === 'learning'
  );
}

export function isMuxBotTemplate(v: unknown): v is MuxBotTemplateId {
  return v === 'blank' || v === 'coding' || v === 'trading';
}

export function isMuxBotEngine(v: unknown): v is MuxBotEngineKind {
  return v === 'provider' || v === 'local' || v === 'coordinator';
}

export function isMuxBotTargetMode(v: unknown): v is MuxBotTargetMode {
  return v === 'team' || v === 'office' || v === 'bot';
}

export function mbIdList(value: unknown, max: number, ctx: string): string[] {
  if (!Array.isArray(value) || value.length > max) fail('invalid-input', `${ctx}: id list`);
  const out = value.map((x) => mbId(x, ctx));
  if (new Set(out).size !== out.length) fail('invalid-input', `${ctx}: duplicate ids`);
  return out;
}

/** Strict task request parse; unknown authority-bearing fields rejected. */
export function validateTaskRequest(value: unknown): MuxBotTaskRequest {
  const v = mbObject(value, 'task');
  const projectId = mbId(v.projectId, 'projectId');
  const clientRequestId = mbId(v.clientRequestId, 'clientRequestId');
  const objective = mbText(v.objective ?? '', MUXBOT_LIMITS.objective, 'objective');
  if (!isMuxBotTargetMode(v.targetMode)) fail('invalid-input', 'targetMode');
  const targetOfficeId = v.targetOfficeId === null || v.targetOfficeId === undefined ? null : mbId(v.targetOfficeId, 'targetOfficeId');
  const targetBotId = v.targetBotId === null || v.targetBotId === undefined ? null : mbId(v.targetBotId, 'targetBotId');
  const selectedWorkerIds = v.selectedWorkerIds === undefined ? [] : mbIdList(v.selectedWorkerIds, 6, 'selectedWorkerIds');
  const advisorIds = v.advisorIds === undefined ? [] : mbIdList(v.advisorIds, 5, 'advisorIds');
  const instructionArtifactId =
    v.instructionArtifactId === null || v.instructionArtifactId === undefined
      ? null
      : mbId(v.instructionArtifactId, 'instructionArtifactId');
  if (instructionArtifactId === null && objective.trim().length === 0)
    fail('invalid-input', 'objective or instructionArtifactId required');
  return { projectId, clientRequestId, objective, instructionArtifactId, targetMode: v.targetMode, targetOfficeId, targetBotId, selectedWorkerIds, advisorIds };
}

// ── Workspace tool registry (contract §24). CLOSED compile-time set. ────────
export const MUXBOT_TOOL_IDS = [
  'scene',
  'files',
  'output',
  'tests',
  'editor-planned',
  'terminal-planned',
  'git-planned',
  'trading-chart',
  'trading-portfolio',
  'trading-positions',
  'trading-orders',
  'trading-risk',
] as const;
export type MuxBotToolId = (typeof MUXBOT_TOOL_IDS)[number];

export interface MuxBotToolInfo {
  readonly id: MuxBotToolId;
  readonly label: string;
  readonly category: 'workspace' | 'planned';
  readonly implemented: boolean;
  readonly needsWorkspace: boolean;
  readonly note: string;
}

export const MUXBOT_TOOLS: readonly MuxBotToolInfo[] = [
  { id: 'scene', label: 'Scene', category: 'workspace', implemented: true, needsWorkspace: false, note: 'Office scene' },
  { id: 'files', label: 'Files', category: 'workspace', implemented: true, needsWorkspace: true, note: 'Bounded workspace file viewer' },
  { id: 'output', label: 'Output', category: 'workspace', implemented: true, needsWorkspace: false, note: 'Tool receipts and output for this project' },
  { id: 'tests', label: 'Tests', category: 'workspace', implemented: true, needsWorkspace: false, note: 'Detected test runs and receipts' },
  { id: 'editor-planned', label: 'Editor', category: 'planned', implemented: false, needsWorkspace: true, note: 'Editing is not available in MuxBot V1; use the file viewer.' },
  { id: 'terminal-planned', label: 'Terminal', category: 'planned', implemented: false, needsWorkspace: false, note: 'An interactive terminal is not wired in V1; see Execution Output.' },
  { id: 'git-planned', label: 'Git / Diff', category: 'planned', implemented: false, needsWorkspace: true, note: 'History/diff view is planned, not implemented.' },
  { id: 'trading-chart', label: 'Chart', category: 'planned', implemented: false, needsWorkspace: false, note: 'Trading tools are planned; no market data exists.' },
  { id: 'trading-portfolio', label: 'Portfolio', category: 'planned', implemented: false, needsWorkspace: false, note: 'Trading tools are planned; no account data exists.' },
  { id: 'trading-positions', label: 'Positions', category: 'planned', implemented: false, needsWorkspace: false, note: 'Trading tools are planned; no account data exists.' },
  { id: 'trading-orders', label: 'Orders', category: 'planned', implemented: false, needsWorkspace: false, note: 'Trading tools are planned; no exchange connection exists.' },
  { id: 'trading-risk', label: 'Risk', category: 'planned', implemented: false, needsWorkspace: false, note: 'Trading tools are planned; no risk feed exists.' },
];

export function isMuxBotToolId(v: unknown): v is MuxBotToolId {
  return typeof v === 'string' && (MUXBOT_TOOL_IDS as readonly string[]).includes(v);
}

// ── IPC bridge contract (contract §08) ─────────────────────────────────────
export type MuxBotResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export interface MuxBotProjectList {
  readonly selectedProjectId: string | null;
  readonly projects: readonly {
    readonly id: string;
    readonly name: string;
    readonly revision: number;
    readonly officeCount: number;
    readonly botCount: number;
    readonly activeJobs: number;
    readonly updatedAt: string;
  }[];
}

/** Lean run index (F08): immutable start-snapshot + task metadata for
 * retained events whose full job fell outside the detail window. History
 * attribution and run/task text must resolve beyond the UI job cap. */
export interface MuxBotJobIndexEntry {
  readonly id: string;
  /** Needed when persisted in the cross-project runIndex table (F09). */
  readonly projectId?: string;
  readonly objective: string;
  readonly createdAt: string;
  /** Completed time — retained events keep the run's full lifecycle (R2-04). */
  readonly finishedAt?: string | null;
  readonly state: MuxBotJobState;
  readonly snapshot: {
    readonly bots: Readonly<Record<string, MuxBotAssignment>>;
    readonly offices: Readonly<Record<string, MuxBotOffice>>;
  };
  /** Compact step→task/invocation references (R2-04): retained events keep
   * step-level attribution without retaining the full route body. */
  readonly steps?: readonly { readonly stepId: string; readonly taskId: string | null; readonly invocationId: string | null }[];
}

export interface MuxBotDetail {
  readonly project: MuxBotProject;
  readonly offices: readonly MuxBotOffice[];
  readonly bots: readonly MuxBotAssignment[];
  readonly jobs: readonly MuxBotJob[];
  readonly invocations: readonly MuxBotInvocation[];
  readonly events: readonly MuxBotActivityEvent[];
  readonly artifacts: readonly MuxBotArtifact[];
  readonly links: readonly MuxBotOfficeLink[];
  /** Run metadata for retained events whose full job is outside `jobs`.
   * Entries carry the SAME immutable snapshot recorded at Start. */
  readonly jobIndex?: readonly MuxBotJobIndexEntry[];
}

export interface MuxBotToolRow extends MuxBotToolInfo {
  readonly enabled: boolean;
  readonly available: boolean;
}

export interface MuxBotFileList {
  readonly entries: readonly { readonly name: string; readonly kind: 'file' | 'directory'; readonly size: number }[];
  readonly truncated: boolean;
}

export interface MuxBotFileRead {
  readonly text: string;
  readonly truncated: boolean;
  readonly totalBytes: number;
}

/** window.muxBot — one method per capability; structured results keep the
 * main-side error code intact. No generic invoke, no secrets, no raw fs. */
export interface MuxBotApi {
  list(): Promise<MuxBotResult<MuxBotProjectList>>;
  detail(projectId: string): Promise<MuxBotResult<MuxBotDetail>>;
  createProject(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  selectProject(projectId: string | null): Promise<MuxBotResult<{ readonly selectedProjectId: string | null }>>;
  updateProject(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  deleteProject(input: { readonly projectId: string; readonly revision?: number }): Promise<MuxBotResult<{ readonly deleted: true }>>;
  createOffice(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  updateOffice(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  moveOffice(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  deleteOffice(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  assignBot(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  updateBot(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  moveBot(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  removeBot(input: unknown): Promise<MuxBotResult<MuxBotDetail>>;
  catalog(): Promise<MuxBotResult<MuxBotCatalog>>;
  taskPreview(request: MuxBotTaskRequest): Promise<MuxBotResult<MuxBotRoutePreview>>;
  taskStart(request: MuxBotTaskRequest): Promise<MuxBotResult<MuxBotJob>>;
  taskControl(input: { readonly projectId: string; readonly jobId: string; readonly action: 'pause' | 'resume' | 'cancel' }): Promise<MuxBotResult<MuxBotJob>>;
  /** Live bot availability + single-invocation stop (Pass-04 §05). */
  botControl(input: { readonly projectId: string; readonly botId: string; readonly action: 'run' | 'stop' }): Promise<MuxBotResult<MuxBotDetail>>;
  /** Office availability (Pass-05 §09): 'stop' disables the office, cancels
   * its in-flight invocation, and skips its remaining steps while the run
   * continues; 'run' re-enables it (zero inference). */
  officeControl(input: { readonly projectId: string; readonly officeId: string; readonly action: 'run' | 'stop' }): Promise<MuxBotResult<MuxBotDetail>>;
  /** Directed Work→Work handoff links (Pass-05 §12). */
  linkCreate(input: { readonly projectId: string; readonly fromOfficeId: string; readonly toOfficeId: string; readonly enabled?: boolean }): Promise<MuxBotResult<MuxBotDetail>>;
  linkUpdate(input: { readonly projectId: string; readonly linkId: string; readonly enabled: boolean }): Promise<MuxBotResult<MuxBotDetail>>;
  linkDelete(input: { readonly projectId: string; readonly linkId: string }): Promise<MuxBotResult<MuxBotDetail>>;
  artifactPut(input: { readonly projectId: string; readonly name: string; readonly content: string }): Promise<MuxBotResult<MuxBotArtifact>>;
  artifactDelete(input: { readonly projectId: string; readonly artifactId: string }): Promise<MuxBotResult<MuxBotDetail>>;
  taskResolve(input: { readonly projectId: string; readonly jobId: string; readonly optionId: string }): Promise<MuxBotResult<MuxBotJob>>;
  decide(input: { readonly projectId: string; readonly jobId: string; readonly invocationId: string; readonly approvalId: string; readonly choice: string }): Promise<MuxBotResult<{ readonly decided: true }>>;
  jobDetail(input: { readonly projectId: string; readonly jobId: string }): Promise<MuxBotResult<{ readonly job: MuxBotJob; readonly invocations: readonly MuxBotInvocation[] }>>;
  jobPin(input: { readonly projectId: string; readonly jobId: string; readonly pinned: boolean }): Promise<MuxBotResult<MuxBotDetail>>;
  activity(input: { readonly projectId: string; readonly jobId?: string | null }): Promise<MuxBotResult<readonly MuxBotActivityEvent[]>>;
  /** Mux Meter ledger: normalized usage records for a project (optionally
   * one run). Deduped per provider call; absent fields mean not reported. */
  usage(input: { readonly projectId: string; readonly jobId?: string | null }): Promise<MuxBotResult<readonly MuxUsageRecord[]>>;
  tools(projectId: string): Promise<MuxBotResult<readonly MuxBotToolRow[]>>;
  filesList(input: { readonly projectId: string; readonly dir?: string }): Promise<MuxBotResult<MuxBotFileList>>;
  filesRead(input: { readonly projectId: string; readonly path: string }): Promise<MuxBotResult<MuxBotFileRead>>;
  onEvent(listener: (event: MuxBotEvent) => void): () => void;
}

// ── Public-error redaction (F12) ─────────────────────────────────────────────
// Failure strings flow into persisted jobs/events and the History search
// index — a credential-shaped substring thrown by an engine must not become
// stored telemetry. Redact BEFORE persist (store.appendEvent + job.error)
// and again at the ledger index boundary (belt). Bounded and mechanical —
// never throws, never logs the original.
const SECRET_PATTERNS: readonly { re: RegExp; to: string }[] = [
  // Authorization/Proxy-Authorization headers: redact the whole value.
  { re: /\b((?:proxy-)?authorization)\s*:\s*[^\n;]+/gi, to: '$1: [redacted]' },
  { re: /\bbearer\s+[A-Za-z0-9._~+/=-]{6,}\b/gi, to: 'Bearer [redacted]' },
  // key=value / key: value credential-shaped fields.
  {
    re: /\b(access_?token|refresh_?token|id_?token|client_?secret|api_?key|apikey|api-key|x-api-key|bot_?token|auth_?token|session_?token|private_?key|secret|passwd|password)\b\s*[=:]\s*[^\s&;,\n]+/gi,
    to: '$1=[redacted]',
  },
  { re: /\b(set-cookie|cookie)\s*:\s*[^\n]+/gi, to: '$1: [redacted]' },
  // Common provider credential prefixes (OpenAI/GitHub/Slack/AWS/Google/etc.).
  {
    re: /\b(sk|pk|ghp|gho|ghu|ghs|ghr|glpat|xox[baprs]|xapp|sq0[a-z]{3}|AKIA|ASIA|AIza|ya29|dop_v1|npm_|pyp_|shpat|hf_)[-_A-Za-z0-9]{8,}\b/g,
    to: '[redacted]',
  },
  // JWT shape.
  { re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, to: '[redacted-jwt]' },
  // PEM private keys.
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, to: '[redacted-private-key]' },
];

export function redactSecretShape(text: string): string {
  let t = text;
  for (const { re, to } of SECRET_PATTERNS) t = t.replace(re, to);
  t = t.replace(/\b((?:approval[-_ ]?)?token|password|secret|credential|api[-_ ]?key)\s*[:=]\s*["']?(?:\[redacted\]|[^\s,"'{}\]]+)/gi, '$1=[redacted]');
  return t;
}

/** Deep-sanitize a bounded event payload — string leaves are redacted in
 * place (depth ≤ 4, arrays/objects only). Returns a NEW structure. */
export function redactPayload<T>(value: T, depth = 0): T {
  if (depth > 4) return value;
  if (typeof value === 'string') return redactSecretShape(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactPayload(v, depth + 1)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactPayload(v, depth + 1);
    return out as T;
  }
  return value;
}
