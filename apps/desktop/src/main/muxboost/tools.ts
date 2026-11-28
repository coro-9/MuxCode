import {checkOperationProject,conversationOperation} from '../conversation-operation.js';
import { spawn } from "node:child_process";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { redactSecrets } from "./safety.js";
import { PROJECT_REQUIRED, SKIPPED_UNSUPPORTED_FILE, unsupportedFileReason } from "./chat-policy.js";
import { Artifacts } from "./artifacts.js";
import { projectPath } from "./owned-paths.js";
import type { Source } from "../../muxboost/contracts.js";
import { StructuralTools, validateStructural } from "./structural-tools.js";
import { SymbolIndex, validateIndexTool } from './symbol-index.js';
import { gitFileAtHead, gitLogEntries, validateGitPath } from "./git-reads.js";
import type { ArtifactId } from "./pins.js";
import { CANONICAL_READ_MAX_BYTES, sourceLines, type CanonicalFileRead } from './local-file-content.js';

export const TOOL_IDS = [
  "search_repo",
  "list_project_files",
  "read_file_range",
  "structural_search",
  "code_outline",
  "structural_rewrite_preview",
  "find_symbol", "find_import", "outline_file",
  // Beta.11 Host tools: deterministic local search/query over project files.
  "find_files",
  "query_json",
  "query_yaml",
  "query_sqlite",
  "git_log",
  "git_file_at",
] as const;
export type ToolId = (typeof TOOL_IDS)[number];
export interface ToolIntent {
  tool: ToolId;
  arguments: Record<string, unknown>;
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_OBJECT");
  return value as Record<string, unknown>;
}
/**
 * Typed non-failure for tool arguments the Host can mechanically correct:
 * the tool never executed, so it is not an execution failure and never
 * counts toward the consecutive-failure breaker. The correction payload
 * tells the planner exactly which bounded arguments to retry once.
 */
export class CorrectableInputError extends Error {
  constructor(
    readonly code: string,
    readonly correction: Record<string, unknown>,
  ) {
    super(`${code}: ${JSON.stringify(correction)}`);
    this.name = "CorrectableInputError";
  }
}
export const READ_RANGE_TOO_LARGE = "READ_RANGE_TOO_LARGE";
export const INVALID_READ_RANGE = "INVALID_READ_RANGE";
/** Hard law: at most 120 lines per read_file_range call, unchanged. */
export const READ_MAX_LINES = 120;
export function textArg(value: unknown, max: number): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value.includes("\0")
  )
    throw new Error("INVALID_TEXT");
  return value;
}
export function intArg(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    throw new Error("INVALID_INTEGER");
  return Number(value);
}
export function keys(
  value: Record<string, unknown>,
  allow: readonly string[],
): void {
  if (Object.keys(value).some((k) => !allow.includes(k)))
    throw new Error("UNKNOWN_ARGUMENT");
}
export function validateTool(value: unknown): ToolIntent {
  const v = object(value);
  keys(v, ["tool", "arguments"]);
  if (!TOOL_IDS.includes(v.tool as ToolId)) throw new Error("UNKNOWN_TOOL");
  const args = object(v.arguments);
  if (['find_symbol','find_import','outline_file'].includes(String(v.tool)))validateIndexTool(String(v.tool),args);
  if (["structural_search", "code_outline", "structural_rewrite_preview"].includes(String(v.tool))) validateStructural(String(v.tool), args);
  if (v.tool === "search_repo") {
    keys(args, ["query", "glob", "limit"]);
    textArg(args.query, 256);
    if (args.glob !== undefined) {
      const glob = textArg(args.glob, 128);
      if (glob.includes("..") || /^[\\/]|:/.test(glob))
        throw new Error("GLOB_PATH_DENIED");
    }
    intArg(args.limit, 20, 1, 50);
  }
  if (v.tool === "list_project_files") {
    keys(args, ["limit"]);
    intArg(args.limit, 80, 1, 200);
  }
  if (v.tool === "read_file_range") {
    keys(args, ["path", "lineStart", "lineEnd"]);
    textArg(args.path, 512);
    // Shape only: integer bounds are validated against the real file in
    // RepoTools.read, which owns the 120-line window law and emits typed
    // correctable-input errors with the suggested range.
    intArg(args.lineStart, 1, 1, 100000);
    intArg(args.lineEnd, Number.isInteger(args.lineStart) ? Number(args.lineStart) + 39 : 40, 1, 100000);
  }
  if (v.tool === "find_files") {
    keys(args, ["pattern", "limit"]);
    textArg(args.pattern, 256);
    if (String(args.pattern).startsWith("-")) throw new Error("PATTERN_FLAG_DENIED");
    intArg(args.limit, 80, 1, 200);
  }
  if (v.tool === "query_json" || v.tool === "query_yaml") {
    keys(args, ["path", "filter", "limit"]);
    textArg(args.path, 512);
    textArg(args.filter, 512);
    if (String(args.filter).startsWith("-")) throw new Error("FILTER_FLAG_DENIED");
    intArg(args.limit, 50, 1, 200);
  }
  if (v.tool === "query_sqlite") {
    keys(args, ["path", "query", "limit"]);
    textArg(args.path, 512);
    if (String(args.path).startsWith("-")) throw new Error("SQLITE_PATH_DENIED");
    validateReadonlyQuery(args.query);
    intArg(args.limit, 50, 1, 200);
  }
  if (v.tool === "git_log") {
    keys(args, ["limit"]);
    intArg(args.limit, 20, 1, 50);
  }
  if (v.tool === "git_file_at") {
    keys(args, ["path"]);
    validateGitPath(args.path);
  }
  return { tool: v.tool as ToolId, arguments: args };
}
/**
 * Single read-only SELECT-style statement. The sqlite3 CLI additionally
 * opens the database `-readonly`, so this allowlist is defense in depth,
 * not the only control. No stacked statements, no leading flags.
 */
