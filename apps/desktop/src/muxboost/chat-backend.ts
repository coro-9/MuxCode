import type { ConversationEntry, ProviderId } from '@muse-code-desktop/shared-contracts';
import type { Snapshot } from './contracts.js';

/** Chat identity is wider than the closed cloud account/provider registry. */
export type ChatBackendId = ProviderId | 'muxboost-local';
export function isCloudBackend(id: ChatBackendId): id is ProviderId {
  return id !== 'muxboost-local';
}
export function isLocalConversation(c: Pick<ConversationEntry, 'localBackend'> | null | undefined): boolean {
  return c?.localBackend?.kind === 'muxboost-local';
}
/**
 * One canonical MU-1 readiness source for Settings and main chat.
 * Verified file + unloaded sidecar is READY; idle runtime is never
 * reported as not-installed. A FAILED model surfaces its own error,
 * never an install prompt.
 */
const readinessEnglish = {
  checking: 'Checking MU-1…', unavailable: 'MuxBoost access is unavailable.',
  masterOff: 'Turn on MuxBoost in Settings.', repairRuntime: 'Repair the local runtime in Diagnostics.',
  modelError: 'MU-1 model error', verificationFailed: 'MU-1 model verification failed. See Diagnostics.',
  install: 'Install MU-1 in Settings.',
};
export function localAvailability(s: Pick<Snapshot, 'entitlement' | 'preferences' | 'models' | 'runtimes'> | null, copy = readinessEnglish): string | null {
  if (!s) return copy.checking;
  if (!s.entitlement.entitled) return copy.unavailable;
  if (!s.preferences.master) return copy.masterOff;
  const high = s.models.high;
  if (high.state === 'READY' && high.verifiedAt) {
    if (!s.runtimes.cpu && !s.runtimes.vulkan) return copy.repairRuntime;
    return null;
  }
  if (high.state === 'VERIFYING' || high.state === 'DOWNLOADING') return copy.checking;
  if (high.state === 'FAILED') return high.error ? `${copy.modelError}: ${high.error}` : copy.verificationFailed;
  return copy.install;
}
