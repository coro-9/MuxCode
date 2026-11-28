import type { Connection } from '@muse-code/sdk';

/** Exported by the qualified 1.3.0 and 1.4.9 binaries, stable and experimental.
 * Both declare usage/read + usage/changed. Version strings alone are insufficient. */
const USAGE_SCHEMAS = new Set([
  'sha256:5d3b43e5ccdb7dc4f5a32c380f5f2cde0f10e3059b93610afb2e73f73b1d914c',
  'sha256:e8b3d24f3922af8e567838a9ebdf8a28b64e6e0ddb516689f1a760e46c2f7fa1',
  'sha256:ab69549a7ebb423fce94068762da0b5ff3cdec1f8fc263dcc17248eda117f852',
  'sha256:3ebfa82522616e8bef05585ee0c9c84263956b95fa991d45f5b05ed93e3ea9a3',
]);
export const supportsSubscriptionUsage = (fingerprint: string | undefined): boolean => !!fingerprint && USAGE_SCHEMAS.has(fingerprint);

export interface SubscriptionUsage {
  readonly observedAtMs: number;
  readonly tier: string;
  readonly window: { readonly usedPercent: number; readonly resetsAtMs: number; readonly windowDurationMins: number };
  readonly weekly: { readonly usedPercent: number; readonly resetsAtMs: number };
}
const integer = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Allowlist the structurally identical qualified 1.3.0 / 1.4.9 usage shape; never retain extra account data. */
export function subscriptionUsage(value: unknown): SubscriptionUsage | undefined {
  if (!record(value)) return undefined;
  const { observedAtMs, tier, window, weekly } = value;
  const stamp = (v: unknown): v is number => integer(v) && Number.isFinite(new Date(v).getTime());
  if (!stamp(observedAtMs) || typeof tier !== 'string' || tier.length > 160 || !record(window) || !record(weekly)
    || !integer(window.usedPercent) || !stamp(window.resetsAtMs) || !integer(window.windowDurationMins) || window.windowDurationMins <= 0
    || !integer(weekly.usedPercent) || !stamp(weekly.resetsAtMs)) return undefined;
  return { observedAtMs, tier, window: { usedPercent: window.usedPercent, resetsAtMs: window.resetsAtMs, windowDurationMins: window.windowDurationMins },
    weekly: { usedPercent: weekly.usedPercent, resetsAtMs: weekly.resetsAtMs } };
}
/** The SDK owns the one notification slot. Intercept its registration, never replace its router. */
export function observeConnection(connection: Connection, observe: Parameters<Connection['onNotification']>[0]): Connection {
  return new Proxy(connection, { get(target, key) {
    if (key === 'onNotification') return (route: Parameters<Connection['onNotification']>[0]) => target.onNotification(notification => {
      route(notification);
      try { observe(notification); } catch { /* Product observer cannot break SDK session routing. */ }
    });
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
/** One existing host, no process creation, session creation, auth read, or model request. */
export class MuseUsageObserver {
  private connection: Connection | undefined;
  private epoch = 0;
  private revision = 0;
  private cached: SubscriptionUsage | undefined;
  private pending: Promise<SubscriptionUsage | undefined> | undefined;
  constructor(private readonly emit: (usage: SubscriptionUsage) => void) {}
  attach(connection: Connection): Connection {
    this.detach(); this.connection = connection;
    const epoch = this.epoch;
    return observeConnection(connection, notification => {
      if (notification.method !== 'usage/changed' || this.connection !== connection || this.epoch !== epoch) return;
      const usage = subscriptionUsage(notification.params);
      if (usage) { this.revision++; this.accept(usage); }
    });
  }
  clear(): void { this.cached = undefined; this.revision++; }
  detach(): void { this.connection = undefined; this.epoch++; this.clear(); this.pending = undefined; }
  private accept(usage: SubscriptionUsage, publish = true): void {
    if (this.cached && usage.observedAtMs < this.cached.observedAtMs) return;
    const previous = this.cached; this.cached = usage;
    if (publish && (!previous || JSON.stringify([previous.window, previous.weekly, previous.tier]) !== JSON.stringify([usage.window, usage.weekly, usage.tier]))) this.emit(usage);
  }
  async read(): Promise<SubscriptionUsage | undefined> {
    const connection = this.connection, epoch = this.epoch, revision = this.revision;
    if (!connection) return undefined;
    if (this.pending) return this.pending;
    const request = connection.request('usage/read', {}).then(raw => {
      if (this.connection !== connection || this.epoch !== epoch) return undefined;
      if (this.revision !== revision) return this.cached;
      if (Object.hasOwn(raw, 'usage')) {
        const usage = subscriptionUsage(raw.usage);
        if (!usage) throw new Error('INVALID_SUBSCRIPTION_USAGE');
        this.accept(usage, false);
      }
      return this.cached;
    });
    this.pending = request;
    try { return await request; } finally { if (this.pending === request) this.pending = undefined; }
  }
}