export function validateReadonlyQuery(value: unknown): string {
  const raw = textArg(value, 2000).trim().replace(/;\s*$/, "");
  if (!raw || raw.includes(";") || raw.startsWith("-"))
    throw new Error("SQLITE_QUERY_DENIED");
  if (!/^(SELECT|WITH|EXPLAIN|VALUES)\b/i.test(raw))
    throw new Error("SQLITE_READONLY_REQUIRED");
  return raw;
}

/** Parse null-separated finder output into a bounded relative list. */
export function parseFindFiles(
  output: string,
  limit: number,
): { files: string[]; truncated: boolean } {
  const parts = output.split("\0").map((s) => s.trim()).filter(Boolean);
  return { files: parts.slice(0, limit), truncated: parts.length > limit };
}

/** Parse newline-delimited query output into bounded redacted lines. */
export function parseQueryLines(
  output: string,
  limit: number,
): { results: string[]; truncated: boolean } {
  const lines = output.split("\n").map((s) => redactSecrets(s).slice(0, 2000)).filter((s) => s.length > 0);
  return { results: lines.slice(0, limit), truncated: lines.length > limit };
}

function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value).slice(0, 2000);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactValue(v)]));
  return value;
}

/** Parse sqlite3 -json output into bounded redacted rows. */
export function parseSqliteRows(
  output: string,
  limit: number,
): { rows: unknown[]; truncated: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("SQLITE_OUTPUT_PARSE_FAILED");
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const rows: unknown[] = [];
  let truncated = list.length > limit;
  for (const row of list.slice(0, limit)) {
    rows.push(redactValue(row));
    if (Buffer.byteLength(JSON.stringify(rows)) > 100000) {
      rows.pop();
      truncated = true;
      break;
    }
  }
  return { rows, truncated };
}

export const NATIVE_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_repo",
      description:
        "Find matching text in the authorized project. Returns source paths and line numbers.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "integer" } },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file_range",
      description:
        "Read a bounded line range from a source path returned by search_repo.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          lineStart: { type: "integer" },
          lineEnd: { type: "integer" },
        },
        required: ["path", "lineStart", "lineEnd"],
        additionalProperties: false,
      },
    },
  },
] as const;
const FIND_EXCLUDED = new Set(
  ["build", "out", "target", "models", "muxboost", "node_modules", ".git", "evidence", "dist", ".build"],
);

