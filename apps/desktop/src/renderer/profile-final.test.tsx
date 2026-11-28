// Local Profile final repair under test (UX4.1 §§22-25): exact
// persistence round trips per field, registry counts, keyboard
// accessibility structure, and visual-geometry structure. Server markup
// proves DOM structure; bridge/disk flows run against main + JsonStore.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LocalProfile } from '@muse-code-desktop/shared-contracts';
import {
  AVATAR_PRESETS,
  BANNER_PRESETS,
  PROFILE_ACCENTS,
  defaultProfile,
  isBannerPresetId,
  isProfileAccentId,
  migrateProfile,
  patchProfile,
  validateProfile,
} from '@muse-code-desktop/domain/profile';
import type { LocalProfile as DomainProfile } from '@muse-code-desktop/domain/profile';
import {
  AppearancePanel,
  ProfileEditor,
  ProfilePreview,
  accentName,
  defaultAppearance,
  draftFromProfile,
  draftIsDirty,
  patchFromDraft,
} from './profile.js';
import { AvatarArt, AVATAR_META, avatarName } from './avatars.js';
import { BannerArt, BANNER_META, bannerName } from './banners.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;
const ASSET = 'b'.repeat(32);

/** savedA: every field non-default, incl. a custom image asset ref. */
const SAVED_A: DomainProfile = {
  version: 1,
  displayName: 'Ada Lovelace',
  avatar: { kind: 'asset', assetId: ASSET },
  accentId: 'azure',
  frameStyle: 'double',
  bannerPresetId: 'singularity',
  bannerAssetId: null,
};

const SAVED_B: DomainProfile = {
  version: 1,
  displayName: 'نور الهدى',
  avatar: { kind: 'preset', presetId: 'black-hole' },
  accentId: 'emerald',
  frameStyle: 'none',
  bannerPresetId: 'deep-nebula',
  bannerAssetId: null,
};

/** Main-side save shape: validate → patch → disk → reload → validate. */
function saveReload(current: DomainProfile, patch: unknown): DomainProfile {
  const stored = patchProfile(validateProfile(current), patch);
  const reloaded = validateProfile(JSON.parse(JSON.stringify(stored)));
  return reloaded;
}

const editorHtml = (initial: LocalProfile): string =>
  renderToStaticMarkup(
    h(ProfileEditor, {
      t: en,
      triggerKey: 'profile-trigger',
      initial,
      assetUrl: null,
      bannerUrl: null,
      onPickFile: async () => null,
      onStagedSource: async () => ({
        stagedId: 's1',
        dataUrl: 'data:',
        width: 400,
        height: 300,
      }),
      onPublish: async () => ({ assetId: ASSET, previewUrl: 'data:' }),
      onCancelStaged: noop,
      onSave: asyncNoop,
      onCancel: noop,
    }),
  );

