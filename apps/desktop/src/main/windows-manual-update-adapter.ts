import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ManualUpdateAdapter, RestartInterlock, UpdateQualification, UpdateQuarantine } from './app-updates.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
import { compareUpdateVersions, stableUpdateVersion } from './github-update-discovery.js';

type InstalledIdentity = ManualUpdateAdapter['identity'];
/** Installed MAIN capabilities, never renderer/profile/environment configuration.
 * No permissive fallback exists. The owner-qualified Windows implementation must
 * enforce protected ACLs, inspect the complete package and actual Authenticode
 * chain, and hold global work admission until the native restart dispatch.
 * Test substitutes are synthetic; passing them does not qualify a Windows install. */
export interface InstalledUpdateNativeCapabilities {
  assertProtectedDirectory(directory: string): void;
  assertProtectedDirectoryAsync?(directory: string): Promise<void>;
  actionable(): boolean;
  /** Physical install liveness for the committed normal-shutdown boundary,
   * where the MAIN admission/actionable gate has legitimately ended. When
   * absent the automatic exit-apply path is unavailable (manual path kept). */
  closingActionable?(): boolean;
  /** current retains full physical liveness at security boundaries. lease, if
   * supplied, is cancellation only and grants no qualification/dispatch authority. */
  qualifyPackage(file: string, receipt: AuthenticatedUpdateMetadata, current: () => boolean, lease?: () => boolean): Promise<UpdateQualification>;
  acquireRestartLock(current: () => boolean): Promise<Pick<RestartInterlock, 'snapshot' | 'flush' | 'release'>>;
  /** Must dispatch synchronously under the supplied live lock. It must recheck
   * current at its actual OS side effect and must not leave next-launch apply
   * state. No Electron autoUpdater/checkForUpdates/quitAndInstall is permitted. */
  dispatchManualInstall(file: string, qualification: UpdateQualification, current: () => boolean, finalAuthorization?: () => void): void | Promise<void>;
  /** Automatic-path apply at the committed normal-shutdown boundary. Must
   * perform the same final physical/identity/hash revalidation as
   * dispatchManualInstall before returning the dispatch commit closure;
   * the caller invokes it exactly once at the shutdown commit point. The
   * helper applies without relaunching so the next normal launch runs the
   * new version. */
  prepareExitInstall?(file: string, qualification: UpdateQualification, current: () => boolean): () => void;
}
export interface WindowsManualUpdateOptions {
  readonly identity: InstalledIdentity;
  /** Existing installer-provisioned protected directory outside owner profiles. */
  readonly directory: string;
  readonly maxArtifactBytes: number;
  readonly native: InstalledUpdateNativeCapabilities;
}
type Download = { directory: string; file: string; fd?: number; bytes: number; busy: boolean; qualified?: UpdateQualification; discarded: boolean; current: () => boolean };
type Prepared = { directory: string; file: string; receiptFile: string; qualification: UpdateQualification; current: () => boolean };
const exact = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fingerprint = (q: UpdateQualification) => JSON.stringify({ sha256: q.sha256, version: q.version,
  certificateSha256: q.certificateSha256, packageId: q.packageId, platform: q.platform, arch: q.arch, channel: q.channel });

/** Real disk staging and manual restart orchestration. This class never runs an
 * installer by itself; only an explicitly supplied qualified native capability
 * can perform that final side effect after the controller's second consent. */
export class WindowsManualUpdateAdapter implements ManualUpdateAdapter {
  readonly manualQuarantine = true as const;
  readonly autoApplyOnLaunch = false as const;
  readonly identity: InstalledIdentity;
  private readonly root: string;
  private readonly native: InstalledUpdateNativeCapabilities;
  private readonly cap: number;
  private readonly qualified = new WeakMap<UpdateQualification, Download>();
  private readonly prepared = new Map<string, Prepared>();
  private download?: Download;
  private lockHeld = false;
  private dispatched = false;
  private ready?: Promise<void>;
  private initialized = false;

