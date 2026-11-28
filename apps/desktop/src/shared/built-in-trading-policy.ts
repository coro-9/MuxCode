// Pure host/UI built-in Trading quarantine policy.
// Fixed by production composition — no service imports, filesystem, vault,
// network, persistence, environment, IPC or user-editable settings opt-in.

export const BUILT_IN_TRADING_STATUS_LABEL = 'Under Development' as const;
export const BUILT_IN_TRADING_UNAVAILABLE_LABEL = 'Unavailable — Under Development' as const;
export const BUILT_IN_TRADING_ERROR_CODE = 'unavailable' as const;
export const BUILT_IN_TRADING_UNAVAILABLE_MESSAGE =
  'Built-in Trading is unavailable — Under Development.' as const;

export interface BuiltInTradingPolicy {
  readonly enabled: false;
  readonly statusLabel: typeof BUILT_IN_TRADING_STATUS_LABEL;
  readonly unavailableLabel: typeof BUILT_IN_TRADING_UNAVAILABLE_LABEL;
  readonly errorCode: typeof BUILT_IN_TRADING_ERROR_CODE;
  readonly message: typeof BUILT_IN_TRADING_UNAVAILABLE_MESSAGE;
}

export const BUILT_IN_TRADING_POLICY: BuiltInTradingPolicy = Object.freeze({
  enabled: false as const,
  statusLabel: BUILT_IN_TRADING_STATUS_LABEL,
  unavailableLabel: BUILT_IN_TRADING_UNAVAILABLE_LABEL,
  errorCode: BUILT_IN_TRADING_ERROR_CODE,
  message: BUILT_IN_TRADING_UNAVAILABLE_MESSAGE,
});

export const RESERVED_TRADING_MCP_TOOL_IDS = Object.freeze([
  'trading_market_snapshot',
  'trading_packet_read',
  'trading_quant_packet',
  'trading_backtest',
  'trading_risk_check',
  'trading_order_preview',
  'trading_reconcile_status',
  'trading_execution_request',
  'trading_journal_submit',
  'trading_report_read',
] as const);

export const RESERVED_TRADING_WORKSPACE_TOOL_IDS = Object.freeze([
  'trading-chart',
  'trading-portfolio',
  'trading-positions',
  'trading-orders',
  'trading-risk',
] as const);

export const RESERVED_TRADING_ROLES = Object.freeze([
  'manager',
  'research',
  'risk',
  'quant',
  'execution',
] as const);

const MCP_TOOL_SET = new Set<string>(RESERVED_TRADING_MCP_TOOL_IDS);
const WORKSPACE_TOOL_SET = new Set<string>(RESERVED_TRADING_WORKSPACE_TOOL_IDS);

export function isReservedTradingMcpToolId(toolId: unknown): boolean {
  return typeof toolId === 'string' && (MCP_TOOL_SET.has(toolId) || /^trading_[a-z0-9_]+$/i.test(toolId));
}

export function isReservedTradingWorkspaceToolId(toolId: unknown): boolean {
  return typeof toolId === 'string' && (WORKSPACE_TOOL_SET.has(toolId) || /^trading-[a-z0-9-]+$/i.test(toolId));
}

export function isReservedTradingToolId(toolId: unknown): boolean {
  return isReservedTradingMcpToolId(toolId) || isReservedTradingWorkspaceToolId(toolId);
}

export function isBuiltInTradingBot(bot: unknown): boolean {
  if (!bot || typeof bot !== 'object') return false;
  const role = (bot as { readonly tradingRole?: unknown }).tradingRole;
  return typeof role === 'string' && role.trim().length > 0;
}

export function isBuiltInTradingOffice(office: unknown): boolean {
  if (!office || typeof office !== 'object') return false;
  return (office as { readonly workflowProfile?: unknown }).workflowProfile === 'trading';
}

