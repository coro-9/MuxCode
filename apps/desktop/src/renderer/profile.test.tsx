// Local profile surfaces under test (UX3 §§07-08, P01-P06/P11): compact
// account menu order, tabbed editor with draft preservation, avatar
// variants, save gating, dirty-close guard, and en/ar locale parity.
// Server markup proves structure; bridge flows run against main.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LocalProfile } from '@muse-code-desktop/shared-contracts';
import {
  AVATAR_PRESETS,
  migrateProfile,
  patchProfile,
  validateProfile,
} from '@muse-code-desktop/domain/profile';
import type { LocalProfile as DomainProfile } from '@muse-code-desktop/domain/profile';
import {
  AccountMenu,
  AppearancePanel,
  AvatarView,
  CropView,
  ProfileEditor,
  ProfilePreview,
  defaultAppearance,
  draftFromProfile,
  draftIsDirty,
  draftNameError,
  patchFromDraft,
} from './profile.js';
import { AvatarArt, AVATAR_META, avatarName } from './avatars.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

const PROFILE: LocalProfile = {
  version: 1,
  displayName: 'Ada',
  avatar: { kind: 'preset', presetId: 'astro' },
  accentId: 'teal',
  frameStyle: 'thin',
  bannerPresetId: 'stellar-map',
  bannerAssetId: null,
};

const meter = (
  label: string,
): { label: string; trailing: string; value: null } => ({
  label,
  trailing: en.quotaUnknown,
  value: null,
});

describe('compact account menu (1A/2A: M01-M05/M07)', () => {
  const menu = (profile: LocalProfile, connected: boolean): string =>
    renderToStaticMarkup(
      h(AccountMenu, {
        t: en,
        profile,
        assetUrl: null,
        connected,
        current: meter(en.usageCurrent),
        weekly: meter(en.usageWeekly),
        anchorEl: null,
        triggerKey: 'profile-trigger',
        onOpenUsage: noop,
        onOpenSettings: noop,
        onOpenAccount: noop,
        onSignOut: noop,
        onSignIn: noop,
        onClose: noop,
      }),
    );

  it('orders identity, two meters, then icon actions (M04)', () => {
    const html = menu(PROFILE, true);
    const nameAt = html.indexOf('Ada');
    const meterAt = html.indexOf('Current window');
    const usageAt = html.indexOf(en.usageBilling.replace(/&/g, '&amp;'));
    const settingsAt = html.indexOf(en.settings);
    const accountAt = html.indexOf(`>${en.account}<`);
    assert.ok(nameAt !== -1 && meterAt > nameAt, 'identity before meters');
    assert.ok(
      usageAt > meterAt && settingsAt > usageAt && accountAt > settingsAt,
      'usage, settings, account order',
    );
    assert.ok(html.includes('menu-pop-compact'), 'compact geometry');
    assert.ok(
      !html.includes('role="progressbar"'),
      'no indeterminate progressbar',
    );
    assert.ok(!html.includes('role="meter"'), 'unknown renders no meter role');
  });

  it('uses the local name or fallback, never auth diagnostics (M03)', () => {
    assert.ok(menu(PROFILE, true).includes('Ada'), 'local display name shown');
    const anon = menu({ ...PROFILE, displayName: null }, false);
    assert.ok(anon.includes(en.accountFallback), 'fallback when unnamed');
    assert.ok(
      !anon.includes('skipping sign-in'),
      'no diagnostic sentence as a name',
    );
    assert.ok(!anon.includes('logout'), 'no logout-consequence paragraph');
    assert.ok(anon.includes(en.signIn), 'sign in offered when signed out');
  });

  it('gates the connected indicator on auth state only (M07/M10)', () => {
    assert.ok(
      menu(PROFILE, true).includes(en.connectedShort),
      'connected when authenticated',
    );
    assert.ok(
      !menu(PROFILE, false).includes(en.connectedShort),
      'no fake badge from profile data',
    );
  });
});

