// build-smoke.mjs — bundle the chat smoke harness (production composition
// root) into a runnable node script. Same bundling discipline as build.mjs:
// every internal import resolved at build time; only Node builtins stay
// external. Output is a developer/acceptance tool, never shipped.
// Run: node scripts/build-smoke.mjs  (cwd: apps/desktop)
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const repoRoot = dirname(dirname(appDir));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const result = esbuild.buildSync({
  entryPoints: [join(appDir, 'src', 'smoke', 'chat-smoke.ts')],
  outfile: join(appDir, 'dist-smoke', 'chat-smoke.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  logLevel: 'info',
  metafile: true,
});

const { builtinModules } = require('node:module');
for (const [out, meta] of Object.entries(result.metafile.outputs)) {
  for (const imp of meta.imports ?? []) {
    if (imp.external === true) {
      const spec = imp.path;
      const ok = spec.startsWith('node:') || builtinModules.includes(spec);
      if (!ok) {
        throw new Error(`build smoke: external import leaked: '${spec}' in ${out}`);
      }
    }
  }
}
console.log(`smoke bundle OK (repo root for --repo-root: ${repoRoot})`);
