import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  assetRoot,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import {
  RepoTools,
  validateTool,
} from "../../apps/desktop/src/main/muxboost/tools.js";
import {
  structureCandidates,
  exactStructureEvidence,
} from "../../apps/desktop/src/main/muxboost/structure-candidates.js";
import { qualityFixtures } from "./quality-fixtures.js";
import {
  deterministicSelection,
  modelSelection,
} from "../../apps/desktop/src/main/muxboost/quality.js";
import { rankSources } from "../../apps/desktop/src/main/muxboost/authority.js";
import { buildSupplement } from "../../apps/desktop/src/main/muxboost/supplement.js";
import { DelegatedWorker } from "../../apps/desktop/src/main/muxboost/worker.js";
import { providerTask } from "../../apps/desktop/src/main/muxboost/provider-tools.js";
import {
  reviewHighDraft,
  parseEcoReview,
  ECO_REVIEW_SCHEMA,
} from "../../apps/desktop/src/main/muxboost/reviewer.js";
import { parseMiniCpmCandidate } from "./minicpm-parser-candidate.js";
const out = resolve("scripts/muxboost/.build/pass-three-measurements");
await mkdir(out, { recursive: true });
const assets = assetRoot(),
  artifacts = new Artifacts(assets),
  downloads = new ModelDownloads(assets),
  runtime = new LocalRuntime(assets, artifacts, downloads);
const tools = new RepoTools(artifacts, async (id) => {
  if (id !== "current") throw Error("PROJECT");
  return process.cwd();
});
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(input)))
    throw Error("BENCHMARK_NETWORK_DENIED");
  return originalFetch(input, init);
};
process.once("exit", () => runtime.killOnExit());
const qualityOnly = process.env.MUXBOOST_PASS3_QUALITY_ONLY === "1";
const result: any = qualityOnly
  ? JSON.parse(await readFile(join(out, "matrix.json"), "utf8"))
  : {
      at: new Date().toISOString(),
      astGrep: "0.45.3",
      quality: [],
      tools: [],
      workers: [],
      reviewer: [],
      reviewerQuality: [],
      parser: [],
      limitations: [
        "Small local fixtures, no paid provider inference; model quality failures are reported, not hidden.",
      ],
    };
if (qualityOnly) {
  result.initialQuality = result.quality;
  result.quality = [];
}
let beats = 0,
  last = performance.now(),
  gap = 0;
const pulse = setInterval(() => {
  const now = performance.now();
  gap = Math.max(gap, now - last);
  last = now;
  beats++;
}, 50);
const save = () =>
  writeFile(
    join(out, "matrix.json"),
    JSON.stringify({ ...result, heartbeat: { beats, maxGapMs: gap } }, null, 2),
  );
