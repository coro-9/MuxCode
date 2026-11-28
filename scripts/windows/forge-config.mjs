// forge-config.mjs — portable icon resolution for MUX-02/MUX-03 packaging.
//
// MUX-02 (setupIcon): `apps/desktop/package.json` declares the maker-squirrel
// `setupIcon` as the relative path `./assets/icon.ico`. Electron Forge passes
// that value through to electron-winstaller/Squirrel, which resolve it against
// the PROCESS cwd (the repository root when package.ps1 runs), producing a
// missing `<root>/assets/icon.ico` and `rcedit: Fatal error: Unable to set
// icon`. Changing cwd is NOT sufficient (a second stage re-resolves against
// the root), so the make step receives fully-resolved maker targets via
// Forge's documented `overrideTargets` make option (see forge-local.mjs).
//
// MUX-03 (packagerConfig.icon): the sibling defect. package.json declares the
// packager `icon` as `./assets/icon` (electron-packager format: NO file
// extension — @electron/packager 18.4.4 `normalizeIconExtension('.ico')`
// appends `.ico`, then checks existence against the PROCESS cwd). From the
// repository root that is `<root>/assets/icon.ico`, which does not exist, so
// electron-packager only warns (`Could not find icon ... skipping`) and keeps
// the DEFAULT Electron executable icon in muxcode.exe — silently.
//
// Why a forge config FILE (injection point, Forge 7.4.0, verified in
// node_modules): `api.package()` accepts only
// { dir, interactive, arch, platform, outDir } and `api.make()` adds only
// `overrideTargets` (maker targets — it CANNOT touch packagerConfig). Both
// read the forge config from disk on every call, and `config.forge` supports
// exactly one source: an inline object OR a path to a JS file (loaded via
// `import(pathToFileURL(...))`, object or (async) function export). Env-var
// backfill (`ELECTRON_FORGE_*` proxify) only fills MISSING keys and is dropped
// by the `{ ...forgeConfig.packagerConfig }` spread in Forge's package step,
// so it cannot carry the icon either. Therefore the supported injection point
// for PackagerOptions is `apps/desktop/forge.config.js`, which re-exports
// `buildForgeConfig()` below. package.json keeps the portable DECLARATIVE
// table under `config.muxcodeForge` (relative icon values, machine-
// independent); this module derives the EFFECTIVE absolute values from THIS
// file's own location (never cwd, never a machine-specific literal).

import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkedPath, forgeIgnore, validateSourceInputs, validateResourceInputs, walkChecked } from './package-input-policy.mjs';
import { verifyThirdPartyNotices } from './verify-third-party-notices.mjs';
import { verifiedElectronZipDirectory } from './offline-electron.mjs';
import { capturePackagingDependencies, verifyPackagingDependencies } from './packaging-dependencies.mjs';

const SCRIPTS_WINDOWS = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPTS_WINDOWS, '..', '..');
const APP_DIR = resolve(REPO_ROOT, 'apps/desktop');
export const SQUIRREL_MAKER = '@electron-forge/maker-squirrel';
export const SETUP_ICON_REL = 'assets/icon.ico';
// Packager format: no extension. @electron/packager appends `.ico` on win32
// (`normalizeIconExtension`) and probes existence relative to the process cwd,
// so only an ABSOLUTE value survives a foreign cwd.
export const APP_ICON_REL = 'assets/icon';
export const FORGE_CONFIG_FILE = './forge.config.js';
export const SQUIRREL_TEMPLATE_REL = 'scripts/windows/muxcode.nuspectemplate';
// Maker-only artwork stays outside the application/ASAR input inventory.
export const LOADING_GIF_REL = 'scripts/windows/assets/muxcode-loading.gif';

function readAppPackage() {
  return JSON.parse(readFileSync(resolve(APP_DIR, 'package.json'), 'utf8'));
}

/**
 * Portable declarative forge table. Lives in apps/desktop/package.json under
 * `config.muxcodeForge` (NOT `config.forge`, which must stay a file pointer
 * so Forge loads forge.config.js). Values stay relative and portable; the
 * effective absolute config is derived by buildForgeConfig().
 */
