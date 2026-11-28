// Local profile under test (UX3 §§08-09, P03/P04/P13): name bounds and
// safety, avatar refs, accents/frames/banners, additive migration, and
// section-only corrupt recovery. Pure module; no DOM, no Node.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_PRESETS,
  BANNER_PRESETS,
  PROFILE_ACCENTS,
  PROFILE_NAME_MAX,
  cleanAvatarRef,
  cleanDisplayName,
  defaultProfile,
  isAvatarAssetId,
  isAvatarPresetId,
  migrateProfile,
  patchProfile,
  profileInitials,
  validateProfile,
} from './profile.js';

describe('display names (P03)', () => {
  it('bounds names at 48 code points and trims', () => {
    assert.equal(PROFILE_NAME_MAX, 48);
    assert.equal(cleanDisplayName('  Ada  '), 'Ada');
    assert.equal(cleanDisplayName(''), null);
    assert.equal(cleanDisplayName('   '), null);
    assert.equal(cleanDisplayName('x'.repeat(48)), 'x'.repeat(48));
    assert.equal(cleanDisplayName('x'.repeat(49)), null);
    // Emoji count as one code point each.
    const bots48 = '🤖'.repeat(48);
    const kept = cleanDisplayName(bots48);
    assert.equal(kept, bots48);
    assert.equal(Array.from(kept ?? '').length, 48);
    assert.equal(cleanDisplayName('🤖'.repeat(49)), null);
  });

  it('rejects control characters but preserves Arabic joining and marks', () => {
    assert.equal(cleanDisplayName('a\tb'), null);
    assert.equal(cleanDisplayName('a\nb'), null);
    assert.equal(cleanDisplayName('a\u007fb'), null);
    assert.equal(cleanDisplayName('a\u0085b'), null);
    assert.equal(cleanDisplayName('a\u2028b'), null);
    const arabic = 'مُحَمَّد السَّلام';
    assert.equal(cleanDisplayName(arabic), arabic);
    assert.equal(cleanDisplayName('نور الهدى 🤖'), 'نور الهدى 🤖');
  });

  it('renders as text with a clear fallback, never a broken blank row', () => {
    assert.equal(validateProfile({ displayName: '' }).displayName, null);
    assert.equal(defaultProfile().displayName, null);
    assert.equal(profileInitials(null), 'M');
    assert.equal(profileInitials('  '), 'M');
  });

  it('derives bounded initials without executing markup', () => {
    assert.equal(profileInitials('Ada Lovelace'), 'A');
    assert.equal(profileInitials('محمد'), 'م');
    assert.equal(profileInitials('<b>x'), 'B');
    assert.equal(profileInitials('🤖 pal'), 'P');
  });
});

describe('avatar refs (P02/P07)', () => {
  it('ships 80 distinct preset IDs', () => {
    assert.equal(AVATAR_PRESETS.length, 80);
    assert.equal(new Set(AVATAR_PRESETS).size, 80);
    for (const id of AVATAR_PRESETS) {
      assert.ok(isAvatarPresetId(id), id);
    }
    assert.ok(!isAvatarPresetId('meta-avatar'));
  });

  it('accepts preset and opaque-asset refs, defaults to initials', () => {
    assert.deepEqual(cleanAvatarRef({ kind: 'preset', presetId: 'astro' }), { kind: 'preset', presetId: 'astro' });
    const assetId = 'a'.repeat(32);
    assert.ok(isAvatarAssetId(assetId));
    assert.deepEqual(cleanAvatarRef({ kind: 'asset', assetId }), { kind: 'asset', assetId });
    assert.deepEqual(cleanAvatarRef({ kind: 'preset', presetId: 'nope' }), { kind: 'preset', presetId: 'nope' });
    assert.deepEqual(cleanAvatarRef({ kind: 'preset', presetId: '../nope' }), { kind: 'initials' });
    assert.deepEqual(cleanAvatarRef({ kind: 'asset', assetId: '../../evil.png' }), { kind: 'initials' });
    assert.deepEqual(cleanAvatarRef(null), { kind: 'initials' });
  });
});

