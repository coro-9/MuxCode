// Local tool onboarding: one generic model; allowlisted winget only, exact
// package metadata verified, consent-gated agreement flags, official-page
// fallback, post-install recheck, one install at a time, no PATH mutation.

import { describe, it, after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { spawn, spawnSync } from 'node:child_process';
import { LocalToolSetupManager, setupInfoFor } from './setup.js';
import type { LocalDetection } from './local.js';
import type { PluginConnectorId } from '@muse-code-desktop/shared-contracts';

const fixtureRoot = mkdtempSync(join(tmpdir(), 'mux-local-setup-'));
after(() => rmSync(fixtureRoot, { recursive: true, force: true }));
const WINGET_EXE = join(fixtureRoot, 'synthetic', 'WindowsApps', 'winget.exe');
// This nonexistent private fallback cannot resolve to a real winget. All
// lookup/install invocations use the existing recording fake processes.
const TEST_ENV = { LOCALAPPDATA: join(fixtureRoot, 'absent-local-app-data') } as NodeJS.ProcessEnv;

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
    if (file === 'where.exe') return { stdout: WINGET_EXE + '\n', stderr: '', status: 0 };
    return {
      stdout: over.showOutput ?? SHOW_VSCODE,
      stderr: '',
      status: over.showStatus !== undefined ? over.showStatus : 0,
    };
  }) as unknown as typeof spawnSync;
  const spawnImpl = ((_file: string, args: readonly string[]) => {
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
    assert.ok(argv.includes('--accept-package-agreements'));
    assert.ok(argv.includes('--accept-source-agreements'));
    // Post-install recheck is the only Ready authority.
    assert.ok(detectCalls.some(([, refresh]) => refresh === true));
    // No PATH mutation, no registry writes, no elevation flags anywhere.
    assert.ok(!argv.some((a) => /setx|reg |elevate|runas/i.test(a)));
  });

  it('without consent no agreement flags are ever passed', async () => {
    const { manager, spawnArgs } = mgr({
      detection: { vscode: { installed: true } },
    });
    const result = await manager.install('vscode', false);
    assert.equal(result.state, 'installed');
    const argv = spawnArgs[0]!;
    assert.ok(!argv.includes('--accept-package-agreements'));
    assert.ok(!argv.includes('--accept-source-agreements'));
  });

  it('surfaces required agreements instead of accepting silently', async () => {
    const { manager } = mgr({ showOutput: SHOW_AGREEMENT });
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
