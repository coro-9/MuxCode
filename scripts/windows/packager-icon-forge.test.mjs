// packager-icon-forge.test.mjs — regression for the MUX-03 app-exe icon
// packaging defect (independent Windows review, REPAIR_REQUIRED).
//
// The broken state: `packagerConfig.icon: "./assets/icon"` flows relative
// into @electron/packager 18.4.4, whose `normalizeIconExtension('.ico')`
// appends `.ico` and probes existence against the PROCESS cwd (repository
// root when package.ps1 runs) → `<root>/assets/icon.ico` is missing → the
// packager only warns (`Could not find icon ... skipping`) and keeps the
// DEFAULT Electron executable icon in muxcode.exe. Silent fallback, so the
// Setup EXE icon can look right while muxcode.exe stays wrong.
//
// The repair: package.json keeps the portable DECLARATIVE table under
// `config.muxcodeForge` and points `config.forge` at
// `apps/desktop/forge.config.js`, which re-exports `buildForgeConfig()` —
// the absolute icon derivation. Forge 7.4.0 loads that file for BOTH the
// package stage (`api.package`, which accepts no config override) and the
// make stage, so the effective config always carries an absolute icon.
//
// This test proves the EFFECTIVE configuration, not a source string. It must
// FAIL against the broken relative packagerConfig shape.
//
// Runs anywhere with Node: `node --test scripts/windows/packager-icon-forge.test.mjs`

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  APP_ICON_REL,
  FORGE_CONFIG_FILE,
  SETUP_ICON_REL,
  SQUIRREL_MAKER,
  buildForgeConfig,
  loadEffectiveForgeConfig,
  readDeclarativeForge,
  resolveAppIcon,
} from './forge-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const appPkg = () => JSON.parse(read('apps/desktop/package.json'));
const EXPECTED_ICO = join(root, 'apps/desktop', SETUP_ICON_REL);

