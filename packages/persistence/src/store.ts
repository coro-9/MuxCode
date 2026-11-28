// Versioned atomic JSON store: temp-file + rename, previous-valid backup,
// corruption quarantine, schema migrations. Secrets must never be stored here
// (Muse credentials stay in the Muse-managed profile).

import { promises as fs } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Local persistence failure — a filesystem problem on THIS machine, never a
 * provider transport/auth fault. Callers classify on `code === 'persistence'`
 * or the `PersistenceError` name (survives bundled/realm copies).
 */
export class PersistenceError extends Error {
  readonly code = 'persistence';
  constructor(
    readonly op: string,
    readonly filePath: string,
    readonly errnoCode: string | undefined,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'PersistenceError';
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function isPersistenceError(error: unknown): error is PersistenceError {
  return (
    error instanceof PersistenceError ||
    (error instanceof Error && error.name === 'PersistenceError' && (error as { code?: unknown }).code === 'persistence')
  );
}

/** The fs surface the store touches; tests inject a faulting wrapper. */
export interface PersistenceFs {
  mkdir: typeof fs.mkdir;
  writeFile: typeof fs.writeFile;
  copyFile: typeof fs.copyFile;
  rename: typeof fs.rename;
  rm: typeof fs.rm;
  readFile: typeof fs.readFile;
  readdir: typeof fs.readdir;
  stat: typeof fs.stat;
}

/**
 * One ordered commit stream per canonical file path within this process, so
 * two store instances targeting the same file can never overlap their
 * temp->destination replace operations. Entries delete themselves when the
 * queue drains idle — no unbounded growth.
 */
const commitQueues = new Map<string, Promise<void>>();

function canonicalKey(filePath: string): string {
  const r = resolve(filePath);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

export interface Migration<T> {
  readonly fromVersion: number;
  readonly toVersion: number;
  migrate(data: unknown): T;
}

export interface LoadResult<T> {
  readonly data: T;
  /** True when the file was missing/corrupt and defaults were used. */
  readonly recovered: boolean;
  /** Quarantined corrupt payload path, when applicable. */
  readonly quarantined?: string;
}

export class JsonStore<T extends { version: number }> {
  /** Bounded recovery: 6 attempts, linear 50ms..300ms backoff (~750ms worst). */
  private static readonly RENAME_ATTEMPTS = 6;
  private static readonly RENAME_BASE_MS = 50;
  private static readonly TRANSIENT_RENAME = new Set(['EPERM', 'EBUSY', 'EACCES']);

  private readonly fs: PersistenceFs;

  constructor(
    private readonly filePath: string,
    private readonly defaults: T,
    private readonly migrations: ReadonlyArray<Migration<T>> = [],
    deps: { fs?: Partial<PersistenceFs> } = {},
  ) {
    this.fs = { ...fs, ...deps.fs };
  }

  async load(): Promise<LoadResult<T>> {
    await this.sweepTemps();
    let raw: string;
    try {
      raw = await this.fs.readFile(this.filePath, 'utf8');
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { data: structuredClone(this.defaults), recovered: false };
      }
      throw err;
    }
    let parsed: unknown;
    try {
      // UTF-8 BOM is a common external-edit artifact on Windows; it is never
      // part of the payload and must not trip the corruption quarantine.
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
      parsed = JSON.parse(raw) as unknown;
    } catch {
      const q = await this.quarantine(raw);
      return { data: structuredClone(this.defaults), recovered: true, quarantined: q };
    }
    if (typeof parsed !== 'object' || parsed === null || typeof (parsed as T).version !== 'number') {
      const q = await this.quarantine(raw);
      return { data: structuredClone(this.defaults), recovered: true, quarantined: q };
    }
    return { data: this.migrate(parsed as T), recovered: false };
  }

  async save(data: T): Promise<void> {
    const key = canonicalKey(this.filePath);
    const prior = commitQueues.get(key) ?? Promise.resolve();
    const work = prior.then(() => this.commit(data));
    const tracked = work.catch(() => undefined);
    commitQueues.set(key, tracked);
    void tracked.then(() => {
      if (commitQueues.get(key) === tracked) commitQueues.delete(key);
    });
    return work;
  }

  /** Atomic write: complete temp file -> backup previous -> replace. */
  private async commit(data: T): Promise<void> {
    const dir = dirname(this.filePath);
    const tmp = join(dir, `.${basename(this.filePath)}.${randomUUID()}.tmp`);
    try {
      await this.fs.mkdir(dir, { recursive: true });
      await this.fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      try {
        await this.fs.copyFile(this.filePath, this.filePath + '.bak');
      } catch {
        // No previous valid state — nothing to back up.
      }
      await this.replace(tmp);
    } catch (error) {
      // Never strand a temp file; the destination keeps its last-good state.
      await this.fs.rm(tmp, { force: true }).catch(() => undefined);
      if (isPersistenceError(error)) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new PersistenceError('save', this.filePath, typeof code === 'string' ? code : undefined, error);
    }
  }

  /**
   * Windows transient sharing violations (AV scan, indexer, a competing
   * process' reader without delete-sharing) commonly surface as EPERM /
   * EBUSY / EACCES at the atomic replace boundary. Bounded linear backoff —
   * permanent or unrelated errors fail immediately.
   */
  private async replace(tmp: string): Promise<void> {
    const max = JsonStore.RENAME_ATTEMPTS;
    for (let attempt = 0; attempt < max; attempt++) {
      try {
        await this.fs.rename(tmp, this.filePath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt === max - 1 || !JsonStore.TRANSIENT_RENAME.has(code ?? '')) throw error;
        await new Promise((r) => setTimeout(r, Math.min(JsonStore.RENAME_BASE_MS * (attempt + 1), 300)));
      }
    }
  }

  /** Remove temp orphans older than a minute — younger ones may be in flight. */
  private async sweepTemps(): Promise<void> {
    try {
      const dir = dirname(this.filePath);
      const prefix = `.${basename(this.filePath)}.`;
      for (const name of await this.fs.readdir(dir)) {
        if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
        try {
          const st = await this.fs.stat(join(dir, name));
          if (Date.now() - st.mtimeMs > 60_000) await this.fs.rm(join(dir, name), { force: true });
        } catch {
          /* best-effort sweep */
        }
      }
    } catch {
      /* missing dir is fine */
    }
  }

  private migrate(data: T): T {
    let current: T = data;
    for (let guard = 0; guard < 100; guard++) {
      const next = this.migrations.find((m) => m.fromVersion === current.version);
      if (!next) return current;
      current = next.migrate(structuredClone(current));
    }
    throw new Error(`STORE_MIGRATION_LOOP: ${this.filePath}`);
  }

  private async quarantine(raw: string): Promise<string> {
    const q = `${this.filePath}.corrupt-${Date.now()}`;
    await this.fs.mkdir(dirname(q), { recursive: true });
    await this.fs.writeFile(q, raw, 'utf8');
    return q;
  }
}