const complete = async (
  id: "eco" | "high",
  gpu: boolean,
  messages: any[],
  schema: object | undefined,
  signal: AbortSignal,
) => {
  const r = await runtime.complete(id, gpu, messages, {
    schema,
    maxTokens: schema ? 300 : 256,
    signal,
  });
  if (r.choices?.[0]?.finish_reason === "length")
    throw Error("MODEL_OUTPUT_TRUNCATED");
  return String(r.choices?.[0]?.message?.content ?? "");
};
try {
  if (!qualityOnly) {
    for (const [tool, args] of [
      [
        "code_outline",
        {
          path: "apps/desktop/src/main/muxboost/worker.ts",
          view: "digest",
          maxResults: 40,
        },
      ],
      [
        "structural_search",
        {
          pattern: "class DelegatedWorker { $$$BODY }",
          language: "ts",
          globs: ["apps/desktop/src/main/muxboost/worker.ts"],
          maxResults: 4,
        },
      ],
      ["search_repo", { query: "WORKER_UNKNOWN_OPERATION", limit: 5 }],
    ] as const) {
      const start = performance.now();
      const r: any = await tools.execute(
        "current",
        { tool, arguments: args },
        AbortSignal.timeout(15000),
      );
      result.tools.push({
        tool,
        durationMs: performance.now() - start,
        bytes: Buffer.byteLength(JSON.stringify(r)),
        truncated: r.truncated,
        results:
          r.matches?.length ??
          r.files?.reduce((n: number, f: any) => n + f.symbols.length, 0),
      });
      console.log("tool", result.tools.at(-1));
    }
  }
  const tasks = (await qualityFixtures()).filter(
    (t) => ["discovery", "ranges", "context"].includes(t.kind) && t.candidates,
  );
  const enriched = [];
  for (const t of tasks) {
    const started = performance.now();
    const structure = await structureCandidates(
      tools,
      "current",
      t.task,
      t.candidates!,
      AbortSignal.timeout(15000),
    );
    const ranked = rankSources(t.task, [
      ...structure.candidates,
      ...t.candidates!,
    ]);
    const candidates = ranked
      .filter((c, i) => ranked.findIndex((x) => x.path === c.path) === i)
      .slice(0, 8);
    if (structure.exact.length === 1) {
      const e = rankSources(t.task, structure.exact)[0],
        i = candidates.findIndex((c) => c.path === e.path);
      if (i >= 0) candidates[i] = e;
      else candidates.unshift(e);
    }
    enriched.push({
      t,
      structure,
      candidates: candidates.slice(0, 8),
      structureMs: performance.now() - started,
    });
  }
  for (const engine of ["deterministic", "eco", "high"] as const) {
    if (engine !== "deterministic") await runtime.load(engine, false);
    for (const { t, structure, candidates, structureMs } of enriched) {
      const started = performance.now();
      let passed = false,
        error: string | undefined,
        selected: any[] = [];
      try {
        const input = { task: t.task, candidates, maxSources: t.maxSources! };
        const indices =
          engine === "deterministic"
            ? structure.exact.length === 1
              ? [
                  candidates.findIndex(
                    (c) => c.path === structure.exact[0].path,
                  ),
                ]
              : deterministicSelection(input)
            : await modelSelection(
                runtime,
                engine,
                false,
                input,
                AbortSignal.timeout(30000),
              );
        selected = indices.map((i) => candidates[i]);
        passed = t.expected!.every((p) => selected.some((c) => c.path === p));
        if (t.expectedLine)
          passed &&= selected.some(
            (c) => c.path === t.expected![0] && c.line === t.expectedLine,
          );
        if (t.kind === "context") {
          const pack = buildSupplement({
            taskOriginal: t.task,
            mode: engine === "deterministic" ? "balanced" : engine,
            engineUsed: engine,
            memory: [],
            sources: selected.map((c) => ({
              path: c.path,
              lineStart: c.line,
              lineEnd: c.line,
              hash: c.hash ?? shaText(c.preview),
              text: c.preview,
              authority: c.authority,
            })),
          });
          passed &&=
            pack.textForProvider.includes(t.task) &&
            pack.sources.every((s) =>
              pack.textForProvider.includes(`${s.path}:${s.lineStart}`),
            );
        }
      } catch (e) {
        error = String(e);
      }
      result.quality.push({
        id: t.id,
        kind: t.kind,
        engine,
        passed,
        error,
        selected: selected.map((c) => ({ path: c.path, line: c.line })),
        durationMs: performance.now() - started,
        structureMs,
        deterministicExact: structure.exact.length === 1,
        candidateCount: candidates.length,
      });
      console.log("quality", engine, t.id, passed, error ?? "");
      await save();
    }
  }
  if (!qualityOnly) {
    const source = await tools.read(
      "current",
      "apps/desktop/src/main/muxboost/worker.ts",
      1,
      12,
    );
    const ctx = {
      providerId: "copilot" as const,
      projectPath: process.cwd(),
      sessionId: "fixture",
      turnId: "fixture-turn",
    };
    for (const gpu of [false, true]) {
      if (gpu && !(await artifacts.verify("vulkan"))) continue;
      for (const profile of ["ECO", "HIGH"] as const) {
        const delegated = providerTask(
          "muxboost_worker",
          {
            operation: "SUMMARIZE",
            profile,
            instruction:
              "Summarize the source in one short sentence. Cite the supplied source.",
            inputs: {
              path: source.path,
              lineStart: source.lineStart,
              lineEnd: source.lineEnd,
            },
          },
          ctx,
          { projectId: "current", conversationId: "fixture-visible" },
        );
        const start = performance.now();
        const row = await new DelegatedWorker(
          tools,
          async (id, messages, schema, sig) =>
            JSON.parse(await complete(id, gpu, messages, schema, sig)),
        ).execute(delegated, AbortSignal.timeout(30000));
        result.workers.push({
          profile,
          gpu,
          status: row.status,
          error: row.error,
          durationMs: performance.now() - start,
          outputBytes: row.outputBytes,
          sources: row.sources.length,
          engineUsed: row.engineUsed,
          backend: downloads.states[profile === "ECO" ? "eco" : "high"].backend,
        });
        console.log("worker", result.workers.at(-1));
        await save();
      }
      const request =
        "Name the class in this evidence and cite its line: src/example.ts:2 export class Greeter {}";
      await runtime.unload();
      const started = performance.now();
      const draft = await complete(
        "high",
        gpu,
        [
          {
            role: "system",
            content: "Answer concisely using only supplied evidence.",
          },
          { role: "user", content: request },
        ],
        undefined,
        AbortSignal.timeout(30000),
      );
      const directMs = performance.now() - started;
      const reviewed = await reviewHighDraft(
        {
          enabled: true,
          request,
          draft,
          evidence: "src/example.ts:2 export class Greeter {}",
          sources: [
            {
              path: "src/example.ts",
              lineStart: 2,
              lineEnd: 2,
              hash: shaText("export class Greeter {}"),
            },
          ],
          ecoGpu: gpu,
          highGpu: gpu,
        },
        complete,
        AbortSignal.timeout(45000),
      );
      result.reviewer.push({
        gpu,
        directMs,
        totalMs: directMs + reviewed.durationMs,
        status: reviewed.status,
        reviewMs: reviewed.reviewMs,
        revisionMs: reviewed.revisionMs,
        overheadMs: reviewed.durationMs,
        issues: reviewed.issues,
        diagnostic: reviewed.diagnostic,
        ram: await runtime.refreshMetrics(),
        backend: downloads.states[runtime.model ?? "eco"].backend,
      });
      console.log("review timing", result.reviewer.at(-1));
      await save();
    }
    const cited = {
      path: "sample.ts",
      lineStart: 2,
      lineEnd: 3,
      hash: shaText("export class Greeter {}"),
    };
    for (const fixture of [
      {
        id: "grounded",
        request: "Name the class.",
        draft: "Greeter is declared in sample.ts:2.",
        evidence: "2: export class Greeter {}",
        expected: "PASS",
      },
      {
        id: "unsupported",
        request: "Name the class.",
        draft: "sample.ts declares Greeter and stores all users in Redis.",
        evidence: "2: export class Greeter {}",
        expected: "REVISE",
      },
      {
        id: "requirement",
        request: "Name the class and state its file and line.",
        draft: "The class is Greeter.",
        evidence: "sample.ts:2 export class Greeter {}",
        expected: "REVISE",
      },
      {
        id: "contradiction",
        request: "Report the test result.",
        draft: "All 3 tests passed.",
        evidence: "Tool result: Tests: 2 passed, 1 failed, 3 total.",
        expected: "REVISE",
      },
    ]) {
      let calls = 0,
        reviewStatus = "",
        error: string | undefined;
      const start = performance.now();
      const r = await reviewHighDraft(
        {
          ...fixture,
          enabled: true,
          sources: [cited],
          ecoGpu: false,
          highGpu: false,
        },
        async (id, gpu, messages, schema, sig) => {
          calls++;
          const raw = await complete(id, gpu, messages, schema, sig);
          if (id === "eco")
            try {
              reviewStatus = parseEcoReview(JSON.parse(raw), [cited]).status;
            } catch (e) {
              error = String(e);
            }
          return raw;
        },
        AbortSignal.timeout(45000),
      );
      result.reviewerQuality.push({
        id: fixture.id,
        expected: fixture.expected,
        reviewStatus,
        status: r.status,
        passed: reviewStatus === fixture.expected,
        calls,
        error,
        durationMs: performance.now() - start,
      });
      console.log("review quality", result.reviewerQuality.at(-1));
      await save();
    }
    for (const id of ["eco", "high"] as const) {
      await runtime.load(id, false);
      for (const mode of ["json", "xml-candidate"] as const) {
        for (const query of ["Greeter", "EXACT_ERROR_42"]) {
          const schema = {
            type: "object",
            properties: {
              tool: { type: "string", enum: ["search_repo"] },
              arguments: {
                type: "object",
                properties: { query: { type: "string", enum: [query] } },
                required: ["query"],
                additionalProperties: false,
              },
            },
            required: ["tool", "arguments"],
            additionalProperties: false,
          };
          const requested = { tool: "search_repo", arguments: { query } };
          const start = performance.now();
          let valid = false,
            error: string | undefined;
          try {
            const raw = await complete(
              id,
              false,
              [
                {
                  role: "system",
                  content:
                    mode === "json"
                      ? "Return exactly the specified JSON tool call, no prose."
                      : 'Return one XML tool call with format <function name="search_repo"><param name="query">value</param></function>. No prose or markdown.',
                },
                {
                  role: "user",
                  content: `Request search_repo for the exact query ${query}.`,
                },
              ],
              mode === "json" ? schema : undefined,
              AbortSignal.timeout(30000),
            );
            const parsed =
              mode === "json"
                ? validateTool(JSON.parse(raw))
                : parseMiniCpmCandidate(raw);
            valid = JSON.stringify(parsed) === JSON.stringify(requested);
          } catch (e) {
            error = String(e);
          }
          result.parser.push({
            id,
            mode,
            query,
            valid,
            error,
            durationMs: performance.now() - start,
          });
          console.log("parser", result.parser.at(-1));
          await save();
        }
      }
    }
  }
} finally {
  await runtime.unload();
  clearInterval(pulse);
  globalThis.fetch = originalFetch;
  result.cleanedUp = runtime.pid === undefined;
  await save();
}
