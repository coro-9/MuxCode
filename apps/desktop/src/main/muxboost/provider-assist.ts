import { freemem } from "node:os";
import type { Preferences } from "../../muxboost/contracts.js";
import type {
  AssistMetrics,
  TurnAssistRequest,
  LocalContextSupplement,
  SupplementSource,
} from "../../muxboost/pass2-contracts.js";
import { SUPPLEMENT_LIMITS } from "../../muxboost/pass2-contracts.js";
import { RepoTools } from "./tools.js";
import type { LocalRuntime } from "./runtime.js";
import { LocalMemory, SummaryCache } from "./memory.js";
import { rankSources, historicalScope } from "./authority.js";
import { modelSelection } from "./quality.js";
import { MuxBoostRouter, ROUTER_THRESHOLDS } from "./router.js";
import { buildSupplement } from "./supplement.js";
import { redactSecrets } from "./safety.js";
import { structureCandidates } from "./structure-candidates.js";
export function taskTerms(task: string): string[] {
  return [
    ...new Set(
      (task.match(/[A-Za-z_][A-Za-z_0-9]{2,}/g) ?? []).filter(
        (w) =>
          !/^(the|and|for|how|what|where|when|which|find|please|does|with|that|this|from|current|code|source|file|files|owner|explain|keep|unchanged)$/i.test(
            w,
          ),
      ),
    ),
  ].slice(0, 8);
}
export class ProviderAssist {
  constructor(
    readonly root: string,
    readonly runtime: LocalRuntime,
    readonly tools: RepoTools,
    readonly memory: LocalMemory,
  ) {}
  async prepare(
    request: TurnAssistRequest,
    prefs: Preferences,
    available: { eco: boolean; high: boolean },
    signal: AbortSignal,
    metrics: AssistMetrics,
    deterministicPreview = false,
  ): Promise<LocalContextSupplement> {
    if (redactSecrets(request.taskOriginal) !== request.taskOriginal)
      throw Error("SECRET_TASK_DENIED");
    const mode = prefs.assist?.mode ?? "balanced",
      terms = taskTerms(request.taskOriginal),
      scope = historicalScope(request.taskOriginal);
    signal.throwIfAborted();
    const generic = /^(hello|hi|thanks|thank you|say hello)[.! ]*$/i.test(
      request.taskOriginal,
    );
    if (generic) {
      metrics.routeReasons.push("no-project-context-needed");
      return buildSupplement({
        taskOriginal: request.taskOriginal,
        mode,
        engineUsed: "deterministic",
        sources: [],
        memory: [],
      });
    }
    const inventoryOnly = /^list (?:the )?(?:project )?files[.! ]*$/i.test(
      request.taskOriginal,
    );
    const simpleQuery = request.taskOriginal.match(
      /^(?:search(?: repo)?|ripgrep|rg)\s+(?:"([^"]{1,128})"|'([^']{1,128})'|([A-Za-z_]\w{0,127}))\s*$/i,
    );
    const queryText = simpleQuery?.slice(1).find(Boolean);
    const inventory = await this.tools.list(request.projectId, 200, signal);
    const exact =
      request.taskOriginal.match(
        /(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:tsx?|jsx?|py|rs|go|md|json|css)\b/g,
      ) ?? [];
    const exactFiles = inventory.files.filter((p) =>
      exact.some((x) => p === x || p.endsWith("/" + x)),
    );
    const search =
      inventoryOnly || (exact.length === 1 && exactFiles.length === 1)
        ? { matches: [], truncated: false }
        : terms.length || queryText
          ? await this.tools.search(
              request.projectId,
              (queryText ? [queryText] : terms)
                .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                .join("|"),
              undefined,
              50,
              signal,
              scope,
            )
          : { matches: [], truncated: false };
    const structure= !inventoryOnly && !queryText && !scope
      ? await structureCandidates(this.tools,request.projectId,request.taskOriginal,search.matches,signal)
      : {candidates:[],exact:[],truncated:false};
    const candidates = rankSources(request.taskOriginal, [
      ...structure.candidates,
      ...(inventoryOnly
        ? inventory.files.map((path) => ({
            path,
            line: 1,
            preview: "Project file inventory",
          }))
        : []),
      ...exactFiles.map((path) => ({
        path,
        line: 1,
        preview: "Exact requested file",
      })),
      ...search.matches,
    ]);
    const unique = candidates
      .filter((c, i) => candidates.findIndex((x) => x.path === c.path) === i)
      .slice(0, ROUTER_THRESHOLDS.maxCandidates);
    if(structure.exact.length===1) {
      const exactCandidate=rankSources(request.taskOriginal,structure.exact)[0];
      const index=unique.findIndex(c=>c.path===exactCandidate.path);
      if(index>=0)unique[index]=exactCandidate;
      else {unique.unshift(exactCandidate);unique.splice(ROUTER_THRESHOLDS.maxCandidates);}
    }
    metrics.rawCandidateBytes = Buffer.byteLength(JSON.stringify(unique));
    const exactStructure=structure.exact.length===1;
    const isExact = exact.length === 1 && exactFiles.length === 1;
    const simpleSearch = !!queryText && search.matches.length > 0;
    const kind = inventoryOnly
      ? "inventory"
      : isExact || simpleSearch || exactStructure
        ? "exact"
        : "ranking";
    if (!unique.length) throw Error("NO_RELEVANT_SOURCES");
    // Pass 1 resident measurements: ~1.02/2.64 GB; allow bounded headroom before loading.
    const routeInput = {
      kind,
      inputBytes: metrics.rawCandidateBytes,
      candidateCount: unique.length,
      toolComplexity: /cross.file|multi.file|architecture|plan.*command/i.test(
        request.taskOriginal,
      )
        ? 2
        : 1,
      mode,
      available,
      busy: false,
      lowMemory: false,
      resident: this.runtime.model,
      quality: { exactHit: isExact || simpleSearch || exactStructure },
    } as const;
    const router = new MuxBoostRouter();
    let decision = router.route(routeInput);
    if(deterministicPreview)decision={engine:'deterministic',reasons:['manual-preview-current-source-ranking'],escalated:false};
    if (decision.engine !== "deterministic") {
      const residentBytes =
        this.runtime.model === "high"
          ? 2.64e9
          : this.runtime.model === "eco"
            ? 1.02e9
            : 0;
      const requiredBytes =
        (decision.engine === "high" ? 3072 : 1152) * 1024 * 1024;
      if (freemem() < Math.max(0, requiredBytes - residentBytes))
        decision = router.route({ ...routeInput, lowMemory: true });
    }
    let indices: number[] =
      inventoryOnly || simpleSearch
        ? unique.slice(0, SUPPLEMENT_LIMITS[mode].sources).map((_, i) => i)
        : exactStructure
          ? [unique.findIndex(c=>c.path===structure.exact[0].path)]
        : isExact
          ? [unique.findIndex((c) => c.path === exactFiles[0])]
          : [];
    if(deterministicPreview && !indices.length)indices=unique.slice(0,2).map((_,i)=>i);
    if (decision.fallback) {
      metrics.routeReasons.push(...decision.reasons);
      throw Error("ROUTER_FALLBACK");
    }
    if (decision.engine !== "deterministic") {
      const select = async () => {
        const engine = decision.engine as "eco" | "high";
        // Failed/loading inference has no confirmed completed engine result.
        metrics.engineUsed = null;
        metrics.deterministicOnly = false;
        metrics.escalatedToHigh = decision.escalated;
        metrics.routeReasons.push(...decision.reasons);
        const selected = await modelSelection(
          this.runtime,
          engine,
          prefs[engine].gpu,
          {
            task: request.taskOriginal.slice(0, 1200),
            candidates: unique,
            maxSources:
              engine === "eco"
                ? 1
                : Math.min(2, unique.length, SUPPLEMENT_LIMITS[mode].sources),
          },
          signal,
        );
        metrics.engineUsed = engine;
        return selected;
      };
      try {
        indices = await select();
      } catch (first) {
        signal.throwIfAborted();
        if (
          !String(first).includes("SCHEMA") &&
          !String(first).includes("JSON")
        )
          throw first;
        try {
          indices = await select();
        } catch (second) {
          signal.throwIfAborted();
          if (
            !String(second).includes("SCHEMA") &&
            !String(second).includes("JSON")
          )
            throw second;
          decision = router.route({
            ...routeInput,
            quality: { schemaFailures: 2 },
            prior: { engine: decision.engine, escalations: 0 },
          });
          if (decision.fallback || decision.engine !== "high") throw second;
          indices = await select();
        }
      }
      // Measurable ambiguity: a selection must share a task term, and never promote old evidence as current.
      const requiredSymbols = terms.filter(
        (term) =>
          /[a-z][A-Z]|[A-Z]_[A-Z]/.test(term) &&
          unique.some((c) => (c.path + " " + c.preview).includes(term)),
      );
      const selectionInvalid = () =>
        indices.some(
          (i) =>
            !terms.some((w) =>
              (unique[i].path + " " + unique[i].preview)
                .toLowerCase()
                .includes(w.toLowerCase()),
            ) ||
            (!scope && unique[i].authority === "historical"),
        ) ||
        requiredSymbols.some(
          (symbol) =>
            !indices.some((i) =>
              (unique[i].path + " " + unique[i].preview).includes(symbol),
            ),
        );
      const invalid = selectionInvalid();
      if (invalid) {
        if (decision.engine !== "eco") throw Error("UNRESOLVED_AMBIGUITY");
        decision = router.route({
          ...routeInput,
          quality: { ambiguity: true },
          prior: { engine: "eco", escalations: 0 },
        });
        if (decision.fallback || decision.engine !== "high")
          throw Error("UNRESOLVED_AMBIGUITY");
        indices = await select();
        if (selectionInvalid()) throw Error("UNRESOLVED_AMBIGUITY");
      }
    } else metrics.routeReasons.push(...decision.reasons);
    const sources: SupplementSource[] = [],
      cache = new SummaryCache(
        this.root,
        metrics.engineUsed === "high" ? "high" : "eco",
      );
    for (const index of indices) {
      signal.throwIfAborted();
      const c = unique[index];
      const source = await this.tools.read(
        request.projectId,
        c.path,
        Math.max(1, c.line - 2),
        c.line + 14,
      );
      const cached = await cache.get(request.projectId, source);
      if (cached) metrics.cacheHits++;
      else metrics.cacheMisses++;
      // Exact current range is always read. No extra model call or runtime switch for cache misses.
      sources.push({
        ...source,
        authority: c.authority,
        cachedSummary: cached?.summary,
      });
    }
    const memory = await this.memory.snapshot(
      request.projectId,
      request.conversationId,
    );
    if (this.memory.error) throw Error("MEMORY_UNAVAILABLE");
    const validMemory = [];
    for (const item of memory) {
      let valid = true;
      for (const s of item.sources)
        if ("path" in s) {
          try {
          const current = await this.tools.read(
            request.projectId,
            s.path,
            s.lineStart,
            s.lineEnd,
          );
          if (current.hash !== s.hash) valid = false;
          } catch { valid=false; }
        }
      if (valid) validMemory.push(item);
    }
    signal.throwIfAborted();
    if (metrics.engineUsed === null) throw Error("NO_COMPLETED_LOCAL_RESULT");
    const supplement = buildSupplement({
      taskOriginal: request.taskOriginal,
      mode,
      engineUsed: metrics.engineUsed,
      sources,
      memory: validMemory,
    });
    if (
      search.truncated || structure.truncated ||
      (!isExact && inventory.truncated) ||
      (inventoryOnly && inventory.files.length > indices.length) ||
      sources.some((s) => (s as any).truncated)
    )
      supplement.truncated = true;
    return supplement;
  }
}