describe('MUX-03: effective packagerConfig.icon is absolute and official', () => {
  it('(1,2,3) effective icon is absolute, points at the official ICO, file exists', () => {
    const effective = buildForgeConfig();
    const icon = effective.packagerConfig.icon;
    assert.ok(isAbsolute(icon), `effective icon absolute: ${icon}`);
    // Packager format: absolute path WITHOUT extension; + '.ico' is the ICO.
    assert.ok(
      realpathSync(`${icon}.ico`) === realpathSync(EXPECTED_ICO),
      'effective icon resolves exactly to apps/desktop/assets/icon.ico',
    );
    assert.ok(existsSync(`${icon}.ico`), 'target ICO exists on disk');
    assert.equal(
      realpathSync(resolveAppIcon() + '.ico'),
      realpathSync(EXPECTED_ICO),
      'resolveAppIcon() agrees',
    );
  });

  it('fails against the broken shape: the old relative value misses from a foreign cwd', () => {
    // What electron-packager 18.4.4 does: append `.ico`, probe existence
    // against the process cwd. From the repo root the probe misses, so the
    // packager warns and keeps the default Electron exe icon.
    const declarative = readDeclarativeForge();
    assert.ok(
      !isAbsolute(declarative.packagerConfig.icon),
      'declarative source stays portable-relative (effectiveness comes from the derivation)',
    );
    const brokenProbe = resolve(root, `${declarative.packagerConfig.icon}.ico`);
    assert.ok(
      !existsSync(brokenProbe),
      `broken relative value must MISS from the repo-root cwd: ${brokenProbe}`,
    );
    const effective = buildForgeConfig();
    assert.notEqual(
      effective.packagerConfig.icon,
      declarative.packagerConfig.icon,
      'effective config must differ from the raw relative value (else the bug is back)',
    );
  });

  it('(4) resolution works from a foreign cwd through the Forge file chain', async () => {
    // Full chain a packaging run sees: package.json pointer → forge.config.js
    // → buildForgeConfig(), with derivation from the module location, never
    // process.cwd(). Fails if anyone reintroduces cwd-relative logic.
    const probe = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { loadEffectiveForgeConfig } from ${JSON.stringify(pathToFileURL(resolve(root, 'scripts/windows/forge-config.mjs')).href)};
const e = await loadEffectiveForgeConfig();
console.log(JSON.stringify({ icon: e.packagerConfig.icon, setupIcon: e.makers.find((m) => m.name === ${JSON.stringify(SQUIRREL_MAKER)}).config.setupIcon }));`,
      ],
      { cwd: tmpdir(), encoding: 'utf8', timeout: 60000 },
    );
    const got = JSON.parse(probe);
    assert.ok(isAbsolute(got.icon), `absolute from foreign cwd: ${got.icon}`);
    assert.equal(
      realpathSync(`${got.icon}.ico`),
      realpathSync(EXPECTED_ICO),
      'foreign-cwd resolution hits the intended ICO',
    );
    assert.ok(existsSync(`${got.icon}.ico`), 'foreign-cwd target exists');
  });

  it('Forge file wiring: package.json points at the config file, file delegates', () => {
    assert.equal(
      appPkg().config.forge,
      FORGE_CONFIG_FILE,
      'package.json delegates the effective config to forge.config.js',
    );
    assert.ok(
      existsSync(join(root, 'apps/desktop', FORGE_CONFIG_FILE)),
      'forge.config.js exists beside package.json',
    );
    const entry = read('apps/desktop/forge.config.js');
    assert.match(entry, /buildForgeConfig/, 'entry delegates to the composition module');
    assert.match(
      entry,
      /scripts\/windows\/forge-config\.mjs/,
      'entry reuses the canonical derivation (no second mechanism)',
    );
  });

  it('(5) no literal machine-specific drive path exists', () => {
    for (const rel of [
      'scripts/windows/forge-config.mjs',
      'scripts/windows/forge-local.mjs',
      'apps/desktop/forge.config.js',
      'apps/desktop/package.json',
    ]) {
      const text = read(rel);
      assert.ok(!/[A-Za-z]:\\/.test(text), `no Windows literal in ${rel}`);
      assert.ok(
        !text.includes('/mnt/') && !text.includes('/home/'),
        `no POSIX literal in ${rel}`,
      );
    }
    // The effective icon IS absolute at runtime (derived); the point is it is
    // derived from the module location, never a pasted machine literal.
    assert.equal(
      buildForgeConfig().packagerConfig.icon,
      resolveAppIcon(),
      'effective icon is derived, never a pasted literal',
    );
  });

  it('(6,7) setupIcon remains correctly absolute, Squirrel AppId unchanged', () => {
    const effective = buildForgeConfig();
    const patched = effective.makers.find((m) => m.name === SQUIRREL_MAKER).config;
    assert.ok(isAbsolute(patched.setupIcon), 'effective setupIcon absolute');
    assert.equal(
      realpathSync(patched.setupIcon),
      realpathSync(EXPECTED_ICO),
      'effective setupIcon is the intended ICO',
    );
    assert.equal(
      patched.name,
      'muse_code_desktop_windows',
      'legacy Squirrel AppId preserved for install-over-legacy continuity',
    );
  });

  it('(8) public MuxCode identity unchanged through the composition', () => {
    const effective = buildForgeConfig();
    assert.equal(effective.packagerConfig.name, 'MuxCode');
    assert.equal(effective.packagerConfig.executableName, 'muxcode');
    assert.equal(effective.packagerConfig.win32metadata.ProductName, 'MuxCode');
    assert.equal(effective.packagerConfig.win32metadata.FileDescription, 'MuxCode');
    assert.equal(appPkg().productName, 'MuxCode');
    const makers = effective.makers.find((m) => m.name === SQUIRREL_MAKER).config;
    assert.equal(makers.exe, 'muxcode.exe');
    assert.equal(makers.title, 'MuxCode');
    assert.equal(makers.setupExe, 'MuxCode-Desktop-Windows-Setup-x64.exe');
    // Declarative source agrees field-for-field (no drift between the two).
    const declarative = readDeclarativeForge();
    for (const key of ['name', 'executableName']) {
      assert.equal(effective.packagerConfig[key], declarative.packagerConfig[key]);
    }
    assert.deepEqual(
      effective.packagerConfig.win32metadata,
      declarative.packagerConfig.win32metadata,
    );
    for (const key of ['exe', 'title', 'setupExe', 'name']) {
      const raw = declarative.makers.find((m) => m.name === SQUIRREL_MAKER).config;
      assert.equal(makers[key], raw[key], `maker identity untouched: ${key}`);
    }
  });

  it('(9,10) old Astra logo not referenced; default Electron icon never selected', () => {
    const sources = [
      read('scripts/windows/forge-config.mjs'),
      read('apps/desktop/forge.config.js'),
      read('apps/desktop/package.json'),
    ].join('\n');
    assert.doesNotMatch(sources, /app-tile|tray-negative|tray-positive/);
    const effectiveJson = JSON.stringify(buildForgeConfig());
    assert.doesNotMatch(effectiveJson, /app-tile|tray-negative|tray-positive/);
    assert.doesNotMatch(effectiveJson, /electron\.ico/i);
    assert.ok(
      buildForgeConfig().packagerConfig.icon.replaceAll('\\', '/').endsWith('assets/icon'),
      'icon basename is the MuxCode asset, not an Electron default',
    );
  });
});

describe('MUX-03: declarative table stays portable', () => {
  it('package.json carries no absolute icon; derivation owns absoluteness', () => {
    const declarative = readDeclarativeForge();
    assert.equal(
      declarative.packagerConfig.icon,
      `./${APP_ICON_REL}`,
      'declarative icon stays the portable relative value',
    );
    const rawSetup = declarative.makers.find((m) => m.name === SQUIRREL_MAKER).config;
    assert.equal(rawSetup.setupIcon, `./${SETUP_ICON_REL}`);
  });
});
