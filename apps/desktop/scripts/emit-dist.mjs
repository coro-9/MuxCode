// Targeted dist emit for DEV iteration: esbuild bundles for main/preload/
// eco-mcp/renderer + static assets. Skips the workspace tsc --build and
// packaging steps (unchanged packages keep their dist). Mirrors build.mjs.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {buildPdfAssets}from '../../../scripts/dev/pdf-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const version = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version;
const reviewVersion = /^\d+\.\d+\.\d+-[0-9A-Za-z.]+-review$/.test(version);
const channel = reviewVersion ? 'review' : 'production';
const dist = (...segs) => join(appDir, 'dist', ...segs);

function bundleWithMetafileCheck(label, options) {
  const result = esbuild.buildSync({ ...options, metafile: true, logLevel: 'info' });
  const { builtinModules } = require('node:module');
  for (const [out, meta] of Object.entries(result.metafile.outputs)) {
    for (const imp of meta.imports ?? []) {
      if (imp.external === true) {
        const spec = imp.path;
        const ok = spec === 'electron' || spec.startsWith('node:') || builtinModules.includes(spec);
        if (!ok) throw new Error(`build ${label}: external import leaked: '${spec}' in ${out}`);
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
  banner: { js: "import { createRequire as __muxCreateRequire } from 'node:module'; const require = __muxCreateRequire(import.meta.url);" },
  loader: { '.md': 'text' },
  external: ['electron'],
  define: {
    __MUXBOOST_REVIEW_BUILD__: JSON.stringify(channel === 'review'),
    __MUXCODE_BUILD_CHANNEL__: JSON.stringify(channel),
    __MUXCODE_APP_VERSION__: JSON.stringify(version),
  },
});

bundleWithMetafileCheck('eco-mcp-server', {
  entryPoints: [join(appDir, 'src', 'main', 'eco-mcp-server.ts')],
  outfile: dist('main', 'eco-mcp-server.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['electron'],
});

bundleWithMetafileCheck('preload', {
  entryPoints: [join(appDir, 'src', 'preload', 'preload.ts')],
  outfile: dist('preload', 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
});

rmSync(dist('main', 'trading-mcp-server.js'), { force: true });
rmSync(dist('renderer', 'chunks'), { recursive: true, force: true });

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
writeFileSync(dist('renderer-chunks.json'), JSON.stringify(Object.keys(rendererBundle.metafile.outputs).map((file) => relative(dist(), file)).filter((file) => file.startsWith('renderer' + (process.platform === 'win32' ? '\\' : '/') + 'chunks')).sort(), null, 2));
mkdirSync(dist('renderer'), { recursive: true });
for (const asset of ['index.html', 'tokens.css', 'primitives.css', 'styles.css', 'thread.css', 'wave1-visual.css']) {
  cpSync(join(appDir, 'src', 'renderer', asset), dist('renderer', asset));
}
mkdirSync(dist('renderer', 'muxbot', 'approved-v2'), { recursive: true });
cpSync(join(appDir, 'src', 'renderer', 'muxbot', 'approved-v2', 'character-v2.css'), dist('renderer', 'muxbot', 'approved-v2', 'character-v2.css'));
mkdirSync(dist('renderer', 'personal'), { recursive: true });
cpSync(join(appDir, 'src', 'renderer', 'personal', 'personal.css'), dist('renderer', 'personal', 'personal.css'));
cpSync(join(appDir, 'src', 'renderer', 'brand'), dist('renderer', 'brand'), { recursive: true });
await buildPdfAssets(appDir,dist(),esbuild);
console.log('emit OK');
