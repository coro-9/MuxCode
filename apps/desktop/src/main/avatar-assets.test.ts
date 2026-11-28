// Avatar asset bounds under test (UX3 §09, P07-P10/P14): format
// sniffing, header-first dimensions, animated/static distinction, every
// resource limit, opaque IDs, atomic publish, and owned-only removal.
// Fixtures are minimal hand-built headers exercising OUR parser — never
// real user photos, never the user's disk.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import {
  AVATAR_MAX_BYTES,
  AVATAR_MAX_DIMENSION,
  AVATAR_MAX_PIXELS,
  AvatarError,
  avatarAssetPath,
  dropStagedAvatar,
  isOwnedAvatarPath,
  mintAvatarAssetId,
  probeAvatarDimensions,
  publishAvatarAsset,
  publishRasterAsset,
  readStagedAvatar,
  removeAvatarAsset,
  sniffAvatarFormat,
  stageAvatarBytes,
  sweepStagedAvatars,
  validateAvatarBytes,
  validateCropRect,
  webpAnimated,
} from './avatar-assets.js';

function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  b.set([0, 0, 0, 13], 8); // IHDR length
  b.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  b[16] = (width >>> 24) & 0xff; b[17] = (width >>> 16) & 0xff;
  b[18] = (width >>> 8) & 0xff; b[19] = width & 0xff;
  b[20] = (height >>> 24) & 0xff; b[21] = (height >>> 16) & 0xff;
  b[22] = (height >>> 8) & 0xff; b[23] = height & 0xff;
  b[24] = 8; b[25] = 2; // bit depth / color type
  return b;
}

function jpeg(width: number, height: number): Uint8Array {
  const b = new Uint8Array(2 + 18 + 13);
  b.set([0xff, 0xd8]);
  b.set([0xff, 0xe0, 0, 16, ...new Array(14).fill(0)], 2);
  const o = 20;
  b.set([0xff, 0xc0, 0, 11, 8,
    (height >>> 8) & 0xff, height & 0xff, (width >>> 8) & 0xff, width & 0xff,
    1, 1, 0x11, 0], o);
  return b;
}

function webpVP8X(width: number, height: number, animated: boolean): Uint8Array {
  const b = new Uint8Array(30);
  const text = 'RIFF....WEBPVP8X';
  for (let i = 0; i < text.length; i++) b[i] = text.charCodeAt(i);
  b[20] = animated ? 0x02 : 0x00;
  const w = width - 1; const h = height - 1;
  b[24] = (w >>> 16) & 0xff; b[25] = (w >>> 8) & 0xff; b[26] = w & 0xff;
  b[27] = (h >>> 16) & 0xff; b[28] = (h >>> 8) & 0xff; b[29] = h & 0xff;
  return b;
}

describe('format sniffing (P07)', () => {
  it('accepts PNG/JPEG/WebP magic and rejects SVG/GIF/unknown', () => {
    assert.equal(sniffAvatarFormat(png(4, 4)), 'png');
    assert.equal(sniffAvatarFormat(jpeg(4, 4)), 'jpeg');
    assert.equal(sniffAvatarFormat(webpVP8X(4, 4, false)), 'webp');
    const svg = new Uint8Array([0x3c, 0x73, 0x76, 0x67]);
    assert.equal(sniffAvatarFormat(svg), null);
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    assert.equal(sniffAvatarFormat(gif), null);
    assert.equal(sniffAvatarFormat(new Uint8Array(0)), null);
  });

  it('distinguishes animated WebP by the VP8X flag', () => {
    assert.equal(webpAnimated(webpVP8X(4, 4, true)), true);
    assert.equal(webpAnimated(webpVP8X(4, 4, false)), false);
    assert.equal(webpAnimated(png(4, 4)), false);
  });

  it('parses dimensions from headers without a decoder', () => {
    assert.deepEqual(probeAvatarDimensions(png(300, 200), 'png'), { width: 300, height: 200 });
    assert.deepEqual(probeAvatarDimensions(jpeg(640, 480), 'jpeg'), { width: 640, height: 480 });
    assert.deepEqual(probeAvatarDimensions(webpVP8X(100, 80, false), 'webp'), { width: 100, height: 80 });
    assert.equal(probeAvatarDimensions(new Uint8Array([0x89, 0x50]), 'png'), null);
  });
});

