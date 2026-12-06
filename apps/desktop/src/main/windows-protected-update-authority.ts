import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runUpdateNativeProcess } from './update-native-process.js';
import { UpdateAuthorityReadUnavailable } from './update-authority-read-error.js';
import { WINDOWS_UPDATE_AUTHORITY } from './update-authority.generated.js';
import { GITHUB_UPDATE_SOURCE } from './publisher-update-config.js';
import { installedUpdateBinding } from './installed-update-binding.js';
import { publisherIdentitySha256, stableUpdateVersion } from './github-update-discovery.js';
import { createWindowsUpdateOs } from './windows-update-native.js';
import type { ManualSquirrelLaunch } from './windows-update-native.js';
import type { WindowsFileInspection } from './windows-update-native.js';
import type { UpdateTrustContract, UpdateTrustPort, UpdateTrustEvidence, UpdateWitnessState } from './update-trust-client.js';
import { updateApplyRequestSha256 } from './update-apply-contract.js';
import type { UpdateApplyAfterExitRequest } from './update-apply-contract.js';

const qualificationRoot = 'C:\\ProgramData\\MuxCodeCampaign2Trust25';
const productionRoot = 'C:\\ProgramData\\MuxCodeUpdateAuthority';
const authorityStartupPhases = ['authority-protection', 'authority-helper-absent', 'authority-bootstrap', 'authority-identity', 'authority-observation', 'authority-evidence', 'authority-executable'] as const;
export type AuthorityStartupPhase = typeof authorityStartupPhases[number];
export function isAuthorityStartupPhase(phase: string): phase is AuthorityStartupPhase {
  return authorityStartupPhases.some(item => item === phase);
}
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const denied = (): never => { throw Error('windows-update-authority-unavailable'); };
/** Raised only before a mutating request is sent. Never represents an ambiguous transport result. */
export class UpdateAuthorityCancelled extends Error { constructor(){super('windows-update-authority-cancelled-before-send');} }
const writers = new Set(['S-1-5-18','S-1-5-32-544']);
const WRITE = 2 | 4 | 16 | 64 | 256 | 65536 | 262144 | 524288 | 0x10000000 | 0x40000000;
// Windows servicing owns the volume root. This well-known service SID is
// trusted only for ancestors; the authority directory/files still require SY/BA.
const ancestorOwners = new Set([...writers,'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464']);
export function assertAuthorityAncestorAcl(value: WindowsFileInspection): void {
  if (!ancestorOwners.has(value.ownerSid) || !Array.isArray(value.rules) || !value.rules.length ||
      value.rules.some(r => !Number.isSafeInteger(r.rights) || typeof r.sid !== 'string' ||
        typeof r.allow !== 'boolean' || typeof r.inheritOnly !== 'boolean' ||
        r.allow && !r.inheritOnly && !ancestorOwners.has(r.sid) && (r.rights & (64|65536|262144|524288|0x10000000)) !== 0)) return denied();
}
/** Fixed launcher runs only the pinned protected helper. It preserves the
 * standard user token and emits commit only at MAIN's final quit callback. */
