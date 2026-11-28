import { MuxBoostService } from "../../apps/desktop/src/main/muxboost/service.js";
import {
  assetRoot,
  atomicJson,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
const root = assetRoot(),
  service = new MuxBoostService(root, async () => process.cwd(), false);
let saved: any;
const results: any[] = [];
process.once("exit", () => service.runtime.killOnExit());
try {
  await service.init();
  saved = structuredClone(service.preferences);
  await service.configure({
    master: true,
    eco: { enabled: true, gpu: true },
    high: { enabled: true, gpu: true },
  });
  for (const id of ["eco", "high"] as const) {
    const metrics = await service.benchmark(id);
    results.push({
      id,
      backend: service.downloads.states[id].backend,
      gpuFailure: service.runtime.lastGpuFailure,
      metrics: structuredClone(metrics),
    });
    console.log(JSON.stringify(results.at(-1)));
    await service.runtime.unload();
  }
} finally {
  await service.stop();
  if (saved) await service.configure(saved);
  await service.dispose();
  await atomicJson(root, "logs/gpu.json", results);
}
