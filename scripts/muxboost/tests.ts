import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, symlink, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import {
  downloadPinned,
  allowedDownloadUrl,
  ModelDownloads,
} from "../../apps/desktop/src/main/muxboost/downloads.js";
import {
  Artifacts,
  zipEntries,
} from "../../apps/desktop/src/main/muxboost/artifacts.js";
import {
  atomicJson,
  assetRoot,
  owned,
  projectPath,
  removeOwned,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import {
  RepoTools,
  validateTool,
} from "../../apps/desktop/src/main/muxboost/tools.js";
import { parseNativeCall } from "../../apps/desktop/src/main/muxboost/protocol.js";
import {
  LocalMemory,
  SummaryCache,
  LocalChats,
  validateMemoryItem,
} from "../../apps/desktop/src/main/muxboost/memory.js";
import { buildContextPack } from "../../apps/desktop/src/main/muxboost/context.js";
import {
  MuxBoostService,
  entitlement,
} from "../../apps/desktop/src/main/muxboost/service.js";
import {
  cpuProfile,
  LocalRuntime,
} from "../../apps/desktop/src/main/muxboost/runtime.js";
import { redactSecrets } from "../../apps/desktop/src/main/muxboost/safety.js";
const root = resolve("scripts/muxboost/.build/tests", randomUUID());
await mkdir(root, { recursive: true });
const project = join(root, "project"),
  outside = join(root, "outside");
await mkdir(project);
await mkdir(outside);
await writeFile(
  join(project, "identity.ts"),
  "export const PRODUCT_NAME = 'MuxCode';\n// line two\n",
);
await writeFile(join(project, ".env"), "TOKEN=private");
await writeFile(join(outside, "secret.txt"), "outside secret");
const artifacts = new Artifacts(assetRoot()),
  tools = new RepoTools(artifacts, async (id) => {
    if (id !== "authorized") throw Error("PROJECT_NOT_AUTHORIZED");
    return project;
  });
const originalFetch = globalThis.fetch;
const payload = "GGUFfixture payload";
const bytes = Buffer.byteLength(payload);
const options = {
  root,
  path: "downloads/model.gguf",
  url: "https://huggingface.co/public/test",
  bytes,
  sha256: shaText(payload),
  gguf: true,
  signal: new AbortController().signal,
};
function mock(body: string, headers: Record<string, string> = {}): void {
  globalThis.fetch = async () =>
    new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(Buffer.byteLength(body)),
        ...headers,
      },
    });
}

