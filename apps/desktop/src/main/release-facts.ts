import { inspectSupportContact, type SupportContact } from './support-contact.js';
import { WINDOWS_UPDATE_AVAILABILITY } from './windows-update-policy.js';

/**
 * Release-support facts read once from reviewed build configuration
 * (apps/desktop/package.json `config`). MAIN composes the validated seam
 * here; the renderer only ever receives the RESULT — it cannot supply or
 * widen the values. Unconfigured and invalid states stay explicit; nothing
 * here invents a contact, a feed or an anchor.
 */
export interface ReleaseFacts {
  readonly supportContact: SupportContact;
  readonly updateAvailability: typeof WINDOWS_UPDATE_AVAILABILITY;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `appPackage` is the already-parsed apps/desktop/package.json object. */
export function inspectReleaseFacts(appPackage: unknown): ReleaseFacts {
  const config = isRecord(appPackage) && isRecord(appPackage.config) ? appPackage.config : undefined;
  return {
    supportContact: inspectSupportContact(config?.supportContact),
    updateAvailability: WINDOWS_UPDATE_AVAILABILITY,
  };
}
