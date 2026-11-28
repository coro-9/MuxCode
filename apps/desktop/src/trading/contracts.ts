// Public DTOs only. Credentials and signing payloads never cross this boundary.
export type ExecutionEnvironment = 'PAPER' | 'SPOT_TESTNET';
/** Venue environments and Mux execution modes are separate concepts. The
 * ExecutionEnvironment spelling remains readable for existing ledgers. */
export type TradingEnvironment = 'PUBLIC' | 'TESTNET';
export type TradingExecutionMode = 'PAPER' | 'TESTNET';
export type TradingVenueId = string;
export interface TradingVenueCapabilities {
  marketData: boolean; spotTrading: boolean; paperReferenceData: boolean;
  testnet: boolean; privateAccountRead: boolean; marketOrders: boolean;
  limitOrders: boolean; orderReconciliation: boolean; websocketStreams: boolean;
}
export interface TradingVenueDescriptor {
  id: TradingVenueId; name: string; markets: readonly string[];
  status: 'qualified' | 'not-integrated'; environments: readonly TradingEnvironment[];
  auth: 'hmac-key-secret' | 'none'; symbols: readonly string[];
  capabilities: Readonly<TradingVenueCapabilities>;
}
export interface TradingVenueSelection {
  venueId?: TradingVenueId; venueConnectionId?: string | null;
  /** Read-only compatibility alias, never a second credential location. */
  binanceConnectionId?: string | null;
}
export interface TradingMarketDataRequest { venueId: TradingVenueId; environment: TradingEnvironment; symbol: string }
export type TradingRole = 'manager' | 'research' | 'risk' | 'quant' | 'execution';
export type OrderStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'EXPIRED' | 'UNKNOWN';
export interface TradingMarketRules {
  venueId?: TradingVenueId;
  symbol: string; baseAsset: string; quoteAsset: string; status: string;
  isSpotTradingAllowed: boolean; orderTypes: string[];
  filters: Record<string, string | number | boolean>[];
  exchangeFilters: Record<string, string | number | boolean>[];
  fetchedAt: number; environment: ExecutionEnvironment;
}
export type SymbolRules = TradingMarketRules;
export interface MarketSnapshot {
  id: string; symbol: string; venue: string; venueId?: TradingVenueId; researchMarket: 'LIVE_PUBLIC';
  capturedAt: number; serverTime: number; price: string; bid: string; ask: string;
  volume: string; quoteVolume: string; spreadBps: number;
  candles: { openTime: number; open: number; high: number; low: number; close: number; volume: number; closeTime: number }[];
  bids: [string, string][]; asks: [string, string][];
}
export interface ResearchSource {
  url: string; title: string; publishedAt: number | null; retrievedAt: number;
  kind: 'recent' | 'background'; primary: boolean; claim: string;
}
export interface EvidencePacket {
  generatedAt: number; symbol: string; snapshotId: string; horizon: string;
  sources: ResearchSource[]; catalysts: { fact: string; sourceUrls: string[] }[];
  contradictoryEvidence: string[]; uncertainty: string[]; thesis: string;
  invalidation: string; entryLogic: string; exitLogic: string; riskNotes: string[];
}
export interface QuantPacket {
  snapshotId: string; returns: number[]; realizedVolatility: number;
  movingAverage: number; spreadBps: number; bookImbalance: number;
  definition: string;
}
export interface TradeIntent {
  symbol: string; side: 'BUY' | 'SELL'; type: 'LIMIT' | 'MARKET'; quantity: string; price?: string;
}
export interface RiskPolicy {
  maxOrderNotional: string; maxDailyExecutedNotional: string; maxOpenOrders: number;
  allowedSymbols: string[]; allowedQuoteAssets: string[]; orderTypes: ('LIMIT' | 'MARKET')[];
  humanApprovalRequired: true; marketMaxAgeMs: number; sourceMaxAgeMs: number;
}
export const DEFAULT_RISK_POLICY: RiskPolicy = {
  maxOrderNotional: '10', maxDailyExecutedNotional: '20', maxOpenOrders: 1,
  allowedSymbols: ['BTCUSDT', 'ETHUSDT', 'BNBUSDT'], allowedQuoteAssets: ['USDT'],
  // LIMIT bounds quote spend; MARKET is supported by the simulator only.
  orderTypes: ['LIMIT'], humanApprovalRequired: true, marketMaxAgeMs: 60_000, sourceMaxAgeMs: 72 * 3600_000,
};
export interface OrderPreview extends TradingVenueSelection {
  proposalId: string; jobId: string; venue: string; environment: ExecutionEnvironment;
  intent: TradeIntent; notional: string; referencePrice: string; rules: SymbolRules;
  evidence: EvidencePacket; quant: QuantPacket; managerRef: string; riskRef: string; executionRef: string;
  policy: RiskPolicy; estimatedFees: string | null; createdAt: number; expiresAt: number;
  riskResult: 'PASS'; hash: string;
}
export interface TradingOrderResult {
  clientOrderId: string; orderId: string | null; status: OrderStatus;
  executedQty: string; cumulativeQuoteQty: string; averageFillPrice: string | null;
  fee: string | null; feeAsset: string | null; observedAt: number;
}
export type OrderResult = TradingOrderResult;
export interface TradingOrderRequest { preview: OrderPreview; clientOrderId: string }
export interface TradingAttempt {
  preview: OrderPreview; approvalId: string | null;
  submittedAt?: number;
  state: 'AWAITING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'SUBMITTING' | 'UNKNOWN' | 'SETTLED';
  clientOrderId: string; result: OrderResult | null; reason: string | null;
  /** Post-approval execution lane bindings (Office Operating Layer): the
   * single-use capability id and the scoped executor invocation id. Both are
   * audit identity, never bearer tokens. */
  executionCapabilityId?: string | null;
  executionRef?: string | null;
  /** Final TradingJournal Manager invocation id (host receipts never
   * substitute for it). */
  journalRef?: string | null;
}
export interface TradingSession extends TradingVenueSelection {
  jobId: string; projectId: string; environment: ExecutionEnvironment; snapshot: MarketSnapshot;
  quant: QuantPacket; evidence: EvidencePacket | null;
  verdict: 'RESEARCHING' | 'WAIT' | 'NO_TRADE' | 'PAPER_TRADE_REQUEST' | 'TESTNET_TRADE_REQUEST';
  review: 'PENDING' | 'PASS' | 'CHALLENGE' | 'REJECT'; reason: string | null;
  proposalId: string | null;
  /** Additive terminal contract. Absent on historical runs; never infer a
   * validated Manager journal from an old business verdict. */
  finalization?: TradingFinalization;
  observedSources?: readonly { url: string; title?: string }[];
  citedSources?: readonly { url: string; title?: string }[];
  /** Verified sources observed so far — derived by state() from completed
   * research receipts while the run is live and from the finalized evidence
   * packet after prepare(). Never persisted. */
  sources?: readonly { url: string; title?: string }[];
}
export interface TradingJournalProof {
  version: 1; invocationId: string; decisionRef: string; reviewRef: string;
  evidenceHash: string; outcomeHash: string; report: string; committedAt: number;
}
export interface TradingFinalization {
  version: 1;
  status: 'analysis_running' | 'decision_recorded' | 'journal_pending' | 'completed' | 'validation_failed' | 'journal_failed';
  decisionRef?: string; reviewRef?: string; summaryRef?: string; journalRef?: string;
  error?: { code: string; stage: string; invocationId?: string; contractId?: string };
  journal?: TradingJournalProof;
  /** Durable reservation: a restart can adopt this exact completed invocation,
   * but cannot replay an interrupted provider turn automatically. */
  pendingJournal?: { invocationId: string; outcomeHash: string; startedAt: number };
}
export interface TradingConnection {
  id?: string; venueId?: TradingVenueId;
  environment: 'SPOT_TESTNET' | TradingEnvironment; status: 'Connected' | 'Disconnected'; persistent: boolean;
  permissions: { marketData: boolean; accountRead: boolean; tradeTestnet: boolean | null };
}
export interface TradingState extends TradingVenueSelection {
  policy: RiskPolicy; sessions: TradingSession[]; attempts: TradingAttempt[];
  paperBalances: Record<string, string>; paperFeeBps: number;
  automationBlock: string | null;
}
export interface TradingApi {
  marketCandles(input: import('../shared/market-feed.js').MarketFeedRequest): Promise<import('../shared/market-feed.js').MarketFeedSnapshot>;
  report(input: {projectId:string;jobId?:string}): Promise<import('../main/trading/report.js').TradingReportSnapshot>;
  connection(input?: { venueId: TradingVenueId }): Promise<TradingConnection>;
  connect(input: { apiKey: string; secret: string; venueId?: TradingVenueId }): Promise<TradingConnection>;
  disconnect(input?: { venueId: TradingVenueId }): Promise<TradingConnection>;
  state(projectId: string): Promise<TradingState>;
  setPolicy(input: { projectId: string; policy: RiskPolicy }): Promise<TradingState>;
  setPaperFee(input: { projectId: string; feeBps: number }): Promise<TradingState>;
  start(input: { projectId: string; symbol: string; environment: ExecutionEnvironment; objective: string; venueId?: TradingVenueId; venueConnectionId?: string | null }): Promise<{ jobId: string }>;
  prepare(input: { projectId: string; jobId: string }): Promise<TradingState>;
  approve(input: { projectId: string; proposalId: string; hash: string; choice: 'approve' | 'reject' }): Promise<TradingState>;
  reconcile(input: { projectId: string; proposalId: string }): Promise<TradingState>;
  cancel(input: { projectId: string; proposalId: string }): Promise<TradingState>;
}
/** Trading Studio template = CONFIGURATION over the generic Office Operating
 * Layer: three functional offices, explicit seat roles, model assignments.
 * `role` is the trading authority marker (host gate + invoker interlock);
 * `seatRole` is the generic responsibility. Management seats ONLY Astra
 * (Manager) and Jev (Coordinator) — no domain workers in the control plane. */
