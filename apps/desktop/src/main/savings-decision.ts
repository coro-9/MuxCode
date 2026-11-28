// Adaptive Savings V0 — provider-neutral pre-session Eco capability
// decision (Jev experimental integration).
//
// One bounded decision BEFORE session/start chooses which Phase-3 Eco
// capability subset a Muse session exposes. MuxCode depends only on the
// SavingsDecisionProvider interface below — never on Jev-specific code —
// with customer-owned Jev credentials supplied only by MAIN. The
// capability policy and provider subscriptions remain separate.
//
// Deterministic mapping (decision bundle -> canonical Phase-3 capability
// tokens; see eco-tool-subset.ts for the tokens themselves):
//   NONE        -> []                          (no Eco MCP server attached)
//   READ        -> [read]
//   EDIT        -> [read, write, patch]
//   EDIT_VERIFY -> [read, write, patch, test]
//   VERIFY      -> [read, test]
//   WINDOWS     -> [windows]
//   VSCODE      -> [vscode]
//   ALL         -> all six
//
// Conservative law (mirrors the Phase-3 policy it feeds): every
// uncertainty resolves to ALL6 — the same exposure ordinary sessions had
// before — never a narrower guess and never a blocked session. NONE is
// the only zero-tool outcome and is produced only by a valid
// high-confidence decision; the primary model keeps its ordinary non-Eco
// tools either way, so a bad decision cannot break the app.
//
// One call per session-open, before the primary session exists: the
// decision latency is paid once up front and no extra primary-model
// round is introduced.

import {
  ECO_CAPABILITIES,
  ECO_CAPABILITY_TOOL,
  type EcoCapability,
} from './eco-tool-subset.js';

export type SavingsBundle =
  | 'NONE'
  | 'READ'
  | 'EDIT'
  | 'EDIT_VERIFY'
  | 'VERIFY'
  | 'WINDOWS'
  | 'VSCODE'
  | 'ALL';

export const SAVINGS_BUNDLES: readonly SavingsBundle[] = [
  'NONE',
  'READ',
  'EDIT',
  'EDIT_VERIFY',
  'VERIFY',
  'WINDOWS',
  'VSCODE',
  'ALL',
];

export function isSavingsBundle(value: unknown): value is SavingsBundle {
  return (
    typeof value === 'string' &&
    (SAVINGS_BUNDLES as readonly string[]).includes(value)
  );
}

/**
 * Bundle -> Phase-3 capability subset (canonical token vocabulary; never
 * tool names or schemas — those stay owned by eco-tool-subset.ts /
 * eco-mcp-tools.ts). ALL maps to the full six-capability list, which the
 * downstream policy resolves to the ordinary ALL6 wire shape (no
 * allowlist env, identical to un-narrowed sessions).
 */
export const SAVINGS_BUNDLE_CAPABILITIES: Readonly<
  Record<SavingsBundle, readonly EcoCapability[]>
> = {
  NONE: [],
  READ: ['read'],
  EDIT: ['read', 'write', 'patch'],
  EDIT_VERIFY: ['read', 'write', 'patch', 'test'],
  VERIFY: ['read', 'test'],
  WINDOWS: ['windows'],
  VSCODE: ['vscode'],
  ALL: [...ECO_CAPABILITIES],
};

/**
 * Minimal structured state a decision provider may use. The user request
 * is the only free text — no history, secrets, file contents, or project
 * metadata are part of this contract.
 */
export interface SavingsDecisionInput {
  readonly userRequest: string;
  readonly projectAttached: boolean;
  readonly ecoAvailable: boolean;
}

export type SavingsFallbackReason =
  | 'no-initial-request'
  | 'missing-api-key'
  | 'malformed-api-key'
  | 'invalid-api-key'
  | 'payment-required'
  | 'cancelled'
  | 'credential-revoked'
  | 'vault-unavailable'
  | 'timeout'
  | 'http-error'
  | 'transport-error'
  | 'invalid-response'
  | 'low-confidence'
  | 'provider-error';

