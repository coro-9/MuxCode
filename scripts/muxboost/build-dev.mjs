import { build } from "esbuild";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
const source = resolve("apps/desktop/src"),
  out = resolve("scripts/muxboost/.build/desktop");
await mkdir(join(out, "renderer"), { recursive: true });
for (const [entry, file, platform, format] of [
  ["main/index.ts", "main/index.js", "node", "esm"],
  ["preload/preload.ts", "preload/preload.cjs", "node", "cjs"],
  ["renderer/app.tsx", "renderer/app.js", "browser", "iife"],
]) {
  const result = await build({
    entryPoints: [join(source, entry)],
    outfile: join(out, file),
    bundle: true,
    platform,
    format,
    external: platform === "node" ? ["electron"] : [],
    metafile: true,
    logLevel: "warning",
  });
  if (
    platform === "browser" &&
    Object.values(result.metafile.outputs).some((o) =>
      o.imports.some((i) => i.external),
    )
  )
    throw Error("External renderer dependency");
}
for (const file of [
  "index.html",
  "tokens.css",
  "primitives.css",
  "styles.css",
  "thread.css",
])
  await copyFile(join(source, "renderer", file), join(out, "renderer", file));
await writeFile(
  join(out, "package.json"),
  JSON.stringify({
    name: "muxboost-development-build",
    type: "module",
    main: "main/index.js",
  }),
);
console.log(
  "MuxBoost desktop DEV bundle PASS (main, preload, renderer). No provider provisioning, packaging or release audit.",
);
