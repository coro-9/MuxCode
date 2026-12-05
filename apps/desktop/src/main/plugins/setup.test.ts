// Local tool onboarding: one generic model; allowlisted winget only, exact
// package metadata verified, consent-gated agreement flags, official-page
// fallback, post-install recheck, one install at a time, no PATH mutation.

import { describe, it } from 'node:test';
import { win32 } from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { spawn, spawnSync } from 'node:child_process';
import { LocalToolSetupManager, setupInfoFor } from './setup.js';
import type { LocalDetection } from './local.js';
import type { PluginConnectorId } from '@muse-code-desktop/shared-contracts';

const SYSTEM = String.raw`C:\Windows\System32`;
const POWERSHELL = win32.join(SYSTEM, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PACKAGE = 'Microsoft.DesktopAppInstaller_1.29.380.0_x64__8wekyb3d8bbwe';
const REGISTRATION = {
  family: 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe', fullName: PACKAGE,
  directory: win32.join('D:\\', 'WindowsApps', PACKAGE),
  status: 'Ok', kind: 'Store', development: false, signature: 'Valid',
  signer: 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US',
  product: 'Microsoft Desktop App Installer', original: 'winget.exe',
};
const WINGET_EXE = win32.join(REGISTRATION.directory, 'winget.exe');
const TEST_ENV = { LOCALAPPDATA: 'C:\\fixture', PATH: 'C:\\fixture', SystemRoot: 'C:\\fixture' };

const SHOW_VSCODE = `Found Visual Studio Code [Microsoft.VisualStudioCode]
Version: 1.104.2
Publisher: Microsoft Corporation
Publisher Url: https://github.com/microsoft/vscode
Moniker: vscode
Description: Visual Studio Code
`;

const SHOW_AGREEMENT = `The source requires you to accept the following agreements before it can be used:
Microsoft Pre-Release Services Agreement
Run winget again with --accept-source-agreements to accept them.`;

interface SpawnSyncCall { file: string; args: readonly string[] }

function mgr(over: {
  detection?: Partial<Record<PluginConnectorId, LocalDetection>>;
  showOutput?: string;
  showStatus?: number | null;
  lookupOutput?: string;
  lookupStatus?: number;
  exitCode?: number;
  neverExit?: boolean;
}): {
  manager: LocalToolSetupManager;
  syncCalls: SpawnSyncCall[];
  spawnArgs: string[][];
  detectCalls: [PluginConnectorId, boolean][];
  killed: () => number;
} {
  const syncCalls: SpawnSyncCall[] = [];
  const spawnArgs: string[][] = [];
  const detectCalls: [PluginConnectorId, boolean][] = [];
  let killed = 0;
  const spawnSyncImpl = ((file: string, args: readonly string[]) => {
    syncCalls.push({ file, args });
    if (file === POWERSHELL) return {
      stdout: over.lookupOutput ?? JSON.stringify(REGISTRATION), stderr: '', status: over.lookupStatus ?? 0,
    };
    assert.equal(file, WINGET_EXE, 'only the verified package can serve the show request');
    return {
      stdout: over.showOutput ?? SHOW_VSCODE,
      stderr: '',
      status: over.showStatus !== undefined ? over.showStatus : 0,
    };
  }) as unknown as typeof spawnSync;
  const spawnImpl = ((file: string, args: readonly string[]) => {
    assert.equal(file, WINGET_EXE);
    spawnArgs.push([...args]);
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill: () => void;
      killed: boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      killed += 1;
      child.killed = true;
      if (over.neverExit) child.emit('exit', null);
    };
    if (!over.neverExit)
      process.nextTick(() => {
        child.stdout!.emit('data', 'installed ok');
        child.emit('exit', over.exitCode ?? 0);
      });
    return child;
  }) as unknown as typeof spawn;
  const manager = new LocalToolSetupManager({
    detect: async (id, refresh) => {
      detectCalls.push([id, refresh]);
      return over.detection?.[id] ?? { installed: false };
    },
    spawnImpl,
    spawnSyncImpl,
    systemDirectory: () => SYSTEM,
    env: TEST_ENV,
  });
  return { manager, syncCalls, spawnArgs, detectCalls, killed: () => killed };
}

