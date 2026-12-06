import type { UpdateAuthorization } from './update-key-policy.js';
import type { AsyncUpdateSecurity } from './update-trust-client.js';
import { publisherIdentitySha256 } from './github-update-discovery.js';
import { AppUpdateController, type ManualUpdateAdapter } from './app-updates.js';
import type { AuthorityStartupPhase } from './windows-protected-update-authority.js';
import { GITHUB_UPDATE_SOURCE } from './publisher-update-config.js';
import { createGitHubHttpsTransport } from './github-update-https.js';
import type { GitHubTransport, GitHubUpdateSource } from './github-update-discovery.js';
import type { UpdateSecurityLedger } from './update-security-ledger.js';
import { WindowsManualUpdateAdapter, type InstalledUpdateNativeCapabilities, type WindowsManualUpdateOptions } from './windows-manual-update-adapter.js';
import { createWindowsUpdateNative, createWindowsUpdateNativeAsync, type WindowsUpdateNativeOptions, type MainUpdateBarrier, type WindowsQualificationDiagnostic } from './windows-update-native.js';

/** Capabilities supplied only by qualified installed MAIN bootstrap. The clock,
 * ledger witness/ACL and Windows verifier are never inferred from Date.now,
 * environment/profile files, renderer input or the network feed. */
export interface InstalledUpdateCapabilities extends Omit<WindowsManualUpdateOptions, 'native'> {
  readonly asynchronous?: AsyncUpdateSecurity;
  readonly authorize: UpdateAuthorization;
  readonly clock: () => number;
  readonly ledger: UpdateSecurityLedger;
  /** MAIN test seam. Omitted in production to use bounded standard HTTPS. */
  readonly transport?: GitHubTransport;
  /** Exactly one of adapter (shared MAIN-owned disk adapter) or native
   * (per-controller capability to wrap) is required. */
  readonly native?: InstalledUpdateNativeCapabilities;
  readonly adapter?: ManualUpdateAdapter;
}

/** Separate composition seam permits offline synthetic integration without
 * writing production publisher pins. A capability-construction failure is a
 * disabled state; it must not fall back to weaker storage/identity/transport. */
export function createInstalledUpdateController(source: GitHubUpdateSource | null, capabilities: InstalledUpdateCapabilities | null): AppUpdateController {
  if (!source || !capabilities) return new AppUpdateController({ source, transport: null, clock: null, ledger: null, adapter: null });
  try {
    if (typeof capabilities.authorize !== 'function' || typeof capabilities.clock !== 'function' || !capabilities.ledger || typeof capabilities.ledger.read !== 'function' || typeof capabilities.ledger.commit !== 'function' ||
        capabilities.identity.certificateSha256 !== publisherIdentitySha256(source) || capabilities.maxArtifactBytes !== source.publisher.maxArtifactBytes)
      throw Error('installed-update-capabilities-unconfigured');
    if (!capabilities.adapter && !capabilities.native) throw Error('installed-update-capabilities-unconfigured');
    const adapter = capabilities.adapter ?? new WindowsManualUpdateAdapter({ ...capabilities, native: capabilities.native! });
    if (JSON.stringify(adapter.identity) !== JSON.stringify(capabilities.identity) || adapter.manualQuarantine !== true || adapter.autoApplyOnLaunch !== false)
      throw Error('installed-update-adapter-mismatch');
    return new AppUpdateController({ source, adapter, clock: capabilities.clock, ledger: capabilities.ledger,
      authorize: capabilities.authorize, asynchronous: capabilities.asynchronous, transport: capabilities.transport ?? createGitHubHttpsTransport() });
  } catch { return new AppUpdateController({ source, transport: null, clock: null, ledger: null, adapter: null }); }
}

/** Actual production default: the immutable reviewed publisher configuration is
 * null until owner provisioning and installed security capabilities are not
 * provisioned. Construction then performs zero network/file/native operation. */
