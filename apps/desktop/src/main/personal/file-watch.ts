import { updateWorkAdmission } from '../update-work-admission.js';
// Exact-file Personal watch grants. This module observes metadata only: it
// reads content only under a separate explicit, bounded follow-up grant.

import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath, open } from 'node:fs/promises';
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import { basename, dirname, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import type { PersonalEvent, PersonalTask, PersonalWatchGrant } from '../../personal/contracts.js';
import type { PersonalStore } from './store.js';
import type { PersonalWatchRunContext } from './runtime.js';

const MAX_BYTES = 512 * 1024;
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.rst', '.log', '.json', '.jsonl', '.csv', '.tsv',
  '.yaml', '.yml', '.xml', '.ini', '.cfg', '.conf', '.toml', '.ts', '.tsx',
  '.js', '.jsx', '.mjs', '.cjs', '.py', '.java', '.c', '.h', '.cpp', '.hpp',
  '.cs', '.go', '.rs', '.rb', '.php', '.swift', '.kt', '.sql', '.html', '.htm',
  '.css', '.scss', '.svg', '.sh', '.bat', '.ps1', '.pl',
]);
const SECRET_NAME = /(?:^|[.\-_])(env|credentials?|secrets?|tokens?|passwords?|id_rsa|id_ed25519|id_dsa|id_ecdsa|known_hosts|netrc|npmrc|pypirc|keystore|wallet|kubeconfig|aws_|gcloud|htpasswd)(?:$|[.\-_])|\.(?:pem|key|p12|pfx|kdbx?|asc|gpg|der|jks|keystore|sqlite3?|db|ntds|sam)$/i;
const PROTECTED_SEGMENT = /^(?:\..*|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|auth|appdata|windows|program files(?: \(x86\))?|programdata|system volume information|\$recycle\.bin)$/i;

interface FileMetadata {
  readonly canonicalPath: string;
  readonly parentPath: string;
  readonly parentIdentity: string;
  readonly fingerprint: string;
  readonly size: number;
  readonly modifiedAt: string;
}
interface ActiveWatch {
  readonly botId: string;
  readonly taskId: string;
  readonly grantId: string;
  readonly generation: number;
  watcher: FSWatcher;
  debounce: ReturnType<typeof setTimeout> | null;
  processing: boolean;
  dirty: boolean;
}

export interface PersonalFileWatchesDeps {
  readonly store: PersonalStore;
  readonly emit: (event: PersonalEvent) => void;
  readonly watchFactory?: typeof fsWatch;
  readonly debounceMs?: number;
  readonly now?: () => number;
  readonly runFollowUp?: (turnId: string, context: PersonalWatchRunContext) => Promise<void>;
  readonly cancelFollowUp?: (botId: string, turnId: string) => Promise<void>;
}

export interface PersonalFileWatchDiagnosticStats {
  readonly activeWatches: number;
  readonly metadataProbes: number;
  readonly events: number;
}

/** Main-process owner for one exact, native-picker-selected file per task. */
export class PersonalFileWatches {
  private updateWorkCount = 0;
  /** Synchronous updater snapshot; pending approvals and stop settlement remain busy. */
  hasUpdateWork(): boolean { return this.updateWorkCount > 0 || this.reconcilePromise !== null || this.draining || this.followUps.size > 0 || [...this.active.values()].some(w => w.processing || w.debounce !== null); }

  private readonly active = new Map<string, ActiveWatch>();
  private readonly generations = new Map<string, number>();
  private reconcilePromise: Promise<void> | null = null;
  private reconcileAgain = false;
  private lastReconcileAt = 0;
  private disposed = false;
  private metadataProbeCount = 0;
  private eventCount = 0;
  private readonly followUps = new Map<string, { botId: string; turnId: string }>();
  private draining = false;

  constructor(private readonly deps: PersonalFileWatchesDeps) {}

  /** Bounded counters for diagnostics; contains no paths or file metadata. */
  diagnosticStats(): PersonalFileWatchDiagnosticStats {
    return { activeWatches: this.active.size, metadataProbes: this.metadataProbeCount, events: this.eventCount };
  }

