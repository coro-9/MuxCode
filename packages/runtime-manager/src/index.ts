// MuseRuntimeManager core: native Windows Muse transport argv construction
// (explicit argv arrays, never shell strings), official CLI output gates,
// skills CLI shapes, Windows sandbox-posture selection, and the runtime
// manifest. Process spawning itself lives in apps/desktop main (Zone C).
// There is no WSL transport: the ONLY Meta Muse backend is the native
// Windows `muse.exe`.

import { spawnSync } from 'node:child_process';

// ── Native spawn arguments: explicit argv arrays, never shell strings ─────

/** Native transport (official Windows host): direct argv. */
export function nativeServeArgs(museExe: string): { exe: string; args: readonly string[] } {
  if (/["&|<>^]/.test(museExe)) throw new Error('RUNTIME_BAD_MUSE_PATH');
  return { exe: museExe, args: ['serve'] };
}

// ── Windows sandbox posture (beta.13.17, ME-01) ──────────────────────────
// `muse serve` fixes the sandbox posture for the host lifetime and it is
// not negotiable over the wire, so the spawn argv is the ONLY product
// control point. Bare `serve` keeps OS sandbox enforcement ON; where the
// official Windows sandbox was never set up the host fails EVERY native
// shell launch before start with:
//   windows_elevated / setup_required / sandbox users are not ready
// The one-time setup (sandbox users, C:\ProgramData\muse, WFP) is a
// machine-global admin mutation the product must never perform silently.
// Where the probe below reports NOT ready, spawn passes the officially
// documented `muse serve --disable-sandbox` flag (installed muse 1.3.0
// serve help: "Disable shell filesystem/network sandboxing for this
// host"). The flag does NOT elevate the process, does NOT change approval
// modes (serve help: approval mode "is selected on the wire", enforced per
// session by setPermissionCore), adds NO tools, changes NO cwd/workspace
// resolution, and never runs `sandbox windows setup`. Ready hosts keep the
// default sandboxed posture.

/** Bounded probe timeout for the read-only sandbox check. */
export const SANDBOX_PROBE_TIMEOUT_MS = 15000;

export interface WindowsSandboxCheck {
  readonly ready: boolean;
  readonly backend: string;
  readonly status: string;
  readonly reason: string;
  /** 'ok' when the official check binary answered; 'failed' otherwise. */
  readonly probe: 'ok' | 'failed';
}

/**
 * Parse `muse sandbox windows check` stdout (`key=value` lines).
 * ready is true ONLY on an explicit `status=ready`. Anything else —
 * setup_required, missing status, or garbage — is NOT ready, so a broken
 * sandbox can never silently keep the bricking default posture.
 */
export function parseSandboxCheckOutput(output: string): WindowsSandboxCheck {
  const fields = new Map<string, string>();
  for (const rawLine of String(output ?? '').replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key !== '' && !fields.has(key)) fields.set(key, value);
  }
  const status = fields.get('status') ?? '';
  const ready = status.toLowerCase() === 'ready';
  return {
    ready,
    backend: fields.get('backend') ?? '',
    status,
    reason: fields.get('reason') ?? (ready ? '' : 'sandbox-check-unparseable'),
    probe: 'ok',
  };
}

export interface SandboxProbeResult {
  readonly status: number | null;
  readonly stdout: unknown;
}

/** Injectable probe seam (default is a bounded read-only spawnSync). */
export type SandboxProbe = (exe: string, args: readonly string[]) => SandboxProbeResult;

function assertServeMuseExe(museExe: string): void {
  if (
    typeof museExe !== 'string' ||
    museExe.length === 0 ||
    museExe.length > 32_767 ||
    museExe.includes('\0')
  ) {
    throw new Error('RUNTIME_BAD_MUSE_PATH');
  }
  if (/["&|<>^]/.test(museExe)) throw new Error('RUNTIME_BAD_MUSE_PATH');
}

/**
 * Read-only sandbox readiness probe: `<museExe> sandbox windows check`
 * (explicit argv, no shell). Never runs `setup`, never writes, never
 * elevates. Any probe failure reports NOT ready with probe:'failed' so the
 * caller falls back to a working shell posture instead of a dead one.
 */
export function checkWindowsSandbox(
  museExe: string,
  probe?: SandboxProbe,
): WindowsSandboxCheck {
  assertServeMuseExe(museExe);
  if (process.platform !== 'win32') {
    return { ready: true, backend: 'non-windows', status: 'n/a', reason: '', probe: 'ok' };
  }
  const run: SandboxProbe =
    probe ??
    ((exe, args) =>
      spawnSync(exe, [...args], {
        encoding: 'utf8',
        timeout: SANDBOX_PROBE_TIMEOUT_MS,
        windowsHide: true,
      }));
  let result: SandboxProbeResult;
  try {
    result = run(museExe, ['sandbox', 'windows', 'check']);
  } catch {
    return { ready: false, backend: '', status: '', reason: 'sandbox-probe-threw', probe: 'failed' };
  }
  if (result === null || typeof result !== 'object') {
    return { ready: false, backend: '', status: '', reason: 'sandbox-probe-failed', probe: 'failed' };
  }
  // The official check EXITS NONZERO when setup is required yet still
  // prints the machine-readable key=value answer. Readiness comes from
  // the parsed status line, never from the exit code; only an empty
  // answer counts as a probe failure.
  const out = String(result.stdout ?? '');
  if (out.trim() === '') {
    return { ready: false, backend: '', status: '', reason: 'sandbox-probe-failed', probe: 'failed' };
  }
  try {
    return parseSandboxCheckOutput(out);
  } catch {
    return { ready: false, backend: '', status: '', reason: 'sandbox-check-unparseable', probe: 'failed' };
  }
}

/**
 * Sandbox-aware serve argv. Ready sandbox -> bare `serve` (OS confinement
 * preserved). Anything else -> `serve --disable-sandbox` (documented flag;
 * approvals/cwd/ownership untouched). No other flag is ever added here.
 */
export function nativeServeSandboxArgs(
  museExe: string,
  check: WindowsSandboxCheck,
): { exe: string; args: readonly string[] } {
  assertServeMuseExe(museExe);
  if (check !== null && typeof check === 'object' && check.ready === true) {
    return { exe: museExe, args: ['serve'] };
  }
  return { exe: museExe, args: ['serve', '--disable-sandbox'] };
}

/**
 * Restricted serve argv for role-scoped sessions (MuxBot office seats that
 * must not own native execution). `muse serve` fixes the native toolset for
 * the host's lifetime — it is NOT negotiable per session over the wire — so
 * the restricted posture is a second host process whose shell execution and
 * non-shell workspace writes are never registered:
 *
 *   --disable-shell   workspace shell execution tool absent (the managed
 *                     platform shell AND the legacy shell tool; PowerShell
 *                     included — it rides the shell tool on Windows)
 *   --disable-write   non-shell workspace filesystem writes disabled
 *                     (reads stay bounded to the sandboxed workspace)
 *
 * The OS sandbox posture follows the SAME readiness decision as the normal
 * host: ready sandbox keeps default enforcement (confines residual
 * filesystem/network reach); an unready sandbox appends --disable-sandbox
 * exactly like nativeServeSandboxArgs. Network stays proxy-only (default).
 */
export function nativeRestrictedServeArgs(
  museExe: string,
  check: WindowsSandboxCheck,
): { exe: string; args: readonly string[] } {
  const base = nativeServeSandboxArgs(museExe, check);
  return { exe: base.exe, args: [...base.args, '--disable-shell', '--disable-write'] };
}

/**
 * Native version-probe argv: `<museExe> --version` (explicit argv, no
 * shell, no WSL). The caller gates on isMuseVersionOutput: only official
 * Muse Code output selects the native backend.
 */
export function nativeVersionProbeArgs(museExe: string): { exe: string; args: readonly string[] } {
  if (typeof museExe !== 'string' || museExe.length === 0 || museExe.length > 32_767 || museExe.includes('\0')) {
    throw new Error('RUNTIME_BAD_MUSE_PATH');
  }
  if (/[&|<>^]/.test(museExe)) throw new Error('RUNTIME_BAD_MUSE_PATH');
  return { exe: museExe, args: ['--version'] };
}

/**
 * Parse `where.exe muse` output into candidate absolute Windows paths
 * (first usable line wins upstream; every line is validated there).
 * Control characters disqualify a line — they never occur in real
 * where.exe output and would indicate a hostile or corrupt line.
 * WSL/Linux paths (`\\wsl$…`, `/…`) are never candidates: only a
 * Windows-native binary is acceptable for the native backend.
 */
export function parseNativeMuseCandidates(output: string): string[] {
  const out: string[] = [];
  const clean = output.replace(/\r/g, '');
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    if (/[\0-\x1f\x7f]/.test(line)) continue;
    if (!/^[A-Za-z]:\\.+\.exe$/i.test(line)) continue;
    if (/^\\\\wsl(\$|localhost)/i.test(line)) continue;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/** True when `--version` output identifies the official Muse Code CLI. */
export function isMuseVersionOutput(output: string): boolean {
  return /muse code/i.test(output);
}

// ── Runtime manifest ────────────────────────────────────────────────────────

export interface RuntimeManifest {
  readonly version: 1;
  readonly mode: 'managed' | 'existing' | 'native';
  readonly distroOrPlatform: string;
  readonly arch: string;
  readonly museVersion: string;
  readonly installSource: string;
  readonly downloadOrigin?: string;
  readonly integrityEvidence?: string;
  readonly installedAt: string;
  readonly lastHandshakeAt?: string;
  readonly mspFingerprint?: string;
  readonly sdkVersion?: string;
  readonly previousKnownGood?: string;
}

export function validateManifest(raw: unknown): RuntimeManifest {
  if (typeof raw !== 'object' || raw === null) throw new Error('MANIFEST_INVALID');
  const m = raw as Record<string, unknown>;
  if (m['version'] !== 1) throw new Error('MANIFEST_VERSION');
  for (const k of ['mode', 'distroOrPlatform', 'arch', 'museVersion', 'installSource', 'installedAt']) {
    if (typeof m[k] !== 'string' || (m[k] as string).length === 0) {
      throw new Error(`MANIFEST_FIELD: ${k}`);
    }
  }
  if (!['managed', 'existing', 'native'].includes(m['mode'] as string)) {
    throw new Error('MANIFEST_MODE');
  }
  return m as unknown as RuntimeManifest;
}

// ── Host exit classification (mirrors SDK ExitClassification, app wording) ──

export type HostExitKind =
  | 'clean' | 'crash' | 'usage-error' | 'config-error' | 'killed' | 'unknown';

export function classifyHostExit(code: number | null, signal: string | null): HostExitKind {
  if (code === 0 && !signal) return 'clean';
  if (signal === 'SIGKILL' || signal === 'SIGTERM') return 'killed';
  if (code === 2) return 'usage-error';
  if (code === 1) return 'config-error';
  if (code !== 0 || signal) return 'crash';
  return 'unknown';
}

// ── Official skills CLI (native, direct argv) ──────────────────────────────
// Skills inventory/management goes through the DOCUMENTED `muse skills`
// subcommands (explicit argv + `--json`), never a generic executor and
// never invented MSP methods. Exit codes are untrusted (the CLI can print
// an error yet exit 0), so every caller parses stdout defensively.

export type MuseSkillsSubcommand =
  | 'list' | 'inspect' | 'enable' | 'user-only' | 'disable' | 'validate' | 'install' | 'uninstall' | 'update';

const SKILLS_SUBCOMMANDS: ReadonlySet<string> = new Set(
  ['list', 'inspect', 'enable', 'user-only', 'disable', 'validate', 'install', 'uninstall', 'update'],
);

function assertSkillsArgs(sub: string, extra: readonly string[]): void {
  if (!SKILLS_SUBCOMMANDS.has(sub)) throw new Error('SKILLS_BAD_SUBCOMMAND');
  for (const a of extra) {
    if (typeof a !== 'string' || a.length === 0 || a.length > 4096 || a.includes('\0')) {
      throw new Error('SKILLS_BAD_ARG');
    }
  }
}

/**
 * argv: `<museExe> skills <sub> --json ...extra` — the native Windows
 * skills invocation (direct argv, no WSL). Same subcommand allowlist and
 * arg guards as the documented CLI; callers must still parse defensively.
 */
export function nativeMuseSkillsArgs(
  museExe: string, sub: MuseSkillsSubcommand, extra: readonly string[] = [],
): { exe: string; args: readonly string[] } {
  assertSkillsArgs(sub, extra);
  if (typeof museExe !== 'string' || museExe.length === 0 || museExe.length > 32_767 || museExe.includes('\0')) {
    throw new Error('RUNTIME_BAD_MUSE_PATH');
  }
  if (/[&|<>^]/.test(museExe)) throw new Error('RUNTIME_BAD_MUSE_PATH');
  return { exe: museExe, args: ['skills', sub, '--json', ...extra] };
}

export interface ParsedSkillEntry {
  readonly id: string;
  readonly description: string | null;
  readonly source: string;
  readonly scope: string | null;
  readonly enabled: boolean | null;
  readonly origin: string | null;
  readonly version: string | null;
}

function skillString(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) return null;
  return v;
}

/**
 * Parse `muse skills list --json` output. Accepts a root array or an
 * object with a `skills` array; rows without a usable id are dropped.
 * Anything else (error text, empty output) yields no rows — the caller
 * stages SKILLS_LIST_FAILED with the raw head, never an invented list.
 */
export function parseSkillsList(output: string): ParsedSkillEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output) as unknown;
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : isRecordLike(parsed) && Array.isArray(parsed.skills) ? parsed.skills : null;
  if (rows === null) return [];
  const out: ParsedSkillEntry[] = [];
  for (const row of rows) {
    if (!isRecordLike(row)) continue;
    const id = skillString(row.id ?? row.name, 256);
    if (id === null) continue;
    out.push({
      id,
      description: skillString(row.description, 2000),
      source: skillString(row.source, 64) ?? (isRecordLike(row.source)?skillString(row.source.type,64):null) ?? 'unknown',
      scope: skillString(row.scope, 64),
      enabled: typeof row.enabled === 'boolean' ? row.enabled : row.activation==='off'?false:['on','user-invocable-only'].includes(String(row.activation))?true:null,
      origin: skillString(row.path ?? row.origin, 4096),
      version: skillString(row.version, 64),
    });
  }
  return out;
}

/** Parse `muse skills inspect --json`: id + instruction text (both required). */
export function parseSkillsInspect(output: string): { id: string; text: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output) as unknown;
  } catch {
    return null;
  }
  if (!isRecordLike(parsed)) return null;
  const id = skillString(parsed.id ?? parsed.skill ?? parsed.name, 256);
  const text = skillString(
    parsed.instructions ?? parsed.text ?? parsed.content ?? parsed.body, 100_000,
  );
  if (id === null || text === null) return null;
  return { id, text };
}

function isRecordLike(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
