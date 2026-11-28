// build-packages.mjs — deterministic internal-package build order.
// Single source of truth for "dependencies before consumers". The desktop
// typecheck consumes resolved dist/*.d.ts directly (no TS project
// references), so every entry point that typechecks or bundles the desktop
// app must build these first — from a clean checkout dist/ does not exist,
// and from a dirty checkout it may be stale. `tsc --build` is incremental:
// up-to-date packages are no-ops, stale ones rebuild.
//
// Order mirrors apps/desktop/scripts/build.mjs (leaf contracts first).
// Run: node scripts/build-packages.mjs

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");

const ORDER = [
  "shared-contracts",
  "path-mapper",
  "persistence",
  "msp-client",
  "runtime-manager",
  "domain",
  "fake-msp-host",
  "mux-relay",
];

const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
const r = spawnSync(
  process.execPath,
  [tsc, "--build", ...ORDER.map((p) => join(repoRoot, "packages", p))],
  { stdio: "inherit", cwd: repoRoot },
);
if (r.status !== 0) {
  throw new Error(`build-packages failed with exit ${r.status}`);
}
console.log("build-packages: all internal declarations current");
