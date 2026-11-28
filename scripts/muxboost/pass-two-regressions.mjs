import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
const files = [
  "main/providers/core.test.ts",
  "main/providers/codex.test.ts",
  "main/providers/copilot.test.ts",
  "main/providers/muse.test.ts",
  "main/providers/model-switch-repair.test.ts",
  "main/turn-input.test.ts",
  "main/meta-resume.test.ts",
  "renderer/provider-turn.test.ts",
  "renderer/settings-registry.test.ts",
  "renderer/routes.test.tsx",
  "renderer/provider-skills-v2.test.tsx",
];
const out = resolve("scripts/muxboost/.build/pass-two-regressions");
await mkdir(out, { recursive: true });
const bundles = [];
for (const file of files) {
  const outfile = resolve(out, file.replaceAll("/", "-") + ".cjs");
  await build({
    entryPoints: [resolve("apps/desktop/src", file)],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "warning",
  });
  bundles.push(outfile);
}
const child = spawn(process.execPath, ["--test", ...bundles], {
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
for (const stream of [child.stdout, child.stderr])
  stream.on("data", (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
const code = await new Promise((res, rej) => {
  child.once("error", rej);
  child.once("exit", res);
});
await writeFile(resolve(out, "results.txt"), output);
process.exitCode = code ?? 1;
