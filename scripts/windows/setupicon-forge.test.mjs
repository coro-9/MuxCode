// setupicon-forge.test.mjs — regression for the MUX-02 Squirrel setupIcon
// packaging blocker (independent Windows review, REPAIR_REQUIRED).
//
// The broken state: maker-squirrel `setupIcon: "./assets/icon.ico"` flows
// relative into electron-winstaller/Squirrel, which resolve it against the
// process cwd (repo root) → rcedit `Fatal error: Unable to set icon`, then
// Squirrel DirectoryNotFoundException. A cwd change alone cannot fix the
// second stage; only an absolute path passes both.
//
// Runs anywhere with Node: `node --test scripts/windows/setupicon-forge.test.mjs`

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SETUP_ICON_REL,
  SQUIRREL_MAKER,
  loadMakeTargets,
  resolveSetupIcon,
} from './forge-config.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const appPkg = () =>
  JSON.parse(read('apps/desktop/package.json'));
const squirrelRaw = () =>
  appPkg().config.muxcodeForge.makers.find((m) => m.name === SQUIRREL_MAKER).config;

describe('R5a: setupIcon resolves absolute before Squirrel invocation', () => {
  it('derives an absolute path to the intended MuxCode ICO', () => {
    const abs = resolveSetupIcon();
    assert.ok(isAbsolute(abs), `absolute: ${abs}`);
    assert.ok(existsSync(abs), 'resolved file exists');
    assert.equal(
      realpathSync(abs),
      realpathSync(join(root, 'apps/desktop', SETUP_ICON_REL)),
      'resolves specifically to apps/desktop/assets/icon.ico',
    );
  });

  it('overrides the maker table with the absolute icon, nothing else', () => {
    const raw = squirrelRaw();
    // The hazard this repair exists for: package.json keeps the portable
    // relative value (Forge has no overrideTargets input via package.json),
    // so the override MUST differ exactly here.
    assert.ok(
      !isAbsolute(raw.setupIcon),
      'raw config stays portable-relative (override owns absoluteness)',
    );
    const targets = loadMakeTargets();
    const patched = targets.find((m) => m.name === SQUIRREL_MAKER).config;
    assert.ok(isAbsolute(patched.setupIcon), 'overridden setupIcon absolute');
    assert.equal(
      realpathSync(patched.setupIcon),
      realpathSync(join(root, 'apps/desktop/assets/icon.ico')),
      'override points at the intended ICO',
    );
    for (const key of Object.keys(raw)) {
      if (key === 'setupIcon' || key === 'loadingGif') continue;
      assert.deepEqual(
        patched[key],
        raw[key],
        `identity field untouched: ${key}`,
      );
    }
    assert.equal(
      targets.length,
      appPkg().config.muxcodeForge.makers.length,
      'no maker added or dropped',
    );
  });

  it('needs no repository-root cwd assumption', () => {
    // Resolve from a foreign cwd: derivation must come from the module file
    // location, never process.cwd(). Fails if anyone reintroduces
    // resolve('apps/desktop/...') style cwd-relative logic.
    const probe = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        // file:// specifier: a bare D:\ path is rejected by the Windows ESM
        // loader (ERR_UNSUPPORTED_ESM_URL_SCHEME); file URLs work everywhere.
        `import { resolveSetupIcon, loadMakeTargets } from ${JSON.stringify(pathToFileURL(resolve(root, 'scripts/windows/forge-config.mjs')).href)};
const t = loadMakeTargets().find((m) => m.name === ${JSON.stringify(SQUIRREL_MAKER)}).config;
console.log(JSON.stringify({ icon: resolveSetupIcon(), setupIcon: t.setupIcon }));`,
      ],
      { cwd: tmpdir(), encoding: 'utf8', timeout: 60000 },
    );
    const got = JSON.parse(probe);
    assert.ok(isAbsolute(got.icon), 'absolute from foreign cwd');
    assert.equal(got.setupIcon, got.icon, 'override matches from foreign cwd');
    assert.ok(existsSync(got.icon), 'foreign-cwd resolution hits the real file');
  });

  it('contains no literal machine-specific absolute path', () => {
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
  });
});

describe('R5b: Squirrel AppId and public identity preserved', () => {
  it('retains the legacy install-over-legacy AppId', () => {
    assert.equal(
      squirrelRaw().name,
      'muse_code_desktop_windows',
      'AppId unchanged for upgrade continuity',
    );
    const patched = loadMakeTargets().find(
      (m) => m.name === SQUIRREL_MAKER,
    ).config;
    assert.equal(
      patched.name,
      'muse_code_desktop_windows',
      'override preserves AppId',
    );
  });

  it('keeps public MuxCode identity byte-identical through the override', () => {
    const raw = squirrelRaw();
    const patched = loadMakeTargets().find(
      (m) => m.name === SQUIRREL_MAKER,
    ).config;
    for (const [key, want] of [
      ['exe', 'muxcode.exe'],
      ['title', 'MuxCode'],
      ['setupExe', 'MuxCode-Desktop-Windows-Setup-x64.exe'],
    ]) {
      assert.equal(raw[key], want, `raw ${key}`);
      assert.equal(patched[key], want, `override ${key}`);
    }
    const forge = appPkg().config.muxcodeForge;
    assert.equal(forge.packagerConfig.name, 'MuxCode');
    assert.equal(forge.packagerConfig.executableName, 'muxcode');
    assert.equal(forge.packagerConfig.win32metadata.ProductName, 'MuxCode');
    assert.equal(forge.packagerConfig.win32metadata.FileDescription, 'MuxCode');
    assert.equal(appPkg().productName, 'MuxCode');
  });
});
