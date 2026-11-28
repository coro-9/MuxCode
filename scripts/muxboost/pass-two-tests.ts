import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  MuxBoostRouter,
  ROUTER_THRESHOLDS,
  type RouteInput,
} from "../../apps/desktop/src/main/muxboost/router.js";
import {
  rankSources,
  historicalScope,
} from "../../apps/desktop/src/main/muxboost/authority.js";
import { buildSupplement } from "../../apps/desktop/src/main/muxboost/supplement.js";
import {
  SUPPLEMENT_LIMITS,
  type AssistMetrics,
  type TurnAssistRequest,
  type VisibleTurn,
} from "../../apps/desktop/src/muxboost/pass2-contracts.js";
import { prepareProviderSend } from "../../apps/desktop/src/renderer/muxboost/send-assist.js";
import {
  LocalMemory,
  SummaryCache,
} from "../../apps/desktop/src/main/muxboost/memory.js";
import {
  proposeMutations,
  MemoryRefresh,
} from "../../apps/desktop/src/main/muxboost/memory-refresh.js";
import { compressForCloud } from "../../apps/desktop/src/main/muxboost/compress-cloud.js";
import {
  MuxBoostService,
  validatePreferences,
} from "../../apps/desktop/src/main/muxboost/service.js";
import { ProviderAssist } from "../../apps/desktop/src/main/muxboost/provider-assist.js";
import { RepoTools } from "../../apps/desktop/src/main/muxboost/tools.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {
  assetRoot,
  atomicJson,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { qualityFixtures } from "./quality-fixtures.js";