describe('resource limits (P08)', () => {
  it('rejects unsafe/oversized input before unbounded decode', () => {
    assert.throws(() => validateAvatarBytes(new Uint8Array([0x47, 0x49, 0x46])), /AVATAR_TYPE/);
    assert.throws(() => validateAvatarBytes(webpVP8X(4, 4, true)), /AVATAR_ANIMATED/);
    assert.throws(() => validateAvatarBytes(new Uint8Array([0x89, 0x50, 0x4e])), /AVATAR_TYPE|AVATAR_TRUNCATED/);
    assert.throws(
      () => validateAvatarBytes(png(AVATAR_MAX_DIMENSION + 1, 10)),
      /AVATAR_DIMENSIONS/,
    );
    assert.throws(
      () => validateAvatarBytes(png(AVATAR_MAX_DIMENSION, AVATAR_MAX_DIMENSION)),
      /AVATAR_PIXELS/,
    );
    assert.ok(AVATAR_MAX_BYTES === 5 * 1024 * 1024, '5 MiB source cap');
    assert.ok(AVATAR_MAX_PIXELS === 16_000_000, '16M pixel cap');
  });

  it('accepts a bounded valid image with its real dimensions', () => {
    const v = validateAvatarBytes(png(300, 200));
    assert.equal(v.format, 'png');
    assert.equal(v.width, 300);
    assert.equal(v.height, 200);
  });

  it('validates crop rects against probed dimensions without silent clamping', () => {
    assert.deepEqual(validateCropRect({ x: 10, y: 10, size: 100 }, 300, 200), { x: 10, y: 10, size: 100 });
    assert.throws(() => validateCropRect({ x: 250, y: 10, size: 100 }, 300, 200), /AVATAR_DIMENSIONS/);
    assert.throws(() => validateCropRect({ x: -1, y: 0, size: 10 }, 300, 200), /AVATAR_DIMENSIONS/);
    assert.throws(() => validateCropRect({ x: 0, y: 0, size: 0 }, 300, 200), /AVATAR_DIMENSIONS/);
    assert.throws(() => validateCropRect({ x: NaN, y: 0, size: 10 }, 300, 200), /AVATAR_DIMENSIONS/);
  });
});

describe('asset ownership (P09/P10/P14)', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'avatar-test-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('mints opaque path-safe IDs and keeps user names out of paths', () => {
    const id = mintAvatarAssetId();
    assert.match(id, /^[0-9a-f]{32}$/);
    const p = avatarAssetPath(dir, id);
    assert.equal(basename(p), `${id}.png`);
    assert.throws(() => avatarAssetPath(dir, '../../evil'), AvatarError);
  });

  it('publishes only true 256x256 rasters, atomically', () => {
    const id = mintAvatarAssetId();
    const { path, sha256 } = publishAvatarAsset(dir, id, png(256, 256));
    assert.ok(existsSync(path), 'published raster exists');
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.throws(() => publishAvatarAsset(dir, mintAvatarAssetId(), png(100, 100)), /AVATAR_DIMENSIONS/);
  });

  it('publishes banner rasters only at the exact 1024x256 contract', () => {
    const id = mintAvatarAssetId();
    const { path } = publishRasterAsset(dir, id, png(1024, 256), 1024, 256);
    assert.ok(existsSync(path), 'banner raster exists');
    assert.throws(
      () => publishRasterAsset(dir, mintAvatarAssetId(), png(256, 256), 1024, 256),
      /AVATAR_DIMENSIONS/,
      'avatar-size bytes cannot publish as banner',
    );
    assert.throws(
      () => publishRasterAsset(dir, mintAvatarAssetId(), png(512, 128), 1024, 256),
      /AVATAR_DIMENSIONS/,
      'scaled-down bytes rejected',
    );
  });

  it('removes only app-owned published assets, never user originals', () => {
    const id = mintAvatarAssetId();
    const { path } = publishAvatarAsset(dir, id, png(256, 256));
    assert.ok(isOwnedAvatarPath(dir, path));
    assert.ok(!isOwnedAvatarPath(dir, join(dir, '..', 'photo.png')));
    removeAvatarAsset(dir, id);
    assert.ok(!existsSync(path), 'owned asset removed');
  });

  it('stages, reads back, drops, and sweeps crop temps (P10)', () => {
    const stagedId = stageAvatarBytes(dir, png(300, 200));
    const back = readStagedAvatar(dir, stagedId);
    assert.ok(back !== null && back.length === png(300, 200).length, 'staged bytes round-trip');
    assert.equal(readStagedAvatar(dir, 'sdeadbeefdeadbeefdeadbeefdead0'), null);
    assert.equal(readStagedAvatar(dir, '../../evil'), null);
    dropStagedAvatar(dir, stagedId);
    assert.equal(readStagedAvatar(dir, stagedId), null);
    const a = stageAvatarBytes(dir, png(10, 10));
    const b = stageAvatarBytes(dir, png(10, 10));
    void a; void b;
    assert.equal(sweepStagedAvatars(dir), 2);
    assert.equal(sweepStagedAvatars(dir), 0);
    assert.equal(sweepStagedAvatars(join(dir, 'missing')), 0);
  });
});
