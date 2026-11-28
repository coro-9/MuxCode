import { build } from "esbuild";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url),
  out = resolve("scripts/muxboost/.build/ui");
await mkdir(out, { recursive: true });
await mkdir(join(out, "electron-data"), { recursive: true });
await build({
  entryPoints: ["scripts/muxboost/ui-main.ts"],
  outfile: join(out, "main.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["electron"],
  logLevel: "warning",
});
await build({
  entryPoints: ["apps/desktop/src/preload/muxboost.ts"],
  outfile: join(out, "preload.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  logLevel: "warning",
});
await build({
  entryPoints: ["scripts/muxboost/ui-renderer.tsx"],
  outfile: join(out, "renderer.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  logLevel: "warning",
});
for (const file of ["tokens.css", "primitives.css", "styles.css", "thread.css"])
  await copyFile("apps/desktop/src/renderer/" + file, join(out, file));
await writeFile(
  join(out, "index.html"),
  `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; img-src 'self' data:"><link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="primitives.css"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="thread.css"></head><body><div id="root"></div><div id="overlay-layer"></div><script src="renderer.js"></script></body></html>`,
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.TEMP = out;
env.TMP = out;
const child = spawn(require("electron"), [join(out, "main.mjs")], {
  windowsHide: true,
  stdio: "inherit",
  env,
});
const code = await new Promise((res, rej) => {
  child.once("exit", res);
  child.once("error", rej);
});
process.exitCode = Number(code ?? 1);