  constructor(options: WindowsManualUpdateOptions) {
    this.identity = Object.freeze({ ...options.identity });
    this.native = options.native;
    this.cap = options.maxArtifactBytes;
    const i = this.identity;
    if (!i || i.installed !== true || !stableUpdateVersion(i.version) || !/^[A-Za-z0-9_-]{1,128}$/.test(i.installationId) ||
        i.packageId !== 'muse_code_desktop_windows' || i.platform !== 'win32' || i.arch !== 'x64' || i.channel !== 'stable' ||
        !/^[a-f0-9]{64}$/.test(i.certificateSha256) || !path.isAbsolute(options.directory) ||
        !Number.isSafeInteger(this.cap) || this.cap <= 0 || this.cap > 2 * 1024 ** 3 ||
        !this.native || ['assertProtectedDirectory','actionable','qualifyPackage','acquireRestartLock','dispatchManualInstall'].some(k => typeof (this.native as unknown as Record<string, unknown>)[k] !== 'function'))
      throw Error('installed-update-capability-invalid');
    this.root = path.resolve(options.directory);
    this.confined(this.root, true);
    if (this.native.assertProtectedDirectoryAsync) {
      this.ready = this.native.assertProtectedDirectoryAsync(this.root).then(() => { this.initialized = true; });
      void this.ready.catch(() => undefined);
    } else { this.native.assertProtectedDirectory(this.root); this.initialized = true; }
  }

