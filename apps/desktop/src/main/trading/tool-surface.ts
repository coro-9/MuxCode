// Provider-specific Trading tool-surface compiler (Part C/F).
//
// compileTradingToolSurface lowers a compiled role policy onto ONLY the
// fields the provider's real schema supports:
//
//   Muse 1.3.x  -> session/start `config.mcpServers` (live-schema
//                  SessionMcpServerConfig; the same field openSessionWithMcp
//                  already uses). The stdio child reads a policy file and
//                  proxies tools/call to the gateway loopback with a
//                  surface token. Native web/fetch stays provider-owned and
//                  approval-gated — not configurable, never claimed as a
//                  tool-surface control.
//   Codex 0.158.0 -> thread/start.dynamicTools (official experimental
//                  surface the bundled app server already answers with
//                  item/tool/call requests) + thread/turn approvalPolicy
//                  'on-request' + workspaceWrite sandbox, networkAccess
//                  false — the exact wire fields codex.ts already emits.
//   other       -> null (fail closed; isolation cannot be represented).
//
// Unknown or unsupported config keys are never emitted — an ignored key is
// not an authority boundary.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { ProviderId } from '@muse-code-desktop/shared-contracts';
import { TRADING_TOOL_SPEC_BY_NAME, tradingToolInputSchema, type TradingToolId } from './tool-specs.js';
import { MUX_CAPABILITY_TOOL_IDS, type TradingOpenedSurface, type TradingSurfaceScope, type TradingToolGateway, type TradingToolResult } from './tool-gateway.js';
import { compileHelperPolicy } from '../muxbot/assistance-policy.js';
import { compileAssistanceScope } from '../muxbot/capability.js';
import { CAPABILITY_LIST_DESCRIPTION, CAPABILITY_REQUEST_DESCRIPTION, CAPABILITY_TOOL_INPUT_SCHEMAS } from '../muxbot/native-input.js';

// ── Provider-neutral compiled surface ────────────────────────────────────

/** Structural mirror of the live-schema SessionMcpServerConfig (stdio +
 * streamableHttp only — exactly what the Muse host validates). */
export interface TradingMcpServerSpec {
  readonly transport: 'stdio' | 'streamableHttp';
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
  readonly framing?: 'auto' | 'contentLength' | 'lineDelimitedJson';
  readonly mode?: 'required' | 'optional';
  readonly url?: string;
}