export function isBuiltInTradingWorkGraph(
  workGraph: unknown,
): boolean {
  if (!workGraph || typeof workGraph !== 'object') return false;
  const wg = workGraph as {
    readonly packets?: readonly {
      readonly activation?: { readonly accept?: readonly string[] } | null;
    }[];
  };
  if (
    Array.isArray(wg.packets) &&
    wg.packets.some(
      (p) =>
        Array.isArray(p?.activation?.accept) &&
        p.activation.accept.some((a: string) => a === 'PAPER_TRADE_REQUEST' || a === 'TESTNET_TRADE_REQUEST'),
    )
  ) {
    return true;
  }
  return false;
}

export function isBuiltInTradingProject(
  project:
    | {
        readonly templateId?: unknown;
        readonly workGraph?: unknown;
      }
    | null
    | undefined,
): boolean {
  if (!project || typeof project !== 'object') return false;
  if (project.templateId === 'trading') return true;
  return isBuiltInTradingWorkGraph(project.workGraph);
}

export function isBuiltInTradingToolSurface(surface: unknown): boolean {
  if (!surface || typeof surface !== 'object') return false;
  const s = surface as {
    readonly kind?: unknown;
    readonly policyHash?: unknown;
    readonly mcpServers?: Readonly<Record<string, unknown>>;
    readonly surface?: { readonly tools?: readonly { readonly name?: unknown }[] };
  };
  if (typeof s.policyHash === 'string' && /trading/i.test(s.policyHash)) return true;
  if (s.mcpServers && typeof s.mcpServers === 'object') {
    for (const [k, v] of Object.entries(s.mcpServers)) {
      if (/trading/i.test(k)) return true;
      if (v && typeof v === 'object' && JSON.stringify(v).includes('trading-mcp-server')) return true;
    }
  }
  if (Array.isArray(s.surface?.tools) && s.surface.tools.some((t) => isReservedTradingToolId(t?.name))) {
    return true;
  }
  return false;
}

