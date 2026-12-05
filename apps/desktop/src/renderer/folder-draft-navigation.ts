export interface FolderDraftRequest { readonly intakeId: string }

/** A native project change must settle or be restored before another chat selects its owner. */
export class FolderDraftNavigation {
  private request?: FolderDraftRequest;
  private pending?: Promise<void>;

  begin(intakeId: string): FolderDraftRequest { return this.request = {intakeId}; }
  current(request: FolderDraftRequest): boolean { return this.request === request; }
  cancel(): void { this.request = undefined; }
  settled(): Promise<void> | undefined { return this.pending; }
  after<T>(work: () => Promise<T>): Promise<T> { return this.pending ? this.pending.then(work) : work(); }

  async retarget<Draft extends { projectId: string | null }>(
    request: FolderDraftRequest,
    read: () => Draft | null,
    grant: (changed: () => void) => Promise<string | null>,
    adopt: (projectId: string, draft: Draft) => void,
    restore: (projectId: string | null) => Promise<unknown>,
  ): Promise<void> {
    const original = read();
    if (!original || !this.current(request) || this.pending) return;
    let release!: () => void;
    this.pending = new Promise(resolve => { release = resolve; });
    let changed = false;
    try {
      const target = await grant(() => { changed = true; });
      const latest = this.current(request) ? read() : null;
      if (target !== null && latest) {
        adopt(target, latest);
        changed = false;
      }
    } finally {
      try { if (changed) await restore(original.projectId); }
      finally {
        if (this.current(request)) this.cancel();
        this.pending = undefined;
        release();
      }
    }
  }
}
