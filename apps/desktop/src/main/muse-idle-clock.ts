/** One monotonic deadline, driven by activity/completion events, never polling. */
export type MuseSleepMinutes = 1 | 5 | 15 | 'never';
export interface IdleClock {
  now(): number;
  set(fn: () => void, delay: number): unknown;
  clear(handle: unknown): void;
}
const clock: IdleClock = {
  now: () => performance.now(),
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
  clear: h => clearTimeout(h as ReturnType<typeof setTimeout>),
};
export class MuseIdleClock {
  private minutes: MuseSleepMinutes = 5;
  private boundary: number;
  private epoch = 0;
  private timer: unknown;
  private disposed = false;
  constructor(private readonly safe: () => boolean, private readonly sleep: () => Promise<void>, private readonly time: IdleClock = clock) { this.boundary = time.now(); }
  configure(value: MuseSleepMinutes): void { this.minutes = [1,5,15,'never'].includes(value) ? value : 5; this.recheck(); }
  activity(): void { this.boundary = this.time.now(); this.recheck(); }
  cancel(): void { this.epoch++; if (this.timer !== undefined) this.time.clear(this.timer); this.timer = undefined; }
  recheck(): void {
    this.cancel();
    if (this.disposed || this.minutes === 'never' || !this.safe()) return;
    const epoch = this.epoch, remaining = Math.max(0, this.boundary + this.minutes * 60_000 - this.time.now());
    this.timer = this.time.set(() => {
      if (epoch !== this.epoch) return;
      this.timer = undefined;
      if (this.disposed || epoch !== this.epoch || !this.safe()) return;
      // A veto waits for the next work/state event. It never spins on a timer.
      void this.sleep().catch(() => undefined);
    }, remaining);
  }
  dispose(): void { this.disposed = true; this.cancel(); }
}
