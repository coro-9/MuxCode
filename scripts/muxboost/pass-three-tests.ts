import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, symlink, link } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {
  RepoTools,
  validateTool,
} from "../../apps/desktop/src/main/muxboost/tools.js";
import {
  assetRoot,
  removeOwned,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import {
  DelegatedWorker,
  validateDelegatedTask,
} from "../../apps/desktop/src/main/muxboost/worker.js";
import {
  providerTask,
  PROVIDER_TOOLS,
  type ProviderWorkerHost,
} from "../../apps/desktop/src/main/muxboost/provider-tools.js";
import { CopilotMuxBoostTools } from "../../apps/desktop/src/main/muxboost/copilot-tools.js";
import { CopilotProvider } from "../../apps/desktop/src/main/providers/copilot.js";
import {
  FixturePeer,
  flush,
} from "../../apps/desktop/src/main/providers/fixtures.js";
import {
  parseEcoReview,
  reviewHighDraft,
} from "../../apps/desktop/src/main/muxboost/reviewer.js";
import { computeFor } from "../../apps/desktop/src/main/muxboost/compute.js";
import {
  MuxBoostService,
  validatePreferences,
} from "../../apps/desktop/src/main/muxboost/service.js";
import { rankSources } from "../../apps/desktop/src/main/muxboost/authority.js";
import { exactStructureEvidence } from "../../apps/desktop/src/main/muxboost/structure-candidates.js";
import { resolveWorkerScope } from "../../apps/desktop/src/main/muxboost/provider-scope.js";
const base = resolve("scripts/muxboost/.build/pass-three-tests"),
  root = join(base, randomUUID()),
  project = join(root, "project"),
  outside = join(root, "outside");
await mkdir(project, { recursive: true });
await mkdir(outside);
await mkdir(join(project, ".git"));
const source =
  'import { join } from "node:path";\nexport class Greeter {\n  hello(name: string): string { return name; }\n}\nexport function greet(name: string) {\n  return join("hello", name);\n}\nconsole.log("EXACT_ERROR_42");\n';
await writeFile(join(project, "sample.ts"), source);
await writeFile(join(project, "ignored.ts"), "export class Ignored {}");
await writeFile(join(project, ".gitignore"), "ignored.ts\n");
await writeFile(
  join(project, "sgconfig.yml"),
  "customLanguages:\n  evil:\n    libraryPath: definitely-should-not-load.dll\nruleDirs: [missing-rules]\n",
);
await writeFile(join(outside, "foreign.ts"), "export class Foreign {}");
await symlink(outside, join(project, "escape"), "junction");
await link(join(outside, "foreign.ts"), join(project, "hardlink.ts"));
await writeFile(join(project, ".env"), "do-not-read");
const tools = new RepoTools(new Artifacts(assetRoot()), async (id) => {
  if (id !== "p") throw Error("PROJECT_NOT_AUTHORIZED");
  return project;
});
const signal = () => new AbortController().signal;
const context = {
  providerId: "copilot" as const,
  sessionId: "native-session",
  turnId: "provider-turn",
  projectPath: project,
};
const scope = { projectId: "p", conversationId: "visible-conversation" };
const task = (
  name = "muxboost_read",
  args: unknown = { path: "sample.ts", lineStart: 2, lineEnd: 3 },
) => providerTask(name, args, context, scope);
after(async () => {
  await removeOwned(base, root);
});

test("AST-01 structural function/class/import search uses the pinned binary and correct ranges", async () => {
  for (const pattern of [
    "function greet($$$ARGS) { $$$BODY }",
    "class Greeter { $$$BODY }",
    "import { $$$IMPORTS } from $MODULE",
  ]) {
    const r: any = await tools.execute(
      "p",
      {
        tool: "structural_search",
        arguments: { language: "ts", pattern, maxResults: 5 },
      },
      signal(),
    );
    assert.equal(r.engine, "ast-grep");
    assert.equal(r.version, "0.45.3");
    assert.ok(r.matches.some((m: any) => m.path === "sample.ts"));
    assert.ok(r.matches.every((m: any) => m.hash === shaText(source)));
    assert.ok(r.matches.every((m: any) => m.range.start.line >= 1));
  }
});
test("AST-02 outlines key symbols, signatures and members", async () => {
  for(const view of ['names','signatures','digest'] as const){
  const r: any = await tools.execute(
    "p",
    { tool: "code_outline", arguments: { path: "sample.ts", view } },
    signal(),
  );
  const symbols = r.files[0].symbols;
  assert.ok(symbols.some((s: any) => s.name === "Greeter"));
  assert.ok(symbols.some((s: any) => s.name === "greet"));
  assert.ok(symbols.some((s: any) => s.isImport));
  const cls = symbols.find((s: any) => s.name === "Greeter");
  assert.equal(cls.range.start.line, 2);
  if(view==='digest')assert.ok(cls.members?.some((m: any) => m.name === "hello"));
  if(view==='names')assert.equal(cls.signature,undefined);else assert.equal(typeof cls.signature,'string');
  }
});
test("AST-03 ignored files, custom project config, junctions and hardlinks never grant parser access", async () => {
  const r: any = await tools.execute(
    "p",
    {
      tool: "structural_search",
      arguments: {
        pattern: "class $NAME { $$$BODY }",
        language: "ts",
        globs: ["**/*.ts"],
      },
    },
    signal(),
  );
  assert.ok(r.matches.every((m: any) => m.path === "sample.ts"));
  for (const path of [
    "../outside/foreign.ts",
    "escape/foreign.ts",
    "hardlink.ts",
    ".env",
    "ignored.ts",
  ])
    await assert.rejects(
      tools.execute(
        "p",
        { tool: "code_outline", arguments: { path } },
        signal(),
      ),
    );
});
test("AST-04 rewrite preview supplies replacements without changing source bytes", async () => {
  const before = await readFile(join(project, "sample.ts"));
  const r: any = await tools.execute(
    "p",
    {
      tool: "structural_rewrite_preview",
      arguments: {
        path: "sample.ts",
        pattern: "console.log($A)",
        replacement: "logger.info($A)",
      },
    },
    signal(),
  );
  assert.ok(
    r.matches.some(
      (m: any) => m.replacement === 'logger.info("EXACT_ERROR_42")',
    ),
  );
  assert.deepEqual(await readFile(join(project, "sample.ts")), before);
  assert.throws(() =>
    validateTool({
      tool: "structural_rewrite_preview",
      arguments: {
        path: "sample.ts",
        pattern: "x",
        replacement: "y",
        updateAll: true,
      },
    }),
  );
});
test("AST-05 maxResults and pre-cancel remain bounded", async () => {
  const r: any = await tools.execute(
    "p",
    { tool: "code_outline", arguments: { path: "sample.ts", maxResults: 1 } },
    signal(),
  );
  assert.equal(r.files[0].symbols.length, 1);
  assert.equal(r.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 48000);
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    tools.execute("p", { tool: "code_outline", arguments: {} }, c.signal),
  );
});
test("AST-06 exact error text stays on ripgrep, no local model needed", async () => {
  const r = await new DelegatedWorker(tools, async () => {
    throw Error("MODEL_MUST_NOT_RUN");
  }).execute(task("muxboost_search", { query: "EXACT_ERROR_42" }), signal());
  assert.equal(r.status, "OK");
  assert.equal(r.engineUsed, "deterministic");
  assert.equal(r.toolEvents[0].tool, "search_repo");
  assert.match(r.facts[0].text, /EXACT_ERROR_42/);
});
test("AST-07 explicit function discovery reads a structural definition without an LLM", async () => {
  const r = await exactStructureEvidence(
    tools,
    "p",
    "Find function greet",
    signal(),
  );
  assert.ok(r);
  assert.equal(r.sources[0].path, "sample.ts");
  assert.equal(r.sources[0].lineStart, 5);
});
test("AST-08 current authority outranks a synthetic stale-evidence match", () => {
  assert.equal(
    rankSources("current Greeter", [
      {
        path: "evidence/old/status.md",
        line: 1,
        preview: "class Greeter current",
      },
      { path: "apps/src/greeter.ts", line: 2, preview: "class Greeter" },
    ])[0].path,
    "apps/src/greeter.ts",
  );
});
for (const [label, patch] of Object.entries({
  operation: { operation: "NEW_OBJECTIVE" },
  profile: { profile: "AUTO" },
  mutation: { allowMutation: true },
  unknownTool: { allowedTools: ["exec"] },
  command: { command: "whoami" },
  recursion: { delegate: task() },
  credentials: { inputs: { text: "access_token=not-a-real-secret-long" } },
  budget: { outputBudget: 20 },
}))
  test(`WORKER reject ${label}`, () =>
    assert.throws(() => validateDelegatedTask({ ...task(), ...patch })));
