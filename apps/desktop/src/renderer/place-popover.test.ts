// Placement rules under test: 12px viewport margin, preferred side,
// flipping when space runs out, RTL inline-end alignment, clamping when
// nothing fits (V3 §05 geometry, §07 overlay rules).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERLAY_MARGIN,
  PROFILE_MENU_WIDTH,
  placePopover,
  profileMenuWidth,
} from './place-popover.js';

const M = OVERLAY_MARGIN;

function insideViewport(
  p: { left: number; top: number; width: number; height: number },
  vw: number,
  vh: number,
): void {
  assert.ok(p.left >= M, `left ${p.left} respects margin`);
  assert.ok(p.top >= M, `top ${p.top} respects margin`);
  assert.ok(p.left + p.width <= vw - M, `right ${p.left + p.width} respects margin`);
  assert.ok(p.top + p.height <= vh - M, `bottom ${p.top + p.height} respects margin`);
}

describe('placePopover', () => {
  it('opens below the anchor start by default', () => {
    const p = placePopover(
      { width: 1280, height: 720 },
      { x: 100, y: 100, width: 120, height: 34 },
      { width: 224, height: 200 },
    );
    assert.equal(p.placement, 'below-start');
    assert.equal(p.left, 100);
    assert.equal(p.top, 134);
  });

  it('opens upward when preferred (profile menu)', () => {
    const p = placePopover(
      { width: 1280, height: 720 },
      { x: 8, y: 660, width: 232, height: 48 },
      { width: PROFILE_MENU_WIDTH, height: 400 },
      { preferBelow: false },
    );
    assert.equal(p.placement, 'above-start');
    assert.equal(p.top, 260);
  });

  it('flips below when there is no room above', () => {
    const p = placePopover(
      { width: 1280, height: 720 },
      { x: 8, y: 40, width: 232, height: 48 },
      { width: PROFILE_MENU_WIDTH, height: 400 },
      { preferBelow: false },
    );
    assert.equal(p.placement, 'below-start');
  });

  it('aligns to the anchor inline-end in RTL', () => {
    const p = placePopover(
      { width: 1280, height: 720 },
      { x: 400, y: 100, width: 120, height: 34 },
      { width: 224, height: 200 },
      { rtl: true },
    );
    // Inline-end alignment lands inside the margin (no clamping involved).
    assert.equal(p.left, 400 + 120 - 224);
  });

  it('clamps even RTL alignment to the viewport margin', () => {
    const p = placePopover(
      { width: 1280, height: 720 },
      { x: 100, y: 100, width: 120, height: 34 },
      { width: 224, height: 200 },
      { rtl: true },
    );
    assert.equal(p.left, M);
  });

  it('stays inside the viewport for a bottom-corner trigger at 800x600', () => {
    const p = placePopover(
      { width: 800, height: 600 },
      { x: 780, y: 580, width: 20, height: 20 },
      { width: PROFILE_MENU_WIDTH, height: 400 },
      { preferBelow: false, width: profileMenuWidth(800) },
    );
    insideViewport(p, 800, 600);
  });

  it('clamps rather than leaving the screen when nothing fits', () => {
    const p = placePopover(
      { width: 800, height: 600 },
      { x: 400, y: 300, width: 10, height: 10 },
      { width: 700, height: 700 },
    );
    assert.equal(p.placement, 'clamped');
    insideViewport(p, 800, 600);
  });

  it('holds the margin across the inspected viewport sizes', () => {
    const sizes = [
      [1280, 720],
      [1366, 768],
      [1920, 1080],
      [800, 600],
    ] as const;
    for (const [vw, vh] of sizes) {
      for (const anchor of [
        { x: 0, y: 0, width: 56, height: 52 },
        { x: vw - 60, y: 0, width: 60, height: 52 },
        { x: 0, y: vh - 48, width: 248, height: 48 },
        { x: vw - 248, y: vh - 48, width: 248, height: 48 },
      ]) {
        const p = placePopover(
          { width: vw, height: vh },
          anchor,
          { width: PROFILE_MENU_WIDTH, height: 420 },
          { preferBelow: false, width: profileMenuWidth(vw), maxHeight: vh - 32 },
        );
        insideViewport(p, vw, vh);
      }
    }
  });
});

describe('profileMenuWidth', () => {
  it('is 272px on normal windows and shrinks on tiny viewports (V2 §17)', () => {
    assert.equal(PROFILE_MENU_WIDTH, 272);
    assert.equal(profileMenuWidth(1280), 272);
    assert.equal(profileMenuWidth(800), 272);
    // 300 - 2*M = 276 still fits the preferred 272: min() wins.
    assert.equal(profileMenuWidth(300), PROFILE_MENU_WIDTH);
    // Genuinely narrow viewport: the viewport-minus-margin branch wins.
    assert.equal(profileMenuWidth(288), 288 - M * 2);
    assert.equal(profileMenuWidth(200), 200 - M * 2);
  });
});
