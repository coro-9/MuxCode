// validate-sbom.test.mjs -- behavioral regressions for the R4e repair.
//
// Exercises the actual validator (scripts/windows/validate-sbom.mjs) as a
// child process: lockfile-v3 empty-string root keys, version resolution,
// presence matching, and every fail-closed path. Run:
//   node --test scripts/windows/validate-sbom.test.mjs
// ASCII-only source.

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const validator = join(root, 'scripts/windows/validate-sbom.mjs');

function lock(packages) {
  return JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages });
}

function bom(components) {
  return JSON.stringify({ bomFormat: 'CycloneDX', components });
}

function comp(name, version) {
  return { type: 'library', name, version };
}

const GOOD_LOCK = lock({
  '': { name: 'fixture-root' },
  'node_modules/electron': { version: '33.2.1' },
  'node_modules/react': { version: '18.3.1' },
  'node_modules/react-dom': { version: '18.3.1' },
});

const GOOD_BOM = bom([
  comp('electron', '33.2.1'),
  comp('react', '18.3.1'),
  comp('react-dom', '18.3.1'),
]);

let dir = '';
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'validate-sbom-'));
});

function files(mapping) {
  const out = {};
  for (const [name, text] of Object.entries(mapping)) {
    const p = join(dir, `${Date.now()}-${Math.floor(Math.random() * 1e9)}-${name}`);
    writeFileSync(p, text, 'utf8');
    out[name] = p;
  }
  return out;
}

