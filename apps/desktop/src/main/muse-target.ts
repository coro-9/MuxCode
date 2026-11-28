// Canonical native Muse runtime target: ONE discovery implementation
// shared by host startup (serve), authentication (login/logout), and the
// Skills CLI, so the paths can never drift apart again.
//
// The ONLY Meta Muse backend is the official native Windows binary,
// located on PATH via `where.exe muse` and gated by an explicit-argv
// `--version` probe. A missing install surfaces install guidance —
// never a fallback.

import { spawn, type ChildProcess } from 'node:child_process';
import {createReadStream,existsSync,readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,win32} from 'node:path';
import {
  isMuseVersionOutput,
  nativeVersionProbeArgs,
  parseNativeMuseCandidates,
} from '@muse-code-desktop/runtime-manager';

/**
 * Native Windows Muse target: an absolute muse.exe path whose
 * `--version` output identifies the official Muse Code CLI. This is the
 * ONLY Meta Muse backend.
 */
export interface NativeMuseTarget {
  /** Absolute Windows path, `--version`-proven as Muse Code. */
  readonly museExe: string;
  /** Stable owned Skill identity only for the exact verified development migration. */
  readonly skillOwnershipExe?: string;
}

let developmentSelection:string|undefined;
/** Composition root calls this only for unpackaged DEV. Selection changes require restart. */
export function configureDevelopmentMuseRuntime(selectionFile:string|undefined):void {
  developmentSelection=selectionFile;
}
async function fileDigest(file:string):Promise<string>{const h=createHash('sha256');for await(const part of createReadStream(file))h.update(part);return h.digest('hex');}
async function selectedDevelopmentTarget():Promise<NativeMuseTarget|null>{
  if(!developmentSelection||!existsSync(developmentSelection))return null;
  const s:unknown=JSON.parse(readFileSync(developmentSelection,'utf8'));
  if(!s||typeof s!=='object')throw Error('DEV_MUSE_SELECTION_INVALID');
  const v=s as Record<string,unknown>;
  if(v.version!==1)throw Error('DEV_MUSE_SELECTION_INVALID');
  if(v.selection==='system')return null;
  if(v.selection!=='1.4.9'||typeof v.previousExe!=='string'||!win32.isAbsolute(v.previousExe)||v.previousExe.startsWith('\\\\'))throw Error('DEV_MUSE_SELECTION_INVALID');
  const exe=join(dirname(developmentSelection),'runtimes','muse','1.4.9','muse.exe');
  if(realpathSync(exe).toLowerCase()!==exe.toLowerCase())throw Error('DEV_MUSE_RUNTIME_ALIAS');
  if(await fileDigest(exe)!=='c877fc5f852b8030a015e24ead5959d79771d4f6f78d28b748a83c711c59abc6'||await fileDigest(v.previousExe)!=='dd6e38c849efd7d70d3e807a5f3c4ceb542eaa2131c23362ff66d0702b9f8cc5')throw Error('DEV_MUSE_RUNTIME_INTEGRITY');
  const probe=await runCapture(exe,['--version'],PROBE_TIMEOUT_MS);
  if(probe.spawnError||probe.exitCode!==0||probe.output.trim()!=='Muse Code 1.4.9 (1.4.9-R6297.1)')throw Error('DEV_MUSE_RUNTIME_VERSION');
  return{museExe:exe,skillOwnershipExe:v.previousExe};
}

export interface NativeTargetDeps {
  readonly spawnFn?: typeof spawn;
  /** Extra absolute candidate paths to probe before `where.exe` results. */
  readonly extraCandidates?: readonly string[];
}

/** `where.exe` argv: locates `muse.exe` on the Windows PATH (names only). */
export function nativeWhereArgs(): { exe: string; args: readonly string[] } {
  return { exe: 'where.exe', args: ['muse'] };
}

/**
 * Truthful install-required guidance shown when no native official Muse
 * is detected. Meta does not permit guessing redistribution rights, so
 * the product never bundles or side-loads the binary: the user installs
 * it with Meta's official Windows installer, then repairs the engine.
 */
export function nativeInstallGuidance(): string {
  return 'Meta Muse Code is not installed. Install it with the official Windows installer ' +
    '(see https://dev.meta.ai/docs/muse-code), make sure `muse --version` works in a new terminal, then repair the engine.';
}

