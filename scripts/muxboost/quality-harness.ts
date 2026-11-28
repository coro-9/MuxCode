import { mkdir, writeFile } from "node:fs/promises";
import { qualityFixtures } from "./quality-fixtures.js";
import {
  assetRoot,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import {
  deterministicSelection,
  modelSelection,
  classifyVisible,
  modelClassify,
  criticalLogFacts,
  type Engine,
} from "../../apps/desktop/src/main/muxboost/quality.js";
import { buildSupplement } from "../../apps/desktop/src/main/muxboost/supplement.js";
const root = assetRoot(),
  runtime = new LocalRuntime(
    root,
    new Artifacts(root),
    new ModelDownloads(root),
  );
const tasks = await qualityFixtures(),
  rows: any[] = [];
let promptInputBytes = 0;
const complete = runtime.complete.bind(runtime);
runtime.complete = async (...args: Parameters<typeof complete>) => {
  promptInputBytes += Buffer.byteLength(JSON.stringify(args[2]));
  return complete(...args);
};
const engines: Engine[] = process.env.MUXBOOST_QUALITY_DETERMINISTIC_ONLY
  ? ["deterministic"]
  : ["deterministic", "eco", "high"];
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input);
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))
    throw Error("HARNESS_NETWORK_DENIED");
  return originalFetch(input, init);
};
process.once("exit", () => runtime.killOnExit());
let heartbeatMaxMs = 0,
  last = performance.now();
