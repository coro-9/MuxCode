import { assetRoot } from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
const root = assetRoot();
console.log("Asset root:", root);
const artifacts = new Artifacts(root),
  downloads = new ModelDownloads(root),
  controller = new AbortController();
process.once("SIGINT", () => {
  controller.abort();
  void downloads.dispose();
});
for (const id of ["cpu", "vulkan", "ripgrep"] as const) {
  console.log("Installing", id);
  await artifacts.install(id, controller.signal);
  console.log("VERIFIED", await artifacts.executable(id));
}
const timer = setInterval(
  () => console.log(JSON.stringify(downloads.states)),
  30000,
);
timer.unref();
try {
  for (const id of ["eco", "high"] as const) {
    await downloads.start(id);
    console.log(JSON.stringify(downloads.states[id]));
    if (downloads.states[id].state !== "READY")
      throw new Error(downloads.states[id].error);
  }
} finally {
  clearInterval(timer);
  await downloads.dispose();
}
