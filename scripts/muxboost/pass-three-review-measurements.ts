import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  assetRoot,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import {
  reviewHighDraft,
  parseEcoReview,
  type ReviewComplete,
} from "../../apps/desktop/src/main/muxboost/reviewer.js";
const path = resolve(
    "scripts/muxboost/.build/pass-three-measurements/matrix.json",
  ),
  result = JSON.parse(await readFile(path, "utf8"));
result.initialReviewerQuality = result.reviewerQuality;
result.initialReviewerTiming = result.reviewer;
result.reviewerQuality = [];
result.reviewer = [];
const root = assetRoot(),
  artifacts = new Artifacts(root),
  downloads = new ModelDownloads(root),
  runtime = new LocalRuntime(root, artifacts, downloads);
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(String(input)))
    throw Error("LOCAL_ONLY");
  return original(input, init);
};
process.once("exit", () => runtime.killOnExit());
const complete: ReviewComplete = async (id, gpu, messages, schema, signal) => {
  const r = await runtime.complete(id, gpu, messages, {
    schema,
    maxTokens: schema ? 300 : 256,
    signal,
  });
  if (r.choices?.[0]?.finish_reason === "length")
    throw Error("MODEL_OUTPUT_TRUNCATED");
  return String(r.choices?.[0]?.message?.content ?? "");
};
const save = () => writeFile(path, JSON.stringify(result, null, 2));
try {
  const citation = {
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
    const calls: string[] = [];
    let reviewStatus = "",
      issues: any[] = [];
    const started = performance.now();
    const r = await reviewHighDraft(
      {
        ...fixture,
        enabled: true,
        sources: [citation],
        ecoGpu: false,
        highGpu: false,
      },
      async (id, gpu, messages, schema, sig) => {
        calls.push(id);
        const raw = await complete(id, gpu, messages, schema, sig);
        if (id === "eco") {
          const parsed = parseEcoReview(JSON.parse(raw), [citation]);
          reviewStatus = parsed.status;
          issues = parsed.issues;
        }
        return raw;
      },
      AbortSignal.timeout(45000),
    );
    const row = {
      id: fixture.id,
      expected: fixture.expected,
      reviewStatus,
      status: r.status,
      passed: reviewStatus === fixture.expected,
      calls,
      issues,
      answer: r.answer,
      diagnostic: r.diagnostic,
      durationMs: performance.now() - started,
    };
    result.reviewerQuality.push(row);
    console.log(row);
    await save();
  }
  for (const gpu of [false, true]) {
    if (gpu && !(await artifacts.verify("vulkan"))) continue;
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
    const directMs = performance.now() - started,
      highRam = await runtime.refreshMetrics();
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
      highRam,
      ram: await runtime.refreshMetrics(),
      backend: downloads.states[runtime.model ?? "eco"].backend,
    });
    console.log(result.reviewer.at(-1));
    await save();
  }
} finally {
  await runtime.unload();
  globalThis.fetch = original;
  result.cleanedUp = runtime.pid === undefined;
  await save();
}
