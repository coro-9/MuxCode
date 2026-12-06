import { publisherIdentitySha256 } from './github-update-discovery.js';
import { createHash, randomUUID } from 'node:crypto';
import type { AppUpdateAction, AppUpdateState } from '@muse-code-desktop/shared-contracts';
import { compareUpdateVersions, discoverGitHubUpdate, readGitHubBytes, stableUpdateVersion, validGitHubSource, type DiscoveryContext, type GitHubTransport, type GitHubUpdateSource } from './github-update-discovery.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { inspectWindowsUpdateRestart, type UpdateRestartSnapshot } from './windows-update-policy.js';
import type { AuthenticatedUpdateMetadata } from './windows-update-workflow.js';
import type { UpdateSecurityLedger, UpdateSecurityRecord } from './update-security-ledger.js';
import type { UpdateAuthorization } from './update-key-policy.js';
import type { AsyncUpdateSecurity } from './update-trust-client.js';
import type { AuthorityStartupPhase } from './windows-protected-update-authority.js';
import { UpdateAuthorityReadUnavailable } from './update-authority-read-error.js';

export interface UpdateQualification {
  readonly sha256: string; readonly version: string; readonly certificateSha256: string;
  readonly packageId: 'muse_code_desktop_windows'; readonly platform: 'win32'; readonly arch: 'x64'; readonly channel: 'stable';
}
export interface UpdateQuarantine {
  write(bytes: Uint8Array): Promise<void>;
  /** Must inspect the exact closed bytes, package contents/identity and Authenticode
   * binding using the existing package qualifier. No extraction outside quarantine. */
  qualify(receipt: AuthenticatedUpdateMetadata, current: () => boolean): Promise<UpdateQualification>;
  discard(): Promise<void>;
}
export interface RestartInterlock {
  snapshot(): UpdateRestartSnapshot;
  flush(): Promise<boolean>;
  /** Synchronous dispatch while work admission remains locked. */
  restartNow(qualification: UpdateQualification, finalAuthorization?: () => void): void | Promise<void>;
  release(): void;
}
/** No Electron autoUpdater adapter is used. An installed manual adapter must
 * prove manual quarantine, no next-launch auto-apply, publisher/package binding,
 * and check current() at the final side-effect boundary after every await. */
