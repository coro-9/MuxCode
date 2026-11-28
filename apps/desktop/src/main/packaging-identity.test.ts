import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

/**
 * REL-001 packaging-identity regression guard (offline, read-only). Reads the
 * declarative forge table in apps/desktop/package.json and asserts the Squirrel
 * identity contract the historic packaging work established. Drift here would
 * silently change the installed product identity; this fails closed instead.
 * Runs with cwd = repo root (same convention as the other bundled suites).
 */
const pkg = JSON.parse(readFileSync('apps/desktop/package.json', 'utf8'));
const forge = pkg.config?.muxcodeForge;
const squirrel = forge?.makers?.find?.((m: { name?: string }) => m?.name === '@electron-forge/maker-squirrel');
const zip = forge?.makers?.find?.((m: { name?: string }) => m?.name === '@electron-forge/maker-zip');

describe('REL-001 Windows packaging identity invariants', () => {
  it('keeps the canonical Squirrel package identity', () => {
    assert.equal(forge?.packagerConfig?.name, 'MuxCode');
    assert.equal(forge?.packagerConfig?.executableName, 'muxcode');
    assert.equal(forge?.packagerConfig?.asar, true);
    assert.equal(squirrel?.config?.name, 'muse_code_desktop_windows');
    assert.equal(squirrel?.config?.exe, 'muxcode.exe');
    assert.equal(squirrel?.config?.setupExe, 'MuxCode-Desktop-Windows-Setup-x64.exe');
    assert.equal(squirrel?.config?.noMsi, true);
  });

  it('keeps Windows-only makers and the portable win32 icon table', () => {
    assert.equal(forge?.makers?.length, 2);
    assert.deepEqual(zip?.platforms, ['win32']);
    assert.equal(forge?.packagerConfig?.icon, './assets/icon');
    assert.equal(squirrel?.config?.setupIcon, './assets/icon.ico');
    assert.equal(forge?.packagerConfig?.win32metadata?.ProductName, 'MuxCode');
  });

  it('keeps forge pointing at the file Forge actually loads', () => {
    assert.equal(pkg.config?.forge, './forge.config.js');
  });
});