export const TRADING_OFFICES = [
  { key: 'management', type: 'management', name: 'Management', department: null, capabilities: [] },
  { key: 'research-risk', type: 'work', name: 'Research & Risk', department: 'research', capabilities: ['research', 'evidence', 'review'] },
  { key: 'quant-execution', type: 'work', name: 'Quant & Execution', department: 'quant', capabilities: ['quant', 'analysis', 'execution'] },
] as const;
export type TradingOfficeKey = (typeof TRADING_OFFICES)[number]['key'];
export const TRADING_TOPOLOGY = [
  { slot: 'manager', office: 'management', name: 'Astra', role: 'manager', seatRole: 'manager', specialty: 'Trading Manager', provider: 'codex', model: 'astra' },
  { slot: 'coordinator', office: 'management', name: 'Jev', role: 'coordinator', seatRole: 'coordinator', specialty: 'Trading Coordinator', provider: null, model: null },
  { slot: 'worker-1', office: 'research-risk', name: 'Muse Spark 1.3', role: 'research', seatRole: 'researcher', specialty: 'Deep Market Researcher', provider: 'muse', model: 'spark' },
  { slot: 'worker-2', office: 'research-risk', name: 'Muse Spark 1.3', role: 'risk', seatRole: 'reviewer', specialty: 'Independent Risk Reviewer', provider: 'muse', model: 'spark' },
  { slot: 'worker-1', office: 'quant-execution', name: 'GPT-6 Luna', role: 'quant', seatRole: 'analyst', specialty: 'Quant Analyst', provider: 'codex', model: 'luna' },
  { slot: 'worker-2', office: 'quant-execution', name: 'GPT-6 Luna', role: 'execution', seatRole: 'executor', specialty: 'Execution Specialist', provider: 'codex', model: 'luna' },
] as const;
