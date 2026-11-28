// Fixture gallery builder (SLICE 02): server-renders gallery.tsx into four
// self-contained pages (light/dark × LTR/RTL) under dist-dev/gallery/.
// dist-dev/ is never referenced by the production bundle, the packaging
// contract, or the installer — fixtures cannot leak into the customer app.
//
// Usage (repo root): node apps/desktop/scripts/build-gallery.mjs
// Review on Windows: open dist-dev/gallery/index-light.html (etc.) —
// RENDERED_UI/VISUAL_REVIEW screenshots are captured there, not here.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const repoRoot = dirname(dirname(appDir));
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const scratch = join(repoRoot, 'apps', 'desktop', 'dist-dev', '.gallery-build');
mkdirSync(scratch, { recursive: true });
esbuild.buildSync({
  entryPoints: [join(appDir, 'src', 'renderer', 'gallery.tsx')],
  outfile: join(scratch, 'gallery.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  // Single React copy: the runner's own require (repo-root hoisted react).
  external: ['react', 'react-dom', 'react-dom/server'],
  logLevel: 'error',
});

const { GalleryPage } = require(join(scratch, 'gallery.cjs'));

const css = [
  readFileSync(join(appDir, 'src', 'renderer', 'tokens.css'), 'utf8'),
  readFileSync(join(appDir, 'src', 'renderer', 'primitives.css'), 'utf8'),
  readFileSync(join(appDir, 'src', 'renderer', 'gallery.css'), 'utf8'),
].join('\n');

const variants = [
  { file: 'index-light.html', theme: 'light', dir: 'ltr', lang: 'en' },
  { file: 'index-dark.html', theme: 'dark', dir: 'ltr', lang: 'en' },
  { file: 'index-light-rtl.html', theme: 'light', dir: 'rtl', lang: 'ar' },
  { file: 'index-dark-rtl.html', theme: 'dark', dir: 'rtl', lang: 'ar' },
];

const outDir = join(appDir, 'dist-dev', 'gallery');
mkdirSync(outDir, { recursive: true });

for (const v of variants) {
  const body = renderToStaticMarkup(React.createElement(GalleryPage));
  const html = `<!doctype html>
<html lang="${v.lang}" dir="${v.dir}" data-theme="${v.theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Primitive fixtures — ${v.theme}/${v.dir}</title>
<style>${css}</style>
</head>
<body>
${body}
</body>
</html>
`;
  writeFileSync(join(outDir, v.file), html);
  console.log(`gallery: ${v.file} (${Buffer.byteLength(html)} bytes)`);
}
console.log('gallery OK');
