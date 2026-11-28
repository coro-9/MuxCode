import {
  assetRoot,
  atomicJson,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { MuxBoostService } from "../../apps/desktop/src/main/muxboost/service.js";
import { ToolLoop } from "../../apps/desktop/src/main/muxboost/tool-loop.js";
import { TOOL_CALL_MODE } from "../../apps/desktop/src/main/muxboost/protocol.js";
import { readFile } from "node:fs/promises";
const root = assetRoot();
const resolveProject = async (id: string) => {
  if (id !== "muxboost-dev-workspace") throw Error("project");
  return process.cwd();
};
const service = new MuxBoostService(root, resolveProject, false, (e) => {
  if (e.type === "tool") console.log(e.tool, e.status);
});
const report: any = {
  at: new Date().toISOString(),
  cpu: [],
  gpu: [],
  toolMode: TOOL_CALL_MODE,
};
let saved: any;
process.once("exit", () => service.runtime.killOnExit());
try {
  await service.init();
  saved = structuredClone(service.preferences);
  await service.configure({
    master: true,
    eco: { enabled: true, gpu: false },
    high: { enabled: true, gpu: false },
  });
  for (const id of ["eco", "high"] as const) {
    console.log("CPU benchmark", id);
    const metrics = structuredClone(await service.benchmark(id));
    report.cpu.push({
      id,
      backend: service.downloads.states[id].backend,
      metrics,
    });
    console.log(JSON.stringify(report.cpu.at(-1)));
    await service.runtime.unload();
  }
  for (const id of ["eco", "high"] as const) {
    await service.configure({ [id]: { enabled: true, gpu: true } });
    console.log("GPU benchmark", id);
    try {
      const metrics = structuredClone(await service.benchmark(id));
      report.gpu.push({
        id,
        backend: service.downloads.states[id].backend,
        unavailable: service.downloads.states[id].gpuUnavailable,
        metrics,
      });
      console.log(JSON.stringify(report.gpu.at(-1)));
    } catch (e) {
      report.gpu.push({ id, error: String(e) });
    }
    await service.runtime.unload();
  }
  await service.configure({
    eco: { enabled: true, gpu: false },
    high: { enabled: true, gpu: false },
  });
  console.log("Eco Repo Scout");
  const assist = await service.assist({
    projectId: "muxboost-dev-workspace",
    task: "Find where the MuxCode product name is defined.",
    preferredProfile: "eco",
  });
  report.assist = {
    sources: assist.scout.selectedSources,
    summary: assist.scout.summary,
    contextBytes: Buffer.byteLength(assist.contextPack),
  };
  console.log(JSON.stringify(report.assist));
  console.log("Compressor");
  report.compressor = await service.compressToolOutput({
    task: "Summarize the build failure.",
    text: Array(50)
      .fill(
        "PASS compilation: 42 checks. src/main.ts:12 ERROR missing import. Exit code 1.",
      )
      .join("\n"),
    maxSummaryChars: 700,
  });
  await service.runtime.unload();
  console.log("High standalone chat");
  const plain = await service.chat(null, "Reply with exactly: LOCAL_OK");
  report.localChat = plain.messages.at(-1);
  console.log("High repository chat");
  const chat = await service.chat(
    "muxboost-dev-workspace",
    "Find where the MuxCode product name is defined.",
  );
  report.repoChat = chat.messages.at(-1);
  report.contextPreview = await service.preview(
    "muxboost-dev-workspace",
    "Find where the MuxCode product name is defined.",
  );
  const user = chat.messages.filter((m) => m.role === "user").at(-1)!;
  report.memory = await service.remember(
    "muxboost-dev-workspace",
    user.id,
    "USER_REQUIREMENT",
  );
  console.log("BENCHMARK_COMPLETE");
} catch (e) {
  report.failure = String(e);
  console.error(e);
  process.exitCode = 1;
} finally {
  await service.stop();
  if (saved) await service.configure(saved);
  await service.dispose();
  await atomicJson(root, "logs/benchmarks.json", report);
}
