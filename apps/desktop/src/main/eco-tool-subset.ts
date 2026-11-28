// Session-open deterministic Eco capability policy (Phase 3, beta.13.18).
//
// One closed-vocabulary, total, provider-neutral function decides which of
// the six canonical Eco capabilities a session exposes at session/start.
// Selection is product-side and deterministic: no model inference, no
// free-text parsing, no router tool, no per-turn reselection. Uncertainty
// always resolves to the full six-capability set (ALL6); a capability is
// never silently removed when its need cannot be ruled out.
//
// The policy never grants authority: it only chooses which already-bounded
// capability schemas the Eco MCP server advertises. Tool declarations stay
// canonical in eco-mcp-tools.ts — this module names capabilities and maps
// them to those declaration names, never duplicating or rewriting a schema.
//
// Signals are structured session-open state only (closed vocabulary):
//   - ecoEnabled        the canonical Eco product toggle (OFF => zero tools)
//   - projectPresent    a project root is bound (required by every Eco op)
//   - explicitCapabilities  optional explicit allowlist supplied by
//                       structured product state (closed capability tokens).
//                       v1 source: the MUXCODE_ECO_SESSION_CAPABILITIES env
//                       channel used by deterministic probes/test runs.
//                       Absent/invalid/empty => ALL6 fallback, never a guess.
//
// Ordinary sessions today carry no narrowing signal, so they resolve to
// ALL6 exactly as before. The same resolution feeds the wire allowlist
// (MUXCODE_ECO_TOOL_ALLOWLIST) consumed by the Eco MCP server child.

import type { EcoMcpToolName } from './eco-mcp-tools.js';

export type EcoCapability = 'read' | 'write' | 'patch' | 'test' | 'windows' | 'vscode';

export const ECO_CAPABILITIES = ['read', 'write', 'patch', 'test', 'windows', 'vscode'] as const;

/** Capability vocabulary -> canonical MCP tool declaration name. */
export const ECO_CAPABILITY_TOOL: Readonly<Record<EcoCapability, EcoMcpToolName>> = {
  read: 'eco_read_file',
  write: 'eco_write_file',
  patch: 'eco_patch_file',
  test: 'eco_run_test',
  windows: 'eco_windows_os_info',
  vscode: 'eco_vscode_open',
};

/** Every canonical Eco tool name, in canonical declaration order. */
export const ECO_ALL_TOOL_NAMES: readonly EcoMcpToolName[] = ECO_CAPABILITIES.map(
  (c) => ECO_CAPABILITY_TOOL[c],
);

/**
 * Structured session-open signals. All fields are closed-vocabulary product
 * state; free text is never an input to this policy.
 */
export interface EcoSessionCapabilityContext {
  /** Canonical Eco product toggle. false => Eco OFF (zero tools, no server). */
  readonly ecoEnabled: boolean;
  /** A project root is bound to the session (every Eco op is root-bounded). */
  readonly projectPresent: boolean;
  /**
   * Optional explicit capability allowlist from structured product state.
   * undefined => no narrowing signal. A present list narrows only when every
   * token is a known capability and at least one remains; otherwise ALL6.
   */
  readonly explicitCapabilities?: readonly string[];
}

export type EcoSessionFallbackReason = 'no-structured-signal' | 'invalid-allowlist' | 'project-absent';

export interface EcoSessionPolicyDecision {
  readonly policy: 'eco-session-capabilities';
  readonly policyVersion: 1;
  /** false => Eco OFF for this session: zero tools, no server binding. */
  readonly ecoEnabled: boolean;
  /** Resolved capabilities ([] when OFF). */
  readonly capabilities: readonly EcoCapability[];
  /** Canonical tool names to expose, in declaration order ([] when OFF). */
  readonly toolNames: readonly EcoMcpToolName[];
  /** true when the resolved set is a strict subset of all six. */
  readonly narrowed: boolean;
  /** true when ALL6 was used because no safe narrower set could be resolved. */
  readonly fallbackUsed: boolean;
  readonly fallbackReason?: EcoSessionFallbackReason;
}

function isEcoCapability(token: string): token is EcoCapability {
  return (ECO_CAPABILITIES as readonly string[]).includes(token);
}

/**
 * Resolve the session-open Eco capability set. Total function: every input
 * shape yields a decision; unknown, ambiguous, missing, or malformed signals
 * fall back to ALL6 — never a narrower guess, never a zero-tool ON.
 */
