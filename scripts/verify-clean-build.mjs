// verify-clean-build.mjs — stale-dist independence regression.
// Proves the desktop typecheck does not depend on pre-existing dist output:
// deletes every regenerable artifact (all packages' dist/ + tsbuildinfo),
// rebuilds internal packages in deterministic order, then typechecks the
// desktop app. Any failure means a consumer still resolves a stale or
// missing declaration instead of a freshly published contract.
// Only generated outputs are removed: source, evidence, config, and
// package-lock.json are never touched.
// Run: node scripts/verify-clean-build.mjs (or: npm run verify:clean-build)

import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(import.meta.url), "..", "..");
const PACKAGES = [
  "shared-contracts",
  "path-mapper",
  "persistence",
  "msp-client",
  "runtime-manager",
  "domain",
  "fake-msp-host",
];

function run(nodeArgs, label) {
  const r = spawnSync(process.execPath, nodeArgs, {
    stdio: "inherit",
    cwd: repoRoot,
  });
  if (r.status !== 0) throw new Error(`${label} failed with exit ${r.status}`);
}

console.log(
  "verify-clean-build: removing regenerable outputs (dist, tsbuildinfo)",
);
for (const p of PACKAGES) {
  const dist = join(repoRoot, "packages", p, "dist");
  if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
  const info = join(repoRoot, "packages", p, "tsconfig.tsbuildinfo");
  if (existsSync(info)) rmSync(info, { force: true });
}
const desktopInfo = join(repoRoot, "apps", "desktop", "tsconfig.tsbuildinfo");
if (existsSync(desktopInfo)) rmSync(desktopInfo, { force: true });

console.log("verify-clean-build: rebuilding internal packages in order");
run([join(repoRoot, "scripts", "build-packages.mjs")], "build-packages");

console.log("verify-clean-build: desktop typecheck against fresh declarations");
const tsc = join(repoRoot, "node_modules", "typescript", "bin", "tsc");
run(
  [tsc, "--noEmit", "-p", join(repoRoot, "apps", "desktop", "tsconfig.json")],
  "desktop-typecheck",
);

console.log("verify-clean-build: PASS (no stale dist required)");
