// The application bundles its JS graph; Electron/Node are the only permitted
// external imports (build.mjs + verify-bundle.mjs). App-local runtime assets
// still ship, but npm's workspace layout is not understood by Flora's pruner.
// Bind those assets to exact lockfile locations and a pre-copy byte inventory
// instead of asking Flora to traverse unrelated, hoisted build dependencies.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { checkedPath, canonicalPath, walkChecked } from './package-input-policy.mjs';

const fail = message => { throw Error('PACKAGING_DEPENDENCIES: ' + message); };
const semver = createRequire(import.meta.url)('semver');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const compatible = (rules, value) => !rules || (Array.isArray(rules) &&
  !rules.includes('!' + value) && (!rules.some(rule => !rule.startsWith('!')) || rules.includes(value)));
const sortedObject = value => JSON.stringify(Object.entries(value ?? {}).sort(([a],[b]) => a.localeCompare(b)));
const validIntegrity = value => {
  if (typeof value !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(value)) return false;
  const encoded = value.slice(7), decoded = Buffer.from(encoded,'base64');
  return decoded.length === 64 && decoded.toString('base64') === encoded;
};

function ownerOf(path) {
  const parts = path.split('/'), start = parts.lastIndexOf('node_modules');
  if (start < 0 || start + 1 === parts.length) return null;
  const end = start + (parts[start + 1].startsWith('@') ? 3 : 2);
  return end <= parts.length ? parts.slice(0, end).join('/') : null;
}

function inventory(appDir, modules) {
  const roots = new Set(modules.map(row => row.path)), directories = new Set(['node_modules']);
  for (const root of roots) {
    const parts = root.split('/');
    for (let i = 1; i <= parts.length; i++) directories.add(parts.slice(0,i).join('/'));
  }
  const rows = [];
  walkChecked(checkedPath(appDir, 'node_modules'), entry => {
    const path = 'node_modules/' + entry.path;
    if (!['file','directory'].includes(entry.kind)) fail('linked or special dependency: ' + path);
    const owner = ownerOf(path);
    if ((!owner || !roots.has(owner)) && !(entry.kind === 'directory' && directories.has(path)))
      fail('dependency absent from production app-local lock inventory: ' + path);
    const file = checkedPath(appDir, path);
    rows.push(entry.kind === 'file'
      ? { path, kind: 'file', bytes: lstatSync(file).size, sha256: hash(readFileSync(file)) }
      : { path, kind: 'directory' });
  });
  return rows.sort((a,b) => a.path.localeCompare(b.path));
}

export function capturePackagingDependencies({ repoRoot, appDir = join(repoRoot,'apps/desktop'), platform = 'win32', arch = 'x64' }) {
  const root = checkedPath(repoRoot), app = checkedPath(appDir);
  if (resolve(app) !== resolve(root,'apps/desktop')) fail('unexpected app workspace');
  const lockFile = checkedPath(root,'package-lock.json'), lockBytes = readFileSync(lockFile), lock = JSON.parse(lockBytes);
  if (lock.lockfileVersion !== 3 || !lock.packages || !lock.packages['apps/desktop']) fail('expected npm v3 workspace lock');
  const appPackage = json(checkedPath(app,'package.json')), lockedApp = lock.packages['apps/desktop'];
  for (const field of ['dependencies','optionalDependencies','devDependencies'])
    if (sortedObject(appPackage[field]) !== sortedObject(lockedApp[field])) fail('app/lock dependency metadata mismatch: ' + field);
  const modules = [], prefix = 'apps/desktop/';
  for (const [key, metadata] of Object.entries(lock.packages)) {
    if (!key.startsWith(prefix + 'node_modules/')) continue;
    canonicalPath(key);
    const path = key.slice(prefix.length);
    if (ownerOf(path) !== path) fail('invalid lock dependency location: ' + key);
    const location = join(app,path);
    const present = existsSync(location);
    if (metadata.dev || metadata.link || !compatible(metadata.os,platform) || !compatible(metadata.cpu,arch)) {
      if (present) fail('dev, linked or wrong-platform dependency installed: ' + key);
      continue;
    }
    // The selected target's app-local closure is required even when npm marks
    // a native asset optional; silently dropping one changes the shipped graph.
    if (!present) fail('selected app-local dependency missing: ' + key);
    const manifest = json(checkedPath(app,path + '/package.json'));
    const expectedName = path.slice(path.lastIndexOf('node_modules/') + 13);
    if (manifest.name !== expectedName || typeof metadata.version !== 'string' || semver.valid(metadata.version) !== metadata.version || manifest.version !== metadata.version ||
        typeof metadata.resolved !== 'string' || !metadata.resolved.startsWith('https://registry.npmjs.org/') ||
        !validIntegrity(metadata.integrity))
      fail('dependency identity or lock provenance mismatch: ' + key);
    for (const field of ['dependencies','optionalDependencies'])
      if (sortedObject(manifest[field]) !== sortedObject(metadata[field])) fail('dependency/lock metadata mismatch: ' + key + ' ' + field);
    modules.push({ path, name: manifest.name, version: manifest.version, resolved: metadata.resolved, integrity: metadata.integrity });
  }
  modules.sort((a,b) => a.path.localeCompare(b.path));
  if (!modules.length) fail('app-local asset closure is empty');
  const files = inventory(app,modules);
  return Object.freeze({ schema: 1, root, lockFile, lockSha256: hash(lockBytes), platform, arch,
    modules: Object.freeze(modules.map(row => Object.freeze(row))), files: Object.freeze(files.map(row => Object.freeze(row))) });
}

export function verifyPackagingDependencies(appDir, snapshot) {
  if (snapshot?.schema !== 1 || !Array.isArray(snapshot.modules) || !Array.isArray(snapshot.files)) fail('missing pre-copy dependency snapshot');
  if (hash(readFileSync(checkedPath(snapshot.root, relative(snapshot.root,snapshot.lockFile)))) !== snapshot.lockSha256)
    fail('lockfile changed during packaging');
  const current = inventory(checkedPath(appDir), snapshot.modules);
  if (JSON.stringify(current) !== JSON.stringify(snapshot.files)) fail('copied dependency inventory or bytes differ from audited source');
  return { status: 'PACKAGING_DEPENDENCIES_PASS', modules: snapshot.modules.length, files: current.filter(row => row.kind === 'file').length, lockSha256: snapshot.lockSha256 };
}