export interface SavingsDecisionResult {
  readonly bundle: SavingsBundle;
  readonly confidence: number | null;
  readonly probabilities?: Record<string, number>;
  readonly provider: string;
  readonly model: string | null;
  readonly latencyMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly fallbackUsed: boolean;
  readonly fallbackReason: string | null;
}

/**
 * Provider-neutral decision seam. Implementations choose ONE bundle for
 * a session-open; they never generate tool arguments, paths, code, or
 * prose. Errors surface as thrown SavingsDecisionError (or any error,
 * which the resolver maps to 'provider-error') — never by fabricating a
 * confident choice.
 */
export interface SavingsDecisionProvider {
  readonly id: string;
  decide(input: SavingsDecisionInput, signal?: AbortSignal): Promise<SavingsDecisionResult>;
}

/** Typed failure carrying the fallback reason the resolver should record. */
export class SavingsDecisionError extends Error {
  constructor(
    readonly reason: SavingsFallbackReason,
    message: string = reason,
  ) {
    super(message);
    this.name = 'SavingsDecisionError';
  }
}

/**
 * V0 conservative gate. TypeSafe confidence is a 0..1 statistic derived
 * from the answer's probability spread (docs.typesafe.ai/confidence): a
 * flat distribution over the eight bundles scores near 0, a clear winner
 * near 1. 0.70 keeps only clearly-decided routings; everything else
 * takes the ordinary ALL6 path. Configurable for qualification runs.
 */
export const JEV_MIN_CONFIDENCE = 0.7;

function fallbackResult(
  reason: SavingsFallbackReason,
  provider: string,
  seed?: Partial<SavingsDecisionResult>,
): SavingsDecisionResult {
  return {
    bundle: 'ALL',
    confidence: seed?.confidence ?? null,
    probabilities: seed?.probabilities,
    provider,
    model: seed?.model ?? null,
    latencyMs: seed?.latencyMs ?? null,
    inputTokens: seed?.inputTokens ?? null,
    outputTokens: seed?.outputTokens ?? null,
    fallbackUsed: true,
    fallbackReason: reason,
  };
}

export interface AdaptiveEcoGate {
  /** Canonical Eco product toggle. false => the decision layer is bypassed. */
  readonly ecoEnabled: boolean;
  /** Adaptive Savings product toggle. false => ordinary behavior. */
  readonly adaptiveEnabled: boolean;
  /**
   * Deterministic session-capability signal
   * (MUXCODE_ECO_SESSION_CAPABILITIES). When present it outranks adaptive
   * decisions so scripted probes stay reproducible.
   */
  readonly envSignal?: readonly string[];
  /** Decision provider, or null when unwired (e.g. missing API key). */
  readonly provider: SavingsDecisionProvider | null;
  /** Pre-session structured input. The initial user request drives V0. */
  readonly input?: { readonly initialRequest?: string };
  /** Confidence gate; default JEV_MIN_CONFIDENCE. */
  readonly minConfidence?: number;
  readonly signal?: AbortSignal;
}

export interface AdaptiveEcoResolution {
  /**
   * Capability tokens to hand to resolveEcoSessionPolicy as
   * explicitCapabilities, or undefined when the ordinary path runs
   * (Adaptive OFF / Eco OFF / deterministic env signal absent-or-present
   * pass-through).
   */
  readonly explicitCapabilities: readonly string[] | undefined;
  /** true => no Eco MCP server is attached for this session (NONE). */
  readonly suppressEcoServer: boolean;
  /** The recorded decision; null when the layer was bypassed entirely. */
  readonly decision: SavingsDecisionResult | null;
}

function resolutionFor(
  decision: SavingsDecisionResult,
): AdaptiveEcoResolution {
  const capabilities = SAVINGS_BUNDLE_CAPABILITIES[decision.bundle];
  return {
    explicitCapabilities: [...capabilities],
    suppressEcoServer: decision.bundle === 'NONE' && !decision.fallbackUsed,
    decision,
  };
}

/**
 * One bounded Adaptive Savings decision for a session-open. Total: every
 * gate shape yields a resolution; the provider is invoked at most once,
 * and only when Adaptive Savings is ON, Eco is ON, no deterministic env
 * signal is present, and a non-empty initial request exists.
 */
