import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JsonStore } from '@muse-code-desktop/persistence';
import {
  AVATAR_PRESETS, BANNER_PRESETS, FRAME_STYLES, PROFILE_ART_ID_MAX, PROFILE_VERSION,
  defaultProfile, isStoredProfileArtId, migrateProfile, patchProfile,
  resolveAvatarRef, resolveBannerPresetId, resolveFrameStyle, validateProfile,
} from '@muse-code-desktop/domain/profile';
import { AvatarView, BannerView, defaultAppearance, draftFromProfile, draftIsDirty, patchFromDraft } from './profile.js';
import { ProfileFrame } from './frames.js';

const future = {
  ...defaultProfile(),
  displayName: 'User',
  avatar: { kind: 'preset' as const, presetId: 'future-avatar-x' },
  frameStyle: 'future-frame-x',
  bannerPresetId: 'future-banner-x',
  accentId: 'blue' as const,
};

describe('F-01 stored profile identifiers', () => {
  for (const field of ['avatar', 'frameStyle', 'bannerPresetId'] as const) {
    it(`preserves unknown ${field} through load and unrelated save`, () => {
      const input = { ...defaultProfile(), [field]: future[field] };
      const loaded = migrateProfile(JSON.parse(JSON.stringify(input)));
      const saved = patchProfile(loaded, { displayName: 'New name' });
      assert.deepEqual(saved[field], input[field]);
    });
  }

  it('preserves all three unknown IDs through an editor name-only Save', () => {
    const stored = migrateProfile(future);
    const draft = draftFromProfile(stored);
    draft.name = 'New name';
    const saved = patchProfile(stored, patchFromDraft(draft));
    assert.deepEqual(saved, { ...future, displayName: 'New name' });
  });

  it('preserves all three unknown IDs through an editor accent-only Save', () => {
    const stored = migrateProfile(future);
    const draft = draftFromProfile(stored);
    draft.accentId = 'rose';
    assert.deepEqual(patchProfile(stored, patchFromDraft(draft)), { ...future, accentId: 'rose' });
  });

  it('keeps all unknown IDs on normalization and editor open/close without creating a dirty draft', () => {
    const stored = migrateProfile(future);
    assert.deepEqual(stored, future);
    for (let reopen = 0; reopen < 3; reopen++) {
      const draft = draftFromProfile(stored);
      assert.equal(draftIsDirty(stored, draft), false);
      assert.deepEqual(patchProfile(stored, patchFromDraft(draft)), future);
      assert.deepEqual(migrateProfile(stored), future);
    }
  });

  for (const [field, replacement] of [
    ['avatar', { kind: 'preset', presetId: 'cat' }],
    ['frameStyle', 'orbital-arcs'],
    ['bannerPresetId', 'singularity'],
  ] as const) {
    it(`explicitly replacing ${field} leaves all sibling fields untouched`, () => {
      const stored = migrateProfile(future);
      const draft = { ...draftFromProfile(stored), [field]: replacement };
      assert.equal(draftIsDirty(stored, draft), true);
      assert.deepEqual(patchProfile(stored, patchFromDraft(draft)), { ...future, [field]: replacement });
    });
  }

  it('Reset followed by Save replaces only accent/frame/banner; Cancel leaves stored state intact', () => {
    const stored = migrateProfile(future);
    const reset = { ...draftFromProfile(stored), ...defaultAppearance() };
    assert.deepEqual(stored, future); // Draft Reset and discarding it cause no write.
    assert.deepEqual(patchProfile(stored, patchFromDraft(reset)), { ...future, ...defaultAppearance() });
    assert.deepEqual(reset.avatar, future.avatar);
    assert.equal(reset.name, future.displayName);
  });

  it('current known IDs still validate, resolve and persist identically', () => {
    for (const [i, id] of AVATAR_PRESETS.entries()) {
      const input = { ...future, avatar: { kind: 'preset' as const, presetId: id },
        frameStyle: FRAME_STYLES[i % FRAME_STYLES.length], bannerPresetId: BANNER_PRESETS[i % BANNER_PRESETS.length] };
      const stored = validateProfile(input);
      assert.deepEqual(stored, input);
      assert.deepEqual(resolveAvatarRef(stored.avatar), input.avatar);
      assert.equal(resolveFrameStyle(stored.frameStyle), input.frameStyle);
      assert.equal(resolveBannerPresetId(stored.bannerPresetId), input.bannerPresetId);
      assert.deepEqual(patchProfile(stored, patchFromDraft(draftFromProfile(stored))), input);
    }
  });

  it('rejects malformed/non-string identifiers while preserving unrelated fields', () => {
    const invalid: unknown[] = [null, undefined, 42, true, {}, [], '', ' bad', 'bad ', 'a\nb', '../image',
      'C:\\image', 'https://example.test/a', '<svg>', 'url(image)', 'x y', '__proto__', 'a--b', 'A', 'a'.repeat(129)];
    for (const value of invalid) {
      assert.equal(isStoredProfileArtId(value), false);
      const result = validateProfile({ ...future, avatar: { kind: 'preset', presetId: value }, frameStyle: value, bannerPresetId: value });
      assert.deepEqual(result, { ...future, avatar: { kind: 'initials' }, frameStyle: 'thin', bannerPresetId: 'minimal-void' });
    }
    for (const shape of [null, [], 'preset', { presetId: 'future-id' }, { kind: 'unknown', presetId: 'future-id' }]) {
      assert.deepEqual(validateProfile({ ...future, avatar: shape }).avatar, { kind: 'initials' });
    }
  });

  it('bounds opaque slugs and does not interpret inherited object-property names as registry entries', () => {
    assert.equal(PROFILE_ART_ID_MAX, 128);
    for (const id of ['a', 'a'.repeat(128), 'future-avatar-123', 'constructor']) {
      assert.equal(isStoredProfileArtId(id), true);
      const p = validateProfile({ ...future, avatar: { kind: 'preset', presetId: id }, frameStyle: id, bannerPresetId: id });
      assert.deepEqual(p.avatar, { kind: 'preset', presetId: id });
      assert.equal(p.frameStyle, id); assert.equal(p.bannerPresetId, id);
      assert.deepEqual(resolveAvatarRef(p.avatar), { kind: 'initials' });
      assert.equal(resolveFrameStyle(id), 'thin'); assert.equal(resolveBannerPresetId(id), 'minimal-void');
    }
  });

  it('renders only local fallbacks without emitting unknown IDs into CSS, URLs or markup', () => {
    const avatar = renderToStaticMarkup(h(AvatarView, { avatar: future.avatar, displayName: 'User', assetUrl: null }));
    const frame = renderToStaticMarkup(h(ProfileFrame, { frame: future.frameStyle, accent: 'blue', size: 24, children: 'U' }));
    const banner = renderToStaticMarkup(h(BannerView, { preset: future.bannerPresetId }));
    assert.match(avatar, /avatar-initials/); assert.match(frame, /frame-thin/); assert.match(banner, /Minimal Void/);
    assert.doesNotMatch(avatar + frame + banner, /future-(avatar|frame|banner)-x/);
    assert.doesNotMatch(avatar + frame + banner, /https?:|foreignObject|<script/);
    assert.deepEqual(future.avatar, { kind: 'preset', presetId: 'future-avatar-x' });
  });

  it('preserves safe unknown IDs through actual disk Save and fresh JsonStore reload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mux01-f01-'));
    try {
      const file = join(dir, 'profile.json');
      const defaults = { version: 1, profile: defaultProfile() };
      await writeFile(file, JSON.stringify({ version: 1, profile: future }));
      const store = new JsonStore(file, defaults);
      const stored = migrateProfile((await store.load()).data.profile);
      const draft = { ...draftFromProfile(stored), name: 'New name', accentId: 'rose' as const };
      await store.save({ version: 1, profile: migrateProfile(patchProfile(stored, patchFromDraft(draft))) });
      const restartedStore = new JsonStore(file, defaults);
      const reopened = migrateProfile((await restartedStore.load()).data.profile);
      assert.deepEqual(reopened, { ...future, displayName: 'New name', accentId: 'rose' });
      assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).profile, reopened);
    } finally {
      const target = resolve(dir);
      assert.equal(dirname(target), resolve(tmpdir())); assert.ok(basename(target).startsWith('mux01-f01-'));
      await rm(target, { recursive: true, force: true });
    }
  });

  it('restores new selections after older-like registry fallback and unrelated save', () => {
    const selected = validateProfile({ ...future, avatar: { kind: 'preset', presetId: 'cat' }, frameStyle: 'orbital-arcs', bannerPresetId: 'quantum-garden' });
    const olderView = {
      avatar: resolveAvatarRef(selected.avatar, AVATAR_PRESETS.slice(0, 40)),
      frameStyle: resolveFrameStyle(selected.frameStyle, FRAME_STYLES.slice(0, 3)),
      bannerPresetId: resolveBannerPresetId(selected.bannerPresetId, BANNER_PRESETS.slice(0, 16)),
    };
    assert.deepEqual(olderView, { avatar: { kind: 'initials' }, frameStyle: 'thin', bannerPresetId: 'minimal-void' });
    const draft = { ...draftFromProfile(selected), name: 'Older-like edit' };
    const reopened = migrateProfile(JSON.parse(JSON.stringify(patchProfile(selected, patchFromDraft(draft)))));
    assert.deepEqual(reopened, { ...selected, displayName: 'Older-like edit' });
    assert.deepEqual(resolveAvatarRef(reopened.avatar), selected.avatar);
    assert.equal(resolveFrameStyle(reopened.frameStyle), selected.frameStyle);
    assert.equal(resolveBannerPresetId(reopened.bannerPresetId), selected.bannerPresetId);
  });

  it('keeps uploaded asset validation, rendering and unrelated Save unchanged', () => {
    const asset = { kind: 'asset' as const, assetId: 'a'.repeat(32) };
    const stored = validateProfile({ ...future, avatar: asset });
    const saved = patchProfile(stored, patchFromDraft({ ...draftFromProfile(stored), name: 'Upload user' }));
    assert.deepEqual(saved, { ...future, avatar: asset, displayName: 'Upload user' });
    assert.deepEqual(resolveAvatarRef(saved.avatar), asset);
    const html = renderToStaticMarkup(h(AvatarView, { avatar: saved.avatar, displayName: 'User', assetUrl: 'data:image/png;base64,AA==' }));
    assert.match(html, /<img/); assert.match(html, /data:image\/png;base64,AA==/);
    assert.deepEqual(validateProfile({ ...future, avatar: { kind: 'asset', assetId: '../asset.png' } }).avatar, { kind: 'initials' });
  });

  it('retains schema version/default pins and legacy alias migrations', () => {
    assert.equal(PROFILE_VERSION, 1);
    assert.deepEqual(migrateProfile(null), { version: 1, displayName: null, avatar: { kind: 'initials' }, accentId: 'graphite', frameStyle: 'thin', bannerPresetId: 'minimal-void', bannerAssetId: null });
    for (const version of [undefined, 0, 1, 2]) {
      const once = migrateProfile({ ...future, version });
      assert.deepEqual(once, future); assert.deepEqual(migrateProfile(once), once);
    }
    assert.equal(validateProfile({ bannerPresetId: 'dots' }).bannerPresetId, 'stellar-map');
    assert.equal(validateProfile({ accentId: 'green' }).accentId, 'emerald');
  });
});
