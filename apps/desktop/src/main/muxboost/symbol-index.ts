import { realpath } from "node:fs/promises";
import type { CodeSymbol } from "./structural-tools.js";
import type { RepoTools } from "./tools.js";
import { atomicJson, readJson, shaText } from "./owned-paths.js";
import { rankSources } from "./authority.js";
import { intArg, keys, textArg } from "./tools.js";
import { PROJECT_REQUIRED } from "./chat-policy.js";

export interface SymbolIndexEntry {
  path: string;
  fileHash: string;
  language: string;
  symbols: CodeSymbol[];
  imports: CodeSymbol[];
  updatedAt: string;
  parserVersion: "0.45.3";
  truncated: boolean;
}
export function validateIndexTool(
  tool: string,
  a: Record<string, unknown>,
): void {
  keys(
    a,
    tool === "outline_file"
      ? ["path", "maxResults"]
      : ["query", "path", "maxResults"],
  );
  if (tool === "outline_file" || a.path !== undefined) textArg(a.path, 512);
  if (tool !== "outline_file") textArg(a.query, 128);
  intArg(a.maxResults, 20, 1, 80);
}
/** Lazy per-file cache in the existing owned store. Nothing runs at startup. */
export class SymbolIndex {
  private hot = new Map<string, SymbolIndexEntry>();
  private writes = Promise.resolve();
  hits = 0;
  misses = 0;
  constructor(readonly tools: RepoTools) {}
  async key(projectId: string, path: string): Promise<string> {
    const root = await realpath(await this.tools.resolveProject(projectId));
    return `cache/symbols/${shaText(projectId + "\0" + root.toLowerCase())}/${shaText(path)}.json`;
  }
  private valid(v: any, path: string, hash: string): v is SymbolIndexEntry {
    const symbol = (s: any, depth = 0): boolean =>
      !!s &&
      typeof s.name === "string" &&
      s.name.length <= 160 &&
      typeof s.symbolType === "string" &&
      (s.signature === undefined ||
        (typeof s.signature === "string" && s.signature.length <= 500)) &&
      [
        s.range?.start?.line,
        s.range?.start?.column,
        s.range?.end?.line,
        s.range?.end?.column,
      ].every((n) => Number.isSafeInteger(n) && n >= 1) &&
      [s.range?.byteOffset?.start, s.range?.byteOffset?.end].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) &&
      s.range.end.line >= s.range.start.line &&
      (!s.members ||
        (depth === 0 &&
          Array.isArray(s.members) &&
          s.members.length <= 24 &&
          s.members.every((m: any) => symbol(m, 1))));
    return (
      !!v &&
      v.path === path &&
      v.fileHash === hash &&
      /^[a-f0-9]{64}$/.test(hash) &&
      v.parserVersion === "0.45.3" &&
      typeof v.language === "string" &&
      typeof v.updatedAt === "string" &&
      Number.isFinite(Date.parse(v.updatedAt)) &&
      typeof v.truncated === "boolean" &&
      Array.isArray(v.symbols) &&
      v.symbols.length <= 80 &&
      v.symbols.every((s: any) => symbol(s)) &&
      Array.isArray(v.imports) &&
      v.imports.length <= 80 &&
      v.imports.every((s: any) => symbol(s) && s.isImport === true)
    );
  }
  async get(
    projectId: string,
    path: string,
    hash: string,
  ): Promise<SymbolIndexEntry | null> {
    const key = await this.key(projectId, path);
    const v =
      this.hot.get(key) ??
      (await readJson(this.tools.artifacts.root, key, 100000).catch(
        () => null,
      ));
    if (!this.valid(v, path, hash)) {
      this.hot.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    this.remember(key, v);
    return structuredClone(v);
  }
  private remember(key: string, v: SymbolIndexEntry) {
    this.hot.delete(key);
    this.hot.set(key, v);
    if (this.hot.size > 128) this.hot.delete(this.hot.keys().next().value!);
  }
  async put(projectId: string, entry: SymbolIndexEntry): Promise<void> {
    const key = await this.key(projectId, entry.path);
    if (!this.valid(entry, entry.path, entry.fileHash))
      throw Error("SYMBOL_CACHE_SCHEMA");
    this.remember(key, structuredClone(entry));
    this.writes = this.writes
      .catch(() => {})
      .then(() => atomicJson(this.tools.artifacts.root, key, entry));
    await this.writes;
  }
  clear(): void {
    this.hot.clear();
  }
  async execute(
    projectId: string,
    tool: string,
    a: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    validateIndexTool(tool, a);
    if (!projectId) throw new Error(PROJECT_REQUIRED);
    signal?.throwIfAborted();
    if (tool === "outline_file")
      return this.tools.structural.execute(
        projectId,
        "code_outline",
        { path: a.path, view: "digest", maxResults: a.maxResults ?? 80 },
        signal,
      );
    const query = String(a.query),
      found = await this.tools.search(
        projectId,
        query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        undefined,
        50,
        signal,
      );
    const paths = a.path
      ? [String(a.path)]
      : [
          ...new Set(rankSources(query, found.matches).map((c) => c.path)),
        ].slice(0, 8);
    const matches: Array<{ path: string; hash: string; symbol: CodeSymbol }> =
      [];
    let truncated =
      found.truncated ||
      new Set(found.matches.map((c) => c.path)).size > paths.length;
    const started = performance.now();
    for (const path of paths) {
      signal?.throwIfAborted();
      if (performance.now() - started > 8000) {
        truncated = true;
        break;
      }
      try {
        const result = await this.tools.structural.execute(
          projectId,
          "code_outline",
          { path, view: "digest", maxResults: 80 },
          signal,
        );
        truncated ||= result.truncated;
        const collect = (s: CodeSymbol, hash: string) => {
          if (
            tool === "find_import"
              ? s.isImport === true &&
                (s.name + " " + s.signature).includes(query)
              : !s.isImport && s.name === query
          )
            matches.push({ path, hash, symbol: s });
          for (const m of s.members ?? []) collect(m, hash);
        };
        for (const f of result.files)
          for (const s of f.symbols) collect(s, f.hash);
      } catch {
        signal?.throwIfAborted();
        truncated = true;
      }
    }
    const max = intArg(a.maxResults, 20, 1, 80);
    return {
      matches: matches.slice(0, max),
      truncated: truncated || matches.length > max,
      durationMs: performance.now() - started,
      engine: "ast-grep",
      parserVersion: "0.45.3",
    };
  }
}
