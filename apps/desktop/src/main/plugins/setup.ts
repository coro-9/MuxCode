// Local tool setup manager (REAL_CONNECTOR_ONBOARDING).
// ONE generic onboarding model for every local connector. In-app install is
// allowed ONLY through a hardcoded allowlisted winget package id declared in
// the connector's own LocalToolSetupDescriptor — model text, tool args, and
// IPC callers can never supply a package id, URL, or installer command.
// Otherwise the card offers the official download page; after the human
// installs, Recheck re-detects.
//
// Hard rules: no arbitrary package ids, no arbitrary URLs, no silent
// elevation, no silent license/source agreement acceptance (agreement flags
// are passed only after explicit human consent), no PATH mutation, one
// install at a time.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  LOCAL_TOOL_SETUP,
  isAllowedExternalUrl,
  isPluginConnectorId,
  pluginConnector,
  type LocalToolSetupDescriptor,
  type PluginConnectorId,
} from '@muse-code-desktop/shared-contracts';
import type { LocalDetection } from './local.js';

const WINGET_TIMEOUT_MS = 10 * 60 * 1000;
const SHOW_TIMEOUT_MS = 30_000;
const OUTPUT_CAP = 64_000;

export interface SetupWingetInfo {
  readonly available: boolean;
  readonly packageId?: string;
  readonly publisher?: string;
  readonly packageVersion?: string;
  readonly source?: string;
  readonly scope?: string;
  readonly agreementRequired?: boolean;
  readonly error?: string;
}

export interface SetupInfo {
  readonly mode: string;
  readonly displayName: string;
  readonly officialDownloadUrl: string;
  readonly installed: boolean;
  readonly exe?: string;
  readonly version?: string;
  readonly winget?: SetupWingetInfo;
}

export interface InstallResult {
  readonly state:
    | 'installed'
    | 'agreement-required'
    | 'open-download'
    | 'busy'
    | 'cancelled'
    | 'failed';
  readonly installed?: boolean;
  readonly version?: string;
  readonly output?: string;
  readonly error?: string;
}

export interface SetupManagerDeps {
  /** Re-runs connector detection (PluginStore.localDetection). */
  readonly detect: (
    id: PluginConnectorId,
    refresh: boolean,
  ) => Promise<LocalDetection>;
  readonly spawnImpl?: typeof spawn;
  readonly spawnSyncImpl?: typeof spawnSync;
  readonly env?: NodeJS.ProcessEnv;
}

function descriptorOf(id: PluginConnectorId): LocalToolSetupDescriptor {
  const d = LOCAL_TOOL_SETUP[id];
  if (d === undefined) throw new Error('PLUGIN_SETUP_UNSUPPORTED');
  return d;
}

function agreementText(output: string): boolean {
  return /source agreement|accept.{0,30}agreement|agreement.{0,30}accept|--accept-(source|package)-agreements/i.test(
    output,
  );
}

/** Locate winget: fixed candidate path first, then `where winget.exe`. */
function locateWinget(
  env: NodeJS.ProcessEnv,
  spawnSyncImpl: typeof spawnSync,
): string | null {
  const candidate = join(
    env.LOCALAPPDATA ?? '\0',
    'Microsoft',
    'WindowsApps',
    'winget.exe',
  );
  if (existsSync(candidate)) return candidate;
  try {
    const found = spawnSyncImpl('where.exe', ['winget.exe'], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    const first = String(found.stdout ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.toLowerCase().endsWith('winget.exe'));
    return first ?? null;
  } catch {
    return null;
  }
}

/** `winget show --id <id> -e --source winget` → bounded metadata. */
function wingetShow(
  winget: string,
  packageId: string,
  acceptSourceAgreements: boolean,
  spawnSyncImpl: typeof spawnSync,
): { output: string; exitCode: number | null } {
  const args = [
    'show',
    '--id',
    packageId,
    '-e',
    '--source',
    'winget',
    '--disable-interactivity',
  ];
  if (acceptSourceAgreements) args.push('--accept-source-agreements');
  const res = spawnSyncImpl(winget, args, {
    encoding: 'utf8',
    timeout: SHOW_TIMEOUT_MS,
    windowsHide: true,
  });
  const out = `${String(res.stdout ?? '')}\n${String(res.stderr ?? '')}`.slice(
    0,
    OUTPUT_CAP,
  );
  return { output: out, exitCode: res.status };
}

function parseShowMetadata(output: string): {
  name?: string;
  publisher?: string;
  version?: string;
} {
  const pick = (label: string): string | undefined => {
    const m = output.match(new RegExp(`^${label}:\\s*(.+)$`, 'mi'));
    const v = m?.[1]?.trim();
    return v !== undefined && v !== '' && v.length <= 200 ? v : undefined;
  };
  const found = output.match(/^Found\s+(.+?)\s*\[[^\]]+\]\s*$/m)?.[1]?.trim();
  return {
    name: found?.slice(0, 200),
    publisher: pick('Publisher'),
    version: pick('Version'),
  };
}

