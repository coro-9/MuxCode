// Canonical Trading tool declarations (Role Tool Isolation).
//
// ONE closed vocabulary. Every provider surface — the Muse stdio MCP child
// and the Codex thread/start dynamicTools lane — registers declarations
// from THIS table only; a role policy narrows which names register, never
// rewrites a declaration. Tool names are the authority boundary the host
// gateway enforces: a tool absent from the invocation's surface cannot be
// called, and no tool here carries, accepts, or returns secrets.
//
// All tools are bounded host reads/validations EXCEPT
// `trading_execution_request`, which is the single execution lane: it is
// registered only on a post-approval executor surface and consumes the
// invocation-bound execution capability in the gateway — the model never
// sees a token value and cannot substitute the proposal.

import { z } from 'zod';

export const TRADING_TOOL_IDS = [
  'trading_market_snapshot',
  'trading_packet_read',
  'trading_quant_packet',
  'trading_backtest',
  'trading_risk_check',
  'trading_order_preview',
  'trading_reconcile_status',
  'trading_execution_request',
  'trading_journal_submit',
] as const;

export type TradingToolId = (typeof TRADING_TOOL_IDS)[number];

export function isTradingToolId(v: unknown): v is TradingToolId {
  return typeof v === 'string' && (TRADING_TOOL_IDS as readonly string[]).includes(v);
}

export interface TradingToolSpec {
  readonly name: TradingToolId;
  readonly description: string;
  /** Zod raw shape — one declaration, two serializations (MCP inputSchema
   * and Codex FunctionDynamicToolSpec.inputSchema via z.toJSONSchema). */
  readonly schema: Record<string, z.ZodTypeAny>;
}

/** Preserve the same unknown-field law in MCP, dynamic tools and gateway. */
export const tradingToolInputSchema = (spec: Pick<TradingToolSpec, 'schema'>) => z.object(spec.schema).strict();

const id = z.string().min(1).max(128);
const taskId = z.string().min(1).max(64);

export const TRADING_TOOL_SPECS: readonly TradingToolSpec[] = [
  {
    name: 'trading_market_snapshot',
    description: 'Read the bound job\'s host public market snapshot and current rules from its selected venue adapter (public reference data only; no account data).',
    schema: {},
  },
  {
    name: 'trading_packet_read',
    description: 'Read one completed work-package result of this job by calling trading_packet_read with {"taskId":"<completed task ID>"} (evidence, quant, challenge, proposal, decision). This is a direct tool; do not use its name as a mux_request_capability capabilityId. Pending or missing packages fail.',
    schema: { taskId },
  },
  {
    name: 'trading_quant_packet',
    description: 'Read the deterministic host QuantPacket for this job\'s snapshot (interpretation input; never invented).',
    schema: {},
  },
  {
    name: 'trading_backtest',
    description: 'Run the bounded deterministic no-look-ahead backtest over this job\'s snapshot candles (sanity-check lane; no market side effects).',
    schema: { fastPeriod: z.number().int().min(2).max(120).optional() },
  },
  {
    name: 'trading_risk_check',
    description: 'Evaluate a trade intent against the host risk gate deterministically. Returns the rejection list ([] = pass). Read-only; never submits anything.',
    schema: {
      intent: z.object({
        symbol: id, side: z.enum(['BUY', 'SELL']), type: z.enum(['LIMIT', 'MARKET']),
        quantity: z.string().min(1), price: z.string().min(1).optional(),
      }).strict(),
    },
  },
  {
    name: 'trading_order_preview',
    description: 'Read the immutable OrderPreview for this job\'s proposal (read-only reconstruction view; preview creation and approval stay host-side).',
    schema: {},
  },
  {
    name: 'trading_reconcile_status',
    description: 'Read the bound attempt\'s order status for reconciliation (scoped to this job\'s client order id; no balance or unrelated account reads).',
    schema: {},
  },
  {
    name: 'trading_execution_request',
    description: 'Submit the EXACT approved proposal for execution through the host. Exists only on a post-approval executor surface; consumes the invocation-bound single-use execution capability. The approved preview, approval and environment are revalidated host-side; any deviation is refused.',
    schema: { proposalId: id },
  },
  {
    name: 'trading_journal_submit',
    description: 'Emit the final TradingJournal packet for this job (manager terminal phase only). Bounded write; idempotent per job.',
    schema: {
      verdict: z.string().min(1).max(64),
      reason: z.string().max(2000).optional(),
      summary: z.string().max(8000).optional(),
    },
  },
];

export const TRADING_TOOL_SPEC_BY_NAME: ReadonlyMap<TradingToolId, TradingToolSpec> =
  new Map(TRADING_TOOL_SPECS.map((s) => [s.name, s]));
