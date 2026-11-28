// Project identity helpers under test (UX3 5A/6A/7A/N10): glyph
// resolution for all 21 choices + 8 legacy IDs, unknown fallback, swatch
// order, and reveal timing math.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_ICON_CHOICES,
} from '@muse-code-desktop/shared-contracts';
import {
  LEGACY_PROJECT_ICON_GLYPHS,
  PROJECT_ICON_GLYPHS,
  PROJECT_PICKER_ICONS,
  PROJECT_SWATCHES,
  REVEAL_DELAY_MS,
  REVEAL_MIN_DURATION_MS,
  glyphForProjectIcon,
  moveGridActive,
  projectColorValue,
  revealDurationMs,
  swatchCheckColor,
} from './project-identity.js';
import { addProject, blankRegistry, updateProject, validateRegistry,
  isProjectColorToken, isProjectIconId } from '@muse-code-desktop/domain/projects';

describe('project glyph map (5A/6A)', () => {
  it('covers all 21 choices with distinct local glyphs', () => {
    assert.equal(PROJECT_ICON_CHOICES.length, 21);
    for (const id of PROJECT_ICON_CHOICES) {
      const glyph = PROJECT_ICON_GLYPHS[id];
      assert.ok(glyph !== undefined, `missing glyph for ${id}`);
      assert.equal(glyphForProjectIcon(id as never).glyph, glyph);
      assert.equal(glyphForProjectIcon(id as never).known, true);
    }
  });

  it('keeps legacy IDs on their established glyphs (N10)', () => {
    for (const [id, glyph] of Object.entries(LEGACY_PROJECT_ICON_GLYPHS)) {
      const r = glyphForProjectIcon(id as never);
      assert.equal(r.glyph, glyph, id);
      assert.equal(r.known, true);
    }
  });

  it('falls back visibly for unrecognized values without throwing', () => {
    const r = glyphForProjectIcon('nope' as never);
    assert.equal(r.glyph, 'folder');
    assert.equal(r.known, false);
  });
});

describe('swatch order (5A)', () => {
  it('offers exactly the requested 20 opaque colors in order', () => {
    assert.deepEqual(PROJECT_SWATCHES.map(([hex]) => hex), [
      '#EF4444', '#F97316', '#F59E0B', '#EAB308', '#84CC16',
      '#22C55E', '#10B981', '#14B8A6', '#06B6D4', '#0EA5E9',
      '#3B82F6', '#6366F1', '#8B5CF6', '#A855F7', '#D946EF',
      '#EC4899', '#F43F5E', '#64748B', '#78716C', '#94A3B8',
    ]);
    assert.equal(swatchCheckColor('#000000'), '#FFFFFF');
    assert.equal(swatchCheckColor('#FFFFFF'), '#000000');
  });
  it('accepts every picker value through existing project metadata and reload validation', () => {
    assert.equal(PROJECT_PICKER_ICONS.length, 20);
    assert.equal(new Set(PROJECT_PICKER_ICONS.map(([id]) => id)).size, 20);
    const initial = addProject(blankRegistry(), 'D:\\project-fixture', 'Fixture');
    for (let i = 0; i < 20; i++) {
      const iconId = PROJECT_PICKER_ICONS[i]![0], colorToken = PROJECT_SWATCHES[i]![0];
      assert.ok(isProjectIconId(iconId));
      assert.ok(isProjectColorToken(colorToken));
      assert.equal(glyphForProjectIcon(iconId).known, true);
      const saved = updateProject(initial.registry, initial.project.id, { iconId, colorToken });
      const reopened = validateRegistry(JSON.parse(JSON.stringify(saved))).projects[0]!;
      assert.equal(reopened.iconId, iconId);
      assert.equal(reopened.colorToken, colorToken);
      assert.equal(reopened.id, initial.project.id);
      assert.equal(reopened.windowsPath, initial.project.windowsPath);
    }
  });
  it('preserves legacy icons, tokens and off-palette hex until explicitly changed', () => {
    const initial = addProject(blankRegistry(), 'D:\\legacy');
    for (const colorToken of ['neutral', 'plum', '#123abc'] as const) {
      const saved = updateProject(initial.registry, initial.project.id, { iconId: 'game', colorToken });
      const reopened = validateRegistry(JSON.parse(JSON.stringify(saved)));
      const renamed = updateProject(reopened, initial.project.id, { label: 'Renamed' }).projects[0]!;
      assert.equal(renamed.iconId, 'game');
      assert.equal(renamed.colorToken, colorToken);
    }
    assert.equal(projectColorValue('#123abc'), '#123abc');
    assert.match(projectColorValue('plum'), /--project-plum/);
    for (const bad of ['#12', '#GGGGGG', '#12345600', 'url(http://bad)', 'transparent']) {
      assert.equal(isProjectColorToken(bad), false);
    }
  });
});

describe('picker grid keyboard (5A)', () => {
  it('moves by cell and row with wraparound, Home/End jump, else null', () => {
    assert.equal(moveGridActive(0, 20, 5, 'ArrowRight'), 1);
    assert.equal(moveGridActive(19, 20, 5, 'ArrowRight'), 0);
    assert.equal(moveGridActive(0, 20, 5, 'ArrowLeft'), 19);
    assert.equal(moveGridActive(0, 20, 5, 'ArrowDown'), 5);
    assert.equal(moveGridActive(1, 20, 5, 'ArrowUp'), 16);
    assert.equal(moveGridActive(5, 20, 5, 'Home'), 0);
    assert.equal(moveGridActive(5, 20, 5, 'End'), 19);
    assert.equal(moveGridActive(5, 20, 5, 'Enter'), null);
    assert.equal(moveGridActive(0, 0, 5, 'ArrowRight'), null);
  });
});

describe('reveal timing (7A: N11-N13)', () => {
  it('stays static without overflow or under reduced motion', () => {
    assert.equal(revealDurationMs(0, false), 0);
    assert.equal(revealDurationMs(1, false), 0);
    assert.equal(revealDurationMs(200, true), 0);
    assert.equal(revealDurationMs(NaN, false), 0);
  });

  it('travels at ~18px/s with a 2.4s minimum and pins the dwell', () => {
    assert.equal(REVEAL_DELAY_MS, 600);
    // 10px overflow: below minimum -> minimum wins.
    assert.equal(revealDurationMs(10, false), REVEAL_MIN_DURATION_MS);
    // 180px at 18px/s = 10s.
    assert.equal(revealDurationMs(180, false), 10_000);
  });
});