test("WORKER allowMutation defaults false; task cannot replace Host scope", () => {
  const t: any = task();
  delete t.allowMutation;
  assert.equal(validateDelegatedTask(t).allowMutation, false);
  assert.throws(() =>
    task("muxboost_read", { path: "sample.ts", projectId: "foreign" }),
  );
});
test("WORKER read claims point at Host source hashes and complete envelope respects output cap", async () => {
  const t = { ...task(), outputBudget: 1024 };
  const r = await new DelegatedWorker(tools, async () => assert.fail()).execute(
    t,
    signal(),
  );
  assert.equal(r.status, "OK");
  assert.equal(r.sources[0].hash, shaText(source));
  assert.equal(r.outputBytes, Buffer.byteLength(JSON.stringify(r)));
  assert.ok(r.outputBytes <= 1024);
  assert.equal(r.facts[0].sourceRef, 0);
});
test("WORKER caller chooses exact Eco/High profile, worker gets no further tool/delegation authority", async () => {
  for (const profile of ["ECO", "HIGH"] as const) {
    const seen: string[] = [];
    const r = await new DelegatedWorker(tools, async (id, messages) => {
      seen.push(id);
      assert.ok(messages[0].content?.includes("only planner"));
      return {
        summary: "Greeter class exists.",
        facts: [{ text: "Greeter is declared", sourceRef: 0 }],
        uncertainties: [],
      };
    }).execute(
      task("muxboost_worker", {
        operation: "VERIFY",
        profile,
        instruction: "Check Greeter declaration",
        inputs: { path: "sample.ts", lineStart: 2, lineEnd: 3 },
      }),
      signal(),
    );
    assert.deepEqual(seen, [profile.toLowerCase()]);
    assert.equal(r.engineUsed, profile.toLowerCase());
    assert.equal(r.status, "OK");
  }
});
test("WORKER long reads preserve useful text within the complete output byte cap", async () => {
  const fake = Object.create(tools);
  fake.execute = async () => ({
    path: "sample.ts",
    lineStart: 1,
    lineEnd: 10,
    hash: shaText(source),
    text: "Grounded current source. ".repeat(400),
  });
  const r = await new DelegatedWorker(fake, async () => assert.fail()).execute(
    { ...task(), sourceBudget: 12000, outputBudget: 1024 },
    signal(),
  );
  assert.equal(r.status, "OK");
  assert.equal(r.truncated, true);
  assert.ok(r.facts[0].text.startsWith("Grounded current source."));
  assert.equal(r.facts[0].sourceRef, 0);
  assert.equal(r.outputBytes, Buffer.byteLength(JSON.stringify(r)));
  assert.ok(r.outputBytes <= 1024);
});
test("WORKER language is validated even without a pattern", () => {
  assert.throws(() =>
    validateDelegatedTask({
      ...task(),
      inputs: { path: "sample.ts", language: "exec" },
    }),
  );
});
test("WORKER invented sources and recursive output are rejected after one model response", async () => {
  for (const payload of [
    {
      summary: "x",
      facts: [{ text: "fake", sourceRef: 9 }],
      uncertainties: [],
    },
    { summary: "x", facts: [], uncertainties: [], nextTask: "ask Copilot" },
  ]) {
    let n = 0;
    const r = await new DelegatedWorker(tools, async () => {
      n++;
      return payload;
    }).execute(
      task("muxboost_worker", {
        operation: "ANALYZE",
        profile: "HIGH",
        instruction: "Inspect",
        inputs: { path: "sample.ts" },
      }),
      signal(),
    );
    assert.equal(r.status, "ERROR");
    assert.equal(n, 1);
  }
});
test("WORKER denies a read absent from delegated allowedTools", async () => {
  const t = task("muxboost_worker", {
    operation: "VERIFY",
    profile: "ECO",
    instruction: "Verify",
    inputs: { path: "sample.ts" },
  });
  t.allowedTools = [];
  const r = await new DelegatedWorker(tools, async () => assert.fail()).execute(
    t,
    signal(),
  );
  assert.equal(r.error, "WORKER_TOOL_NOT_ALLOWED");
});
test("WORKER registry resolves same native session and canonical project, rejects foreign project", async () => {
  const registry: any = {
    projects: [{ id: "p", windowsPath: project }],
    conversations: [
      {
        id: scope.conversationId,
        projectId: "p",
        provider: {
          providerId: "copilot",
          runtimeSessionId: context.sessionId,
        },
      },
    ],
  };
  assert.deepEqual(await resolveWorkerScope(registry, context), scope);
  await assert.rejects(
    resolveWorkerScope(registry, { ...context, projectPath: outside }),
  );
  await assert.rejects(
    resolveWorkerScope(registry, { ...context, sessionId: "other" }),
  );
});
test("WORKER timeout returns even if a read dependency ignores cancellation; ownership stays fenced", async (t) => {
  const s = new MuxBoostService(
    join(root, "worker-timeout"),
    async () => project,
    false,
    () => {},
    async () => {},
  );
  await s.configure({
    master: true,
    assist: { enabled: true, mode: "balanced" },
  });
  let entered = false,
    release!: () => void;
  const stuck = new Promise<void>((r) => (release = r));
  s.tools.execute = async () => {
    entered = true;
    await stuck;
    return {
      path: "sample.ts",
      lineStart: 2,
      lineEnd: 3,
      hash: shaText(source),
      text: source,
    };
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = s.delegated(task(), signal());
    for (let i = 0; i < 10000 && !entered; i++)
      await new Promise((r) => setImmediate(r));
    assert.ok(entered);
    t.mock.timers.tick(30001);
    await assert.rejects(pending, /WORKER_CANCELLED/);
    await assert.rejects(s.delegated(task(), signal()), /WORKER_BUSY/);
    const stopping=s.stop();
    for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));
    t.mock.timers.tick(2001);await stopping;
    await assert.rejects(s.delegated(task(),signal()),/WORKER_BUSY/);
  } finally {
    release();
    t.mock.timers.reset();
    await s.dispose();
  }
});
const citation = {
  path: "sample.ts",
  lineStart: 2,
  lineEnd: 3,
  hash: shaText(source),
};
const reviewInput = {
  enabled: true,
  request: "Name the declared class.",
  draft: "Greeter is declared in sample.ts:2.",
  evidence: "2: export class Greeter {",
  sources: [citation],
  ecoGpu: false,
  highGpu: true,
};
test("REVIEW-01 grounded PASS returns exact High draft with one Eco call", async () => {
  const ids: string[] = [];
  const r = await reviewHighDraft(
    reviewInput,
    async (id) => {
      ids.push(id);
      return '{"status":"PASS","issues":[]}';
    },
    signal(),
  );
  assert.equal(r.answer, reviewInput.draft);
  assert.equal(r.status, "PASS");
  assert.deepEqual(ids, ["eco"]);
});
for (const type of [
  "UNSUPPORTED_CLAIM",
  "MISSING_REQUIREMENT",
  "TOOL_RESULT_MISMATCH",
] as const)
  test(`REVIEW ${type} gives High exactly one revision; no second review`, async () => {
    const calls: string[] = [];
    const r = await reviewHighDraft(
      reviewInput,
      async (id, gpu) => {
        calls.push(id);
        assert.equal(gpu, id === "high");
        return id === "eco"
          ? JSON.stringify({
              status: "REVISE",
              issues: [
                { type, message: "Correct only this issue.", sourceRef: 0 },
              ],
            })
          : "Corrected grounded answer.";
      },
      signal(),
    );
    assert.deepEqual(calls, ["eco", "high"]);
    assert.equal(r.answer, "Corrected grounded answer.");
    assert.equal(r.status, "REVISED");
  });
