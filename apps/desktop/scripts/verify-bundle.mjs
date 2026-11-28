// Packaging/runtime contract test: the installed app has no monorepo
// symlinks and no hoisted root node_modules, so dist/ must be standalone.
// Fails (non-zero) when a required artifact is missing or when an internal
// bare import leaked into executable JS. Runs inside scripts/build.mjs;
// also runnable directly: `node scripts/verify-bundle.mjs [distDir]`.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import{createRequire}from'node:module';
import{createHash}from'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = process.argv[2] ?? join(here, '..', 'dist');
const failures = [];

// 1. Required artifacts (must match src/main/index.ts references + index.html)
//    AND the exact shippable set: any other file in dist (stale tsc output,
//    maps, experiments) fails closed instead of silently shipping or,
//    worse, being scanned as if it were runtime code.
const EXPECTED = new Set([
  'muxboost-build.json',
  'renderer-chunks.json',
  join('main', 'index.js'),
  // Native Muse switch: session-scoped Eco MCP child (spawned per Eco
  // session as process.execPath + this file with ELECTRON_RUN_AS_NODE=1).
  join('main', 'eco-mcp-server.js'),
  join('preload', 'preload.cjs'),
  join('renderer', 'app.js'),
  join('renderer', 'index.html'),
  join('renderer', 'tokens.css'),
  join('renderer', 'primitives.css'),
  join('renderer', 'styles.css'),
  join('renderer', 'thread.css'),
  join('renderer', 'typography.css'),
  join('renderer', 'brand', 'providers', 'k-neutral.svg'),
  ...['inter','notosansarabic','manrope','notokufiarabic','lato','tajawal','ibmplexsans','cairo','sourceserif4','notonaskharabic','librebaskerville','amiri','robotomono','ibmplexsansarabic'].flatMap(f=>['regular.ttf','OFL.txt'].map(n=>join('renderer','fonts',f,n))),
  // Wave-1 visual surface stylesheet (linked from index.html).
  join('renderer', 'wave1-visual.css'),
  // Approved-V2 leaf stylesheet (linked from index.html; CSP style-src 'self').
  join('renderer', 'muxbot', 'approved-v2', 'character-v2.css'),
  // Personal MuxBot surface stylesheet (linked from index.html).
  join('renderer', 'personal', 'personal.css'),
  // beta.12.6: official service marks bundled for the Plugins gallery.
  join('renderer', 'brand', 'github.svg'),
  join('renderer', 'brand', 'gitlab.svg'),
  join('renderer', 'brand', 'drive.png'),
  join('renderer', 'brand', 'onedrive.svg'),
  join('renderer', 'brand', 'dropbox.svg'),
  join('renderer', 'brand', 'linear.svg'),
  join('renderer', 'brand', 'sentry.png'),
  // beta.13.12 §02: theme-aware pairs — GitHub Invertocat Black/White
  // (brand.github.com) and Sentry logo-generator Glyph output
  // (#181225 dark-on-light / #ffffff light-on-dark, transparent).
  join('renderer', 'brand', 'github-light.svg'),
  join('renderer', 'brand', 'github-dark.svg'),
  join('renderer', 'brand', 'sentry-light.svg'),
  join('renderer', 'brand', 'sentry-dark.svg'),
  // beta.12.7: marks for the expanded gallery (conda/swi use icon fallbacks).
  join('renderer', 'brand', 'excel.svg'),
  join('renderer', 'brand', 'outlook.svg'),
  join('renderer', 'brand', 'gmail.svg'),
  join('renderer', 'brand', 'vscode.svg'),
  join('renderer', 'brand', 'godot.svg'),
  // beta.12.8: neutral MuxCode local-tool glyphs for Conda / SWI-Prolog —
  // vendor marks were not clearly licensed for functional cards, so these
  // are first-party assets, not fabricated logos.
  join('renderer', 'brand', 'conda.svg'),
  join('renderer', 'brand', 'swipl.svg'),
  // beta.12.9: official SWI-Prolog owl (Simplified BSD project icon) for the
  // SWI functional card; swipl.svg above stays as the neutral fallback asset.
  join('renderer', 'brand', 'swipl.png'),
  // beta.13.0: theme-aware provider identity marks (provenance in
  // provider-brand.tsx) — official dark/light variants where the vendor
  // sanctions monochrome; MuxCode-owned glyphs for MU-1 and Meta Muse.
  join('renderer', 'brand', 'providers', 'copilot-light.svg'),
  join('renderer', 'brand', 'providers', 'copilot-dark.svg'),

  join('renderer', 'brand', 'providers', 'mu1.svg'),
  join('renderer', 'brand', 'providers', 'mu1-dark.svg'),
  join('renderer', 'brand', 'providers', 'openai-light.svg'),
  join('renderer', 'brand', 'providers', 'openai-dark.svg'),
  // beta.13.x polish: official xAI Grok Logomark (brand-guidelines asset
  // package; nominative use, unmodified bytes — see provider-brand.tsx).
  join('renderer', 'brand', 'providers', 'grok-light.svg'),
  join('renderer', 'brand', 'providers', 'grok-dark.svg'),
  // First-party MuxCode app mark rendered by the sidebar brand
  // (sidebar-controls.tsx) — not a restricted vendor mark.
  join('renderer', 'brand', 'muxcode.png'),
]);

