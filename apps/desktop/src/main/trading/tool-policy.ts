// Canonical Trading role tool policy (Office Operating Layer, Part A/B).
//
// Authority derives from ROLE + PHASE + APPROVAL — never from provider,
// model, or prompt text. The policy object is keyed by the generic office
// identity (job, invocation, project, office, seatRole, workPackage) so the
// same law binds any workspace template that instantiates these roles.
//
// compileTradingRolePolicy produces the immutable per-invocation policy the
// gateway enforces and the provider compiler serializes. policyHash is the
// audit identity — receipts and capability bindings reference the hash,
// never the token.

import { createHash } from 'node:crypto';
import type { MuxBotSeatRole } from '../../muxbot/contracts.js';
import type { TradingRole } from '../../trading/contracts.js';
import { TRADING_TOOL_IDS, type TradingToolId } from './tool-specs.js';

export const TRADING_TOOL_POLICY_VERSION = 1 as const;

/** Invocation phases a trading seat may run under. 'pre-approval' covers
 * every in-run step; 'post-approval' is the bounded executor invocation
 * created after valid human approval; 'journal' is the final Management
 * synthesis invocation that emits the TradingJournal packet. */
export type TradingInvocationPhase = 'pre-approval' | 'post-approval' | 'journal';

/** Denied capabilities recorded on every policy (closed vocabulary). */
export type TradingDeniedCapability =
  | 'execution'
  | 'approval-token'
  | 'secrets'
  | 'private-account'
  | 'arbitrary-substitution'
  | 'bypass-risk-gate'
  | 'unrelated-account-actions'
  | 'domain-tools'
  | 'web-search';

/** Per-role, per-phase provider-visible tool allowlist (Part B). An empty
 * phase list means the role may never run in that phase — the compiler
 * refuses to build a surface for it. The coordinator seat is absent here:
 * it never invokes a model at all. */
export const TRADING_ROLE_TOOL_ALLOWLIST: Readonly<Record<TradingRole, Readonly<Record<TradingInvocationPhase, readonly TradingToolId[]>>>> = {
  // ASTRA MANAGER: read completed packets/evidence, plan, adjudicate, final journal.
  manager: {
    'pre-approval': ['trading_packet_read'],
    'post-approval': ['trading_packet_read'],
    journal: ['trading_packet_read', 'trading_journal_submit'],
  },
  // MUSE RESEARCH: public market data + evidence/source reads. Native
  // public web search/fetch is provider-built-in and approval-gated; the
  // MCP lane adds ONLY host-bounded trading reads.
  research: {
    'pre-approval': ['trading_market_snapshot', 'trading_packet_read', 'trading_quant_packet'],
    'post-approval': [],
    journal: [],
  },
  // MUSE RISK: packet/quant reads, public market data, deterministic risk,
  // read-only preview, review/challenge (verdict rides resultText).
  risk: {
    'pre-approval': ['trading_packet_read', 'trading_quant_packet', 'trading_market_snapshot', 'trading_risk_check', 'trading_order_preview'],
    'post-approval': [],
    journal: [],
  },
  // LUNA QUANT: public market data, deterministic quant, bounded backtest.
  quant: {
    'pre-approval': ['trading_market_snapshot', 'trading_quant_packet', 'trading_backtest', 'trading_packet_read'],
    'post-approval': [],
    journal: [],
  },
  // LUNA EXECUTION: pre-approval = data/rules/preview/reconcile reads only;
  // post-approval = the capability-bound single execution request plus the
  // bounded status reads it needs. Denied: secrets, token, substitution.
  execution: {
    'pre-approval': ['trading_market_snapshot', 'trading_packet_read', 'trading_order_preview', 'trading_reconcile_status'],
    'post-approval': ['trading_execution_request', 'trading_reconcile_status', 'trading_packet_read'],
    journal: [],
  },
};

