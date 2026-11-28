import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assetRoot } from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { MuxBoostService } from "../../apps/desktop/src/main/muxboost/service.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
const root = resolve(
  "scripts/muxboost/.build/pass-two-performance",
  String(Date.now()),
);
await mkdir(root, { recursive: true });
const assets = assetRoot(),
  downloads = new ModelDownloads(assets),
  runtime = new LocalRuntime(assets, new Artifacts(assets), downloads);
const turn = {
  projectId: "fixture",
  conversationId: "visible",
  user: { id: "u", text: "Do not change provider history.\nWhich backend?" },
  assistant: {
    id: "a",
    text: "Decision: use CPU.\nFact: codexQuota is a source function.\nCurrent state: build = beta.7",
  },
};
const service = new MuxBoostService(
  root,
  async () => root,
  false,
  () => {},
  async () => {},
  async () => turn,
);
// Only the test supplies verified immutable assets; preferences/memory stay in the disposable fixture root.
Object.assign(service, { runtime, downloads });
process.once("exit", () => runtime.killOnExit());
const results: any = {};
try {
  await service.configure({
    master: true,
    eco: { enabled: true, gpu: false },
    high: { enabled: true, gpu: false },
  });
  await runtime.load("high", false);
  results.highResidentBefore = runtime.model;
  let inferenceStarted = false;
  const complete = runtime.complete.bind(runtime);
  runtime.complete = async (...args: Parameters<typeof complete>) => {
    inferenceStarted = true;
    return complete(...args);
  };
  const start = performance.now();
  await service.refreshVisibleTurn({
    projectId: turn.projectId,
    conversationId: turn.conversationId,
    userMessageId: turn.user.id,
    assistantMessageId: turn.assistant.id,
  });
  results.visibleCompletionHookMs = performance.now() - start;
  results.returnedBeforeInference = !inferenceStarted;
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const snapshot = await service.snapshot();
    if (snapshot.memoryRefresh) {
      results.memory = snapshot.memoryRefresh;
      break;
    }
  }
  results.residentAfter = runtime.model;
  results.items = (await service.memory.items()).map((m) => ({
    category: m.category,
    text: m.text,
    sourceCount: m.sources.length,
  }));
  if (
    results.memory?.state !== "complete" ||
    results.items.length !== 5 ||
    !results.returnedBeforeInference ||
    results.residentAfter !== "eco"
  )
    throw Error("MEMORY_PERFORMANCE_ACCEPTANCE");
  console.log(JSON.stringify(results));
} catch (e) {
  results.error = String(e);
  console.error(e);
  process.exitCode = 1;
} finally {
  await service.dispose();
  results.ownedProcessStopped = runtime.pid === undefined;
  await writeFile(
    resolve("scripts/muxboost/.build/pass-two-performance.json"),
    JSON.stringify(results, null, 2),
  );
}