const root = resolve("scripts/muxboost/.build/pass-two-tests", randomUUID());
await mkdir(root, { recursive: true });
test("cached prose cannot displace an exact current snippet", () => {
  const text = "1: " + "x".repeat(3000);
  const result = buildSupplement({
    taskOriginal: "Read current source",
    mode: "eco",
    engineUsed: "eco",
    sources: [
      {
        path: "src/current.ts",
        lineStart: 1,
        lineEnd: 1,
        hash: shaText(text),
        text,
        authority: "current-source",
        cachedSummary: "s".repeat(2000),
      },
    ],
    memory: [],
  });
  assert.equal(result.sources.length, 1);
  assert.ok(result.textForProvider.includes(text));
  assert.equal(result.sources[0].cachedSummary, undefined);
  assert.ok(result.truncated);
  assert.ok(result.byteCount <= 4096);
});
test("runtime schema never permits more indices than candidates", async () => {
  const { modelSelection } = await import(
    "../../apps/desktop/src/main/muxboost/quality.js"
  );
  let schema: any;
  const runtime: any = {
    complete: async (_id: any, _gpu: any, _messages: any, options: any) => {
      schema = options.schema;
      return { choices: [{ message: { content: '{"indices":[0]}' } }] };
    },
  };
  await modelSelection(runtime, "eco", false, {
    task: "find auth",
    candidates: [
      { path: "src/auth.ts", line: 1, preview: "class AuthService" },
    ],
    maxSources: 3,
  });
  assert.equal(schema.properties.indices.maxItems, 1);
});
test("visible send construction still uses original snapshot on both provider paths", async () => {
  const source = await readFile("apps/desktop/src/renderer/shell.tsx", "utf8");
  assert.match(
    source,
    /providerSend\(\s*id,\s*bindingNow\.sessionId,\s*runId,\s*snapshot,/,
  );
  assert.match(source, /sendTurn\(\s*bindingNow\.sessionId,\s*snapshot,/);
  assert.ok(
    source.indexOf("prepareProviderSend(window.muxBoost") <
      source.indexOf("const responseOrigin:ResponseOrigin="),
  );
  assert.match(
    source,
    /persistTranscript\(id, next\)\.then\(\(\) => window\.muxBoost\?\.refreshVisibleTurn/,
  );
});
const router = new MuxBoostRouter(),
  base: RouteInput = {
    kind: "ranking",
    inputBytes: 600,
    candidateCount: 3,
    toolComplexity: 1,
    mode: "balanced",
    available: { eco: true, high: true },
    busy: false,
  };
for (const [name, patch, engine, fallback] of [
  [
    "ROUTE-01 exact search",
    { kind: "exact", quality: { exactHit: true } },
    "deterministic",
    false,
  ],
  ["ROUTE-02 small ranking", {}, "eco", false],
  [
    "ROUTE-03 Eco never High",
    { mode: "eco", candidateCount: 8, quality: { ambiguity: true } },
    "eco",
    false,
  ],
  ["ROUTE-04 measured larger set", { candidateCount: 5 }, "high", false],
  ["ROUTE-05 High helper", { mode: "high", toolComplexity: 2 }, "high", false],
  [
    "ROUTE-06 no model",
    { available: { eco: false, high: false } },
    "deterministic",
    true,
  ],
  [
    "ROUTE-07 malformed after retry",
    {
      quality: { schemaFailures: 2 },
      prior: { engine: "eco", escalations: 0 },
    },
    "high",
    false,
  ],
  [
    "ROUTE-08 no recursion",
    { prior: { engine: "high", escalations: 1 } },
    "deterministic",
    true,
  ],
  ["ROUTE-09 busy no queue", { busy: true }, "deterministic", true],
  ["ROUTE-10 resource fallback", { lowMemory: true }, "deterministic", true],
  ["inventory no inference", { kind: "inventory" }, "deterministic", false],
  [
    "verified compression no inference",
    {
      kind: "compression",
      quality: { requirementsPassed: true },
      inputBytes: 90000,
    },
    "deterministic",
    false,
  ],
  [
    "Eco retry exhaustion does not escalate",
    {
      mode: "eco",
      quality: { schemaFailures: 2 },
      prior: { engine: "eco", escalations: 0 },
    },
    "deterministic",
    true,
  ],
] as const)
  test(name, () => {
    const d = router.route({ ...base, ...patch } as RouteInput);
    assert.equal(d.engine, engine);
    assert.equal(!!d.fallback, fallback);
    assert.ok(d.reasons.length);
    assert.ok(!("confidence" in d));
  });
test("threshold endpoints from measured 2/3 versus 4/8 candidate tasks", () => {
  assert.equal(ROUTER_THRESHOLDS.ecoCandidates, 3);
  assert.equal(
    router.route({ ...base, inputBytes: 768, candidateCount: 3 }).engine,
    "eco",
  );
  assert.equal(router.route({ ...base, inputBytes: 769 }).engine, "high");
  assert.equal(router.route({ ...base, candidateCount: 4 }).engine, "high");
  assert.equal(ROUTER_THRESHOLDS.maxEscalations, 1);
});
const history = [
  {
    path: "evidence/mux-02/status.md",
    line: 1,
    preview: "Historical beta.1 has only Meta",
  },
  {
    path: "apps/desktop/src/providers.ts",
    line: 1,
    preview: "Current beta.7 has Meta, OpenAI and GitHub",
  },
  { path: "HANDOFF.md", line: 1, preview: "CURRENT STATE: beta.7" },
];
test("old MUX-02 cannot outrank current beta.7", () => {
  assert.equal(
    rankSources("What is the current provider state?", history)[0].path,
    history[1].path,
  );
  assert.equal(
    rankSources("what happened in MUX-02?", history)[0].path,
    history[0].path,
  );
  assert.equal(historicalScope("what happened in MUX-02?"), "mux-02");
});
test("current marker and recency used without eternal filename", () => {
  const ranked = rankSources("release state", [
    {
      path: "alpha.md",
      line: 1,
      preview: "CURRENT STATE: beta.7",
      updatedAt: "2026-09-11",
    },
    {
      path: "omega.md",
      line: 1,
      preview: "CURRENT STATE: beta.6",
      updatedAt: "2026-09-10",
    },
    { path: "docs/latest.md", line: 1, preview: "release state" },
  ]);
  assert.equal(ranked[0].path, "alpha.md");
});
const source = {
  path: "apps/desktop/src/main/identity.ts",
  lineStart: 1,
  lineEnd: 2,
  hash: shaText("MuxCode"),
  text: "1: export const PRODUCT_NAME = 'MuxCode';",
  authority: "current-source",
};
const turn: VisibleTurn = {
  projectId: "p",
  conversationId: "c",
  user: { id: "u", text: "Do not reset provider history.\nWhich backend?" },
  assistant: {
    id: "a",
    text: "Decision: use CPU.\nFact: three providers exist.\nCurrent state: build = beta.7",
  },
};
const statements = (t: VisibleTurn) => [
  ...(["user", "assistant"] as const).flatMap((role) =>
    t[role].text.split("\n").map((text) => ({
      text,
      role,
      messageId: t[role].id,
      category: text.startsWith("Do not")
        ? "USER_REQUIREMENT"
        : text.endsWith("?")
          ? "OPEN_QUESTION"
          : text.startsWith("Decision:")
            ? "DECISION"
            : text.startsWith("Fact:")
              ? "FACT"
              : "CURRENT_STATE",
    })),
  ),
];
const items = proposeMutations(turn, [], statements(turn)).flatMap((m) =>
  m.item ? [m.item] : [],
);
for (const mode of ["eco", "balanced", "high"] as const)
  test(`context ${mode} UTF-8 cap, source cap, exact task and requirements`, () => {
    const task = "Fix quota. Do not change sessions. 🚀";
    const s = buildSupplement({
      taskOriginal: task,
      mode,
      engineUsed: "deterministic",
      sources: Array.from({ length: 15 }, (_, i) => ({
        ...source,
        path: `src/file${i}.ts`,
        text: source.text + "界".repeat(200),
      })),
      memory: items,
    });
    assert.equal(s.taskOriginal, task);
    assert.ok(s.textForProvider.includes(task));
    assert.ok(s.textForProvider.includes(turn.user.text.split("\n")[0]));
    assert.ok(s.byteCount <= SUPPLEMENT_LIMITS[mode].bytes);
    assert.equal(s.byteCount, Buffer.byteLength(s.textForProvider));
    assert.ok(s.sources.length <= SUPPLEMENT_LIMITS[mode].sources);
    assert.ok(s.sources.every((x) => s.textForProvider.includes(x.path)));
    assert.ok(s.truncated);
  });
test("large original task is intact in schema and omission marked", () => {
  const task = "界".repeat(12000);
  const s = buildSupplement({
    taskOriginal: task,
    mode: "eco",
    engineUsed: "eco",
    sources: [source],
    memory: [],
  });
  assert.equal(s.taskOriginal, task);
  assert.ok(s.truncated);
  assert.ok(s.byteCount <= 4096);
});
test("MEM2 exact requirements and all five categories sourced", () => {
  assert.equal(items.length, 5);
  assert.equal(
    items.find((i) => i.category === "USER_REQUIREMENT")?.text,
    "Do not reset provider history.",
  );
  for (const item of items) assert.ok(item.sources[0].hash.length === 64);
});
test("MEM2 unsupported inference and fabricated role rejected", () => {
  const t = {
    ...turn,
    assistant: { id: "a", text: "Probably the provider token expired." },
  };
  assert.equal(
    proposeMutations(
      t,
      [],
      [
        {
          text: t.assistant.text,
          role: "assistant",
          messageId: "a",
          category: "FACT",
        },
      ],
    )[0].action,
    "NO_CHANGE",
  );
  assert.equal(
    proposeMutations(
      turn,
      [],
      [
        {
          text: "Decision: use CPU.",
          role: "user",
          messageId: "a",
          category: "DECISION",
        },
      ],
    )[0].action,
    "NO_CHANGE",
  );
});
test("MEM2 duplicates, state replacement, and question resolution", () => {
  assert.ok(
    proposeMutations(turn, items, statements(turn)).every(
      (m) => m.action === "NO_CHANGE",
    ),
  );
  const next = {
    ...turn,
    assistant: {
      id: "b",
      text: "Current state: build = beta.8\nResolved question: Which backend? => CPU",
    },
  };
  const mutations = proposeMutations(next, items, statements(next));
  assert.ok(
    mutations.some(
      (m) => m.action === "UPDATE" && m.item?.text.endsWith("beta.8"),
    ),
  );
  assert.ok(
    mutations.some((m) => m.action === "RESOLVE" && m.item?.resolvedAt),
  );
});
test("MEM2 project and conversation scope", () => {
  const other = items.map((i) => ({ ...i, projectId: "other" }));
  assert.ok(
    proposeMutations(turn, other, statements(turn)).every(
      (m) => m.action === "ADD",
    ),
  );
});
test("MEM2 Eco inference cannot override explicit evidence", async () => {
  const memory = new LocalMemory(join(root, "memory-refresh"));
  const seen: any[] = [];
  const runtime: any = {
    complete: async (...args: any[]) => {
      seen.push(args);
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                categories: ["FACT", "FACT", "FACT", "FACT", "FACT"],
              }),
            },
          },
        ],
      };
    },
  };
  const mutations = await new MemoryRefresh(memory, runtime).refresh(
    turn,
    false,
    new AbortController().signal,
  );
  assert.equal(mutations.filter((m) => m.action === "ADD").length, 5);
  assert.ok(seen.every((args) => args[0] === "eco"));
  assert.ok(!JSON.stringify(seen).includes("hidden-history"));
  await memory.clear();
  assert.equal((await memory.items()).length, 0);
  assert.equal(
    turn.user.text,
    "Do not reset provider history.\nWhich backend?",
  );
});
const request: TurnAssistRequest = {
  projectId: "p",
  conversationId: "c",
  generation: "g",
  taskOriginal: "  original task\nkeep exact spaces  ",
  providerTarget: "codex",
};
for (const provider of ["muse", "codex", "copilot"] as const) {
  test(`PA ${provider}: Off and preview preserve exact request, session, model, attachments and history`, async () => {
    const native = {
        provider,
        sessionId: "same-session",
        modelId: "same-model",
        text: request.taskOriginal,
        attachments: ["image-1"],
        history: ["visible old turn"],
        skills: ["same-skill"],
      },
      before = JSON.stringify(native),
      calls: any[] = [];
    for (const status of ["off", "preview-only"] as const) {
      const s = buildSupplement({
        taskOriginal: request.taskOriginal,
        mode: "eco",
        engineUsed: "deterministic",
        sources: [source],
        memory: [],
      });
      const api: any = {
        prepareTurn: async (r: any) => ({
          generation: r.generation,
          status,
          supplement: status === "preview-only" ? s : undefined,
        }),
        cancelAssist: async () => {},
      };
      const result = await prepareProviderSend(
        api,
        { ...request, providerTarget: provider },
        new AbortController().signal,
        () => true,
      );
      if (result.status !== "cancelled") calls.push(structuredClone(native));
      assert.equal(JSON.stringify(native), before);
      if (status === "preview-only")
        assert.equal(result.supplement?.textForProvider, s.textForProvider);
    }
    assert.equal(calls.length, 2);
    assert.equal(JSON.stringify(calls[0]), JSON.stringify(calls[1]));
  });
}
test("PA failure/timeout fail open; Stop and stale generation never send", async () => {
  const bad: any = {
    prepareTurn: async () => {
      throw Error("sidecar");
    },
    cancelAssist: async () => {},
  };
  assert.equal(
    (
      await prepareProviderSend(
        bad,
        request,
        new AbortController().signal,
        () => true,
      )
    ).status,
    "unavailable",
  );
  let cancel = 0;
  const stuck: any = {
    prepareTurn: () => new Promise(() => {}),
    cancelAssist: async () => {
      cancel++;
    },
  };
  assert.equal(
    (
      await prepareProviderSend(
        stuck,
        request,
        new AbortController().signal,
        () => true,
        5,
      )
    ).status,
    "unavailable",
  );
  const controller = new AbortController();
  const pending = prepareProviderSend(
    stuck,
    request,
    controller.signal,
    () => true,
  );
  controller.abort();
  assert.equal((await pending).status, "cancelled");
  assert.ok(cancel >= 2);
  const stale: any = {
    prepareTurn: async () => ({ generation: "old", status: "preview-only" }),
    cancelAssist: async () => {},
  };
  assert.equal(
    (
      await prepareProviderSend(
        stale,
        request,
        new AbortController().signal,
        () => true,
      )
    ).status,
    "cancelled",
  );
  assert.equal(
    (
      await prepareProviderSend(
        stale,
        request,
        new AbortController().signal,
        () => false,
      )
    ).status,
    "cancelled",
  );
});
test("PA master/Assist Off skips init models entirely", async () => {
  const svc = new MuxBoostService(join(root, "off"), async () => root, false);
  let modelCalls = 0;
  svc.downloads.verify = async () => {
    modelCalls++;
    throw Error("must not inspect models");
  };
  svc.runtime.complete = async () => {
    modelCalls++;
    throw Error("must not infer");
  };
  assert.equal((await svc.prepareTurn(request)).status, "off");
  assert.equal(modelCalls, 0);
  await svc.dispose();
});
test("preference migration/persistence retains independent GPU settings", async () => {
  const p = validatePreferences({
    master: true,
    eco: { enabled: true, gpu: true },
    high: { enabled: true, gpu: false },
  });
  assert.deepEqual(p.assist, { enabled: false, mode: "balanced" });
  const svc = new MuxBoostService(join(root, "prefs"), async () => root, false);
  await svc.configure({ ...p, assist: { enabled: true, mode: "high" } });
  const next = new MuxBoostService(svc.root, async () => root, false);
  assert.equal((await next.snapshot()).preferences.assist?.mode, "high");
  assert.equal(next.preferences.eco.gpu, true);
  assert.equal(next.preferences.high.gpu, false);
  await svc.dispose();
  await next.dispose();
});
test("service fails open on local missing tools without altering provider fixture", async () => {
  const svc = new MuxBoostService(
    join(root, "no-tools"),
    async () => root,
    false,
    () => {},
    async () => {},
  );
  await svc.configure({ master: true, assist: { enabled: true, mode: "eco" } });
  const result = await svc.prepareTurn(request);
  assert.equal(result.status, "unavailable");
  assert.equal(result.supplement, undefined);
  assert.ok(result.metrics?.failureReason);
  await svc.dispose();
});
test("MEM2 post-turn refresh returns before model and isolates failure", async () => {
  let started = false;
  const svc = new MuxBoostService(
    join(root, "async-memory"),
    async () => root,
    false,
    () => {},
    async () => {},
    async () => turn,
  );
  await svc.configure({ master: true });
  svc.runtime.complete = async () => {
    started = true;
    throw Error("model crash");
  };
  await svc.refreshVisibleTurn({
    projectId: "p",
    conversationId: "c",
    userMessageId: "u",
    assistantMessageId: "a",
  });
  assert.equal(started, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(started, true);
  assert.equal((await svc.snapshot()).memoryRefresh?.state, "failed");
  assert.equal(turn.assistant.id, "a");
  await svc.dispose();
});
test("cache hit identity uses current hash and range", async () => {
  const cache = new SummaryCache(join(root, "cache"));
  await cache.put("p", source, "Current exact summary.");
  assert.ok(await cache.get("p", source));
  assert.equal(
    await cache.get("p", { ...source, hash: shaText("changed") }),
    null,
  );
  assert.equal(await cache.get("p", { ...source, lineEnd: 3 }), null);
});
test("provider prep reads current range even on summary cache hit; changed memory source is omitted", async () => {
  const path = join(root, "prep");
  const memory = new LocalMemory(path),
    cache = new SummaryCache(path);
  await cache.put("p", source, "Cached exact summary");
  await memory.addEvidence({
    projectId: "p",
    conversationId: "c",
    category: "FACT",
    text: "Fact: old source",
    sources: [{ ...source, hash: shaText("old") }],
    origin: "visible-evidence",
  });
  let reads = 0;
  const tools: any = {
    list: async () => ({ files: [source.path], truncated: false }),
    search: async () => {
      throw Error("exact path must not search");
    },
    read: async () => {
      reads++;
      return source;
    },
  };
  const runtime: any = {
    complete: async () => {
      throw Error("exact path must not infer");
    },
    model: null,
  };
  const metrics: AssistMetrics = {
    modeRequested: "eco",
    engineUsed: "deterministic",
    deterministicOnly: true,
    prepDurationMs: 0,
    rawCandidateBytes: 0,
    supplementBytes: 0,
    sourceCount: 0,
    cacheHits: 0,
    cacheMisses: 0,
    escalatedToHigh: false,
    providerTarget: "codex",
    generatedAt: new Date().toISOString(),
    routeReasons: [],
  };
  const s = await new ProviderAssist(path, runtime, tools, memory).prepare(
    { ...request, taskOriginal: `Read ${source.path}` },
    {
      master: true,
      assist: { enabled: true, mode: "eco" },
      eco: { enabled: false, gpu: false },
      high: { enabled: false, gpu: false },
    },
    { eco: false, high: false },
    new AbortController().signal,
    metrics,
  );
  assert.ok(reads >= 2);
  assert.equal(metrics.cacheHits, 1);
  assert.equal(s.memory.length, 0);
  assert.ok(s.textForProvider.includes(source.text));
});
test("100/1000/3000-line logs preserve exact failures, tail counts and full raw locally", async () => {
  const tasks = await qualityFixtures();
  for (const t of tasks.filter((t) => t.kind === "compression")) {
    const r = await compressForCloud(root, {
      task: t.task,
      sourceType: "log",
      rawText: t.text!,
      requiredFacts: t.required!,
    });
    assert.ok(r.requiredFactsPreserved);
    assert.ok(t.required!.every((f) => r.summary.includes(f)));
    assert.equal(
      JSON.parse(
        await readFile(
          join(root, `cache/outputs/${r.sourceHash}.json`),
          "utf8",
        ),
      ).raw,
      t.text,
    );
    assert.equal(r.rawBytes, Buffer.byteLength(t.text!));
  }
});
test("unsupported facts/secrets rejected before compression or supplement", async () => {
  await assert.rejects(
    compressForCloud(root, {
      task: "summarize",
      sourceType: "log",
      rawText: "ok",
      requiredFacts: ["invented error"],
    }),
  );
  assert.throws(() =>
    buildSupplement({
      taskOriginal: "API_KEY=abcd123456789",
      mode: "eco",
      engineUsed: "eco",
      sources: [],
      memory: [],
    }),
  );
});
test("historical search only when explicitly scoped, canonical foreign path guard stays active", async () => {
  const project = join(root, "history-project");
  await mkdir(join(project, "evidence/mux-02"), { recursive: true });
  await mkdir(join(project, "src"));
  await writeFile(
    join(project, "evidence/mux-02/status.md"),
    "Historical beta.1 only Meta provider",
  );
  await writeFile(
    join(project, "src/current.ts"),
    "export const provider = 'beta.7 three';",
  );
  const tools = new RepoTools(new Artifacts(assetRoot()), async () => project);
  assert.ok(
    (await tools.search("p", "provider")).matches.every(
      (m) => !m.path.startsWith("evidence/"),
    ),
  );
  assert.ok(
    (
      await tools.search("p", "provider", undefined, 20, undefined, "mux-02")
    ).matches.some((m) => m.path.includes("mux-02")),
  );
  await assert.rejects(tools.read("p", "../outside.txt"));
});
test("queued memory update cannot repopulate a cleared store", async () => {
  const svc = new MuxBoostService(
    join(root, "clear-fence"),
    async () => root,
    false,
    () => {},
    async () => {},
    async () => turn,
  );
  await svc.configure({ master: true });
  let calls = 0;
  svc.runtime.complete = async () => {
    calls++;
    throw Error("old queued work");
  };
  await svc.refreshVisibleTurn({
    projectId: "p",
    conversationId: "c",
    userMessageId: "u",
    assistantMessageId: "a",
  });
  await svc.clearMemory();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 0);
  assert.equal((await svc.memory.items()).length, 0);
  await svc.dispose();
});
test("server timeout settles even if a local dependency ignores abort", async (t) => {
  const svc = new MuxBoostService(
    join(root, "timeout"),
    async () => root,
    false,
    () => {},
    async () => {},
  );
  await svc.configure({ master: true, assist: { enabled: true, mode: "eco" } });
  let entered = false,
    release!: () => void;
  const stuck = new Promise<void>((r) => (release = r));
  svc.tools.list = async () => {
    entered = true;
    await stuck;
    return { files: [], truncated: false };
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = svc.prepareTurn(request);
  for (let i = 0; i < 10000 && !entered; i++)
    await new Promise((r) => setImmediate(r));
  assert.ok(entered);
  t.mock.timers.tick(5001);
  const result = await pending;
  assert.equal(result.status, "unavailable");
  assert.equal(result.metrics?.failureReason, "PREPARATION_TIMEOUT");
  assert.equal(result.supplement, undefined);
  release();
  t.mock.timers.reset();
  await svc.dispose();
});
test("actual selection loop retries once, escalates once, and never recurses", async () => {
  const tools: any = {
    list: async () => ({ files: [], truncated: false }),
    search: async () => ({
      matches: [
        {
          path: "src/auth.ts",
          line: 1,
          preview: "export class AuthService {}",
        },
        { path: "src/other.ts", line: 1, preview: "AuthService caller" },
      ],
      truncated: false,
    }),
    read: async () => ({ ...source, path: "src/auth.ts" }),
  };
  const calls: string[] = [];
  const runtime: any = {
    model: "high",
    complete: async (id: string) => {
      calls.push(id);
      return {
        choices: [
          { message: { content: id === "eco" ? "{}" : '{"indices":[0]}' } },
        ],
      };
    },
  };
  const metrics: AssistMetrics = {
    modeRequested: "balanced",
    engineUsed: "deterministic",
    deterministicOnly: true,
    prepDurationMs: 0,
    rawCandidateBytes: 0,
    supplementBytes: 0,
    sourceCount: 0,
    cacheHits: 0,
    cacheMisses: 0,
    escalatedToHigh: false,
    providerTarget: "muse",
    generatedAt: new Date().toISOString(),
    routeReasons: [],
  };
  const result = await new ProviderAssist(
    root,
    runtime,
    tools,
    new LocalMemory(root),
  ).prepare(
    { ...request, taskOriginal: "Find AuthService" },
    {
      master: true,
      assist: { enabled: true, mode: "balanced" },
      eco: { enabled: true, gpu: false },
      high: { enabled: true, gpu: false },
    },
    { eco: true, high: true },
    new AbortController().signal,
    metrics,
  );
  assert.deepEqual(calls, ["eco", "eco", "high"]);
  assert.equal(result.engineUsed, "high");
  assert.ok(metrics.escalatedToHigh);
});
test("greeting uses no project tool and simple search/inventory use no model", async () => {
  let searches = 0,
    reads = 0,
    lists = 0;
  const tools: any = {
    list: async () => {
      lists++;
      return { files: ["src/auth.ts"], truncated: false };
    },
    search: async () => {
      searches++;
      return {
        matches: [
          {
            path: "src/auth.ts",
            line: 1,
            preview: "export class AuthService {}",
          },
        ],
        truncated: false,
      };
    },
    read: async () => {
      reads++;
      return { ...source, path: "src/auth.ts" };
    },
  };
  const runtime: any = {
    model: null,
    complete: async () => {
      throw Error("must not infer");
    },
  };
  for (const task of ["hello", "search AuthService", "list project files"]) {
    const metrics: AssistMetrics = {
      modeRequested: "eco",
      engineUsed: "deterministic",
      deterministicOnly: true,
      prepDurationMs: 0,
      rawCandidateBytes: 0,
      supplementBytes: 0,
      sourceCount: 0,
      cacheHits: 0,
      cacheMisses: 0,
      escalatedToHigh: false,
      providerTarget: "codex",
      generatedAt: new Date().toISOString(),
      routeReasons: [],
    };
    const result = await new ProviderAssist(
      root,
      runtime,
      tools,
      new LocalMemory(root),
    ).prepare(
      { ...request, taskOriginal: task },
      {
        master: true,
        assist: { enabled: true, mode: "eco" },
        eco: { enabled: false, gpu: false },
        high: { enabled: false, gpu: false },
      },
      { eco: false, high: false },
      new AbortController().signal,
      metrics,
    );
    assert.equal(result.engineUsed, "deterministic");
    if (task === "hello") assert.equal(lists, 0);
  }
  assert.equal(searches, 1);
  assert.equal(reads, 2);
});
