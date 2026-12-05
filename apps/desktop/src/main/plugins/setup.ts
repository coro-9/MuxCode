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
import { realpathSync } from 'node:fs';
import { win32 } from 'node:path';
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
  readonly systemDirectory?: () => string;
  readonly env?: NodeJS.ProcessEnv;
}

function descriptorOf(id: PluginConnectorId): LocalToolSetupDescriptor {
  const d = LOCAL_TOOL_SETUP[id];
  if (d === undefined) throw new Error('PLUGIN_SETUP_UNSUPPORTED');
  return d;
}

// The WindowsApps alias is a reparse point and can fail an ordinary file
// existence check. Resolve its registered App Installer package directly.
// The system Appx module supplies the deployed location on any package volume.
const GET_APP_INSTALLER = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Import-Module ([IO.Path]::Combine($PSHOME,'Modules','Appx','Appx.psd1'))
$packages = @(Appx\Get-AppxPackage -Name Microsoft.DesktopAppInstaller -PackageTypeFilter Main)
if ($packages.Count -ne 1) { exit 1 }
$pkg = $packages[0]
$exe = [IO.Path]::Combine($pkg.InstallLocation, 'winget.exe')
$sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $exe
$file = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
[Console]::WriteLine((@{
  family = $pkg.PackageFamilyName
  fullName = $pkg.PackageFullName
  directory = $pkg.InstallLocation
  status = $pkg.Status.ToString()
  kind = $pkg.SignatureKind.ToString()
  development = [bool]$pkg.IsDevelopmentMode
  signature = $sig.Status.ToString()
  signer = $sig.SignerCertificate.Subject
  product = $file.ProductName
  original = $file.OriginalFilename
} | Microsoft.PowerShell.Utility\ConvertTo-Json -Compress))
`;

const APP_INSTALLER_FAMILY = 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe';
const MICROSOFT_SIGNER = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';

function locateWinget(
  getSystemDirectory: (() => string) | undefined,
  spawnSyncImpl: typeof spawnSync,
): string | null {
  try {
    const system = getSystemDirectory?.() ?? realpathSync.native(String.raw`\\?\GLOBALROOT\SystemRoot\System32`);
    const windows = win32.dirname(system);
    const powershell = win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const found = spawnSyncImpl(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', GET_APP_INSTALLER], {
      encoding: 'utf8', timeout: 10_000, maxBuffer: 8_192, windowsHide: true, shell: false, cwd: system,
      env: { SystemRoot: windows, WINDIR: windows, PATH: system,
        PSModulePath: win32.join(win32.dirname(powershell), 'Modules'), PSModuleAnalysisCachePath: 'NUL' },
    });
    if (found.error || found.status !== 0) return null;
    const pkg = JSON.parse(String(found.stdout)) as Record<string, unknown>;
    if (pkg.family !== APP_INSTALLER_FAMILY || pkg.status !== 'Ok' || pkg.development !== false ||
        (pkg.kind !== 'Store' && pkg.kind !== 'System') || pkg.signature !== 'Valid' ||
        pkg.signer !== MICROSOFT_SIGNER || pkg.product !== 'Microsoft Desktop App Installer' ||
        typeof pkg.original !== 'string' || pkg.original.toLowerCase() !== 'winget.exe') return null;
    if (typeof pkg.fullName !== 'string' ||
        !/^Microsoft\.DesktopAppInstaller_\d+\.\d+\.\d+\.\d+_(?:x86|x64|arm|arm64|neutral)__8wekyb3d8bbwe$/i.test(pkg.fullName) ||
        typeof pkg.directory !== 'string' || !/^[A-Za-z]:\\/.test(pkg.directory) ||
        /[\x00-\x1f"<>|?*]/.test(pkg.directory) || pkg.directory.slice(2).includes(':') ||
        win32.normalize(pkg.directory) !== pkg.directory || win32.basename(pkg.directory) !== pkg.fullName) return null;
    return win32.join(pkg.directory, 'winget.exe');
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
    cwd: win32.dirname(winget),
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

// Microsoft winget-cli v1.29.380, winget.resw: ReportIdentityFound,
// ShowLabelVersion and ShowLabelPublisher. Its Arabic Store language pack
// has no winget CLI translations and uses the base English strings.
const wingetShowLabels = [
  ['Found', 'Version:', 'Publisher:'],
  ['Gefunden', 'Version:', 'Herausgeber:'],
  ['Encontrado', 'Versión:', 'Editor:'],
  ['Trouvé', 'Version :', 'Publisher :'],
  ['Trovato', 'Versione:', 'Editore:'],
  ['見つかりました', 'バージョン:', '公開元:'],
  ['찾음', '버전:', '게시자:'],
  ['Encontrado', 'Versão:', 'Fornecedor:'],
  ['Найдено', 'Версия:', 'Издатель:'],
  ['已找到', '版本:', '发布者:'],
  ['找到', '版本:', '發行者:'],
] as const;

type ShowIdentity = { version: string; publisher: string };
type CheckedShow = ShowIdentity | { error: string };

function checkShowIdentity(
  show: ReturnType<typeof wingetShow>, id: string, publisher: string | undefined,
): CheckedShow {
  if (show.exitCode !== 0) {
    // WinGet exposes locale-independent HRESULTs even when every line is localized.
    switch ((show.exitCode ?? 0) >>> 0) {
      case 0x8a150046: return { error: 'AGREEMENT_REQUIRED' };
      case 0x8a150014: return { error: 'PACKAGE_NOT_FOUND' };
      default: return { error: 'WINGET_SHOW_FAILED' };
    }
  }
  const lines = show.output.split(/[\r\n]+/).map(line =>
    line.replace(/\u001b\[[0-9;]*m/g, '').replace(/\u00a0/g, ' ').trimEnd(),
  );
  // WinGet renders name [id], then the version and publisher fields before
  // any free-form description. Never search the description for identity.
  // Redirected progress uses carriage returns, spinner cells and byte counts.
  // An arbitrary diagnostic or a description cannot introduce a second header.
  const progress = /^[\s0-9.,/%\\|\-\u2580-\u259f]*$/;
  const index = lines.findIndex(line => !progress.test(line.replace(/\b(?:[KMGT]i?B|B)\b/g, '')));
  const header = lines[index];
  if (!header?.endsWith(` [${id}]`)) return { error: 'PACKAGE_NOT_FOUND' };
  const versionLine = lines[index + 1] ?? '', publisherLine = lines[index + 2] ?? '';
  for (const [found, versionLabel, publisherLabel] of wingetShowLabels) {
    if (!header.startsWith(found + ' ') || !versionLine.startsWith(versionLabel + ' ') ||
        !publisherLine.startsWith(publisherLabel + ' ')) continue;
    const version = versionLine.slice(versionLabel.length + 1);
    const actualPublisher = publisherLine.slice(publisherLabel.length + 1);
    if (!/^[0-9]+(?:\.[0-9]+){1,3}(?:-[A-Za-z0-9.-]+)?$/.test(version) || version.length > 64)
      return { error: 'WINGET_SHOW_FAILED' };
    if (!publisher || actualPublisher.toLowerCase() !== publisher.toLowerCase()) return { error: 'PUBLISHER_MISMATCH' };
    return { version, publisher: actualPublisher };
  }
  return { error: 'WINGET_SHOW_FAILED' };
}

export class LocalToolSetupManager {
  private readonly running = new Map<
    PluginConnectorId,
    { child: ChildProcess; cancelled: boolean }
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
    const spawnSyncImpl = this.deps.spawnSyncImpl ?? spawnSync;
    const winget = locateWinget(this.deps.systemDirectory, spawnSyncImpl);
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
    const meta = checkShowIdentity(show, d.wingetPackageId, d.expectedPublisher);
    if ('error' in meta && meta.error === 'AGREEMENT_REQUIRED') {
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
    if ('error' in meta) {
      return {
        ...base,
        winget: {
          available: true,
          packageId: d.wingetPackageId,
          source: 'winget',
          error: meta.error,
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
    if (!consent) return { state: 'agreement-required' };
    const env = this.deps.env ?? process.env;
    const spawnImpl = this.deps.spawnImpl ?? spawn;
    const spawnSyncImpl = this.deps.spawnSyncImpl ?? spawnSync;
    const winget = locateWinget(this.deps.systemDirectory, spawnSyncImpl);
    if (winget === null)
      return { state: 'failed', error: 'WINGET_NOT_FOUND' };

    // Verify the allowlisted package identity against live metadata before
    // offering install — the expected publisher must match, and agreement
    // requirements surface to the human instead of being accepted silently.
    const show = wingetShow(winget, d.wingetPackageId, consent, spawnSyncImpl);
    const meta = checkShowIdentity(show, d.wingetPackageId, d.expectedPublisher);
    if ('error' in meta) return { state: 'failed', error: meta.error };

    const args = [
      'install',
      '--id',
      d.wingetPackageId,
      '-e',
      '--source',
      'winget',
      '--version',
      meta.version,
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
        cwd: win32.dirname(winget),
        windowsHide: true,
        env: { ...env },
      });
      let output = '';
      let settled = false;
      const entry = { child, cancelled: false };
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
        const cancelled = entry.cancelled;
        this.running.delete(connectorId);
        resolve({ code, output: output.slice(0, OUTPUT_CAP), timedOut: false, cancelled });
      });
    });

    if (result.cancelled) return { state: 'cancelled', output: result.output };
    if (result.timedOut)
      return { state: 'failed', error: 'WINGET_TIMEOUT', output: result.output };
    if (result.code !== 0) {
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
    entry.cancelled = true;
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