/** Codex FunctionDynamicToolSpec (thread/start.dynamicTools row). */
export interface TradingDynamicToolSpec {
  readonly type: 'function';
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/** In-process dynamic surface — structurally identical to CodexEcoSurface
 * so the Codex adapter dispatches item/tool/call + cleanup unchanged. */
export interface TradingCodexDynamicSurface {
  readonly tools: readonly TradingDynamicToolSpec[];
  handle(tool: string, args: unknown, call: { signal: AbortSignal; live: () => boolean; hostSessionId?: string }): Promise<{ success: boolean; text: string }>;
  onCard(fn: (card: { key: string; title: string; detail: string }) => void): () => void;
  decide(key: string, choice: 'approve' | 'deny'): boolean;
  setApprovalMode(mode: 'ask' | 'auto' | 'full' | 'readonly'): void;
  dispose(): void;
}

export type CompiledTradingToolSurface =
  | { readonly kind: 'muse-mcp'; readonly mcpServers: Record<string, TradingMcpServerSpec>; readonly nativeToolset: readonly string[]; readonly policyHash: string; readonly policyFile: string }
  | { readonly kind: 'codex-dynamic'; readonly surface: TradingCodexDynamicSurface; readonly config?: { readonly web_search?: 'disabled' }; readonly threadPolicy?: { readonly sandbox: 'read-only'; readonly approvalPolicy: 'never' }; readonly policyHash: string }
  | { readonly kind: 'unsupported'; readonly providerKind: string; readonly reason: string };

export interface CompileSurfaceInput {
  readonly providerKind: ProviderId | string;
  readonly model: string | null;
  readonly scope: TradingSurfaceScope;
  readonly opened: TradingOpenedSurface;
  readonly gateway: TradingToolGateway;
  /** Absolute path of the bundled trading MCP child script (Muse lane). */
  readonly serverScript?: string;
  /** Absolute workspace root the provider session is rooted at. */
  readonly workspaceRoot: string;
}

const SERIALIZABLE_SCHEMA = (spec: { schema: Record<string, z.ZodTypeAny> }) => z.toJSONSchema(tradingToolInputSchema(spec));

function dynamicSpec(tool: TradingToolId): TradingDynamicToolSpec {
  const s = TRADING_TOOL_SPEC_BY_NAME.get(tool)!;
  return { type: 'function', name: s.name, description: s.description, inputSchema: SERIALIZABLE_SCHEMA(s) };
}

/** The worker-facing Mux capability primitives — advertised on every surface
 * when the gateway's capability lane is bound. Structured input only. */
const MUX_TOOL_SPECS: readonly TradingDynamicToolSpec[] = [
  {
    type: 'function', name: 'mux_list_capabilities',
    description: CAPABILITY_LIST_DESCRIPTION,
    inputSchema: z.toJSONSchema(CAPABILITY_TOOL_INPUT_SCHEMAS.mux_list_capabilities),
  },
  {
    type: 'function', name: 'mux_request_capability',
    description: CAPABILITY_REQUEST_DESCRIPTION,
    inputSchema: z.toJSONSchema(CAPABILITY_TOOL_INPUT_SCHEMAS.mux_request_capability),
  },
];

/** Policy file the MCP child reads (MUXCODE_TRADING_POLICY_FILE). Plain
 * JSON, atomic write, owner-scope temp dir, zero secrets — token travels
 * only in env, never in this file. */
function writePolicyFile(opened: TradingOpenedSurface, muxTools: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'muxcode-trading-'));
  const file = join(dir, 'policy.json');
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      policyHash: opened.policy.policyHash,
      invocationId: opened.policy.scope.invocationId,
      jobId: opened.policy.scope.jobId,
      allowedToolIds: [...opened.policy.allowedToolIds],
      muxToolIds: muxTools ? [...MUX_CAPABILITY_TOOL_IDS] : [],
      expiresAt: null,
    }),
    { encoding: 'utf8', mode: 0o600 },
  );
  return file;
}

/** The provider-NATIVE tool catalog each Trading role may see on a Muse
 * host. Compiled into the restricted host's `settings.run.toolset` — the
 * host registers exactly these native tools for the session (not merely
 * approval-gates them). MCP tools attach separately via mcpServers.
 *
 *   research: `web_search` only — public web research is the role's single
 *     permitted native surface; packet reads ride the role-scoped MCP lane.
 *   everyone else on a Muse seat: none — packet/quant/risk reads are all
 *     MCP-bounded; the empty list keeps the catalog honest for any future
 *     Muse-bound role until its native law is written. */
export const MUSE_ROLE_NATIVE_TOOLSET: Readonly<Record<string, readonly string[]>> = {
  research: ['web_search'],
};

/** Lower the compiled policy onto the provider's real schema. Returns
 * 'unsupported' instead of throwing so callers can fail closed honestly. */