  /**
   * Call only with the path returned by the main-process native picker. The
   * picker boundary is enforced by IPC; renderer input never supplies a path.
   */
  async create(botId: string, prompt: string, pickedPath: string, contentFollowUp = false): Promise<Awaited<ReturnType<PersonalStore['createWatchTask']>>> {
    const releaseUpdateWork = updateWorkAdmission.enter();
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const before = await this.deps.store.committedSnapshot();
    const bot = before.bots.find((item) => item.id === botId);
    if (!bot?.enabled || bot.archivedAt !== null) throw new Error('WATCH_BOT_UNAVAILABLE');
    const conversation = before.conversations.find(c => c.botId === botId);
    if (contentFollowUp && (!this.deps.runFollowUp || !conversation || bot.engine.kind !== 'provider' || bot.engine.providerId !== 'muse'))
      throw new Error('Content follow-ups currently require a Muse bot with a verified no-tool reporting connection. Metadata watching remains available.');
    // All filesystem probes happen only after checking current task-owner
    // eligibility in committed Personal state.
    const metadata = await inspectFile(pickedPath, undefined, undefined, () => !this.disposed, () => { this.metadataProbeCount++; });
    const at = new Date(this.deps.now?.() ?? Date.now()).toISOString();
    const grant: PersonalWatchGrant = {
      grantId: randomUUID(),
      path: metadata.canonicalPath,
      displayName: basename(metadata.canonicalPath),
      parentPath: metadata.parentPath,
      parentIdentity: metadata.parentIdentity,
      fingerprint: metadata.fingerprint,
      size: metadata.size,
      modifiedAt: metadata.modifiedAt,
      state: 'watching',
      error: null,
      observedAt: at,
      ...(contentFollowUp ? {followUp: {
        mode: 'content-summary' as const, botRevision: bot.revision, conversationId: conversation!.botId,
        expiresAt: new Date(Date.parse(at) + 30 * 60_000).toISOString(),
        notBefore: new Date(Date.parse(at) + 90_000).toISOString(), maxCalls: 3, calls: 0,
        observedRevision: null, deliveredRevision: null, pending: null, attemptedRevisions: [], outcome: 'pending' as const,
      }} : {}),
    };
    const detail = await this.deps.store.createWatchTask(botId, prompt, grant);
    const task = detail.tasks.find((item) => item.type === 'watch' && item.watchGrant?.grantId === grant.grantId);
    if (task) await this.arm(task, false);
    return await (this.deps.store.detail(botId));
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Rebuild watchers at startup and reconcile changes missed while offline. */
  async reconcile(): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.disposed) return;
    if (this.reconcilePromise) {
      this.reconcileAgain = true;
      return await (this.reconcilePromise);
    }
    const work = (async () => {
      do {
        this.reconcileAgain = false;
        await this.reconcileOnce();
      } while (this.reconcileAgain && !this.disposed);
    })();
    this.reconcilePromise = work;
    try { await work; }
    finally { if (this.reconcilePromise === work) this.reconcilePromise = null; }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  /** Existing 30-second scheduler tick calls this; filesystem reconciliation is at most every 5 minutes. */
  async reconcileIfDue(): Promise<void> {
    const now = this.deps.now?.() ?? Date.now();
    if (this.disposed || now - this.lastReconcileAt < 5 * 60_000) return;
    this.lastReconcileAt = now;
    await this.reconcile();
  }

  /** Close synchronously and fence callbacks before the caller persists pause/delete. */
  disarm(taskId: string): void {
    this.generations.set(taskId, (this.generations.get(taskId) ?? 0) + 1);
    const followUp = this.followUps.get(taskId);
    if (followUp) void this.deps.cancelFollowUp?.(followUp.botId, followUp.turnId).catch(() => undefined);
    const current = this.active.get(taskId);
    if (!current) return;
    this.active.delete(taskId);
    this.close(current);
  }