function allFiles(dir, base = '', out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const rel = base ? join(base, e) : e;
    if (statSync(p).isDirectory()) {
      if (e !== 'node_modules') allFiles(p, rel, out);
    } else {
      out.push(rel);
    }
  }
  return out;
}

try {
  const chunks=JSON.parse(readFileSync(join(distDir,'renderer-chunks.json'),'utf8'));
  if(!Array.isArray(chunks)||chunks.length>100||chunks.some(p=>typeof p!=='string'||!/^renderer[\\/]chunks[\\/][a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*-[A-Z0-9]{8}\.js$/.test(p)))throw Error('Invalid chunk manifest');
  for(const chunk of chunks)EXPECTED.add(join(...chunk.split(/[\\/]/)));
}catch{failures.push('missing or invalid local renderer chunk manifest');}
try{const req=createRequire(import.meta.url),pdf=dirname(req.resolve('pdfjs-dist/package.json'));for(const name of['index.html','parser.js','pdf.worker.mjs','LICENSE'])EXPECTED.add(join('pdf',name));const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');for(const dir of['standard_fonts','cmaps'])for(const name of readdirSync(join(pdf,dir))){if(!/^[A-Za-z0-9_.-]+$/.test(name)||!statSync(join(pdf,dir,name)).isFile())throw Error('Invalid installed PDF asset');const rel=join('pdf',dir,name);EXPECTED.add(rel);if(hash(join(pdf,dir,name))!==hash(join(distDir,rel)))throw Error('PDF copied asset mismatch: '+rel);}if(hash(join(pdf,'legacy/build/pdf.worker.mjs'))!==hash(join(distDir,'pdf/pdf.worker.mjs'))||hash(join(pdf,'LICENSE'))!==hash(join(distDir,'pdf/LICENSE')))throw Error('PDF worker/license mismatch');}catch(e){failures.push('PDF asset qualification failed: '+e.message);}
for (const rel of EXPECTED) {
  if (!existsSync(join(distDir, rel))) failures.push(`missing artifact: ${rel}`);
}
const FORBIDDEN_TRADING_CHILD = /(?:^|[\\/])trading-mcp-server\.c?js$/i;
for (const rel of allFiles(distDir)) {
  if (FORBIDDEN_TRADING_CHILD.test(rel)) {
    failures.push(`forbidden trading child artifact in shippable dist: ${rel}`);
  }
  if (!EXPECTED.has(rel)) failures.push(`unexpected file in shippable dist: ${rel}`);
}

// 1b. Restricted vendor marks (Meta logo, Anaconda mark) require vendor
// approval we do not hold. They may only exist as profile-scoped local
// review overrides OUTSIDE this bundle — never as distributable assets.
// The allowlist above already fails on unexpected files; this gate makes
// the legal boundary explicit so even an allowlisted restricted mark fails.
const RESTRICTED_BRAND_ASSET = /^(meta|meta-muse|anaconda)[-.]/i;
for (const rel of allFiles(distDir)) {
  const inBrandDir = /^(?:renderer[\\/])?brand[\\/]/.test(rel);
  if (inBrandDir && RESTRICTED_BRAND_ASSET.test(rel.split(/[\\/]/).pop() ?? '')) {
    failures.push(`restricted vendor mark in shippable dist: ${rel}`);
  }
}

// 2. No bare workspace/provided-library imports in executable runtime JS.
//    Allowed: relative paths, node builtins, and 'electron' (runtime-provided).
//    Anything else under these scopes fails closed so new bare imports force
//    an explicit bundling decision instead of another runtime crash.
function isLeaky(spec) {
  return (
    spec.startsWith('@muse-code-desktop/') ||
    spec.startsWith('@muse-code/') ||
    spec === 'react' ||
    spec === 'react-dom' ||
    spec.startsWith('react/') ||
    spec.startsWith('react-dom/')
  );
}

// String/comment-aware import detection: string literals and comments are
// consumed and skipped by the tokenizer, so natural-language sentences
// (e.g. React's '...import it from "react-dom/client"...' warning text) and
// esbuild's `"../node_modules/x.js"(exports)` module labels can never match.
// Only syntactically real `import/export … from 'x'`, `require('x')`, and
// dynamic `import('x')` in code positions are checked. Coverage is unchanged:
// every genuine unresolved edge under the watched scopes still fails closed.
const STRING_OR_COMMENT =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/y;
const IMPORT_STMT =
  /\b(?:import|export)\b[^'";]*?\bfrom\s*(['"])([^'"]+)\1|\brequire\s*\(\s*(['"])([^'"]+)\3\s*\)|\bimport\s*\(\s*(['"])([^'"]+)\5\s*\)/y;

function templateInterpolations(literal) {
  // Yield the code inside each top-level ${...} of a template literal.
  const parts = [];
  let depth = 0;
  let start = -1;
  for (let k = 0; k < literal.length; k++) {
    const ch = literal[k];
    if (ch === '\\') {
      k += 1;
      continue;
    }
    if (ch === '$' && literal[k + 1] === '{' && depth === 0) {
      depth = 1;
      start = k + 2;
      k += 1;
      continue;
    }
    if (start >= 0) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          parts.push(literal.slice(start, k));
          start = -1;
        }
      }
    }
  }
  return parts;
}

function leakedSpecs(src) {
  const found = [];
  let i = 0;
  while (i < src.length) {
    STRING_OR_COMMENT.lastIndex = i;
    const skip = STRING_OR_COMMENT.exec(src);
    if (skip && skip.index === i) {
      const tok = skip[0];
      if (tok.startsWith('`')) {
        for (const part of templateInterpolations(tok)) {
          found.push(...leakedSpecs(part));
        }
      }
      i += tok.length;
      continue;
    }
    IMPORT_STMT.lastIndex = i;
    const m = IMPORT_STMT.exec(src);
    if (m && m.index === i) {
      const spec = m[2] ?? m[4] ?? m[6];
      if (spec) found.push(spec);
      i += m[0].length;
      continue;
    }
    i += 1;
  }
  return found;
}

for (const rel of allFiles(distDir).filter((f) => /\.c?js$/.test(f))) {
  const file = join(distDir, rel);
  const src = readFileSync(file, 'utf8');
  // Only syntactically real edges in code positions (leakedSpecs skips
  // strings, comments, and bundler module labels; template ${} is scanned).
  for (const spec of leakedSpecs(src)) {
    if (spec.startsWith('.') || spec.startsWith('node:') || spec === 'electron') continue;
    if (isLeaky(spec)) failures.push(`bare import leaked: '${spec}' in ${file}`);
  }
}

if (failures.length > 0) {
  console.error('verify-bundle FAILED:');
  for (const f of failures.slice(0, 20)) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('verify-bundle OK');