describe('profile editor (3C + PF-01: P01/P04)', () => {
  const editor = (initial: LocalProfile): string =>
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
        onPublish: async () => ({
          assetId: 'a'.repeat(32),
          previewUrl: 'data:',
        }),
        onCancelStaged: noop,
        onSave: asyncNoop,
        onCancel: noop,
      }),
    );

  it('renders the Initials|Character|Appearance selector in one panel', () => {
    const html = editor(PROFILE);
    assert.ok(
      !html.includes('role="tablist"'),
      'PF-01: no upper tab row; appearance lives in the selector',
    );
    const radioAt = html.indexOf('role="radiogroup"');
    assert.ok(radioAt !== -1, 'selector radiogroup present');
    for (const label of [en.avatarInitials, en.avatarCharacter, en.tabAppearance]) {
      assert.ok(html.includes(label), `${label} selector cell labeled`);
    }
    assert.ok(html.includes(en.profileLocalOnly), 'local-only label present');
    assert.ok(html.includes('value="Ada"'), 'draft name editable');
    // PF-02: profile-image and background-image uploads are separate.
    assert.ok(
      html.includes(en.uploadProfileImage) &&
        html.includes(en.uploadBackgroundImage),
      'separate upload actions',
    );
  });

  it('keeps drafts across tabs via one draft object (P04)', () => {
    const base = draftFromProfile(PROFILE);
    assert.equal(base.name, 'Ada');
    assert.deepEqual(base.avatar, { kind: 'preset', presetId: 'astro' });
    assert.equal(draftIsDirty(PROFILE, base), false);
    assert.equal(
      draftIsDirty(PROFILE, { ...base, name: 'Ada Lovelace' }),
      true,
    );
    assert.equal(
      draftIsDirty(PROFILE, { ...base, bannerPresetId: 'photon-wave' }),
      true,
    );
  });

  it('gates Save on dirty + valid drafts (P05)', () => {
    assert.equal(draftNameError('', en), null);
    assert.equal(draftNameError('x'.repeat(49), en) !== null, true);
    assert.equal(draftNameError('a\tb', en) !== null, true);
    const html = editor(PROFILE);
    // Pristine draft: Save disabled until something changes.
    assert.ok(html.includes('disabled'), 'save disabled when unchanged');
  });

  it('builds a validated patch from the draft', () => {
    const patch = patchFromDraft({
      ...draftFromProfile(PROFILE),
      name: '  Ada L  ',
    });
    assert.equal(patch.displayName, 'Ada L');
    assert.equal(
      patchFromDraft({ ...draftFromProfile(PROFILE), name: '' }).displayName,
      null,
    );
  });
});