export function resolveEcoSessionPolicy(ctx: EcoSessionCapabilityContext): EcoSessionPolicyDecision {
  const base = {
    policy: 'eco-session-capabilities' as const,
    policyVersion: 1 as const,
    ecoEnabled: ctx.ecoEnabled,
  };
  const all = (fallbackUsed: boolean, fallbackReason?: EcoSessionFallbackReason): EcoSessionPolicyDecision => ({
    ...base,
    capabilities: [...ECO_CAPABILITIES],
    toolNames: [...ECO_ALL_TOOL_NAMES],
    narrowed: false,
    fallbackUsed,
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  });
  if (!ctx.ecoEnabled) {
    return { ...base, capabilities: [], toolNames: [], narrowed: false, fallbackUsed: false };
  }
  if (!ctx.projectPresent) return all(true, 'project-absent');
  if (ctx.explicitCapabilities === undefined) return all(true, 'no-structured-signal');
  const tokens = ctx.explicitCapabilities.map((t) => t.trim()).filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens.some((t) => !isEcoCapability(t))) return all(true, 'invalid-allowlist');
  const capabilities = ECO_CAPABILITIES.filter((c) => tokens.includes(c));
  return {
    ...base,
    capabilities,
    toolNames: capabilities.map((c) => ECO_CAPABILITY_TOOL[c]),
    narrowed: capabilities.length < ECO_CAPABILITIES.length,
    fallbackUsed: false,
  };
}

/** Conceptual API: the resolved capability list (ALL6 on any uncertainty). */
export function resolveEcoSessionCapabilities(
  ctx: EcoSessionCapabilityContext,
): readonly EcoCapability[] {
  return resolveEcoSessionPolicy(ctx).capabilities;
}

/**
 * v1 structured-signal channel: comma-separated capability tokens on the
 * product environment (e.g. MUXCODE_ECO_SESSION_CAPABILITIES=write,test for
 * deterministic probe/test scenarios). undefined only when the variable is
 * absent; a present-but-empty/garbage value stays present so the policy can
 * mark it invalid rather than treating it as "no signal".
 */
export const ECO_SESSION_CAPABILITIES_ENV = 'MUXCODE_ECO_SESSION_CAPABILITIES';
export function ecoSessionCapabilitiesFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | undefined {
  const raw = env[ECO_SESSION_CAPABILITIES_ENV];
  if (raw === undefined) return undefined;
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export const ECO_TOOL_ALLOWLIST_ENV = 'MUXCODE_ECO_TOOL_ALLOWLIST';

export interface EcoToolAllowlistResolution {
  /** Tool names the server registers (canonical order; full set when inactive). */
  readonly names: readonly EcoMcpToolName[];
  /** true when a real env allowlist is in force. */
  readonly active: boolean;
  /** Present tokens that named no canonical tool — fail-closed absent. */
  readonly ignored: readonly string[];
  readonly source: 'env' | 'default';
}

/**
 * Child-side allowlist resolution for MUXCODE_ECO_TOOL_ALLOWLIST. Absent or
 * blank env, or an env whose tokens name zero canonical tools, resolves to
 * the full set — a zero-tool ON server is indistinguishable from a broken
 * one and is forbidden. Unknown tokens are dropped (fail-closed absent)
 * while every valid token registers; ordering follows the canonical list.
 */
export function resolveEcoToolAllowlist(
  raw: string | undefined,
  knownNames: readonly EcoMcpToolName[],
): EcoToolAllowlistResolution {
  const fallback = (ignored: readonly string[]): EcoToolAllowlistResolution => ({
    names: [...knownNames],
    active: false,
    ignored,
    source: 'default',
  });
  if (raw === undefined || raw.trim() === '') return fallback([]);
  const tokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const valid = knownNames.filter((n) => tokens.includes(n));
  const ignored = tokens.filter((t) => !(knownNames as readonly string[]).includes(t));
  if (valid.length === 0) return fallback(ignored);
  return { names: valid, active: true, ignored, source: 'env' };
}

/**
 * Minimum session-open telemetry: one bounded JSON line on stderr (the same
 * channel the Eco MCP server uses for its own lifecycle events). Carries no
 * prompts, paths, account data, or secrets — only the resolved exposure
 * decision. Telemetry never blocks session-open.
 */
export function emitEcoSessionToolExposure(
  decision: EcoSessionPolicyDecision,
  exposedToolNames: readonly string[],
): void {
  try {
    process.stderr.write(
      JSON.stringify({
        event: 'eco_session_tool_exposure',
        ecoEnabled: decision.ecoEnabled,
        policy: decision.policy,
        policyVersion: decision.policyVersion,
        capabilities: [...decision.capabilities],
        exposedToolNames: [...exposedToolNames],
        narrowed: decision.narrowed,
        fallbackUsed: decision.fallbackUsed,
        ...(decision.fallbackReason !== undefined ? { fallbackReason: decision.fallbackReason } : {}),
      }) + '\n',
    );
  } catch {
    /* Telemetry must never block session-open. */
  }
}
