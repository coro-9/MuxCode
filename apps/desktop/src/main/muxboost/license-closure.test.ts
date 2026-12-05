import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// beta.12 license gate: isomorphic-git (whose shipped bundle embeds an
// LGPL-3.0-or-later-marked @zenfs/core path copy) must stay out of the
// dependency list, the sources, the asset staging, and the built bundle.
const ROOT = resolve('apps/desktop');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (entry !== 'node_modules' && entry !== 'out' && entry !== 'dist')
        walk(path, out);
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry)) out.push(path);
  }
  return out;
}

describe('beta.12 permissive-only license closure', () => {
  it('declares no isomorphic-git dependency', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      assert.equal(
        pkg[section]?.['isomorphic-git'],
        undefined,
        `apps/desktop ${section} must not list isomorphic-git`,
      );
    }
  });
  it('imports no isomorphic-git code anywhere in shipped sources', () => {
    const offenders: string[] = [];
    for (const dir of [join(ROOT, 'src'), resolve('scripts'), resolve('packages')]) {
      if (!existsSync(dir)) continue;
      for (const file of walk(dir)) {
        const text = readFileSync(file, 'utf8');
        if (
          /from\s+['"]isomorphic-git['"]/.test(text) ||
          /require\(\s*['"]isomorphic-git['"]/.test(text)
        )
          offenders.push(file);
      }
    }
    assert.deepEqual(offenders, []);
  });
  it('stages no isomorphic-git license text into the package', () => {
    const staging = readFileSync(resolve('scripts/muxboost/package-assets.ts'), 'utf8');
    assert.equal(staging.includes('LICENSE-isomorphic-git'), false);
    assert.equal(staging.includes('node_modules/isomorphic-git'), false);
  });
  it('claims no permissive-only isomorphic-git closure in the notices', () => {
    const notices = readFileSync(resolve('THIRD_PARTY_NOTICES.md'), 'utf8');
    assert.equal(/isomorphic-git 1\.42\.2 \(MIT\)/.test(notices), false);
    const historicalPath = 'apps/desktop/assets/legal/muxcode/THIRD_PARTY_NOTICES.md';
    assert.ok(notices.includes('](' + historicalPath + ')'));
    assert.match(readFileSync(resolve(historicalPath), 'utf8'), /Removed in beta\.12: isomorphic-git/);
  });
  it('ships no LGPL marker in the built main bundle once built', () => {
    const bundle = join(ROOT, 'dist', 'main', 'index.js');
    if (!existsSync(bundle)) return;
    const text = readFileSync(bundle, 'utf8');
    assert.equal(text.includes('LGPL-3.0-or-later'), false);
    assert.equal(text.includes('@zenfs/core/path'), false);
    assert.equal(text.includes('isomorphic-git'), false);
  });
});
