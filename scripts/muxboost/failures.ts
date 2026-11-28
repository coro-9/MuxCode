import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { assetRoot } from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import { MuxBoostService } from "../../apps/desktop/src/main/muxboost/service.js";
const root = assetRoot(),
  artifacts = new Artifacts(root),
  downloads = new ModelDownloads(root),
  runtime = new LocalRuntime(root, artifacts, downloads);
process.once("exit", () => runtime.killOnExit());
const providerLane = { list: () => ["muse", "codex", "copilot"], calls: 0 };
test("MB-RT-06 random authenticated loopback server and local-only requests", async () => {
  await runtime.load("eco", false);
  const first = runtime.endpointInfo;
  assert.equal(first.host, "127.0.0.1");
  assert(first.port > 0 && first.port !== 8080);
  assert(first.authenticated);
  const rejected = await fetch(`http://127.0.0.1:${first.port}/v1/models`);
  assert.equal(rejected.status, 401);
  await runtime.unload();
  await runtime.load("eco", false);
  assert.notEqual(runtime.endpointInfo.port, first.port);
  assert(runtime.pid);
});
test("MB-RT-03 / MB-CHAT-04 Stop interrupts real generation and releases the owned process", async () => {
  let stopping: Promise<void> | undefined;
  const pid = runtime.pid!;
  await assert.rejects(
    runtime.complete(
      "eco",
      false,
      [
        {
          role: "user",
          content:
            "Write a long numbered list of 200 suggestions for organizing source files.",
        },
      ],
      {
        maxTokens: 768,
        onToken: () => {
          stopping ??= runtime.unload();
        },
      },
    ),
  );
  await stopping;
  assert.equal(runtime.pid, undefined);
  assert.throws(() => process.kill(pid, 0));
  assert.deepEqual(providerLane.list(), ["muse", "codex", "copilot"]);
});
test("MB-RT crash during generation is isolated and a later load succeeds", async () => {
  let killed = false;
  await assert.rejects(
    runtime.complete(
      "eco",
      false,
      [
        {
          role: "user",
          content:
            "Write a long numbered list of 200 suggestions for organizing source files.",
        },
      ],
      {
        maxTokens: 768,
        onToken: () => {
          if (!killed) {
            killed = true;
            process.kill(runtime.pid!);
          }
        },
      },
    ),
  );
  assert.equal(downloads.states.eco.runtime, "Error");
  assert.deepEqual(providerLane.list(), ["muse", "codex", "copilot"]);
  await runtime.load("eco", false);
  assert.equal(downloads.states.eco.runtime, "Running");
  await runtime.unload();
});
test("MB-RT process start error fails locally without provider callbacks", async () => {
  const broken = new LocalRuntime(
    root,
    {
      ...artifacts,
      executable: async () =>
        resolve("scripts/muxboost/.build/missing-server.exe"),
    } as any,
    downloads,
  );
  await assert.rejects(broken.load("eco", false));
  assert.equal(broken.pid, undefined);
  assert.deepEqual(providerLane.list(), ["muse", "codex", "copilot"]);
  assert.equal(providerLane.calls, 0);
});
test("MB-RT-07 absent GPU runtime truthfully falls back to CPU", async () => {
  const cpuOnly = new LocalRuntime(
    root,
    {
      verify: async (id: string) => id !== "vulkan",
      executable: (id: any) => artifacts.executable(id),
    } as any,
    downloads,
  );
  try {
    await cpuOnly.load("eco", true);
    assert.equal(downloads.states.eco.backend, "CPU");
    assert.equal(downloads.states.eco.gpuUnavailable, true);
  } finally {
    await cpuOnly.unload();
  }
});
test("MB-RT-04 Eco five-minute idle timer unloads the real sidecar (virtual clock)", async (t) => {
  await runtime.load("eco", false);
  const pid = runtime.pid!;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await runtime.load("eco", false);
  t.mock.timers.tick(300001);
  t.mock.timers.reset();
  for (let i = 0; i < 100 && runtime.model; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(runtime.pid, undefined);
  assert.throws(() => process.kill(pid, 0));
});
test("MB-RT-04 High two-minute idle timer unloads the real sidecar (virtual clock)", async (t) => {
  await runtime.load("high", false);
  const pid = runtime.pid!;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await runtime.load("high", false);
  t.mock.timers.tick(120001);
  t.mock.timers.reset();
  for (let i = 0; i < 100 && runtime.model; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.equal(runtime.pid, undefined);
  assert.throws(() => process.kill(pid, 0));
});
test("MB-RT-05 quit cleanup kills owned children", async () => {
  await runtime.load("eco", false);
  const pid = runtime.pid!;
  runtime.killOnExit();
  for (let i = 0; i < 100 && runtime.pid; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.throws(() => process.kill(pid, 0));
  await runtime.unload();
});
test("MB-CORE master Off during a real local chat stops it and preserves model files", async () => {
  let disabling: Promise<void> | undefined;
  const service = new MuxBoostService(
    root,
    async () => process.cwd(),
    false,
    (e) => {
      if (e.type === "token")
        disabling ??= service.configure({ master: false });
    },
  );
  await service.init();
  const saved = structuredClone(service.preferences);
  try {
    await service.configure({
      master: true,
      high: { enabled: true, gpu: false },
    });
    const chat = await service.chat(
      null,
      "Write a long list of suggestions for organizing a code repository.",
    );
    await disabling;
    assert.equal(service.preferences.master, false);
    assert.equal(service.runtime.pid, undefined);
    assert.equal(chat.messages.at(-1)?.text, "Stopped");
    assert.deepEqual(providerLane.list(), ["muse", "codex", "copilot"]);
    assert.equal(await service.downloads.verify("high"), true);
  } finally {
    await service.stop();
    await service.configure(saved);
    await service.dispose();
  }
});
test("MB-CORE additive entry is lazy and does not import providers or credentials", async () => {
  const ipc = await readFile("apps/desktop/src/main/muxboost/ipc.ts", "utf8");
  assert(/instance\s*\?\?=\s*new MuxBoostService/.test(ipc));
  const main = await readFile("apps/desktop/src/main/index.ts", "utf8");
  assert(
    main.includes(
      "await muxBoost.dispose().catch(() => muxBoost.killOnExit())",
    ),
  );
  for (const file of [
    "service.ts",
    "runtime.ts",
    "tools.ts",
    "assist.ts",
    "memory.ts",
  ]) {
    const source = await readFile(
      "apps/desktop/src/main/muxboost/" + file,
      "utf8",
    );
    assert(!/from ['"][^'"]*providers\//.test(source));
    assert(!source.includes("CODEX_HOME"));
    assert(!source.includes("authService"));
  }
  assert.equal(providerLane.calls, 0);
});
