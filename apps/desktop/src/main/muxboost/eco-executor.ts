// Trusted Host-side Eco action executor (beta.13.3).
//
// The language-model worker NEVER executes here. This executor is the only
// place where an Eco delegation touches the filesystem, processes, or
// external apps, and every operation is structured and allowlisted:
//   - project-root boundary + symlink/junction rejection on every path
//   - mutations reuse the shared MuxBoostLocalActionAuthority (same path,
//     hash, credential, and approval-policy checks as MU-1 local actions)
//   - test execution spawns an allowlisted runner argv with shell:false,
//     a fixed cwd (the project root), a timeout, and an output cap
//   - WINDOWS_OS_INFO runs one Host-owned constant powershell argv and
//     returns only Caption/Version/BuildNumber
//   - VSCODE_OPEN reuses the existing vscode plugin connector (official
//     code CLI) through an injected opener; no second VS Code system
// There is deliberately no exec(command: string) and no shell anywhere.

import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  ECO_OPERATION_CLASS,
  ECO_RESULT_MAX_BYTES,
  ECO_TEST_MAX_OUTPUT_BYTES,
  ECO_TEST_MAX_TIMEOUT_MS,
  type EcoDelegateCall,
  type EcoDelegationBinding,
  type EcoDelegationResult,
  type EcoDelegationTelemetry,
  type EcoOperation,
  type TelemetryProvenance,
} from "../../muxboost/eco-contracts.js";
import type { MuxBoostLocalActionAuthority } from "./local-action-authority.js";
import { inside } from "./owned-paths.js";

/** Max lines returned by a single READ_FILE delegation (matches muxboost_read). */
export const ECO_READ_MAX_LINES = 120;
/** Max bytes read from disk for one READ_FILE delegation. */
export const ECO_READ_MAX_BYTES = 32768;

const BLOCKED_SEGMENT =
  /^(?:\..*|node_modules|models?|runtimes?|provider-engines|credentials?|secrets?|auth|appdata|windows|program files(?: \(x86\))?)$/i;
const WIN_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i;
const CREDENTIAL_FILE = /^(?:auth|secrets|credentials|client_secrets)(?:\.|$)/i;

/** Host-owned constant argv for WINDOWS_OS_INFO. Eco selects the operation, never the script. */
export const ECO_WINDOWS_OS_ARGV: readonly string[] = [
  "-NoProfile",
  "-NonInteractive",
  "-Command",
  "Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber | ConvertTo-Json -Compress",
];

export interface EcoProcessResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  /** Captured separately: unittest -v and many runners report on stderr. */
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

export interface EcoProcessRunner {
  (
    exe: string,
    argv: readonly string[],
    options: {
      readonly cwd: string;
      readonly timeoutMs: number;
      readonly capBytes: number;
      readonly signal: AbortSignal;
    },
  ): Promise<EcoProcessResult>;
}

/** Default runner: spawn with shell:false, bounded time/output, abortable. */
export function spawnProcessRunner(
  exe: string,
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly capBytes: number;
    readonly signal: AbortSignal;
  },
): Promise<EcoProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error("ECO_CANCELLED"));
      return;
    }
    const child = spawn(exe, [...argv], {
      cwd: options.cwd,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot, Path: process.env.Path },
      signal: options.signal,
    });
    let output = "";
    let errOutput = "";
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* Already exited. */
      }
    };
    options.signal.addEventListener("abort", onAbort, { once: true });
    // Both streams share one bounded budget: stdout and stderr are each
    // captured (never discarded) and either stream hitting the cap kills
    // the child and marks truncation truthfully.
    const push = (text: string, toStderr: boolean): void => {
      if (toStderr) {
        errOutput += text;
        if (Buffer.byteLength(errOutput) > options.capBytes) {
          errOutput = errOutput.slice(0, options.capBytes);
          truncated = true;
          try {
            child.kill();
          } catch {
            /* Already exited. */
          }
        }
        return;
      }
      output += text;
      if (Buffer.byteLength(output) > options.capBytes) {
        output = output.slice(0, options.capBytes);
        truncated = true;
        try {
          child.kill();
        } catch {
          /* Already exited. */
        }
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      push(chunk.toString("utf8"), false);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      push(chunk.toString("utf8"), true);
    });
    child.once("error", (e) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      if (options.signal.aborted) {
        reject(new Error("ECO_CANCELLED"));
        return;
      }
      resolve({ exitCode: code, stdout: output, stderr: errOutput, truncated, timedOut });
    });
  });
}

