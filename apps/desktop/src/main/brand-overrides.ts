// Local review brand overrides (beta.13.0 final): exact official marks whose
// trademark terms require approval we do not hold live OUTSIDE the packaged
// app, under the profile data root (<userData>/brand-overrides/), and are
// served to the renderer through IPC as data: URLs. Distributable packages
// never contain them — verify-bundle.mjs fails the build on any restricted
// asset name. Resolution order everywhere: profile override first, packaged
// approved asset second, neutral/text fallback last.
//
// META_OFFICIAL_MARK_LOCAL_REVIEW_OVERRIDE_ONLY_PENDING_BRAND_APPROVAL
// ANACONDA_OFFICIAL_MARK_LOCAL_REVIEW_OVERRIDE_ONLY_PENDING_WRITTEN_AUTHORIZATION
// GROK/KIMI_OFFICIAL_MARK_LOCAL_REVIEW_OVERRIDE_ONLY_PENDING_WRITTEN_AUTHORIZATION
//
// This is a narrow internal-review capability, not a general custom-brand
// surface: the id set is closed, extensions are allowlisted, symlinks are
// refused, and bytes are bounded.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { BrandOverrideInfo } from '@muse-code-desktop/shared-contracts';

export const BRAND_OVERRIDE_DIR = 'brand-overrides';

/** Closed id set: one override slot per restricted identity. `grok` and
 * `kimi` are provider-row ids (acp.ts); like `muse`/`conda` they are never
 * bundled — only exact official assets the user installs locally render. */
export const BRAND_OVERRIDE_IDS = ['muse', 'conda', 'grok', 'kimi'] as const;
export type BrandOverrideId = (typeof BRAND_OVERRIDE_IDS)[number];

const EXT_MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** Bounded: a real mark is kilobytes; 4 MiB rejects degenerate payloads. */
const MAX_BYTES = 4 * 1024 * 1024;

function isOverrideId(v: string): v is BrandOverrideId {
  return (BRAND_OVERRIDE_IDS as readonly string[]).includes(v);
}

/**
 * Scan <root>/brand-overrides for allowlisted `<id>.<svg|png>` files. Missing
 * directory → empty map. Anything outside the closed id/extension set is
 * ignored. Returns data: URLs so the renderer (img-src 'self' data:) never
 * needs file paths, and each entry carries its sha256 for evidence pinning.
 */
export function listBrandOverrides(
  root: string,
): Record<string, BrandOverrideInfo> {
  const dir = join(root, BRAND_OVERRIDE_DIR);
  const out: Record<string, BrandOverrideInfo> = {};
  if (!existsSync(dir)) return out;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  const dirResolved = resolve(dir);
  for (const name of names) {
    const dot = name.lastIndexOf('.');
    if (dot <= 0) continue;
    const id = name.slice(0, dot);
    const ext = extname(name).toLowerCase();
    const mime = EXT_MIME[ext];
    if (!isOverrideId(id) || mime === undefined) continue;
    const file = join(dir, name);
    if (resolve(file).slice(0, dirResolved.length + 1) !== dirResolved + sep)
      continue;
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    if (stat.size === 0 || stat.size > MAX_BYTES) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(file);
    } catch {
      continue;
    }
    if (out[id] !== undefined) continue; // first extension wins deterministically
    out[id] = {
      id,
      fileName: name,
      dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    };
  }
  return out;
}
