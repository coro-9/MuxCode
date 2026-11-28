import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, dirname } from "node:path";
import type { RepoTools } from "./tools.js";
import { intArg, keys, textArg } from "./tools.js";
import { PROJECT_REQUIRED } from "./chat-policy.js";
import { owned } from "./owned-paths.js";
import { redactSecrets } from "./safety.js";
import { rankSources } from "./authority.js";

export const STRUCTURAL_LANGUAGES = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "python",
  "rust",
  "go",
  "java",
  "c",
  "cpp",
  "csharp",
  "json",
  "css",
  "html",
  "ruby",
  "php",
  "swift",
  "kotlin",
] as const;
const extensions: Record<string, string> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".py": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".cs": "csharp",
  ".json": "json",
  ".css": "css",
  ".html": "html",
  ".rb": "ruby",
  ".php": "php",
  ".swift": "swift",
  ".kt": "kotlin",
};
export function validateStructural(
  tool: string,
  a: Record<string, unknown>,
): void {
  keys(
    a,
    tool === "code_outline"
      ? ["path", "globs", "view", "maxResults"]
      : tool === "structural_rewrite_preview"
        ? ["path", "language", "pattern", "replacement", "maxResults"]
        : ["language", "pattern", "globs", "maxResults"],
  );
  if (tool !== "code_outline") textArg(a.pattern, 1000);
  if (
    a.language !== undefined &&
    !STRUCTURAL_LANGUAGES.includes(a.language as any)
  )
    throw Error("UNSUPPORTED_LANGUAGE");
  if (a.path !== undefined) textArg(a.path, 512);
  if (tool === "structural_rewrite_preview") {
    textArg(a.path, 512);
    textArg(a.replacement, 1000);
  }
  if (a.globs !== undefined) {
    if (!Array.isArray(a.globs) || a.globs.length > 8)
      throw Error("INVALID_GLOBS");
    for (const g of a.globs)
      if (/\.\.|^[!\\/]|[:\x00-\x1f]/.test(textArg(g, 128)))
        throw Error("GLOB_PATH_DENIED");
  }
  if (
    a.view !== undefined &&
    !["names", "signatures", "digest"].includes(String(a.view))
  )
    throw Error("INVALID_OUTLINE_VIEW");
  intArg(a.maxResults, 20, 1, 80);
}
export interface CodeRange {
  start: { line: number; column: number };
  end: { line: number; column: number };
  byteOffset: { start: number; end: number };
}
export interface CodeSymbol {
  name: string;
  symbolType: string;
  signature?: string;
  range: CodeRange;
  members?: CodeSymbol[];
  isImport?: boolean;
  isExported?: boolean;
}
export interface StructuralResult {
  engine: "ast-grep";
  version: "0.45.3";
  truncated: boolean;
  inputBytes: number;
  durationMs: number;
  files: Array<{
    path: string;
    language: string;
    hash: string;
    symbols: CodeSymbol[];
  }>;
  matches: Array<{
    path: string;
    language: string;
    hash: string;
    range: CodeRange;
    text: string;
    replacement?: string;
  }>;
}
function range(value: any, bytes: number): CodeRange {
  const start = value?.start,
    end = value?.end,
    offsets = value?.byteOffset;
  if (
    ![
      start?.line,
      start?.column,
      end?.line,
      end?.column,
      offsets?.start,
      offsets?.end,
    ].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    offsets.end > bytes ||
    offsets.start > offsets.end
  )
    throw Error("AST_RANGE_INVALID");
  // Host API uses one-based lines and columns, upstream byte offsets stay zero-based/exclusive.
  return {
    start: { line: start.line + 1, column: start.column + 1 },
    end: { line: end.line + 1, column: end.column + 1 },
    byteOffset: offsets,
  };
}
function clip(s: unknown, n: number): string {
  return redactSecrets(String(s ?? "")).slice(0, n);
}
export class StructuralTools {
  constructor(readonly tools: RepoTools) {}
  private async parse(
    args: string[],
    source: string,
    cap: number,
    signal: AbortSignal,
  ): Promise<{ rows: any[]; truncated: boolean }> {
    signal.throwIfAborted();
    const exe = await this.tools.artifacts.executable("ast-grep");
    const config = await owned(
      this.tools.artifacts.root,
      "tools/ast-grep-config/sgconfig.yml",
    );
    // Explicit trusted config prevents project sgconfig.yml from loading native custom grammars.
    await mkdir(dirname(config), { recursive: true });
    const configText = "ruleDirs: []\n";
    if ((await readFile(config, "utf8").catch(() => "")) !== configText)
      await writeFile(config, configText);
    return new Promise((resolve, reject) => {
      const child = spawn(
        exe,
        [
          ...args,
          "--config",
          config,
          "--stdin",
          "--json=stream",
          "--threads",
          "1",
          "--color",
          "never",
        ],
        {
          cwd: dirname(config),
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: { SystemRoot: process.env.SystemRoot },
          signal,
        },
      );
      const chunks: Buffer[] = [];
      let bytes = 0,
        truncated = false;
      child.stdin.on("error", () => {});
      child.stdout.on("data", (chunk: Buffer) => {
        const take = Math.min(chunk.length, Math.max(0, cap - bytes));
        chunks.push(chunk.subarray(0, take));
        bytes += take;
        if (take < chunk.length) {
          truncated = true;
          child.kill();
        }
      });
      child.stderr.on("data", () => {}); // Never forward host paths or configuration diagnostics to a model.
      child.once("error", reject);
      child.once("close", (code) => {
        if (signal.aborted) return reject(Error("STRUCTURAL_CANCELLED"));
        if (!truncated && code !== 0 && code !== 1)
          return reject(Error("STRUCTURAL_PARSE_FAILED"));
        const rows: any[] = [];
        for (const line of Buffer.concat(chunks).toString("utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            rows.push(JSON.parse(line));
          } catch {
            if (!truncated) return reject(Error("STRUCTURAL_JSON_INVALID"));
          }
        }
        resolve({ rows, truncated });
      });
      child.stdin.end(source);
    });
  }
  async execute(
    projectId: string,
    tool: string,
    a: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<StructuralResult> {
    validateStructural(tool, a);
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    const started = performance.now(),
      controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 10000);
    if (signal?.aborted) abort();
    try {
      // Inventory is ignore-aware. An optional glob can only narrow this intersection,
      // never re-include ignored files (rg positive globs otherwise override ignores).
      const inventory = await this.tools.list(
        projectId,
        2000,
        controller.signal,
      );
      let paths = inventory.files;
      if (a.globs) {
        const filtered = await this.tools.list(
          projectId,
          2000,
          controller.signal,
          a.globs as string[],
        );
        const allowed = new Set(filtered.files);
        paths = paths.filter((p) => allowed.has(p));
      }
      if (a.path) {
        await this.tools.readText(projectId, String(a.path));
        paths = paths.filter((p) => p === String(a.path).replace(/\\/g, "/"));
        if (!paths.length)
          throw Error("STRUCTURAL_PATH_IGNORED_OR_OUTSIDE_SCOPE");
      }
      paths = paths.filter(
        (p) =>
          extensions[extname(p)] &&
          (!a.language || extensions[extname(p)] === a.language),
      );
      paths = rankSources(
        "current code structure",
        paths.map((path) => ({ path, line: 1, preview: "" })),
      ).map((p) => p.path);
      const max = intArg(a.maxResults, 20, 1, 80),
        result: StructuralResult = {
          engine: "ast-grep",
          version: "0.45.3",
          truncated: inventory.truncated || paths.length > 80,
          inputBytes: 0,
          durationMs: 0,
          files: [],
          matches: [],
        };
      for (const path of paths.slice(0, 80)) {
        controller.signal.throwIfAborted();
        let source;
        try {
          source = await this.tools.readText(projectId, path);
        } catch (error) {
          if (a.path) throw error;
          result.truncated = true;
          continue;
        }
        const bytes = Buffer.byteLength(source.text);
        if (result.inputBytes + bytes > 2_000_000) {
          result.truncated = true;
          break;
        }
        result.inputBytes += bytes;
        const view = String(a.view ?? "digest");
        if(tool==='code_outline' && view==='digest') {
          const cached=await this.tools.symbolIndex.get(projectId,source.path,source.hash);
          if(cached){
            const remaining=max-result.files.reduce((n,f)=>n+f.symbols.length,0);
            result.files.push({path:source.path,hash:source.hash,language:cached.language,symbols:cached.symbols.slice(0,remaining)});
            result.truncated ||=cached.truncated||cached.symbols.length>remaining;
            if(result.files.reduce((n,f)=>n+f.symbols.length,0)>=max){result.truncated ||= paths.indexOf(path)<paths.length-1;break;}
            continue;
          }
        }
        const args =
          tool === "code_outline"
            ? [
                "outline",
                "--items",
                "all",
                "--view",
                view === "digest" ? "expanded" : view,
              ]
            : [
                "run",
                "--pattern",
                String(a.pattern),
                ...(tool === "structural_rewrite_preview"
                  ? ["--rewrite", String(a.replacement)]
                  : []),
              ];
        const parsed = await this.parse(
          [...args, "--lang", String(a.language ?? extensions[extname(path)])],
          source.text,
          64000,
          controller.signal,
        );
        result.truncated ||= parsed.truncated;
        const symbol = (s: any, depth = 0): CodeSymbol => ({
          name: clip(s.name, 160),
          symbolType: clip(s.symbolType, 40),
          ...(view !== "names" ? { signature: clip(s.signature, 500) } : {}),
          range: range(s.range, bytes),
          isImport: s.isImport === true,
          isExported: s.isExported === true,
          ...(depth === 0 && view === "digest" && Array.isArray(s.members)
            ? { members: s.members.slice(0, 24).map((m: any) => symbol(m, 1)) }
            : {}),
        });
        for (const row of parsed.rows) {
          if (tool === "code_outline") {
            if (!Array.isArray(row.items))
              throw Error("OUTLINE_SCHEMA_INVALID");
            if(view==='digest') {
              const symbols=row.items.slice(0,80).map((s:any)=>symbol(s));
              await this.tools.symbolIndex.put(projectId,{path:source.path,fileHash:source.hash,language:clip(row.language,40),symbols,imports:symbols.filter((s:CodeSymbol)=>s.isImport),updatedAt:new Date().toISOString(),parserVersion:'0.45.3',truncated:parsed.truncated||row.items.length>80||row.items.some((s:any)=>(s.members?.length??0)>24)}).catch(()=>{});
            }
            const remaining =
              max - result.files.reduce((n, f) => n + f.symbols.length, 0);
            if (
              row.items.length > remaining ||
              row.items.some((s: any) => (s.members?.length ?? 0) > 24)
            )
              result.truncated = true;
            result.files.push({
              path: source.path,
              hash: source.hash,
              language: clip(row.language, 40),
              symbols: row.items.slice(0, remaining).map((s: any) => symbol(s)),
            });
          } else {
            if (result.matches.length >= max) {
              result.truncated = true;
              break;
            }
            if (typeof row.text !== "string")
              throw Error("STRUCTURAL_SCHEMA_INVALID");
            result.matches.push({
              path: source.path,
              hash: source.hash,
              language: clip(row.language, 40),
              range: range(row.range, bytes),
              text: clip(row.text, 1600),
              ...(typeof row.replacement === "string"
                ? { replacement: clip(row.replacement, 1600) }
                : {}),
            });
            result.truncated ||=
              row.text.length > 1600 || (row.replacement?.length ?? 0) > 1600;
          }
        }
        if (
          Buffer.byteLength(JSON.stringify(result)) > 48000 ||
          (tool === "code_outline"
            ? result.files.reduce((n, f) => n + f.symbols.length, 0)
            : result.matches.length) >= max
        ) {
          result.truncated ||= path !== paths.at(-1);
          break;
        }
      }
      while (Buffer.byteLength(JSON.stringify(result)) > 48000) {
        result.truncated = true;
        if (result.matches.length) result.matches.pop();
        else result.files.pop();
      }
      result.durationMs = performance.now() - started;
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
}
