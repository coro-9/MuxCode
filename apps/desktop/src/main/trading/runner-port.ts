// Runner-side port for Trading role tool isolation.
//
// The runner stays provider- and venue-agnostic: it asks this port for the
// compiled surface bound to one invocation, attaches it to InvokeRequest,
// and closes it when the step settles. The port composes the gateway
// (authority) with the provider compiler (wire shape). A seat that cannot
// be isolated fails the step closed — never a silent plain session.

import type { ProviderToolSurface } from '../providers/core.js';
import type { CompiledTradingToolSurface } from './tool-surface.js';
import { compileTradingToolSurface } from './tool-surface.js';
import { stableKey } from '../muxbot/capability.js';
import type { TradingSurfaceScope, TradingToolGateway } from './tool-gateway.js';

export interface TradingRunnerSurfaceRequest {
  readonly scope: TradingSurfaceScope;
  readonly providerKind: string;
  readonly model: string | null;
  readonly workspaceRoot: string;
}

/** Bounded host facts for one trading-role prompt: which packet, which role,
 * which phase. The service answers with the role's allowed policy subset —
 * never credentials — or null when no Trading session binds the job. */
export interface TradingRunnerContextRequest {
  readonly projectId: string;
  readonly jobId: string;
  readonly role: string;
  readonly seatRole: string;
  readonly workPackageId: string | null;
  readonly phase: string;
  readonly stage?: string;
}

export interface TradingRunnerToolsPort {
  /**
   * Compile the provider surface for this invocation. A pre-opened surface
   * (service-issued post-approval/journal bindings) is reused after a scope
   * match check — a mismatch is a forged request and fails closed.
   */
  compile(request: TradingRunnerSurfaceRequest): Promise<ProviderToolSurface | null>;
  /** Optional prompt context: absent = prompts carry no host policy block. */
  context?(request: TradingRunnerContextRequest): Promise<string | null>;
  completed?(projectId: string, jobId: string): Promise<void>;
  close(invocationId: string, reason: string): Promise<void>;
  revokeForJob(jobId: string, reason: string): Promise<void>;
}

export function createTradingRunnerToolsPort(deps: {
  readonly gateway: TradingToolGateway;
  readonly serverScript?: () => string | undefined;
  readonly context?: (request: TradingRunnerContextRequest) => Promise<string | null>;
  readonly completed?: (projectId: string, jobId: string) => Promise<void>;
}): TradingRunnerToolsPort {
  return {
    ...(deps.context !== undefined ? { context: deps.context } : {}),
    ...(deps.completed !== undefined ? { completed: deps.completed } : {}),
    compile: async (request) => {
      const opened = deps.gateway.surfaceFor(request.scope.invocationId);
      if (opened !== null) {
        // Scope agreement: the pre-opened surface must describe THIS
        // invocation context — otherwise the caller forged an identity.
        const s = opened.policy.scope;
        if (
          stableKey(opened.assistScope ?? null) !== stableKey(request.scope.assistScope ?? null) ||
          s.jobId !== request.scope.jobId ||
          s.projectId !== request.scope.projectId ||
          s.officeId !== request.scope.officeId ||
          s.seatRole !== request.scope.seatRole ||
          s.role !== request.scope.role ||
          s.workPackageId !== request.scope.workPackageId ||
          s.phase !== request.scope.phase ||
          s.environment !== request.scope.environment ||
          s.approval.approvalId !== request.scope.approvalId
        ) return null;
      }
      const bound = opened ?? deps.gateway.openSurface(request.scope);
      const compiled: CompiledTradingToolSurface = await compileTradingToolSurface({
        providerKind: request.providerKind,
        model: request.model,
        scope: request.scope,
        opened: bound,
        gateway: deps.gateway,
        serverScript: deps.serverScript?.(),
        workspaceRoot: request.workspaceRoot,
      });
      if (compiled.kind === 'muse-mcp') return { kind: 'muse-mcp', mcpServers: compiled.mcpServers, nativeToolset: compiled.nativeToolset, policyHash: compiled.policyHash };
      if (compiled.kind === 'codex-dynamic') return { kind: 'codex-dynamic', surface: compiled.surface, ...(compiled.config !== undefined ? { config: compiled.config } : {}), ...(compiled.threadPolicy !== undefined ? { threadPolicy: compiled.threadPolicy } : {}), policyHash: compiled.policyHash };
      await deps.gateway.closeSurface(request.scope.invocationId, 'isolation-unavailable');
      return null;
    },
    close: (invocationId, reason) => deps.gateway.closeSurface(invocationId, reason),
    revokeForJob: (jobId, reason) => deps.gateway.revokeForJob(jobId, reason),
  };
}
