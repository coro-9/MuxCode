import { buildSync } from 'esbuild';
import { join, resolve } from 'node:path';
const root=resolve('.');
const bundle=join(root,'apps/desktop/tmp/capbench-v2-local-arm.mjs');
buildSync({entryPoints:[join(root,'scripts/muxboost/capbench-v2-local-arm.ts')],outfile:bundle,bundle:true,platform:'node',format:'esm',loader:{'.md':'text'},external:['electron'],banner:{js:"import { createRequire as _createRequire } from 'node:module'; const require = _createRequire(import.meta.url);"},define:{__MUXBOOST_REVIEW_BUILD__:'true',__MUXCODE_BUILD_CHANNEL__:'"review"',__MUXCODE_APP_VERSION__:'"0.1.0-beta.13.19-review"'}});
console.log(JSON.stringify({bundle}));
