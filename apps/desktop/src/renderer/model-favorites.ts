// MUX-04 model favorites: provider-scoped, model-ID based persistence.
// Identity is ALWAYS providerId + modelId (never the display label: two
// providers may expose the same display name for different models).
// Storage is injected (localStorage in product, memory in tests) and every
// read fails safe to [] on malformed values. Favorites never touch
// credentials/tokens — plain {providerId, modelId} pairs only.

import type { ProviderId } from '@muse-code-desktop/shared-contracts';
import { codexDirectMigration, isProviderId } from '@muse-code-desktop/shared-contracts';

export const FAVORITES_STORAGE_KEY = 'muxcode.model-favorites.v1';

/** Collision-safe favorite identity: one provider + one provider model ID. */
export interface ModelFavorite {
  readonly providerId: ProviderId;
  readonly modelId: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Stable serialization key. JSON pair (not the display label). */
export function favoriteKey(f: ModelFavorite): string {
  return `${f.providerId}\n${f.modelId}`;
}

function isFavoriteRecord(v: unknown): v is ModelFavorite {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    isProviderId(r['providerId']) &&
    typeof r['modelId'] === 'string' &&
    (r['modelId'] as string).length > 0 &&
    (r['modelId'] as string).length <= 512
  );
}

/**
 * Parse persisted favorites. Malformed input (wrong shape, unknown provider,
 * bad JSON, non-array) yields [] — never throws, never fabricates entries.
 * Duplicates collapse to the first occurrence.
 */
export function parseFavorites(raw: unknown): ModelFavorite[] {
  if (typeof raw !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: ModelFavorite[] = [];
  const seen = new Set<string>();
  for (const item of parsed.slice(0, 500)) {
    if (!isFavoriteRecord(item)) continue;
    // Stale direct-Codex preferences migrate at load (Pass-04 §10): removed
    // direct ids map to their current successor — or gpt-6.1-sol when the
    // catalog default row has no stable persisted id to target.
    const migrated = item.providerId === 'codex' ? codexDirectMigration(item.modelId) : null;
    const fav: ModelFavorite = {
      providerId: item.providerId,
      modelId: migrated === null ? item.modelId : migrated === '__default__' ? 'gpt-6.1-sol' : migrated,
    };
    const key = favoriteKey(fav);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fav);
  }
  return out;
}

export function serializeFavorites(favs: readonly ModelFavorite[]): string {
  return JSON.stringify(
    favs
      .filter(isFavoriteRecord)
      .slice(0, 500)
      .map((f) => ({ providerId: f.providerId, modelId: f.modelId })),
  );
}

export function loadFavorites(storage: StorageLike | null | undefined): ModelFavorite[] {
  if (!storage) return [];
  try {
    return parseFavorites(storage.getItem(FAVORITES_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveFavorites(
  storage: StorageLike | null | undefined,
  favs: readonly ModelFavorite[],
): void {
  if (!storage) return;
  try {
    storage.setItem(FAVORITES_STORAGE_KEY, serializeFavorites(favs));
  } catch {
    // Persistence is best-effort; a full/blocked store must not break chat.
  }
}

export function isFavorite(
  favs: readonly ModelFavorite[],
  providerId: ProviderId,
  modelId: string,
): boolean {
  return favs.some((f) => f.providerId === providerId && f.modelId === modelId);
}

/**
 * Toggle one favorite. Starring never selects or runs the model. Returns the
 * new list (persisted only by the caller via saveFavorites).
 */
export function toggleFavorite(
  favs: readonly ModelFavorite[],
  providerId: ProviderId,
  modelId: string,
): ModelFavorite[] {
  if (modelId === '') return [...favs];
  const key = `${providerId}\n${modelId}`;
  if (favs.some((f) => favoriteKey(f) === key)) {
    return favs.filter((f) => favoriteKey(f) !== key);
  }
  return [...favs, { providerId, modelId }];
}

/**
 * Favorites visible RIGHT NOW: provider connected AND the model ID present in
 * that provider's current catalog. Temporarily unavailable favorites stay
 * stored (so they reappear later) but are never selectable.
 */
export function visibleFavorites(
  favs: readonly ModelFavorite[],
  connected: ReadonlySet<ProviderId>,
  catalogModels: ReadonlyMap<ProviderId, ReadonlySet<string>>,
): ModelFavorite[] {
  return favs.filter((f) => {
    if (!connected.has(f.providerId)) return false;
    const models = catalogModels.get(f.providerId);
    return models !== undefined && models.has(f.modelId);
  });
}