/** Run the validator; returns { status, stdout, stderr }. Never throws. */
function run(lockPath, sbomPath) {
  try {
    const stdout = execFileSync(process.execPath, [validator, lockPath, sbomPath], {
      encoding: 'utf8',
      timeout: 30000,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

describe('validate-sbom behavior (R4e)', () => {
  it('validates a lockfile-v3 fixture with the empty-string root key', () => {
    // R4e root cause: PS 5.1 ConvertFrom-Json throws on `"packages":{"":...}}`.
    // Node parses it natively; the empty root entry must not disturb lookup.
    const f = files({ 'lock.json': GOOD_LOCK, 'sbom.json': GOOD_BOM });
    const r = run(f['lock.json'], f['sbom.json']);
    assert.equal(r.status, 0, `expected exit 0, stderr: ${r.stderr}`);
    assert.match(r.stdout, /sbom validation OK: electron@33\.2\.1 react@18\.3\.1 react-dom@18\.3\.1/);
  });

  it('resolves versions from nested paths when the root key is absent', () => {
    const nested = lock({
      '': { name: 'fixture-root' },
      'node_modules/a/node_modules/react': { version: '18.3.1' },
      'node_modules/electron': { version: '33.2.1' },
      'node_modules/react-dom': { version: '18.3.1' },
    });
    const f = files({ 'lock.json': nested, 'sbom.json': GOOD_BOM });
    const r = run(f['lock.json'], f['sbom.json']);
    assert.equal(r.status, 0, `fallback resolution, stderr: ${r.stderr}`);
  });

  it('electron, react, and react-dom are each required', () => {
    for (const drop of ['electron', 'react', 'react-dom']) {
      const kept = JSON.parse(GOOD_BOM).components.filter((c) => c.name !== drop);
      const f = files({ 'lock.json': GOOD_LOCK, 'sbom.json': bom(kept) });
      const r = run(f['lock.json'], f['sbom.json']);
      assert.notEqual(r.status, 0, `missing ${drop} must fail`);
      assert.match(r.stderr, new RegExp(`SBOM lacks ${drop}@`), 'names the absent component');
    }
  });

  it('a version mismatch fails closed', () => {
    const wrong = bom([comp('electron', '33.2.2'), comp('react', '18.3.1'), comp('react-dom', '18.3.1')]);
    const f = files({ 'lock.json': GOOD_LOCK, 'sbom.json': wrong });
    const r = run(f['lock.json'], f['sbom.json']);
    assert.notEqual(r.status, 0, 'mismatch must fail');
    assert.match(r.stderr, /SBOM lacks electron@33\.2\.1/);
  });

  it('a malformed lockfile fails closed', () => {
    const f = files({ 'lock.json': '{not json', 'sbom.json': GOOD_BOM });
    const r = run(f['lock.json'], f['sbom.json']);
    assert.notEqual(r.status, 0, 'unparseable lockfile must fail');
    const noPackages = files({ 'lock.json': lock({}), 'sbom.json': GOOD_BOM });
    // Empty packages object: versions unresolvable -> fail (not crash).
    const r2 = run(noPackages['lock.json'], noPackages['sbom.json']);
    assert.notEqual(r2.status, 0, 'versionless lockfile must fail');
  });

  it('a malformed SBOM fails closed', () => {
    const f = files({ 'lock.json': GOOD_LOCK, 'sbom.json': '{broken' });
    assert.notEqual(run(f['lock.json'], f['sbom.json']).status, 0, 'unparseable SBOM must fail');
    const noArray = files({ 'lock.json': GOOD_LOCK, 'sbom.json': JSON.stringify({ components: {} }) });
    assert.notEqual(run(noArray['lock.json'], noArray['sbom.json']).status, 0, 'non-array components must fail');
  });

  // ── beta.13.16 / ER-01: release product identity (line bumped from 13.15) ─

  const V16 = '0.1.0-beta.13.16-review';
  const V14 = '0.1.0-beta.13.14-review';
  const V12 = '0.1.0-beta.13.12-review';

  function lockWithIdentity(rootV, desktopV) {
    return JSON.stringify({
      name: 'fixture',
      lockfileVersion: 3,
      version: rootV,
      packages: {
        '': { name: 'fixture-root', version: rootV },
        'apps/desktop': { name: 'muse-code-desktop', version: desktopV },
        'node_modules/electron': { version: '33.2.1' },
        'node_modules/react': { version: '18.3.1' },
        'node_modules/react-dom': { version: '18.3.1' },
      },
    });
  }

  function bomWithIdentity(appV, desktopV) {
    return JSON.stringify({
      bomFormat: 'CycloneDX',
      metadata: { component: { type: 'application', name: 'MuxCode', version: appV } },
      components: [
        { type: 'library', 'bom-ref': 'apps/desktop', name: 'muse-code-desktop', version: desktopV },
        comp('electron', '33.2.1'),
        comp('react', '18.3.1'),
        comp('react-dom', '18.3.1'),
      ],
    });
  }

  function runWithExpected(lockText, sbomText, expected) {
    const f = files({ 'lock.json': lockText, 'sbom.json': sbomText });
    try {
      const stdout = execFileSync(
        process.execPath, [validator, f['lock.json'], f['sbom.json'], expected],
        { encoding: 'utf8', timeout: 30000 },
      );
      return { status: 0, stdout, stderr: '' };
    } catch (err) {
      return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    }
  }

  it('SBOM-03/04: stale root or desktop lock versions are rejected', () => {
    const good = bomWithIdentity(V16, V16);
    const r1 = runWithExpected(lockWithIdentity(V12, V16), good, V16);
    assert.notEqual(r1.status, 0, 'stale lock.version must fail');
    assert.match(r1.stderr, /lockfile version drift/);
    const r2 = runWithExpected(lockWithIdentity(V16, V12), good, V16);
    assert.notEqual(r2.status, 0, 'stale apps/desktop lock version must fail');
    assert.match(r2.stderr, /apps\/desktop/);
  });

  it('SBOM-05: a release-manifest/SBOM product mismatch is rejected', () => {
    const f = files({ 'lock.json': lockWithIdentity(V16, V16), 'manifest.json': JSON.stringify({ productVersion: V16 }) });
    const stale = files({ 'sbom.json': bomWithIdentity(V12, V12) });
    try {
      execFileSync(process.execPath, [validator, f['lock.json'], stale['sbom.json'], f['manifest.json']], { encoding: 'utf8', timeout: 30000 });
      assert.fail('manifest vs SBOM version mismatch must fail');
    } catch (err) {
      assert.match(err.stderr ?? '', /metadata\.component\.version.*13\.16/);
    }
  });

  it('SBOM-06: consistent current identity passes with expected source', () => {
    const r = runWithExpected(lockWithIdentity(V16, V16), bomWithIdentity(V16, V16), V16);
    assert.equal(r.status, 0, `consistent identity must pass, stderr: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`MuxCode@${V16.replace(/\./g, '\\.')}`));
  });

  it('SBOM-07: the beta.13.13 defect fixture fails — SBOM naming the previous release', () => {
    // Historical shape: manifests/lock say the current line but the SBOM identifies 13.12.
    const r = runWithExpected(lockWithIdentity(V16, V16), bomWithIdentity(V12, V12), V16);
    assert.notEqual(r.status, 0, 'prior-release SBOM identity must fail');
    assert.match(r.stderr, /metadata\.component\.version=0\.1\.0-beta\.13\.12-review/);
  });

  it('SBOM-08: identity check is not satisfied by electron/react/react-dom alone', () => {
    // Components are all correct; only the product identity is stale.
    const r = runWithExpected(lockWithIdentity(V16, V16), bomWithIdentity(V12, V12), V16);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /SBOM lacks (electron|react)/);
    assert.match(r.stderr, /metadata\.component\.version/);
  });

  // ── beta.13.16 / ER-05: UTF-8 BOM-safe manifest validation (line bumped) ─

  function runManifest(lockText, sbomText, manifestText, { bom = false } = {}) {
    const payload = bom ? `\uFEFF${manifestText}` : manifestText;
    const f = files({ 'lock.json': lockText, 'sbom.json': sbomText, 'manifest.json': payload });
    try {
      const stdout = execFileSync(
        process.execPath, [validator, f['lock.json'], f['sbom.json'], f['manifest.json']],
        { encoding: 'utf8', timeout: 30000 },
      );
      return { status: 0, stdout, stderr: '' };
    } catch (err) {
      return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
    }
  }

  it('BOM-01: manifest JSON without BOM passes when identity matches', () => {
    const r = runManifest(
      lockWithIdentity(V16, V16), bomWithIdentity(V16, V16),
      JSON.stringify({ productVersion: V16 }),
    );
    assert.equal(r.status, 0, `BOM-less manifest must pass, stderr: ${r.stderr}`);
  });

  it('BOM-02: matching manifest WITH UTF-8 BOM passes', () => {
    const r = runManifest(
      lockWithIdentity(V16, V16), bomWithIdentity(V16, V16),
      JSON.stringify({ productVersion: V16 }),
      { bom: true },
    );
    assert.equal(r.status, 0, `BOM-bearing manifest must pass, stderr: ${r.stderr}`);
    assert.match(r.stdout, new RegExp(`MuxCode@${V16.replace(/\./g, '\\.')}`));
  });

  it('BOM-03: stale productVersion with BOM still fails', () => {
    const r = runManifest(
      lockWithIdentity(V16, V16), bomWithIdentity(V16, V16),
      JSON.stringify({ productVersion: V12 }),
      { bom: true },
    );
    assert.notEqual(r.status, 0, 'stale productVersion behind a BOM must fail');
    assert.match(r.stderr, /metadata\.component\.version/);
  });

  it('BOM-04: malformed JSON with BOM still fails', () => {
    const bad = runManifest(lockWithIdentity(V16, V16), bomWithIdentity(V16, V16), '{broken', { bom: true });
    assert.notEqual(bad.status, 0, 'truncated JSON behind a BOM must fail');
    assert.match(bad.stderr, /cannot parse expected-version source/);
    const double = runManifest(
      lockWithIdentity(V16, V16), bomWithIdentity(V16, V16),
      `\uFEFF${JSON.stringify({ productVersion: V16 })}`, { bom: true },
    );
    assert.notEqual(double.status, 0, 'only ONE leading BOM is tolerated');
  });

  it('BOM-05: empty file fails', () => {
    const r = runManifest(lockWithIdentity(V16, V16), bomWithIdentity(V16, V16), '');
    assert.notEqual(r.status, 0, 'empty manifest must fail');
    const emptyLock = files({ 'lock.json': '', 'sbom.json': bomWithIdentity(V16, V16) });
    try {
      execFileSync(process.execPath, [validator, emptyLock['lock.json'], emptyLock['sbom.json']], { encoding: 'utf8', timeout: 30000 });
      assert.fail('empty lockfile must fail');
    } catch (err) {
      assert.notEqual((err.status ?? 1), 0);
    }
  });

  it('BOM-06: SBOM stale identity still fails', () => {
    const r = runManifest(
      lockWithIdentity(V16, V16), bomWithIdentity(V12, V12),
      JSON.stringify({ productVersion: V16 }),
      { bom: true },
    );
    assert.notEqual(r.status, 0, 'BOM tolerance must not mask stale SBOM identity');
    assert.match(r.stderr, /metadata\.component\.version=0\.1\.0-beta\.13\.12-review/);
  });

  it('BOM-07: repository-root expected-source mode still passes', () => {
    const current = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    const r = runWithExpected(lockWithIdentity(current, current), bomWithIdentity(current, current), root);
    assert.equal(r.status, 0, `repo-root mode must pass on the current candidate, stderr: ${r.stderr}`);
  });

  it('BOM-08: actual beta.13.14 manifest-file fixture — old parse fails, fixed validator passes', () => {
    // Frozen historical evidence: the real Windows-produced 13.14 manifest
    // begins with a UTF-8 BOM. Read-only; never modified.
    const manifest = join(root, 'release/muxcode-v0.1.0-beta.13.14-review/release-manifest.json');
    assert.ok(existsSync(manifest), 'frozen 13.14 manifest fixture must exist');
    const raw = readFileSync(manifest, 'utf8');
    assert.equal(raw.charCodeAt(0), 0xfeff, 'fixture really carries a leading BOM');
    assert.throws(() => JSON.parse(raw), 'pre-fix behavior: bare JSON.parse rejects the BOM');
    const f = files({ 'lock.json': lockWithIdentity(V14, V14), 'sbom.json': bomWithIdentity(V14, V14) });
    try {
      const stdout = execFileSync(
        process.execPath, [validator, f['lock.json'], f['sbom.json'], manifest],
        { encoding: 'utf8', timeout: 30000 },
      );
      assert.match(stdout, /MuxCode@0\.1\.0-beta\.13\.14-review/);
    } catch (err) {
      assert.fail(`fixed validator must accept the real BOM manifest: ${err.stderr ?? err.message}`);
    }
  });

  it('succeeds on the real repository files when the fresh SBOM exists', () => {
    const sbom = join(root, 'release/v0.1.0-beta.1/SBOM.cdx.json');
    if (!existsSync(join(root, 'package-lock.json')) || !existsSync(sbom)) {
      console.log('# SKIP real-files case: fresh SBOM not present in this checkout');
      return;
    }
    const r = run(join(root, 'package-lock.json'), sbom);
    assert.equal(r.status, 0, `real files must validate, stderr: ${r.stderr}`);
    const lockData = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    for (const name of ['electron', 'react', 'react-dom']) {
      const v = lockData.packages?.[`node_modules/${name}`]?.version;
      assert.ok(v, `lockfile resolves ${name}`);
      assert.ok(r.stdout.includes(`${name}@${v}`), 'success line cites the locked version');
    }
  });
});
