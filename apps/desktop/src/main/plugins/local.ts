// Local developer-tool detection + bounded execution (beta.12.7, main).
// - Detection: PATH lookup (where/which) plus declared candidate paths, then
//   a bounded `--version`-style probe. No installs, no PATH mutation.
// - Execution: fixed argv templates with validated arg slots only — never a
//   raw shell string. Non-read-only tools run only through the write
//   approval law (store.requestLocalWrite/decide).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { scrubElectronContamination } from "../providers/rpc.js";
import type {
  PluginConnectorDescriptor,
  PluginLocalSpec,
  PluginLocalTool,
} from "@muse-code-desktop/shared-contracts";

export interface LocalDetection {
  readonly installed: boolean;
  readonly exe?: string;
  readonly version?: string;
}

const NOT_INSTALLED: LocalDetection = { installed: false };

/** Expand {VAR} markers against process.env (LOCALAPPDATA, USERPROFILE, …). */
function expandEnvMarkers(p: string): string {
  return p.replace(/\{([^}]+)\}/g, (_m, name) => process.env[name] ?? "\0");
}

export function detectLocalTool(
  spec: PluginLocalSpec,
  spawnImpl: typeof spawnSync = spawnSync,
): LocalDetection {
  // beta.13.10: readiness strategy is connector-declared. GUI/Electron
  // executables use path existence (no candidate is ever launched to prove
  // itself); everything else keeps version-probe semantics.
  if (spec.detectMode === "path_exists") return detectByPath(spec, spawnImpl);
  // beta.13.1 (F07): a failing candidate is NOT detector failure — every
  // bounded candidate is probed in order until one yields a real version
  // (e.g. condabin\conda.bat cannot spawn under spawnSync without a shell,
  // but Scripts\conda.exe can).
  for (const exe of candidateExecutables(spec, spawnImpl)) {
    const probe = spawnImpl(exe, [...spec.versionArgs], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (probe.error !== undefined || probe.status === null) continue;
    const out = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`.trim();
    if (out === "") continue;
    const version =
      spec.versionPattern !== undefined
        ? new RegExp(spec.versionPattern, "m").exec(out)?.[1]
        : out.split(/\r?\n/)[0];
    return { installed: true, exe, version: version?.slice(0, 64) };
  }
  return NOT_INSTALLED;
}

/**
 * Path-existence readiness (beta.13.10): validate a connector-owned
 * candidate as an existing regular executable file with NO candidate spawn.
 * Trust boundary: candidates come only from the connector-owned ordered
 * list (operator env override, PATH hits, App Paths, declared install
 * locations) — model/user input can never supply a path, and the where/reg
 * discovery calls below are Host-owned fixed binaries, never the candidate.
 * On Windows only directly CreateProcess-able .exe files qualify (a .cmd
 * shim is not a runnable image under shell:false and would fail closed at
 * launch); elsewhere any regular file qualifies. Directories, missing
 * files, and raced-away paths fail closed. No version is reported.
 */
export function detectByPath(
  spec: PluginLocalSpec,
  spawnImpl: typeof spawnSync = spawnSync,
): LocalDetection {
  const isWin = process.platform === "win32";
  for (const exe of candidateExecutables(spec, spawnImpl)) {
    if (isWin && !/\.exe$/i.test(exe)) continue;
    let isFile = false;
    try {
      isFile = statSync(exe).isFile();
    } catch {
      continue;
    }
    if (!isFile) continue;
    return { installed: true, exe };
  }
  return NOT_INSTALLED;
}

/** Bounded Windows App Paths lookup: reg query on exact declared keys only
 * (HKLM then HKCU), never a registry scan. */
function appPathsLookup(
  names: readonly string[],
  spawnImpl: typeof spawnSync,
): string | null {
  if (process.platform !== "win32") return null;
  for (const name of names) {
    if (!/^[A-Za-z0-9_.-]+\.exe$/i.test(name)) continue;
    for (const hive of ["HKLM", "HKCU"]) {
      const r = spawnImpl(
        "reg.exe",
        ["query", `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`, "/ve"],
        { encoding: "utf8", timeout: 4000, windowsHide: true },
      );
      if (r.error === undefined && r.status === 0) {
        const m = /REG_SZ\s+(.+)\r?\n/.exec(String(r.stdout ?? ""));
        const p = m?.[1]?.trim().replace(/^"|"$/g, "");
        if (p && existsSync(p)) return p;
      }
    }
  }
  return null;
}

/**
 * Ordered candidate list (F07): configured path → PATH matches → App Paths →
 * declared install locations. On Windows, directly executable .exe files
 * sort first — .bat/.cmd shims cannot run under spawnSync without a shell,
 * so probing them first wasted the single-shot probe this used to be.
 */
function candidateExecutables(
  spec: PluginLocalSpec,
  spawnImpl: typeof spawnSync,
): string[] {
  const isWin = process.platform === "win32";
  const candidates: string[] = [];
  // 1. Operator-configured path (env var) wins over discovery.
  if (spec.envPath !== undefined) {
    const configured = process.env[spec.envPath]?.trim();
    if (configured !== undefined && configured !== "")
      candidates.push(configured);
  }
  // 2. PATH / official CLI name — ALL matches, not just the first (the first
  //    where.exe hit may be an unrunnable shim like condabin\conda.bat).
  const lookup = isWin ? "where.exe" : "which";
  for (const name of spec.executables) {
    const r = spawnImpl(lookup, [name], {
      encoding: "utf8",
      timeout: 5000,
      windowsHide: true,
    });
    if (r.error === undefined && r.status === 0) {
      for (const line of String(r.stdout ?? "").split(/\r?\n/)) {
        const p = line.trim();
        if (p !== "") candidates.push(p);
      }
    }
  }
  // 3. Windows App Paths registration (declared keys only, bounded).
  if (spec.appPaths !== undefined && spec.appPaths.length > 0) {
    const viaAppPaths = appPathsLookup(spec.appPaths, spawnImpl);
    if (viaAppPaths !== null) candidates.push(viaAppPaths);
  }
  // 4. Known official / user-local install locations.
  for (const candidate of spec.candidatePaths) {
    const resolved = expandEnvMarkers(candidate);
    if (!resolved.includes("\0")) candidates.push(resolved);
  }
  const seen = new Set<string>();
  const kept = candidates.filter((p) => {
    if (!existsSync(p)) return false;
    const key = isWin ? p.toLowerCase() : p;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (isWin)
    kept.sort(
      (a, b) => (/\.exe$/i.test(b) ? 1 : 0) - (/\.exe$/i.test(a) ? 1 : 0),
    );
  return kept.slice(0, 24);
}

export function fillArgv(
  tool: PluginLocalTool,
  exe: string,
  args: Record<string, string | number>,
): string[] {
  return tool.argv.map((slot) =>
    slot === "{exe}"
      ? exe
      : slot.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name) => {
          const v = args[name];
          if (v === undefined || v === "") throw new Error("PLUGIN_ARG_REQUIRED:" + name);
          return String(v);
        }),
  );
}

export interface LocalRunResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

/**
 * Bounded startup observation for GUI fire-and-forget launches (beta.13.9):
 * long enough to catch immediate spawn/startup failure, short enough to
 * never resemble a normal GUI lifetime.
 */
export const GUI_STARTUP_GRACE_MS = 3000;

/** Bounded local execution: no shell, fixed argv, timeout, capped output. */
export function runLocalTool(
  exe: string,
  argv: readonly string[],
  tool: PluginLocalTool,
  spawnImpl: typeof spawn = spawn,
): Promise<LocalRunResult> {
  if (tool.launchMode === 'gui_fire_and_forget') return runGuiTool(exe, argv, tool, spawnImpl);
  const limit = tool.outputLimit ?? 32_000;
  return new Promise((resolve, reject) => {
    const child = spawnImpl(exe, [...argv], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, tool.timeoutMs);
    const cap = (buf: Buffer, chunk: Buffer): Buffer => {
      if (buf.byteLength + chunk.byteLength > limit) {
        truncated = true;
        return Buffer.concat([buf, chunk.subarray(0, limit - buf.byteLength)]);
      }
      return Buffer.concat([buf, chunk]);
    };
    child.stdout?.on("data", (c: Buffer) => {
      stdout = cap(stdout, c);
    });
    child.stderr?.on("data", (c: Buffer) => {
      stderr = cap(stderr, c);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: stdout.toString("utf8").slice(0, limit),
        stderr: stderr.toString("utf8").slice(0, limit),
        truncated,
        timedOut,
      });
    });
  });
}

/**
 * GUI fire-and-forget launch (beta.13.9): for opener tools whose success
 * means "the app is starting / handed off", not "the process exited 0".
 * Success = spawn accepted + child alive past the bounded grace window, or
 * a clean handoff exit 0 inside it. The launched app is NEVER killed and
 * its lifetime is never awaited (detached + unref: the launcher holds no
 * lifecycle ownership, so an existing user instance is untouched).
 * Failure = spawn error (e.g. EINVAL) or an early nonzero exit.
 * shell:false, fixed argv, and output caps are preserved; only the wait
 * contract differs from CLI tools.
 */
function runGuiTool(
  exe: string,
  argv: readonly string[],
  tool: PluginLocalTool,
  spawnImpl: typeof spawn = spawn,
): Promise<LocalRunResult> {
  const limit = tool.outputLimit ?? 32_000;
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawnImpl(exe, [...argv], {
        // beta.13.16 (ER-03): a GUI opener must NOT request a hidden window.
        // windowsHide:true cold-hides the launched target (only the restored
        // window is exposed); windowsHide:false exposes it. Node defaults
        // this option to hidden, so the visible value must be explicit.
        windowsHide: false,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached: true,
        // beta.13.11: the GUI child must not inherit a contaminated
        // Electron run-as-node env (the Eco MCP server child runs with
        // ELECTRON_RUN_AS_NODE=1, which would boot Code.exe as Node).
        // Child-only sanitized copy: parent/global env is never mutated,
        // and no caller/model input can add variables here.
        env: scrubElectronContamination(process.env),
      });
    } catch {
      reject(new Error("LOCAL_GUI_SPAWN_FAILED"));
      return;
    }
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let truncated = false;
    let settled = false;
    const finish = (
      outcome: { ok: true; exitCode: number | null } | { ok: false; error: Error },
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      child.stdout?.removeAllListeners("data");
      child.stderr?.removeAllListeners("data");
      if (!outcome.ok) {
        reject(outcome.error);
        return;
      }
      try {
        child.unref();
      } catch {
        /* Already detached or exited; success stands. */
      }
      resolve({
        exitCode: outcome.exitCode,
        stdout: stdout.toString("utf8").slice(0, limit),
        stderr: stderr.toString("utf8").slice(0, limit),
        truncated,
        timedOut: false,
      });
    };
    const grace = setTimeout(() => {
      // Past the grace window with no error and no early exit, the launch
      // succeeded: the app owns its lifetime from here. Never kill it.
      if (child.exitCode === null) finish({ ok: true, exitCode: null });
      // Otherwise the close handler below settles (handoff or early exit).
    }, GUI_STARTUP_GRACE_MS);
    const cap = (buf: Buffer, chunk: Buffer): Buffer => {
      if (buf.byteLength + chunk.byteLength > limit) {
        truncated = true;
        return Buffer.concat([buf, chunk.subarray(0, limit - buf.byteLength)]);
      }
      return Buffer.concat([buf, chunk]);
    };
    child.stdout?.on("data", (c: Buffer) => {
      stdout = cap(stdout, c);
    });
    child.stderr?.on("data", (c: Buffer) => {
      stderr = cap(stderr, c);
    });
    child.on("error", () => {
      finish({ ok: false, error: new Error("LOCAL_GUI_SPAWN_FAILED") });
    });
    child.on("close", (code) => {
      if (code === 0) finish({ ok: true, exitCode: code });
      else finish({ ok: false, error: new Error(`LOCAL_GUI_EARLY_EXIT_${String(code ?? "null")}`) });
    });
  });
}

/** Human-facing summary of one local invocation for the approval card. */
export function describeLocalCall(
  descriptor: PluginConnectorDescriptor,
  tool: PluginLocalTool,
  argv: readonly string[],
): string {
  return `${descriptor.name} · ${tool.name}: ${argv.join(" ")}`.slice(0, 480);
}