describe('local tool setup manager', () => {
  it('godot: official-download mode only — winget never involved', async () => {
    const { manager, syncCalls } = mgr({});
    const info = await manager.info('godot');
    assert.equal(info.mode, 'OFFICIAL_DOWNLOAD_PAGE');
    assert.equal(info.officialDownloadUrl, 'https://godotengine.org/download/windows/');
    assert.equal(info.installed, false);
    assert.equal(info.winget, undefined);
    assert.equal(syncCalls.length, 0, 'no package manager probe for download-page tools');
  });

  it('vscode: allowlisted metadata lookup shows verified package identity', async () => {
    const { manager, syncCalls } = mgr({});
    const info = await manager.info('vscode');
    assert.equal(info.mode, 'ALLOWLISTED_WINGET');
    const w = info.winget!;
    assert.equal(w.available, true);
    assert.equal(w.packageId, 'Microsoft.VisualStudioCode');
    assert.equal(w.publisher, 'Microsoft Corporation');
    assert.equal(w.packageVersion, '1.104.2');
    assert.equal(w.scope, 'user');
    const show = syncCalls.find((c) => c.args[0] === 'show')!;
    assert.deepEqual(show.args.slice(0, 6), [
      'show',
      '--id',
      'Microsoft.VisualStudioCode',
      '-e',
      '--source',
      'winget',
    ]);
  });

  it('already-installed tools skip the metadata lookup', async () => {
    const { manager, syncCalls } = mgr({
      detection: { vscode: { installed: true, exe: 'C:\\code\\code.cmd', version: '1.95.0' } },
    });
    const info = await manager.info('vscode');
    assert.equal(info.installed, true);
    assert.equal(syncCalls.filter((c) => c.args[0] === 'show').length, 0);
  });

  it('requires a healthy signed Microsoft deployment and ignores PATH shadows', async () => {
    for (const change of [
      { family: 'Other_8wekyb3d8bbwe' }, { status: 'Modified' }, { kind: 'None' },
      { development: true }, { signature: 'HashMismatch' }, { signer: 'CN=Unrelated Publisher' },
      { product: 'Another Microsoft product' }, { original: 'other.exe' },
      { directory: 'C:\\fixture' }, { directory: '..\\' + PACKAGE },
      { directory: 'D:\\WindowsApps\\..\\' + PACKAGE }, { fullName: 'unrelated' },
    ]) {
      const { manager, syncCalls, spawnArgs } = mgr({ lookupOutput: JSON.stringify({ ...REGISTRATION, ...change }) });
      const info = await manager.info('vscode');
      assert.equal(info.winget?.available, false);
      assert.equal(info.officialDownloadUrl, 'https://code.visualstudio.com/download');
      assert.equal((await manager.install('vscode', true)).error, 'WINGET_NOT_FOUND');
      assert.ok(syncCalls.every(call => call.file === POWERSHELL));
      assert.equal(spawnArgs.length, 0);
    }
    for (const over of [{ lookupOutput: 'C:\\fixture\\winget.exe' }, { lookupStatus: 1 }]) {
      const { manager, syncCalls } = mgr(over);
      assert.equal((await manager.info('vscode')).winget?.available, false);
      assert.deepEqual(syncCalls.map(call => call.file), [POWERSHELL]);
    }
  });

  it('install uses only the allowlisted argv; consent gates agreement flags', async () => {
    const { manager, spawnArgs, detectCalls } = mgr({
      detection: { vscode: { installed: true, exe: 'C:\\code\\code.cmd', version: '1.104.2' } },
    });
    const result = await manager.install('vscode', true);
    assert.equal(result.state, 'installed');
    assert.equal(result.installed, true);
    const argv = spawnArgs[0]!;
    assert.deepEqual(argv.slice(0, 6), [
      'install',
      '--id',
      'Microsoft.VisualStudioCode',
      '-e',
      '--source',
      'winget',
    ]);
    assert.ok(argv.includes('--scope') && argv.includes('user'));
    assert.equal(argv[argv.indexOf('--version') + 1], '1.104.2');
    assert.ok(argv.includes('--accept-package-agreements'));
    assert.ok(argv.includes('--accept-source-agreements'));
    // Post-install recheck is the only Ready authority.
    assert.ok(detectCalls.some(([, refresh]) => refresh === true));
    // No PATH mutation, no registry writes, no elevation flags anywhere.
    assert.ok(!argv.some((a) => /setx|reg |elevate|runas/i.test(a)));
  });

  it('without consent no installer is launched', async () => {
    const { manager, spawnArgs } = mgr({});
    assert.equal((await manager.install('vscode', false)).state, 'agreement-required');
    assert.equal(spawnArgs.length, 0);
  });

  it('surfaces required agreements instead of accepting silently', async () => {
    const { manager } = mgr({ showOutput: SHOW_AGREEMENT, showStatus: 0x8a150046 | 0 });
    const info = await manager.info('vscode');
    assert.equal(info.winget?.agreementRequired, true);
    const result = await manager.install('vscode', false);
    assert.equal(result.state, 'agreement-required');
  });

  it('non-winget tools can never install in-app — download page only', async () => {
    const { manager, spawnArgs } = mgr({});
    for (const id of ['godot', 'conda', 'swipl'] as const) {
      const result = await manager.install(id, true);
      assert.equal(result.state, 'open-download', id);
    }
    assert.equal(spawnArgs.length, 0, 'no installer was ever launched');
  });

  it('verifies the expected publisher before installing', async () => {
    const { manager } = mgr({
      showOutput: SHOW_VSCODE.replace('Microsoft Corporation', 'Evil Corp'),
    });
    const result = await manager.install('vscode', true);
    assert.equal(result.state, 'failed');
    assert.equal(result.error, 'PUBLISHER_MISMATCH');
  });

  it('checks the WinGet identity header and publisher fields before any description', async () => {
    for (const output of [
      SHOW_VSCODE.replace('Microsoft.VisualStudioCode]', 'Other.Package]'),
      SHOW_VSCODE.replace('Publisher: Microsoft Corporation', 'Description: another publisher\nPublisher: Microsoft Corporation'),
      SHOW_VSCODE.replace('Microsoft Corporation', 'Third Party') + '\nPublisher: Microsoft Corporation',
      SHOW_VSCODE.replace('Found ', 'UnknownLocale: '),
      'Not an identity\nDescription: Microsoft Corporation',
      'Description: free-form output\n' + SHOW_VSCODE,
    ]) {
      const { manager, spawnArgs } = mgr({ showOutput: output });
      const info = await manager.info('vscode');
      assert.ok(info.winget?.error);
      assert.equal(info.officialDownloadUrl, 'https://code.visualstudio.com/download');
      assert.equal((await manager.install('vscode', true)).state, 'failed');
      assert.equal(spawnArgs.length, 0);
    }
  });

  it('checks publisher and version in localized WinGet output and the Arabic Store CLI fallback', async () => {
    // Microsoft's Arabic language resource pack has no CLI resource candidates.
    // This first row is its en-US fallback as emitted in the real pinned client.
    const rows = [
      ['Found', 'Version:', 'Publisher:'],
      ['Gefunden', 'Version:', 'Herausgeber:'],
      ['Trouvé', 'Version\u00a0:', 'Publisher\u00a0:'],
      ['已找到', '版本:', '发布者:'],
      ['Encontrado', 'Versão:', 'Fornecedor:'],
      ['Найдено', 'Версия:', 'Издатель:'],
    ];
    for (const [found, ver, pub] of rows) {
      const header = found + ' Microsoft Visual Studio Code [Microsoft.VisualStudioCode]';
      const output = ['   -\r', header, ver+' 1.104.2', pub+' Microsoft Corporation', 'Description: fixture'].join('\r\n');
      const { manager, spawnArgs } = mgr({ showOutput: output,
        detection: { vscode: { installed: false } } });
      assert.equal((await manager.info('vscode')).winget?.publisher, 'Microsoft Corporation');
      assert.equal((await manager.install('vscode', false)).state, 'agreement-required');
      assert.equal(spawnArgs.length, 0);
      await manager.install('vscode', true);
      assert.deepEqual(spawnArgs[0]?.slice(0, 8), ['install','--id','Microsoft.VisualStudioCode','-e','--source','winget','--version','1.104.2']);
    }
    const blocked = mgr({ showOutput: 'Localized diagnostic', showStatus: 0x8a150046 | 0 });
    assert.equal((await blocked.manager.info('vscode')).winget?.agreementRequired, true);
    const missing = mgr({ showOutput: SHOW_VSCODE, showStatus: 0x8a150014 | 0 });
    assert.equal((await missing.manager.info('vscode')).winget?.error, 'PACKAGE_NOT_FOUND');
    assert.equal((await missing.manager.install('vscode', true)).state, 'failed');
    assert.equal(missing.spawnArgs.length, 0);
  });

  it('one install at a time; cancel kills the bounded child', async () => {
    const { manager, killed } = mgr({ neverExit: true });
    const first = manager.install('vscode', true);
    const second = await manager.install('vscode', true);
    assert.equal(second.state, 'busy');
    manager.cancel('vscode');
    const done = await first;
    assert.equal(done.state, 'cancelled');
    assert.equal(killed(), 1);
  });

  it('winget failure is reported, never silently retried', async () => {
    const { manager } = mgr({ exitCode: 5 });
    const result = await manager.install('vscode', true);
    assert.equal(result.state, 'failed');
    assert.equal(result.error, 'WINGET_EXIT_5');
  });

  it('download URLs come from the descriptor allowlist only', () => {
    const { manager } = mgr({});
    assert.equal(manager.downloadUrl('vscode'), 'https://code.visualstudio.com/download');
    assert.equal(manager.downloadUrl('swipl'), 'https://www.swi-prolog.org/Download.html');
    assert.throws(() => manager.downloadUrl('github'), /PLUGIN_SETUP_UNSUPPORTED/);
  });

  it('setupInfoFor rejects cloud connectors and unknown ids', async () => {
    const { manager } = mgr({});
    await assert.rejects(async () => setupInfoFor(manager, 'github'), /PLUGIN_NOT_LOCAL/);
    await assert.rejects(async () => setupInfoFor(manager, 'nope'), /PLUGIN_UNKNOWN_CONNECTOR/);
  });
});