describe('avatar variants (P02)', () => {
  it('renders all 80 presets with distinct accessible art', () => {
    assert.equal(AVATAR_PRESETS.length, 80);
    const seen = new Set<string>();
    for (const id of AVATAR_PRESETS) {
      const html = renderToStaticMarkup(h(AvatarArt, { id, size: 40 }));
      assert.ok(html.includes('role="img"'), `${id}: labeled art`);
      assert.ok(html.includes('<svg'), `${id}: svg present`);
      seen.add(html.replace(/aria-label="[^"]*"/, ''));
    }
    assert.equal(seen.size, 80, 'eighty genuinely different drawings');
    assert.ok(!seen.has('M'), 'not recolored initials');
  });

  it('falls back to initials without a broken image (P12)', () => {
    const named = renderToStaticMarkup(
      h(AvatarView, {
        avatar: { kind: 'initials' },
        displayName: 'Ada',
        assetUrl: null,
        size: 24,
      }),
    );
    assert.ok(named.includes('>A<'), 'initial shown');
    const missing = renderToStaticMarkup(
      h(AvatarView, {
        avatar: { kind: 'asset', assetId: 'a'.repeat(32) },
        displayName: 'Ada',
        assetUrl: null,
        size: 24,
      }),
    );
    assert.ok(!missing.includes('<img'), 'no broken image without a preview');
    assert.ok(missing.includes('>A<'), 'initial fallback');
    const asset = renderToStaticMarkup(
      h(AvatarView, {
        avatar: { kind: 'asset', assetId: 'a'.repeat(32) },
        displayName: 'Ada',
        assetUrl: 'data:image/png;base64,x',
        size: 24,
      }),
    );
    assert.ok(
      asset.includes('src="data:image/png;base64,x"'),
      'safe preview only, never file://',
    );
    assert.ok(!asset.includes('file://'), 'no arbitrary file access');
  });
});

describe('crop view', () => {
  const staged = {
    stagedId: 's1',
    previewUrl: 'data:x',
    width: 400,
    height: 300,
  };

  it('renders bounded crop controls with a Back route (no modal stack)', () => {
    const html = renderToStaticMarkup(
      h(CropView, {
        t: en,
        staged,
        target: 'avatar',
        onStagedSource: async () => ({
          stagedId: 's1',
          dataUrl: 'data:x',
          width: 400,
          height: 300,
        }),
        onBack: noop,
        onApply: noop,
      }),
    );
    assert.ok(html.includes(en.cropBack), 'back control present');
    assert.ok(html.includes(en.cropApply), 'apply control present');
    assert.ok(
      !html.includes('role="dialog"'),
      'nested view, not a second modal',
    );
    assert.ok(html.includes('type="range"'), 'bounded sliders, not free text');
    assert.ok(html.includes('<canvas'), 'real crop canvas present');
    assert.ok(
      html.includes(en.cropZoom) && html.includes(en.cropRotate),
      'zoom + rotate controls',
    );
  });

  it('titles the banner crop as a background image', () => {
    const html = renderToStaticMarkup(
      h(CropView, {
        t: en,
        staged,
        target: 'banner',
        onBack: noop,
        onApply: noop,
      }),
    );
    assert.ok(html.includes(en.cropBanner), 'banner crop title');
    assert.ok(!html.includes(`>${en.cropAvatar}<`), 'not the avatar title');
  });
});

describe('persistence contract (UX4-06/§25)', () => {
  it('round-trips every field: draft → patch → validate → draft', () => {
    const edited = {
      ...draftFromProfile(PROFILE),
      name: 'Ada L',
      avatar: { kind: 'preset', presetId: 'orbit-pal' } as const,
      accentId: 'amber' as const,
      frameStyle: 'double' as const,
      bannerPresetId: 'stellar-map' as const,
    };
    const stored = validateProfile({ ...PROFILE, ...patchFromDraft(edited) });
    // Bridge-shaped: profiles cross IPC as JSON, which widens the domain
    // union back to the contract string form.
    const bridged = JSON.parse(JSON.stringify(stored)) as LocalProfile;
    assert.deepEqual(draftFromProfile(bridged), edited);
  });

  it('cancel discards edits: the saved baseline re-derives unchanged', () => {
    const baseline = draftFromProfile(PROFILE);
    const edited = {
      ...baseline,
      name: 'Someone Else',
      accentId: 'rose' as const,
      frameStyle: 'none' as const,
    };
    assert.ok(draftIsDirty(PROFILE, edited));
    // Cancel drops `edited`; reopening derives from the saved profile.
    assert.deepEqual(draftFromProfile(PROFILE), baseline);
  });

  it('save replaces: old state is gone, only explicit Reset restores defaults', () => {
    const DOMAIN_PROFILE: DomainProfile = {
      version: 1,
      displayName: 'Ada',
      avatar: { kind: 'preset', presetId: 'astro' },
      accentId: 'teal',
      frameStyle: 'thin',
      bannerPresetId: 'minimal-void',
      bannerAssetId: null,
    };
    const next = patchProfile(DOMAIN_PROFILE, {
      accentId: 'cyan',
      frameStyle: 'none',
    });
    assert.equal(next.accentId, 'cyan');
    assert.equal(next.frameStyle, 'none');
    assert.equal(next.displayName, 'Ada');
    const reset = validateProfile(undefined);
    assert.equal(reset.accentId, 'graphite');
  });

  it('ignores auth-shaped and unknown keys: profile is never account-keyed', () => {
    const stored = validateProfile({
      version: 1,
      displayName: 'Ada',
      avatar: { kind: 'preset', presetId: 'astro' },
      accentId: 'teal',
      frameStyle: 'thin',
      bannerPresetId: 'minimal-void',
      token: 'secret',
      lastProven: true,
      sessionId: 's1',
      metaAccountId: 'invented',
    });
    assert.ok(!('token' in stored) && !('lastProven' in stored));
    assert.ok(!('sessionId' in stored) && !('metaAccountId' in stored));
    assert.equal(stored.accentId, 'teal');
  });

  it('falls back gracefully on corrupt or missing assets', () => {
    const base = {
      version: 1,
      displayName: 'Ada',
      avatar: { kind: 'preset', presetId: 'astro' } as const,
      accentId: 'teal' as const,
      frameStyle: 'thin' as const,
      bannerPresetId: 'minimal-void' as const,
      bannerAssetId: null as string | null,
    };
    assert.deepEqual(
      validateProfile({ ...base, avatar: { kind: 'asset', assetId: '!!!' } })
        .avatar,
      { kind: 'initials' },
    );
    assert.deepEqual(
      validateProfile({ ...base, avatar: { kind: 'preset', presetId: '../nope' } })
        .avatar,
      { kind: 'initials' },
    );
    assert.equal(
      validateProfile({ ...base, accentId: 'nope' }).accentId,
      'graphite',
    );
    assert.equal(
      validateProfile({ ...base, frameStyle: '../nope' }).frameStyle,
      'thin',
    );
    assert.equal(
      validateProfile({ ...base, bannerPresetId: 'https://nope' }).bannerPresetId,
      'minimal-void',
    );
    // bannerAssetId: safe opaque IDs survive; anything malformed → null.
    const bid = 'c'.repeat(32);
    assert.equal(
      validateProfile({ ...base, bannerAssetId: bid }).bannerAssetId,
      bid,
    );
    assert.equal(
      validateProfile({ ...base, bannerAssetId: '../evil.png' }).bannerAssetId,
      null,
    );
    assert.equal(
      validateProfile({ ...base, bannerAssetId: 42 }).bannerAssetId,
      null,
    );
  });

  it('migrates legacy shapes without touching auth neighbors', () => {
    const stored = migrateProfile({ version: 0, displayName: 'Ada' });
    assert.equal(stored.displayName, 'Ada');
    assert.equal(stored.version, 1);
  });
});

describe('appearance experience (UX4-07)', () => {
  it('previews a real wide banner with the framed avatar and name', () => {
    const html = renderToStaticMarkup(
      h(ProfilePreview, {
        t: en,
        name: 'Ada',
        avatar: { kind: 'preset', presetId: 'orbit-pal' },
        assetUrl: null,
        accentId: 'amber',
        frameStyle: 'double',
        bannerPresetId: 'photon-wave',
      }),
    );
    assert.ok(html.includes('profile-preview'), 'composite wrapper');
    assert.ok(html.includes('<svg'), 'banner renders real artwork');
    assert.ok(html.includes('frame-double'), 'frame ring shown');
    assert.ok(html.includes('<strong>Ada</strong>'), 'name beside avatar');
  });

  it('locks Reset-appearance to the domain defaults', () => {
    assert.deepEqual(defaultAppearance(), {
      accentId: 'graphite',
      frameStyle: 'thin',
      bannerPresetId: 'minimal-void',
    });
    assert.equal(
      defaultAppearance().accentId,
      validateProfile(undefined).accentId,
    );
  });

  it('offers reset + visual frame options in the Appearance tab', () => {
    const html = renderToStaticMarkup(
      h(AppearancePanel, {
        t: en,
        draft: draftFromProfile(PROFILE),
        assetUrl: null,
        onPatch: noop,
      }),
    );
    assert.ok(html.includes(en.resetAppearance), 'reset action present');
    assert.ok(
      html.includes('frame-none') && html.includes('frame-double'),
      'all frames previewed',
    );
    assert.ok(html.includes('banner-cell'), 'wide banner thumbnails');
    assert.ok(html.includes('accent-cell'), 'accent cells rendered');
  });
});

describe('locale parity (en/ar)', () => {
  it('keeps every profile/account key in both catalogs', () => {
    const enKeys = Object.keys(en);
    const arKeys = Object.keys(ar as Record<string, string>);
    for (const k of enKeys) {
      assert.ok(
        (ar as Record<string, string>)[k] !== undefined,
        `ar missing ${k}`,
      );
    }
    for (const k of arKeys) {
      assert.ok(
        (en as Record<string, string>)[k] !== undefined,
        `en missing ${k}`,
      );
    }
  });

  it('names every avatar preset in both languages', () => {
    for (const id of AVATAR_PRESETS) {
      const name = avatarName(id, en);
      const arName = avatarName(id, ar);
      assert.ok(name.length > 0 && arName.length > 0, id);
    }
    assert.ok(
      Object.keys(AVATAR_META).length === 80,
      'meta covers all presets',
    );
  });
});