export class LocalToolSetupManager {
  private readonly running = new Map<
    PluginConnectorId,
    { child: ChildProcess; output: string }
  >();

  constructor(private readonly deps: SetupManagerDeps) {}

  /** The exact allowlisted download URL — re-validated before return. */
  downloadUrl(connectorId: PluginConnectorId): string {
    const d = descriptorOf(connectorId);
    if (!isAllowedExternalUrl(d.officialDownloadUrl))
      throw new Error('PLUGIN_SETUP_URL_DENIED');
    return d.officialDownloadUrl;
  }

  async info(connectorId: PluginConnectorId): Promise<SetupInfo> {
    const d = descriptorOf(connectorId);
    const det = await this.deps.detect(connectorId, true);
    const base: SetupInfo = {
      mode: d.setupMode,
      displayName: d.displayName,
      officialDownloadUrl: this.downloadUrl(connectorId),
      installed: det.installed,
      ...(det.exe !== undefined ? { exe: det.exe } : {}),
      ...(det.version !== undefined ? { version: det.version } : {}),
    };
    if (d.setupMode !== 'ALLOWLISTED_WINGET' || d.wingetPackageId === undefined)
      return base;
    const env = this.deps.env ?? process.env;
    const spawnSyncImpl = this.deps.spawnSyncImpl ?? spawnSync;
    const winget = locateWinget(env, spawnSyncImpl);
    if (winget === null)
      return { ...base, winget: { available: false, error: 'WINGET_NOT_FOUND' } };
    if (det.installed) {
      // Already installed: metadata lookup is unnecessary for the card.
      return {
        ...base,
        winget: { available: true, packageId: d.wingetPackageId, source: 'winget' },
      };
    }
    const show = wingetShow(winget, d.wingetPackageId, false, spawnSyncImpl);
    if (agreementText(show.output) && !/found/i.test(show.output)) {
      return {
        ...base,
        winget: {
          available: true,
          packageId: d.wingetPackageId,
          source: 'winget',
          scope: d.installScope,
          agreementRequired: true,
        },
      };
    }
    const meta = parseShowMetadata(show.output);
    if (meta.name === undefined && !/found/i.test(show.output)) {
      return {
        ...base,
        winget: {
          available: true,
          packageId: d.wingetPackageId,
          source: 'winget',
          error:
            show.exitCode !== 0 ? 'WINGET_SHOW_FAILED' : 'PACKAGE_NOT_FOUND',
        },
      };
    }
    return {
      ...base,
      winget: {
        available: true,
        packageId: d.wingetPackageId,
        publisher: meta.publisher,
        packageVersion: meta.version,
        source: 'winget',
        scope: d.installScope,
      },
    };
  }

