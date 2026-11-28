// MuxBot capability catalog (contract §15/§17). One read model for the
// renderer: provider account/model options with an honest capability
// matrix, the local engine row, the coordinator (Jev) surface, and the
// authorized workspace list. Nothing here invents availability — states are
// 'declared-not-live-tested' unless a runtime proves otherwise.

import type { ProviderCoordinator } from '../providers/core.js';
import type { ProviderConnection, ProviderId } from '@muse-code-desktop/shared-contracts';
import type {
  MuxBotAuthFacts,
  MuxBotCapabilityState,
  MuxBotCatalog,
  MuxBotEngineOption,
  MuxBotUsageSource,
} from '../../muxbot/contracts.js';
import { coordinatorUsageNote } from './coordinator-port.js';

export interface CatalogDeps {
  readonly providers: ProviderCoordinator;
  readonly localStatus: () => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly coordinatorConfigured: boolean;
  readonly workspaces: () => Promise<readonly { readonly projectId: string; readonly label: string; readonly windowsPath: string }[]>;
}

function capability(state: 'supported' | 'unsupported' | 'unavailable'): MuxBotCapabilityState {
  return state === 'supported' ? 'declared-not-live-tested' : 'unavailable';
}

/**
 * Normalized public auth facts derived from the adapter's own connection
 * record. 'subscription' requires a connected runtime AND a proven signed-in
 * official account — no other path (API keys, imported auth) exists here.
 */
export interface MuxBotProviderFacts extends MuxBotAuthFacts {
  readonly providerId: string;
  readonly connectionId: string;
  readonly generation: number;
  readonly accessState: 'unknown' | 'available' | 'unavailable' | 'policy-blocked';
}

export function providerFactsFromConnection(providerId: string, c: ProviderConnection): MuxBotProviderFacts {
  const accessState = c.accessState ?? 'unknown';
  const signedIn =
    c.state === 'connected' && c.authentication === 'signed-in' &&
    typeof c.accountId === 'string' && c.accountId.length > 0;
  let provenance: MuxBotAuthFacts['provenance'];
  let reason: string | null = null;
  if (accessState === 'policy-blocked' || c.connectionIssue === 'policy-blocked') {
    provenance = 'membership-required';
    reason = 'Signed in, but this account has no access to the provider.';
  } else if (signedIn) {
    provenance = 'subscription';
  } else if (c.state === 'connected') {
    provenance = 'unproven';
    reason = 'The connection is live but the official account sign-in is not proven.';
  } else {
    provenance = 'sign-in-required';
    reason = c.requiresSignIn === true ? 'Sign in with the provider subscription first.'
      : c.state === 'attention' ? 'The connection needs attention.'
      : 'Not connected.';
  }
  return {
    providerId,
    connectionId: c.connectionId,
    generation: c.generation,
    accessState,
    provenance,
    accountId: c.accountId ?? null,
    accountLabel: c.accountLabel ?? null,
    plan: c.plan ?? null,
    reason,
  };
}

function usageSourceFor(c: ProviderConnection): MuxBotUsageSource {
  if (c.accessState === 'policy-blocked' || c.connectionIssue === 'policy-blocked') return 'membership-required';
  if (c.state === 'connected')
    return c.authentication === 'signed-in' ? 'subscription' : 'unavailable';
  if (c.requiresSignIn === true || c.state === 'disconnected' || c.state === 'attention' || c.state === 'error')
    return 'not-connected';
  return 'unavailable';
}

