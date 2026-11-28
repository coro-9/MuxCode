import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStartMenuAliasScript,
  evaluateShortcutPair,
  findProductUninstallEntry,
  flatShortcutPath,
  flatStartMenuShortcutPath,
  quotePowerShellSingleQuoted,
  stableShimTarget,
  startMenuProgramsDir,
  squirrelUpdateExeArgs,
  validateProductMetadata,
} from './installer.js';

describe('squirrel Update.exe argv (single source of truth)', () => {
  it('creates on install/updated with one shared argv (no duplicates)', () => {
    const install = squirrelUpdateExeArgs('muse-code.exe', 'install');
    const updated = squirrelUpdateExeArgs('muse-code.exe', 'updated');
    assert.deepEqual(install, ['--createShortcut', 'muse-code.exe']);
    // Identical argv overwrites identical fixed paths: reinstall/update
    // cannot duplicate shortcuts by construction.
    assert.deepEqual(updated, install);
  });

  it('removes with the same exe name on uninstall', () => {
    assert.deepEqual(squirrelUpdateExeArgs('muse-code.exe', 'uninstall'), [
      '--removeShortcut',
      'muse-code.exe',
    ]);
  });

  it('needs no Update.exe call on obsolete', () => {
    assert.equal(squirrelUpdateExeArgs('muse-code.exe', 'obsolete'), null);
  });
});

describe('flat Start Menu alias paths (installer contract)', () => {
  const appData = 'C:\\Users\\Layla\\AppData\\Roaming';

  it('builds the Programs dir and flat link path', () => {
    assert.equal(
      startMenuProgramsDir(appData),
      'C:\\Users\\Layla\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs',
    );
    assert.equal(
      flatStartMenuShortcutPath(appData, 'Muse Code'),
      'C:\\Users\\Layla\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Muse Code.lnk',
    );
    assert.equal(
      flatShortcutPath('C:\\Users\\Layla\\Desktop', 'Muse Code'),
      'C:\\Users\\Layla\\Desktop\\Muse Code.lnk',
    );
  });

  it('targets the version-independent shim, never a versioned path', () => {
    const target = stableShimTarget(
      'C:\\Users\\Layla\\AppData\\Local\\muse_code_desktop_windows',
      'muse-code.exe',
    );
    assert.equal(
      target,
      'C:\\Users\\Layla\\AppData\\Local\\muse_code_desktop_windows\\muse-code.exe',
    );
    assert.ok(!target.includes('app-'), 'must not point into app-<version>');
  });

  it('emits the exact inbox-powershell alias script with quoting', () => {
    const script = buildStartMenuAliasScript(
      'C:\\A\\Programs\\Muse Code.lnk',
      'C:\\A\\Local\\muse_code_desktop_windows\\muse-code.exe',
      'C:\\A\\Local\\muse_code_desktop_windows',
    );
    assert.ok(script.includes('WScript.Shell'), 'uses WScript.Shell');
    assert.ok(
      script.includes(`$sc.TargetPath = 'C:\\A\\Local\\muse_code_desktop_windows\\muse-code.exe'`),
      'target embedded',
    );
    assert.ok(script.includes('$sc.Save()'), 'saves (overwrite, no dupes)');
    assert.ok(
      script.includes(`$sc.IconLocation = 'C:\\A\\Local\\muse_code_desktop_windows\\muse-code.exe'`),
      'alias pins the packaged exe icon (no inherited stale tile)',
    );
  });

  it('doubles embedded single quotes for PowerShell', () => {
    assert.equal(quotePowerShellSingleQuoted(`a'b`), `'a''b'`);
  });
});

describe('shortcut-pair contract verdict', () => {
  it('fails when only the Desktop shortcut exists', () => {
    assert.equal(
      evaluateShortcutPair(true, false),
      'fail-startmenu-missing',
    );
  });

  it('fails when only the Start Menu shortcut exists', () => {
    assert.equal(
      evaluateShortcutPair(false, true),
      'fail-desktop-missing',
    );
  });

  it('fails when both are missing', () => {
    assert.equal(evaluateShortcutPair(false, false), 'fail-both-missing');
  });

  it('passes only when both are present', () => {
    assert.equal(evaluateShortcutPair(true, true), 'pass');
  });
});

describe('uninstall-registry product lookup', () => {
  it('ignores unrelated rows with no DisplayName', () => {
    const entry = findProductUninstallEntry(
      [
        { displayVersion: '1.0' },
        {},
        { displayName: 'Some Driver Package' },
        {
          displayName: 'Muse Code',
          displayVersion: '0.1.0',
          uninstallString: 'C:\\A\\Update.exe --uninstall',
        },
      ],
      'Muse Code',
    );
    assert.ok(entry !== null, 'must find the product entry');
    assert.equal(entry.displayVersion, '0.1.0');
  });

  it('returns null when the product entry is missing', () => {
    assert.equal(
      findProductUninstallEntry(
        [{ displayName: 'Other App' }, {}],
        'Muse Code',
      ),
      null,
    );
    assert.equal(findProductUninstallEntry([], 'Muse Code'), null);
  });

  it('matches case-insensitively like the validator filter', () => {
    const entry = findProductUninstallEntry(
      [{ displayName: 'muse code' }],
      'Muse Code',
    );
    assert.ok(entry !== null);
  });
});

describe('product metadata fail-closed checks', () => {
  const good = {
    displayName: 'Muse Code',
    displayVersion: '0.1.0',
    publisher: 'Muse Code Desktop Windows Contributors',
    uninstallString: 'C:\\A\\Update.exe --uninstall',
    installLocation: 'C:\\A',
  };

  it('passes present-and-correct metadata', () => {
    assert.deepEqual(validateProductMetadata(good, 'Muse Code'), []);
  });

  it('flags a wrong display name', () => {
    assert.deepEqual(
      validateProductMetadata({ ...good, displayName: 'Muse Code Beta' }, 'Muse Code'),
      ['DISPLAY_NAME_MISMATCH'],
    );
  });

  it('flags missing uninstall information', () => {
    assert.deepEqual(
      validateProductMetadata({ ...good, uninstallString: '' }, 'Muse Code'),
      ['UNINSTALL_STRING_MISSING'],
    );
    assert.deepEqual(
      validateProductMetadata({ ...good, uninstallString: undefined }, 'Muse Code'),
      ['UNINSTALL_STRING_MISSING'],
    );
  });
});