export async function resolveAdaptiveEcoCapabilities(
  gate: AdaptiveEcoGate,
): Promise<AdaptiveEcoResolution> {
  gate.signal?.throwIfAborted();
  if (!gate.ecoEnabled || !gate.adaptiveEnabled) {
    return {
      explicitCapabilities: gate.envSignal,
      suppressEcoServer: false,
      decision: null,
    };
  }
  if (gate.envSignal !== undefined) {
    return {
      explicitCapabilities: gate.envSignal,
      suppressEcoServer: false,
      decision: null,
    };
  }
  const providerId = gate.provider?.id ?? 'none';
  const request = (gate.input?.initialRequest ?? '').trim();
  if (request === '') {
    return resolutionFor(fallbackResult('no-initial-request', providerId));
  }
  if (gate.provider === null) {
    return resolutionFor(fallbackResult('missing-api-key', providerId));
  }
  let result: SavingsDecisionResult;
  try {
    result = await gate.provider.decide({
      userRequest: request,
      projectAttached: true,
      ecoAvailable: true,
    }, gate.signal);
    gate.signal?.throwIfAborted();
  } catch (error) {
    gate.signal?.throwIfAborted();
    if (error instanceof SavingsDecisionError && error.reason === 'cancelled') throw error;
    const reason: SavingsFallbackReason =
      error instanceof SavingsDecisionError ? error.reason : 'provider-error';
    return resolutionFor(fallbackResult(reason, providerId));
  }
  if (!isSavingsBundle(result.bundle)) {
    return resolutionFor(
      fallbackResult('invalid-response', providerId, result),
    );
  }
  if (result.fallbackUsed) {
    return resolutionFor({ ...result, bundle: 'ALL' });
  }
  const minConfidence = gate.minConfidence ?? JEV_MIN_CONFIDENCE;
  if (result.confidence === null || result.confidence < minConfidence) {
    return resolutionFor(fallbackResult('low-confidence', providerId, result));
  }
  return resolutionFor(result);
}

/** Canonical tool names a resolved capability set exposes (for telemetry). */
export function savingsToolNames(
  capabilities: readonly EcoCapability[],
): readonly string[] {
  return capabilities.map((c) => ECO_CAPABILITY_TOOL[c]);
}

/**
 * Minimum Adaptive Savings telemetry: one bounded JSON line on stderr
 * (the same channel the Eco exposure event uses). Carries decision
 * facts, capability/tool names, and a SHA-256 + byte count of the routed
 * request — never the prompt text, never credentials.
 */
export function emitAdaptiveSavingsDecision(record: {
  readonly adaptiveSavingsEnabled: boolean;
  readonly decision: SavingsDecisionResult | null;
  readonly resolvedCapabilities: readonly EcoCapability[];
  readonly promptSha256?: string;
  readonly promptBytes?: number;
}): void {
  try {
    const d = record.decision;
    process.stderr.write(
      JSON.stringify({
        event: 'adaptive_savings_decision',
        adaptiveSavingsEnabled: record.adaptiveSavingsEnabled,
        decisionProvider: d?.provider ?? null,
        decisionModel: d?.model ?? null,
        decisionBundle: d?.bundle ?? null,
        decisionConfidence: d?.confidence ?? null,
        decisionLatencyMs: d?.latencyMs ?? null,
        decisionInputTokens: d?.inputTokens ?? null,
        decisionOutputTokens: d?.outputTokens ?? null,
        fallbackUsed: d?.fallbackUsed ?? false,
        fallbackReason: d?.fallbackReason ?? null,
        resolvedCapabilities: [...record.resolvedCapabilities],
        exposedEcoToolNames: [...savingsToolNames(record.resolvedCapabilities)],
        ...(record.promptSha256 !== undefined
          ? { promptSha256: record.promptSha256 }
          : {}),
        ...(record.promptBytes !== undefined
          ? { promptBytes: record.promptBytes }
          : {}),
      }) + '\n',
    );
  } catch {
    /* Telemetry must never block session-open. */
  }
}
