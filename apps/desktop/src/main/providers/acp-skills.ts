import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { findBundledSkill } from '@muse-code-desktop/shared-contracts';
import { ownedPath } from './owned-path.js';
import { ProviderFault } from './core.js';

const MANIFEST = '.muxcode-skills.json';
const MARKER = '.muxcode-owned.json';
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && !!findBundledSkill(id);
const fail = (): never => { throw new ProviderFault('invalid-input', 'Private Skill ownership needs attention; existing files were preserved.'); };

/** Validate the complete plan before writing. Metadata is a claim, not filesystem authority. */
export function syncHomeSkills(home: string, staged: string, enabled: readonly string[]): void {
  const target = ownedPath(home, join(home, 'skills'));
  const manifest = ownedPath(home, join(target, MANIFEST));
  let prior: string[] = [];
  if (existsSync(manifest)) {
    try {
      const data = JSON.parse(readFileSync(manifest, 'utf8'));
      if (data.version !== 2 || !Array.isArray(data.dirs) || data.dirs.some((id: unknown) => !valid(id)) || new Set(data.dirs).size !== data.dirs.length) fail();
      prior = data.dirs;
    } catch { fail(); }
  }
  if (enabled.some(id => !valid(id)) || new Set(enabled).size !== enabled.length) fail();
  const existing = new Set(prior);
  const planned = new Map<string, Buffer>();
  // Never recursively delete a metadata-selected directory, even an owned one.
  // Requiring both a marker and matching bytes also preserves user edits/additions.
  for (const id of new Set([...prior, ...enabled])) {
    const dir = ownedPath(home, join(target, id));
    const file = ownedPath(home, join(dir, 'SKILL.md'));
    const marker = ownedPath(home, join(dir, MARKER));
    if (existsSync(dir)) {
      if (!existing.has(id)) fail();
      try {
        const claim = JSON.parse(readFileSync(marker, 'utf8'));
        if (claim.version !== 1 || claim.id !== id || claim.sha256 !== findBundledSkill(id)!.sha256 || claim.sha256 !== sha(readFileSync(file))) fail();
        if (readdirSync(dir).some(name => name !== 'SKILL.md' && name !== MARKER)) fail();
      } catch { fail(); }
    } else if (existing.has(id)) fail();
    if (enabled.includes(id)) {
      const source = ownedPath(staged, join(staged, id, 'SKILL.md'));
      const bytes = readFileSync(source);
      if (sha(bytes) !== findBundledSkill(id)!.sha256) fail();
      planned.set(id, bytes);
    }
  }
  mkdirSync(target, { recursive: true });
  for (const id of prior.filter(id => !planned.has(id))) {
    const dir = ownedPath(home, join(target, id));
    unlinkSync(ownedPath(home, join(dir, 'SKILL.md')));
    unlinkSync(ownedPath(home, join(dir, MARKER)));
    rmdirSync(dir); // Non-recursive: unexpected foreign contents fail safe.
  }
  for (const [id, bytes] of planned) {
    const dir = ownedPath(home, join(target, id));
    mkdirSync(dir, { recursive: true });
    writeFileSync(ownedPath(home, join(dir, 'SKILL.md')), bytes);
    writeFileSync(ownedPath(home, join(dir, MARKER)), JSON.stringify({ version: 1, id, sha256: sha(bytes) }));
  }
  writeFileSync(manifest, JSON.stringify({ version: 2, dirs: [...planned.keys()] }));
}
