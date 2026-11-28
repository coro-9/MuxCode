// Production bundle driver: esbuild entry points for main / preload /
// renderer, plus static asset copy and the packaging contract test.
//
// Why bundle: `tsc` preserves bare `@muse-code-desktop/*` and
// `@muse-code/sdk` imports, but the packaged app contains no monorepo
// workspace symlinks and no hoisted root node_modules — so those imports
// fail at runtime (ERR_MODULE_NOT_FOUND). Bundling resolves every internal
// library into dist at build time; only `electron` (provided by the runtime)
// and Node builtins stay external. Run on Windows via `npm run build`.
//
// Layout contract (must match src/main/index.ts references):
//   dist/main/index.js      (ESM, platform=node)
//   dist/preload/preload.cjs (CJS — the battle-tested sandboxed-preload format)
//   dist/renderer/{index.html,app.js,styles.css,chunks/*} (local ESM chunks)

import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {buildPdfAssets}from '../../../scripts/dev/pdf-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const repoRoot = dirname(dirname(appDir));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const version=JSON.parse(readFileSync(join(appDir,'package.json'),'utf8')).version;
// Canonical build channel (beta.13.0): ONE source of truth. The packaging
// pipeline sets it explicitly via --channel= or MUXCODE_BUILD_CHANNEL;
// without either, a version whose prerelease ends in "-review" implies the
// review channel. There is NO per-version allowlist — a future
// 0.1.0-beta.N-review needs no source edit. Consistency is validated both
// ways: review channel requires the -review prerelease, and a -review
// version can never be stamped onto the production channel.
const channelArg=(process.argv.find(a=>a.startsWith('--channel='))?.slice('--channel='.length)) ?? process.env.MUXCODE_BUILD_CHANNEL;
const reviewVersion=/^\d+\.\d+\.\d+-[0-9A-Za-z.]+-review$/.test(version);
const channel=channelArg ?? (reviewVersion?'review':'production');
if(channel!=='review'&&channel!=='production')throw Error(`Unknown build channel: ${channel}`);
if(channel==='review'&&!reviewVersion)throw Error(`Review channel requires a -review prerelease version (got ${version})`);
if(channel==='production'&&reviewVersion)throw Error(`A -review version cannot be built on the production channel (got ${version})`);

function run(bin, args) {
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: repoRoot });
  if (r.status !== 0) {
    throw new Error(`build step failed: ${bin} ${args.join(' ')}`);
  }
}

// 0. Deterministic dist: wipe stale tsc/esbuild outputs first so no
//    intermediate file (host-service.js, ipc.js, old maps, …) can survive
//    into the packaged app. Only this script's outputs below are shipped.
rmSync(join(appDir, 'dist'), { recursive: true, force: true });

// 1. Compile workspace libraries first: esbuild resolves them through the
//    workspace exports maps, which point at these dist outputs.
run('tsc', [
  join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'),
  '--build',
  ...[
    'shared-contracts', 'path-mapper', 'persistence', 'msp-client',
    'runtime-manager', 'domain', 'fake-msp-host',
  ].map((p) => join(repoRoot, 'packages', p)),
]);

const dist = (...segs) => join(appDir, 'dist', ...segs);

// 2. Main process: bundle everything except electron + Node builtins.
function bundleWithMetafileCheck(label, options) {
  const result = esbuild.buildSync({ ...options, metafile: true, logLevel: 'info' });
  // Authoritative gate: esbuild's own module graph. Every import esbuild
  // left external must be the Electron runtime or a Node builtin —
  // anything else is a bundling misconfiguration, caught here by
  // construction rather than by text search.
  const { builtinModules } = require('node:module');
  for (const [out, meta] of Object.entries(result.metafile.outputs)) {
    for (const imp of meta.imports ?? []) {
      if (imp.external === true) {
        const spec = imp.path;
        const ok =
          spec === 'electron' || spec.startsWith('node:') || builtinModules.includes(spec);
        if (!ok) {
          throw new Error(`build ${label}: external import leaked: '${spec}' in ${out}`);
        }
      }
    }
  }
  return result;
}