export function readDeclarativeForge() {
  const pkg = readAppPackage();
  const table = pkg?.config?.muxcodeForge;
  if (!table || typeof table !== 'object' || Array.isArray(table))
    throw Error(
      'Declarative forge table missing: expected config.muxcodeForge in apps/desktop/package.json.',
    );
  if (!table.packagerConfig || !Array.isArray(table.makers))
    throw Error('Declarative forge table must carry packagerConfig and makers.');
  return table;
}

/** Absolute filesystem path of the intended MuxCode setup icon. */
export function resolveSetupIcon() {
  return resolve(APP_DIR, SETUP_ICON_REL);
}

/** Physical absolute path passed to electron-winstaller's supported loadingGif. */
export function resolveLoadingGif() {
  return checkedPath(REPO_ROOT, LOADING_GIF_REL);
}

/**
 * Absolute filesystem path of the intended MuxCode app icon in the exact
 * format electron-packager expects: absolute, WITHOUT the `.ico` extension
 * (the packager appends it per platform). `resolveAppIcon() + '.ico'` is the
 * on-disk ICO.
 */
export function resolveAppIcon() {
  return resolve(APP_DIR, APP_ICON_REL);
}

/**
 * Effective Forge configuration: a deep clone of the declarative table with
 * the app icon (`packagerConfig.icon`) and the Squirrel `setupIcon` resolved
 * to portable absolute paths. Every identity field passes through
 * byte-identical. Already-absolute values pass through untouched
 * (idempotent).
 */
