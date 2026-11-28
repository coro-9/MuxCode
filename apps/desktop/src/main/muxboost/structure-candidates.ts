import type { RepoTools } from "./tools.js";
import { SKIPPED_UNSUPPORTED_FILE, unsupportedFileReason } from "./chat-policy.js";
import { rankSources, historicalScope, type Candidate } from "./authority.js";
import type { Source } from "../../muxboost/contracts.js";
import type { CodeSymbol } from "./structural-tools.js";
export function requestedSymbols(task: string): string[] {
  const words = task.match(/[A-Za-z_$][A-Za-z_0-9$]*/g) ?? [];
  const explicit = words.filter(
    (w, i) =>
      /[a-z][A-Z]|[A-Z]_[A-Z]/.test(w) ||
      /^(function|class|method|symbol)$/i.test(words[i - 1] ?? ""),
  );
  return [...new Set(explicit)]
    .filter(
      (w) =>
        !/^(by|in|from|and|or|that|named|called|usage|definition|owner)$/i.test(
          w,
        ),
    )
    .slice(0, 3);
}
export interface StructureCandidates {
  candidates: Candidate[];
  exact: Candidate[];
  truncated: boolean;
}
/** Existing authority + small AST candidate set. Never asks a model to discover arbitrary paths. */
export async function structureCandidates(
  tools: RepoTools,
  projectId: string,
  task: string,
  candidates: Candidate[],
  signal?: AbortSignal,
): Promise<StructureCandidates> {
  const empty = { candidates: [], exact: [], truncated: false };
  if (
    historicalScope(task) ||
    !tools.artifacts ||
    !(await tools.artifacts.verify("ast-grep"))
  )
    return empty;
  const symbols = requestedSymbols(task),
    terms = (task.toLowerCase().match(/[a-z_][a-z_0-9]{2,}/g) ?? []).filter(
      (w) =>
        !/^(find|the|for|where|what|current|source|owner|code|function|class|method|symbol)$/.test(
          w,
        ),
    );
  const ranked = rankSources(task, candidates).filter(
    (c) => c.authority !== "historical",
  );
  const paths = [...new Set(ranked.map((c) => c.path))].slice(0, 4),
    all: Candidate[] = [],
    exact: Candidate[] = [];
  let truncated = false;
  // Resolve named symbols/imports against exact ripgrep candidates before broad query-word matches.
  const importQuery=/\bimport\b/i.test(task)?task.match(/["'`]([^"'`]+)["'`]/)?.[1]:undefined;
  for(const query of importQuery?[importQuery]:symbols) {
    if(/\busages?\b|\bcall sites?\b/i.test(task))break;
    try {
      const indexed=await tools.symbolIndex.execute(projectId,importQuery?'find_import':'find_symbol',{query,maxResults:12},signal) as {matches:Array<{path:string;hash:string;symbol:CodeSymbol}>;truncated:boolean};
      truncated ||=indexed.truncated;
      for(const m of indexed.matches)exact.push({path:m.path,line:m.symbol.range.start.line,preview:`${m.symbol.symbolType} ${m.symbol.name}: ${m.symbol.signature??''}`,hash:m.hash});
    } catch {signal?.throwIfAborted();truncated=true;}
  }
  if(exact.length) return {candidates:rankSources(task,exact),exact,truncated};
  for (const path of paths) {
    signal?.throwIfAborted();
    try {
      const outline = await tools.structural.execute(
        projectId,
        "code_outline",
        { path, view: "digest", maxResults: 80 },
        signal,
      );
      truncated ||= outline.truncated;
      const collect = (symbol: CodeSymbol, hash: string) => {
        const c = {
          path,
          line: symbol.range.start.line,
          preview: `${symbol.symbolType} ${symbol.name}: ${symbol.signature ?? symbol.name}`,
          hash,
        };
        if (!symbol.isImport && symbols.includes(symbol.name)) {
          exact.push(c);
          all.push(c);
        } else if (
          !symbol.isImport &&
          terms.some((w) =>
            (symbol.name + " " + (symbol.signature ?? ""))
              .toLowerCase()
              .includes(w),
          )
        )
          all.push(c);
        for (const member of symbol.members ?? []) collect(member, hash);
      };
      for (const file of outline.files)
        for (const symbol of file.symbols) collect(symbol, file.hash);
      // Nested function definitions aren't top-level outline items. Use ast-grep's existing parser.
      if (!exact.some((c) => c.path === path) && /\.(tsx?|jsx?)$/.test(path))
        for (const name of symbols) {
          if (!ranked.some((c) => c.path === path && c.preview.includes(name)))
            continue;
          for (const pattern of [
            `function ${name}($$$ARGS) { $$$BODY }`,
            `function ${name}($$$ARGS): $RET { $$$BODY }`,
          ]) {
            const result = await tools.structural.execute(
              projectId,
              "structural_search",
              { pattern, globs: [path], maxResults: 4 },
              signal,
            );
            for (const match of result.matches) {
              const c = {
                path: match.path,
                line: match.range.start.line,
                preview: match.text.split(/\r?\n/)[0].slice(0, 500),
                hash: match.hash,
              };
              all.push(c);
              exact.push(c);
            }
            if (result.matches.length) break;
          }
        }
    } catch {
      signal?.throwIfAborted();
      truncated = true;
    }
  }
  const unique = (items: Candidate[]) =>
    items.filter(
      (c, i) =>
        items.findIndex((x) => x.path === c.path && x.line === c.line) === i,
    );
  // Broad outline tokens must not displace an existing grounded range merely by
  // mentioning more task words. Promote exact named declarations; otherwise enrich
  // only the same source location already found by the accepted authority policy.
  return {
    candidates: rankSources(
      task,
      unique([
        ...exact,
        ...all.filter((c) =>
          ranked.some((r) => r.path === c.path && r.line === c.line),
        ),
      ]),
    ).slice(0, 12),
    exact: unique(exact),
    truncated,
  };
}
export async function exactStructureEvidence(
  tools: RepoTools,
  projectId: string,
  task: string,
  signal?: AbortSignal,
): Promise<{ sources: Source[]; evidence: string } | null> {
  const symbols = requestedSymbols(task);
  if (!symbols.length) return null;
  const found = await tools.search(
    projectId,
    symbols.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    undefined,
    30,
    signal,
  );
  const structured = await structureCandidates(
    tools,
    projectId,
    task,
    found.matches,
    signal,
  );
  if (!structured.exact.length || structured.exact.length > 2) return null;
  const sources: Source[] = [],
    excerpts = [],
    skipped: Array<{ path: string; reason: string }> = [];
  for (const c of structured.exact) {
    // Binary/oversize candidates are filtered before reading: one skipped
    // source never ends the run and is reported with a typed reason.
    const skipReason = unsupportedFileReason(c.path);
    if (skipReason) {
      skipped.push({ path: c.path, reason: skipReason });
      continue;
    }
    try {
      const s = await tools.read(projectId, c.path, c.line, c.line + 15);
      sources.push({
        path: s.path,
        lineStart: s.lineStart,
        lineEnd: s.lineEnd,
        hash: s.hash,
      });
      excerpts.push(s);
    } catch (error) {
      signal?.throwIfAborted();
      const detail = error instanceof Error ? error.message : 'LOCAL_TOOL_FAILED';
      if (!detail.includes(SKIPPED_UNSUPPORTED_FILE)) throw error;
      skipped.push({ path: c.path, reason: detail });
    }
  }
  return {
    sources,
    evidence: JSON.stringify({
      sources: excerpts,
      ...(skipped.length ? { skippedUnsupported: skipped } : {}),
      scope:
        "Bounded structural matches. Additional definitions may exist outside this scope.",
    }),
  };
}