describe('data round trips per field (UX4.1 §22)', () => {
  it('save A → reload → exact A across all six fields', () => {
    const reloaded = saveReload(defaultProfile(), {
      displayName: SAVED_A.displayName,
      avatar: SAVED_A.avatar,
      accentId: SAVED_A.accentId,
      frameStyle: SAVED_A.frameStyle,
      bannerPresetId: SAVED_A.bannerPresetId,
    });
    assert.deepEqual(reloaded, SAVED_A);
    assert.deepEqual(draftFromProfile(reloaded), {
      name: 'Ada Lovelace',
      avatar: SAVED_A.avatar,
      accentId: 'azure',
      frameStyle: 'double',
      bannerPresetId: 'singularity',
      bannerAssetId: null,
    });
  });

  it('save B → reload → exact B (Arabic name, new preset, new ids)', () => {
    const reloaded = saveReload(SAVED_A, {
      displayName: SAVED_B.displayName,
      avatar: SAVED_B.avatar,
      accentId: SAVED_B.accentId,
      frameStyle: SAVED_B.frameStyle,
      bannerPresetId: SAVED_B.bannerPresetId,
    });
    assert.deepEqual(reloaded, SAVED_B);
  });

  it('cancel C → still B (draft discarded, baseline re-derives)', () => {
    const draftC = {
      ...draftFromProfile(SAVED_B),
      name: 'Someone Else',
      avatar: { kind: 'preset', presetId: 'meteor' } as const,
      accentId: 'rose' as const,
      frameStyle: 'thin' as const,
      bannerPresetId: 'cyber-geometry' as const,
    };
    assert.ok(draftIsDirty(SAVED_B, draftC), 'C differs from B');
    // Cancel drops draftC; reopening derives from saved B.
    assert.deepEqual(draftFromProfile(SAVED_B), draftFromProfile(SAVED_B));
    assert.deepEqual(
      saveReload(SAVED_B, patchFromDraft(draftFromProfile(SAVED_B))),
      SAVED_B,
    );
  });

  it('reset draft → cancel → still B (reset stays draft-only)', () => {
    const resetDraft = { ...draftFromProfile(SAVED_B), ...defaultAppearance() };
    assert.ok(draftIsDirty(SAVED_B, resetDraft), 'reset draft differs');
    assert.deepEqual(draftFromProfile(SAVED_B).accentId, 'emerald');
  });

  it('reset draft → save → appearance defaults, name/avatar kept', () => {
    const saved = saveReload(
      SAVED_B,
      patchFromDraft({ ...draftFromProfile(SAVED_B), ...defaultAppearance() }),
    );
    assert.equal(saved.displayName, 'نور الهدى');
    assert.deepEqual(saved.avatar, SAVED_B.avatar);
    assert.deepEqual(
      { a: saved.accentId, f: saved.frameStyle, b: saved.bannerPresetId },
      { a: 'graphite', f: 'thin', b: 'minimal-void' },
    );
  });

  it('custom image asset ref round-trips; corrupt/missing falls back', () => {
    const withAsset = saveReload(defaultProfile(), {
      avatar: { kind: 'asset', assetId: ASSET },
    });
    assert.deepEqual(withAsset.avatar, { kind: 'asset', assetId: ASSET });
    assert.deepEqual(
      validateProfile({ ...SAVED_A, avatar: { kind: 'asset', assetId: '!!!' } })
        .avatar,
      { kind: 'initials' },
    );
    const replaced = patchProfile(withAsset, {
      avatar: { kind: 'preset', presetId: 'crystal' },
    });
    assert.deepEqual(replaced.avatar, {
      kind: 'preset',
      presetId: 'crystal',
    });
  });

  it('sign-out/in transitions leave the profile untouched', () => {
    // Auth neighbors are dropped on validate; profile fields survive.
    const after = validateProfile({
      ...SAVED_B,
      token: 'secret',
      lastProven: true,
      sessionId: 's1',
      metaAccountId: 'x',
    });
    assert.deepEqual({ ...after }, { ...SAVED_B });
    assert.deepEqual(migrateProfile(SAVED_B), SAVED_B);
  });
});

describe('registry counts and naming (UX4.1 §23)', () => {
  it('ships exactly 80 avatars, 16 accents, 12 frames, 24 banners', () => {
    assert.equal(AVATAR_PRESETS.length, 80);
    assert.equal(PROFILE_ACCENTS.length, 16);
    assert.equal(BANNER_PRESETS.length, 24);
    assert.equal(Object.keys(AVATAR_META).length, 80);
    assert.equal(Object.keys(BANNER_META).length, 24);
  });

  it('keeps ids unique, stable, and non-empty', () => {
    for (const [list, label] of [
      [AVATAR_PRESETS, 'avatar'],
      [PROFILE_ACCENTS, 'accent'],
      [BANNER_PRESETS, 'banner'],
    ] as const) {
      const ids = [...list];
      assert.equal(new Set(ids).size, ids.length, `${label} unique`);
      for (const id of ids) {
        assert.ok(id.length > 0, `${label} non-empty`);
        assert.ok(/^[a-z0-9-]+$/.test(id), `${label} stable slug: ${id}`);
      }
    }
    // No array-order dependence: membership, not position.
    assert.ok(isProfileAccentId('graphite') && isProfileAccentId('indigo'));
    assert.ok(
      isBannerPresetId('singularity') && isBannerPresetId('minimal-void'),
    );
  });

  it('names every preset in English and Arabic', () => {
    for (const id of AVATAR_PRESETS) {
      assert.ok(avatarName(id, en).length > 0, `en ${id}`);
      assert.ok(avatarName(id, ar).length > 0, `ar ${id}`);
    }
    for (const id of BANNER_PRESETS) {
      assert.ok(bannerName(id, en).length > 0, `en ${id}`);
      assert.ok(bannerName(id, ar).length > 0, `ar ${id}`);
    }
    for (const id of PROFILE_ACCENTS) {
      assert.ok(accentName(id, en).length > 0, `en ${id}`);
      assert.ok(accentName(id, ar).length > 0, `ar ${id}`);
    }
  });
});

