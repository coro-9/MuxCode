// Compile only the requested MuxBoost development entry, using existing esbuild.
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
const entry = process.argv[2];
if (!entry || !/^[a-z-]+$/.test(entry))
  throw new Error("Specify a MuxBoost script name");
const outfile = resolve("scripts/muxboost/.build", entry + ".mjs");
await mkdir(dirname(outfile), { recursive: true });
await build({
  entryPoints: [resolve("scripts/muxboost", entry + ".ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["electron"],
  logLevel: "warning",
});
await import(pathToFileURL(outfile).href);