test("MB-DL-03/05 hash rejection preserves an existing complete file, then retry succeeds", async () => {
  await mkdir(join(root, "downloads"));
  await writeFile(join(root, "downloads/model.gguf"), "old verified model");
  mock(payload);
  await assert.rejects(
    downloadPinned({ ...options, sha256: "0".repeat(64) }),
    /HASH_MISMATCH/,
  );
  assert.equal(
    await readFile(join(root, "downloads/model.gguf"), "utf8"),
    "old verified model",
  );
  await assert.rejects(stat(join(root, "downloads/model.gguf.partial")));
  await downloadPinned(options);
  assert.equal(
    await readFile(join(root, "downloads/model.gguf"), "utf8"),
    payload,
  );
  globalThis.fetch = originalFetch;
});
test("MB-DL-04 cancel cannot publish a partial file", async () => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("GGUF"));
          timer = setTimeout(() => controller.abort(), 20);
        },
        cancel() {
          clearTimeout(timer);
        },
      }),
      {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(bytes),
        },
      },
    );
  await assert.rejects(
    downloadPinned({
      ...options,
      path: "downloads/cancel.gguf",
      signal: controller.signal,
    }),
  );
  await assert.rejects(stat(join(root, "downloads/cancel.gguf")));
  await assert.rejects(stat(join(root, "downloads/cancel.gguf.partial")));
  globalThis.fetch = originalFetch;
});
test("MB-DL-07 official HTTPS allowlist, path escape and insufficient disk fail closed", async () => {
  assert(allowedDownloadUrl("https://us.aws.cdn.hf.co/file"));
  for (const url of [
    "http://huggingface.co/x",
    "https://huggingface.co.evil.invalid/x",
    "https://user:pass@huggingface.co/x",
    "https://github.com:444/x",
    "file:///x",
  ])
    assert(!allowedDownloadUrl(url));
  await assert.rejects(owned(root, "../escape"), /PATH/);
  await assert.rejects(
    downloadPinned({ ...options, bytes: Number.MAX_SAFE_INTEGER }),
    /DISK_SPACE/,
  );
});
test("MB-DL HTML, non-GGUF and truncated body never publish", async () => {
  mock(payload, { "content-type": "text/html" });
  await assert.rejects(
    downloadPinned({ ...options, path: "downloads/html.gguf" }),
    /CONTENT_MISMATCH/,
  );
  mock("HTMLfixture payload");
  await assert.rejects(
    downloadPinned({
      ...options,
      path: "downloads/html.gguf",
      sha256: shaText("HTMLfixture payload"),
    }),
    /NOT_GGUF/,
  );
  mock("GGUF", { "content-length": String(bytes) });
  await assert.rejects(
    downloadPinned({ ...options, path: "downloads/short.gguf" }),
    /SIZE_MISMATCH/,
  );
  globalThis.fetch = originalFetch;
});
test("MB-DL interrupted stream cleans partial and preserves old model", async () => {
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("GGUF"));
          c.error(Error("interrupted"));
        },
      }),
      { headers: { "content-type": "application/octet-stream" } },
    );
  await assert.rejects(downloadPinned(options), /interrupted/);
  assert.equal(
    await readFile(join(root, "downloads/model.gguf"), "utf8"),
    payload,
  );
  globalThis.fetch = originalFetch;
});
test("MB-RT-01 profiles remain small, one request slot configured in supervisor", () => {
  assert.equal(cpuProfile("eco").threads, 1);
  assert.equal(cpuProfile("eco").batchThreads, 1);
  assert.equal(cpuProfile("eco").context, 2048);
  assert.equal(cpuProfile("eco").idleMs, 300000);
  assert.equal(cpuProfile("high").idleMs, 120000);
  assert(cpuProfile("high").threads <= 8);
});
test("MB-RT missing model stays not installed; corrupt local asset cannot be executed", async () => {
  const downloads = new ModelDownloads(join(root, "absent"));
  assert.equal(await downloads.verify("eco"), false);
  assert.equal(downloads.states.eco.state, "NOT_INSTALLED");
  assert.equal(await new Artifacts(root).verify("ripgrep"), false);
  await assert.rejects(
    new Artifacts(root).executable("cpu"),
    /missing or corrupt/,
  );
});
test("MB-TL-01/02/03 actual app-owned ripgrep search/list/read", async () => {
  const search = (await tools.execute("authorized", {
    tool: "search_repo",
    arguments: { query: "PRODUCT_NAME" },
  })) as any;
  assert.equal(search.matches[0].path, "identity.ts");
  assert.equal(search.matches[0].line, 1);
  const list = await tools.list("authorized");
  assert(list.files.includes("identity.ts"));
  assert(!list.files.includes(".env"));
  const read = await tools.read("authorized", "identity.ts", 1, 2);
  assert.match(read.text, /MuxCode/);
  assert.equal(read.hash.length, 64);
});
test("MB-TL-04 traversal, foreign absolute paths, credentials and junction escape rejected", async () => {
  for (const path of [
    "../outside/secret.txt",
    join(outside, "secret.txt"),
    ".env",
    "identity.ts:stream",
  ])
    await assert.rejects(tools.read("authorized", path));
  await assert.rejects(
    tools.read("foreign", "identity.ts"),
    /PROJECT_NOT_AUTHORIZED/,
  );
  await symlink(outside, join(project, "link"), "junction");
  await assert.rejects(
    tools.read("authorized", "link/secret.txt"),
    /LINK_ESCAPE/,
  );
  await assert.rejects(owned(project, "link", "file"), /LINK/);
});
test("MB-TL-05 only schema-validated single allowed tools; prose never executes", () => {
  for (const value of [
    { tool: "shell", arguments: { command: "whoami" } },
    { tool: "search_repo", arguments: { query: "name", command: "whoami" } },
    {
      tool: "read_file_range",
      arguments: { path: "x", lineStart: 1, lineEnd: 900 },
    },
  ])
    assert.throws(() => validateTool(value));
  assert.equal(
    parseNativeCall({ content: 'run search_repo({query:"x"})' }),
    null,
  );
  assert.throws(() =>
    parseNativeCall({
      tool_calls: [
        {
          id: "x",
          type: "function",
          function: { name: "shell", arguments: "{}" },
        },
      ],
    }),
  );
  assert.throws(() => parseNativeCall({ tool_calls: [{}, {}] }));
});
test("MB-MEM-01 sourced user item persists with source hash", async () => {
  const memory = new LocalMemory(root);
  const item = await memory.addEvidence({
    projectId: "authorized",
    conversationId: "visible",
    category: "USER_REQUIREMENT",
    text: "Keep this local.",
    sources: [{ messageId: "m1", hash: shaText("Keep this local.") }],
    origin: "visible-evidence",
  });
  assert.equal(
    (await new LocalMemory(root).snapshot("authorized", "visible"))[0].id,
    item.id,
  );
});
test("MB-MEM-02 model inference cannot silently become fact", () => {
  assert.throws(() =>
    validateMemoryItem({
      id: "x",
      projectId: "p",
      conversationId: "c",
      category: "FACT",
      text: "guess",
      sources: [],
      origin: "LOCAL_MODEL_INFERENCE",
      createdAt: "now",
      updatedAt: "now",
    }),
  );
});
test("MB-MEM-03 cache invalidates changed file hash and model identity", async () => {
  const cache = new SummaryCache(root);
  const source = {
    path: "identity.ts",
    lineStart: 1,
    lineEnd: 2,
    hash: shaText("a"),
  };
  await cache.put("authorized", source, "A summary");
  assert(await cache.get("authorized", source));
  assert.equal(
    await cache.get("authorized", { ...source, hash: shaText("b") }),
    null,
  );
  assert.equal(
    await new SummaryCache(root, "high").get("authorized", source),
    null,
  );
});
test("MB-MEM-04 clearing memory leaves local conversation bytes intact", async () => {
  const chats = new LocalChats(root);
  const chat = await chats.load("authorized");
  chat.messages.push({
    id: "m1",
    role: "user",
    text: "Preserve this.",
    at: new Date().toISOString(),
  });
  await chats.save(chat);
  await new LocalMemory(root).clear();
  assert.equal(
    (await chats.load("authorized")).messages[0].text,
    "Preserve this.",
  );
});
test("MB-MEM corruption isolated and preserved until explicit clear", async () => {
  await atomicJson(root, "memory/session.json", {
    version: 1,
    items: [{ bad: true }],
  });
  const memory = new LocalMemory(root);
  assert.deepEqual(await memory.items(), []);
  assert(memory.error);
  await assert.rejects(
    memory.addEvidence({
      projectId: "p",
      conversationId: "c",
      category: "FACT",
      text: "x",
      sources: [{ messageId: "m", hash: shaText("x") }],
      origin: "visible-evidence",
    }),
    /corrupt/,
  );
  assert((await new LocalChats(root).load("authorized")).messages.length);
  await memory.clear();
});
test("MB-CTX-01/02 bounded pack keeps complete source references", () => {
  const source = {
    path: "identity.ts",
    lineStart: 1,
    lineEnd: 2,
    hash: shaText("source"),
  };
  const pack = buildContextPack({
    task: "Find product identity",
    memory: [],
    scout: {
      task: "x",
      selectedSources: [source],
      summary: "summary",
      openQuestions: Array(100).fill("q".repeat(400)),
      generatedAt: "now",
    },
    maxBytes: 2000,
  });
  assert(Buffer.byteLength(pack) <= 2000);
  assert(pack.includes(source.hash));
  assert(pack.includes("identity.ts:1-2"));
});
test("MB-CTX-03/04 only local explicit fields, credentials redacted, preview has no cloud send", () => {
  const pack = buildContextPack({
    task: "x",
    memory: [],
    providerReasoning: "hidden",
    providerCredentials: "secret",
  } as any);
  assert(!pack.includes("hidden"));
  assert(!pack.includes("secret"));
  assert(pack.includes("No automatic cloud send"));
  assert.equal(redactSecrets("gho_abcdefghijklmnopqrstuvwx"), "[redacted]");
  assert(
    !redactSecrets("refresh_token=secret-value-123").includes("secret-value"),
  );
});
test("MB-CORE-01/03/04 FREE10 capability preserves master Off and model readiness without invoking providers", async () => {
  const service = new MuxBoostService(
    join(root, "off"),
    async () => project,
    false,
  );
  await service.init();
  await assert.rejects(service.load("eco"), /off/);
  assert(!service.runtime.pid);
  await service.dispose();
  assert.equal(entitlement(true).source, "free-local");
  assert.deepEqual(entitlement(true), entitlement(false));
  const prod = new MuxBoostService(
    join(root, "prod"),
    async () => project,
    true,
  );
  // Free capability is not installation or launch authority. This fresh
  // synthetic store contains no model and cannot start inference.
  prod.downloads.verify = async () => false;
  await assert.rejects(prod.configure({ master: true }), /not installed and verified/);
  assert.equal(prod.preferences.master, true);
  assert(!prod.runtime.pid);
  await prod.dispose();
});
test("MB-UI-04 preferences retain independent GPU choices", async () => {
  const service = new MuxBoostService(
    join(root, "prefs"),
    async () => project,
    false,
  );
  await service.configure({ eco: { enabled: true, gpu: true } });
  assert(service.preferences.eco.gpu);
  assert(!service.preferences.high.gpu);
  await service.configure({ high: { enabled: false, gpu: false } });
  assert(service.preferences.eco.gpu);
  await service.dispose();
  const reopened = new MuxBoostService(
    join(root, "prefs"),
    async () => project,
    false,
  );
  await reopened.init();
  assert(reopened.preferences.eco.gpu);
  assert(!reopened.preferences.high.enabled);
  await reopened.dispose();
});
test("MB-UI-06 remove model touches only its owned directory", async () => {
  const downloads = new ModelDownloads(join(root, "remove"));
  await mkdir(join(root, "remove/models/eco"), { recursive: true });
  await mkdir(join(root, "remove/models/high"), { recursive: true });
  await writeFile(join(root, "remove/models/high/marker"), "keep");
  await downloads.remove("eco");
  assert.equal(
    await readFile(join(root, "remove/models/high/marker"), "utf8"),
    "keep",
  );
});
test("Artifact ZIP malformed payload rejected", () =>
  assert.throws(() => zipEntries(Buffer.from("not a zip"))));
test("Fixture cleanup remains in the verified workspace test root", async () => {
  globalThis.fetch = originalFetch;
  assert(root.startsWith(resolve("scripts/muxboost/.build/tests")));
  await removeOwned(resolve("scripts/muxboost/.build/tests"), root);
});
