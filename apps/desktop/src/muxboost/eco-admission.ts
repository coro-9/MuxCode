import type { Snapshot } from './contracts.js';

/** External Eco tools share the master/access gate, but deterministic tools
 * need no model weights. Model-backed work retains its service readiness checks.
 * Local MU-1's independent Eco reviewer is deliberately not changed here. */
export function ecoSessionPreferences(snapshot: Pick<Snapshot, 'entitlement' | 'preferences'>) {
  const enabled = snapshot.entitlement.entitled && snapshot.preferences.master && snapshot.preferences.eco.enabled;
  return { enabled, adaptiveSavings: enabled && snapshot.preferences.eco.adaptiveSavings === true };
}
