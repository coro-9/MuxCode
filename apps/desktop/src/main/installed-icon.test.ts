import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { installedIconScript, INSTALLED_ICON_STDIN_COMMAND } from './legacy-shortcuts.js';

const authorityPath = resolve('apps/desktop/assets/icon.ico');
const authority = readFileSync(authorityPath);
const decoder = resolve('scripts/icon/verify-installed-appico.py');
const quote = (s: string) => "'" + s.replace(/'/g, "''") + "'";
const python = process.env['MUXCODE_ICON_PYTHON'] || 'python';

function fixture(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "mux03 icon's-"));
  try {
    writeFileSync(join(root, 'muxcode.exe'), 'fixture only, never executed');
    writeFileSync(join(root, 'Update.exe'), 'fixture only, never executed');
    run(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function reconcile(root: string, state: 'absent' | 'owned' | 'foreign') {
  // Mock ONLY registry access. The production script and its real filesystem
  // writes run under native PowerShell, in an isolated fixture installation.
  const input = `
$global:entry=${state === 'absent' ? '$null' : `@{DisplayName='${state === 'owned' ? 'MuxCode' : 'Other'}';UninstallString=${quote('"' + join(root, 'Update.exe') + '" --uninstall')};DisplayIcon='old'}`}
function Get-ItemProperty { param($LiteralPath,$ErrorAction) $global:entry }
function Set-ItemProperty { param($LiteralPath,$Name,$Value,$Type) $global:entry[$Name]=$Value }
& {
${installedIconScript(root, authority)}
}
if($null -ne $global:entry){[Console]::Write($global:entry.DisplayIcon)}
`;
  return spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', INSTALLED_ICON_STDIN_COMMAND,
  ], { input, encoding: 'utf8', timeout: 20_000, windowsHide: true });
}

function verify(file: string) {
  const r = spawnSync(python, ['-B', decoder, authorityPath, file], {
    encoding: 'utf8', timeout: 30_000, windowsHide: true,
  });
  assert.equal(r.status, 0, r.stderr || r.error?.message);
  return JSON.parse(r.stdout);
}

describe('installed app.ico uses the complete corrected authority', { skip: process.platform !== 'win32' }, () => {
  it('creates all nine transparent frames before ARP exists, preventing the Squirrel fallback', () => fixture((root) => {
    const r = reconcile(root, 'absent');
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    const file = join(root, 'app.ico');
    assert.deepEqual(readFileSync(file), authority);
    verify(file);
  }));

  it('replaces an obsolete opaque 16px frame, validates every frame, and stays idempotent', () => fixture((root) => {
    const file = join(root, 'app.ico');
    const seed = spawnSync(python, ['-B', decoder, '--stale16', authorityPath, file], {
      encoding: 'utf8', timeout: 30_000, windowsHide: true,
    });
    assert.equal(seed.status, 0, seed.stderr);
    const negative = spawnSync(python, ['-B', decoder, authorityPath, file], {
      encoding: 'utf8', timeout: 30_000, windowsHide: true,
    });
    assert.notEqual(negative.status, 0, 'opaque 16px must fail before reconciliation');
    assert.match(negative.stderr, /16: alpha range/);
    const r = reconcile(root, 'owned');
    assert.equal(r.status, 0, r.stderr || r.error?.message);
    assert.equal(r.stdout.trim(), join(root, 'muxcode.exe') + ',0');
    assert.deepEqual(readFileSync(file), authority);
    const report = verify(file);
    assert.deepEqual(report.opaque_mutations_rejected, [16,20,24,32,40,48,64,128,256]);
    utimesSync(file, new Date('2020-01-01Z'), new Date('2020-01-01Z'));
    const before = statSync(file).mtimeMs;
    const again = reconcile(root, 'owned');
    assert.equal(again.status, 0, again.stderr);
    assert.equal(statSync(file).mtimeMs, before, 'unchanged ICO is not rewritten');
    const evidence = process.env['MUXCODE_APPICO_EVIDENCE_DIR'];
    if (evidence) {
      mkdirSync(evidence, { recursive: true });
      copyFileSync(file, join(evidence, 'generated-app.ico'));
      writeFileSync(join(evidence, 'generated-frame-validation.json'), JSON.stringify(report, null, 2) + '\n');
    }
  }));

  it('rejects a foreign ARP owner and an incomplete install without writing app.ico', () => fixture((root) => {
    const foreign = reconcile(root, 'foreign');
    assert.notEqual(foreign.status, 0);
    assert.match(foreign.stderr, /INSTALL_IDENTITY_MISMATCH/);
    assert.equal(existsSync(join(root, 'app.ico')), false);
    rmSync(join(root, 'Update.exe'));
    const incomplete = reconcile(root, 'absent');
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /INSTALL_UPDATER_MISSING/);
    assert.equal(existsSync(join(root, 'app.ico')), false);
  }));

  it('rejects an invalid source before creating a reconciliation script', () => {
    assert.throws(() => installedIconScript('C:\\fixture', Buffer.alloc(22)), /INSTALL_ICON_SOURCE_INVALID/);
  });
});