bundleWithMetafileCheck('main', {
  entryPoints: [join(appDir, 'src', 'main', 'index.ts')],
  outfile: dist('main', 'index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Bundled CommonJS dependencies (beta.12: no isomorphic-git; the git
  // reader is dependency-free) still require Node builtins. ESM has no
  // ambient require; provide the native resolver.
  banner: { js: "import { createRequire as __muxCreateRequire } from 'node:module'; const require = __muxCreateRequire(import.meta.url);" },
  // Built-in MU-1 SKILL.md bodies bundle inline as text (no extra resources).
  loader: { '.md': 'text' },
  external: ['electron'],
  define: {
    __MUXBOOST_REVIEW_BUILD__: JSON.stringify(channel === 'review'),
    __MUXCODE_BUILD_CHANNEL__: JSON.stringify(channel),
    __MUXCODE_APP_VERSION__: JSON.stringify(version),
  },
});

// 3. Eco MCP server: session-scoped stdio child (official Muse
// session-MCP path). Bundled separately from main: the host spawns it per
// Eco session as `process.execPath` + this file with
// ELECTRON_RUN_AS_NODE=1. Same external gate (electron + Node builtins).
bundleWithMetafileCheck('eco-mcp-server', {
  entryPoints: [join(appDir, 'src', 'main', 'eco-mcp-server.ts')],
  outfile: dist('main', 'eco-mcp-server.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['electron'],
});

// 4. Preload bridge: CJS bundle, electron external (require('electron')
//    is the documented sandboxed-preload pattern).
bundleWithMetafileCheck('preload', {
  entryPoints: [join(appDir, 'src', 'preload', 'preload.ts')],
  outfile: dist('preload', 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});

// 5. Renderer: local ESM chunks keep structured renderers/highlighters lazy.
const rendererBundle = bundleWithMetafileCheck('renderer', {
  entryPoints: [join(appDir, 'src', 'renderer', 'app.tsx')],
  outdir: dist('renderer'),
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  platform: 'browser',
  format: 'esm',
  splitting: true,
  jsx: 'automatic',
});
writeFileSync(dist('renderer-chunks.json'),JSON.stringify(Object.keys(rendererBundle.metafile.outputs).map(file=>relative(dist(),file)).filter(file=>file.startsWith('renderer'+(process.platform==='win32'?'\\':'/')+'chunks')).sort(),null,2));
mkdirSync(dist('renderer'), { recursive: true });
for (const asset of ['index.html', 'tokens.css', 'primitives.css', 'styles.css', 'thread.css', 'typography.css', 'wave1-visual.css']) {
  cpSync(join(appDir, 'src', 'renderer', asset), dist('renderer', asset));
}
// Approved-V2 leaf stylesheet: shipped as its own self-hosted <link> asset —
// the CSP is style-src 'self', so it must never ride inside a JS chunk.
mkdirSync(dist('renderer', 'muxbot', 'approved-v2'), { recursive: true });
cpSync(
  join(appDir, 'src', 'renderer', 'muxbot', 'approved-v2', 'character-v2.css'),
  dist('renderer', 'muxbot', 'approved-v2', 'character-v2.css'),
);
// Personal MuxBot surface stylesheet — self-hosted like every other CSS.
mkdirSync(dist('renderer', 'personal'), { recursive: true });
cpSync(
  join(appDir, 'src', 'renderer', 'personal', 'personal.css'),
  dist('renderer', 'personal', 'personal.css'),
);
// Official service brand marks for the Plugins gallery (beta.12.6):
// bundled locally, loaded via <img src="brand/…"> under img-src 'self'.
cpSync(join(appDir, 'src', 'renderer', 'brand'), dist('renderer', 'brand'), { recursive: true });

cpSync(join(appDir, 'assets', 'fonts'), dist('renderer', 'fonts'), {recursive:true});

await buildPdfAssets(appDir,dist(),esbuild);
// 6. Packaging contract test: fail the build if internal bare imports leak.
run('prepare-provider-engines', [join(here, 'prepare-provider-engines.mjs')]);
run('prepare-muxboost-assets', [join(repoRoot,'scripts/muxboost/run.mjs'),'package-assets']);
// Review entitlement id derives mechanically from the version's prerelease
// (e.g. 0.1.0-beta.13.0-review → muxboost-beta130-local-review) — no
// per-release table. Any other -review prerelease slugs generically.
const reviewSlug=(/-beta\.?([0-9.]+)-review$/.exec(version)?.[1] ?? version).replace(/[^0-9a-z]/gi,'');
writeFileSync(dist('muxboost-build.json'),JSON.stringify({channel,version,reviewEntitlement:channel==='review'?{id:`muxboost-beta${reviewSlug}-local-review`,expiresAt:'2026-10-01T00:00:00Z'}:null},null,2));
run('verify-bundle', [join(here, 'verify-bundle.mjs')]);

console.log('bundle OK');
