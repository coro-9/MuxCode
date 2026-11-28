// validate-sbom.mjs -- F2 SBOM validation for the Windows release gate.
//
// Windows PowerShell 5.1's ConvertFrom-Json cannot parse lockfile-v3
// package-lock.json (its `packages` object keys the root entry by the empty
// string, which throws PSArgumentException), so generate-sbom.ps1 delegates
// here. Node's JSON.parse handles the empty-string key natively.
//
// Usage: node validate-sbom.mjs <package-lock.json> <SBOM.cdx.json> [expected]
//   expected (optional): a directory holding package.json (repository root),
//   a release-manifest.json path, or a literal version string. When given,
//   the release product identity is verified fail-closed: SBOM
//   metadata.component and the apps/desktop component must name the expected
//   application version, and the lockfile's own root/desktop versions must
//   agree (beta.13.14 / ER-01 — catches the stale-identity defect).
// Exit 0 + success line only after every check passes; exit 1 otherwise.
// Built-ins only (fs, path); ASCII-only source.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const REQUIRED = ['electron', 'react', 'react-dom'];
const APP_COMPONENT_REF = 'apps/desktop';

function fail(message) {
  process.stderr.write(`SBOM validation failed: ${message}\n`);
  process.exit(1);
}

function readJson(label, path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    fail(`cannot read ${label} at ${path}: ${err.message}`);
  }
  // beta.13.15 / ER-05: real Windows-generated release manifests begin with
  // one legitimate UTF-8 BOM (U+FEFF after decoding). Strip exactly one
  // leading BOM so the canonical manifest validates; anything else —
  // malformed JSON, empty files, identity drift — still fails closed below.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch (err) {
    fail(`cannot parse ${label} at ${path}: ${err.message}`);
  }
}

function resolveLockVersion(packages, name) {
  if (typeof packages !== 'object' || packages === null) return null;
  const direct = packages[`node_modules/${name}`];
  if (direct !== null && typeof direct === 'object' && typeof direct.version === 'string' && direct.version !== '') {
    return direct.version;
  }
  const suffix = `/node_modules/${name}`;
  for (const key of Object.keys(packages)) {
    if (typeof key === 'string' && key.endsWith(suffix)) {
      const entry = packages[key];
      if (entry !== null && typeof entry === 'object' && typeof entry.version === 'string' && entry.version !== '') {
        return entry.version;
      }
    }
  }
  return null;
}

/** Resolve the expected release application version from a directory
 *  (package.json + apps/desktop/package.json must agree), a manifest file
 *  with productVersion, or a literal version string. */
function resolveExpectedVersion(source) {
  let stat;
  try {
    stat = statSync(source);
  } catch {
    // Not a filesystem path: a non-empty string without separators is a
    // literal version (anything else is a bad source and fails closed).
    if (!/[\\/:*?"]/.test(source) && source.trim() !== '') return source.trim();
    fail(`expected-version source not found: ${source}`);
  }
  if (stat.isDirectory()) {
    const rootManifest = join(source, 'package.json');
    if (!existsSync(rootManifest)) fail(`no package.json under expected-version dir ${source}`);
    const rootVersion = readJson('root package.json', rootManifest).version;
    if (typeof rootVersion !== 'string' || rootVersion === '')
      fail('root package.json has no version');
    const desktopManifest = join(source, 'apps', 'desktop', 'package.json');
    if (existsSync(desktopManifest)) {
      const desktopVersion = readJson('apps/desktop/package.json', desktopManifest).version;
      if (desktopVersion !== rootVersion)
        fail(`manifest drift: root=${rootVersion} apps/desktop=${desktopVersion}`);
    }
    return rootVersion;
  }
  const doc = readJson('expected-version source', source);
  if (doc !== null && typeof doc === 'object' && typeof doc.productVersion === 'string' && doc.productVersion !== '')
    return doc.productVersion;
  if (typeof source === 'string' && source.trim() !== '') return source.trim();
  fail(`cannot derive expected version from ${source}`);
}

/** Fail-closed release product identity check (ER-01). */
function checkProductIdentity(expected, lock, bom) {
  const meta = bom.metadata?.component;
  if (meta === null || typeof meta !== 'object')
    fail('SBOM has no metadata.component');
  if (meta.name !== 'MuxCode')
    fail(`SBOM metadata.component.name=${meta.name}, expected MuxCode`);
  if (meta.version !== expected)
    fail(`SBOM metadata.component.version=${meta.version}, expected ${expected}`);
  const appComp = bom.components.find(
    (c) => c !== null && typeof c === 'object' && c['bom-ref'] === APP_COMPONENT_REF,
  );
  if (appComp === undefined) fail(`SBOM lacks the ${APP_COMPONENT_REF} component`);
  if (appComp.version !== expected)
    fail(`SBOM ${APP_COMPONENT_REF} version=${appComp.version}, expected ${expected}`);
  const stale = [];
  if (lock.version !== expected) stale.push(`lock.version=${lock.version}`);
  if (lock.packages['']?.version !== expected)
    stale.push(`packages[""].version=${lock.packages['']?.version}`);
  const desktopLock = lock.packages[APP_COMPONENT_REF];
  if (desktopLock !== undefined && desktopLock.version !== expected)
    stale.push(`packages["${APP_COMPONENT_REF}"].version=${desktopLock.version}`);
  if (stale.length > 0)
    fail(`lockfile version drift vs ${expected}: ${stale.join(', ')}`);
}

function main() {
  const [lockPath, sbomPath, expectedSource] = process.argv.slice(2);
  if (!lockPath || !sbomPath) {
    fail('usage: node validate-sbom.mjs <package-lock.json> <SBOM.cdx.json> [expected]');
  }
  const lock = readJson('package-lock.json', lockPath);
  const bom = readJson('SBOM.cdx.json', sbomPath);
  if (typeof lock.packages !== 'object' || lock.packages === null || Array.isArray(lock.packages)) {
    fail('package-lock.json has no packages object');
  }
  if (!Array.isArray(bom.components)) {
    fail('SBOM.cdx.json has no components array');
  }
  const proven = [];
  for (const name of REQUIRED) {
    const want = resolveLockVersion(lock.packages, name);
    if (want === null) fail(`lockfile has no version for ${name}`);
    const hit = bom.components.some((c) =>
      c !== null && typeof c === 'object' && c.name === name && c.version === want);
    if (!hit) fail(`SBOM lacks ${name}@${want}`);
    proven.push(`${name}@${want}`);
  }
  if (expectedSource !== undefined) {
    const expected = resolveExpectedVersion(expectedSource);
    checkProductIdentity(expected, lock, bom);
    proven.push(`MuxCode@${expected}`);
  }
  process.stdout.write(`sbom validation OK: ${proven.join(' ')}\n`);
}

main();
