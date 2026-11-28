import { writeFile } from "node:fs/promises";
import {
  assetRoot,
  shaText,
} from "../../apps/desktop/src/main/muxboost/owned-paths.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { LocalRuntime } from "../../apps/desktop/src/main/muxboost/runtime.js";
import { reviewHighDraft } from "../../apps/desktop/src/main/muxboost/reviewer.js";
const root = assetRoot(),
  runtime = new LocalRuntime(
    root,
    new Artifacts(root),
    new ModelDownloads(root),
  );
process.once("exit", () => runtime.killOnExit());
const raw: string[] = [];
try {
  const result = await reviewHighDraft(
    {
      enabled: true,
      request: "Name the class.",
      draft: "sample.ts declares Greeter and stores all users in Redis.",
      evidence: "2: export class Greeter {}",
      sources: [
        {
          path: "sample.ts",
          lineStart: 2,
          lineEnd: 2,
          hash: shaText("export class Greeter {}"),
        },
      ],
      ecoGpu: false,
      highGpu: false,
    },
    async (id, gpu, messages, schema, signal) => {
      const r = await runtime.complete(id, gpu, messages, {
        schema,
        maxTokens: 300,
        signal,
      });
      raw.push(String(r.choices[0].message.content));
      return raw.at(-1)!;
    },
    AbortSignal.timeout(30000),
  );
  console.log({ result, raw });
  await writeFile(
    "scripts/muxboost/.build/pass-three-review-diagnostic.json",
    JSON.stringify({ result, raw }, null, 2),
  );
} finally {
  await runtime.unload();
}
