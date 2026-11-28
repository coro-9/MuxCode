// Settings registry under test (V3 §08): fixed navigation order, icon and
// label-key coverage, deep-link validity, and a search index that only ever
// consults registry metadata — transcripts are never searchable.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GENERAL_ROWS,
  SETTINGS_ORDER,
  SETTINGS_SECTIONS,
  generalDefaultsMatchDomain,
  generalRowById,
  matchGeneralRow,
  modifiedGeneralRows,
  searchSettingsSections,
  validateSettingsDeepLink,
  type SettingsSection,
} from './settings-registry.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';
import {
  defaultPreferences,
  validatePreferences,
  type AppPreferences,
} from '@muse-code-desktop/domain/preferences';

const labels = Object.fromEntries(
  SETTINGS_ORDER.map((id) => [id, String(en[SETTINGS_SECTIONS[id].titleKey])]),
) as Record<SettingsSection, string>;

describe('registry shape', () => {
  it('follows the §08 navigation order', () => {
    // MUX-04 §04: the legacy standalone Models entry is removed — the
    // canonical picker lives in the composer. The 'models' id stays a
    // valid deep-link (redirected to the workspace composer by shell).
    // Beta.12.4: 'plugins' left Settings for the main-screen gallery;
    // like 'models' its id stays a valid deep-link that shell redirects.
    assert.deepEqual(
      [...SETTINGS_ORDER],
      [
        'muxboost',
        'general',
        'appearance',
        'chat',
        'projects',
        'permissions',
        'skills',
        'usage',
        'account',
        'runtime',
        'about',
      ],
    );
    assert.equal(validateSettingsDeepLink('models'), 'models');
    assert.equal(validateSettingsDeepLink('plugins'), 'plugins');
  });

  it('covers every section with an icon, title key, and scope key', () => {
    for (const id of SETTINGS_ORDER) {
      const meta = SETTINGS_SECTIONS[id];
      assert.equal(meta.id, id);
      assert.ok(
        typeof meta.icon === 'string' && meta.icon.length > 0,
        `${id} icon`,
      );
      assert.ok(meta.titleKey in en, `${id} titleKey`);
      assert.ok(meta.scopeKey in en, `${id} scopeKey`);
      assert.ok(meta.titleKey in ar, `${id} Arabic title`);
      assert.ok(meta.scopeKey in ar, `${id} Arabic scope`);
      assert.ok(meta.keywords.length > 0, `${id} keywords`);
    }
  });
});

describe('deep links', () => {
  it('accepts registry IDs and rejects everything else', () => {
    assert.equal(validateSettingsDeepLink('usage'), 'usage');
    assert.equal(validateSettingsDeepLink('account'), 'account');
    assert.equal(validateSettingsDeepLink('billing'), null);
    assert.equal(validateSettingsDeepLink(''), null);
    assert.equal(validateSettingsDeepLink('../secret'), null);
  });
});

describe('search', () => {
  it('returns the full order on an empty query', () => {
    assert.deepEqual(searchSettingsSections('  ', labels), [...SETTINGS_ORDER]);
  });

  it('matches translated labels, IDs, and keywords', () => {
      assert.ok(searchSettingsSections('coding',labels).includes('appearance'),'Live Coding remains findable regardless of keyword capitalization');
      assert.ok(searchSettingsSections('LIVE CODING',labels).includes('appearance'));
    assert.ok(searchSettingsSections('billing', labels).includes('usage'));
    assert.ok(searchSettingsSections('theme', labels).includes('appearance'));
    assert.ok(searchSettingsSections('sign out', labels).includes('account'));
    const arabic = Object.fromEntries(
      SETTINGS_ORDER.map((id) => [
        id,
        String(ar[SETTINGS_SECTIONS[id].titleKey]),
      ]),
    ) as Record<SettingsSection, string>;
    assert.ok(searchSettingsSections('المشاريع', arabic).includes('projects'));
  });

  it('reports no match honestly', () => {
    assert.deepEqual(searchSettingsSections('zzz-no-such-setting', labels), []);
  });

  it('never consults transcript text', () => {
    // A phrase that could only come from conversation history matches nothing.
    assert.deepEqual(
      searchSettingsSections('the model told me my password', labels),
      [],
    );
    // Results are always registry IDs, never message content.
    for (const id of searchSettingsSections('a', labels)) {
      assert.ok(id in SETTINGS_SECTIONS, id);
    }
  });
});

