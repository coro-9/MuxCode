import { dirname, join } from 'node:path';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Lockfile inventory of every runtime/build/dev package; no install or network.
 *  `appVersion` is the canonical application/release version read from the
 *  product manifests (never trusted from the lockfile alone): the lockfile's
 *  own root and apps/desktop versions are validated against it and any drift
 *  fails closed — a release SBOM can never silently carry a stale identity
 *  (beta.13.14 / ER-01). */
export function lockfileBom(lock, appVersion) {
  if (typeof appVersion !== 'string' || appVersion === '')
    throw Error('A canonical application version is required.');
  if (
    lock.lockfileVersion !== 3 ||
    !lock.packages ||
    Array.isArray(lock.packages)
  )
    throw Error('A version-3 lockfile is required.');
  const stale = [];
  if (lock.version !== appVersion) stale.push(`lock.version=${lock.version}`);
  if (lock.packages['']?.version !== appVersion)
    stale.push(`packages[""].version=${lock.packages['']?.version}`);
  const desktopLock = lock.packages['apps/desktop'];
  if (desktopLock !== undefined && desktopLock.version !== appVersion)
    stale.push(`packages["apps/desktop"].version=${desktopLock.version}`);
  if (stale.length > 0)
    throw Error(
      `Lockfile version drift: expected ${appVersion}, found ${stale.join(', ')}. ` +
        'Sync the lockfile versions to the product manifests before generating a release SBOM.',
    );
  const components = Object.entries(lock.packages)
    .filter(([path, p]) => path && !p.link)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, p]) => {
      const name =
        p.name ??
        (path.includes('node_modules/')
          ? path.split('node_modules/').at(-1)
          : path);
      if (typeof p.version !== 'string' || !p.version)
        throw Error('Unversioned lockfile entry: ' + path);
      return {
        type: 'library',
        'bom-ref': path,
        name,
        version: p.version,
        properties: [
          { name: 'muxcode:lockfile:path', value: path },
          {
            name: 'muxcode:dependency:development',
            value: String(p.dev === true),
          },
        ],
        ...(typeof p.license === 'string'
          ? { licenses: [{ license: { name: p.license } }] }
          : {}),
        ...(typeof p.resolved === 'string' && /^https:\/\//.test(p.resolved)
          ? { externalReferences: [{ type: 'distribution', url: p.resolved }] }
          : {}),
      };
    });
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      component: {
        type: 'application',
        name: 'MuxCode',
        version: appVersion,
      },
      properties: [
        {
          name: 'muxcode:inventory:scope',
          value:
            'Full lockfile package inventory including build and development dependencies; installed payload and transitive dependency edges are not attested.',
        },
      ],
    },
    components,
  };
}

/** Optional vendor runtimes are inventoried without claiming they are shipped. */
export function addRuntimeInventory(bom, artifacts) {
  for (const a of artifacts.filter(a => a.id === 'kimi' || a.id === 'grok')) {
    if (a.delivery !== 'managed-private-download' || a.redistributionStatus !== 'BLOCKED_TERMS_OR_DISTRIBUTION')
      throw Error('ACP runtime distribution requires explicit clearance before bundling.');
    bom.components.push({
      type: 'application', 'bom-ref': `muxcode:optional-runtime:${a.id}:${a.version}`,
      name: a.id === 'kimi' ? 'Kimi Code' : 'Grok Build', version: a.version, supplier: { name: a.publisher }, scope: 'optional',
      hashes: [{ alg: 'SHA-256', content: a.sha256 }],
      externalReferences: [{ type: 'distribution', url: a.url }, { type: 'license', url: a.sourceLicenseUrl }],
      properties: [
        { name: 'muxcode:runtime:delivery', value: a.delivery },
        { name: 'muxcode:runtime:bundled', value: 'false' },
        { name: 'muxcode:runtime:redistribution', value: a.redistributionStatus },
        { name: 'muxcode:runtime:notice', value: 'assets/runtime/ACP_RUNTIME_DISTRIBUTION.md' },
        { name: 'muxcode:runtime:source-license-scope', value: 'Reference only; exact vendor binary dependencies and redistribution permission remain unresolved.' },
      ],
    });
  }
  return bom;
}

/** Canonical product version: root package.json, verified to match
 *  apps/desktop/package.json when it exists next to the lockfile. */
export function canonicalAppVersion(repoRoot) {
  const read = (rel) =>
    JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')).version;
  const rootVersion = read('package.json');
  const desktopManifest = join(repoRoot, 'apps', 'desktop', 'package.json');
  if (existsSync(desktopManifest)) {
    const desktopVersion = read(join('apps', 'desktop', 'package.json'));
    if (desktopVersion !== rootVersion)
      throw Error(
        `Manifest version drift: root package.json=${rootVersion}, ` +
          `apps/desktop/package.json=${desktopVersion}.`,
      );
  }
  return rootVersion;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [lockPath, out] = process.argv.slice(2);
  if (!lockPath || !out) throw Error('Expected lockfile and output path.');
  // The lockfile's directory is the repository root: canonical version comes
  // from the manifests beside it, and lockfile drift fails closed above.
  const appVersion = canonicalAppVersion(dirname(lockPath));
  writeFileSync(
    out,
    JSON.stringify(
      addRuntimeInventory(lockfileBom(JSON.parse(readFileSync(lockPath, 'utf8')), appVersion),
        JSON.parse(readFileSync(join(dirname(lockPath), 'apps/desktop/assets/runtime/manifest.json'), 'utf8')).artifacts),
      null,
      2,
    ) + '\n',
  );
}