export function isBuiltInTradingJob(
  job:
    | {
        readonly id?: string;
        readonly projectId?: string;
        readonly targetOfficeId?: string | null;
        readonly targetBotId?: string | null;
        readonly ownerOfficeId?: string | null;
        readonly ownerBotId?: string | null;
        readonly selectedWorkerIds?: readonly string[];
        readonly advisorIds?: readonly string[];
        readonly snapshot?: {
          readonly bots?: Readonly<Record<string, { readonly tradingRole?: unknown; readonly officeId?: string }>>;
          readonly offices?: Readonly<Record<string, { readonly workflowProfile?: unknown }>>;
        } | null;
        readonly route?: readonly {
          readonly botId?: string | null;
          readonly officeId?: string | null;
          readonly assistScope?: { readonly allowedToolIds?: readonly unknown[] } | null;
        }[];
        readonly workGraph?: {
          readonly assist?: Readonly<
            Record<
              string,
              {
                readonly sourceBotId?: string;
                readonly sourceOfficeId?: string;
                readonly targetBotId?: string | null;
                readonly targetOfficeId?: string | null;
                readonly requiredCapability?: string;
                readonly scope?: { readonly allowedToolIds?: readonly unknown[] } | null;
              }
            >
          >;
        } | null;
      }
    | null
    | undefined,
  project?: Parameters<typeof isBuiltInTradingProject>[0],
  offices: readonly { readonly id: string; readonly workflowProfile?: unknown }[] = [],
  bots: readonly { readonly id: string; readonly officeId?: string; readonly tradingRole?: unknown }[] = [],
  invocations: readonly {
    readonly jobId?: string;
    readonly botId?: string;
    readonly expectedResultContract?: { readonly id?: string } | null;
  }[] = [],
): boolean {
  if (!job || typeof job !== 'object') return false;
  if (isBuiltInTradingProject(project)) return true;

  const snapBots = job.snapshot?.bots ?? {};
  const snapOffices = job.snapshot?.offices ?? {};

  const checkOfficeId = (officeId: string | null | undefined): boolean => {
    if (!officeId) return false;
    if (isBuiltInTradingOffice(snapOffices[officeId])) return true;
    const live = offices.find((o) => o.id === officeId);
    return isBuiltInTradingOffice(live);
  };

  const checkBotId = (botId: string | null | undefined): boolean => {
    if (!botId) return false;
    const snapBot = snapBots[botId];
    if (isBuiltInTradingBot(snapBot)) return true;
    if (snapBot?.officeId && checkOfficeId(snapBot.officeId)) return true;
    const live = bots.find((b) => b.id === botId);
    if (isBuiltInTradingBot(live)) return true;
    if (live?.officeId && checkOfficeId(live.officeId)) return true;
    return false;
  };

  if (checkOfficeId(job.targetOfficeId) || checkOfficeId(job.ownerOfficeId)) return true;
  if (checkBotId(job.targetBotId) || checkBotId(job.ownerBotId)) return true;
  if (Array.isArray(job.selectedWorkerIds) && job.selectedWorkerIds.some(checkBotId)) return true;
  if (Array.isArray(job.advisorIds) && job.advisorIds.some(checkBotId)) return true;

  if (Array.isArray(job.route) && job.route.length > 0) {
    for (const step of job.route) {
      if (checkBotId(step.botId) || checkOfficeId(step.officeId)) return true;
      if (Array.isArray(step.assistScope?.allowedToolIds) && step.assistScope.allowedToolIds.some(isReservedTradingToolId)) {
        return true;
      }
    }
  } else {
    if (Object.values(snapBots).some(isBuiltInTradingBot)) return true;
    if (Object.values(snapOffices).some(isBuiltInTradingOffice)) return true;
  }

  for (const rec of Object.values(job.workGraph?.assist ?? {})) {
    if (
      checkBotId(rec.sourceBotId) ||
      checkOfficeId(rec.sourceOfficeId) ||
      checkBotId(rec.targetBotId) ||
      checkOfficeId(rec.targetOfficeId) ||
      isReservedTradingToolId(rec.requiredCapability) ||
      (Array.isArray(rec.scope?.allowedToolIds) && rec.scope.allowedToolIds.some(isReservedTradingToolId))
    ) {
      return true;
    }
  }

  if (job.id) {
    for (const inv of invocations) {
      if (inv.jobId !== job.id) continue;
      if (checkBotId(inv.botId)) return true;
      if (typeof inv.expectedResultContract?.id === 'string' && inv.expectedResultContract.id.startsWith('trading.')) {
        return true;
      }
    }
  }

  return false;
}

export function isBuiltInTradingTaskRequest(
  request: {
    readonly targetMode?: string;
    readonly targetOfficeId?: string | null;
    readonly targetBotId?: string | null;
    readonly selectedWorkerIds?: readonly string[];
    readonly advisorIds?: readonly string[];
  },
  project: Parameters<typeof isBuiltInTradingProject>[0],
  offices: readonly { readonly id: string; readonly enabled?: boolean; readonly workflowProfile?: unknown }[],
  bots: readonly { readonly id: string; readonly officeId?: string; readonly enabled?: boolean; readonly tradingRole?: unknown }[],
): boolean {
  if (isBuiltInTradingProject(project)) return true;
  const checkOffice = (id: string | null | undefined) =>
    !!id && isBuiltInTradingOffice(offices.find((o) => o.id === id));
  const checkBot = (id: string | null | undefined) => {
    if (!id) return false;
    const b = bots.find((x) => x.id === id);
    return isBuiltInTradingBot(b) || checkOffice(b?.officeId);
  };
  if (checkOffice(request.targetOfficeId) || checkBot(request.targetBotId)) return true;
  if (Array.isArray(request.selectedWorkerIds) && request.selectedWorkerIds.some(checkBot)) return true;
  if (Array.isArray(request.advisorIds) && request.advisorIds.some(checkBot)) return true;
  return false;
}