const LAUNCH = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($r.executable -cne 'C:\ProgramData\MuxCodeCampaign2Trust25\bin\UpdateAuthorityHost.exe'){throw 'helper path'}
$psi=[Diagnostics.ProcessStartInfo]::new()
$psi.FileName=$r.executable;$psi.Arguments='apply';$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
$psi.RedirectStandardInput=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
$psi.WorkingDirectory='C:\ProgramData\MuxCodeCampaign2Trust25\bin'
$psi.EnvironmentVariables.Clear();$psi.EnvironmentVariables['SystemRoot']='C:\Windows';$psi.EnvironmentVariables['WINDIR']='C:\Windows'
$child=[Diagnostics.Process]::Start($psi)
$child.StandardInput.NewLine=[string][char]10
try{
 $child.StandardInput.WriteLine([string]$r.input);$child.StandardInput.Flush()
 $ready=$child.StandardOutput.ReadLineAsync()
 if(-not $ready.Wait(150000)){throw 'authority prepare timeout'}
 $value=$ready.Result|ConvertFrom-Json
 if($value.state -cne 'prepared-not-authorized' -or $value.requestSha256 -cne $r.requestSha256 -or $child.HasExited){throw 'authority prepare refused'}
 $child.StandardInput.WriteLine('commit:'+$r.requestSha256);$child.StandardInput.Flush();$child.StandardInput.Close()
 exit 0
}catch{
 if(-not $child.HasExited){$child.Kill();[void]$child.WaitForExit(5000)}
 throw
}
`;
export interface ProtectedAuthoritySession {
  readonly contract: UpdateTrustContract;
  readonly port: UpdateTrustPort;
  readonly installation: Readonly<{ mainPath: string; version: string; mainSha256: string; updaterSha256: string;
    updaterCertificateSha256: string; publisherSignature: 'ed25519-manifest' }>;
  readLedger(): string;
  commitLedger(previousJson: string, nextJson: string): string;
  observeLedger(challenge: string, previousJson?: string, nextJson?: string, current?: () => boolean): Promise<{ evidence: unknown; recordJson: string }>;
  /** Caller must first validate the last native observation through the existing
   * trust client. The service independently authenticates it again after exit. */
  launch(request: ManualSquirrelLaunch, signedEnvelope: string, refresh: () => number): void;
}
/** No caller pins, environment switch, HKCU file, renderer input or callback can
 * manufacture this transport. The immutable build pins must exist and every
 * launch rechecks the SYSTEM/Administrators write boundary and exact helper. */
function authorityChannel() {
  if (process.platform !== 'win32' || !WINDOWS_UPDATE_AUTHORITY || !GITHUB_UPDATE_SOURCE) return null;
  const pins = Object.freeze({ ...WINDOWS_UPDATE_AUTHORITY });
  const source = GITHUB_UPDATE_SOURCE;
  const root = pins.deployment === 'production' ? productionRoot : qualificationRoot;
  const bridge = path.win32.join(root, 'bin', 'UpdateAuthorityHost.exe');
  // Script substitution is from fixed source literals only, never caller paths.
  const launchScript = pins.deployment === 'production'
    ? LAUNCH.replaceAll(qualificationRoot, productionRoot) : LAUNCH;
  if (!/^[a-f0-9]{64}$/.test(pins.bridgeSha256) || pins.issuer !== GITHUB_UPDATE_SOURCE.publisher.issuer) return denied();
  const os = createWindowsUpdateOs(powershell);
  const inspectionPaths = [bridge, path.win32.dirname(bridge), root, path.win32.dirname(root), path.win32.parse(root).root];
  const requests = inspectionPaths.map(file => ({ file, signature: false, parent: false }));
  function validateProtection(values: readonly WindowsFileInspection[]): void {
    if (values.length !== inspectionPaths.length) return denied();
    const inspectPath = (file: string) => values[inspectionPaths.indexOf(file)];
    for (let at = bridge;; at = path.win32.dirname(at)) {
      const stat = fs.lstatSync(at), inspect = inspectPath(at);
      if (stat.isSymbolicLink() || (at === bridge ? !stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024 ** 2 : !stat.isDirectory()) ||
          !writers.has(inspect.ownerSid) || inspect.rules.some(r => r.allow && !writers.has(r.sid) && (r.rights & WRITE) !== 0)) return denied();
      if (at === root) break;
    }
    for (let at=path.win32.dirname(root);;at=path.win32.dirname(at)) {
      const stat=fs.lstatSync(at), inspected=inspectPath(at);
      if(!stat.isDirectory()||stat.isSymbolicLink())return denied();
      // Inherit-only ACEs govern future descendants, not replacement of this
      // existing ancestor. Each actual descendant is checked separately above.
      assertAuthorityAncestorAcl(inspected);
      if(at===path.win32.dirname(at))break;
    }
    if (createHash('sha256').update(fs.readFileSync(bridge)).digest('hex') !== pins.bridgeSha256) return denied();
  }
  const protect = () => validateProtection(os.inspectMany!(requests));
  const protectAsync = async () => validateProtection(await os.inspectManyAsync!(requests));
  let last: UpdateTrustEvidence | undefined;
  const rpc = (input: unknown): any => {
    protect();
    const raw = execFileSync(bridge, ['rpc'], { input: JSON.stringify(input) + '\n', timeout: 30000, maxBuffer: 32768,
      windowsHide: true, shell: false, cwd: path.win32.dirname(bridge), env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows' }, stdio: ['pipe','pipe','pipe'] });
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    last = structuredClone(value?.evidence ?? value);
    return value;
  };
  const rpcAsync = async (input: { kind: string; challenge: string; previousJson?: string; nextJson?: string }, current?: () => boolean, protectedReady?: () => void): Promise<any> => {
    await protectAsync();
    if (current && current() !== true) throw new UpdateAuthorityCancelled();
    protectedReady?.();
    const raw = await runUpdateNativeProcess(bridge, ['rpc'], { input: JSON.stringify(input) + '\n', timeout: 30000,
      maxBuffer: 32768, cwd: path.win32.dirname(bridge), env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows' } }).catch(error => {
        if (input.kind === 'ledger-read') throw new UpdateAuthorityReadUnavailable();
        throw error;
      });
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    last = structuredClone(value?.evidence ?? value);
    return value;
  };
  const port: UpdateTrustPort = Object.freeze({ read: (challenge:string) => rpc({kind:'read',challenge}),
    // Raw digest CAS cannot certify semantic rollback. The native ledger below
    // is the only writer; the witness remains available for authenticated reads.
    compareAndSwap: (_challenge:string, _previous:UpdateWitnessState, _next:UpdateWitnessState) => denied() });
  const ledgerRpc=(kind:'ledger-read'|'ledger-commit',previousJson?:string,nextJson?:string):string=>{
    const challenge=randomUUID();const result=rpc(kind==='ledger-read'?{kind,challenge}:{kind,challenge,previousJson,nextJson});
    if(result?.evidence?.challenge!==challenge||typeof result.recordJson!=='string'||Buffer.byteLength(result.recordJson)>2048)return denied();
    return result.recordJson;
  };
  const finish = (nonce: string, bootstrap: any): ProtectedAuthoritySession => {
  if(bootstrap?.challenge!==nonce || typeof bootstrap.installationId!=='string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(bootstrap.installationId) ||
      typeof bootstrap.binding!=='string' || !/^[a-f0-9]{64}$/.test(bootstrap.binding) ||
      !stableUpdateVersion(bootstrap.version) || typeof bootstrap.mainPath!=='string' ||
      bootstrap.publisherSignature!=='ed25519-manifest' ||
      path.win32.resolve(bootstrap.mainPath).toLowerCase()!==path.win32.resolve(process.execPath).toLowerCase() ||
      !['mainSha256','updaterSha256','updaterCertificateSha256'].every(k=>/^[a-f0-9]{64}$/.test(bootstrap[k])))return denied();
  if (pins.deployment === 'production') {
    // Only the pinned SYSTEM-host channel supplies the per-install identity.
    // Recompute the binding locally from the immutable public source.
    const id = { installed: true as const, version: bootstrap.version, installationId: bootstrap.installationId,
      packageId: 'muse_code_desktop_windows' as const, platform: 'win32' as const, arch: 'x64' as const,
      channel: 'stable' as const, certificateSha256: publisherIdentitySha256(source) };
    if (bootstrap.binding !== installedUpdateBinding(source, id)) return denied();
  } else if (bootstrap.installationId!==pins.installationId || bootstrap.binding!==pins.binding) return denied();
  const contract: UpdateTrustContract = Object.freeze({ installationId: bootstrap.installationId,
    binding: bootstrap.binding, issuer: pins.issuer, policyRootPublicKeyPem: pins.policyRootPublicKeyPem,
    maxClockUncertaintyMs: 60000 });
  const installation=Object.freeze({mainPath:bootstrap.mainPath,version:bootstrap.version,mainSha256:bootstrap.mainSha256,
    updaterSha256:bootstrap.updaterSha256,updaterCertificateSha256:bootstrap.updaterCertificateSha256,publisherSignature:'ed25519-manifest' as const});
  return Object.freeze({ contract, port, installation,
    readLedger:()=>ledgerRpc('ledger-read'),commitLedger:(previousJson:string,nextJson:string)=>ledgerRpc('ledger-commit',previousJson,nextJson),
    async observeLedger(challenge: string, previousJson?: string, nextJson?: string, current?: () => boolean) {
      if(previousJson!==undefined && (typeof current!=='function'||current()!==true)) throw new UpdateAuthorityCancelled();
      const result = await rpcAsync(previousJson === undefined ? { kind: 'ledger-read', challenge } : { kind: 'ledger-commit', challenge, previousJson, nextJson }, current);
      if (result?.evidence?.challenge !== challenge || typeof result.recordJson !== 'string' || Buffer.byteLength(result.recordJson) > 2048) return denied();
      return { evidence: result.evidence, recordJson: result.recordJson };
    },
    launch(request: ManualSquirrelLaunch, signedEnvelope: string, refresh: () => number): void {
      // The caller's refresh is a bound, qualified client's clock; it both
      // authenticates current policy and updates this private observation.
      refresh();
      const observed = last && structuredClone(last);
      if (!observed || request.parent.pid !== process.pid || request.relaunch || typeof signedEnvelope !== 'string' || Buffer.byteLength(signedEnvelope) > 16384) return denied();
      const envelope = JSON.parse(signedEnvelope), metadata = JSON.parse(Buffer.from(envelope.metadata, 'base64').toString('utf8'));
      const apply: UpdateApplyAfterExitRequest = { schema: 1, challenge: randomUUID(), installationId: contract.installationId, binding: contract.binding,
        parent: { pid: request.parent.pid, creationTicks: request.parent.startTicks, executableSha256: request.parent.executableSha256 },
        release: { version: metadata.version, metadataSha256: createHash('sha256').update(Buffer.from(envelope.metadata, 'base64')).digest('hex'),
          packageSha256: request.sha256, mainSha256: metadata.mainSha256, updaterSha256: request.updaterSha256,
          updaterCertificateSha256: request.updaterCertificateSha256, publisherSignature: 'ed25519-manifest' },
        policy: { revision: observed.policy.revision, sha256: observed.policy.sha256 }, witness: observed.witness,
        timeFloor: { earliest: observed.time.earliest, sequence: observed.time.sequence }, expiresAt: metadata.expiresAt };
      const digest = updateApplyRequestSha256(apply);
      protect();
      execFileSync(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(launchScript,'utf16le').toString('base64')], {
        input: JSON.stringify({ executable: bridge, input: JSON.stringify({ request: apply, signedEnvelope }), requestSha256: digest }),
        timeout: 155000, maxBuffer: 4096, windowsHide: true, shell: false, stdio: ['pipe','ignore','ignore'],
        env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules', PSModuleAnalysisCachePath: 'NUL' },
      });
    },
  });
  };
  return { bridge, rpc, rpcAsync, finish };
}
export function openInstalledAuthoritySession(): ProtectedAuthoritySession | null {
  const channel = authorityChannel();
  if (!channel) return null;
  const nonce = randomUUID();
  return channel.finish(nonce, channel.rpc({ kind: 'bootstrap', challenge: nonce }));
}
export async function openInstalledAuthoritySessionAsync(report?: (phase: AuthorityStartupPhase) => void): Promise<ProtectedAuthoritySession | null> {
  const channel = authorityChannel();
  if (!channel) return null;
  const nonce = randomUUID();
  report?.('authority-protection');
  try {
    await fs.promises.lstat(channel.bridge);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    report?.('authority-helper-absent');
    return null;
  }
  const response = await channel.rpcAsync({ kind: 'bootstrap', challenge: nonce }, undefined, () => report?.('authority-bootstrap'));
  report?.('authority-identity');
  return channel.finish(nonce, response);
}