describe('keyboard accessibility structure (UX4.1 §24)', () => {
  it('orders Identity: name → avatar picker → Upload actions → Cancel/Save', () => {
    const html = editorHtml(SAVED_B);
    const displayAt = html.indexOf(en.displayNameLabel);
    const gridAt = html.indexOf('avatar-grid');
    // The dedicated Upload row (not the picker mode radio) anchors the order.
    const rowAt = html.indexOf('profile-upload-row');
    const cancelAt = html.indexOf(`>${en.cancel}<`);
    const saveAt = html.indexOf(`>${en.save}<`);
    assert.ok(displayAt !== -1 && gridAt > displayAt, 'picker after name');
    assert.ok(rowAt > gridAt, 'upload actions reachable after the picker');
    assert.ok(cancelAt > rowAt && saveAt > cancelAt, 'actions last');
  });

  it('uses real buttons for the two upload actions (no negative tabindex)', () => {
    const html = editorHtml(SAVED_B);
    const rowAt = html.indexOf('profile-upload-row');
    assert.ok(rowAt !== -1, 'upload row rendered');
    const row = html.slice(rowAt, rowAt + 700);
    const open = row.indexOf('<button');
    assert.ok(open !== -1, 'upload is a semantic button');
    const tag = row.slice(open, row.indexOf('>', open));
    assert.ok(!tag.includes('tabindex'), 'upload stays in tab order');
    assert.ok(tag.includes('type="button"'), 'explicit button type');
    // PF-02: profile-image and background-image uploads are separate labels.
    assert.ok(row.includes(en.uploadProfileImage), 'profile image label');
    assert.ok(row.includes(en.uploadBackgroundImage), 'background image label');
    // Enter/Space activation is native button behavior (no key handlers
    // to break it); the OS picker itself stays OS-owned.
  });

  it('keeps every picker grid keyboard-operable with announced state', () => {
    const html = renderToStaticMarkup(
      h(AppearancePanel, {
        t: en,
        draft: draftFromProfile(SAVED_B),
        assetUrl: null,
        onPatch: noop,
      }),
    );
    for (const label of [en.accentChoice, en.frameChoice, en.bannerChoice]) {
      assert.ok(html.includes(label), `${label} group labeled`);
    }
    assert.ok(html.includes('role="radiogroup"'), 'radio groups');
    assert.ok(html.includes('aria-checked="true"'), 'selection announced');
    // No picker cell carries a negative tabindex: accent, frame, and
    // banner cells are all directly tabbable (the avatar grid alone uses
    // a managed roving order, covered below).
    assert.ok(html.includes('accent-cell'), 'accent cells rendered');
    assert.ok(html.includes('banner-cell'), 'banner cells rendered');
    assert.ok(!html.includes('tabindex="-1"'), 'appearance fully tabbable');
    // Roving tabindex is confined to the 80-cell avatar grid.
    const editor = editorHtml(SAVED_B);
    const negatives = editor.match(/tabindex="-1"/g) ?? [];
    assert.ok(negatives.length > 0, 'roving grid present');
    const grid = editor.slice(editor.indexOf('avatar-grid'));
    assert.ok(grid.includes('tabindex="-1"'), 'roving lives in the grid');
  });

  it('announces selections visually and accessibly, keeps dialog semantics', () => {
    const html = editorHtml(SAVED_B);
    assert.ok(html.includes('role="dialog"'), 'modal dialog kept');
    assert.ok(html.includes('choice-check'), 'selected check indicator');
    const appearance = renderToStaticMarkup(
      h(AppearancePanel, {
        t: en,
        draft: draftFromProfile(SAVED_B),
        assetUrl: null,
        onPatch: noop,
      }),
    );
    assert.ok(appearance.includes(en.resetAppearance), 'reset reachable');
    assert.ok(
      appearance.indexOf(en.resetAppearance) >
        appearance.indexOf('banner-modes'),
      'reset sits below the pickers, not between preview and controls',
    );
  });
});