// ── Deterministic test-runner resolution (beta.13.17, ME-02) ─────────────
// Eco MUST use an already-existing interpreter and MUST NEVER silently
// download, extract, bootstrap, or install a runtime to satisfy a test
// request. A bare runner name is never spawned: it is first resolved to an
// absolute existing executable through (1) an operator environment
// override, then (2) PATH lookup, then (3) a bounded --version probe.
// Windows app-execution-alias stubs (...\WindowsApps\...) and any
// candidate whose probe smells like a downloader/bootstrapper are
// rejected. No suitable executable -> throw ECO_RUNTIME_UNAVAILABLE (a
// structured failure, never a download, never an OK).

/** Bounded probe timeout for runner --version checks. */
export const RUNNER_PROBE_TIMEOUT_MS = 5000;

/** Injectable filesystem/process seam for runner resolution. */
export interface RunnerLookupIo {
  readonly listPathHits: (exeName: string) => string[];
  /** Well-known install roots for a runner (PATH-independent fallback). */
  readonly declaredCandidates: (runner: string) => string[];
  readonly isRunnableFile: (path: string) => boolean;
  readonly probeVersion: (exe: string) => string | null;
}

function parsePathHits(output: unknown): string[] {
  const out: string[] = [];
  for (const rawLine of String(output ?? "").replace(/\r/g, "").split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.includes("\0")) continue;
    if (!isAbsolute(line)) continue;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

export function defaultRunnerLookupIo(): RunnerLookupIo {
  const isWin = process.platform === "win32";
  return {
    listPathHits: (exeName: string) => {
      try {
        const locator = isWin ? "where.exe" : "which";
        const r = spawnSync(locator, [exeName], {
          encoding: "utf8",
          timeout: 4000,
          windowsHide: true,
        });
        if (r.error !== undefined || r.status !== 0) return [];
        return parsePathHits(r.stdout);
      } catch {
        return [];
      }
    },
    declaredCandidates: (runner: string) => declaredInstallCandidates(runner),
    isRunnableFile: (path: string) => {
      try {
        if (isWin && !/\.exe$/i.test(path)) return false;
        return statSync(path).isFile();
      } catch {
        return false;
      }
    },
    probeVersion: (exe: string) => {
      try {
        const r = spawnSync(exe, ["--version"], {
          encoding: "utf8",
          timeout: RUNNER_PROBE_TIMEOUT_MS,
          windowsHide: true,
        });
        if (r.error !== undefined || r.status !== 0) return null;
        const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim();
        if (out === "") return null;
        // A version probe that talks about downloading/extracting/
        // installing is a bootstrapper, not a usable existing runtime.
        if (/downloading|extracting|installing/i.test(out)) return null;
        return out.slice(0, 256);
      } catch {
        return null;
      }
    },
  };
}

/**
 * Well-known install roots for a runner (PATH-independent fallback).
 * Windows `python` only: the python.org per-user/admin layouts plus the
 * versioned core layout. Version-agnostic directory scan (no version is
 * ever hardcoded); newest version-looking directory sorts first so the
 * resolution is deterministic. Returns absolute candidate paths only.
 */
export function declaredInstallCandidates(runner: string): string[] {
  if (process.platform !== "win32" || runner !== "python") return [];
  const local = process.env["LOCALAPPDATA"] ?? "";
  const programFiles = process.env["ProgramFiles"] ?? "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";
  const scanAll: string[] = [];
  const scanPythonOnly: string[] = [];
  if (local !== "") {
    scanAll.push(resolve(local, "Programs", "Python"), resolve(local, "Python"));
  }
  if (programFiles !== "") scanPythonOnly.push(programFiles);
  if (programFilesX86 !== "") scanPythonOnly.push(programFilesX86);
  const found: string[] = [];
  const pushExe = (p: string): void => {
    if (/\.exe$/i.test(p) && existsSync(p) && !found.includes(p)) found.push(p);
  };
  for (const rootDir of scanAll) {
    let entries: string[];
    try {
      entries = readdirSync(rootDir);
    } catch {
      continue;
    }
    for (const entry of entries.slice(0, 64)) {
      if (entry === "." || entry === "..") continue;
      pushExe(resolve(rootDir, entry, "python.exe"));
    }
    pushExe(resolve(rootDir, "python.exe"));
  }
  for (const rootDir of scanPythonOnly) {
    let entries: string[];
    try {
      entries = readdirSync(rootDir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!/^python/i.test(entry)) continue;
      pushExe(resolve(rootDir, entry, "python.exe"));
    }
  }
  const digitsOf = (p: string): number[] =>
    (resolve(p, "..").match(/\d+/g) ?? []).map((n) => parseInt(n, 10));
  return found.sort((a, b) => {
    const da = digitsOf(a);
    const db = digitsOf(b);
    for (let i = 0; i < Math.max(da.length, db.length); i++) {
      const diff = (db[i] ?? 0) - (da[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * Resolve an allowlisted runner id to an absolute existing executable.
 * Order: operator environment override -> PATH hits -> declared install
 * locations. Throws ECO_RUNTIME_UNAVAILABLE when no suitable executable
 * exists. Pure lookup: never writes, never downloads, never mutates PATH.
 */
export function resolveTestRunnerExe(runner: string, io?: RunnerLookupIo): string {
  const lookup = io ?? defaultRunnerLookupIo();
  const isWin = process.platform === "win32";
  const names = isWin ? [`${runner}.exe`] : [runner];
  const candidates: string[] = [];
  const pushUnique = (p: string): void => {
    if (p !== "" && !candidates.includes(p)) candidates.push(p);
  };
  // 1. Operator environment override wins (approved environment).
  const override = process.env[`MUXCODE_ECO_${String(runner).toUpperCase()}_EXE`]?.trim();
  if (override !== undefined && override !== "") pushUnique(override);
  // 2. PATH hits in order.
  for (const name of names) {
    for (const hit of lookup.listPathHits(name)) pushUnique(hit);
  }
  // 3. Declared install locations (covers machines where PATH only
  // carries an app-execution alias for the runner).
  for (const declared of lookup.declaredCandidates(runner)) pushUnique(declared);
  for (const candidate of candidates) {
    if (!isAbsolute(candidate) || candidate.includes("\0")) continue;
    // Windows app-execution aliases resolve into WindowsApps stubs that
    // bootstrap on launch; they are never usable existing runtimes.
    if (isWin && /\\WindowsApps\\/i.test(candidate)) continue;
    if (!lookup.isRunnableFile(candidate)) continue;
    // 3. The candidate must answer --version like a real tool. A probe
    // that talks about downloading/extracting/installing is a
    // bootstrapper, not a usable existing runtime — rejected here (not
    // only in the default IO) so no lookup implementation can ever
    // resolve a setup helper as the requested test command.
    const version = lookup.probeVersion(candidate);
    if (version === null || /downloading|extracting|installing/i.test(version)) continue;
    return candidate;
  }
  throw new Error("ECO_RUNTIME_UNAVAILABLE");
}

export interface EcoVscodeOpener {
  openProject(projectPath: string, signal: AbortSignal): Promise<{ opened: true }>;
  openFile(
    projectPath: string,
    relativePath: string,
    line: number | undefined,
    signal: AbortSignal,
  ): Promise<{ opened: true }>;
}

export interface EcoExecutorDeps {
  /** Authorized project root for a projectId (registry lookup). */
  resolveProject(projectId: string): Promise<string>;
  /** Shared mutation authority (same approval cards as MU-1 local actions). */
  actions: MuxBoostLocalActionAuthority;
  /** Existing VS Code integration (official code CLI via plugin connector). */
  vscode: EcoVscodeOpener;
  runProcess?: EcoProcessRunner;
  /**
   * Deterministic existing-runtime resolver (ME-02). Defaults to
   * resolveTestRunnerExe. Tests inject a stub; production never downloads.
   */
  resolveRunner?: (runner: string) => string;
}

export interface EcoExecutionScope {
  readonly conversationId: string;
  readonly runId: string;
  /** Provider connection generation sampled when the parent turn started. */
  readonly generation: string;
  readonly signal: AbortSignal;
  /** False once the primary turn stopped, moved on, or changed generation. */
  readonly current: () => boolean;
}

/** Resolve a model-supplied relative path to a real file inside root. Throws ECO_* on any escape. */
export function resolveEcoReadTarget(root: string, relPath: string): string {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512 || relPath.includes("\0"))
    throw new Error("ECO_PATH_DENIED");
  const parts = relPath.replace(/\\/g, "/").split("/");
  if (
    isAbsolute(relPath) ||
    parts.some(
      (p) =>
        !/^[A-Za-z0-9_@()+ .-]+$/.test(p) ||
        p === "." ||
        p === ".." ||
        /[. ]$/.test(p) ||
        BLOCKED_SEGMENT.test(p) ||
        WIN_RESERVED.test(p),
    ) ||
    CREDENTIAL_FILE.test(parts.at(-1) ?? "")
  )
    throw new Error("ECO_PATH_DENIED");
  const target = resolve(root, ...parts);
  if (!inside(root, target)) throw new Error("ECO_PATH_DENIED");
  // The authorized root itself must not be a symlink/junction.
  try {
    if (realpathSync(root).toLowerCase() !== resolve(root).toLowerCase())
      throw new Error("ECO_LINK_DENIED");
  } catch (e) {
    if ((e as Error).message === "ECO_LINK_DENIED") throw e;
    throw new Error("ECO_PROJECT_DENIED");
  }
  // No junctions/symlinks in the resolved chain from the target up to root.
  let p = target;
  while (inside(root, p) && resolve(p) !== resolve(root)) {
    if (dirname(p) === p) break;
    let st;
    try {
      st = lstatSync(p);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      p = dirname(p);
      continue;
    }
    if (st.isSymbolicLink()) throw new Error("ECO_LINK_DENIED");
    p = dirname(p);
  }
  return target;
}

function readBoundedFile(target: string, lineStart?: number, lineEnd?: number): {
  text: string;
  totalLines: number;
  truncated: boolean;
} {
  if (!existsSync(target)) throw new Error("ECO_NOT_FOUND");
  const fd = openSync(target, "r");
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error("ECO_NOT_A_FILE");
    if (info.size > ECO_READ_MAX_BYTES) throw new Error("ECO_FILE_TOO_LARGE");
    const bytes = Buffer.alloc(info.size + 1);
    let size = 0;
    let n: number;
    while ((n = readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += n;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
    } catch {
      throw new Error("ECO_NOT_TEXT");
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new Error("ECO_NOT_TEXT");
    const lines = text.split("\n");
    const totalLines = lines.length;
    const from = Math.max(0, (lineStart ?? 1) - 1);
    const to = lineEnd === undefined ? lines.length : Math.min(lines.length, lineEnd);
    if (from >= lines.length || to <= from) throw new Error("ECO_RANGE_DENIED");
    const window = lines.slice(from, to);
    const truncated = window.length > ECO_READ_MAX_LINES;
    return { text: window.slice(0, ECO_READ_MAX_LINES).join("\n"), totalLines, truncated };
  } finally {
    closeSync(fd);
  }
}

/** Deterministic compression: head+tail within budget, byte accounting intact. No model call. */
export function compressDeterministic(source: string, budgetBytes = ECO_RESULT_MAX_BYTES): {
  text: string;
  truncated: boolean;
} {
  const bytes = Buffer.byteLength(source);
  if (bytes <= budgetBytes) return { text: source, truncated: false };
  const headBytes = Math.floor(budgetBytes * 0.7);
  const tailBytes = budgetBytes - headBytes - 64;
  const buf = Buffer.from(source, "utf8");
  const head = buf.subarray(0, headBytes).toString("utf8");
  const tail = buf.subarray(Math.max(0, buf.length - tailBytes)).toString("utf8");
  return {
    text: `${head}\n…[eco-compress: kept ${headBytes}+${tailBytes} of ${bytes} bytes]…\n${tail}`,
    truncated: true,
  };
}

function exactProvenance(): Record<string, TelemetryProvenance> {
  return {
    eco_model: "UNAVAILABLE",
    input_tokens: "UNAVAILABLE",
    output_tokens: "UNAVAILABLE",
    file_read_calls: "MUXCODE_EXACT",
    file_read_bytes: "MUXCODE_EXACT",
    file_write_calls: "MUXCODE_EXACT",
    file_write_bytes: "MUXCODE_EXACT",
    windows_actions: "MUXCODE_EXACT",
    vs_code_actions: "MUXCODE_EXACT",
    test_actions: "MUXCODE_EXACT",
    raw_tool_output_bytes: "MUXCODE_EXACT",
    returned_to_primary_bytes: "MUXCODE_EXACT",
    wall_time_ms: "MUXCODE_EXACT",
    status: "MUXCODE_EXACT",
  };
}

export class TrustedEcoExecutor {
  private readonly runProcess: EcoProcessRunner;
  private readonly resolveRunner: (runner: string) => string;
  constructor(readonly deps: EcoExecutorDeps) {
    this.runProcess = deps.runProcess ?? spawnProcessRunner;
    this.resolveRunner = deps.resolveRunner ?? ((runner: string) => resolveTestRunnerExe(runner));
  }

  async execute(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
  ): Promise<EcoDelegationResult> {
    const started = Date.now();
    const fail = (
      code: string,
      extra?: Partial<EcoDelegationResult>,
    ): EcoDelegationResult => this.seal(binding, call.operation, "FAILED", code, code, started, extra);
    try {
      scope.signal.throwIfAborted();
      if (!scope.current()) return fail("ECO_CANCELLED");
      switch (call.operation) {
        case "read_file":
          return await this.readFile(call, binding, scope, started);
        case "write_file":
        case "apply_patch":
          return await this.mutate(call, binding, scope, started);
        case "run_test":
          return await this.runTest(call, binding, scope, started);
        case "windows_os_info":
          return await this.windowsOsInfo(call, binding, scope, started);
        case "vscode_open":
          return await this.vscodeOpen(call, binding, scope, started);
        case "compress":
          return await this.compress(call, binding, scope, started);
        default:
          return fail("ECO_UNKNOWN_OPERATION");
      }
    } catch (e) {
      if ((e as Error).message === "ECO_CANCELLED" || scope.signal.aborted || !scope.current())
        return this.seal(binding, call.operation, "CANCELLED", "ECO_CANCELLED", "Eco delegation cancelled with the primary turn.", started);
      const message = e instanceof Error ? e.message : "ECO_EXECUTOR_FAILED";
      const code = /^[A-Z0-9_]+$/.test(message) ? message : "ECO_EXECUTOR_FAILED";
      return fail(code);
    }
  }

  private seal(
    binding: EcoDelegationBinding,
    operation: EcoOperation,
    status: EcoDelegationResult["status"],
    summary: string,
    error: string | null,
    started: number,
    extra?: Partial<EcoDelegationResult>,
  ): EcoDelegationResult {
    const data = (extra?.data ?? {}) as Record<string, unknown>;
    const dataBytes = Buffer.byteLength(JSON.stringify(data));
    const filesRead = extra?.filesRead ?? [];
    const filesWritten = extra?.filesWritten ?? [];
    const hostActions = extra?.hostActions ?? [];
    const tests = extra?.tests ?? [];
    const rawOutputBytes = extra?.rawOutputBytes ?? dataBytes;
    const returnedToPrimaryBytes = Math.min(dataBytes, ECO_RESULT_MAX_BYTES);
    const telemetry: EcoDelegationTelemetry = {
      delegation_id: binding.delegationId,
      parent_run_id: binding.parentRunId,
      eco_model: null,
      input_tokens: null,
      output_tokens: null,
      file_read_calls: filesRead.length,
      file_read_bytes: Number(data["bytes"] ?? 0) || 0,
      file_write_calls: filesWritten.length,
      file_write_bytes: Number(data["bytesWritten"] ?? 0) || 0,
      windows_actions: hostActions.includes("windows_os_info") ? 1 : 0,
      vs_code_actions: hostActions.includes("vscode_open") ? 1 : 0,
      test_actions: tests.length,
      raw_tool_output_bytes: rawOutputBytes,
      returned_to_primary_bytes: returnedToPrimaryBytes,
      wall_time_ms: Date.now() - started,
      status,
      provenance: exactProvenance(),
    };
    return {
      version: 1,
      taskId: randomUUID(),
      delegationId: binding.delegationId,
      status,
      operation,
      operationClass: ECO_OPERATION_CLASS[operation],
      binding,
      data,
      summary: summary.slice(0, 500),
      sources: [],
      filesRead,
      filesWritten,
      hostActions,
      tests,
      rawOutputBytes,
      returnedToPrimaryBytes,
      durationMs: Date.now() - started,
      truncated: extra?.truncated ?? dataBytes > ECO_RESULT_MAX_BYTES,
      telemetry,
      error,
    };
  }

  private async projectRoot(projectId: string): Promise<string> {
    let root: string;
    try {
      root = resolve(await this.deps.resolveProject(projectId));
    } catch {
      // Unknown/unauthorized project ids fail closed; the registry's
      // internal reason never leaks into the delegation result.
      throw new Error("ECO_PROJECT_DENIED");
    }
    if (!existsSync(root)) throw new Error("ECO_PROJECT_DENIED");
    return root;
  }

  private async readFile(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    const root = await this.projectRoot(binding.projectId);
    scope.signal.throwIfAborted();
    if (!scope.current()) throw new Error("ECO_CANCELLED");
    const target = resolveEcoReadTarget(root, call.path ?? "");
    const { text, totalLines, truncated } = readBoundedFile(target, call.lineStart, call.lineEnd);
    const bytes = Buffer.byteLength(text);
    return this.seal(binding, "read_file", "OK", `Read ${call.path} (${bytes} bytes).`, null, started, {
      data: {
        path: call.path,
        lineStart: call.lineStart ?? 1,
        lineEnd: call.lineEnd ?? totalLines,
        totalLines,
        bytes,
        text,
      },
      filesRead: [call.path ?? ""],
      truncated,
    });
  }

  private async mutate(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    const operation = call.operation as "write_file" | "apply_patch";
    const action = operation === "write_file" ? "WRITE_FILE" : "APPLY_PATCH";
    const value: Record<string, unknown> = {
      action,
      relativePath: call.path,
      reason: call.reason ?? `Eco delegation ${binding.delegationId} for run ${binding.parentRunId}.`,
    };
    if (operation === "write_file") value["content"] = call.content;
    else {
      value["patch"] = call.patch;
      value["expectedOldHash"] = call.expectedOldHash;
    }
    const outcome = await this.deps.actions.request(
      value,
      {
        projectId: binding.projectId,
        localConversationId: scope.conversationId,
        runId: scope.runId,
        generation: scope.generation,
      },
      scope.signal,
      scope.current,
    );
    if (outcome.status === "CANCELLED")
      return this.seal(binding, operation, "CANCELLED", "ECO_CANCELLED", "Eco mutation cancelled.", started);
    if (outcome.status === "DENIED")
      return this.seal(binding, operation, "DENIED", outcome.error ?? "ACTION_DENIED", outcome.error ?? "ACTION_DENIED", started);
    if (outcome.status !== "OK")
      return this.seal(binding, operation, "FAILED", outcome.error ?? "ACTION_FAILED", outcome.error ?? "ACTION_FAILED", started);
    const changed = outcome.filesChanged[0];
    return this.seal(
      binding,
      operation,
      "OK",
      `Applied ${call.path} (${changed?.added ?? 0}+/${changed?.removed ?? 0}-).`,
      null,
      started,
      {
        data: {
          path: call.path,
          oldHash: changed?.oldHash ?? null,
          newHash: changed?.newHash ?? null,
          added: changed?.added ?? 0,
          removed: changed?.removed ?? 0,
          approvedBy: outcome.approvedBy ?? "user",
        },
        filesWritten: [call.path ?? ""],
      },
    );
  }

  private async runTest(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    const runner = call.runner ?? "";
    const args = [...(call.args ?? [])];
    // No evaluator flags through allowlisted runners: test entrypoints
    // only (node --test, npm test, pytest …), never -e/-c code strings.
    if (args.some((a) => /^(-e|--eval|-c|--command|-$)/i.test(a)))
      throw new Error("ECO_ARGS_EVAL_DENIED");
    const root = await this.projectRoot(binding.projectId);
    scope.signal.throwIfAborted();
    if (!scope.current()) throw new Error("ECO_CANCELLED");
    const timeoutMs = Math.min(call.timeoutMs ?? ECO_TEST_MAX_TIMEOUT_MS, ECO_TEST_MAX_TIMEOUT_MS);
    // ME-02: resolve to an already-existing executable BEFORE any spawn.
    // No resolution -> structured runtime failure. Nothing is downloaded,
    // extracted, bootstrapped, or installed; no process ever starts here.
    let resolvedExe: string;
    try {
      resolvedExe = this.resolveRunner(runner);
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      const code = /^[A-Z0-9_]+$/.test(message) ? message : "ECO_RUNTIME_UNAVAILABLE";
      return this.seal(binding, "run_test", "FAILED", code, code, started, {
        data: {
          runner,
          resolvedExecutable: null,
          argv: args,
          cwd: root,
          processStarted: false,
          exitCode: null,
          timedOut: false,
          stdout: "",
          stderr: "",
          stdoutBytes: 0,
          stderrBytes: 0,
          output: "",
        },
        tests: [{ runner, exitCode: null }],
        rawOutputBytes: 0,
        returnedToPrimaryBytes: 0,
      });
    }
    // ME-03 truthful state machine: RESOLVE -> START -> CAPTURE
    // (stdout AND stderr) -> WAIT -> CLASSIFY -> structured result.
    // OK is possible only when the resolved process actually started AND
    // exited 0 without timing out. Setup/bootstrap-like receipts can never
    // satisfy processStarted because only the resolved executable is ever
    // spawned, with the requested argv, in the project cwd.
    let proc: EcoProcessResult;
    let processStarted = false;
    try {
      proc = await this.runProcess(resolvedExe, args, {
        cwd: root,
        timeoutMs,
        capBytes: ECO_TEST_MAX_OUTPUT_BYTES,
        signal: scope.signal,
      });
      processStarted = true;
    } catch (e) {
      if ((e as Error).message === "ECO_CANCELLED" || scope.signal.aborted) throw new Error("ECO_CANCELLED");
      return this.seal(binding, "run_test", "FAILED", "ECO_TEST_SPAWN_FAILED", "ECO_TEST_SPAWN_FAILED", started, {
        data: {
          runner,
          resolvedExecutable: resolvedExe,
          argv: args,
          cwd: root,
          processStarted: false,
          exitCode: null,
          timedOut: false,
          stdout: "",
          stderr: "",
          stdoutBytes: 0,
          stderrBytes: 0,
          output: "",
        },
        tests: [{ runner, exitCode: null }],
        rawOutputBytes: 0,
        returnedToPrimaryBytes: 0,
      });
    }
    if (scope.signal.aborted || !scope.current()) throw new Error("ECO_CANCELLED");
    const stdoutBytes = Buffer.byteLength(proc.stdout);
    const stderrBytes = Buffer.byteLength(proc.stderr);
    const combined = proc.stderr !== "" ? `${proc.stdout}\n[stderr]\n${proc.stderr}` : proc.stdout;
    const compressed = compressDeterministic(combined, ECO_TEST_MAX_OUTPUT_BYTES);
    const output = proc.timedOut ? `${compressed.text}\n[ECO_TEST_TIMEOUT]` : compressed.text;
    const failed = !processStarted || proc.timedOut || (proc.exitCode ?? 1) !== 0;
    const summary = failed
      ? `Test ${runner} failed (exit ${proc.exitCode ?? "?"}${proc.timedOut ? ", timeout" : ""}).`
      : `Test ${runner} passed (exit 0).`;
    return this.seal(
      binding,
      "run_test",
      failed ? "FAILED" : "OK",
      summary,
      failed ? "ECO_TEST_FAILED" : null,
      started,
      {
        data: {
          runner,
          resolvedExecutable: resolvedExe,
          argv: args,
          cwd: root,
          processStarted,
          exitCode: proc.exitCode,
          timedOut: proc.timedOut,
          stdout: proc.stdout,
          stderr: proc.stderr,
          stdoutBytes,
          stderrBytes,
          output,
        },
        tests: [{ runner, exitCode: proc.exitCode }],
        rawOutputBytes: stdoutBytes + stderrBytes,
        returnedToPrimaryBytes: Buffer.byteLength(output),
        truncated: proc.truncated || compressed.truncated,
      },
    );
  }

  private async windowsOsInfo(
    _call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    if (process.platform !== "win32") throw new Error("ECO_PLATFORM_UNSUPPORTED");
    scope.signal.throwIfAborted();
    if (!scope.current()) throw new Error("ECO_CANCELLED");
    // The ONLY command this operation can ever run: a Host-owned constant.
    const root = await this.projectRoot(binding.projectId);
    let proc: EcoProcessResult;
    try {
      proc = await this.runProcess("powershell.exe", ECO_WINDOWS_OS_ARGV, {
        cwd: root,
        timeoutMs: 15000,
        capBytes: 4096,
        signal: scope.signal,
      });
    } catch (e) {
      if ((e as Error).message === "ECO_CANCELLED" || scope.signal.aborted) throw new Error("ECO_CANCELLED");
      throw new Error("ECO_WINDOWS_FAILED");
    }
    if (scope.signal.aborted || !scope.current()) throw new Error("ECO_CANCELLED");
    if ((proc.exitCode ?? 1) !== 0 || proc.timedOut) throw new Error("ECO_WINDOWS_FAILED");
    let parsed: unknown;
    try {
      parsed = JSON.parse(proc.stdout);
    } catch {
      throw new Error("ECO_WINDOWS_PARSE_FAILED");
    }
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    if (typeof first !== "object" || first === null) throw new Error("ECO_WINDOWS_PARSE_FAILED");
    const rec = first as Record<string, unknown>;
    // Exactly three fields cross the boundary. Nothing else is retained.
    for (const k of ["Caption", "Version", "BuildNumber"]) {
      if (typeof rec[k] !== "string" || (rec[k] as string).length > 256) throw new Error("ECO_WINDOWS_PARSE_FAILED");
    }
    const data = {
      Caption: rec["Caption"] as string,
      Version: rec["Version"] as string,
      BuildNumber: rec["BuildNumber"] as string,
    };
    return this.seal(binding, "windows_os_info", "OK", "Read Windows OS metadata.", null, started, {
      data,
      hostActions: ["windows_os_info"],
    });
  }

  private async vscodeOpen(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    const root = await this.projectRoot(binding.projectId);
    scope.signal.throwIfAborted();
    if (!scope.current()) throw new Error("ECO_CANCELLED");
    if (call.target === "project") {
      // Project opens address the authorized root itself; no model path
      // is resolved (the read resolver rejects "." by design).
      await this.deps.vscode.openProject(root, scope.signal);
      return this.seal(binding, "vscode_open", "OK", "Opened project in VS Code.", null, started, {
        data: { target: "project" },
        hostActions: ["vscode_open"],
      });
    }
    // Validate the file target inside the project root before opening.
    resolveEcoReadTarget(root, call.path ?? "");
    const rel = call.path ?? "";
    await this.deps.vscode.openFile(root, rel, call.line, scope.signal);
    return this.seal(binding, "vscode_open", "OK", `Opened ${rel} in VS Code.`, null, started, {
      data: { target: "file", path: rel, ...(call.line !== undefined ? { line: call.line } : {}) },
      hostActions: ["vscode_open"],
    });
  }

  private async compress(
    call: EcoDelegateCall,
    binding: EcoDelegationBinding,
    scope: EcoExecutionScope,
    started: number,
  ): Promise<EcoDelegationResult> {
    scope.signal.throwIfAborted();
    if (!scope.current()) throw new Error("ECO_CANCELLED");
    let source: string;
    if (call.text !== undefined) {
      source = call.text;
    } else {
      const root = await this.projectRoot(binding.projectId);
      const target = resolveEcoReadTarget(root, call.path ?? "");
      source = readBoundedFile(target, undefined, undefined).text;
    }
    const rawBytes = Buffer.byteLength(source);
    const { text, truncated } = compressDeterministic(source);
    const returnedBytes = Buffer.byteLength(text);
    return this.seal(binding, "compress", "OK", `Compressed ${rawBytes} to ${returnedBytes} bytes.`, null, started, {
      data: {
        rawBytes,
        returnedBytes,
        text,
        ...(call.instruction !== undefined ? { instruction: call.instruction } : {}),
      },
      rawOutputBytes: rawBytes,
      returnedToPrimaryBytes: returnedBytes,
      truncated,
    });
  }
}