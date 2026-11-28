// Capability matrix under test (§12): every kind has an explicit row,
// classification is deterministic, native image types are closed, and the
// module stays renderer-safe (no node: imports — same guard as
// registry-views, since the composer imports it directly).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ATTACH_IMAGE_MAX_PIXELS,
  ATTACH_TURN_MAX_BYTES,
  ATTACH_TURN_MAX_FILES,
  CAPABILITY_MATRIX,
  classifyKind,
  isNativeImageType,
} from './capability-matrix.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('capability matrix', () => {
  it('covers all eight content kinds with explicit delivery strategies', () => {
    const kinds = Object.keys(CAPABILITY_MATRIX).sort();
    assert.deepEqual(kinds, [
      'archive', 'audio', 'binary', 'code', 'document', 'image', 'text', 'video',
    ]);
    assert.equal(CAPABILITY_MATRIX.text.delivery, 'text-inline');
    assert.equal(CAPABILITY_MATRIX.code.delivery, 'text-inline');
    assert.equal(CAPABILITY_MATRIX.image.delivery, 'image-native');
    for (const k of ['document', 'audio', 'video', 'archive', 'binary'] as const) {
      assert.equal(CAPABILITY_MATRIX[k].status, 'unsupported');
      assert.equal(CAPABILITY_MATRIX[k].delivery, 'blocked');
      assert.ok((CAPABILITY_MATRIX[k].reason ?? '').length > 0, `${k} names its reason`);
    }
  });

  it('pins the product intake caps (not provider claims)', () => {
    assert.equal(ATTACH_TURN_MAX_FILES, 10);
    assert.equal(ATTACH_TURN_MAX_BYTES, 100 * 1024 * 1024);
    assert.equal(ATTACH_IMAGE_MAX_PIXELS, 40 * 1000 * 1000);
  });

  it('classifies deterministically from media type + name', () => {
    assert.equal(classifyKind('image/png', 'a.png'), 'image');
    assert.equal(classifyKind('text/plain', 'n.TXT'), 'text');
    assert.equal(classifyKind('text/x-python', 's.py'), 'code');
    assert.equal(classifyKind('application/json', 'd.json'), 'code');
    assert.equal(classifyKind('application/pdf', 'p.pdf'), 'document');
    assert.equal(classifyKind('audio/mpeg', 's.mp3'), 'audio');
    assert.equal(classifyKind('video/mp4', 'v.mp4'), 'video');
    assert.equal(classifyKind('application/zip', 'a.zip'), 'archive');
    assert.equal(classifyKind('application/octet-stream', 'b.bin'), 'binary');
    assert.equal(classifyKind('', 'noext'), 'text');
  });

  it('keeps native image types closed to the schema authority', () => {
    assert.equal(isNativeImageType('image/png'), true);
    assert.equal(isNativeImageType('image/jpeg'), true);
    assert.equal(isNativeImageType('IMAGE/PNG'), true);
    assert.equal(isNativeImageType('image/svg+xml'), false);
    assert.equal(isNativeImageType('image/heic'), false);
  });

  it('stays renderer-safe: no node: imports', () => {
    for (const f of ['../src/capability-matrix.ts', './capability-matrix.js']) {
      const text = readFileSync(join(here, f), 'utf8');
      assert.ok(!/(?:from|import\(|require\()\s*['"]node:/.test(text), f);
    }
  });
});
