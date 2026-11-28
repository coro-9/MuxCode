const writers = new Set<{ flushAll(): Promise<void> }>();
// A Shell remount can precede its outgoing asynchronous save acknowledgement.
// Keep the local revision floor across mounts as well as on disk across launches.
const revisionFloor = new Map<string, number>();
const latestTranscript = new Map<string, () => Promise<void>>();
export function registerDraftWriter(writer: {
  flushAll(): Promise<void>;
}): () => void {
  writers.add(writer);
  return () => {
    void writer.flushAll().then(
      () => writers.delete(writer),
      () => undefined,
    );
  };
}
export async function flushDraftWriters(): Promise<void> {
  await Promise.all([...writers].map((w) => w.flushAll()));
}
/** Retain the latest failed transcript save, including while a Shell retires. */
export class TranscriptWriter {
  private pending = new Map<string, () => Promise<void>>();
  private active = new Set<Promise<void>>();
  constructor(private failed: (pendingIds: readonly string[]) => void) {}
  async write(id: string, save: () => Promise<void>): Promise<void> {
    latestTranscript.set(id, save);
    this.pending.set(id, save);
    const work = save().then(() => {
      if (this.pending.get(id) === save) this.pending.delete(id);
      this.failed([...this.pending.keys()]);
    });
    this.active.add(work);
    try {
      await work;
    } catch {
      // beta.13.1 (F03): failure is owner-bound — the renderer flags THIS
      // conversation, never a global banner that leaks onto other chats.
      this.failed([...this.pending.keys()]);
    } finally {
      this.active.delete(work);
    }
  }
  async flushAll(): Promise<void> {
    await Promise.allSettled([...this.active]);
    for (const [id, save] of this.pending)
      if (latestTranscript.get(id) !== save) this.pending.delete(id);
    await Promise.all(
      [...this.pending].map(([id, save]) => this.write(id, save)),
    );
    if (this.pending.size)
      throw Error("Conversation history could not be saved.");
  }
  discard(id: string): void {
    this.pending.delete(id);
    this.failed([...this.pending.keys()]);
  }
}
/** One writer per mounted Shell. Revisions persist across process restarts. */
export class DraftWriter {
  private revisions: Record<string, number>;
  private pending = new Map<string, { text: string; revision: number; context?:string }>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private inFlight = new Set<Promise<void>>();
  private discarded = new Set<string>();
  constructor(
    initial: Readonly<Record<string, number>>,
    private save: (
      id: string,
      text: string,
      revision: number,
      context?:string,
    ) => Promise<unknown>,
    private failed: (id: string) => void,
    private delay = 300,
    private captureContext?: (id:string)=>string|undefined,
  ) {
    this.revisions = { ...initial };
  }
  /** MAIN exposes only the selected chat's durable revision on content open. */
  observeRevision(id: string, revision: number): void {
    if (!Number.isSafeInteger(revision) || revision < 0) return;
    this.revisions[id] = Math.max(this.revisions[id] ?? 0, revision);
    revisionFloor.set(id, Math.max(revisionFloor.get(id) ?? 0, revision));
  }
  edit(id: string, text: string): void {
    if (this.discarded.has(id)) return;
    const revision =
      Math.max(this.revisions[id] ?? 0, revisionFloor.get(id) ?? 0) + 1;
    revisionFloor.set(id, revision);
    this.revisions[id] = revision;
    this.pending.set(id, { text, revision, context:this.captureContext?.(id) });
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (text === "") void this.flush(id).catch(() => this.failed(id));
    else
      this.timers.set(
        id,
        setTimeout(() => {
          void this.flush(id).catch(() => this.failed(id));
        }, this.delay),
      );
  }
  async flush(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const value = this.pending.get(id);
    if (!value) return;
    this.pending.delete(id);
    const work = (value.context===undefined?this.save(id, value.text, value.revision):this.save(id, value.text, value.revision, value.context))
      .then(() => undefined)
      .catch((error) => {
        // Retry only if it is still the newest edit, including an explicit clear.
        if (
          !this.discarded.has(id) &&
          this.revisions[id] === value.revision &&
          !this.pending.has(id)
        )
          this.pending.set(id, value);
        if (this.discarded.has(id)) return;
        throw error;
      });
    this.inFlight.add(work);
    try {
      await work;
    } finally {
      this.inFlight.delete(work);
    }
  }
  async flushAll(): Promise<void> {
    await Promise.all([...this.pending.keys()].map((id) => this.flush(id)));
    await Promise.all([...this.inFlight]);
    if (this.pending.size)
      throw new Error("Drafts could not be saved. Try again before quitting.");
  }
  discard(id: string): void {
    this.discarded.add(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.pending.delete(id);
  }
}