export interface WindowsInstalledUpdateProvisioning extends Omit<WindowsUpdateNativeOptions, 'barrier'> {
  readonly asynchronous?: AsyncUpdateSecurity;
  readonly authorize: UpdateAuthorization;
  readonly clock: () => number;
  readonly ledger: UpdateSecurityLedger;
}
export async function createPublisherInstalledUpdateControllerAsync(provisioned: WindowsInstalledUpdateProvisioning | null,
  barrier: MainUpdateBarrier | undefined, shared: { adapter?: WindowsManualUpdateAdapter; initializing?: Promise<WindowsManualUpdateAdapter> },
  report?: (phase: 'native-identity' | 'staging-acl' | 'ready' | 'refused' | WindowsQualificationDiagnostic) => void,
  unavailableReason?: AuthorityStartupPhase): Promise<AppUpdateController> {
  const phase = (value: Parameters<NonNullable<typeof report>>[0]) => { try { report?.(value); } catch {} };
  if (!GITHUB_UPDATE_SOURCE || !provisioned || !barrier || !provisioned.asynchronous)
    return new AppUpdateController({ source: GITHUB_UPDATE_SOURCE, transport: null, clock: null, ledger: null, adapter: null, unavailableReason });
  try {
    if (!shared.initializing) shared.initializing = (async () => {
      phase('native-identity');
      const native = await createWindowsUpdateNativeAsync({...provisioned,barrier,reportQualification:phase});
      phase('staging-acl');
      const adapter = new WindowsManualUpdateAdapter({...provisioned,native});
      if (!await adapter.actionableAsync()) throw Error('installed-update-capabilities-unconfigured');
      shared.adapter=adapter; return adapter;
    })().catch(error=>{shared.initializing=undefined;throw error;});
    const adapter=await shared.initializing;
    if (!(adapter instanceof WindowsManualUpdateAdapter) || JSON.stringify(adapter.identity)!==JSON.stringify(provisioned.identity)) throw Error('installed-update-adapter-mismatch');
    phase('ready'); return createInstalledUpdateController(GITHUB_UPDATE_SOURCE,{...provisioned,adapter});
  } catch { phase('refused'); return createInstalledUpdateController(GITHUB_UPDATE_SOURCE,null); }
}
export function createPublisherInstalledUpdateController(provisioned: WindowsInstalledUpdateProvisioning | null = null,
  barrier?: MainUpdateBarrier, shared?: { adapter?: WindowsManualUpdateAdapter }): AppUpdateController {
  // Check immutable release activation before even reading the provisioned
  // object. Neither the caller nor an injected native adapter can bypass the
  // mandatory wired MAIN barrier in the production factory.
  if (!GITHUB_UPDATE_SOURCE || !provisioned || !barrier || typeof provisioned.authorize !== 'function') return createInstalledUpdateController(GITHUB_UPDATE_SOURCE, null);
  try {
    if (shared?.adapter) {
      // The shared MAIN-owned adapter serializes quarantine, preparation and
      // dispatch across the automatic driver and every update lease so an
      // update can never be dispatched twice. It must be the real disk adapter
      // bound to this exact installed identity.
      if (!(shared.adapter instanceof WindowsManualUpdateAdapter) ||
          JSON.stringify(shared.adapter.identity) !== JSON.stringify(provisioned.identity)) throw Error('installed-update-adapter-mismatch');
    } else if (shared) {
      shared.adapter = new WindowsManualUpdateAdapter({ ...provisioned, native: createWindowsUpdateNative({ ...provisioned, barrier }) });
    }
    return createInstalledUpdateController(GITHUB_UPDATE_SOURCE, shared?.adapter
      ? { ...provisioned, adapter: shared.adapter }
      : { ...provisioned, native: createWindowsUpdateNative({ ...provisioned, barrier }) });
  } catch { return createInstalledUpdateController(GITHUB_UPDATE_SOURCE, null); }
}