export async function buildCatalog(deps: CatalogDeps): Promise<MuxBotCatalog> {
  const providerOptions: MuxBotEngineOption[] = [];
  for (const { descriptor, connection } of deps.providers.list()) {
    const facts = providerFactsFromConnection(descriptor.id, connection);
    const connected = connection.state === 'connected' && facts.provenance === 'subscription';
    let models: MuxBotEngineOption['models'] = [];
    if (connected) {
      try {
        const list = await deps.providers.adapter(descriptor.id).models();
        models = list.map((m) => ({
          modelId: m.modelId,
          displayName: m.displayName,
          isDefault: m.isDefault,
          connectionId: m.connectionId,
          accountId: m.accountId ?? null,
          reasoning: m.reasoning,
        }));
      } catch {
        models = [];
      }
    }
    const caps = descriptor.capabilities;
    const usageSource = usageSourceFor(connection);
    providerOptions.push({
      engineKind: 'provider',
      providerId: descriptor.id,
      connectionId: connection.connectionId,
      accountId: connection.accountId ?? null,
      label: descriptor.name,
      runtimeLabel: descriptor.runtime,
      accountLabel: connection.accountLabel ?? null,
      connected: connection.state === 'connected',
      usageSource,
      unavailableReason:
        connected ? null :
        facts.reason ??
        (connection.requiresSignIn === true ? 'Sign-in required' :
        connection.state === 'attention' ? 'Connection needs attention' :
        'Not connected'),
      auth: facts,
      models,
      capabilities: {
        canChat: capability(connected ? 'supported' : 'unavailable'),
        canCancel: capability(caps.cancellation.state),
        canUseLocalFiles: capability(caps.files.state),
        canRunTests: capability(caps.commands.state === 'supported' || caps.files.state === 'supported' ? 'supported' : 'unavailable'),
        canEnforcePermissions: capability(caps.approvals.state),
        supportsOwnedSession: 'declared-not-live-tested',
        supportsResume: capability(caps.resume.state),
        runtimePlatform: process.platform,
      },
    });
  }

  let local: MuxBotEngineOption;
  try {
    const status = await deps.localStatus();
    local = {
      engineKind: 'local',
      providerId: null,
      connectionId: null,
      accountId: null,
      label: 'MU-1 (on-device)',
      runtimeLabel: 'MuxBoost local runtime',
      accountLabel: null,
      connected: status.ok,
      usageSource: status.ok ? 'on-device' : 'unavailable',
      unavailableReason: status.ok ? null : status.reason ?? 'Unavailable',
      auth: { provenance: 'local', accountId: null, accountLabel: null, plan: null, reason: null },
      models: status.ok
        ? [{ modelId: 'high', displayName: 'MU-1 High', isDefault: true, connectionId: 'local', accountId: null }]
        : [],
      capabilities: {
        canChat: status.ok ? 'declared-not-live-tested' : 'unavailable',
        canCancel: status.ok ? 'declared-not-live-tested' : 'unavailable',
        canUseLocalFiles: status.ok ? 'declared-not-live-tested' : 'unavailable',
        canRunTests: status.ok ? 'declared-not-live-tested' : 'unavailable',
        canEnforcePermissions: status.ok ? 'declared-not-live-tested' : 'unavailable',
        supportsOwnedSession: status.ok ? 'declared-not-live-tested' : 'unavailable',
        supportsResume: 'unavailable',
        runtimePlatform: process.platform,
      },
    };
  } catch (error) {
    local = {
      engineKind: 'local',
      providerId: null,
      connectionId: null,
      accountId: null,
      label: 'MU-1 (on-device)',
      runtimeLabel: 'MuxBoost local runtime',
      accountLabel: null,
      connected: false,
      usageSource: 'unavailable',
      unavailableReason: error instanceof Error ? error.message : 'Unavailable',
      auth: { provenance: 'local', accountId: null, accountLabel: null, plan: null, reason: null },
      models: [],
      capabilities: {
        canChat: 'unavailable',
        canCancel: 'unavailable',
        canUseLocalFiles: 'unavailable',
        canRunTests: 'unavailable',
        canEnforcePermissions: 'unavailable',
        supportsOwnedSession: 'unavailable',
        supportsResume: 'unavailable',
        runtimePlatform: process.platform,
      },
    };
  }

  return {
    fetchedAt: new Date().toISOString(),
    providers: providerOptions,
    local,
    jev: {
      configured: deps.coordinatorConfigured,
      usageSource: deps.coordinatorConfigured ? 'jev-service' : 'unavailable',
      note: coordinatorUsageNote(),
    },
    workspaces: await deps.workspaces(),
  };
}

/** Seat-aware engine gate used by the picker, the store and the runner. */
export function engineAllowedForSeat(
  option: Pick<MuxBotEngineOption, 'engineKind' | 'connected' | 'auth'>,
  seatRole: string,
): { ok: boolean; reason: string | null } {
  if (option.engineKind === 'coordinator')
    return seatRole === 'coordinator'
      ? { ok: true, reason: null }
      : { ok: false, reason: 'The decision service only fills Coordinator seats.' };
  // A Coordinator SEAT may run a provider/local engine — the seat decides
  // only bounded closed choices, never prose (Pass-04 §11).
  if (option.engineKind === 'provider') {
    if (option.auth.provenance !== 'subscription')
      return { ok: false, reason: option.auth.reason ?? 'This provider is not signed in.' };
    if (!option.connected) return { ok: false, reason: 'This engine is not connected.' };
    return { ok: true, reason: null };
  }
  if (!option.connected)
    return { ok: false, reason: 'This engine is not connected.' };
  return { ok: true, reason: null };
}

/** Stable fingerprint so the catalog event fires only on real changes. */
export function catalogFingerprint(catalog: MuxBotCatalog): string {
  const providers = catalog.providers.map((p) =>
    [p.providerId, p.connectionId, p.accountId, p.connected, p.usageSource, p.auth.provenance, JSON.stringify(p.models)].join(':'),
  );
  return JSON.stringify({
    providers,
    local: [catalog.local.connected, catalog.local.usageSource],
    jev: catalog.jev.configured,
    workspaces: catalog.workspaces.map((w) => w.projectId),
  });
}

export type { ProviderId };
