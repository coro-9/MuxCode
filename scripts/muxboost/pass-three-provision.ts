import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { assetRoot } from "../../apps/desktop/src/main/muxboost/owned-paths.js";
const artifacts = new Artifacts(assetRoot());
await artifacts.install("ast-grep", new AbortController().signal);
console.log({ ready: await artifacts.verify("ast-grep"), executable: await artifacts.executable("ast-grep") });
