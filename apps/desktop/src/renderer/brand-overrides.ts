// Renderer-side view of the profile-scoped local review brand overrides
// (beta.13.0 final). Populated once during the durable boot fetch — before
// first paint — from main's `brand-overrides:list` IPC, which reads exact
// official assets stored under the profile data root (never inside app.asar).
//
// Resolution order enforced by consumers: override → packaged asset →
// neutral/text fallback. The closed id set and file validation live in
// src/main/brand-overrides.ts; this module is a pure lookup.

import type { BrandOverrideInfo } from '@muse-code-desktop/shared-contracts';

let overrides: Record<string, BrandOverrideInfo> = {};

/** Install the boot-time snapshot. Called once by the app shell; tests may
 * call it directly. Replaces (never merges) so a re-boot cannot leak state
 * from a previous profile root. */
export function setBrandOverrides(next: Record<string, BrandOverrideInfo>): void {
  overrides = next;
}

/** Data URL for the profile's local override of `id`, or null. */
export function brandOverride(id: string): string | null {
  return overrides[id]?.dataUrl ?? null;
}

/** Override provenance (sha256/fileName) for evidence surfaces, or null. */
export function brandOverrideInfo(id: string): BrandOverrideInfo | null {
  return overrides[id] ?? null;
}