export async function compileTradingToolSurface(input: CompileSurfaceInput): Promise<CompiledTradingToolSurface> {
  const { providerKind, opened, gateway, scope } = input;
  const helperPolicy = scope.assistScope != null ? compileHelperPolicy(providerKind,
    { ...compileAssistanceScope(undefined, { parentWorkPackageId: null }), ...scope.assistScope }, opened.policy.allowedToolIds, MUSE_ROLE_NATIVE_TOOLSET[scope.role] ?? []) : null;
  if (scope.assistScope != null && helperPolicy === null)
    return { kind: 'unsupported', providerKind, reason: 'ASSISTANCE_NATIVE_ISOLATION_UNSUPPORTED' };
  if (providerKind === 'muse') {
    if (input.serverScript === undefined) return { kind: 'unsupported', providerKind, reason: 'TRADING_MCP_SCRIPT_MISSING' };
    const gatewayUrl = await gateway.ensureLoopback().catch(() => null);
    if (gatewayUrl === null) return { kind: 'unsupported', providerKind: 'muse', reason: 'TRADING_LOOPBACK_UNAVAILABLE' };
    const policyFile = writePolicyFile(opened, gateway.capabilityBound);
    return {
      kind: 'muse-mcp',
      policyHash: opened.policy.policyHash,
      policyFile,
      nativeToolset: helperPolicy?.nativeTools ?? MUSE_ROLE_NATIVE_TOOLSET[scope.role] ?? [],
      mcpServers: {
        'muxcode-trading': {
          transport: 'stdio',
          command: process.execPath,
          args: [input.serverScript],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            MUXCODE_TRADING_POLICY_FILE: policyFile,
            MUXCODE_TRADING_SESSION_TOKEN: opened.sessionToken,
            MUXCODE_TRADING_GATEWAY_URL: gatewayUrl,
          },
          mode: 'required',
        },
      },
    };
  }
  if (providerKind === 'codex') {
    const invocationId = scope.invocationId;
    const tools = [...opened.policy.allowedToolIds.map(dynamicSpec), ...(gateway.capabilityBound ? MUX_TOOL_SPECS : [])];
    if (tools.length === 0) return { kind: 'unsupported', providerKind, reason: 'TRADING_EMPTY_SURFACE' };
    const surface: TradingCodexDynamicSurface = {
      tools,
      handle: async (tool, args, call): Promise<{ success: boolean; text: string }> => {
        const result: TradingToolResult = await gateway.call(invocationId, tool, args, {
          signal: call.signal,
          live: () => call.live() && gateway.surfaceOpen(invocationId),
        });
        const text = result.content.map((c) => c.text).join('\n').slice(0, 60_000);
        return { success: result.isError !== true, text };
      },
      onCard: () => () => {},
      decide: () => false,
      setApprovalMode: () => {},
      dispose: () => { void gateway.closeSurface(invocationId, 'codex-surface-disposed'); },
    };
    // NATIVE-CAPABILITY LAW: dynamicTools is the FUNCTION surface only — it
    // does not govern Codex's provider-native capabilities (Responses-API
    // web_search_call arrived on Luna Quant's cancelled run as an unscoped
    // native item). The official thread/start `config` field carries
    // WebSearchMode; 'disabled' removes native web search from the session
    // entirely. No trading role's policy ever grants a provider-native
    // search/browser lane on Codex (research's native search is Muse-only),
    // so every codex-dynamic trading surface disables it.
    // NATIVE-EXECUTION CONTAINMENT (R5): Codex 0.158 has no supported key
    // that removes the built-in shell/terminal tool from the model-visible
    // set (ToolsV2 carries only web_search; omit_tools_from governs app
    // connectors, not built-ins). The strongest real controls are the
    // first-class thread/turn fields: sandbox:'read-only' bounds residual
    // commands to a sandboxed read-only lane with no network, and
    // approvalPolicy:'never' makes every escalation auto-deny inside the
    // runtime — a requestApproval RPC can never mint a human approval on a
    // restricted Trading seat. The runner's subject/activity gates remain
    // the fail-closed defense for anything that still arrives.
    return {
      kind: 'codex-dynamic',
      surface,
      config: { web_search: 'disabled' },
      threadPolicy: { sandbox: 'read-only', approvalPolicy: 'never' },
      policyHash: opened.policy.policyHash,
    };
  }
  return { kind: 'unsupported', providerKind: String(providerKind), reason: 'TRADING_PROVIDER_SURFACE_UNSUPPORTED' };
}
