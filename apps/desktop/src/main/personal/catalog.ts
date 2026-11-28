// Personal MuxBot engine catalog (contract §2–§5). ONE read model for the
// create/manage flow: the MU-1 local row plus exactly the subscription
// providers the surface supports (OpenAI=codex, Muse, Grok). Kimi/K3 is
// deferred and never listed; Jev is internal Studio coordination and never
// appears here; Copilot stays a normal-chat provider. Every row is a live
// view over the authoritative registries — nothing is copied or cached
// beyond the fetch.

import type { ProviderCoordinator } from '../providers/core.js';
import type { ProviderConnection } from '@muse-code-desktop/shared-contracts';
import {
  PERSONAL_PROVIDER_IDS,
  PERSONAL_PROVIDER_LABEL,
  type PersonalCatalog,
  type PersonalConnectorRow,
  type PersonalEngineOption,
  type PersonalProviderId,
} from '../../personal/contracts.js';
import { providerFactsFromConnection } from '../muxbot/catalog.js';
import type { PersonalProviderFacts } from './store.js';

export interface PersonalCatalogDeps {
  readonly providers: ProviderCoordinator;
  readonly localStatus: () => Promise<{ readonly ok: boolean; readonly reason: string | null }>;
  readonly workspaces: () => Promise<readonly { readonly projectId: string; readonly label: string }[]>;
  /** Live connector read model over the canonical plugin store. */
  readonly connectors: () => Promise<readonly PersonalConnectorRow[]> | readonly PersonalConnectorRow[];
}

/** Live facts for binding a provider engine — subscription or fail. */
export async function personalProviderFacts(
  providers: ProviderCoordinator,
  providerId: PersonalProviderId,
): Promise<PersonalProviderFacts | null> {
  const entry = providers.list().find((x) => x.descriptor.id === providerId);
  if (!entry) return null;
  const facts = providerFactsFromConnection(providerId, entry.connection);
  let models: PersonalProviderFacts['models'] = [];
  if (facts.provenance === 'subscription') {
    try {
      models = (await providers.adapter(providerId).models()).map((m) => ({
        modelId: m.modelId,
        displayName: m.displayName,
      }));
    } catch {
      models = [];
    }
  }
  return { ...facts, providerLabel: PERSONAL_PROVIDER_LABEL[providerId], models };
}

function cap(state: 'supported' | 'unsupported' | 'unavailable'): 'declared-not-live-tested' | 'unavailable' {
  return state === 'supported' ? 'declared-not-live-tested' : 'unavailable';
}

function providerOption(
  providers: ProviderCoordinator,
  providerId: PersonalProviderId,
  connection: ProviderConnection,
): Promise<PersonalEngineOption> {
  return (async () => {
    const facts = await personalProviderFacts(providers, providerId);
    // 'jev' provenance is a Studio-coordinator concept — never surfaces here.
    const provenance = facts !== null && facts.provenance !== 'jev' ? facts.provenance : 'unproven';
    const connected = connection.state === 'connected' && provenance === 'subscription';
    const reason =
      facts?.reason ??
      (connection.requiresSignIn === true
        ? 'Sign in with the provider subscription first.'
        : connection.state === 'attention'
          ? 'The connection needs attention.'
          : 'Not connected.');
    return {
      engineKind: 'provider' as const,
      providerId,
      connectionId: connection.connectionId,
      accountId: connection.accountId ?? null,
      label: PERSONAL_PROVIDER_LABEL[providerId],
      runtimeLabel: connection.state === 'connected' ? 'Connected subscription' : 'Subscription required',
      accountLabel: connection.accountLabel ?? null,
      tagline: 'Subscription',
      connected: connection.state === 'connected',
      auth: { provenance, reason },
      models: (facts?.models ?? []).map((m) => ({
        modelId: m.modelId,
        displayName: m.displayName,
        isDefault: false,
        connectionId: connection.connectionId,
        accountId: connection.accountId ?? null,
      })),
      capabilities: {
        canChat: cap(connected ? 'supported' : 'unavailable'),
        canCancel: cap('supported'),
        canUseLocalFiles: cap('supported'),
        canEnforcePermissions: cap('supported'),
        supportsResume: cap('supported'),
      },
    };
  })();
}

export async function buildPersonalCatalog(deps: PersonalCatalogDeps): Promise<PersonalCatalog> {
  const providers: PersonalEngineOption[] = [];
  for (const providerId of PERSONAL_PROVIDER_IDS) {
    const entry = deps.providers.list().find((x) => x.descriptor.id === providerId);
    if (!entry) {
      providers.push({
        engineKind: 'provider',
        providerId,
        connectionId: null,
        accountId: null,
        label: PERSONAL_PROVIDER_LABEL[providerId],
        runtimeLabel: 'Subscription required',
        accountLabel: null,
        tagline: 'Subscription',
        connected: false,
        auth: { provenance: 'sign-in-required', reason: 'Not connected.' },
        models: [],
        capabilities: {
          canChat: 'unavailable',
          canCancel: 'unavailable',
          canUseLocalFiles: 'unavailable',
          canEnforcePermissions: 'unavailable',
          supportsResume: 'unavailable',
        },
      });
      continue;
    }
    providers.push(await providerOption(deps.providers, providerId, entry.connection));
  }

  const localStatus = await deps.localStatus().catch(() => ({ ok: false, reason: 'The local engine is not available.' }));
  const local: PersonalEngineOption = {
    engineKind: 'local',
    providerId: null,
    connectionId: null,
    accountId: null,
    label: 'MU-1',
    runtimeLabel: 'MuxBoost local runtime',
    accountLabel: null,
    tagline: 'Local · Free',
    connected: localStatus.ok,
    auth: { provenance: 'local', reason: localStatus.ok ? null : (localStatus.reason ?? 'The local engine is not ready.') },
    models: [{ modelId: 'high', displayName: 'MU-1 High', isDefault: true, connectionId: '', accountId: null }],
    capabilities: {
      canChat: cap(localStatus.ok ? 'supported' : 'unavailable'),
      canCancel: cap('supported'),
      canUseLocalFiles: cap('supported'),
      canEnforcePermissions: cap('supported'),
      supportsResume: cap('supported'),
    },
  };

  const [workspaces, connectors] = await Promise.all([deps.workspaces(), Promise.resolve(deps.connectors())]);
  return {
    fetchedAt: new Date().toISOString(),
    local,
    providers,
    workspaces,
    connectors,
  };
}