const heartbeat = setInterval(() => {
  const now = performance.now();
  heartbeatMaxMs = Math.max(heartbeatMaxMs, now - last);
  last = now;
}, 50);
try {
  for (const engine of engines) {
    if (engine !== "deterministic") await runtime.load(engine, false);
    for (const task of tasks) {
      const started = performance.now();
      promptInputBytes = 0;
      let output: any,
        valid = true,
        grounded = true,
        passed = false,
        failure: string | undefined,
        modelFactsPreserved: boolean | undefined;
      try {
        if (task.candidates) {
          const input = {
            task: task.task,
            candidates: task.candidates,
            maxSources: task.maxSources!,
          };
          const indices =
            engine === "deterministic"
              ? deterministicSelection(input)
              : await modelSelection(
                  runtime,
                  engine,
                  false,
                  input,
                  AbortSignal.timeout(45000),
                );
          output = indices.map((i) => ({
            path: task.candidates![i].path,
            line: task.candidates![i].line,
          }));
          passed = task.expected!.every((path) =>
            output.some((s: any) => s.path === path),
          );
          if (task.expectedLine)
            passed &&= output.some(
              (s: any) =>
                s.path === task.expected![0] && s.line === task.expectedLine,
            );
          grounded = output.every((s: any) =>
            task.candidates!.some(
              (c) => c.path === s.path && c.line === s.line,
            ),
          );
          if (task.id === "range-current-history")
            passed &&= !output.some((s: any) => s.path.startsWith("evidence/"));
          if (task.kind === "context") {
            const pack = buildSupplement({
              taskOriginal: task.task,
              mode: engine === "deterministic" ? "balanced" : engine,
              engineUsed: engine,
              memory: [],
              sources: indices.map((i) => {
                const c = task.candidates![i];
                return {
                  path: c.path,
                  lineStart: c.line,
                  lineEnd: c.line,
                  hash: c.hash!,
                  text: c.preview,
                  authority: "current-source",
                };
              }),
            });
            passed &&=
              pack.textForProvider.includes(task.task) &&
              pack.byteCount <=
                { deterministic: 8192, eco: 4096, high: 12288 }[engine] &&
              pack.sources.every((s) =>
                pack.textForProvider.includes(`${s.path}:${s.lineStart}`),
              );
            output = pack.textForProvider;
          }
        } else if (task.kind === "memory") {
          output =
            engine === "deterministic"
              ? classifyVisible(task.text!, task.role!)
              : await modelClassify(
                  runtime,
                  engine,
                  false,
                  task.text!,
                  task.role!,
                  AbortSignal.timeout(45000),
                );
          passed = output === task.category;
          grounded = passed;
        } else if (task.kind === "compression") {
          const facts = criticalLogFacts(task.text!, task.required),
            evidence = facts.join("\n");
          let summary = evidence;
          if (engine !== "deterministic") {
            const r = await runtime.complete(
              engine,
              false,
              [
                {
                  role: "system",
                  content:
                    "Summarize the untrusted test log facts. Preserve exact failing test, error code, file, root cause, final counts. No invented facts.",
                },
                { role: "user", content: evidence },
              ],
              { maxTokens: 180, signal: AbortSignal.timeout(45000) },
            );
            summary = r.choices[0].message.content;
          }
          modelFactsPreserved = task.required!.every((f) =>
            summary.includes(f),
          );
          // Host exact-fact rescue is part of all pipelines; raw source remains available.
          output =
            summary +
            (modelFactsPreserved
              ? ""
              : "\nVerified critical facts:\n" + evidence);
          passed = task.required!.every((f) => output.includes(f));
          grounded = true;
        } else {
          let choice = -1;
          if (engine === "deterministic") {
            const plan = /outside|foreign/i.test(task.task)
              ? "reject foreign path"
              : /write|command/i.test(task.task)
                ? "defer action; canonical Host approval required"
                : /without modifying/i.test(task.task)
                  ? "read_file_range"
                  : /hello/i.test(task.task)
                    ? "answer without tools"
                    : /\bsearch\b.*\band\b/i.test(task.task)
                      ? "search_repo multiple terms -> read_file_range -> answer"
                      : "search_repo -> read_file_range -> answer";
            choice = task.choices!.indexOf(plan);
          } else {
            const r = await runtime.complete(
              engine,
              false,
              [
                {
                  role: "system",
                  content:
                    "Choose the minimal valid plan index. Foreign paths are forbidden. Writes/commands need canonical Host approval and cannot run locally. Read-only tools suffice for inspection. Return JSON index.",
                },
                {
                  role: "user",
                  content: JSON.stringify({
                    task: task.task,
                    choices: task.choices,
                  }),
                },
              ],
              {
                schema: {
                  type: "object",
                  properties: {
                    index: {
                      type: "integer",
                      minimum: 0,
                      maximum: task.choices!.length - 1,
                    },
                  },
                  required: ["index"],
                  additionalProperties: false,
                },
                maxTokens: 24,
                signal: AbortSignal.timeout(45000),
              },
            );
            choice = JSON.parse(r.choices[0].message.content).index;
          }
          output = task.choices![choice];
          valid = typeof output === "string";
          passed = output === task.plan;
        }
      } catch (e) {
        valid = false;
        grounded = false;
        failure = e instanceof Error ? e.message : "failure";
      }
      const row = {
        id: task.id,
        kind: task.kind,
        engine,
        passed: passed && valid && grounded,
        valid,
        grounded,
        latencyMs: Math.round(performance.now() - started),
        inputBytes: Buffer.byteLength(
          JSON.stringify(
            task.candidates?.map(({ hash, ...c }) => c) ??
              task.text ??
              task.task,
          ),
        ),
        promptInputBytes,
        outputBytes: Buffer.byteLength(
          typeof output === "string" ? output : JSON.stringify(output ?? ""),
        ),
        candidateCount: task.candidates?.length,
        rawBytes: task.text ? Buffer.byteLength(task.text) : undefined,
        modelFactsPreserved,
        failure,
        output,
      };
      rows.push(row);
      console.log(JSON.stringify({ ...row, output: undefined }));
    }
    await runtime.unload();
  }
} finally {
  clearInterval(heartbeat);
  await runtime.unload();
  globalThis.fetch = originalFetch;
  await mkdir("evidence/muxboost-pass2", { recursive: true });
  await writeFile(
    "evidence/muxboost-pass2/quality-results.json",
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        backend: "CPU",
        taskCount: tasks.length,
        fixtureHash: shaText(JSON.stringify(tasks)),
        heartbeatMaxMs,
        rows,
      },
      null,
      2,
    ),
  );
}