const DENIED_BASE: readonly TradingDeniedCapability[] = ['secrets', 'private-account', 'approval-token', 'bypass-risk-gate', 'unrelated-account-actions'];
const DENIED_BY_ROLE: Readonly<Record<TradingRole, readonly TradingDeniedCapability[]>> = {
  manager: [...DENIED_BASE, 'execution'],
  research: [...DENIED_BASE, 'execution'],
  risk: [...DENIED_BASE, 'execution'],
  quant: [...DENIED_BASE, 'execution', 'web-search'],
  execution: [...DENIED_BASE, 'arbitrary-substitution'],
};

/** Scope a policy binds to. identity fields are generic office-layer
 * identifiers — no trading:* markers anywhere in the authority path. */
export interface TradingPolicyScope {
  readonly jobId: string;
  readonly invocationId: string;
  readonly projectId: string;
  readonly officeId: string;
  readonly seatRole: MuxBotSeatRole;
  /** Trading authority role resolved from seatRole on a trading template
   * (SEAT_TO_TRADING mapping in the store). */
  readonly role: TradingRole;
  readonly workPackageId: string | null;
  readonly phase: TradingInvocationPhase;
  readonly environment: 'PAPER' | 'SPOT_TESTNET' | null;
  /** Human-approval state at policy time; post-approval surfaces carry the
   * approval id the capability binds to. */
  readonly approval: { readonly approvalId: string | null };
}

export interface TradingRoleToolPolicy {
  readonly version: typeof TRADING_TOOL_POLICY_VERSION;
  readonly scope: TradingPolicyScope;
  readonly allowedToolIds: readonly TradingToolId[];
  readonly deniedCapabilities: readonly TradingDeniedCapability[];
  /** Filesystem scope the provider surface confines to (workspace root).
   * Null when no filesystem authority is granted by this policy. */
  readonly filesystemScope: 'workspace' | 'none';
  /** Network scope: 'loopback' = only the host gateway endpoint;
   * 'public-web' adds provider-native web tools (research only). */
  readonly networkScope: 'loopback' | 'public-web';
  /** Execution capability state this policy may consume. */
  readonly executionCapability: 'none' | 'approval-bound-single-use';
  readonly policyHash: string;
}

/** seatRole → trading authority role (same mapping the store applies). */
export const SEAT_ROLE_TO_TRADING_ROLE: Readonly<Partial<Record<MuxBotSeatRole, TradingRole>>> = {
  manager: 'manager',
  researcher: 'research',
  reviewer: 'risk',
  analyst: 'quant',
  executor: 'execution',
};

/** Canonical policy compile. Total function: unknown seat roles or phases
 * produce a zero-tool policy (deny-everything), never a guess. The result is
 * frozen against the scope so receipts/capabilities can cite policyHash. */
export function compileTradingRolePolicy(scope: TradingPolicyScope): TradingRoleToolPolicy {
  const allowed = TRADING_ROLE_TOOL_ALLOWLIST[scope.role]?.[scope.phase] ?? [];
  const networkScope = scope.role === 'research' && scope.phase === 'pre-approval' ? 'public-web' : 'loopback';
  const executionCapability: TradingRoleToolPolicy['executionCapability'] =
    scope.role === 'execution' && scope.phase === 'post-approval' ? 'approval-bound-single-use' : 'none';
  const policy: Omit<TradingRoleToolPolicy, 'policyHash'> = {
    version: TRADING_TOOL_POLICY_VERSION,
    scope,
    allowedToolIds: allowed.filter((t) => (TRADING_TOOL_IDS as readonly string[]).includes(t)),
    deniedCapabilities: [...(DENIED_BY_ROLE[scope.role] ?? [...DENIED_BASE, 'execution', 'domain-tools'])],
    filesystemScope: 'none',
    networkScope,
    executionCapability,
  };
  return { ...policy, policyHash: createHash('sha256').update(JSON.stringify(policy)).digest('hex') };
}