  async revoke(botId: string, taskId: string): Promise<void> {
    this.disarm(taskId);
    await this.deps.store.revokeWatch(botId, taskId);
    this.emit({ type: 'conversation', botId });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const taskId of [...this.active.keys()]) this.disarm(taskId);
  }

  private async reconcileOnce(): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    const snapshot = await this.deps.store.committedSnapshot();
    const desired = new Set<string>();
    for (const task of snapshot.tasks) {
      if (task.type !== 'watch' || !task.enabled || !task.watchGrant?.path || task.watchGrant.state === 'revoked') continue;
      const bot = snapshot.bots.find((item) => item.id === task.botId);
      if (!bot?.enabled || bot.archivedAt !== null) continue;
      const follow = task.watchGrant.followUp;
      if (follow && (follow.botRevision !== bot.revision || Date.parse(follow.expiresAt) <= (this.deps.now?.() ?? Date.now()))) {
        this.disarm(task.id);
        if (Date.parse(follow.expiresAt) <= (this.deps.now?.() ?? Date.now())) await this.deps.store.settleWatchFollowUp(task.botId,task.id,task.watchGrant.grantId,'expired');
        else {
          await this.deps.store.updateTask({botId:task.botId,taskId:task.id,enabled:false});
          await this.deps.store.watchState(task.botId,task.id,task.watchGrant.grantId,'error','Bot settings changed. Authorize a new content follow-up grant.');
        }
        continue;
      }
      desired.add(task.id);
      await this.arm(task, task.watchGrant.state === 'paused');
    }
    for (const taskId of [...this.active.keys()]) if (!desired.has(taskId)) this.disarm(taskId);
    this.lastReconcileAt = this.deps.now?.() ?? Date.now();
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private async arm(task: PersonalTask, baseline: boolean): Promise<void> {
    const grant = task.watchGrant;
    if (this.disposed || !task.enabled || task.type !== 'watch' || !grant?.path || grant.state === 'revoked') return;
    const existing = this.active.get(task.id);
    if (existing?.grantId === grant.grantId && existing.generation === this.generation(task.id)) {
      await this.process(existing, baseline);
      return;
    }
    this.disarm(task.id);
    const generation = this.generation(task.id);
    const live = await this.currentTask(task.botId, task.id, grant.grantId, generation);
    if (!live) return;
    let metadata: FileMetadata;
    try {
      metadata = await inspectFile(grant.path, grant.parentIdentity, grant.parentPath, () => this.isCurrent(task.id, generation), () => { this.metadataProbeCount++; });
    } catch (error) {
      if (!this.isCurrent(task.id, generation)) return;
      const missing = isMissing(error);
      await this.deps.store.watchState(task.botId, task.id, grant.grantId, missing ? 'offline' : 'error', missing ? 'Selected file is temporarily unavailable.' : 'Selected path no longer matches its grant.').catch(() => undefined);
      return;
    }
    if (!this.isCurrent(task.id, generation) || !await this.currentTask(task.botId, task.id, grant.grantId, generation)) return;
    let watcher: FSWatcher;
    try {
      watcher = (this.deps.watchFactory ?? fsWatch)(metadata.parentPath, { persistent: false }, (_event, filename) => {
        this.eventCount++;
        if (filename !== null && filename !== undefined) {
          const name = Buffer.isBuffer(filename) ? filename.toString() : String(filename);
          if (name.toLowerCase() !== basename(metadata.canonicalPath).toLowerCase()) return;
        }
        this.queue(this.active.get(task.id));
      });
    } catch {
      if (this.isCurrent(task.id, generation)) await this.deps.store.watchState(task.botId, task.id, grant.grantId, 'error', 'File watch could not be started.').catch(() => undefined);
      return;
    }
    const record: ActiveWatch = {
      botId: task.botId,
      taskId: task.id,
      grantId: grant.grantId,
      generation,
      watcher,
      debounce: null,
      processing: false,
      dirty: false,
    };
    this.active.set(task.id, record);
    watcher.on('error', () => {
      if (!this.isCurrent(task.id, generation)) return;
      const releaseUpdateWork = updateWorkAdmission.tryEnter();
      if (!releaseUpdateWork) return;
      this.disarm(task.id);
      void this.deps.store.watchState(task.botId, task.id, grant.grantId, 'error', 'File watch stopped unexpectedly.').catch(() => undefined).finally(releaseUpdateWork);
    });
    const noticed = await this.observe(record, metadata, baseline);
    if (!noticed && this.isCurrent(task.id, generation))
      await this.deps.store.watchState(task.botId, task.id, grant.grantId, 'watching', null).catch(() => undefined);
  }

  private queue(record: ActiveWatch | undefined): void {
    if (!record || !this.isCurrent(record.taskId, record.generation)) return;
    record.dirty = true;
    if (record.debounce !== null) clearTimeout(record.debounce);
    const timer = setTimeout(() => {
      record.debounce = null;
      const releaseUpdateWork = updateWorkAdmission.tryEnter();
      if (!releaseUpdateWork) return;
      void this.process(record, false).catch(() => this.failContent(record,'File observation failed. Pause and resume to retry.')).catch(() => undefined).finally(releaseUpdateWork);
    }, this.deps.debounceMs ?? 250);
    (timer as unknown as { unref?: () => void }).unref?.();
    record.debounce = timer;
  }

  private async process(record: ActiveWatch, baseline: boolean): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (!this.isCurrent(record.taskId, record.generation)) return;
    if (record.processing) { record.dirty = true; return; }
    record.processing = true;
    try {
      do {
        record.dirty = false;
        // Re-read latest Personal state before any file metadata operation.
        const task = await this.currentTask(record.botId, record.taskId, record.grantId, record.generation);
        if (!task) { this.disarm(record.taskId); return; }
        const grant = task.watchGrant!;
        if (grant.state === 'paused') baseline = true;
        let metadata: FileMetadata;
        try {
          metadata = await inspectFile(grant.path, grant.parentIdentity, grant.parentPath, () => this.isCurrent(record.taskId, record.generation), () => { this.metadataProbeCount++; });
        } catch (error) {
          if (!this.isCurrent(record.taskId, record.generation)) return;
          if (isMissing(error)) {
            await this.deps.store.watchState(record.botId, record.taskId, record.grantId, 'offline', 'Selected file is temporarily unavailable.').catch(() => undefined);
            continue;
          }
          this.disarm(record.taskId);
          await this.deps.store.watchState(record.botId, record.taskId, record.grantId, 'error', 'Selected path no longer matches its grant.').catch(() => undefined);
          return;
        }
        if (!this.isCurrent(record.taskId, record.generation)) return;
        const noticed = await this.observe(record, metadata, baseline);
        baseline = false;
        if (!noticed && this.isCurrent(record.taskId,record.generation)) await this.deps.store.watchState(record.botId, record.taskId, record.grantId, 'watching', null).catch(() => undefined);
      } while (record.dirty && this.isCurrent(record.taskId, record.generation));
    } finally {
      record.processing = false;
    }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private async observe(record: ActiveWatch, metadata: FileMetadata, baseline: boolean): Promise<boolean> {
    if (!this.isCurrent(record.taskId, record.generation)) return false;
    const message = await this.deps.store.observeWatch(record.botId, record.taskId, record.grantId, {
      fingerprint: metadata.fingerprint,
      size: metadata.size,
      modifiedAt: metadata.modifiedAt,
      ...(baseline ? { baseline: true } : {}),
    }, () => this.isCurrent(record.taskId, record.generation)).catch(() => null);
    if (message && this.isCurrent(record.taskId, record.generation)) this.emit({ type: 'conversation', botId: record.botId });
    const task = await this.currentTask(record.botId, record.taskId, record.grantId, record.generation);
    if (task?.watchGrant?.followUp) {
      try {
        const content = await this.readContent(record, metadata);
        if (content) await this.deps.store.observeWatchContent(record.botId, record.taskId, record.grantId, content.revision, () => this.isCurrent(record.taskId, record.generation));
        else if (this.isCurrent(record.taskId,record.generation)) await this.failContent(record,'The selected file is unavailable or exceeds the 16 KiB content limit.');
      } catch { await this.failContent(record,'Content could not be safely read as UTF-8 text. Recheck the file, then resume.'); }
    }
    return message !== null;
  }

  /** Existing scheduler drives this. No model polling, retry loop or renderer timer. */
  async drainFollowUps(): Promise<void> {
    const releaseUpdateWork = updateWorkAdmission.tryEnter();
    if (!releaseUpdateWork) return;
    this.updateWorkCount = (this.updateWorkCount ?? 0) + 1;
    try {

    if (this.disposed || this.draining || !this.deps.runFollowUp) return;
    this.draining = true;
    try {
      const data = await this.deps.store.committedSnapshot();
      for (const task of data.tasks) {
        const grant = task.watchGrant, follow = grant?.followUp;
        if (!task.enabled || task.localOnlyPrompt || !grant || !follow) continue;
        const now = this.deps.now?.() ?? Date.now();
        if (now >= Date.parse(follow.expiresAt)) {
          this.disarm(task.id);
          await this.deps.store.settleWatchFollowUp(task.botId, task.id, grant.grantId, 'expired');
          this.emit({type:'task',botId:task.botId,taskId:task.id});
          continue;
        }
        if (!follow.pending || follow.calls >= follow.maxCalls || now < Date.parse(follow.notBefore) || this.followUps.has(task.id)) continue;
        if (data.turns.some(t => t.botId === task.botId && ['queued','running','waiting-approval','stopping'].includes(t.status))) continue;
        const record = this.active.get(task.id);
        if (!record || !await this.currentTask(record.botId, record.taskId, record.grantId, record.generation)) continue;
        let metadata: FileMetadata, content: {text:string;revision:string} | null;
        try {
          metadata = await inspectFile(grant.path, grant.parentIdentity, grant.parentPath, () => this.isCurrent(task.id, record.generation));
          content = await this.readContent(record, metadata);
        } catch { continue; }
        if (!content) continue;
        if (content.revision !== follow.pending.revision) {
          await this.deps.store.observeWatchContent(task.botId, task.id, grant.grantId, content.revision, () => this.isCurrent(task.id, record.generation));
          continue;
        }
        const ref = {taskId:task.id,grantId:grant.grantId,revision:content.revision,botRevision:follow.botRevision,conversationId:follow.conversationId};
        const isCurrent = () => this.isCurrent(task.id, record.generation);
        const validate = async () => {
          if (!isCurrent() || !await this.deps.store.validateWatchSource(task.botId, ref)) throw new Error('Monitoring authority changed.');
          const current = await inspectFile(grant.path, grant.parentIdentity, grant.parentPath, isCurrent);
          if (current.fingerprint !== metadata.fingerprint || !isCurrent() || !await this.deps.store.validateWatchSource(task.botId, ref)) throw new Error('Monitoring source changed before dispatch or delivery.');
        };
        try {
          await validate();
          const {turn} = await this.deps.store.beginTurn({botId:task.botId,text:`Monitoring update · ${grant.displayName} · observed ${follow.pending.observedAt}`,
            clientRequestId:`watch-${createHash('sha256').update(`${grant.grantId}:${content.revision}`).digest('hex')}`,source:'task',taskId:task.id,watchSource:ref,stillCurrent:isCurrent});
          this.followUps.set(task.id,{botId:task.botId,turnId:turn.id});
          // The run owns the same per-bot admission as ordinary chat. Other watches coalesce.
          void Promise.resolve().then(() => this.deps.runFollowUp!(turn.id,{sourceName:grant.displayName,sourceAt:follow.pending!.observedAt,revision:content!.revision,text:content!.text,purpose:task.prompt,validate,isCurrent}))
            .then(async () => {
              const settled = this.deps.store.turn(turn.id);
              const latest = (await this.deps.store.committedSnapshot()).tasks.find(t=>t.id===task.id)?.watchGrant?.followUp;
              if (latest?.deliveredRevision !== content!.revision) await this.deps.store.settleWatchFollowUp(task.botId,task.id,grant.grantId,settled?.status === 'failed' || settled?.status === 'completed' ? 'failed' : 'unknown',turn.id);
            }).catch(() => this.deps.store.settleWatchFollowUp(task.botId,task.id,grant.grantId,'unknown',turn.id))
            .finally(() => {this.followUps.delete(task.id);this.emit({type:'task',botId:task.botId,taskId:task.id});}).catch(() => undefined);
        } catch { /* Busy/revoked/changed: retain pending work without spending a call. */ }
      }
    } finally { this.draining = false; }
  
    } finally { this.updateWorkCount--; releaseUpdateWork(); }
  }

  private async failContent(record: ActiveWatch, reason: string): Promise<void> {
    if (!this.isCurrent(record.taskId,record.generation)) return;
    this.disarm(record.taskId);
    await this.deps.store.updateTask({botId:record.botId,taskId:record.taskId,enabled:false});
    await this.deps.store.watchState(record.botId,record.taskId,record.grantId,'error',reason);
    this.emit({type:'task',botId:record.botId,taskId:record.taskId});
  }

  private async readContent(record: ActiveWatch, metadata: FileMetadata): Promise<{text:string;revision:string} | null> {
    const task = await this.currentTask(record.botId,record.taskId,record.grantId,record.generation);
    if (!task?.watchGrant?.followUp) return null;
    if (metadata.size > 16 * 1024) {
      await this.deps.store.watchState(record.botId,record.taskId,record.grantId,'error','Content follow-ups support text files up to 16 KiB.');
      return null;
    }
    const stillCurrent = () => this.isCurrent(record.taskId,record.generation);
    ensureCurrent(stillCurrent);
    const handle = await open(metadata.canonicalPath,'r');
    try {
      ensureCurrent(stillCurrent);
      const info = await handle.stat();
      if (!info.isFile() || info.nlink > 1 || info.size !== metadata.size || metadataFingerprint(info) !== metadata.fingerprint) throw new Error('WATCH_CONTENT_CHANGED');
      if (!await this.currentTask(record.botId,record.taskId,record.grantId,record.generation)) return null;
      const bytes = Buffer.alloc(16 * 1024 + 1);
      const {bytesRead} = await handle.read(bytes,0,bytes.length,0);
      ensureCurrent(stillCurrent);
      if (bytesRead > 16 * 1024 || metadataFingerprint(await handle.stat()) !== metadata.fingerprint) throw new Error('WATCH_CONTENT_CHANGED');
      const latest = await inspectFile(metadata.canonicalPath,metadata.parentIdentity,metadata.parentPath,stillCurrent);
      if (latest.fingerprint !== metadata.fingerprint || !await this.currentTask(record.botId,record.taskId,record.grantId,record.generation)) return null;
      const raw = bytes.subarray(0,bytesRead), text = new TextDecoder('utf-8',{fatal:true}).decode(raw);
      if (text.includes('\0')) throw new Error('WATCH_TEXT_ONLY');
      return {text,revision:createHash('sha256').update(raw).digest('hex')};
    } finally {await handle.close();}
  }

  private async currentTask(botId: string, taskId: string, grantId: string, generation: number): Promise<PersonalTask | null> {
    if (!this.isCurrent(taskId, generation) || this.disposed) return null;
    const snapshot = await this.deps.store.committedSnapshot().catch(() => null);
    if (!snapshot || !this.isCurrent(taskId, generation)) return null;
    const task = snapshot.tasks.find((item) => item.id === taskId && item.botId === botId);
    const bot = snapshot.bots.find((item) => item.id === botId);
    if (!task?.enabled || task.type !== 'watch' || !bot?.enabled || bot.archivedAt !== null || task.watchGrant?.grantId !== grantId || !task.watchGrant.path || task.watchGrant.state === 'revoked') return null;
    const follow = task.watchGrant.followUp;
    if (follow && (bot.revision !== follow.botRevision || Date.parse(follow.expiresAt) <= (this.deps.now?.() ?? Date.now()) || !snapshot.conversations.some(c => c.botId === botId && c.botId === follow.conversationId))) return null;
    return task;
  }

  private generation(taskId: string): number { return this.generations.get(taskId) ?? 0; }
  private isCurrent(taskId: string, generation: number): boolean {
    // A not-yet-attached record is current during its first validation. Every
    // disarm/replacement advances the generation, fencing all queued work.
    return !this.disposed && this.generation(taskId) === generation;
  }
  private close(record: ActiveWatch): void {
    if (record.debounce !== null) clearTimeout(record.debounce);
    record.debounce = null;
    record.watcher.close();
  }
  private emit(event: PersonalEvent): void { try { this.deps.emit(event); } catch { /* observer isolation */ } }
}

