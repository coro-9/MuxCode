import {
  assetRoot,
  atomicJson,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import assert from "node:assert/strict";
const root = assetRoot(),
  downloads = new ModelDownloads(root),
  artifacts = new Artifacts(root),
  originalFetch = globalThis.fetch;
let networkCalls = 0;
globalThis.fetch = async () => {
  networkCalls++;
  throw Error("Existing assets must not download again");
};
const result: any = { models: [], artifacts: [], networkCalls: 0 };
try {
  for (const id of ["eco", "high"] as const) {
    await downloads.start(id);
    assert.equal(downloads.states[id].state, "READY");
    result.models.push({
      ...downloads.states[id],
      path: await downloads.path(id),
    });
  }
  for (const id of ["cpu", "vulkan", "ripgrep"] as const)
    result.artifacts.push({ id, path: await artifacts.executable(id) });
  assert.equal(networkCalls, 0);
  result.networkCalls = networkCalls;
  console.log(JSON.stringify(result));
} finally {
  globalThis.fetch = originalFetch;
  await atomicJson(root, "logs/asset-verification.json", result);
}
