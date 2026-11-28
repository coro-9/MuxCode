// Crop transform math under test (CR-01..04): cover-fit initialization,
// pan/zoom/rotate clamping that can never expose blank corners, and the
// banner 4:1 frame sharing the one engine.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampTransform,
  initialTransform,
  makeTransform,
  minCoverScale,
  panBy,
  rotateBy,
  rotatedExtents,
  sourceRectFor,
  zoomBy,
  type CropFrame,
  type CropSource,
} from './crop-math.js';

const SQUARE: CropFrame = { width: 320, height: 320 };
const BANNER: CropFrame = { width: 432, height: 108 };
const WIDE_SRC: CropSource = { width: 1200, height: 600 };
const TALL_SRC: CropSource = { width: 400, height: 900 };
const SQ_SRC: CropSource = { width: 800, height: 800 };

describe('cover-fit initialization (CR-01)', () => {
  it('starts centered at the minimum covering scale', () => {
    const t = initialTransform(WIDE_SRC, SQUARE);
    // Wide source in a square frame: height binds → scale = 320/600.
    assert.equal(t.scale, SQUARE.height / WIDE_SRC.height);
    assert.equal(t.offsetX, 0);
    assert.equal(t.offsetY, 0);
    assert.equal(t.rotationDeg, 0);
  });

  it('banner frame binds width for wide sources', () => {
    const t = initialTransform(TALL_SRC, BANNER);
    // Tall source in a 4:1 frame: width binds → scale = 432/400.
    assert.equal(t.scale, BANNER.width / TALL_SRC.width);
  });

  it('never starts below coverage', () => {
    for (const [src, frame] of [
      [WIDE_SRC, SQUARE],
      [TALL_SRC, BANNER],
      [SQ_SRC, BANNER],
      [WIDE_SRC, BANNER],
    ] as const) {
      const t = initialTransform(src, frame);
      const ext = rotatedExtents(
        src.width * t.scale,
        src.height * t.scale,
        t.rotationDeg,
      );
      assert.ok(ext.width >= frame.width - 1e-9, 'covers width');
      assert.ok(ext.height >= frame.height - 1e-9, 'covers height');
    }
  });
});

describe('pan/zoom/rotate clamping (CR-02)', () => {
  it('clamps pan so the frame never leaves the source', () => {
    const t = initialTransform(WIDE_SRC, SQUARE);
    const maxX = (WIDE_SRC.width * t.scale - SQUARE.width) / 2;
    const slid = panBy(WIDE_SRC, SQUARE, t, 10_000, 0);
    assert.equal(slid.offsetX, maxX, 'right edge clamps at source edge');
    const back = panBy(WIDE_SRC, SQUARE, slid, -100, 50);
    assert.equal(back.offsetX, maxX - 100);
    assert.equal(back.offsetY, 0, 'no vertical slack in a tight fit');
  });

  it('raises scale to the cover floor instead of zooming out past it', () => {
    const t = initialTransform(SQ_SRC, SQUARE);
    const out = zoomBy(SQ_SRC, SQUARE, t, 0.01);
    assert.ok(out.scale >= minCoverScale(SQ_SRC, SQUARE) - 1e-9);
  });

  it('keeps full frame coverage after rotation', () => {
    const t = initialTransform(SQ_SRC, SQUARE);
    const rotated = rotateBy(SQ_SRC, SQUARE, t, 45);
    assert.equal(rotated.rotationDeg, 45);
    const ext = rotatedExtents(
      SQ_SRC.width * rotated.scale,
      SQ_SRC.height * rotated.scale,
      rotated.rotationDeg,
    );
    // Rotating a square GROWS its extents — coverage still holds, and the
    // scale is never lowered below the un-rotated cover floor.
    assert.ok(ext.width >= SQUARE.width - 1e-9, 'covers width');
    assert.ok(ext.height >= SQUARE.height - 1e-9, 'covers height');
    assert.ok(rotated.scale >= t.scale - 1e-9, 'scale never drops');
  });

  it('keeps banner coverage after rotation + pan', () => {
    const t0 = initialTransform(WIDE_SRC, BANNER);
    const t1 = rotateBy(WIDE_SRC, BANNER, t0, 30);
    const t2 = panBy(WIDE_SRC, BANNER, t1, 9999, -9999);
    const ext = rotatedExtents(
      WIDE_SRC.width * t2.scale,
      WIDE_SRC.height * t2.scale,
      t2.rotationDeg,
    );
    assert.ok(Math.abs(t2.offsetX) <= (ext.width - BANNER.width) / 2 + 1e-6);
    assert.ok(Math.abs(t2.offsetY) <= (ext.height - BANNER.height) / 2 + 1e-6);
  });

  it('is idempotent: clamping a legal transform changes nothing', () => {
    const t = initialTransform(WIDE_SRC, SQUARE);
    assert.deepEqual(clampTransform(WIDE_SRC, SQUARE, t), t);
  });
});

describe('output mapping + guards (CR-03/04)', () => {
  it('maps a centered transform to the source center', () => {
    const t = initialTransform(WIDE_SRC, SQUARE);
    const r = sourceRectFor(WIDE_SRC, SQUARE, t);
    assert.ok(Math.abs(r.cx - 600) < 1e-6 && Math.abs(r.cy - 300) < 1e-6);
    assert.ok(r.width > 0 && r.height > 0);
  });

  it('rejects non-finite and non-positive transforms', () => {
    assert.equal(makeTransform(NaN, 0, 1, 0), null);
    assert.equal(makeTransform(0, 0, 0, 0), null);
    assert.equal(makeTransform(0, 0, -2, 45), null);
    assert.equal(makeTransform(0, 0, Infinity, 0), null);
    assert.deepEqual(makeTransform(0, 0, 1.5, -30), {
      offsetX: 0,
      offsetY: 0,
      scale: 1.5,
      rotationDeg: -30,
    });
  });

  it('rotated extents are symmetric and reach max at 90°', () => {
    const a = rotatedExtents(100, 50, 0);
    assert.equal(a.width, 100);
    assert.equal(a.height, 50);
    const b = rotatedExtents(100, 50, 90);
    assert.ok(Math.abs(b.width - 50) < 1e-9 && Math.abs(b.height - 100) < 1e-9);
    const c = rotatedExtents(100, 50, 45);
    assert.ok(c.width > 100 && c.height > 50);
  });
});
