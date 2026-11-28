import { githubUpdateBinding, type GitHubUpdateSource } from './github-update-discovery.js';
import type { ManualUpdateAdapter } from './app-updates.js';

/** Stable installation security domain. Installed version advances independently
 * under signature/high-water checks; including it here stranded the durable
 * ledger after the first upgrade. No existing record is reset or migrated. */
export function installedUpdateBinding(source: GitHubUpdateSource, identity: ManualUpdateAdapter['identity']): string {
  return githubUpdateBinding(source, JSON.stringify({ schema: 1, installed: identity.installed,
    installationId: identity.installationId, packageId: identity.packageId,
    platform: identity.platform, arch: identity.arch, channel: identity.channel,
    certificateSha256: identity.certificateSha256 }));
}