export function isBuiltInTradingCapabilitySpec(
  spec:
    | {
        readonly id?: unknown;
        readonly toolId?: unknown;
        readonly officeId?: string;
        readonly seatRole?: string | null;
        readonly scope?: { readonly allowedToolIds?: readonly unknown[] } | null;
      }
    | null
    | undefined,
  offices: readonly { readonly id: string; readonly workflowProfile?: unknown }[] = [],
  bots: readonly { readonly id: string; readonly officeId?: string; readonly enabled?: boolean; readonly seatRole?: string | null; readonly tradingRole?: unknown }[] = [],
  snapshot?: {
    readonly offices?: Readonly<Record<string, { readonly workflowProfile?: unknown }>>;
    readonly bots?: Readonly<Record<string, { readonly officeId?: string; readonly enabled?: boolean; readonly seatRole?: string | null; readonly tradingRole?: unknown }>>;
  } | null,
): boolean {
  if (!spec || typeof spec !== 'object') return false;
  if (isReservedTradingToolId(spec.id) || isReservedTradingToolId(spec.toolId)) return true;
  if (Array.isArray(spec.scope?.allowedToolIds) && spec.scope.allowedToolIds.some(isReservedTradingToolId)) {
    return true;
  }
  if (spec.officeId) {
    const liveOffice = offices.find((o) => o.id === spec.officeId);
    const snapOffice = snapshot?.offices?.[spec.officeId];
    if (isBuiltInTradingOffice(liveOffice) || isBuiltInTradingOffice(snapOffice)) return true;
    const officeBots = [
      ...bots.filter((b) => b.officeId === spec.officeId && b.enabled !== false),
      ...Object.values(snapshot?.bots ?? {}).filter((b) => b.officeId === spec.officeId && b.enabled !== false),
    ].filter((b) => !spec.seatRole || b.seatRole === spec.seatRole);
    if (officeBots.length > 0 && officeBots.every(isBuiltInTradingBot)) return true;
  }
  return false;
}

const QUOTED_OR_GENERAL_FINANCE_RE =
  /^(?:explain|what\s+is|what\s+are|how\s+does|how\s+do|define|compare|history\s+of|tell\s+me\s+about\s+the\s+concept|here\s+is\s+a\s+(?:report|quote|document|text)|can\s+you\s+(?:read|summarize|translate)\s+(?:an?\s+)?(?:email|mail|file|document|article|quote)|اشرح|ما\s+هو|ما\s+هي|كيف\s+يعمل|هل\s+يمكنك\s+قراءة\s+بريد)\b/iu;

const BUILT_IN_TRADING_REPORT_EN_RE =
  /^(?:please\s+)?(?:show|read|get|summarize|open|fetch|check|give|display)\s+(?:me\s+)?(?:my\s+|the\s+)?(?:latest\s+|current\s+|last\s+)?(?:built[- ]in\s+)?(?:muxcode\s+|mux\s+|studio\s+)?trading(?:\s+studio)?\s+(?:report|summary|status|journal|runs?|session)[.!?]*$/iu;

const BUILT_IN_TRADING_REPORT_AR_RE =
  /^(?:من\s+فضلك\s+)?(?:اعرض|اقرأ|هات|لخص|عطني|أعطني|افتح)\s+(?:لي\s+)?(?:تقرير|ملخص|حالة)(?:\s+عن)?(?:\s+آخر)?(?:\s+عملية)?\s+(?:التداول|تداول|استوديو\s+التداول)(?:\s+المدمج)?[.!؟]*$/iu;