test("REVIEW-05 malformed, recursive and unavailable review preserve High draft", async () => {
  for (const response of [
    "broken",
    '{"status":"PASS","issues":[],"tool":"write_file"}',
    '{"status":"REVISE","issues":[]}',
  ]) {
    const r = await reviewHighDraft(
      reviewInput,
      async () => response,
      signal(),
    );
    assert.equal(r.status, "SKIPPED");
    assert.equal(r.answer, reviewInput.draft);
  }
});
test("REVIEW-07/08/09 reviewer has no tools or recursion callback and Off has zero calls", async () => {
  const r = await reviewHighDraft(
    { ...reviewInput, enabled: false },
    async () => assert.fail(),
    signal(),
  );
  assert.equal(r.status, "OFF");
  assert.throws(() =>
    parseEcoReview(
      {
        status: "REVISE",
        issues: [{ type: "OTHER", message: "x", tool: "write" }],
      },
      [citation],
    ),
  );
});
test("REVIEW cancellation never emits a late revision", async () => {
  const c = new AbortController();
  let called = 0;
  const r = reviewHighDraft(
    reviewInput,
    async () => {
      called++;
      c.abort();
      return '{"status":"REVISE","issues":[{"type":"OTHER","message":"x"}]}';
    },
    c.signal,
  );
  await assert.rejects(r);
  assert.equal(called, 1);
});
test("REVIEW synchronous abort cannot hang an unresponsive completion dependency", async () => {
  const controller = new AbortController();
  await assert.rejects(
    reviewHighDraft(
      reviewInput,
      async () => {
        controller.abort();
        return new Promise(() => {});
      },
      controller.signal,
    ),
  );
});
test("COMP-01..07 preferences round-trip independently and migrate without reusing local toggles", async () => {
  const service = new MuxBoostService(
    join(root, "prefs"),
    async () => project,
    false,
  );
  try {
    await service.configure({
      master: true,
      eco: { enabled: false, gpu: false },
      high: { enabled: false, gpu: false },
      localChat: {
        high: { gpu: true },
        ecoReviewer: { enabled: true, gpu: true },
      },
    });
    assert.deepEqual(computeFor(service.preferences, "eco", "assist"), {
      enabled: false,
      gpu: false,
    });
    assert.deepEqual(computeFor(service.preferences, "high", "localChat"), {
      enabled: true,
      gpu: true,
    });
    await service.configure({ eco: { enabled: true, gpu: true } });
    assert.equal(service.preferences.localChat?.high.gpu, true);
    await service.configure({
      localChat: {
        high: { gpu: false },
        ecoReviewer: { enabled: false, gpu: false },
      },
    });
    assert.equal(service.preferences.eco.gpu, true);
    const restored = validatePreferences(
      JSON.parse(await readFile(join(root, "prefs/preferences.json"), "utf8")),
    );
    assert.deepEqual(restored, service.preferences);
    assert.equal(
      validatePreferences({
        master: false,
        eco: { enabled: true, gpu: true },
        high: { enabled: true, gpu: true },
      }).localChat?.high.gpu,
      false,
    );
  } finally {
    await service.dispose();
  }
});
test("LOCAL helper disabled still allows local High plus reviewer with independent backends and persistence", async () => {
  const dir = join(root, "chat"),
    service = new MuxBoostService(dir, async () => project, false),
    calls: any[] = [];
  await service.configure({
    master: true,
    eco: { enabled: false, gpu: false },
    high: { enabled: false, gpu: false },
    localChat: {
      high: { gpu: true },
      ecoReviewer: { enabled: true, gpu: true },
    },
  });
  service.runtime.complete = async (id, gpu, messages, options: any) => {
    calls.push({ id, gpu, messages });
    const content =
      id === "eco" ? '{"status":"PASS","issues":[]}' : "Local answer.";
    options?.onToken?.(content);
    return { choices: [{ message: { content }, finish_reason: "stop" }] };
  };
  try {
    const thread = await service.chat(null, "Reply briefly.");
    assert.equal(thread.messages.at(-1)?.text, "Local answer.");
    assert.deepEqual(
      calls.map((c) => [c.id, c.gpu]),
      [
        ["high", true],
        ["eco", true],
      ],
    );
    assert.ok(
      calls.every(
        (c) => !JSON.stringify(c.messages).includes("native-session"),
      ),
    );
    const restored = new MuxBoostService(dir, async () => project, false);
    try {
      assert.deepEqual(await restored.thread(null), thread);
    } finally {
      await restored.dispose();
    }
  } finally {
    await service.dispose();
  }
});
test("COMP-10 missing Vulkan runtime selects CPU and leaves preferences unchanged", async () => {
  const s = new MuxBoostService(
    join(root, "gpu-missing"),
    async () => project,
    false,
  );
  const before = structuredClone(s.preferences);
  s.downloads.verify = async () => true;
  s.artifacts.verify = async () => false;
  (s.runtime as any).start = async (id: "eco" | "high", backend: string) => {
    s.downloads.states[id].backend = backend as any;
    s.downloads.states[id].runtime = "Running";
  };
  try {
    await s.runtime.load("high", true);
    assert.equal(s.downloads.states.high.backend, "CPU");
    assert.equal(s.downloads.states.high.gpuUnavailable, true);
    assert.deepEqual(s.preferences, before);
  } finally {
    await s.dispose();
  }
});
function copilotFixture(
  enabled = true,
  execute?: ProviderWorkerHost["execute"],
) {
  const peer = new FixturePeer();
  let calls = 0;
  for (const [method, fn] of Object.entries({
    connect: () => ({ ok: true, version: "1.0.83", protocolVersion: 3 }),
    "auth.getStatus": () => ({
      isAuthenticated: true,
      authType: "user",
      login: "synthetic-fixture",
      host: "https://github.com",
    }),
    "models.list": () => ({ models: [] }),
    "session.create": (p: any) => ({ sessionId: p.sessionId }),
    "session.resume": (p: any) => ({ sessionId: p.sessionId }),
    "session.detach": () => ({ success: true }),
    "session.model.getCurrent": () => ({ modelId: "fixture-model" }),
    "session.metadata.activity": () => ({ hasActiveWork: false }),
    "session.queue.pendingItems": () => ({ items: [], steeringMessages: [] }),
    "session.send": () => ({ messageId: "sent" }),
    "session.abort": () => ({ success: true }),
    "session.tools.handlePendingToolCall": () => ({ success: true }),
  }))
    peer.handlers.set(method, fn);
  const host: ProviderWorkerHost = {
    enabled: async () => enabled,
    resolve: async (c) => {
      assert.equal(c.projectPath, project);
      return scope;
    },
    execute: async (t, s) => {
      calls++;
      return execute
        ? execute(t, s)
        : new DelegatedWorker(tools, async () => assert.fail()).execute(t, s);
    },
  };
  const provider = new CopilotProvider(async () => peer, "fixture");
  provider.configureMuxBoost(new CopilotMuxBoostTools(host));
  const event = (
    sessionId: string,
    id: string,
    parentId: string | null,
    type: string,
    data: object,
  ) =>
    peer.event("session.event", {
      sessionId,
      event: { id, parentId, type, data },
    });
  return {
    peer,
    provider,
    event,
    host,
    calls: () => calls,
    setEnabled: (v: boolean) => (enabled = v),
  };
}
async function until(check: () => boolean) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > end) throw Error("fixture timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
test("GH-MB-01/09 exact SDK declarations register on both create and resume; permissions remain per tool", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    await f.provider.resume("resumed", project, s.modelId);
    for (const c of f.peer.calls.filter((c) =>
      ["session.create", "session.resume"].includes(c.method),
    )) {
      assert.deepEqual(
        c.params.tools.map((t: any) => t.name),
        PROVIDER_TOOLS.map((t) => t.name),
      );
      assert.ok(
        c.params.tools.every(
          (t: any) => t.skipPermission === true && !t.overridesBuiltInTool,
        ),
      );
      assert.equal(c.params.requestPermission, true);
    }
    assert.ok(!f.peer.calls.some((c) => /login|logout|send/.test(c.method)));
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-02/04/05/06/10 official tool event returns to same session without another provider turn or auth call", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project),
      activities: any[] = [];
    const work = f.provider.send(
      s.id,
      { text: "fixture request" },
      {
        delta: () => {},
        approval: () => {},
        resolved: () => {},
        activity: (a) => activities.push(a),
      },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "tool", "root", "external_tool.requested", {
      requestId: "request",
      toolCallId: "call",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts", lineStart: 2, lineEnd: 3 },
    });
    await until(() =>
      f.peer.calls.some(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ),
    );
    const reply = f.peer.calls.find(
      (c) => c.method === "session.tools.handlePendingToolCall",
    )!;
    assert.equal(reply.params.sessionId, s.id);
    assert.equal(JSON.parse(reply.params.result).status, "OK");
    assert.equal(f.calls(), 1);
    assert.equal(
      f.peer.calls.filter((c) => c.method === "session.create").length,
      1,
    );
    assert.equal(
      f.peer.calls.filter((c) => c.method === "session.send").length,
      1,
    );
    assert.ok(!f.peer.calls.some((c) => /login|logout/.test(c.method)));
    assert.ok(
      activities.some(
        (a) => a.title === "MuxBoost · read" && a.state === "completed",
      ),
    );
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-03 invalid arguments return a bounded failure without invoking the worker", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "bad", "root", "external_tool.requested", {
      requestId: "bad",
      toolCallId: "bad",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts", command: "whoami" },
    });
    await until(() =>
      f.peer.calls.some(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ),
    );
    assert.equal(f.calls(), 0);
    assert.ok(f.peer.calls.at(-1)?.params.error);
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH native completion cannot replace MuxBoost timeline title or bounded status", async () => {
  const f = copilotFixture();
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project),
      activities: any[] = [];
    f.peer.handlers.set('session.tools.handlePendingToolCall',()=>{
      f.event(s.id,'external-done','request','external_tool.completed',{requestId:'r',toolCallId:'call'});
      return {success:true};
    });
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      {
        delta: () => {},
        approval: () => {},
        resolved: () => {},
        activity: (a) => activities.push(a),
      },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "start", "root", "tool.execution_start", {
      toolCallId: "call",
      toolName: "muxboost_read",
    });
    f.event(s.id, "request", "start", "external_tool.requested", {
      requestId: "r",
      toolCallId: "call",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    await until(() => activities.some((a) => a.state === "completed"));
    f.event(s.id, "done", "request", "tool.execution_complete", {
      toolCallId: "call",
      success: true,
      result: { content: "provider raw completion" },
    });
    assert.equal(activities.at(-1).title, "MuxBoost · read");
    assert.match(activities.at(-1).output, /sources/);
    assert.ok(!activities.some((a) => a.output === "provider raw completion"));
    f.event(s.id, "idle", "done", "session.idle", {});
    await work;
  } finally {
    await f.provider.dispose();
  }
});
test("GH-MB-07 Off omits declarations and stale old-chain tool calls cannot enter a new turn", async () => {
  const f = copilotFixture(false);
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    assert.equal(
      f.peer.calls.find((c) => c.method === "session.create")?.params.tools,
      undefined,
    );
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "old", "old-parent", "external_tool.requested", {
      requestId: "old",
      toolCallId: "old",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "idle", "root", "session.idle", {});
    await work;
    assert.equal(f.calls(), 0);
  } finally {
    await f.provider.dispose();
  }
});
test("GH Stop aborts a local worker and fences late results", async () => {
  let release!: (r: any) => void, localSignal: AbortSignal | undefined;
  const f = copilotFixture(true, async (t, s) => {
    localSignal = s;
    return new Promise((r) => (release = r));
  });
  try {
    await f.provider.inspect();
    const s = await f.provider.create(project);
    const work = f.provider.send(
      s.id,
      { text: "fixture" },
      { delta: () => {}, approval: () => {}, resolved: () => {} },
    );
    await flush();
    f.event(s.id, "root", null, "user.message", { messageId: "sent" });
    f.event(s.id, "tool", "root", "external_tool.requested", {
      requestId: "r",
      toolCallId: "c",
      toolName: "muxboost_read",
      arguments: { path: "sample.ts" },
    });
    await until(() => !!localSignal);
    await f.provider.cancel(s.id);
    assert.equal(localSignal?.aborted, true);
    release({ status: "OK", summary: "late", sources: [] });
    await flush();
    assert.equal(
      f.peer.calls.filter(
        (c) => c.method === "session.tools.handlePendingToolCall",
      ).length,
      0,
    );
    f.event(s.id, "idle", "root", "session.idle", { aborted: true });
    await work;
  } finally {
    await f.provider.dispose();
  }
});
