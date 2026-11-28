import { createHash } from 'node:crypto';
import type { MuxBotAssistanceRecord, MuxBotAssistanceScope } from '../../muxbot/contracts.js';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';
import type { ProviderToolSurface } from '../providers/core.js';
import { minimizeContext, sanitizeAssistanceText, stableKey } from './capability.js';
import { promptJson } from './prompt-data.js';

/** Muse's restricted catalog and the local projectless text lane can close
 * native authority. Codex's read-only sandbox still exposes shell. */
export interface ProviderCapabilityPolicy {
  readonly version: 1;
  readonly scope: MuxBotAssistanceScope;
  readonly provider: string;
  readonly nativeTools: readonly string[];
  readonly tools: readonly string[];
  readonly filesystem: 'DENY_ALL';
  readonly connectors: 'DENY_ALL';
  readonly actions: 'DENY_ALL';
  readonly policyHash: string;
}
export function compileHelperPolicy(provider: string, scope: MuxBotAssistanceScope, roleTools: readonly string[] = [], roleNativeTools: readonly string[] = [], workspaceNetworkRestricted = false): ProviderCapabilityPolicy | null {
  if (provider !== 'muse' && provider !== 'local') return null;
  // The restricted Muse catalog can represent an exact public search tool,
  // but not a host allowlist within it. Never silently widen that authority.
  if (provider === 'muse' && roleNativeTools.includes('web_search') && scope.allowNativeTools.includes('web_search') &&
      (scope.allowedNetworkHosts.length > 0 || workspaceNetworkRestricted)) return null;
  const policy = { version: 1 as const, provider, scope,
    nativeTools: provider === 'muse' ? roleNativeTools.filter(t => t === 'web_search' && scope.allowNativeTools.includes(t)) : [],
    tools: roleTools.filter(t => scope.allowedToolIds.includes(t)),
    filesystem: 'DENY_ALL' as const, connectors: 'DENY_ALL' as const, actions: 'DENY_ALL' as const };
  return { ...policy, policyHash: createHash('sha256').update(stableKey(policy)).digest('hex') };
}
export function emptyHelperSurface(policy: ProviderCapabilityPolicy): ProviderToolSurface {
  return { kind: 'muse-mcp', nativeToolset: policy.nativeTools, mcpServers: {}, policyHash: policy.policyHash };
}
export interface AssistanceInvocationContext {
  readonly kind: 'bounded-assistance';
  readonly parentWorkPackageId: string | null;
  readonly capability: string;
  readonly question: string;
  readonly facts: unknown;
  readonly scope: MuxBotAssistanceScope;
  readonly resultSchema: { readonly type: 'bounded-evidence'; readonly maxBytes: number };
}
/** Never assemble the ordinary objective/history prompt for a helper. */
export function assistanceContext(record: MuxBotAssistanceRecord, scope: MuxBotAssistanceScope): string {
  const context: AssistanceInvocationContext = {
    kind: 'bounded-assistance', parentWorkPackageId: record.parentWorkPackageId,
    capability: sanitizeAssistanceText(record.requiredCapability).slice(0, 128),
    question: sanitizeAssistanceText(record.question).slice(0, MUXBOT_LIMITS.capabilityQuestion),
    facts: minimizeContext(record.context), scope,
    resultSchema: { type: 'bounded-evidence', maxBytes: Math.min(scope.maxResultBytes, MUXBOT_LIMITS.resultSummary) },
  };
  return '[bounded assistance request — classified fields only]\n' +
    'Return only the requested evidence. Do not execute, approve, access secrets, or close the parent package.\n' +
    promptJson(minimizeContext(context, { remaining: 6500 }));
}