async function inspectFile(path: string, expectedParentIdentity?: string, expectedParentPath?: string, stillCurrent: () => boolean = () => true, onMetadataProbe: () => void = () => undefined): Promise<FileMetadata> {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024 || path.includes('\0') || !isAbsolute(path)) throw new Error('WATCH_PATH_DENIED');
  if (process.platform === 'win32' && (path.startsWith('\\\\') || path.startsWith('//') || path.startsWith('\\?\\') || path.startsWith('\\.\\'))) throw new Error('WATCH_PATH_DENIED');
  const rawParts = path.split(/[\\/]+/);
  if (rawParts.some(part => part === '.' || part === '..')) throw new Error('WATCH_PATH_DENIED');
  const lexical = resolve(path);
  const root = parse(lexical).root;
  const parts = relative(root, lexical).split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..' || part.includes(':') || /[<>"|?*]/.test(part) || PROTECTED_SEGMENT.test(part) || SECRET_NAME.test(part)) || SECRET_NAME.test(basename(lexical)) || !TEXT_EXT.has(extname(lexical).toLowerCase())) throw new Error('WATCH_PATH_DENIED');

  // Check every path component; Windows junctions surface as symbolic links
  // through lstat. Also compare both real paths to their lexical spellings.
  let current = root;
  const components = [current, ...parts.map(part => { current = resolve(current, part); return current; })];
  for (let index = 0; index < components.length; index++) {
    ensureCurrent(stillCurrent);
    const component = components[index]!;
    onMetadataProbe();
    const info = await lstat(component);
    ensureCurrent(stillCurrent);
    if (info.isSymbolicLink()) throw new Error('WATCH_LINK_DENIED');
    const isLeaf = index === components.length - 1;
    if (isLeaf ? !info.isFile() : !info.isDirectory()) throw new Error('WATCH_FILE_DENIED');
  }
  ensureCurrent(stillCurrent);
  onMetadataProbe();
  const canonicalPath = await realpath(lexical);
  ensureCurrent(stillCurrent);
  if (!samePath(canonicalPath, lexical)) throw new Error('WATCH_LINK_DENIED');
  onMetadataProbe();
  const parentPath = await realpath(dirname(lexical));
  ensureCurrent(stillCurrent);
  if (!samePath(parentPath, dirname(lexical))) throw new Error('WATCH_LINK_DENIED');
  if (expectedParentPath && !samePath(parentPath, expectedParentPath)) throw new Error('WATCH_PARENT_CHANGED');
  onMetadataProbe();
  const parentInfo = await lstat(parentPath);
  ensureCurrent(stillCurrent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('WATCH_PARENT_CHANGED');
  const parentIdentity = identity(parentInfo.dev, parentInfo.ino);
  if (expectedParentIdentity && parentIdentity !== expectedParentIdentity) throw new Error('WATCH_PARENT_CHANGED');
  onMetadataProbe();
  const fileInfo = await lstat(canonicalPath);
  ensureCurrent(stillCurrent);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.nlink > 1 || fileInfo.size < 0 || fileInfo.size > MAX_BYTES) throw new Error('WATCH_FILE_DENIED');
  const modifiedAt = fileInfo.mtime.toISOString();
  const fingerprint = metadataFingerprint(fileInfo);
  return { canonicalPath, parentPath, parentIdentity, fingerprint, size: fileInfo.size, modifiedAt };
}

function metadataFingerprint(fileInfo: import('node:fs').Stats): string {
  return createHash('sha256').update(JSON.stringify([
    fileInfo.size,
    fileInfo.mtimeMs,
    fileInfo.ctimeMs,
    fileInfo.dev,
    fileInfo.ino,
  ])).digest('hex');
}

function ensureCurrent(stillCurrent: () => boolean): void {
  if (!stillCurrent()) throw new Error('WATCH_GENERATION_CANCELLED');
}

function identity(dev: number, ino: number): string { return `${dev}:${ino}`; }
function isMissing(error: unknown): boolean { return !!error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function samePath(a: string, b: string): boolean {
  const x = resolve(a).replace(/[\\/]+$/, '') || sep;
  const y = resolve(b).replace(/[\\/]+$/, '') || sep;
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