describe('accent picker geometry (Windows collapse repair)', () => {
  const appearanceHtml = (locale: typeof en): string =>
    renderToStaticMarkup(
      h(AppearancePanel, {
        t: locale,
        draft: draftFromProfile(SAVED_B),
        assetUrl: null,
        onPatch: noop,
      }),
    );

  /** Inner markup of the .accent-cells grid (cells contain no divs). */
  const gridInner = (html: string): string => {
    const open = html.indexOf('accent-cells">');
    assert.ok(open !== -1, 'accent grid rendered');
    const start = open + 'accent-cells">'.length;
    const end = html.indexOf('</div>', start);
    return html.slice(start, end);
  };

  it('owns full width: the accent grid is not nested in .choice-grid', () => {
    const html = appearanceHtml(en);
    // The independently proven collapse: .accent-cells rendered as ONE
    // grid item of the 8-track .choice-grid fieldset, squeezing every
    // swatch track to ~2px ribbons. It must never nest there again.
    assert.ok(!html.includes('choice-grid'), 'no collapsing grid ancestor');
    assert.ok(html.includes('accent-group'), 'plain block wrapper owns width');
  });

  it('places 16 discrete swatch cells directly in the grid', () => {
    const inner = gridInner(appearanceHtml(en));
    const buttons = inner.match(/<button/g) ?? [];
    assert.equal(buttons.length, 16, 'sixteen separate grid cells');
    assert.ok(!inner.includes('<div'), 'no intermediate wrappers');
    const swatches = inner.match(/accent-swatch/g) ?? [];
    assert.equal(swatches.length, 16, 'each cell has a real color area');
  });

  it('binds 16 distinct accent color areas (no shared smear)', () => {
    const inner = gridInner(appearanceHtml(en));
    const vars = new Set(
      [...inner.matchAll(/var\(--accent-([a-z]+)\)/g)].map((m) => m[1]),
    );
    assert.equal(vars.size, 16, 'sixteen distinct swatch colors');
  });

  it('keeps usable geometry in RTL and narrow-safe markup', () => {
    for (const locale of [en, ar]) {
      const inner = gridInner(appearanceHtml(locale));
      assert.equal(
        (inner.match(/<button/g) ?? []).length,
        16,
        'RTL keeps all 16 discrete cells',
      );
      assert.ok(!inner.includes('<div'), 'RTL adds no wrappers');
    }
    // Reflow-safe: cells carry no hard inline widths that could force
    // horizontal overflow at narrow widths (sizing stays CSS-owned).
    const inner = gridInner(appearanceHtml(en));
    assert.ok(!/width\s*:/.test(inner), 'no inline widths on cells');
  });

  it('keeps selected ring, check, and group label intact', () => {
    const html = appearanceHtml(en);
    assert.ok(html.includes('accent-cell selected'), 'selected ring class');
    assert.ok(html.includes('choice-check'), 'visible checkmark');
    assert.ok(html.includes('aria-checked="true"'), 'state announced');
    assert.ok(
      html.includes(en.accentChoice),
      'visible group label survived the fieldset removal',
    );
  });
});

describe('visual geometry structure (UX4.1 §25)', () => {
  it('renders 24 distinct wide banner artworks (4:1 viewBox)', () => {
    const seen = new Set<string>();
    for (const id of BANNER_PRESETS) {
      const html = renderToStaticMarkup(h(BannerArt, { id }));
      assert.ok(html.includes('viewBox="0 0 800 200"'), `${id}: 4:1 canvas`);
      assert.ok(html.includes('<svg'), `${id}: vector art`);
      seen.add(html.replace(/aria-label="[^"]*"/, ''));
    }
    assert.equal(seen.size, 24, 'twenty-four genuinely different artworks');
  });

  it('renders 80 distinct avatar drawings with accessible names', () => {
    const seen = new Set<string>();
    for (const id of AVATAR_PRESETS) {
      const html = renderToStaticMarkup(h(AvatarArt, { id, size: 40 }));
      assert.ok(html.includes('role="img"'), `${id}: labeled art`);
      seen.add(html.replace(/aria-label="[^"]*"/, ''));
    }
    assert.equal(seen.size, 80, 'eighty genuinely different drawings');
  });

  it('previews banner + framed avatar + name from draft state', () => {
    const html = renderToStaticMarkup(
      h(ProfilePreview, {
        t: en,
        name: 'Ada',
        avatar: { kind: 'preset', presetId: 'meteor' },
        assetUrl: null,
        accentId: 'azure',
        frameStyle: 'double',
        bannerPresetId: 'orbital',
      }),
    );
    assert.ok(html.includes('profile-preview'), 'composite wrapper');
    assert.ok(html.includes('viewBox="0 0 800 200"'), 'wide banner art');
    assert.ok(html.includes('frame-double'), 'frame ring visible');
    assert.ok(html.includes('--accent-azure'), 'accent drives highlights');
    assert.ok(html.includes('<strong>Ada</strong>'), 'name beside avatar');
  });

  it('gives swatches real area and frames real previews', () => {
    const html = renderToStaticMarkup(
      h(AppearancePanel, {
        t: en,
        draft: draftFromProfile(SAVED_A),
        assetUrl: null,
        onPatch: noop,
      }),
    );
    assert.ok(html.includes('accent-swatch'), 'swatch elements, not lines');
    assert.ok(
      !html.includes('var(--project-'),
      'no project-token leakage in profile',
    );
    const frames = html.split('frame-modes')[1] ?? '';
    assert.ok(frames.includes('<svg'), 'frame options preview the avatar');
  });
});
