import { sameProviderScope, type ProviderScope, type ProviderUsageBucket, type ProviderUsageSnapshot } from '@muse-code-desktop/shared-contracts';
import type { RpcObject } from './rpc.js';
import { subscriptionUsage } from '../muse-usage.js';
const number = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const object = (v: unknown): v is RpcObject => !!v && typeof v === 'object' && !Array.isArray(v);
const percent = (v: unknown): v is number => number(v) && v >= 0 && v <= 100;
export const quotaPeriod = (minutes: unknown): string | undefined => number(minutes) && minutes > 0
  ? minutes === 10080 ? 'Weekly' : minutes === 1440 ? 'Daily' : minutes % 60 === 0 ? String(minutes / 60) + 'h' : String(minutes) + ' min' : undefined;
function epoch(value: unknown, unit: number): string | undefined {
  if (!Number.isSafeInteger(value) || (value as number) < 0) return undefined;
  const d = new Date((value as number) * unit);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}
function iso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}
function state(buckets: readonly ProviderUsageBucket[]): ProviderUsageSnapshot['state'] {
  return !buckets.length ? 'unavailable' : buckets.every(b => b.unlimited) ? 'unlimited'
    : buckets.some(b => !b.unlimited && b.remainingPercent === undefined) ? 'partial' : 'available';
}
function snapshot(scope: ProviderScope, buckets: ProviderUsageBucket[], sourceMethod: string): ProviderUsageSnapshot {
  const receivedAt = new Date().toISOString();
  const runtimeVersion = (scope as { version?: string }).version;
  return { providerId: scope.providerId, connectionId: scope.connectionId, runtimeId: scope.runtimeId, generation: scope.generation, accountId: scope.accountId,
    fetchedAt: receivedAt, receivedAt, state: state(buckets), buckets,
    source: scope.providerId + (runtimeVersion ? ' ' + runtimeVersion : '') + ' ' + sourceMethod, sourceMethod, runtimeVersion,
    freshness: 'provider-response', updateKind: 'snapshot',
    ...(!buckets.length ? { unavailableReason: 'not-observed' as const } : {}),
  };
}
export function codexQuota(scope: ProviderScope, raw: RpcObject, updateKind: 'snapshot' | 'patch' = 'snapshot'): ProviderUsageSnapshot {
  const buckets: ProviderUsageBucket[] = [];
  const data = object(raw.rateLimitsByLimitId) && Object.keys(raw.rateLimitsByLimitId).length
    ? Object.entries(raw.rateLimitsByLimitId)
    : object(raw.rateLimits) ? [[raw.rateLimits.limitId ?? 'account', raw.rateLimits]] : [];
  for (const [id, row] of data) {
    if (!object(row)) continue;
    for (const window of ['primary', 'secondary']) {
      const b = row[window];
      if (!object(b)) continue;
      const valid = Number.isSafeInteger(b.usedPercent) && percent(b.usedPercent);
      buckets.push({ id: String(id) + ':' + window, label: (typeof row.limitName === 'string' ? row.limitName : id) + ' · ' + (quotaPeriod(b.windowDurationMins) ?? window),
        unlimited: false, poolId: String(id), scope: typeof row.limitName === 'string' ? row.limitName : String(id),
        ...(typeof row.normalModelSlug === 'string' ? { modelId: row.normalModelSlug } : {}),
        period: quotaPeriod(b.windowDurationMins), unit: 'percent', direction: 'used',
        measuredPercent: number(b.usedPercent) ? b.usedPercent : undefined,
        anomaly: valid ? undefined : 'Invalid or missing provider percentage; remaining allowance is unknown.',
        remainingPercent: valid ? 100 - b.usedPercent : undefined,
        windowMinutes: Number.isSafeInteger(b.windowDurationMins) && b.windowDurationMins > 0 ? b.windowDurationMins : undefined,
        resetsAt: epoch(b.resetsAt, 1000),
      });
    }
  }
  return { ...snapshot(scope, buckets, updateKind === 'patch' ? 'account/rateLimits/updated' : 'account/rateLimits/read'), updateKind };
}
const COPILOT_BUCKET_LABELS: Record<string, string> = { premium_interactions: 'Premium interactions', chat: 'Chat', completions: 'Completions' };
export function copilotQuota(scope: ProviderScope, raw: RpcObject): ProviderUsageSnapshot {
  const buckets: ProviderUsageBucket[] = [];
  for (const [id, b] of Object.entries(object(raw.quotaSnapshots) ? raw.quotaSnapshots : {})) {
    if (!object(b)) continue;
    const unlimited = b.entitlementRequests === -1 || b.isUnlimitedEntitlement === true;
    buckets.push({ id, label: COPILOT_BUCKET_LABELS[id] ?? id, unlimited, scope: id, unit: 'requests', direction: 'remaining',
      measuredPercent: number(b.remainingPercentage) ? b.remainingPercentage : undefined,
      anomaly: !unlimited && !percent(b.remainingPercentage) ? 'Invalid or missing provider percentage; remaining allowance is unknown.' : undefined,
      remainingPercent: !unlimited && percent(b.remainingPercentage) ? b.remainingPercentage : undefined,
      used: number(b.usedRequests) && b.usedRequests >= 0 ? b.usedRequests : undefined,
      limit: number(b.entitlementRequests) && b.entitlementRequests >= 0 ? b.entitlementRequests : undefined,
      resetsAt: iso(b.resetDate),
      ...(typeof b.overageAllowedWithExhaustedQuota === 'boolean' ? { overageAllowed: b.overageAllowedWithExhaustedQuota } : {}),
      ...(typeof b.usageAllowedWithExhaustedQuota === 'boolean' ? { usageAllowedWithExhaustedQuota: b.usageAllowedWithExhaustedQuota } : {}),
    });
  }
  return { ...snapshot(scope, buckets, 'account.getQuota'), freshness: 'unknown',
    detail: 'Provider-reported account quota. This runtime does not report when its cached counters were measured. Overage flags do not authorize paid usage.' };
}
/** Muse 1.3.0 stable MSP: cached last observation, not a quota refresh or inference. */
export function museQuota(scope: ProviderScope, raw: unknown, sourceMethod = 'usage/read'): ProviderUsageSnapshot {
  const usage = subscriptionUsage(raw);
  const observedAt = epoch(usage?.observedAtMs, 1);
  const buckets: ProviderUsageBucket[] = [];
  for (const name of ['window', 'weekly']) {
    const b = usage?.[name as 'window' | 'weekly'];
    if (!object(b)) continue;
    // The installed schema explicitly permits usedPercent > 100.
    const valid = Number.isSafeInteger(b.usedPercent) && b.usedPercent >= 0;
    const minutes = name === 'weekly' ? 10080 : usage?.window.windowDurationMins;
    buckets.push({ id: name, label: quotaPeriod(minutes) ?? 'Window', scope: 'Account', period: quotaPeriod(minutes), windowMinutes: minutes,
      unit: 'percent', direction: 'used', unlimited: false, measuredPercent: number(b.usedPercent) ? b.usedPercent : undefined,
      remainingPercent: valid && observedAt ? Math.max(0, 100 - b.usedPercent) : undefined,
      overQuota: valid && b.usedPercent > 100, resetsAt: epoch(b.resetsAtMs, 1),
      anomaly: valid && observedAt ? undefined : 'Invalid provider observation; remaining allowance is unknown.' });
  }
  return { ...snapshot(scope, buckets, sourceMethod), observedAt, freshness: observedAt ? 'last-observed' : 'unknown',
    ...(raw !== undefined && !usage ? { unavailableReason: 'invalid-response' as const } : {}),
    ...(typeof usage?.tier === 'string' ? { tier: usage.tier } : {}),
    detail: usage ? 'Last usage observed by this official Muse host. Reading it does not refresh provider counters.' : 'Not yet observed by this Muse host.' };
}
/** Codex notifications are sparse; a new pool/window never erases unrelated pools. */
export function mergeQuota(previous: ProviderUsageSnapshot | undefined, incoming: ProviderUsageSnapshot): ProviderUsageSnapshot {
  if (incoming.updateKind !== 'patch' || !previous || !sameProviderScope(previous, incoming)) return incoming;
  const buckets = new Map(previous.buckets.map(b => [b.id, b]));
  for (const b of incoming.buckets) {
    const old = buckets.get(b.id);
    buckets.set(b.id, { ...old, ...b, modelId: b.modelId ?? old?.modelId,
      windowMinutes: b.windowMinutes ?? old?.windowMinutes, period: b.period ?? old?.period, resetsAt: b.resetsAt ?? old?.resetsAt });
  }
  const merged = [...buckets.values()];
  return { ...previous, ...incoming, buckets: merged, state: state(merged) };
}

