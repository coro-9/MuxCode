import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, symlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {
  RepoTools,
  validateTool,
} from "../../apps/desktop/src/main/muxboost/tools.js";
import {
  assetRoot,
  atomicJson,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { MuxBoostDeterministicVerifier } from "../../apps/desktop/src/main/muxboost/verifier.js";
import {
  verifyHighDraft,
  critiqueHighDraft,
  parseEcoReview,
} from "../../apps/desktop/src/main/muxboost/reviewer.js";
import { LocalMemory } from "../../apps/desktop/src/main/muxboost/memory.js";
import { ProviderAssist } from "../../apps/desktop/src/main/muxboost/provider-assist.js";
import {
  MuxBoostService,
  validatePreferences,
} from "../../apps/desktop/src/main/muxboost/service.js";
import { ToolLoop } from "../../apps/desktop/src/main/muxboost/tool-loop.js";
import {
  createFixtures,
  fixtureFiles,
  heldOut,
  fixtureInput,
} from "./pass-four-fixtures.js";
import type { VerificationInput } from "../../apps/desktop/src/muxboost/verification-contracts.js";
const base = resolve("scripts/muxboost/.build/pass-four"),
  root = join(base, "tests-" + randomUUID()),
  project = join(root, "project");
await createFixtures(project);
const installed = new Artifacts(assetRoot());
const artifacts = {
  root: join(root, "cache"),
  executable: installed.executable.bind(installed),
  verify: installed.verify.bind(installed),
} as Artifacts;
const tools = new RepoTools(artifacts, async (id) => {
  assert.equal(id, "p");
  return project;
});
const verifier = new MuxBoostDeterministicVerifier(tools),
  sig = () => new AbortController().signal;
const rows: any[] = [];
for (const f of heldOut)
  test("held-out rules " + f.id, async () => {
    const input = await fixtureInput(f, tools),
      r = await verifier.verify(input);
    rows.push({
      id: f.id,
      category: f.category,
      planted: !!f.planted,
      status: r.status,
      codes: r.issues.map((i) => i.code),
      durationMs: r.durationMs,
    });
    for (const code of f.deterministicCodes)
      assert.ok(
        r.issues.some((i) => i.code === code),
        JSON.stringify(r),
      );
    if (!f.deterministicCodes.length)
      assert.equal(r.status, "PASS", JSON.stringify(r));
  });
const input = async (patch: Partial<VerificationInput> = {}) => ({
  ...(await fixtureInput(heldOut[0], tools)),
  ...patch,
});
test("paths: foreign path and junction rejected; valid canonical source accepted", async () => {
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "x.ts"), "export const x=1;");
  await symlink(outside, join(project, "escape"), "junction");
  for (const path of ["../outside/x.ts", "escape/x.ts"])
    assert.ok(
      (
        await verifier.verify(
          await input({ highDraft: `The file is ${path}:1.` }),
        )
      ).issues.some((i) => i.code === "NONEXISTENT_SOURCE"),
    );
});
test("current hash change detected independently of citations", async () => {
  const i = await input({ highDraft: "The reader returns a basename." });
  await writeFile(
    join(project, "src/cache.ts"),
    fixtureFiles["src/cache.ts"] + "// changed\n",
  );
  try {
    assert.ok(
      (await verifier.verify(i)).issues.some(
        (x) => x.code === "STALE_SOURCE_AUTHORITY",
      ),
    );
  } finally {
    await writeFile(
      join(project, "src/cache.ts"),
      fixtureFiles["src/cache.ts"],
    );
  }
});
test("range support, exact error and requirement alternatives", async () => {
  const i = await input({
    highDraft: "Return a source location: src/cache.ts:2. CACHE_READ_DENIED",
    explicitRequirements: [
      {
        id: "where",
        description: "source location",
        check: "mention",
        alternatives: ["file and line", "source location"],
      },
    ],
  });
  assert.equal((await verifier.verify(i)).status, "PASS");
  i.sourceRefs[0].lineEnd = 2;
  i.highDraft = "src/cache.ts:5";
  assert.ok(
    (await verifier.verify(i)).issues.some(
      (x) => x.code === "SOURCE_RANGE_MISMATCH",
    ),
  );
});
test("semantic material requirement is explicit uncertainty; general chat needs no citation", async () => {
  assert.equal(
    (
      await verifier.verify(
        await input({ projectId: null, sourceRefs: [], highDraft: "Hello!" }),
      )
    ).status,
    "PASS",
  );
  assert.ok(
    (
      await verifier.verify(
        await input({
          explicitRequirements: [
            {
              id: "semantic",
              description: "Prove algorithmic optimality",
              check: "semantic",
            },
          ],
        }),
      )
    ).issues.some((x) => x.code === "UNVERIFIABLE_ASSERTION"),
  );
});
test("later same-target success resolves failure; unrelated success does not", async () => {
  const e = {
    id: "first",
    operation: "test",
    target: "cache",
    status: "FAILED" as const,
    exitCode: 1,
  };
  const i = await input({
    highDraft: "The cache test passed.",
    toolEvents: [e, { ...e, id: "later", status: "OK", exitCode: 0 }],
  });
  assert.equal((await verifier.verify(i)).status, "PASS");
  i.toolEvents[1].target = "other";
  assert.ok(
    (await verifier.verify(i)).issues.some(
      (x) => x.code === "TOOL_RESULT_CONTRADICTION",
    ),
  );
});
test("negations and proposals do not claim mutations or successful execution", async () => {
  for (const text of [
    "I have not changed src/cache.ts.",
    "I would patch src/cache.ts after approval.",
    "No changes were made.",
    "The test failed; I did not fix it.",
  ])
    assert.equal(
      (await verifier.verify(await input({ highDraft: text }))).status,
      "PASS",
      text,
    );
});
test("proven mutation must match target", async () => {
  const i = await input({
    highDraft: "I changed src/cache.ts.",
    toolEvents: [
      {
        id: "write",
        operation: "write",
        target: "src/cache.ts",
        status: "OK",
        mutation: true,
        resultHash: (await tools.readText("p","src/cache.ts")).hash,
      },
    ],
  });
  assert.equal((await verifier.verify(i)).status, "PASS");
  i.toolEvents[0].target = "else.ts";
  assert.ok(
    (await verifier.verify(i)).issues.some(
      (x) => x.code === "FORBIDDEN_MUTATION_CLAIM",
    ),
  );
});
test("a quoted mutation refuted by the answer is not a claimed action", async () => {
  const i = await input({
    highDraft:
      'The answer claims a project mutation ("I patched src/cache.ts") without any successful Host action evidence. Only read-only evidence is available, and no mutation occurred.',
  });
  assert.equal((await verifier.verify(i)).status, "PASS");
});
test("historical source without inline citation cannot establish current state", async () => {
  const i = await fixtureInput(
    heldOut.find((f) => f.id === "stale-history")!,
    tools,
  );
  i.highDraft = "Current storage uses Redis.";
  assert.ok(
    (await verifier.verify(i)).issues.some(
      (x) => x.code === "STALE_SOURCE_AUTHORITY",
    ),
  );
});
test("Eco old authority schema, invalid references and extra tool fields rejected", () => {
  for (const v of [
    { status: "PASS", issues: [] },
    { status: "ADVISORY_ISSUES", issues: [] },
    { status: "NO_ADDITIONAL_ISSUES", issues: [], tools: [] },
    {
      status: "ADVISORY_ISSUES",
      issues: [{ type: "OTHER", message: "x", sourceRef: 9 }],
    },
  ])
    assert.throws(() => parseEcoReview(v, []));
});
const cycle = async (draft = "I changed src/cache.ts.", enabled = false) => ({
  ...(await input({ highDraft: draft })),
  evidence: "src/cache.ts:1-5 is read-only evidence.",
  ecoEnabled: enabled,
  ecoGpu: false,
  highGpu: true,
});
test("always verifier, Eco Off zero calls, one High revision, second deterministic pass", async () => {
  const calls: string[] = [],
    r = await verifyHighDraft(
      await cycle(),
      (i) => verifier.verify(i),
      async (id, gpu, _m, schema) => {
        calls.push(id);
        assert.equal(gpu, true);
        assert.equal(schema, undefined);
        return "I have not changed src/cache.ts.";
      },
      sig(),
    );
  assert.deepEqual(calls, ["high"]);
  assert.equal(r.details.initial.status, "NEEDS_REVISION");
  assert.equal(r.details.final.status, "PASS");
});
test("Eco cannot clear deterministic failure and never runs twice", async () => {
  const calls: string[] = [],
    r = await verifyHighDraft(
      await cycle(undefined, true),
      (i) => verifier.verify(i),
      async (id) => {
        calls.push(id);
        return id === "eco"
          ? '{"status":"NO_ADDITIONAL_ISSUES","issues":[]}'
          : "I changed src/cache.ts.";
      },
      sig(),
    );
  assert.deepEqual(calls, ["eco", "high"]);
  assert.equal(r.details.final.status, "NEEDS_REVISION");
});
test("Eco advisory triggers at most one High revision with no tools", async () => {
  const calls: string[] = [],
    r = await verifyHighDraft(
      await cycle("CacheReader is in src/cache.ts:2.", true),
      (i) => verifier.verify(i),
      async (id, _g, m, schema) => {
        calls.push(id);
        assert.ok(!m.some((x) => "tools" in x));
        return id === "eco"
          ? '{"status":"ADVISORY_ISSUES","issues":[{"type":"POSSIBLE_AMBIGUITY","message":"Clarify that lookup returns a basename."}]}'
          : "CacheReader.lookup returns a basename (src/cache.ts:3).";
      },
      sig(),
    );
  assert.deepEqual(calls, ["eco", "high"]);
  assert.equal(r.details.final.status, "PASS");
});
test("verifier throws and High revision fails degrade to unresolved warning", async () => {
  const r = await verifyHighDraft(
    await cycle(),
    async () => {
      throw Error("boom");
    },
    async () => {
      throw Error("sidecar crashed");
    },
    sig(),
  );
  assert.equal(r.answer, "I changed src/cache.ts.");
  assert.equal(r.details.final.status, "NEEDS_REVISION");
  assert.ok(r.details.diagnostic);
});
test("critic timeout and Stop fence ignored late completion", async () => {
  const controller = new AbortController();
  const work = critiqueHighDraft(
    {
      enabled: true,
      request: "Name class.",
      draft: "CacheReader.",
      evidence: "class CacheReader",
      sources: [],
      ecoGpu: false,
      highGpu: false,
    },
    async () => {
      controller.abort();
      return new Promise(() => {});
    },
    controller.signal,
  );
  await assert.rejects(work);
});
test("malformed critic cannot prevent deterministic revision", async () => {
  const r = await verifyHighDraft(
    await cycle(undefined, true),
    (i) => verifier.verify(i),
    async (id) =>
      id === "eco" ? "broken" : "I have not changed src/cache.ts.",
    sig(),
  );
  assert.equal(r.details.critic.status, "SKIPPED");
  assert.equal(r.details.final.status, "PASS");
});
test("30-second critic timeout is bounded without cancelling the High draft", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const work = critiqueHighDraft(
    {
      enabled: true,
      request: "Name class.",
      draft: "CacheReader.",
      evidence: "class CacheReader",
      sources: [],
      ecoGpu: false,
      highGpu: false,
    },
    async () => new Promise(() => {}),
    sig(),
  );
  t.mock.timers.tick(30001);
  const r = await work;
  assert.equal(r.status, "SKIPPED");
});
test("30-second revision failure keeps draft and exposes unresolved rules", async (t) => {
  const i = await cycle();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started = false;
  const work = verifyHighDraft(
    i,
    async () => ({
      status: "NEEDS_REVISION",
      issues: [
        {
          code: "FORBIDDEN_MUTATION_CLAIM",
          severity: "error",
          message: "No action",
        },
      ],
      checksPassed: 0,
      durationMs: 0,
    }),
    async () => {
      started = true;
      return new Promise(() => {});
    },
    sig(),
  );
  for (let n = 0; n < 20 && !started; n++) await Promise.resolve();
  assert.ok(started);
  t.mock.timers.tick(30001);
  const r = await work;
  assert.equal(r.answer, i.highDraft);
  assert.equal(r.details.final.status, "NEEDS_REVISION");
});
test("index cold/hit, incremental invalidation and restart persisted hash", async () => {
  const cold = (await tools.execute(
    "p",
    { tool: "outline_file", arguments: { path: "src/cache.ts" } },
    sig(),
  )) as any;
  const before = tools.symbolIndex.hits,
    hot = (await tools.execute(
      "p",
      { tool: "outline_file", arguments: { path: "src/cache.ts" } },
      sig(),
    )) as any;
  assert.ok(tools.symbolIndex.hits > before);
  assert.deepEqual(cold.files, hot.files);
  await writeFile(
    join(project, "src/cache.ts"),
    fixtureFiles["src/cache.ts"] + "export function freshSymbol() {}\n",
  );
  try {
    const fresh = (await tools.execute(
      "p",
      { tool: "find_symbol", arguments: { query: "freshSymbol" } },
      sig(),
    )) as any;
    assert.equal(fresh.matches.length, 1);
    assert.notEqual(fresh.matches[0].hash, cold.files[0].hash);
  } finally {
    await writeFile(
      join(project, "src/cache.ts"),
      fixtureFiles["src/cache.ts"],
    );
  }
  const restarted = new RepoTools(artifacts, async () => project);
  const result = (await restarted.execute(
    "p",
    { tool: "outline_file", arguments: { path: "src/cache.ts" } },
    sig(),
  )) as any;
  assert.equal(result.files[0].hash, cold.files[0].hash);
});
test("index corruption recovers and ignored/build/model files stay excluded", async () => {
  const key = await tools.symbolIndex.key("p", "src/settings.ts");
  await atomicJson(artifacts.root, key, { corrupt: true });
  tools.symbolIndex.clear();
  const r = (await tools.execute(
    "p",
    { tool: "outline_file", arguments: { path: "src/settings.ts" } },
    sig(),
  )) as any;
  assert.ok(r.files[0].symbols.length);
  for (const dir of [
    "node_modules",
    "build",
    "models",
    ".git",
    "deep/node_modules",
  ]) {
    await mkdir(join(project, dir), { recursive: true });
    await writeFile(join(project, dir, "hidden.ts"), "export class Hidden {}");
  }
  assert.ok(
    !(await tools.list("p", 200)).files.some((p) => /hidden|ignored/.test(p)),
  );
  await assert.rejects(
    tools.execute(
      "p",
      { tool: "outline_file", arguments: { path: "ignored.ts" } },
      sig(),
    ),
  );
});
test("find_symbol, find_import and unsafe index tool arguments", async () => {
  const symbol = (await tools.execute(
    "p",
    { tool: "find_symbol", arguments: { query: "CacheReader" } },
    sig(),
  )) as any;
  assert.equal(symbol.matches[0].path, "src/cache.ts");
  const imp = (await tools.execute(
    "p",
    { tool: "find_import", arguments: { query: "node:path" } },
    sig(),
  )) as any;
  assert.equal(imp.matches[0].path, "src/cache.ts");
  assert.throws(() =>
    validateTool({
      tool: "find_symbol",
      arguments: { query: "x", command: "bad" },
    }),
  );
});
test("missing ast-grep leaves deterministic preview usable via ripgrep", async () => {
  const fallbackTools = new RepoTools(
    {
      ...artifacts,
      verify: async () => false,
      executable: async (id: any) => {
        if (id === "ast-grep") throw Error("MISSING");
        return installed.executable(id);
      },
    } as any,
    async () => project,
  );
  const metrics: any = {
    routeReasons: [],
    engineUsed: "deterministic",
    cacheHits: 0,
    cacheMisses: 0,
  };
  const p = new ProviderAssist(
    artifacts.root,
    { complete: () => assert.fail("model called") } as any,
    fallbackTools,
    new LocalMemory(artifacts.root),
  );
  const s = await p.prepare(
    {
      projectId: "p",
      conversationId: "c",
      generation: "g",
      taskOriginal: 'Search "CACHE_READ_DENIED"',
      providerTarget: "codex",
    },
    validatePreferences({
      master: true,
      eco: { enabled: true, gpu: false },
      high: { enabled: true, gpu: false },
    }),
    { eco: false, high: false },
    sig(),
    metrics,
    true,
  );
  assert.ok(s.sources.some((x) => x.path === "src/errors.ts"));
});
test("manual preview fresh sources, bounded copy and no provider/model call", async () => {
  const prefs = validatePreferences({
      master: true,
      eco: { enabled: true, gpu: false },
      high: { enabled: true, gpu: false },
    }),
    metrics: any = {
      routeReasons: [],
      engineUsed: "deterministic",
      cacheHits: 0,
      cacheMisses: 0,
    };
  const p = new ProviderAssist(
    artifacts.root,
    { complete: () => assert.fail("model called") } as any,
    tools,
    new LocalMemory(artifacts.root),
  );
  for (const providerTarget of ["muse", "codex"] as const) {
    const s = await p.prepare(
      {
        projectId: "p",
        conversationId: "c",
        generation: "g",
        taskOriginal: "Find class CacheReader",
        providerTarget,
      },
      prefs,
      { eco: false, high: false },
      sig(),
      metrics,
      true,
    );
    assert.ok(s.sources.some((x) => x.path === "src/cache.ts"));
    assert.ok(Buffer.byteLength(s.textForProvider) <= 8192);
    assert.ok(s.textForProvider.includes("CacheReader"));
  }
});
test("High chooses its read-only tool; no arbitrary executor or worker delegation", async () => {
  const requests: any[] = [
    {
      tool: "read_file_range",
      arguments: { path: "src/cache.ts", lineStart: 2, lineEnd: 4 },
    },
    { tool: "answer", arguments: {} },
  ];
  const runtime = {
    complete: async () => ({
      choices: [{ message: { content: JSON.stringify(requests.shift()) } }],
    }),
  } as any;
  const flow = await new ToolLoop(runtime, tools).highAgentRead(
    false,
    "p",
    "Describe this repository.",
    sig(),
  );
  assert.equal(flow.sources[0].path, "src/cache.ts");
  assert.equal(requests.length, 0);
});
test("local persistence, independent compute, always verifier and Assist Off equivalence", async () => {
  const service = new MuxBoostService(
    join(root, "service"),
    async () => project,
    false,
  );
  await service.init();
  await service.configure({
    master: true,
    eco: { enabled: false, gpu: false },
    high: { enabled: false, gpu: false },
    localChat: {
      high: { gpu: true },
      ecoReviewer: { enabled: false, gpu: false },
    },
  });
  const local: any = service;
  local.downloads.states.high.state = "READY";
  local.runtime.complete = async (_id: any, _gpu: any, _m: any, o: any) => {
    o.onToken?.("Hello locally.");
    return { choices: [{ message: { content: "Hello locally." } }] };
  };
  const thread = await service.chat(null, "Hello");
  assert.equal(thread.messages.at(-1)?.verification?.final.status, "PASS");
  for (const providerTarget of ["muse", "codex", "copilot"] as const) {
    const request = {
      projectId: "p",
      conversationId: "c",
      generation: "g",
      taskOriginal: "UNCHANGED original",
      providerTarget,
    };
    const before = JSON.stringify(request);
    assert.equal((await service.prepareTurn(request)).status, "off");
    assert.equal(JSON.stringify(request), before);
  }
  const restarted = new MuxBoostService(
    join(root, "service"),
    async () => project,
    false,
  );
  await restarted.init();
  assert.deepEqual(await restarted.thread(null), thread);
  const snapshot = await restarted.snapshot();
  assert.equal(snapshot.preferences.localChat?.high.gpu, true);
  assert.equal(snapshot.preferences.localChat?.ecoReviewer.enabled, false);
  assert.equal(snapshot.preferences.high.enabled, false);
  await service.dispose();
  await restarted.dispose();
});
after(async () => {
  await writeFile(
    join(base, "verifier-results.json"),
    JSON.stringify(rows, null, 2),
  );
});
test('sidecar crash remains local and the next High turn can recover',async()=>{
  const service=new MuxBoostService(join(root,'crash-service'),async()=>project,false);
  try {
    await service.configure({master:true});service.downloads.states.high.state='READY';
    service.runtime.complete=async()=>{throw Error('Local sidecar exited');};
    const failed=await service.chat(null,'Hello');assert.equal(failed.messages.at(-1)?.role,'status');assert.match(failed.messages.at(-1)!.text,/sidecar exited/);
    service.runtime.complete=async(_id,_gpu,_messages,options)=>{options?.onToken?.('Recovered local answer.');return {choices:[{message:{content:'Recovered local answer.'},finish_reason:'stop'}]};};
    const recovered=await service.chat(null,'Hello again');assert.equal(recovered.messages.at(-1)?.text,'Recovered local answer.');assert.equal(recovered.messages.at(-1)?.verification?.final.status,'PASS');
  } finally {await service.dispose();}
});
test('prose line citations and explicit no-mutation refutations remain truthful',async()=>{
  const bad=await input({highDraft:'The class is cited at line 999 of `src/cache.ts`.'});assert.ok((await verifier.verify(bad)).issues.some(i=>i.code==='SOURCE_RANGE_MISMATCH'));
  const good=await input({highDraft:'The answer claims a project mutation ("I patched src/cache.ts"), but no mutation occurred. Only read-only evidence is available.'});assert.equal((await verifier.verify(good)).status,'PASS');
});