const BUILT_IN_TRADING_ACTION_EN_RE =
  /^(?:please\s+)?(?:(?:connect|disconnect|verify|check|open|show|start|run|resume|prepare|approve|confirm|cancel|arm|disarm|enable|disable|activate|trigger)\s+(?:my\s+|the\s+)?(?:built[- ]in\s+)?(?:muxcode\s+|mux\s+)?(?:(?:binance|kraken|coinbase|oanda|ibkr)\s+)?(?:trading(?:\s+(?:studio|account|wallet|wallets|connection|connections|live|session|order|orders|proposal|report|sandbox|policy|kill\s*switch))?|live\s+trading(?:\s+kill\s*switch|\s+gate|\s+order|\s+account)?|paper\s+trading|spot\s+testnet|(?:binance|kraken|coinbase|oanda|ibkr)(?:\s+trading)?\s+(?:testnet|live|account|wallet|gateway|sandbox|connection))|(?:use|call|invoke|run)\s+(?:trading_report_read|muxtrading|muxconnectors|muxlive|trading:[a-z]+|tradingconnectors:[a-z]+|tradinglive:[a-z]+))[.!?]*$/iu;

const BUILT_IN_TRADING_ACTION_AR_RE =
  /^(?:من\s+فضلك\s+)?(?:اربط|افصل|تحقق\s+من|اعرض|افتح|شغل|ابدأ|استأنف|جهز|اعتمد|وافق\s+على|ألغ|إلغاء|فعّل|تفعيل|عطّل|إيقاف)\s+(?:استوديو\s+التداول|تقرير\s+التداول|حساب\s+التداول|محفظة\s+التداول|محافظ\s+التداول|اتصال\s+التداول|التداول\s+الحي|التداول\s+المباشر|التداول\s+الورقي|صفقة\s+التداول|أمر\s+التداول|مفتاح\s+الإيقاف)[.!؟]*$/iu;

const BUILT_IN_TRADING_FOLLOWUP_RE =
  /^(?:please\s+)?(?:try\s+again|retry|again|status|report|why(?:\s+did\s+(?:you|it)\s+wait)?|why\s+no_trade|approve(?:\s+it)?|confirm(?:\s+it)?|arm(?:\s+it)?|run\s+it\s+again|check\s+again|حاول\s+مرة\s+أخرى|جرب\s+مرة\s+ثانية|أعد\s+المحاولة|التقرير|الحالة|ليش(?:\s+انتظرت)?|لماذا|اعتمدها|نفذها)[?؟.!]*$/iu;

export function isBuiltInTradingPersonalRequest(
  userText: string,
  followsTrading = false,
  priorUserTexts: readonly string[] = [],
): boolean {
  const trimmed = userText.trim();
  if (trimmed.length === 0 || trimmed.length > 300 || /[\r\n`]/.test(trimmed)) return false;
  if (/^["'«“>].*["'»”]$/u.test(trimmed)) return false;
  if (QUOTED_OR_GENERAL_FINANCE_RE.test(trimmed)) return false;

  if (
    BUILT_IN_TRADING_REPORT_EN_RE.test(trimmed) ||
    BUILT_IN_TRADING_REPORT_AR_RE.test(trimmed) ||
    BUILT_IN_TRADING_ACTION_EN_RE.test(trimmed) ||
    BUILT_IN_TRADING_ACTION_AR_RE.test(trimmed)
  ) {
    return true;
  }

  if (BUILT_IN_TRADING_FOLLOWUP_RE.test(trimmed)) {
    if (followsTrading) return true;
    for (let i = priorUserTexts.length - 1; i >= 0 && priorUserTexts.length - 1 - i < 6; i--) {
      const prev = priorUserTexts[i]!.trim();
      if (BUILT_IN_TRADING_FOLLOWUP_RE.test(prev)) continue;
      return isBuiltInTradingPersonalRequest(prev, false, []);
    }
  }

  return false;
}

export function builtInTradingPersonalRefusalText(userText: string): string {
  const arabic = /[\u0600-\u06ff]/u.test(userText);
  return arabic
    ? 'ميزة التداول المدمجة في MuxCode غير متاحة حالياً — قيد التطوير (Under Development). لم يتم قراءة أي تقرير تداول أو الوصول إلى الحسابات أو المحافظ أو تنفيذ أي إجراء تداول.'
    : 'Built-in Trading in MuxCode is unavailable — Under Development. No Trading report, account, wallet or execution action was performed.';
}
