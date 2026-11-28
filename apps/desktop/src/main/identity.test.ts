import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  squirrelLoginTarget,
  migrateMuxCodeLoginItem,
  type LoginItemApp,
} from './native-settings.js';
import {
  handleSquirrelStartup,
  ensureInstalledPresentation,
} from './squirrel-startup.js';
import {
  installedIconScript,
  legacyShortcutCleanupScript,
  shortcutIconRepairScript,
} from './legacy-shortcuts.js';
describe('MuxCode Windows identity', () => {
  it('uses the new executable with the same stable read/write startup target', () => {
    assert.deepEqual(squirrelLoginTarget('C:\\app\\app-1.0\\muxcode.exe'), {
      path: 'C:\\app\\Update.exe',
      args: ['--processStart', 'muxcode'],
    });
    const p = JSON.parse(readFileSync('apps/desktop/package.json', 'utf8'));
    assert.equal(p.productName, 'MuxCode');
    assert.equal(p.config.muxcodeForge.packagerConfig.executableName, 'muxcode');
    assert.equal(
      p.config.muxcodeForge.packagerConfig.win32metadata.FileDescription,
      'MuxCode',
    );
    assert.equal(p.config.muxcodeForge.makers[0].config.exe, 'muxcode.exe');
    assert.equal(
      p.config.muxcodeForge.makers[0].config.name,
      'muse_code_desktop_windows',
    );
  });
  it('migrates only the exact legacy startup target, preserving enabled state', () => {
    const writes: unknown[] = [];
    let active = false,
      removed = false;
    const app: LoginItemApp = {
      getPath: () => 'C:\\app\\app-1.0\\muxcode.exe',
      getLoginItemSettings: (opts) =>
        opts?.args?.[1] === 'muse-code'
          ? {
              openAtLogin: !removed,
              launchItems: removed
                ? []
                : [
                    {
                      name: 'Muse Code',
                      path: 'C:\\app\\Update.exe',
                      args: ['--processStart', 'muse-code'],
                      scope: 'user',
                      enabled: true,
                    },
                    {
                      name: 'Unrelated',
                      path: 'C:\\other.exe',
                      args: [],
                      scope: 'user',
                      enabled: true,
                    },
                  ],
            }
          : { openAtLogin: active },
      setLoginItemSettings: (o) => {
        writes.push(o);
        if (o.name === 'MuxCode') active = o.openAtLogin;
        if (o.name === 'Muse Code' && !o.openAtLogin) removed = true;
      },
    };
    assert.equal(migrateMuxCodeLoginItem(app, 'win32'), 'migrated');
    assert.deepEqual(writes, [
      {
        openAtLogin: true,
        name: 'MuxCode',
        path: 'C:\\app\\Update.exe',
        args: ['--processStart', 'muxcode'],
      },
      {
        openAtLogin: false,
        name: 'Muse Code',
        path: 'C:\\app\\Update.exe',
        args: ['--processStart', 'muse-code'],
      },
    ]);
  });
  it('pins userData before the instance lock/stores and sets notification identity', () => {
    const main = readFileSync('apps/desktop/src/main/index.ts', 'utf8');
    assert.ok(
      main.indexOf("app.setPath('userData'") <
        main.indexOf('app.requestSingleInstanceLock()'),
    );
    assert.ok(main.includes('app.setAppUserModelId(WINDOWS_APP_ID)'));
    assert.ok(
      /recordDataCompatibility\(compatibility\);\s*startApp\(\)/.test(main),
    );
  });
  it('runs update identity hooks only after replacement shortcuts and always exits before normal startup', () => {
    for (const fail of [false, true]) {
      const calls: string[] = [];
      handleSquirrelStartup({
        argv: ['muxcode.exe', '--squirrel-updated'],
        platform: 'win32',
        execPath: 'C:\\fixture\\app-1.0\\muxcode.exe',
        spawnUpdateExe: () => {
          calls.push('shortcuts');
          if (fail) throw Error('fixture');
        },
        ensureStartMenuAlias: () => {
          calls.push('alias');
        },
        migrateIdentity: () => {
          calls.push('startup');
        },
        cleanupLegacyShortcuts: () => {
          calls.push('legacy');
        },
        ensureInstalledIcon: () => {
          calls.push('icon');
        },
        quit: () => {
          calls.push('quit');
        },
      });
      assert.deepEqual(
        calls,
        fail
          ? ['shortcuts', 'alias', 'quit']
          : ['shortcuts', 'alias', 'startup', 'legacy', 'icon', 'quit'],
      );
    }
  });
  it('limits installed icon and legacy-link changes to exact owned identities', () => {
    const icon = installedIconScript("C:\\fixture's\\install", readFileSync('apps/desktop/assets/icon.ico')),
      links = legacyShortcutCleanupScript('C:\\fixture\\install');
    assert.ok(icon.includes("fixture''s"));
    assert.ok(icon.includes("DisplayName -cne 'MuxCode'"));
    assert.ok(icon.includes('INSTALL_IDENTITY_MISMATCH'));
    assert.ok(icon.includes('INSTALL_ICON_READBACK_FAILED'));
    assert.ok(links.includes("OwnedTarget $old 'muse-code.exe'"));
    assert.ok(links.includes("OwnedTarget $new 'muxcode.exe'"));
    assert.ok(!links.includes('-Recurse'));
  });
  it('repairs only owned shortcut icons at the stable stub, never lifecycle or foreign links', () => {
    const script = shortcutIconRepairScript("C:\\fixture's\\install");
    assert.ok(script.includes("fixture''s"));
    // Ownership: root stub directly, or Update.exe with a bare processStart.
    assert.ok(script.includes("-ieq $stub"));
    assert.ok(script.includes("--processStart"));
    // Repair target is the version-independent stub only: the single
    // IconLocation write assigns $desired, while a versioned icon path
    // is merely stale evidence that triggers the repair.
    assert.ok(script.includes("$stub+',0'"));
    assert.equal(script.split('$s.IconLocation=').length - 1, 1);
    // Guard rails: no creation, deletion, retargeting, or cache wipes.
    assert.ok(!script.includes('Remove-Item'));
    assert.ok(script.includes('$s.IconLocation=$desired'));
    assert.ok(script.includes('$s.Save()'));
    assert.ok(!script.toLowerCase().includes('iconcache'));
    assert.ok(!script.toLowerCase().includes('ie4uinit'));
    // Per-link isolation: one bad link never aborts the other.
    assert.ok(script.includes('}catch{continue}'));
  });
  it('retries installed presentation only for a MuxCode Squirrel layout', () => {
    const roots: string[] = [];
    const repaired: string[] = [];
    const deps = {
      exists: () => true,
      ensure: (root: string) => {
        roots.push(root);
      },
      repairIcons: (root: string) => {
        repaired.push(root);
      },
    };
    for (const [exe, platform] of [
      ['C:\\fixture\\app-1.0\\muxcode.exe', 'linux'],
      ['C:\\fixture\\app-1.0\\electron.exe', 'win32'],
      ['C:\\fixture\\portable\\muxcode.exe', 'win32'],
      ['C:\\fixture\\app-1.0\\muse-code.exe', 'win32'],
    ])
      ensureInstalledPresentation(exe, platform, deps);
    ensureInstalledPresentation('C:\\fixture\\app-1.0\\muxcode.exe', 'win32', {
      ...deps,
      exists: () => false,
    });
    assert.deepEqual(roots, []);
    assert.deepEqual(repaired, []);
    ensureInstalledPresentation(
      'C:\\fixture\\app-1.0\\muxcode.exe',
      'win32',
      deps,
    );
    assert.deepEqual(roots, ['C:\\fixture']);
    assert.deepEqual(repaired, ['C:\\fixture']);
  });
});