describe('general row registry (§22/§23)', () => {
  it('declares the fourteen existing rows plus approved Muse sleep with unique IDs and groups', () => {
    assert.equal(GENERAL_ROWS.length, 15);
    assert.deepEqual(new Set(GENERAL_ROWS.map((r) => r.id)).size, 15);
    const groups = new Set(GENERAL_ROWS.map((r) => r.group));
    assert.deepEqual([...groups].sort(), [
      'language-time',
      'long-tasks',
      'notifications',
      'startup-window',
    ]);
  });

  it('covers every row with label keys in both locales', () => {
    for (const row of GENERAL_ROWS) {
      assert.ok(row.labelKey in en, `${row.id} labelKey`);
      assert.ok(row.labelKey in ar, `${row.id} Arabic label`);
      if (row.descKey !== undefined) {
        assert.ok(row.descKey in en, `${row.id} descKey`);
        assert.ok(row.descKey in ar, `${row.id} Arabic desc`);
      }
      if (row.kind === 'select') {
        assert.ok((row.options?.length ?? 0) >= 2, `${row.id} options`);
      }
    }
  });

  it('agrees with the domain canonical defaults (one defaults source)', () => {
    assert.ok(generalDefaultsMatchDomain(), 'registry defaults match domain');
    assert.deepEqual(modifiedGeneralRows(defaultPreferences()), []);
  });

  it('detects modified rows; System counts as unmodified at its default', () => {
    const one: AppPreferences = { ...defaultPreferences(), timeFormat: '24' };
    assert.deepEqual(
      modifiedGeneralRows(one).map((r) => r.id),
      ['timeFormat'],
    );
    const nested: AppPreferences = {
      ...defaultPreferences(),
      notifications: { approval: true, completed: false, failure: true },
    };
    assert.deepEqual(
      modifiedGeneralRows(nested).map((r) => r.id),
      ['notifications.completed'],
    );
  });

  it('resets one field only, through a field-level patch', () => {
    const prefs: AppPreferences = {
      ...defaultPreferences(),
      startupDestination: 'home',
      theme: 'dark',
    };
    const row = generalRowById('startupDestination');
    assert.ok(row !== null);
    const patched = validatePreferences({ ...prefs, ...row.resetPatch(prefs) });
    assert.equal(patched.startupDestination, 'last-conversation');
    assert.equal(patched.theme, 'dark');
    // A category reset preserves its siblings (no stale full-form overwrite).
    const cat = generalRowById('notifications.completed');
    assert.ok(cat !== null);
    const noisy: AppPreferences = {
      ...prefs,
      notifications: { approval: false, completed: false, failure: true },
    };
    const fixed = validatePreferences({ ...noisy, ...cat.resetPatch(noisy) });
    assert.deepEqual(fixed.notifications, {
      approval: false,
      completed: true,
      failure: true,
    });
  });

  it('resolves rows by ID and rejects unknown IDs', () => {
    assert.equal(generalRowById('antiSuspend')?.capability, 'os-power');
    assert.equal(
      generalRowById('launchAtLogin')?.effective.kind,
      'os-readback',
    );
    assert.equal(generalRowById('no-such-row'), null);
    assert.equal(generalRowById(''), null);
  });

  it('matches rows on labels/descriptions/IDs, never transcripts', () => {
    const row = generalRowById('startupDestination');
    assert.ok(row !== null);
    assert.ok(matchGeneralRow(row, '', 'anything') === true);
    assert.ok(matchGeneralRow(row, 'launch', 'Open on launch', 'nothing sent'));
    assert.ok(matchGeneralRow(row, 'startupdestination', 'zzz', undefined));
    assert.ok(
      !matchGeneralRow(row, 'the model told me my password', 'Open on launch'),
    );
  });
});