  actionable(): boolean {
    if (this.native.assertProtectedDirectoryAsync) return this.initialized && this.live();
    try { this.native.assertProtectedDirectory(this.root); return this.live(); } catch { return false; }
  }
  async actionableAsync(): Promise<boolean> {
    try { await this.protectedAsync(); return this.live(); } catch { return false; }
  }
  private async protectedAsync(): Promise<void> {
    await this.ready;
    if (this.native.assertProtectedDirectoryAsync) await this.native.assertProtectedDirectoryAsync(this.root);
    else this.native.assertProtectedDirectory(this.root);
  }
  /** Filesystem/lease checks stay cheap per chunk. Native ACL attestation runs
   * at each authority phase, including the public actionable probe. */
  private live(): boolean {
    try { this.confined(this.root, true); return !this.dispatched && this.native.actionable() === true; } catch { return false; }
  }
  private check(current: () => boolean): void {
    if (!current() || !this.live()) throw Error('installed-update-stale');
  }
  private confined(target: string, directory: boolean): fs.Stats {
    const relative = path.relative(this.root, target);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw Error('installed-update-path');
    for (let cursor = path.dirname(target);; cursor = path.dirname(cursor)) {
      const info = fs.lstatSync(cursor);
      if (!info.isDirectory() || info.isSymbolicLink()) throw Error('installed-update-link');
      if (cursor === path.dirname(cursor)) break;
    }
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) throw Error('installed-update-link');
    return stat;
  }
  private fileHash(file: string): { bytes: number; sha256: string; sha1: string } {
    const before = this.confined(file, false);
    if (before.size > this.cap) throw Error('installed-update-size');
    const fd = fs.openSync(file, 'r');
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev) throw Error('installed-update-file-replaced');
      const hash = createHash('sha256'), sha1 = createHash('sha1'), buffer = Buffer.alloc(64 * 1024); let bytes = 0;
      while (true) { const count = fs.readSync(fd, buffer, 0, buffer.length, null); if (!count) break; bytes += count; if (bytes > this.cap) throw Error('installed-update-size'); hash.update(buffer.subarray(0,count)); sha1.update(buffer.subarray(0,count)); }
      const after = fs.fstatSync(fd), named = this.confined(file, false);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1 ||
          named.ino !== after.ino || named.dev !== after.dev || named.size !== after.size || named.mtimeMs !== after.mtimeMs || bytes !== after.size) throw Error('installed-update-file-changed');
      return { bytes, sha256: hash.digest('hex'), sha1: sha1.digest('hex').toUpperCase() };
    } finally { fs.closeSync(fd); }
  }
  private matches(file: string, q: UpdateQualification, bytes?: number): void {
    const found = this.fileHash(file);
    if (found.sha256 !== q.sha256 || bytes !== undefined && found.bytes !== bytes) throw Error('installed-update-integrity');
  }
  private validQualification(q: UpdateQualification): boolean {
    return !!q && /^[a-f0-9]{64}$/.test(q.sha256) && stableUpdateVersion(q.version) && compareUpdateVersions(q.version, this.identity.version) > 0 &&
      q.certificateSha256 === this.identity.certificateSha256 && q.packageId === this.identity.packageId && q.platform === 'win32' && q.arch === 'x64' && q.channel === 'stable';
  }

  async quarantine(current: () => boolean): Promise<UpdateQuarantine> {
    this.check(current);
    await this.protectedAsync(); this.check(current);
    if (this.download && !this.download.discarded) throw Error('installed-update-download-busy');
    const directory = path.join(this.root, 'quarantine-' + randomUUID());
    fs.mkdirSync(directory, { mode: 0o700 });
    this.confined(directory, true); this.check(current);
    const file = path.join(directory, 'download.pending');
    const d: Download = { directory, file, fd: fs.openSync(file, 'wx', 0o600), bytes: 0, busy: false, discarded: false, current };
    this.download = d;
    const close = () => { if (d.fd !== undefined) { const fd=d.fd;d.fd=undefined;try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);} } };
    return {
      write: async bytes => {
        this.check(current);
        if (d.discarded || d.busy || d.qualified || d.fd === undefined || !(bytes instanceof Uint8Array) || !bytes.byteLength || d.bytes + bytes.byteLength > this.cap) throw Error('installed-update-write');
        const stat = this.confined(d.file, false), opened = fs.fstatSync(d.fd);
        if (stat.ino !== opened.ino || stat.dev !== opened.dev || stat.size !== d.bytes || opened.nlink !== 1) throw Error('installed-update-file-replaced');
        let offset = 0;
        while (offset < bytes.byteLength) { const wrote = fs.writeSync(d.fd, bytes, offset, bytes.byteLength - offset); if (!wrote) throw Error('installed-update-short-write'); offset += wrote; }
        d.bytes += bytes.byteLength;
      },
      qualify: async (receipt, valid) => {
        this.check(current); this.check(valid);
        await this.protectedAsync(); this.check(current); this.check(valid);
        if (d.discarded || d.busy || d.qualified || d.fd === undefined) throw Error('installed-update-qualification-state');
        const descriptor = structuredClone(receipt.descriptor), expected = { ...descriptor, certificateSha256: this.identity.certificateSha256 };
        if (!this.validQualification(expected) || !Number.isSafeInteger(descriptor.artifactBytes) || descriptor.artifactBytes <= 0 || descriptor.artifactBytes > this.cap || descriptor.artifactBytes !== d.bytes) throw Error('installed-update-package-identity');
        d.busy = true;
        try {
          close(); this.matches(d.file, expected, descriptor.artifactBytes);
          const named = path.join(d.directory, `${this.identity.packageId}-${descriptor.version}-full.nupkg`);
          this.check(current); this.check(valid); fs.renameSync(d.file, named); d.file = named;
          const lease = () => current() && valid() && !d.discarded && !this.dispatched;
          const fresh = () => lease() && this.live();
          const result = await this.native.qualifyPackage(d.file, structuredClone(receipt), fresh, lease);
          this.check(fresh);
          if (!this.validQualification(result) || fingerprint(result) !== fingerprint(expected)) throw Error('installed-update-publisher-mismatch');
          this.matches(d.file, expected, descriptor.artifactBytes); this.check(fresh);
          const q = Object.freeze({ sha256: result.sha256, version: result.version, certificateSha256: result.certificateSha256,
            packageId: result.packageId, platform: result.platform, arch: result.arch, channel: result.channel });
          // Keep both original authority callbacks. A later caller cannot turn
          // an earned but revoked qualification into authority with ()=>true.
          d.current = () => current() && valid();
          d.qualified = q; this.qualified.set(q,d); return q;
        } finally { d.busy = false; }
      },
      discard: async () => {
        if (d.discarded) return;
        if (d.busy) throw Error('installed-update-qualification-busy');
        close();
        // Delete only the exact task download we created. Never recurse, follow
        // links, or remove a prepared artifact needed after the consent phase.
        this.confined(d.directory,true);
        const names = fs.readdirSync(d.directory);
        if (names.length !== 1 || names[0] !== path.basename(d.file)) throw Error('installed-update-cleanup-unexpected-entry');
        this.confined(d.file,false); fs.unlinkSync(d.file); fs.rmdirSync(d.directory);
        d.discarded = true; if (this.download === d) this.download = undefined;
      },
    };
  }

  async prepareInstall(q: UpdateQualification, current: () => boolean, accepted?: { readonly metadataSha256: string; readonly expiresAt: number; readonly metadataJson: string; readonly signedEnvelope?: string }): Promise<void> {
    this.check(current);
    await this.protectedAsync(); this.check(current);
    const d = this.qualified.get(q);
    if (!d || d.discarded || d.qualified !== q || !this.validQualification(q)) throw Error('installed-update-unearned-qualification');
    this.check(d.current);
    this.matches(d.file,q,d.bytes); this.check(current);
    if (accepted && (!/^[a-f0-9]{64}$/.test(accepted.metadataSha256) || typeof accepted.metadataJson !== 'string' ||
        Buffer.byteLength(accepted.metadataJson) > 3072 || createHash('sha256').update(accepted.metadataJson).digest('hex') !== accepted.metadataSha256 ||
        !Number.isSafeInteger(accepted.expiresAt) || accepted.signedEnvelope !== undefined &&
        (typeof accepted.signedEnvelope !== 'string' || Buffer.byteLength(accepted.signedEnvelope) > 16384))) throw Error('installed-update-accepted-statement-invalid');
    const directory = path.join(this.root, accepted ? 'accepted-' + accepted.metadataSha256 : 'prepared-' + q.sha256), file = path.join(directory,`${q.packageId}-${q.version}-full.nupkg`), receiptFile = path.join(directory,'prepared.json');
    // The durable record binds this prepared package to the exact accepted
    // signed statement, letting a later launch recognize it locally.
    const record = { schema: 1, installation: this.identity, qualification: JSON.parse(fingerprint(q)), bytes: d.bytes,
      metadataSha256: /^[a-f0-9]{64}$/.test(accepted?.metadataSha256 ?? '') ? accepted!.metadataSha256 : '0'.repeat(64),
      expiresAt: Number.isSafeInteger(accepted?.expiresAt) ? accepted!.expiresAt : 0,
      metadataJson: accepted?.metadataJson ?? null,
      ...(accepted?.signedEnvelope ? { signedEnvelope: accepted.signedEnvelope } : {}),
      manualOnly: true, autoApplyOnLaunch: false };
    if (!fs.existsSync(directory)) { fs.mkdirSync(directory,{mode:0o700}); }
    this.confined(directory,true);
    const allowed = new Set([path.basename(file),'prepared.json','prepared.pending']);
    if (this.directoryNames(directory, 3).some(name => !allowed.has(name))) throw Error('installed-update-preparation-recovery-required');
    if (fs.existsSync(file)) this.matches(file,q,d.bytes);
    else { this.check(current); fs.copyFileSync(d.file,file,fs.constants.COPYFILE_EXCL); const fd=fs.openSync(file,'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } this.matches(file,q,d.bytes); }
    this.check(current);
    if (fs.existsSync(receiptFile)) {
      const stat=this.confined(receiptFile,false);
      if (stat.size>24576 || !exact(JSON.parse(fs.readFileSync(receiptFile,'utf8')),record)) throw Error('installed-update-preparation-conflict');
    } else {
      const pending=path.join(directory,'prepared.pending');
      if (fs.existsSync(pending)) {
        const stat=this.confined(pending,false);
        try { if(stat.size>24576 || !exact(JSON.parse(fs.readFileSync(pending,'utf8')),record)) throw Error('conflict'); } catch { throw Error('installed-update-preparation-recovery-required'); }
      } else {
        const fd=fs.openSync(pending,'wx',0o600);
        try { fs.writeFileSync(fd,JSON.stringify(record)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      this.check(current); fs.renameSync(pending,receiptFile);
    }
    this.check(current); this.matches(file,q,d.bytes);
    this.check(d.current);
    // Quarantine cleanup is expected after prepare; it must not revoke the
    // separate prepared artifact. Original authority callbacks still apply.
    this.prepared.set(fingerprint(q),{directory,file,receiptFile,qualification:q,current:()=>d.current()&&current()});
  }

  async lockRestart(current: () => boolean): Promise<RestartInterlock> {
    this.check(current);
    await this.protectedAsync(); this.check(current);
    if (this.lockHeld) throw Error('installed-update-restart-busy');
    this.lockHeld = true;
    let lock: Pick<RestartInterlock, 'snapshot' | 'flush' | 'release'>;
    let acquired: typeof lock | undefined;
    try { acquired = await this.native.acquireRestartLock(current); this.check(current); lock=acquired; }
    catch (error) { try{acquired?.release();}finally{this.lockHeld=false;}throw error; }
    let released=false, sent=false;
    const check=()=>{this.check(current);if(released||sent)throw Error('installed-update-lock-stale');};
    return {
      snapshot:()=>{check();return {...lock.snapshot()};},
      flush:async()=>{check();const result=await lock.flush();check();return result;},
      restartNow:(q,finalAuthorization)=>{
        check();const prepared=this.prepared.get(fingerprint(q));
        if(!prepared||!this.validQualification(q))throw Error('installed-update-not-prepared');
        this.check(prepared.current);
        this.matches(prepared.file,q);const stat=this.confined(prepared.receiptFile,false);
        if(stat.size>24576)throw Error('installed-update-preparation-conflict');
        const record=JSON.parse(fs.readFileSync(prepared.receiptFile,'utf8'));
        if(!exact(record.installation,this.identity)||fingerprint(record.qualification)!==fingerprint(q)||record.manualOnly!==true||record.autoApplyOnLaunch!==false)throw Error('installed-update-preparation-conflict');
        check();this.check(prepared.current);
        // The native capability owns final safe-shutdown/installer dispatch;
        // unlike the injected lock's generic method it receives exact bytes.
        const send=()=>{
          check();this.check(prepared.current);
          const result=this.native.dispatchManualInstall(prepared.file,Object.freeze({...q}),()=>!released&&!sent&&current()&&prepared.current()&&this.live(),finalAuthorization);
          const finish=()=>{sent=true;this.dispatched=true;};
          if(result) return result.then(finish);
          finish();
        };
        if(this.native.assertProtectedDirectoryAsync) return this.protectedAsync().then(send);
        this.native.assertProtectedDirectory(this.root);return send();
      },
      release:()=>{if(!released){released=true;this.lockHeld=false;lock.release();}},
    };
  }

  /** Reads and validates one prepared-<sha256> directory. Returns null for any
   * tampered, partial or foreign entry; evidence is preserved, never deleted. */
  private loadPrepared(name: string): { file: string; receiptFile: string; qualification: UpdateQualification; record: { metadataSha256: string; expiresAt: number } } | null {
    try {
      const directory = path.join(this.root, name), receiptFile = path.join(directory, 'prepared.json');
      this.confined(directory, true);
      const names = this.directoryNames(directory, 3);
      const stat = this.confined(receiptFile, false);
      if (stat.size > 24576) return null;
      const record = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
      const q = record?.qualification;
      if (!q || typeof q !== 'object' || !exact(record.installation, this.identity) || record.manualOnly !== true ||
          record.autoApplyOnLaunch !== false || !/^[a-f0-9]{64}$/.test(record.metadataSha256) || !Number.isSafeInteger(record.expiresAt)) return null;
      const qualification = Object.freeze({ sha256: q.sha256, version: q.version, certificateSha256: q.certificateSha256,
        packageId: q.packageId, platform: q.platform, arch: q.arch, channel: q.channel }) as UpdateQualification;
      if (!this.validQualification(qualification)) return null;
      // The ledger pins the exact signed statement, not an editable receipt's
      // claimed digest. Recompute that digest and bind every package identity
      // field before trusting a preparation after process restart.
      if (typeof record.metadataJson !== 'string' || Buffer.byteLength(record.metadataJson) > 3072 ||
          createHash('sha256').update(record.metadataJson).digest('hex') !== record.metadataSha256) return null;
      const metadata = JSON.parse(record.metadataJson);
      if (metadata.sha256 !== qualification.sha256 || metadata.version !== qualification.version ||
          metadata.packageId !== qualification.packageId || metadata.platform !== qualification.platform ||
          metadata.arch !== qualification.arch || metadata.channel !== qualification.channel ||
          metadata.artifactBytes !== record.bytes || metadata.expiresAt !== record.expiresAt) return null;
      const file = path.join(directory, `${qualification.packageId}-${qualification.version}-full.nupkg`);
      const allowed = new Set([path.basename(file), 'prepared.json', 'RELEASES']);
      if (!names.includes(path.basename(file)) || !names.includes('prepared.json') || names.some(n => !allowed.has(n))) return null;
      if (names.includes('RELEASES')) {
        // A previous helper run committed the feed record but did not finish;
        // it is valid only when it contains exactly this package's own line.
        const found = this.fileHash(file), feed = found.sha1 + ' ' + path.basename(file) + ' ' + found.bytes + '\r\n';
        if(this.confined(path.join(directory, 'RELEASES'), false).size > 512) return null;
        if (fs.readFileSync(path.join(directory, 'RELEASES'), 'utf8') !== feed) return null;
      }
      return { file, receiptFile, qualification, record };
    } catch { return null; }
  }

  /** Bounded enumeration; exceeding the budget is a recovery error, never
   * silently interpreted as absence. No recursive traversal. */
  private directoryNames(directory: string, cap: number): string[] {
    const dir=fs.opendirSync(directory), names: string[]=[];
    try { for(;;) { const entry=dir.readSync(); if(!entry) return names; if(names.length===cap) throw Error('installed-update-preparation-recovery-required'); names.push(entry.name); } }
    finally { dir.closeSync(); }
  }

  /** Exact ledger selection. New preparations are addressed directly by the
   * accepted signed-statement hash, independent of root entry count. Legacy
   * artifact-addressed entries use a bounded migration scan, never first-64
   * truncation or a globally newer foreign preparation. No installer dispatch. */
  async resumePrepared(current: () => boolean, accepted: { readonly version: string; readonly metadataSha256: string }): Promise<{ qualification: UpdateQualification; metadataSha256: string; expiresAt: number } | null> {
    this.check(current); await this.protectedAsync(); this.check(current);
    if (!accepted || !stableUpdateVersion(accepted.version) || !/^[a-f0-9]{64}$/.test(accepted.metadataSha256)) throw Error('installed-update-accepted-record-invalid');
    if (compareUpdateVersions(accepted.version,this.identity.version)<=0) return null;
    const direct='accepted-'+accepted.metadataSha256;
    const select=(name: string) => {
      this.check(current);
      const entry=this.loadPrepared(name);
      if (!entry || entry.record.metadataSha256!==accepted.metadataSha256 || entry.qualification.version!==accepted.version ||
          (name!==direct && name!=='prepared-'+entry.qualification.sha256)) return null;
      this.matches(entry.file,entry.qualification); this.check(current);
      this.prepared.set(fingerprint(entry.qualification), {directory:path.dirname(entry.file),file:entry.file,receiptFile:entry.receiptFile,qualification:entry.qualification,current});
      return {qualification:entry.qualification,metadataSha256:entry.record.metadataSha256,expiresAt:entry.record.expiresAt};
    };
    if (fs.existsSync(path.join(this.root,direct))) {
      const candidate=select(direct);
      if(!candidate) throw Error('installed-update-preparation-recovery-required');
      return candidate;
    }
    // Legacy recovery can inspect >64 entries. Above this explicit budget an
    // engineer must locate the ledger-matching receipt; never erase evidence.
    for(const name of this.directoryNames(this.root,4096)) {
      if(!/^prepared-[a-f0-9]{64}$/.test(name)) continue;
      const candidate=select(name); if(candidate) return candidate;
    }
    this.check(current); return null;
  }

  /** Physical install liveness for the committed shutdown boundary. */
  private closingLive(): boolean {
    try { this.confined(this.root, true); return !this.dispatched && this.native.closingActionable?.() === true; } catch { return false; }
  }

  /** Automatic-path apply at the committed normal-shutdown boundary. Revalidates
   * the durable prepared package and receipt, then returns the native commit
   * closure for the caller to invoke once. Never requests a quit or relaunch. */
  prepareExitApply(q: UpdateQualification, current: () => boolean): () => void {
    if (!current() || !this.closingLive()) throw Error('installed-update-stale');
    this.native.assertProtectedDirectory(this.root);
    const prepared = this.prepared.get(fingerprint(q));
    if (!prepared || !this.validQualification(q)) throw Error('installed-update-not-prepared');
    this.matches(prepared.file, q);
    const stat = this.confined(prepared.receiptFile, false);
    if (stat.size > 24576) throw Error('installed-update-preparation-conflict');
    const record = JSON.parse(fs.readFileSync(prepared.receiptFile, 'utf8'));
    if (!exact(record.installation, this.identity) || fingerprint(record.qualification) !== fingerprint(q) || record.manualOnly !== true || record.autoApplyOnLaunch !== false) throw Error('installed-update-preparation-conflict');
    if (typeof this.native.prepareExitInstall !== 'function') throw Error('installed-update-exit-unsupported');
    if (!current() || !this.closingLive()) throw Error('installed-update-stale');
    const commit = this.native.prepareExitInstall(prepared.file, Object.freeze({ ...q }), () => !this.dispatched && current() && this.closingLive());
    this.dispatched = true;
    return commit;
  }
}
