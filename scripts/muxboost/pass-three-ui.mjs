import { build } from "esbuild";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
const require = createRequire(import.meta.url),
  out = resolve("scripts/muxboost/.build/pass-three-ui");
await mkdir(out, { recursive: true });
for (const [entry, file, platform, format] of [
  ["scripts/muxboost/pass-three-ui-main.ts", "main.mjs", "node", "esm"],
  ["apps/desktop/src/preload/muxboost.ts", "preload.cjs", "node", "cjs"],
  [
    "scripts/muxboost/pass-three-ui-renderer.tsx",
    "renderer.js",
    "browser",
    "iife",
  ],
])
  await build({
    entryPoints: [entry],
    outfile: join(out, file),
    bundle: true,
    platform,
    format,
    external: platform === "node" ? ["electron"] : [],
    logLevel: "warning",
  });
for (const file of ["tokens.css", "primitives.css", "styles.css", "thread.css"])
  await copyFile("apps/desktop/src/renderer/" + file, join(out, file));
await writeFile(
  join(out, "index.html"),
  `<!doctype html><html data-theme="dark"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'self' data:"><link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="primitives.css"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="thread.css"></head><body><div id="root"></div><div id="overlay-layer"></div><script src="renderer.js"></script></body></html>`,
);
const env = { ...process.env, TEMP: out, TMP: out };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require("electron"), [join(out, "main.mjs")], {
  windowsHide: true,
  stdio: "inherit",
  env,
});
process.exitCode = Number(
  (await new Promise((res, rej) => {
    child.once("exit", res);
    child.once("error", rej);
  })) ?? 1,
);