export interface ManualUpdateAdapter {
  readonly identity: { readonly installed: true; readonly version: string; readonly installationId: string; readonly packageId: 'muse_code_desktop_windows'; readonly platform: 'win32'; readonly arch: 'x64'; readonly channel: 'stable'; readonly certificateSha256: string };
  readonly manualQuarantine: true;
  readonly autoApplyOnLaunch: false;
  actionable(): boolean;
  actionableAsync?(): Promise<boolean>;
  quarantine(current: () => boolean): Promise<UpdateQuarantine>;
  /** Must be idempotent for the same exact qualified receipt after failure or
   * controller recreation; never auto-apply a deferred preparation on launch.
   * `accepted` binds the durable prepared record to the exact authenticated
   * statement so a later launch can recognize it without a network check. */
  prepareInstall(qualification: UpdateQualification, current: () => boolean, accepted?: { readonly metadataSha256: string; readonly expiresAt: number; readonly metadataJson: string; readonly signedEnvelope?: string }): Promise<void>;
  lockRestart(current: () => boolean): Promise<RestartInterlock>;
  /** Optional durable prepared-package recognition for the automatic path.
   * Local files and receipt validation only; never a network request and
   * never an apply. Tampered preparation is preserved as evidence. */
  resumePrepared?(current: () => boolean, accepted: { readonly version: string; readonly metadataSha256: string }): Promise<{ qualification: UpdateQualification; metadataSha256: string; expiresAt: number } | null>;
  /** Optional automatic-path apply at the committed normal-shutdown boundary.
   * Revalidates the durable prepared package and returns the native commit
   * closure; never requests a quit and never relaunches. */
  prepareExitApply?(qualification: UpdateQualification, current: () => boolean): () => void;
}
export interface AppUpdateDependencies {
  readonly unavailableReason?: AuthorityStartupPhase;
  readonly asynchronous?: AsyncUpdateSecurity;
  /** Required by qualified production composition; optional only for the existing offline seam. */
  readonly authorize?: UpdateAuthorization;
  readonly source: GitHubUpdateSource | null;
  readonly transport: GitHubTransport | null;
  /** Trusted monotonic/wall-time source, not an unchecked Date.now override. */
  readonly clock: (() => number) | null;
  readonly ledger: UpdateSecurityLedger | null;
  readonly adapter: ManualUpdateAdapter | null;
}
export class AppUpdateController {
  private stateValue: AppUpdateState = { state: 'unconfigured', reason: 'trusted-release-not-configured' };
  private readonly listeners = new Set<(state: AppUpdateState) => void>();
  private get state(): AppUpdateState { return this.stateValue; }
  private set state(value: AppUpdateState) {
    this.stateValue = value;
    for (const listener of this.listeners) { try { listener({ ...value }); } catch { /* Presentation cannot alter update authority. */ } }
  }
  /** Display only. No native observation, freshness assertion or action authority. */
  presentation(): AppUpdateState { return { ...this.stateValue }; }
  subscribe(listener: (state: AppUpdateState) => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private epoch = 0;
  private observedClock = 0;
  private abort = new AbortController();
  private checking?: { epoch: number; current: () => boolean; result: Promise<AppUpdateState> };
  private offer?: { id: string; receipt: AuthenticatedUpdateMetadata; record: UpdateSecurityRecord };
  private restart?: { id: string; qualification: UpdateQualification; record: UpdateSecurityRecord; expiresAt: number };
  private readonly source: GitHubUpdateSource | null;
  constructor(private readonly deps: AppUpdateDependencies) { this.source = deps.source && structuredClone(deps.source); }
  snapshot(): AppUpdateState {
    if (this.deps.asynchronous) throw Error('asynchronous-update-snapshot-required');
    // A signature does not stay actionable after its validity window or a ledger/
    // capability change. Polling and actions revalidate before exposing details.
    if (this.offer || this.restart) {
      try {
        this.security(this.offer?.record ?? this.restart!.record, this.offer?.receipt.descriptor.expiresAt ?? this.restart!.expiresAt);
        if (this.offer) this.authorize(this.offer.receipt.descriptor.version, this.offer.receipt.metadataSha256, this.offer.receipt.descriptor.expiresAt);
        else this.authorize(this.restart!.qualification.version, this.restart!.record.metadataSha256, this.restart!.expiresAt);
      }
      catch { this.invalidate('security-state-invalid'); }
    }
    return { ...this.state };
  }
  async snapshotAsync(): Promise<AppUpdateState> {
    if (!this.deps.asynchronous) return this.snapshot();
    const epoch=this.epoch, offer=this.offer, restart=this.restart;
    try {
      if (offer) await this.securityAsync(offer.record,offer.receipt.descriptor.expiresAt,offer.receipt.descriptor.version,offer.receipt.metadataSha256);
      else if (restart) await this.securityAsync(restart.record,restart.expiresAt,restart.qualification.version,restart.record.metadataSha256);
      if(epoch!==this.epoch||offer!==this.offer||restart!==this.restart) return {state:'blocked',reason:'update-context-stale'};
    } catch {
      if(epoch!==this.epoch||offer!==this.offer||restart!==this.restart) return {state:'blocked',reason:'update-context-stale'};
      this.invalidate('security-state-invalid');
    }
    return {...this.state};
  }
  private async securityAsync(expected?: UpdateSecurityRecord, expiresAt?: number, version?: string, metadataSha256?: string): Promise<{record:UpdateSecurityRecord;now:number}> {
    if (!this.configured()) throw Error('installed-capability-unconfigured');
    if (this.deps.adapter?.actionableAsync && !await this.deps.adapter.actionableAsync()) throw Error('installed-capability-unconfigured');
    const claim = version !== undefined && metadataSha256 !== undefined && expiresAt !== undefined ? {
      version,metadataSha256,expiresAt,issuer:this.source!.publisher.issuer,keyId:this.source!.publisher.keyId,publicKeyPem:this.source!.publisher.publicKeyPem,
    } : undefined;
    const observed = this.deps.asynchronous ? await this.deps.asynchronous.observe(claim) : this.securityRecord(expected,expiresAt);
    this.validateSecurity(observed.record,observed.now,expected,expiresAt);
    if (!this.deps.asynchronous && claim) this.authorize(claim.version,claim.metadataSha256,claim.expiresAt);
    return observed;
  }
  invalidate(reason = 'update-context-stale'): void {
    this.clear({ state: 'blocked', reason });
  }
  private clear(state: AppUpdateState): void {
    this.abort.abort(); this.abort = new AbortController(); this.epoch++;
    this.checking = undefined;
    this.offer = undefined; this.restart = undefined; this.state = state;
  }
  private failRead(error: unknown, reason: string): void {
    if (error instanceof UpdateAuthorityReadUnavailable) this.clear({ state: 'disabled', reason: 'authority-observation' });
    else this.invalidate(reason);
  }
  private authorize(version: string, metadataSha256: string, expiresAt: number): void {
    if (this.deps.authorize && this.deps.authorize({ version, metadataSha256, expiresAt,
      issuer: this.source!.publisher.issuer, keyId: this.source!.publisher.keyId,
      publicKeyPem: this.source!.publisher.publicKeyPem }) !== true) throw Error('update-authorization-rejected');
  }
  private configured(): boolean {
    try {
    const a = this.deps.adapter, s = this.source;
    return validGitHubSource(s) && !!this.deps.transport && !!this.deps.clock && !!this.deps.ledger && !!a &&
      a.identity.installed === true && stableUpdateVersion(a.identity.version) && /^[A-Za-z0-9_-]{1,128}$/.test(a.identity.installationId) &&
      a.identity.packageId === 'muse_code_desktop_windows' && a.identity.platform === 'win32' && a.identity.arch === 'x64' && a.identity.channel === 'stable' &&
      a.identity.certificateSha256 === publisherIdentitySha256(s) && a.manualQuarantine === true && a.autoApplyOnLaunch === false && a.actionable() === true;
    } catch { return false; }
  }
  private security(expected?: UpdateSecurityRecord, expiresAt?: number): { record: UpdateSecurityRecord; now: number } {
    if (!this.configured()) throw Error('installed-capability-unconfigured');
    return this.securityRecord(expected, expiresAt);
  }
  /** The restart barrier retains this check until normal shutdown commits. The
   * disk adapter is deliberately no longer actionable once dispatch is queued;
   * that state must not disable trusted-time, ledger or generation validation. */
  private securityRecord(expected?: UpdateSecurityRecord, expiresAt?: number): { record: UpdateSecurityRecord; now: number } {
    const record = this.deps.ledger!.read(), now = this.deps.clock!();
    this.validateSecurity(record,now,expected,expiresAt);
    return {record,now};
  }
  private validateSecurity(record:UpdateSecurityRecord, now:number, expected?:UpdateSecurityRecord, expiresAt?:number): void {
    if (record.binding !== installedUpdateBinding(this.source!, this.deps.adapter!.identity) ||
        !Number.isSafeInteger(now) || now < Math.max(record.clock, this.observedClock) || expiresAt !== undefined && now >= expiresAt ||
        expected && JSON.stringify(record) !== JSON.stringify(expected)) throw Error('security-state-invalid');
    this.observedClock = now;
  }
  check(current: () => boolean): Promise<AppUpdateState> {
    if (!current()) { this.invalidate(); return this.snapshotAsync(); }
    // One in-flight check per live lease. Navigation/config replacement must
    // invalidate the controller; it can never join the previous generation.
    if (this.checking?.epoch === this.epoch && this.checking.current()) return this.checking.result;
    if (this.state.state === 'downloading' || this.state.state === 'restart-awaiting-approval') return this.snapshotAsync();
    const result = this.discover(current), flight = { epoch: this.epoch, current, result };
    this.checking = flight;
    const clear = () => { if (this.checking === flight) this.checking = undefined; };
    void result.then(clear,clear);
    return result;
  }
  private async discover(current: () => boolean): Promise<AppUpdateState> {
    this.invalidate(); const epoch = this.epoch;
    const valid = () => epoch === this.epoch && !this.abort.signal.aborted && current();
    if (!validGitHubSource(this.source)) { this.state = { state: 'unconfigured', reason: 'trusted-release-not-configured' }; return {...this.state}; }
    if (!this.configured()) { this.state = { state: 'disabled', reason: this.deps.unavailableReason ?? 'installed-security-capability-unconfigured' }; return {...this.state}; }
    this.state = { state: 'checking', reason: 'authenticating-release' };
    try {
      const { record, now } = await this.securityAsync();
      if(!valid()) throw Error('stale');
      const context: DiscoveryContext = { current: valid, signal: this.abort.signal, now: () => now,
        rateLimitWait: waiting => {
          if (valid()) this.state = { state: 'checking', reason: waiting ? 'waiting-for-github-rate-limit' : 'authenticating-release' };
        },
        currentTime: async () => { const observed=await this.securityAsync(record); if(!valid()||observed.now<now) throw Error('clock-rollback'); return observed.now; },
        installedVersion: this.deps.adapter!.identity.version, lastAcceptedVersion: record.version, acceptedMetadataSha256: record.metadataSha256 };
      const receipt = await discoverGitHubUpdate(this.source!, this.deps.transport!, context);
      if (!valid()) throw Error('stale');
      if (!receipt.ok) {
        this.state = { state: receipt.reason === 'version-not-advanced' ? 'current' : 'blocked', reason: receipt.reason };
      } else {
        await this.securityAsync(record, receipt.descriptor.expiresAt, receipt.descriptor.version, receipt.metadataSha256);
        if (!valid()) throw Error('stale');
        // Discovery never consumes the durable version floor or grants consent.
        this.offer = { id: randomUUID(), receipt, record };
        this.state = { state: 'verified-available', actionable: true, offerId: this.offer.id, version: receipt.descriptor.version, issuer: receipt.issuer };
      }
    } catch (error) { if (epoch === this.epoch) this.failRead(error, 'update-check-rejected'); }
    return {...this.state};
  }
  async action(action: AppUpdateAction, current: () => boolean): Promise<AppUpdateState> {
    const epoch = this.epoch, abort = this.abort;
    const valid = () => epoch === this.epoch && !abort.signal.aborted && current();
    const requireCurrent = () => { if (!valid()) throw Error('stale'); };
    let quarantine: UpdateQuarantine | undefined;
    let interlock: RestartInterlock | undefined;
    try {
      requireCurrent();
      if (!action || action.approved !== true || typeof action.token !== 'string' || Object.keys(action).sort().join(',') !== 'approved,kind,token') throw Error('consent-required');
      if (action.kind === 'download-install') {
        const offer = this.offer;
        if (this.state.state !== 'verified-available' || !offer || action.token !== offer.id) throw Error('offer-stale');
        await this.securityAsync(offer.record, offer.receipt.descriptor.expiresAt, offer.receipt.descriptor.version, offer.receipt.metadataSha256); requireCurrent();
        if(this.offer!==offer||this.state.state!=='verified-available') throw Error('offer-stale');
        this.offer = undefined; this.state = { state: 'downloading', reason: 'approved-download' };
        quarantine = await this.deps.adapter!.quarantine(valid); requireCurrent();
        const d = offer.receipt.descriptor, hash = createHash('sha256'); let count = 0;
        const context: DiscoveryContext = { current: valid, signal: abort.signal, now: this.deps.clock!, installedVersion: this.deps.adapter!.identity.version, lastAcceptedVersion: offer.record.version };
        for await (const bytes of readGitHubBytes(this.source!, this.deps.transport!, d.artifactUrl, d.artifactBytes, true, context)) {
          // These bytes remain untrusted quarantine data. Cancellation/lease
          // and size checks apply to every chunk; fresh protected time, ledger
          // and policy checks bracket the whole transfer and qualification.
          // A native RPC per chunk would make a bounded download unfinishable.
          // No acceptance or execution authority is cached or granted here.
          requireCurrent();
          if ((count += bytes.byteLength) > d.artifactBytes) throw Error('artifact-size-mismatch');
          hash.update(bytes); await quarantine.write(bytes); requireCurrent();
        }
        if (count !== d.artifactBytes || hash.digest('hex') !== d.sha256) throw Error('artifact-integrity-invalid');
        await this.securityAsync(offer.record, d.expiresAt); requireCurrent();
        const q = await quarantine.qualify(offer.receipt, valid); requireCurrent();
        if (q.sha256 !== d.sha256 || q.version !== d.version || q.certificateSha256 !== publisherIdentitySha256(this.source!) ||
            q.packageId !== d.packageId || q.platform !== d.platform || q.arch !== d.arch || q.channel !== d.channel) throw Error('package-publisher-mismatch');
        const at = await this.securityAsync(offer.record, d.expiresAt, d.version, offer.receipt.metadataSha256); requireCurrent();
        // Consent + exact verified bytes + qualified package establish acceptance
        // for preparation, BEFORE the first prospective native prepare effect.
        // A failed/abandoned prepare retains this anti-rollback floor, but the
        // same authenticated receipt can be re-offered with a new consent token.
        const next = { binding: offer.record.binding, version: d.version, metadataSha256: offer.receipt.metadataSha256, clock: at.now };
        const committed = this.deps.asynchronous ? await this.deps.asynchronous.commit(offer.record,next,valid) : this.deps.ledger!.commit(offer.record,next);
        requireCurrent(); await this.deps.adapter!.prepareInstall(q, valid, { metadataSha256: offer.receipt.metadataSha256, expiresAt: d.expiresAt, metadataJson: JSON.stringify(d), signedEnvelope: offer.receipt.signedEnvelope }); requireCurrent();
        await this.securityAsync(committed, d.expiresAt, d.version, offer.receipt.metadataSha256); requireCurrent();
        this.restart = { id: randomUUID(), qualification: Object.freeze({ ...q }), record: committed, expiresAt: d.expiresAt };
        this.state = { state: 'restart-awaiting-approval', restartId: this.restart.id, version: d.version };
      } else if (action.kind === 'restart') {
        const restart = this.restart;
        if (this.state.state !== 'restart-awaiting-approval' || !restart || action.token !== restart.id) throw Error('restart-consent-stale');
        await this.securityAsync(restart.record, restart.expiresAt, restart.qualification.version, restart.record.metadataSha256); requireCurrent();
        if(this.restart!==restart) throw Error('restart-consent-stale');
        this.restart = undefined; this.state = { state: 'disabled', reason: 'restart-in-progress' };
        const shutdownCurrent = () => {
          if(!valid())return false;
          if(this.deps.asynchronous)return true;
          // Retain the synchronous offline interlock contract. Native callers
          // revalidate through finalAuthorization only after async RPC drain.
          try {this.securityRecord(restart.record,restart.expiresAt);this.authorize(restart.qualification.version,restart.record.metadataSha256,restart.expiresAt);return true;}
          catch{return false;}
        };
        const finalAuthorization = () => {
          requireCurrent(); this.securityRecord(restart.record,restart.expiresAt);
          this.authorize(restart.qualification.version,restart.record.metadataSha256,restart.expiresAt);
        };
        interlock = await this.deps.adapter!.lockRestart(shutdownCurrent); requireCurrent();
        const before = interlock.snapshot(), saved = await interlock.flush(); requireCurrent();
        const check = inspectWindowsUpdateRestart(before, interlock.snapshot(), { requested: true, activityEpoch: before.activityEpoch, dataRevision: before.dataRevision }, saved);
        if (!check.ok) throw Error('restart-interlock-refused');
        await this.securityAsync(restart.record, restart.expiresAt, restart.qualification.version, restart.record.metadataSha256); requireCurrent();
        await interlock.restartNow(restart.qualification,finalAuthorization);
      } else throw Error('unknown-action');
    } catch (error) {
      if (epoch === this.epoch) {
        // Publish only exact, finite local codes. Unknown exceptions, messages
        // containing paths, and arbitrary thrown values remain generic.
        const code = action?.kind === 'download-install' && error instanceof Error ? error.message : '';
        const reason = code === 'update-deadline' ? 'update-download-deadline' :
          code === 'artifact-integrity-invalid' ? 'update-artifact-integrity-invalid' : 'update-action-rejected';
        this.invalidate(reason);
      }
    }
    finally {
      interlock?.release();
      if (quarantine) { try { await quarantine.discard(); } catch { if (epoch === this.epoch) this.invalidate('quarantine-cleanup-failed'); } }
    }
    return this.snapshotAsync();
  }
  /** Automatic-path durable prepared recognition. No network request: the
   * candidate must bind exactly to the durable accepted ledger record
   * (version + signed metadata digest + binding), which is the authority. */
  async resumePrepared(current: () => boolean): Promise<AppUpdateState> {
    const epoch = this.epoch;
    const valid = () => epoch === this.epoch && !this.abort.signal.aborted && current();
    try {
      if (!valid() || !this.configured() || this.offer || this.restart || typeof this.deps.adapter?.resumePrepared !== 'function') return this.snapshotAsync();
      const { record } = await this.securityAsync(); if(!valid()) throw Error('stale');
      const candidate = await this.deps.adapter.resumePrepared(valid, { version: record.version, metadataSha256: record.metadataSha256 });
      if (!candidate) return this.snapshotAsync();
      if (!valid()) throw Error('stale');
      if (!Number.isSafeInteger(candidate.expiresAt) || candidate.expiresAt < 0) throw Error('prepared-expiry-invalid');
      const { now } = await this.securityAsync(record); if(!valid()) throw Error('stale');
      const q = candidate.qualification;
      if (!/^[a-f0-9]{64}$/.test(candidate.metadataSha256) || q.version !== record.version || candidate.metadataSha256 !== record.metadataSha256 ||
          q.certificateSha256 !== publisherIdentitySha256(this.source!) || compareUpdateVersions(q.version, this.deps.adapter!.identity.version) <= 0)
        throw Error('security-state-invalid');
      // Retain expired evidence and the monotonic floor, but allow the one
      // startup discovery pass to find a strictly newer valid release. Never
      // dispatch this package or silently re-sign/rebind the accepted version.
      if (candidate.expiresAt <= now) {
        this.state = { state: 'current', reason: 'accepted-preparation-expired' };
        return {...this.state};
      }
      // Durable acceptance prevents replay; it does not extend a signature or
      // override current key revocation. Resume is still local and network-free.
      await this.securityAsync(record,candidate.expiresAt,q.version,candidate.metadataSha256); if(!valid()) throw Error('stale');
      this.restart = { id: randomUUID(), qualification: Object.freeze({ ...q }), record, expiresAt: candidate.expiresAt };
      this.state = { state: 'restart-awaiting-approval', restartId: this.restart.id, version: q.version };
    } catch (error) { if (epoch === this.epoch) this.failRead(error, 'update-resume-rejected'); }
    return {...this.state};
  }
  /** Automatic-path apply at the committed normal-shutdown boundary. Unlike
   * the manual restart this is not a consent or idle check: normal shutdown
   * is itself the boundary. The durable accepted record is revalidated
   * (binding, ledger revision, trusted time, expiry and current key policy).
   * Acceptance never overrides a subsequent revocation or expired statement. */
  exitApply(current: () => boolean): (() => void) | null {
    const restart = this.restart;
    if (!restart || this.state.state !== 'restart-awaiting-approval' || typeof this.deps.adapter?.prepareExitApply !== 'function') return null;
    try {
      this.securityRecord(restart.record, restart.expiresAt);
      this.authorize(restart.qualification.version, restart.record.metadataSha256, restart.expiresAt);
      const commit = this.deps.adapter.prepareExitApply(restart.qualification, current);
      this.restart = undefined; this.state = { state: 'disabled', reason: 'update-apply-dispatched' };
      const epoch = this.epoch;
      let used = false;
      return () => {
        if (used) throw Error('update-commit-consumed');
        used = true;
        if (!current() || epoch !== this.epoch) throw Error('update-commit-revoked');
        this.securityRecord(restart.record, restart.expiresAt);
        this.authorize(restart.qualification.version, restart.record.metadataSha256, restart.expiresAt);
        commit();
      };
    } catch { this.invalidate('update-apply-rejected'); return null; }
  }
}

