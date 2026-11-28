// Read-only build identity. This is not a publication inventory or a release gate waiver.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function componentProvenance(readJson) {
  const root = readJson('package.json'), app = readJson('apps/desktop/package.json');
  const lock = readJson('package-lock.json');
  if (root.version !== app.version) throw Error('PROVENANCE: root/desktop product versions differ');
  const packages = {};
  for (const name of ['@muse-code/sdk', '@github/copilot-sdk', 'electron', 'beautiful-mermaid', 'elkjs']) {
    const installed = readJson(`node_modules/${name}/package.json`);
    const locked = lock.packages?.[`node_modules/${name}`]?.version;
    if (!locked || installed.version !== locked) throw Error(`PROVENANCE: installed/lock mismatch for ${name}`);
    for (const manifest of [root, app]) {
      const selected = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];
      if (selected && selected !== installed.version) throw Error(`PROVENANCE: selected/installed mismatch for ${name}`);
    }
    packages[name] = { installedVersion: installed.version, lockVersion: locked, license: installed.license };
  }
  const runtimes = readJson('apps/desktop/assets/runtime/manifest.json');
  const providers = runtimes.artifacts.map(a => ({
    id: a.id, selectedVersion: a.version, archiveSha256: a.sha256,
    compatibilityReferenceVersion: a.compatibility?.runtimeVersion ?? null,
    delivery: a.delivery ?? 'bundled-provider-resource',
  }));
  if (!providers.some(p => p.id === 'codex')) throw Error('PROVENANCE: selected Codex manifest missing');
  const copilotSdk=readJson('apps/desktop/assets/runtime/copilot-sdk-manifest.json');
  if(copilotSdk.sdkVersion!==packages['@github/copilot-sdk'].installedVersion || copilotSdk.runtimeVersion!==providers.find(p=>p.id==='copilot')?.selectedVersion)
    throw Error('PROVENANCE: Copilot SDK/runtime manifest mismatch');
  return { productVersion: app.version, packages, providers,
    copilotSdkRuntime: {selectedSdkVersion:copilotSdk.sdkVersion,selectedRuntimeVersion:copilotSdk.runtimeVersion,archiveSha256:copilotSdk.sha256},
    runtimeBytesVerified: false, nativeMuseHost: 'USER_MANAGED_NOT_PROBED',
    qualification: 'MANIFEST_CONSISTENCY_ONLY_NOT_PROVIDER_ACCEPTANCE' };
}

export function sourceIdentity({ head, status, files }) {
  if (!/^[0-9a-f]{40,64}$/.test(head)) throw Error('PROVENANCE: Git HEAD unavailable');
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (!sorted.length || sorted.some(f => !/^[0-9a-f]{64}$/.test(f.sha256))) throw Error('PROVENANCE: missing source hashes');
  return { gitHead: head, workingTreeDirty: status.length > 0,
    gitStatusSha256: sha256(status), sourceInputSha256: sha256(JSON.stringify(sorted)),
    sourceFiles: sorted, scope: 'Declared first-party build inputs; excludes generated outputs and private state. Not final publication selection.',
    headAloneIdentifiesBuild: false };
}

export function captureProvenance(root = ROOT) {
  const checked = rel => {
    let current = root;
    for (const part of rel.split('/')) {
      if (!part || part === '.' || part === '..') throw Error('PROVENANCE: unsafe input path');
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) throw Error('PROVENANCE: linked source input refused: ' + rel);
    }
    return current;
  };
  const files = [];
  const visit = rel => {
    const file = checked(rel), stat = lstatSync(file);
    if (/(?:^|\/)(?:\.env(?:\.|$)|\.git|\.dev|node_modules|profiles?|private|credentials?|sessions?|user-data)(?:\/|$)/i.test(rel)) throw Error('PROVENANCE: protected input refused');
    if (stat.isDirectory()) for (const name of readdirSync(file)) visit(rel + '/' + name);
    else if (stat.isFile()) files.push({ path: rel, sha256: sha256(readFileSync(file)) });
    else throw Error('PROVENANCE: nonregular source input');
  };
  const inputs = ['package.json','package-lock.json','tsconfig.base.json','LICENSE','THIRD_PARTY_NOTICES.md',
    'apps/desktop/package.json','apps/desktop/tsconfig.json','apps/desktop/forge.config.js',
    'apps/desktop/src','apps/desktop/assets','apps/desktop/scripts/build.mjs','apps/desktop/scripts/verify-bundle.mjs',
    'apps/desktop/scripts/prepare-provider-engines.mjs','scripts/windows','scripts/build-packages.mjs',
    'scripts/dev/pdf-assets.mjs','scripts/muxboost/package-assets.ts','scripts/muxboost/packaged-manifest.ts','scripts/muxboost/run.mjs','packages/run-identity/src'];
  for (const pkg of ['shared-contracts','path-mapper','persistence','msp-client','runtime-manager','domain','fake-msp-host','mux-relay'])
    inputs.push(...['src','package.json','tsconfig.json'].map(p => `packages/${pkg}/${p}`));
  for (const input of inputs) visit(input);
  const git = args => execFileSync('git', ['--no-optional-locks','-C',root,...args], { windowsHide:true, timeout:30000, maxBuffer:4*1024*1024 });
  const identity = sourceIdentity({ head:git(['rev-parse','HEAD']).toString().trim(),
    status:git(['status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=all']), files });
  const components = componentProvenance(rel => JSON.parse(readFileSync(checked(rel),'utf8')));
  return { schema:1, capturedAt:new Date().toISOString(), identity, components };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(captureProvenance())); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