export class RepoTools {
  readonly structural = new StructuralTools(this);
  readonly symbolIndex = new SymbolIndex(this);
  constructor(
    readonly artifacts: Artifacts,
    resolve: (projectId: string) => Promise<string>,
  ) {this.resolveProject=async id=>{checkOperationProject(id);const path=await resolve(id);checkOperationProject(id);return path;};}
  readonly resolveProject:(projectId:string)=>Promise<string>;
  private async rg(
    root: string,
    args: string[],
    cap: number,
    signal?: AbortSignal,
  ): Promise<{ output: string; truncated: boolean }> {
    const exe = await this.artifacts.executable("ripgrep");
    return new Promise((resolve, reject) => {
      const child = spawn(exe, ["--no-config", "--glob", "!**/{build,out,target}/**", "--glob", "!models/**", "--glob", "!**/MuxBoost/**", ...args], {
        cwd: root,
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { SystemRoot: process.env.SystemRoot },
        signal,
      });
      let output = "",
        error = "",
        truncated = false;
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("REPO_SEARCH_TIMEOUT"));
      }, 10000);
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (Buffer.byteLength(output) > cap) {
          output = output.slice(0, cap);
          truncated = true;
          child.kill();
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        error = (error + chunk.toString()).slice(-2000);
      });
      child.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (signal?.aborted) return reject(new Error("LOCAL_CANCELLED"));
        if (!truncated && code !== 0 && code !== 1)
          reject(new Error("REPO_SEARCH_FAILED: " + redactSecrets(error)));
        else resolve({ output, truncated });
      });
    });
  }
  /** Spawn a pinned Host tool: no shell, argv only, bounded output/time. */
  private async runPinned(
    id: ArtifactId,
    args: string[],
    options: {
      cwd: string;
      stdin?: string;
      cap?: number;
      timeoutMs?: number;
      signal?: AbortSignal;
      errorCode: string;
    },
  ): Promise<{ output: string; truncated: boolean }> {
    const exe = await this.artifacts.executable(id);
    const { cwd, stdin, cap = 100000, timeoutMs = 10000, signal, errorCode } = options;
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        env: { SystemRoot: process.env.SystemRoot },
        signal,
      });
      let output = "",
        error = "",
        truncated = false;
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(errorCode + "_TIMEOUT"));
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        if (Buffer.byteLength(output) > cap) {
          output = output.slice(0, cap);
          truncated = true;
          child.kill();
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        error = (error + chunk.toString()).slice(-2000);
      });
      child.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (signal?.aborted) return reject(new Error("LOCAL_CANCELLED"));
        if (!truncated && code !== 0)
          reject(new Error(errorCode + (error.trim() ? ": " + redactSecrets(error.trim()).slice(0, 500) : "")));
        else resolve({ output, truncated });
      });
      if (stdin !== undefined) {
        child.stdin.write(stdin, "utf8");
        child.stdin.end();
      } else {
        child.stdin.end();
      }
    });
  }

  /** Fast filename search over the authorized project (fd). Same ignore set as search. */
  async findFiles(
    projectId: string,
    pattern: string,
    limit = 80,
    signal?: AbortSignal,
  ): Promise<{ files: string[]; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const root = await realpath(await this.resolveProject(projectId));
    const excludes = [
      "build", "out", "target", "models", "MuxBoost", "node_modules",
      ".git", "evidence", "dist", ".build",
    ].flatMap((g) => ["--exclude", g]);
    const result = await this.runPinned(
      "fd",
      ["--print0", "--type", "f", "--max-results", String(limit + 1), "--color", "never", ...excludes, "--", pattern, "."],
      { cwd: root, signal, errorCode: "FIND_FILES_FAILED" },
    );
    const files: string[] = [];
    let count = 0;
    for (const file of result.output.split("\0")) {
      if (!file.trim()) continue;
      count++;
      if (files.length >= limit) continue;
      try {
        const rel = (await projectPath(root, file)).relative;
        // Host-side ignore set, independent of finder flag semantics.
        if (rel.split("/").some((s) => FIND_EXCLUDED.has(s.toLowerCase()))) continue;
        files.push(rel);
      } catch {}
    }
    return { files, truncated: result.truncated || count > limit };
  }

  private async queryDocument(
    id: ArtifactId,
    cliArgs: string[],
    projectId: string,
    path: string,
    filter: string,
    limit: number,
    signal: AbortSignal | undefined,
    errorCode: string,
  ): Promise<{ path: string; filter: string; results: string[]; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const root = await realpath(await this.resolveProject(projectId));
    const source = await this.readText(projectId, path);
    const result = await this.runPinned(id, [...cliArgs, "--", filter], {
      cwd: root,
      stdin: source.text,
      signal,
      errorCode,
    });
    const parsed = parseQueryLines(result.output, limit);
    return { path: source.path, filter, ...parsed, truncated: parsed.truncated || result.truncated };
  }

  /** Query a project JSON document with a jq filter (read-only, bounded). */
  async queryJson(
    projectId: string,
    path: string,
    filter: string,
    limit = 50,
    signal?: AbortSignal,
  ): Promise<{ path: string; filter: string; results: string[]; truncated: boolean }> {
    return this.queryDocument("jq", ["-c"], projectId, path, filter, limit, signal, "QUERY_JSON_FAILED");
  }

  /** Query a project YAML document with a yq expression (read-only, bounded). */
  async queryYaml(
    projectId: string,
    path: string,
    filter: string,
    limit = 50,
    signal?: AbortSignal,
  ): Promise<{ path: string; filter: string; results: string[]; truncated: boolean }> {
    return this.queryDocument("yq", ["eval", "-o=json", "--security-disable-file-ops", "--security-disable-env-ops"], projectId, path, filter, limit, signal, "QUERY_YAML_FAILED");
  }

  /** Read-only SELECT-style query over a project SQLite database. */
  async querySqlite(
    projectId: string,
    path: string,
    query: string,
    limit = 50,
    signal?: AbortSignal,
  ): Promise<{ path: string; rows: unknown[]; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const statement = validateReadonlyQuery(query);
    const root = await realpath(await this.resolveProject(projectId));
    const source = await projectPath(root, path);
    const info = await stat(source.absolute);
    if (!info.isFile() || info.nlink > 1 || info.size > 100_000_000)
      throw new Error("SQLITE_FILE_LIMIT");
    const result = await this.runPinned(
      "sqlite",
      ["-json", "-readonly", "-safe", "-noinit", source.absolute, statement],
      { cwd: root, timeoutMs: 15000, signal, errorCode: "QUERY_SQLITE_FAILED" },
    );
    const parsed = parseSqliteRows(result.output || "[]", limit);
    return { path: source.relative, ...parsed, truncated: parsed.truncated || result.truncated };
  }

  /** Recent commits of the project's own git history (pure-JS, no binary). */
  async gitLog(
    projectId: string,
    limit = 20,
    signal?: AbortSignal,
  ): Promise<{ entries: import("./git-reads.js").GitLogEntry[]; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    signal?.throwIfAborted();
    const root = await realpath(await this.resolveProject(projectId));
    return gitLogEntries(root, limit, signal);
  }

  /** File content at HEAD (pure-JS, no binary). */
  async gitFileAt(
    projectId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; oid: string; text: string; truncated: boolean; hash: string }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    signal?.throwIfAborted();
    const root = await realpath(await this.resolveProject(projectId));
    return gitFileAtHead(root, path, 32768, signal);
  }

  async list(
    projectId: string,
    limit = 80,
    signal?: AbortSignal,
    globs?: string[],
  ): Promise<{ files: string[]; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const root = await realpath(await this.resolveProject(projectId));
    const result = await this.rg(
      root,
      [
        "--files",
        "--sort", "path",
        "--null",
        "--glob",
        "!**/node_modules/**",
        "--glob",
        "!**/.git/**",
        "--glob",
        "!evidence/**",
        "--glob", "!**/dist/**", "--glob", "!**/.build/**",
        ...(globs ?? []).flatMap(g => ["--glob", g]),
      ],
      64000,
      signal,
    );
    const files: string[] = [];
    const lines = result.output.split("\0");
    for (const file of lines) {
      if (files.length >= limit) break;
      if (!file) continue;
      try {
        files.push((await projectPath(root, file)).relative);
      } catch {}
    }
    return {
      files,
      truncated: result.truncated || lines.filter(Boolean).length > limit,
    };
  }
  async search(
    projectId: string,
    query: string,
    glob?: string,
    limit = 20,
    signal?: AbortSignal,
    historyScope?: string,
  ): Promise<{
    matches: Array<{
      path: string;
      line: number;
      preview: string;
      updatedAt?: string;
    }>;
    truncated: boolean;
  }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const root = await realpath(await this.resolveProject(projectId));
    const args = [
      "--json",
      "--sort",
      "path",
      "--max-count",
      "10",
      "--max-columns",
      "400",
      "--max-filesize",
      "1M",
      "--glob",
      "!**/node_modules/**",
      "--glob",
      "!**/.git/**",
      "--glob",
      ...(historyScope ? ["!**/node_modules/**"] : ["!evidence/**"]),
      "--glob",
      "!**/dist/**",
      "--glob",
      "!**/.build/**",
    ];
    if (
      historyScope &&
      historyScope !== "history" &&
      !/^mux-\d+$/i.test(historyScope)
    )
      throw Error("HISTORY_SCOPE_DENIED");
    // Explicit history queries may search ignored evidence, but never other ignored/private trees.
    if (historyScope)
      args.push(
        "--no-ignore",
        "--glob",
        historyScope === "history"
          ? "evidence/**"
          : `evidence/**/*${historyScope}*/**`,
      );
    if (glob) args.push("--glob", glob);
    args.push("--", query, ".");
    const result = await this.rg(root, args, 100000, signal);
    const matches: Array<{
      path: string;
      line: number;
      preview: string;
      updatedAt?: string;
    }> = [];
    let count = 0;
    for (const line of result.output.split("\n")) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type !== "match" || typeof event.data?.path?.text !== "string")
        continue;
      count++;
      try {
        const source = await projectPath(root, event.data.path.text);
        matches.push({
          path: source.relative,
          updatedAt: new Date(
            (await stat(source.absolute)).mtimeMs,
          ).toISOString(),
          line: event.data.line_number,
          preview: redactSecrets(String(event.data.lines?.text ?? ""))
            .trim()
            .slice(0, 280),
        });
      } catch {}
    }
    const score = (m: { path: string; preview: string }): number =>
      /\bexport\s+const\s+\w+|["']productName["']\s*:/.test(m.preview)
        ? 0
        : /\.(ts|tsx|js|rs|go|py)$/.test(m.path)
          ? 1
          : 2;
    matches.sort(
      (a, b) =>
        score(a) - score(b) || a.path.localeCompare(b.path) || a.line - b.line,
    );
    return {
      matches: matches.slice(0, limit),
      truncated: result.truncated || count > limit,
    };
  }
  /**
   * Bounded project-file read. The requested range is normalized against
   * the real line count before any lines are returned:
   *  - end past EOF with a resulting span <= READ_MAX_LINES clamps to EOF
   *    and executes (e.g. 1..1000 on an 84-line file reads 1..84);
   *  - a requested span > READ_MAX_LINES on a longer file is a typed
   *    READ_RANGE_TOO_LARGE correction carrying the suggested window;
   *  - other invalid ranges are INVALID_READ_RANGE corrections;
   *  - binary/unsupported files keep SKIPPED_UNSUPPORTED_FILE.
   * At most READ_MAX_LINES lines are ever returned.
   */
  async read(
    projectId: string,
    path: string,
    start = 1,
    end = start + 39,
  ): Promise<Source & { text: string; truncated: boolean }> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    // Binary/oversize filtering happens BEFORE any model/tool loop work:
    // one skipped source is non-fatal and never retries.
    const skipped = unsupportedFileReason(path);
    if (skipped) throw new Error(`${SKIPPED_UNSUPPORTED_FILE}: ${path} (${skipped})`);
    const source = await this.readText(projectId, path);
    const lines = source.text.split(/\r?\n/);
    const total = lines.length;
    const meta = {
      requestedStart: start, requestedEnd: end,
      maxLines: READ_MAX_LINES, actualLineCount: total,
    };
    if (
      !Number.isInteger(start) || !Number.isInteger(end) ||
      start < 1 || end < 1 || start > 100000 || end > 100000 || end < start
    )
      throw new CorrectableInputError(INVALID_READ_RANGE, {
        ...meta, suggestedStart: 1, suggestedEnd: Math.min(READ_MAX_LINES, total),
      });
    if (start > total)
      throw new CorrectableInputError(INVALID_READ_RANGE, {
        ...meta, suggestedStart: Math.max(1, total - (READ_MAX_LINES - 1)), suggestedEnd: total,
      });
    const lineEnd = Math.min(end, total);
    if (lineEnd - start + 1 > READ_MAX_LINES)
      throw new CorrectableInputError(READ_RANGE_TOO_LARGE, {
        ...meta, suggestedStart: start, suggestedEnd: Math.min(start + READ_MAX_LINES - 1, total),
      });
    let text = "", actualEnd = start - 1;
    for (const line of lines.slice(start - 1, lineEnd)) {
      const next = `${actualEnd + 1}: ${redactSecrets(line)}\n`;
      if (Buffer.byteLength(text + next) > 12000) break;
      text += next; actualEnd++;
    }
    if (!text) throw new Error("LINE_SIZE_LIMIT");
    return { path: source.path, hash: source.hash, lineStart: start, lineEnd: actualEnd, text, truncated: actualEnd < lineEnd };
  }
  /** Standalone MU-1 coding read. Legacy read()/execute() consumers keep their
   * existing display contract. Never strip apparent numbers from source text. */
  async readCanonical(projectId:string,path:string,start=1,end=start+39):Promise<CanonicalFileRead> {
    const source=await this.readText(projectId,path);
    // Exact decoded text is only promised for valid UTF-8. Refuse lossy decoding
    // and secret-bearing ranges instead of silently modifying canonical text.
    if(createHash('sha256').update(source.text,'utf8').digest('hex')!==source.hash)throw Error('CANONICAL_UTF8_REQUIRED');
    const lines=sourceLines(source.text),total=lines.length;
    const meta={requestedStart:start,requestedEnd:end,maxLines:READ_MAX_LINES,actualLineCount:total};
    const suggestedStart=Number.isInteger(start)&&start>0?Math.min(start,total):1;
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<1||end<start||start>100000||end>100000||start>total)
      throw new CorrectableInputError(INVALID_READ_RANGE,{...meta,suggestedStart,suggestedEnd:Math.min(total,suggestedStart+READ_MAX_LINES-1)});
    const lineEnd=Math.min(end,total);
    if(lineEnd-start+1>READ_MAX_LINES)throw new CorrectableInputError(READ_RANGE_TOO_LARGE,{...meta,suggestedStart:start,suggestedEnd:Math.min(start+READ_MAX_LINES-1,total)});
    let text='',actualEnd=start-1;
    for(const line of lines.slice(start-1,lineEnd)){
      if(Buffer.byteLength(text+line)>CANONICAL_READ_MAX_BYTES)break;
      text+=line;actualEnd++;
    }
    if(actualEnd<start)throw Error('LINE_SIZE_LIMIT');
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text))throw Error('CANONICAL_UNSUPPORTED_CONTROL');
    if(redactSecrets(text)!==text)throw Error('CANONICAL_READ_REDACTION_REQUIRED');
    return {path:source.path,hash:source.hash,lineStart:start,lineEnd:actualEnd,text,truncated:actualEnd<lineEnd,encoding:'utf-8'};
  }
  /** Line count of a supported regular text file; lets bounded evidence repair auto-correct an oversized range once without a model round-trip. */
  async lineCount(projectId: string, path: string): Promise<number> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const skipped = unsupportedFileReason(path);
    if (skipped) throw new Error(`${SKIPPED_UNSUPPORTED_FILE}: ${path} (${skipped})`);
    const source = await this.readText(projectId, path);
    return source.text.split(/\r?\n/).length;
  }
  /** Host-only snapshot for the pinned parser; never exposed as an unbounded provider read. */
  async readText(projectId: string, path: string): Promise<{path:string; hash:string; text:string}> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const skippedText = unsupportedFileReason(path);
    if (skippedText) throw new Error(`${SKIPPED_UNSUPPORTED_FILE}: ${path} (${skippedText})`);
    const root = await this.resolveProject(projectId);
    const source = await projectPath(root, path);
    checkOperationProject(projectId);
    // Reject an already-known unsafe inode before acquiring a content handle.
    // The descriptor and path checks below still fence replacement races.
    const metadata = await lstat(source.absolute);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 1_000_000 || metadata.nlink > 1)
      throw new Error("FILE_SIZE_OR_LINK_LIMIT");
    checkOperationProject(projectId);
    const file = await open(source.absolute, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > 1_000_000 || before.nlink > 1)
        throw new Error("FILE_SIZE_OR_LINK_LIMIT");
      // Re-check canonical authority after opening; never follow a replaced external link.
      const check = await projectPath(root, path);
      const checkStat = await stat(check.absolute);
      if (
        check.absolute !== source.absolute ||
        checkStat.ino !== before.ino ||
        checkStat.dev !== before.dev
      )
        throw new Error("FILE_CHANGED");
      const buffer = Buffer.alloc(before.size + 1);
      let count = 0;
      while (count < buffer.length) {
        const next = await file.read(
          buffer,
          count,
          buffer.length - count,
          count,
        );
        if (!next.bytesRead) break;
        count += next.bytesRead;
      }
      const raw = buffer.subarray(0, count);
      if (raw.length !== before.size) throw new Error("FILE_CHANGED");
      if (raw.includes(0) || raw.length > 1_000_000)
        throw new Error("BINARY_OR_OVERSIZE_FILE");
      const after = await file.stat();
      if (after.mtimeMs !== before.mtimeMs || after.size !== before.size)
        throw new Error("FILE_CHANGED");
      const hash = createHash("sha256").update(raw).digest("hex");
      return { path: source.relative, hash, text: raw.toString("utf8") };
    } finally {
      await file.close();
    }
  }
  async execute(
    projectId: string,
    value: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const { tool, arguments: a } = validateTool(value);
    signal?.throwIfAborted();
    if (['find_symbol','find_import','outline_file'].includes(tool))return this.symbolIndex.execute(projectId,tool,a,signal);
    if (tool === "structural_search" || tool === "code_outline" || tool === "structural_rewrite_preview")
      return this.structural.execute(projectId, tool, a, signal);
    if (tool === "search_repo")
      return this.search(
        projectId,
        String(a.query),
        a.glob as string | undefined,
        intArg(a.limit, 20, 1, 50),
        signal,
      );
    if (tool === "list_project_files")
      return this.list(projectId, intArg(a.limit, 80, 1, 200), signal);
    if (tool === "find_files")
      return this.findFiles(projectId, String(a.pattern), intArg(a.limit, 80, 1, 200), signal);
    if (tool === "query_json")
      return this.queryJson(projectId, String(a.path), String(a.filter), intArg(a.limit, 50, 1, 200), signal);
    if (tool === "query_yaml")
      return this.queryYaml(projectId, String(a.path), String(a.filter), intArg(a.limit, 50, 1, 200), signal);
    if (tool === "query_sqlite")
      return this.querySqlite(projectId, String(a.path), String(a.query), intArg(a.limit, 50, 1, 200), signal);
    if (tool === "git_log")
      return this.gitLog(projectId, intArg(a.limit, 20, 1, 50), signal);
    if (tool === "git_file_at")
      return this.gitFileAt(projectId, String(a.path), signal);
    const start = intArg(a.lineStart, 1, 1, 100000);
    return this.read(
      projectId,
      String(a.path),
      start,
      intArg(a.lineEnd, start + 39, 1, 100000),
    );
  }
}
