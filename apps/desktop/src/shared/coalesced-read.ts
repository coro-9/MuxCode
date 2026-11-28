/** Bounded reads: one in flight and one dirty revision, never a request queue. */
export class CoalescedRead<T> {
  private revision = 0;
  private flight?: Promise<T>;
  private disposed = false;
  constructor(private readonly build: () => Promise<T>, private readonly publish?: (value: T) => void) {}
  invalidate(): void { this.revision++; }
  read(): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('read-disposed'));
    if (this.flight) return this.flight;
    const work = async (): Promise<T> => {
      for (;;) {
        const revision = this.revision;
        const value = await this.build();
        if (this.disposed) throw new Error('read-disposed');
        if (revision !== this.revision) continue;
        this.publish?.(value);
        return value;
      }
    };
    this.flight = Promise.resolve().then(work).finally(() => { this.flight = undefined; });
    return this.flight;
  }
  dispose(): void { this.disposed = true; this.invalidate(); }
}
