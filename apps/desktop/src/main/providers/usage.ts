import { sameProviderScope, type ProviderId, type ProviderUsageSnapshot } from '@muse-code-desktop/shared-contracts';
import { ProviderCoordinator, ProviderFault } from './core.js';
import { mergeQuota } from './quota.js';
/** Receipt timestamps alone are not a new measurement or a reason to redraw. */
function semantic(u: ProviderUsageSnapshot): string {
  const { fetchedAt, receivedAt, observedAt, updateKind, sourceMethod, source, ...data } = u;
  return JSON.stringify(data);
}
/** One cache and one physical RPC per provider, including after a UI timeout. */
export class ProviderUsage {
  private readonly cache = new Map<ProviderId, ProviderUsageSnapshot>();
  private readonly revision = new Map<ProviderId, number>();
  private readonly inflight = new Map<ProviderId, Promise<ProviderUsageSnapshot>>();
  private readonly next = new Map<ProviderId, number>();
  private readonly failures = new Map<ProviderId, number>();
  private readonly leases = new Set<string>();
  private readonly off: () => void;
  private timer: NodeJS.Timeout | undefined;
  private disposed = false;
  private readonly counts = { reads:0, cacheHits:0, coalescedWaiters:0, metadataEvents:0, unchangedEvents:0 };
  diagnostics(): Readonly<typeof this.counts> { return { ...this.counts }; }
  private readonly turnTimers = new Map<ProviderId, NodeJS.Timeout>();
  constructor(private readonly coordinator: ProviderCoordinator, private readonly emit: (u: ProviderUsageSnapshot) => void, private readonly now = () => Date.now()) {
    this.off = coordinator.subscribe(e => {
      if (this.disposed) return;
      if (e.type === 'usage') {
        const id = e.usage.providerId, scope = coordinator.adapter(id).connection();
        if (scope.state !== 'connected' || !sameProviderScope(e.usage, scope)) return;
        this.counts.metadataEvents++;
        this.revision.set(id, (this.revision.get(id) ?? 0) + 1);
        this.accept(id, mergeQuota(this.cache.get(id), e.usage));
        this.failures.delete(id);
        this.next.set(id, this.now() + 60_000);
      } else if (e.type === 'connection') {
        const id = e.connection.providerId, old = this.cache.get(id);
        if (e.connection.state !== 'connected' || (old && !sameProviderScope(old, e.connection))) {
          this.cache.delete(id); this.next.delete(id); this.failures.delete(id);
          this.revision.set(id, (this.revision.get(id) ?? 0) + 1);
          const timer = this.turnTimers.get(id); if (timer) clearTimeout(timer); this.turnTimers.delete(id);
        }
        if (e.connection.state === 'connected') void this.read(id);
        this.schedule();
      } else if (e.type === 'completed' || e.type === 'failed') {
        const id = e.binding.providerId;
        const pushed = coordinator.adapter(id).descriptor?.usageRefresh === 'push' && (this.cache.get(id)?.buckets.length ?? 0) > 0;
        if (!pushed && this.next.get(id) !== Infinity && !this.turnTimers.has(id) && this.cache.get(id)?.unavailableReason !== 'not-exposed') {
          const cached = this.cache.get(id), minimum = cached ? Date.parse(cached.receivedAt ?? cached.fetchedAt) + 60_000 : 0;
          const due = Math.max(this.now() + 1000, minimum, this.next.get(id) ?? 0);
          const timer = setTimeout(() => { this.turnTimers.delete(id); void this.read(id); }, Math.max(0, due - this.now()));
          timer.unref?.(); this.turnTimers.set(id, timer);
        }
      }
    });
  }
  private accept(id: ProviderId, value: ProviderUsageSnapshot): void {
    const previous = this.cache.get(id); this.cache.set(id, value);
    if (!previous || semantic(previous) !== semantic(value)) this.emit(value); else this.counts.unchangedEvents++;
    if (value.unavailableReason === 'not-exposed') this.schedule();
  }
  private schedule(): void {
    const needed = !this.disposed && this.leases.size > 0 && this.coordinator.list().some(r => r.connection.state === 'connected' && r.descriptor.usageRefresh !== 'push' && this.next.get(r.descriptor.id) !== Infinity && this.cache.get(r.descriptor.id)?.unavailableReason !== 'not-exposed');
    if (needed && !this.timer) { this.timer = setInterval(() => void this.poll(), 60_000); this.timer.unref?.(); }
    else if (!needed && this.timer) { clearInterval(this.timer); this.timer = undefined; }
  }
  visible(lease: string, shown: boolean): void {
    if (this.disposed) return;
    if (shown && this.leases.size < 128) this.leases.add(lease); else this.leases.delete(lease);
    this.schedule();
    if (shown) void this.poll(true);
  }
  clearVisibility(): void { this.leases.clear(); this.schedule(); }
  private async poll(opened = false): Promise<void> {
    await Promise.allSettled(this.coordinator.list().filter(r => r.connection.state === 'connected' && (opened || r.descriptor.usageRefresh !== 'push')).map(r => this.read(r.descriptor.id)));
  }
  async read(id: ProviderId): Promise<ProviderUsageSnapshot> {
    const a = this.coordinator.adapter(id), scope = a.connection(), previous = this.cache.get(id);
    const unavailable: ProviderUsageSnapshot = { ...scope, state: 'unavailable', fetchedAt: new Date(this.now()).toISOString(), buckets: [],
      unavailableReason: scope.state === 'connected' ? 'not-exposed' : 'disconnected' };
    if (this.disposed || scope.state !== 'connected') return unavailable;
    const current = previous && sameProviderScope(previous, scope) ? previous : undefined;
    const waiting = this.inflight.get(id);
    if (waiting) { this.counts.coalescedWaiters++; return waiting.then(() => {
      const u = this.cache.get(id);
      return u && a.connection().state === 'connected' && sameProviderScope(u, a.connection()) ? u : unavailable;
    }); }
    if (current?.unavailableReason === 'not-exposed') { this.counts.cacheHits++; return current; }
    const expired = current?.buckets.some(b => b.resetsAt && Date.parse(b.resetsAt) <= this.now()) ?? false;
    if ((this.next.get(id) ?? 0) > this.now()) {
      this.counts.cacheHits++;
      if (expired && current && current.state !== 'stale') { const stale = { ...current, state: 'stale' as const }; this.accept(id, stale); return stale; }
      return current ?? unavailable;
    }
    const rev = this.revision.get(id) ?? 0;
    // Install the shared promise BEFORE invoking the adapter (also fences synchronous re-entry).
    let finish!: (value: ProviderUsageSnapshot) => void;
    const work = new Promise<ProviderUsageSnapshot>(resolve => { finish = resolve; });
    this.inflight.set(id, work);
    let request: Promise<ProviderUsageSnapshot | undefined>;
    try { this.counts.reads++; request = Promise.resolve(a.usage?.()); } catch (e) { request = Promise.reject(e); }
    let requestSettled = false, responseSettled = false;
    const release = (): void => {
      if (requestSettled && responseSettled && this.inflight.get(id) === work) {
        this.inflight.delete(id);
        // A changed account waits for the old physical call, then gets its own
        // read immediately. Never leave it waiting for a hidden-view poll.
        if (!this.disposed && a.connection().state === 'connected' && !sameProviderScope(scope, a.connection())) queueMicrotask(() => { if (!this.disposed) void this.read(id); });
      }
    };
    void request.then(() => { requestSettled = true; release(); }, () => { requestSettled = true; release(); });
    void (async () => {
      let timeout: NodeJS.Timeout | undefined;
      try {
        const u = (await Promise.race([request, new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Quota read timed out.')), 12_000); timeout.unref?.();
        })])) ?? unavailable;
        if (this.disposed || a.connection().state !== 'connected' || !sameProviderScope(scope, a.connection()) || !sameProviderScope(u, scope)) return unavailable;
        if ((this.revision.get(id) ?? 0) !== rev) return this.cache.get(id) ?? unavailable;
        this.failures.delete(id); this.next.set(id, this.now() + 60_000);
        const value = u.buckets.some(b => b.resetsAt && Date.parse(b.resetsAt) <= this.now()) ? { ...u, state: 'stale' as const } : u;
        this.accept(id, value); return value;
      } catch (error) {
        if (this.disposed || a.connection().state !== 'connected' || !sameProviderScope(scope, a.connection())) return unavailable;
        if ((this.revision.get(id) ?? 0) !== rev) return this.cache.get(id) ?? unavailable;
        const count = (this.failures.get(id) ?? 0) + 1; this.failures.set(id, count);
        const terminal = error instanceof ProviderFault && ['auth-required','unsupported','method-not-found'].includes(error.code);
        // Adapter RPCs expose no Retry-After field. Never guess one from text.
        this.next.set(id, terminal ? Infinity : this.now() + Math.min(15 * 60_000, 120_000 * 2 ** (count - 1) * (1 + Math.random() * 0.2)));
        const unsupported = error instanceof ProviderFault && ['unsupported','method-not-found'].includes(error.code);
        const u: ProviderUsageSnapshot = current ? { ...current, state: 'stale' } : { ...unavailable, unavailableReason: unsupported ? 'not-exposed' : undefined, state: unsupported ? 'unavailable' : 'error' };
        this.accept(id, u); this.schedule(); return u;
      } finally { if (timeout) clearTimeout(timeout); }
    })().then(value => { responseSettled = true; finish(value); release(); });
    return work;
  }
  dispose(): void {
    this.disposed = true; this.clearVisibility(); this.off();
    for (const timer of this.turnTimers.values()) clearTimeout(timer);
    this.turnTimers.clear(); this.cache.clear();
  }
}

