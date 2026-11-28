// MUX-04 provider/model picker view-model (pure, chromium-free).
// The normal picker exposes ONLY connected providers and ONLY their live
// dynamic catalogs. Disconnected providers never leak cached models into the
// selectable UI. No hardcoded model catalogs anywhere here — models flow in
// from the provider's real catalog path via the caller.

import type { ProviderId } from '@muse-code-desktop/shared-contracts';
import { PROVIDER_IDS } from '@muse-code-desktop/shared-contracts';

export const PROVIDER_ORDER: readonly ProviderId[] = PROVIDER_IDS;

export const PROVIDER_DISPLAY: Record<ProviderId, string> = {
  muse: 'Meta Muse',
  codex: 'OpenAI Codex',
  copilot: 'GitHub Copilot',
  kimi: 'Kimi Code',
  grok: 'Grok Build',
};

export type ProviderCatalogState =
  | { kind: 'loading' }
  | { kind: 'ready'; models: readonly CatalogModel[] }
  | { kind: 'empty' }
  | { kind: 'error'; message: string | null };

export interface CatalogModel {
  readonly modelId: string;
  readonly label: string;
}

export interface PickerProvider {
  readonly id: ProviderId;
  /** True only from live connection state — never inferred from cache. */
  readonly connected: boolean;
  readonly catalog: ProviderCatalogState;
}

export interface FavoriteEntry {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly label: string;
  readonly providerName: string;
}

export interface CurrentSelection {
  readonly providerId: ProviderId;
  readonly modelId: string;
}

/** Connected providers in canonical order. Disconnected ones are dropped. */
export function connectedProviders(
  providers: readonly PickerProvider[],
): PickerProvider[] {
  return PROVIDER_ORDER.map((id) => providers.find((p) => p.id === id)).filter(
    (p): p is PickerProvider => p !== undefined && p.connected,
  );
}

/**
 * Top-level rows: zero or more connected provider sections. Favorites are
 * resolved separately (see resolveFavorites) and shown only when non-empty —
 * never render an empty Favorites section.
 */
export function topLevelProviders(
  providers: readonly PickerProvider[],
): PickerProvider[] {
  return connectedProviders(providers);
}

/**
 * Resolve stored favorites to visible top-level entries: provider connected
 * AND model present in its current catalog. Missing models are never
 * fabricated — they simply resolve to nothing until they reappear.
 */
export function resolveFavorites(
  favorites: readonly { readonly providerId: ProviderId; readonly modelId: string }[],
  providers: readonly PickerProvider[],
): FavoriteEntry[] {
  const byId = new Map<ProviderId, PickerProvider>();
  for (const p of providers) byId.set(p.id, p);
  const out: FavoriteEntry[] = [];
  for (const f of favorites) {
    const provider = byId.get(f.providerId);
    if (!provider || !provider.connected) continue;
    if (provider.catalog.kind !== 'ready') continue;
    const model = provider.catalog.models.find((m) => m.modelId === f.modelId);
    if (!model) continue;
    out.push({
      providerId: f.providerId,
      modelId: f.modelId,
      label: model.label,
      providerName: PROVIDER_DISPLAY[f.providerId],
    });
  }
  return out;
}

/** Catalog rows for one provider submenu (actual entries, never defaults). */
export function submenuModels(provider: PickerProvider): readonly CatalogModel[] {
  return provider.catalog.kind === 'ready' ? provider.catalog.models : [];
}

/**
 * Compact trigger label for the current selection. Concise model-first text;
 * the provider suffix appears only to disambiguate. Never a verbose
 * "Choose provider & model · via …" sentence when a model is selected.
 */
export function selectionLabel(
  current: CurrentSelection | null,
  providers: readonly PickerProvider[],
  opts?: { alwaysQualify?: boolean },
): string {
  if (!current) return 'Connect a provider';
  const provider = providers.find((p) => p.id === current.providerId);
  let label = current.modelId;
  if (provider && provider.catalog.kind === 'ready') {
    const model = provider.catalog.models.find(
      (m) => m.modelId === current.modelId,
    );
    if (model) label = model.label;
  }
  const dupe =
    providers.filter(
      (p) =>
        p.connected &&
        p.catalog.kind === 'ready' &&
        p.catalog.models.some((m) => m.label === label),
    ).length > 1;
  if (opts?.alwaysQualify === true || dupe) {
    return `${label} · ${providerShortName(current.providerId)}`;
  }
  return label;
}

/** Short provider qualifier used after "·" (Meta / Codex / Copilot). */
export function providerShortName(id: ProviderId): string {
  switch (id) {
    case 'muse':
      return 'Meta';
    case 'codex':
      return 'Codex';
    case 'copilot':
      return 'Copilot';
    case 'kimi':
      return 'Kimi';
    case 'grok':
      return 'Grok';
  }
}