  /**
   * Allowlisted in-app install. consent=true is the human's explicit
   * agreement acceptance — agreement flags are passed only when true.
   */
  async install(
    connectorId: PluginConnectorId,
    consent: boolean,
  ): Promise<InstallResult> {
    const d = descriptorOf(connectorId);
    if (d.setupMode !== 'ALLOWLISTED_WINGET' || d.wingetPackageId === undefined)
      return { state: 'open-download' };
    if (this.running.has(connectorId)) return { state: 'busy' };
    const env = this.deps.env ?? process.env;
    const spawnImpl = this.deps.spawnImpl ?? spawn;
    const spawnSyncImpl = this.deps.spawnSyncImpl ?? spawnSync;
    const winget = locateWinget(env, spawnSyncImpl);
    if (winget === null)
      return { state: 'failed', error: 'WINGET_NOT_FOUND' };

    // Verify the allowlisted package identity against live metadata before
    // offering install — the expected publisher must match, and agreement
    // requirements surface to the human instead of being accepted silently.
    const show = wingetShow(winget, d.wingetPackageId, consent, spawnSyncImpl);
    if (agreementText(show.output) && !consent)
      return { state: 'agreement-required' };
    const meta = parseShowMetadata(show.output);
    if (d.expectedPublisher !== undefined) {
      const pub = meta.publisher ?? '';
      if (pub.toLowerCase() !== d.expectedPublisher.toLowerCase())
        return {
          state: 'failed',
          error: 'PUBLISHER_MISMATCH',
          output: show.output.slice(0, 2000),
        };
    }

    const args = [
      'install',
      '--id',
      d.wingetPackageId,
      '-e',
      '--source',
      'winget',
    ];
    if (d.installScope !== undefined) args.push('--scope', d.installScope);
    if (consent)
      args.push('--accept-package-agreements', '--accept-source-agreements');

    const result = await new Promise<{
      code: number | null;
      output: string;
      timedOut: boolean;
      cancelled: boolean;
    }>((resolve) => {
      const child = spawnImpl(winget, args, {
        windowsHide: true,
        env: { ...env },
      });
      let output = '';
      let settled = false;
      const entry = { child, output: '' };
      this.running.set(connectorId, entry);
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            child.kill();
          } catch {
            /* already gone */
          }
          this.running.delete(connectorId);
          resolve({ code: null, output: output.slice(0, OUTPUT_CAP), timedOut: true, cancelled: false });
        }
      }, WINGET_TIMEOUT_MS);
      const onData = (chunk: Buffer | string) => {
        output += String(chunk);
        if (output.length > OUTPUT_CAP) output = output.slice(0, OUTPUT_CAP);
        entry.output = output;
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.running.delete(connectorId);
        output += `\n${String(err.message ?? err)}`.slice(0, 1000);
        resolve({ code: null, output: output.slice(0, OUTPUT_CAP), timedOut: false, cancelled: false });
      });
      child.on('exit', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const cancelled = this.running.get(connectorId)?.output === 'CANCELLED';
        this.running.delete(connectorId);
        resolve({ code, output: output.slice(0, OUTPUT_CAP), timedOut: false, cancelled });
      });
    });

    if (result.cancelled) return { state: 'cancelled', output: result.output };
    if (result.timedOut)
      return { state: 'failed', error: 'WINGET_TIMEOUT', output: result.output };
    if (result.code !== 0) {
      if (agreementText(result.output) && !consent)
        return { state: 'agreement-required', output: result.output };
      return {
        state: 'failed',
        error: 'WINGET_EXIT_' + String(result.code),
        output: result.output,
      };
    }
    // Post-install recheck: only a fresh positive detection marks Ready.
    const det = await this.deps.detect(connectorId, true);
    return {
      state: 'installed',
      installed: det.installed,
      ...(det.version !== undefined ? { version: det.version } : {}),
      output: result.output,
    };
  }

  cancel(connectorId: PluginConnectorId): void {
    const entry = this.running.get(connectorId);
    if (entry === undefined) return;
    entry.output = 'CANCELLED';
    try {
      entry.child.kill();
    } catch {
      /* already gone */
    }
  }
}

export function setupInfoFor(
  manager: LocalToolSetupManager,
  connectorId: unknown,
): Promise<SetupInfo> {
  if (!isPluginConnectorId(connectorId))
    throw new Error('PLUGIN_UNKNOWN_CONNECTOR');
  if (pluginConnector(connectorId).kind !== 'local')
    throw new Error('PLUGIN_NOT_LOCAL');
  return manager.info(connectorId);
}