describe('appearance choices (P11)', () => {
  it('offers 16 accents, 12 frame modes, 24 banners', () => {
    assert.equal(PROFILE_ACCENTS.length, 16);
    assert.equal(new Set(PROFILE_ACCENTS).size, 16);
    assert.equal(BANNER_PRESETS.length, 24);
    assert.equal(new Set(BANNER_PRESETS).size, 24);
    const p = validateProfile({ accentId: 'lime', frameStyle: 'double', bannerPresetId: 'photon-wave' });
    assert.equal(p.accentId, 'lime');
    assert.equal(p.frameStyle, 'double');
    assert.equal(p.bannerPresetId, 'photon-wave');
    const bad = validateProfile({ accentId: 'nope', frameStyle: '../thick', bannerPresetId: 'https://video' });
    assert.equal(bad.accentId, 'graphite');
    assert.equal(bad.frameStyle, 'thin');
    assert.equal(bad.bannerPresetId, 'minimal-void');
  });

  it('maps legacy pre-UX4.1 accent and banner ids forward', () => {
    assert.equal(validateProfile({ accentId: 'slate' }).accentId, 'graphite');
    assert.equal(validateProfile({ accentId: 'teal' }).accentId, 'teal');
    assert.equal(validateProfile({ accentId: 'plum' }).accentId, 'rose');
    assert.equal(validateProfile({ accentId: 'yellow' }).accentId, 'amber');
    assert.equal(validateProfile({ accentId: 'green' }).accentId, 'emerald');
    assert.equal(validateProfile({ bannerPresetId: 'neutral' }).bannerPresetId, 'minimal-void');
    assert.equal(validateProfile({ bannerPresetId: 'dots' }).bannerPresetId, 'stellar-map');
    assert.equal(validateProfile({ bannerPresetId: 'wave' }).bannerPresetId, 'photon-wave');
    assert.equal(validateProfile({ bannerPresetId: 'grid' }).bannerPresetId, 'holographic-grid');
  });
});

describe('patch and migration (P04/P13)', () => {
  it('patches field-by-field without dropping sibling fields', () => {
    const base = validateProfile({ displayName: 'Ada', accentId: 'teal' });
    const next = patchProfile(base, { bannerPresetId: 'stellar-map' });
    assert.equal(next.displayName, 'Ada');
    assert.equal(next.accentId, 'teal');
    assert.equal(next.bannerPresetId, 'stellar-map');
    assert.deepEqual(patchProfile(base, 'nope'), base);
  });

  it('keeps a safe banner asset id, clears malformed ones independently', () => {
    const bid = 'd'.repeat(32);
    const withAsset = validateProfile({ bannerAssetId: bid });
    assert.equal(withAsset.bannerAssetId, bid);
    // Absent in older stored profiles → null, never an error.
    assert.equal(validateProfile({ displayName: 'Ada' }).bannerAssetId, null);
    for (const bad of [42, {}, [], '', 'a'.repeat(31), 'G'.repeat(32), '../x']) {
      assert.equal(validateProfile({ bannerAssetId: bad }).bannerAssetId, null);
    }
    // Sibling fields are untouched by a banner-asset patch either way.
    const cleared = patchProfile(withAsset, { bannerAssetId: null });
    assert.equal(cleared.bannerAssetId, null);
    const preset = patchProfile(withAsset, { bannerPresetId: 'aurora-arc', bannerAssetId: null });
    assert.equal(preset.bannerPresetId, 'aurora-arc');
    assert.equal(preset.bannerAssetId, null);
  });

  it('migrates additively, idempotently, and recovers corrupt sections only', () => {
    const once = migrateProfile({ displayName: 'Ada' });
    assert.deepEqual(migrateProfile(once), once);
    assert.deepEqual(migrateProfile(null), defaultProfile());
    assert.deepEqual(migrateProfile('garbage'), defaultProfile());
    // A corrupt name recovers to fallback; valid siblings survive.
    const partial = migrateProfile({ displayName: 'a\tb', accentId: 'pink' });
    assert.equal(partial.displayName, null);
    assert.equal(partial.accentId, 'pink');
  });
});
