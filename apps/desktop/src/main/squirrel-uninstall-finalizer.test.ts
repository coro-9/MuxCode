import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleSquirrelStartup } from './squirrel-startup.js';
import { startSquirrelUninstallFinalizer } from './squirrel-uninstall-finalizer.js';

describe('Squirrel uninstall finalizer lifecycle', () => {
  it('acquires only for a genuine uninstall event, then returns before the callback quits', () => {
    for (const event of ['--squirrel-install', '--squirrel-updated', '--squirrel-uninstall', '--squirrel-obsolete']) {
      const calls: string[] = [];
      const handled = handleSquirrelStartup({ argv: ['muxcode.exe', event], platform: 'win32', execPath: 'C:\\fixture\\app-1.0.2\\muxcode.exe', spawnUpdateExe: () => { calls.push('shortcuts'); },
        ensureStartMenuAlias: () => {}, removeStartMenuAlias: () => { calls.push('remove-alias'); }, migrateIdentity: () => {}, cleanupLegacyShortcuts: () => {}, ensureInstalledIcon: () => {},
        startUninstallFinalizer: () => { calls.push('acquire-parent'); }, quit: () => { calls.push('quit'); } });
      assert.equal(handled, true);
      assert.equal(calls.includes('acquire-parent'), event === '--squirrel-uninstall');
      if (event === '--squirrel-uninstall') assert.deepEqual(calls, ['shortcuts', 'remove-alias', 'acquire-parent', 'quit']);
    }
  });
  it('still quits when native acquisition fails, without pretending cleanup completed', () => {
    const calls: string[] = [];
    handleSquirrelStartup({ argv: ['muxcode.exe', '--squirrel-uninstall'], platform: 'win32', execPath: 'C:\\fixture\\app-1.0.2\\muxcode.exe', spawnUpdateExe: () => {}, removeStartMenuAlias: () => {},
      startUninstallFinalizer: () => { calls.push('acquire'); throw Error('fixture refusal'); }, quit: () => { calls.push('quit'); } });
    assert.deepEqual(calls, ['acquire', 'quit']);
  });
  it('does not acquire a helper or quit on a normal application launch', () => {
    let sideEffects = 0;
    assert.equal(handleSquirrelStartup({ argv: ['muxcode.exe'], platform: 'win32', execPath: 'C:\\fixture\\app-1.0.2\\muxcode.exe', spawnUpdateExe: () => { sideEffects++; }, startUninstallFinalizer: () => { sideEffects++; }, quit: () => { sideEffects++; } }), false);
    assert.equal(sideEffects, 0);
  });
  it('rejects a fixture executable before any operating-system helper can launch', () => {
    assert.throws(() => startSquirrelUninstallFinalizer('C:\\fixture\\app-1.0.2\\muxcode.exe'), /UNINSTALL_CALLBACK_IDENTITY/);
  });
});