export function buildForgeConfig() {
  const table = JSON.parse(JSON.stringify(readDeclarativeForge()));
  const electronZipDir = verifiedElectronZipDirectory(REPO_ROOT, process.env.MUXCODE_ELECTRON_ZIP_DIR);
  if (electronZipDir) table.packagerConfig.electronZipDir = electronZipDir;
  table.packagerConfig.extraResource = [resolve(APP_DIR, 'provider-engines'),resolve(APP_DIR,'muxboost-assets')];
  let inputPolicy, dependencySnapshot;
  table.packagerConfig.derefSymlinks = false;
  // All JavaScript dependencies are bundled and checked by verify-bundle.
  // Exact app-local assets are audited before/after copying below. Flora's
  // default pruning incorrectly skips the repository's hoisted node_modules.
  table.packagerConfig.prune = false;
  table.packagerConfig.ignore = forgeIgnore(APP_DIR, () => {
    if (!inputPolicy) throw Error('PACKAGE_INPUT: pre-copy input gate did not run');
    return inputPolicy;
  });
  table.packagerConfig.beforeCopy = [(buildPath, version, platform, arch, done) => {
    try {
      inputPolicy = validateSourceInputs(APP_DIR);
      dependencySnapshot = capturePackagingDependencies({ repoRoot: REPO_ROOT, appDir: APP_DIR, platform, arch });
      verifyThirdPartyNotices();
      // Retain the existing exact dist/content/import gate, in addition to
      // the whole-app policy. No compilation or acquisition in this check.
      execFileSync(process.execPath, [resolve(APP_DIR,'scripts/verify-bundle.mjs'),resolve(APP_DIR,'dist')], {stdio:'inherit',windowsHide:true});
      done();
    } catch (error) { done(error); }
  }];
  table.packagerConfig.afterCopy = [(buildPath, version, platform, arch, done) => {
    try {
      if (!inputPolicy) throw Error('PACKAGE_INPUT: missing pre-copy policy');
      const entries=[];
      walkChecked(buildPath, entry => { inputPolicy.assertEntry(entry); entries.push(entry); });
      inputPolicy.assertEntries(entries);
      verifyPackagingDependencies(buildPath, dependencySnapshot);
      for (const name of ['LICENSE.md','NOTICE.md','source-provenance.json']) checkedPath(buildPath,'assets/legal/elkjs/'+name);
      done();
    } catch (error) { done(error); }
  }];
  // Packager 18 passes its staging root here, after copying extraResource.
  // Those resources are outside the app/ASAR afterCopy hook above.
  table.packagerConfig.afterCopyExtraResources = [(buildPath, version, platform, arch, done) => {
    try {
      if (!inputPolicy) throw Error('PACKAGE_INPUT: missing pre-copy policy');
      validateResourceInputs(resolve(buildPath,'resources'),inputPolicy);
      done();
    } catch (error) { done(error); }
  }];
  const appVersion = readAppPackage().version;
  // Windows EXE resources (resedit) accept at most four dot-separated
  // NUMERIC components; a semver prerelease like 0.1.0-beta.13.0-review
  // carries five. beta.13.0 replaced the per-release lookup table with one
  // mechanical transcription: `M.m.p-beta.<a>[.<b>…]-review` becomes
  // `M.m.<a>[.<b>|0]` — ordered above the previous release line and
  // truthful to the handoff version. Squirrel/nupkg/registry identity
  // still reads package.json via maker-squirrel/convertVersion, so this
  // touches EXE FileVersion/ProductVersion resources only. A future
  // -review beta needs no edit here; non-matching versions pass through.
  const reviewMatch = /^(\d+)\.(\d+)\.\d+-beta\.?(\d+(?:\.\d+)*)-review$/.exec(appVersion);
  if (reviewMatch !== null) {
    const betaParts = reviewMatch[3].split('.').map(Number).filter(Number.isFinite);
    table.packagerConfig.appVersion = `${reviewMatch[1]}.${reviewMatch[2]}.${betaParts[0]}.${betaParts[1] ?? 0}`;
  }
  if (
    typeof table.packagerConfig.icon === 'string' &&
    !isAbsolute(table.packagerConfig.icon)
  ) {
    table.packagerConfig.icon = resolveAppIcon();
  }
  for (const maker of table.makers) {
    if (maker?.name === SQUIRREL_MAKER && maker.config) {
      // electron-winstaller 5.4.4 supports both options. Its default file
      // table omits these two Electron root files; retain them explicitly.
      // The derived template preserves that table and omits optional iconUrl
      // when empty, instead of advertising the supplier's public icon URL.
      maker.config.nuspecTemplate = checkedPath(REPO_ROOT, SQUIRREL_TEMPLATE_REL);
      maker.config.iconUrl = '';
      maker.config.loadingGif = resolveLoadingGif();
      maker.config.additionalFiles = [
        { src: 'LICENSES.chromium.html', target: 'lib\\net45\\LICENSES.chromium.html' },
        { src: 'version', target: 'lib\\net45\\version' },
      ];
    }
    if (
      maker?.name === SQUIRREL_MAKER &&
      maker.config &&
      typeof maker.config.setupIcon === 'string' &&
      !isAbsolute(maker.config.setupIcon)
    ) {
      maker.config.setupIcon = resolveSetupIcon();
    }
  }
  return table;
}

/**
 * Maker targets for `api.make({ overrideTargets })`: the effective makers
 * from buildForgeConfig(). The Squirrel setupIcon is already absolute there,
 * so the historical relative hazard cannot resurface even if a caller skips
 * this override; every other maker entry and identity field passes through
 * byte-identical.
 */
export function loadMakeTargets() {
  const makers = buildForgeConfig().makers;
  if (!Array.isArray(makers) || !makers.length)
    throw Error('Forge maker table missing in the effective forge config.');
  return makers;
}

/**
 * Load the EFFECTIVE forge config exactly the way Forge 7.4.0 does for the
 * packaging stage: resolve `config.forge` in apps/desktop/package.json to a
 * file, dynamic-import it, unwrap the default export, and call it when it is
 * a function. Used by tests to prove what the packager will receive.
 */
export async function loadEffectiveForgeConfig() {
  const pkg = readAppPackage();
  const pointer = pkg?.config?.forge;
  if (typeof pointer !== 'string' || !pointer)
    throw Error(
      'Expected config.forge in apps/desktop/package.json to point at the forge config file.',
    );
  const file = resolve(APP_DIR, pointer);
  const loaded = await import(pathToFileURL(file).href);
  const exported = 'default' in loaded ? loaded.default : loaded;
  return typeof exported === 'function' ? await exported() : exported;
}