/**
 * Resolve the native Windows Muse target: `where.exe muse` candidates
 * (plus any explicit extra candidates first), each `--version`-probed
 * with explicit argv and gated on isMuseVersionOutput. A Linux/WSL binary
 * can never be selected: candidates must be absolute Windows `.exe`
 * paths (no `\\wsl$` UNC, no POSIX paths) and must execute and identify
 * as Muse Code. Null when no native official binary is present — the
 * caller surfaces install guidance and never falls back to WSL.
 * Never throws for absent tooling (spawn errors probe closed).
 */
export async function resolveNativeMuseTarget(
  deps: NativeTargetDeps = {},
): Promise<NativeMuseTarget | null> {
  if(developmentSelection){const selected=await selectedDevelopmentTarget();if(selected)return selected;}
  const spawnFn = deps.spawnFn ?? spawn;
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const extra of deps.extraCandidates ?? []) {
    if (typeof extra !== 'string') continue;
    if (!/^[A-Za-z]:\\.+\.exe$/i.test(extra.trim())) continue;
    if (/^\\\\wsl(\$|localhost)/i.test(extra.trim())) continue;
    if (!seen.has(extra)) {
      seen.add(extra);
      candidates.push(extra);
    }
  }
  const where = nativeWhereArgs();
  const located = await runCapture(where.exe, where.args, DISCOVERY_TIMEOUT_MS, spawnFn);
  if (!located.spawnError) {
    for (const c of parseNativeMuseCandidates(located.output)) {
      if (!seen.has(c)) {
        seen.add(c);
        candidates.push(c);
      }
    }
  }
  for (const exe of candidates) {
    let probe: { exe: string; args: readonly string[] };
    try {
      probe = nativeVersionProbeArgs(exe);
    } catch {
      continue;
    }
    const run = await runCapture(probe.exe, probe.args, PROBE_TIMEOUT_MS, spawnFn);
    if (!run.spawnError && run.exitCode === 0 && isMuseVersionOutput(run.output)) {
      return { museExe: exe };
    }
  }
  return null;
}

export interface CaptureResult {
  readonly exitCode: number | null;
  readonly output: string;
  readonly spawnError: boolean;
}

/** Child-output decoder (plain UTF-8 for native process streams). */
export type OutputDecoder = (data: Uint8Array) => { text: string };

const utf8Decoder: OutputDecoder = (data) => ({
  text: Buffer.from(data).toString('utf8'),
});

/** Discovery/listing ceilings: fast local spawns, never near login flows. */
const DISCOVERY_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 30_000;

/**
 * Run a short probe, collecting RAW child bytes and decoding once at the
 * end. Decoding the raw Buffer (not `String(chunk)` per chunk) is what
 * makes multi-byte output decode correctly.
 */
export function runCapture(
  exe: string,
  args: readonly string[],
  timeoutMs: number,
  spawnFn: typeof spawn = spawn,
  decode: OutputDecoder = utf8Decoder,
): Promise<CaptureResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (
      exitCode: number | null,
      spawnError: boolean,
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(drainTimer);
      const decoded = decode(Buffer.concat(chunks));
      resolve({ exitCode, output: decoded.text, spawnError });
    };
    let child: ChildProcess;
    try {
      child = spawnFn(exe, [...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        timeout: timeoutMs,
      });
    } catch {
      finish(null, true);
      return;
    }
    child.stdout?.on('data', (chunk: unknown) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    });
    child.stderr?.on('data', (chunk: unknown) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    });
    child.on('error', () => finish(null, true));
    child.on('exit', () => {
      if (settled) return;
      // A descendant must not hold a short probe's pipes open forever.
      // Incomplete drain is a failed probe, never a partial success.
      drainTimer = setTimeout(() => {
        child.stdout?.destroy(); child.stderr?.destroy(); finish(null, true);
      }, 2000);
      drainTimer.unref();
    });
    // A fast Windows probe can exit before its pipe data is delivered. Close
    // follows stdio drain; validating at exit can reject the correct binary.
    child.on('close', (code: number | null) => finish(code, false));
  });
}
