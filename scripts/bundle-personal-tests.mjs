// Bundle the Personal MuxBot test suite (src/{main,renderer}/personal/*.test.ts(x))
// into dist-test/*.cjs for `node --test`. Same esbuild config as the muxbot bundler.
import { createRequire } from 'node:module';
import { readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(here, 'apps/desktop/package.json') + '/');
const esbuild = require('esbuild');
const outDir = join(here, 'dist-test');
mkdirSync(outDir, { recursive: true });
const stub = join(outDir, 'electron-stub.cjs');
writeFileSync(
  stub,
  `const notReady = new Proxy(function () {}, { get: () => notReady, apply: () => { throw new Error('electron stub'); } });
module.exports = new Proxy({}, { get: () => notReady });\n`,
);
const roots = [
  join(here, 'apps/desktop/src/renderer/personal'),
  join(here, 'apps/desktop/src/main/personal'),
];
let n = 0;
for (const dir of roots) {
  let files = [];
  try { files = readdirSync(dir); } catch { continue; }
  for (const f of files) {
    if (!/\.test\.tsx?$/.test(f)) continue;
    const out = join(outDir, `personal-${f.replace(/\.tsx?$/, '.test.cjs')}`);
    esbuild.buildSync({
      entryPoints: [join(dir, f)],
      outfile: out,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      loader: { '.md': 'text' },
      alias: { electron: stub },
      logLevel: 'warning',
      define: {
        __MUXBOOST_REVIEW_BUILD__: 'true',
        __MUXCODE_BUILD_CHANNEL__: '"review"',
        __MUXCODE_APP_VERSION__: '"0.1.0-beta.13.0-review"',
      },
    });
    n++;
    console.log('  ' + f + ' → dist-test/personal-' + f.replace(/\.tsx?$/, '.test.cjs'));
  }
}
console.log(`bundled ${n} personal test files → ${outDir}`);
