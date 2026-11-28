import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { listBrandOverrides, BRAND_OVERRIDE_DIR } from './brand-overrides.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('local review brand overrides', () => {
  it('returns an empty map when the override directory is absent', () => {
    const root = mkdtempSync(join(tmpdir(), 'mux-bo-'));
    try {
      assert.deepEqual(listBrandOverrides(root), {});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves allowlisted ids to data URLs with pinned sha256', () => {
    const root = mkdtempSync(join(tmpdir(), 'mux-bo-'));
    try {
      const dir = join(root, BRAND_OVERRIDE_DIR);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'muse.png'), PNG);
      writeFileSync(join(dir, 'conda.svg'), SVG);
      const got = listBrandOverrides(root);
      assert.deepEqual(Object.keys(got).sort(), ['conda', 'muse']);
      assert.equal(got['muse']!.sha256, createHash('sha256').update(PNG).digest('hex'));
      assert.ok(got['muse']!.dataUrl.startsWith('data:image/png;base64,'));
      assert.ok(got['conda']!.dataUrl.startsWith('data:image/svg+xml;base64,'));
      assert.equal(
        Buffer.from(got['conda']!.dataUrl.split(',')[1]!, 'base64').toString('utf8'),
        SVG,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('ignores unknown ids, non-image extensions, and empty files', () => {
    const root = mkdtempSync(join(tmpdir(), 'mux-bo-'));
    try {
      const dir = join(root, BRAND_OVERRIDE_DIR);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'openai.svg'), SVG); // not an override id
      writeFileSync(join(dir, 'muse.exe'), 'MZ'); // wrong extension
      writeFileSync(join(dir, 'conda.png'), ''); // empty
      writeFileSync(join(dir, '.svg'), SVG); // no id
      assert.deepEqual(listBrandOverrides(root), {});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('profile isolation: overrides resolve only from their own data root', () => {
    const a = mkdtempSync(join(tmpdir(), 'mux-bo-a-'));
    const b = mkdtempSync(join(tmpdir(), 'mux-bo-b-'));
    try {
      const dirA = join(a, BRAND_OVERRIDE_DIR);
      mkdirSync(dirA, { recursive: true });
      writeFileSync(join(dirA, 'muse.svg'), SVG);
      // Root B has no override → sees nothing of A's assets.
      assert.deepEqual(Object.keys(listBrandOverrides(a)), ['muse']);
      assert.deepEqual(listBrandOverrides(b), {});
      // And a file inside B is never visible from A's resolution.
      mkdirSync(join(b, BRAND_OVERRIDE_DIR), { recursive: true });
      writeFileSync(join(b, BRAND_OVERRIDE_DIR, 'conda.png'), PNG);
      assert.deepEqual(Object.keys(listBrandOverrides(a)), ['muse']);
      assert.deepEqual(Object.keys(listBrandOverrides(b)), ['conda']);
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });
});
