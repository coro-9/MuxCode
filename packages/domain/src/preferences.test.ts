import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTACHMENT_RETENTION_DEFAULT,
  cleanAttachmentRetention,
  cleanNotificationPreference,
  cleanPasteThreshold,
  cleanWindowCloseBehavior,
  defaultPreferences,
  migrateNotificationPreference,
  PASTE_THRESHOLD_DEFAULT,
  patchPreferences,
  resolveLanguage,
  routeStartup,
  validatePreferences,
} from './preferences.js';

describe('preferences', () => {
  it('defaults are a fresh first-run state (never authenticated)', () => {
    const d = defaultPreferences();
    assert.equal(d.version, 3);
    assert.equal(d.introCompleted, false);
    assert.equal(d.theme, 'system');
    assert.equal(d.language, 'system');
    assert.equal(d.lastProjectId, null);
  });
  it('validates field-by-field, dropping unknowns', () => {
    const p = validatePreferences({
      version: 99,
      introCompleted: true,
      theme: 'neon',
      language: 'ar',
      lastProjectId: 'p1',
      sendKey: 'enter',
      textSize: 'xl',
      density: 'compact',
      reducedMotion: 'yes',
      token: 'secret-should-drop',
    });
    assert.equal(p.version, 3);
    assert.equal(p.introCompleted, true);
    assert.equal(p.theme, 'system');
    assert.equal(p.language, 'ar');
    assert.equal(p.lastProjectId, 'p1');
    assert.equal(p.sendKey, 'enter');
    assert.equal(p.textSize, 'm');
    assert.equal(p.density, 'compact');
    assert.equal(p.reducedMotion, false);
    assert.ok(!('token' in p));
  });
  it('recovers from garbage and empty input', () => {
    assert.deepEqual(validatePreferences(null), defaultPreferences());
    assert.deepEqual(validatePreferences('prefs'), defaultPreferences());
    assert.deepEqual(validatePreferences({}), defaultPreferences());
  });
  it('adopts Enter for new data and preserves explicit choices (C06)', () => {
    // New/missing data: Enter, no review.
    const fresh = validatePreferences({});
    assert.equal(fresh.sendKey, 'enter');
    assert.equal(fresh.sendKeyExplicit, false);
    assert.equal(fresh.sendKeyLegacyReview, false);
    // Ambiguous legacy ctrl-enter: adopt Enter AND raise the one-time hint.
    const legacy = validatePreferences({ version: 1, sendKey: 'ctrl-enter' });
    assert.equal(legacy.sendKey, 'enter');
    assert.equal(legacy.sendKeyExplicit, false);
    assert.equal(legacy.sendKeyLegacyReview, true);
    // Legacy enter: adopt silently (no behavior change, no hint).
    const legacyEnter = validatePreferences({ version: 1, sendKey: 'enter' });
    assert.equal(legacyEnter.sendKey, 'enter');
    assert.equal(legacyEnter.sendKeyLegacyReview, false);
    // Explicit user choices survive validation.
    const explicit = validatePreferences({
      sendKey: 'ctrl-enter',
      sendKeyExplicit: true,
    });
    assert.equal(explicit.sendKey, 'ctrl-enter');
    assert.equal(explicit.sendKeyExplicit, true);
    assert.equal(explicit.sendKeyLegacyReview, false);
    const explicitEnter = validatePreferences({
      sendKey: 'enter',
      sendKeyExplicit: true,
    });
    assert.equal(explicitEnter.sendKey, 'enter');
    assert.equal(explicitEnter.sendKeyExplicit, true);
    // The review flag persists until the user dismisses or chooses.
    const pending = validatePreferences({
      sendKey: 'enter',
      sendKeyLegacyReview: true,
    });
    assert.equal(pending.sendKeyLegacyReview, true);
  });
  it('patches ignore unknown keys and re-validate', () => {
    const cur = defaultPreferences();
    const next = patchPreferences(cur, {
      theme: 'dark',
      language: 'xx',
      injected: 1,
    });
    assert.equal(next.theme, 'dark');
    assert.equal(next.language, 'system');
    assert.ok(!('injected' in next));
    assert.deepEqual(patchPreferences(cur, null), cur);
    assert.deepEqual(patchPreferences(cur, 'x'), cur);
  });
  it('routes first run to onboarding, restores valid projects only', () => {
    assert.deepEqual(routeStartup(defaultPreferences(), []), {
      kind: 'onboarding',
    });
    assert.deepEqual(
      routeStartup({ ...defaultPreferences(), introCompleted: true }, []),
      { kind: 'shell', projectId: null, conversationId: null },
    );
    assert.deepEqual(
      routeStartup(
        { ...defaultPreferences(), introCompleted: true, lastProjectId: 'p9' },
        ['p1'],
      ),
      { kind: 'shell', projectId: null, conversationId: null },
    );
    assert.deepEqual(
      routeStartup(
        { ...defaultPreferences(), introCompleted: true, lastProjectId: 'p1' },
        ['p1'],
      ),
      { kind: 'shell', projectId: 'p1', conversationId: null },
    );
  });
  it('follows the destination chain without ever sending (G-startup)', () => {
    const base = {
      ...defaultPreferences(),
      introCompleted: true,
      lastProjectId: 'p1',
      lastConversationId: 'c1',
    };
    const convs = [{ id: 'c1', projectId: 'p1' }];
    assert.deepEqual(routeStartup(base, ['p1'], convs), {
      kind: 'shell',
      projectId: 'p1',
      conversationId: 'c1',
    });
    // Missing conversation falls back to the project, then home.
    assert.deepEqual(routeStartup(base, ['p1'], []), {
      kind: 'shell',
      projectId: 'p1',
      conversationId: null,
    });
    assert.deepEqual(routeStartup(base, [], []), {
      kind: 'shell',
      projectId: null,
      conversationId: null,
    });
    assert.deepEqual(
      routeStartup({ ...base, startupDestination: 'home' }, ['p1'], convs),
      { kind: 'shell', projectId: null, conversationId: null },
    );
    assert.deepEqual(
      routeStartup(
        { ...base, startupDestination: 'last-project' },
        ['p1'],
        convs,
      ),
      { kind: 'shell', projectId: 'p1', conversationId: null },
    );
    // Legacy toggle migrates once, then drops.
    assert.equal(
      validatePreferences({ restoreLastProject: false }).startupDestination,
      'home',
    );
    assert.equal(
      validatePreferences({ restoreLastProject: true }).startupDestination,
      'last-conversation',
    );
    assert.equal(
      validatePreferences({ startupDestination: 'home' }).startupDestination,
      'home',
    );
  });
  it('migrates the legacy notification value once into categories (G-notify)', () => {
    assert.deepEqual(
      validatePreferences({ notificationPreference: 'none' }).notifications,
      { approval: false, completed: false, failure: false },
    );
    assert.deepEqual(
      validatePreferences({ notificationPreference: 'important' })
        .notifications,
      { approval: true, completed: false, failure: true },
    );
    assert.deepEqual(validatePreferences({}).notifications, {
      approval: true,
      completed: true,
      failure: true,
    });
    assert.deepEqual(
      validatePreferences({ notifications: { approval: true } }).notifications,
      { approval: true, completed: true, failure: true },
    );
    assert.deepEqual(migrateNotificationPreference('sms'), {
      approval: true,
      completed: true,
      failure: true,
    });
  });
  it('resolves System language from the OS locale (G-lang)', () => {
    assert.equal(resolveLanguage('en', 'ar-EG'), 'en');
    assert.equal(resolveLanguage('ar', 'en-US'), 'ar');
    assert.equal(resolveLanguage('system', 'ar-EG'), 'ar');
    assert.equal(resolveLanguage('system', 'en-US'), 'en');
    assert.equal(resolveLanguage('system', ''), 'en');
    assert.equal(validatePreferences({}).language, 'system');
  });

  it('cleans paste thresholds: Off or an integer 2000-20000', () => {
    assert.equal(cleanPasteThreshold('off'), 'off');
    assert.equal(cleanPasteThreshold(8000), 8000);
    assert.equal(cleanPasteThreshold(2000), 2000);
    assert.equal(cleanPasteThreshold(20000), 20000);
    assert.equal(cleanPasteThreshold(1999), PASTE_THRESHOLD_DEFAULT);
    assert.equal(cleanPasteThreshold(20001), PASTE_THRESHOLD_DEFAULT);
    assert.equal(cleanPasteThreshold(8000.5), PASTE_THRESHOLD_DEFAULT);
    assert.equal(cleanPasteThreshold('8000'), PASTE_THRESHOLD_DEFAULT);
    assert.equal(cleanPasteThreshold(undefined), PASTE_THRESHOLD_DEFAULT);
    assert.equal(defaultPreferences().pasteThreshold, 8000);
    assert.equal(
      patchPreferences(defaultPreferences(), { pasteThreshold: 4000 })
        .pasteThreshold,
      4000,
    );
    assert.equal(
      patchPreferences(defaultPreferences(), { pasteThreshold: 'off' })
        .pasteThreshold,
      'off',
    );
    assert.equal(
      patchPreferences(defaultPreferences(), { pasteThreshold: 7 })
        .pasteThreshold,
      PASTE_THRESHOLD_DEFAULT,
    );
  });
  it('cleans retention: keep or an integer 1-365 days, old files gain the default', () => {
    assert.equal(cleanAttachmentRetention('keep'), 'keep');
    assert.equal(cleanAttachmentRetention(1), 1);
    assert.equal(cleanAttachmentRetention(365), 365);
    assert.equal(cleanAttachmentRetention(0), ATTACHMENT_RETENTION_DEFAULT);
    assert.equal(cleanAttachmentRetention(366), ATTACHMENT_RETENTION_DEFAULT);
    assert.equal(cleanAttachmentRetention(30.5), ATTACHMENT_RETENTION_DEFAULT);
    assert.equal(cleanAttachmentRetention('30'), ATTACHMENT_RETENTION_DEFAULT);
    assert.equal(
      cleanAttachmentRetention(undefined),
      ATTACHMENT_RETENTION_DEFAULT,
    );
    assert.equal(defaultPreferences().attachmentRetentionDays, 30);
    assert.equal(
      validatePreferences({ attachmentRetentionDays: 'keep' })
        .attachmentRetentionDays,
      'keep',
    );
    assert.equal(
      validatePreferences({}).attachmentRetentionDays,
      ATTACHMENT_RETENTION_DEFAULT,
    );
    assert.equal(
      patchPreferences(defaultPreferences(), { attachmentRetentionDays: 7 })
        .attachmentRetentionDays,
      7,
    );
    assert.equal(
      patchPreferences(defaultPreferences(), { attachmentRetentionDays: 0 })
        .attachmentRetentionDays,
      ATTACHMENT_RETENTION_DEFAULT,
    );
  });
  it('upgrades old files twice with identical results (G23 idempotent)', () => {
    const legacyV1 = {
      version: 1,
      introCompleted: true,
      theme: 'dark',
      language: 'ar',
      lastProjectId: 'p7',
      sendKey: 'ctrl-enter',
      restoreLastProject: true,
      notificationPreference: 'important',
      windowCloseBehavior: 'quit',
    };
    const once = validatePreferences(legacyV1);
    const twice = validatePreferences(once);
    assert.deepEqual(twice, once);
    // Known values survive; legacy-only shapes migrate once and drop.
    assert.equal(once.theme, 'dark');
    assert.equal(once.language, 'ar');
    assert.equal(once.lastProjectId, 'p7');
    assert.equal(once.startupDestination, 'last-conversation');
    assert.deepEqual(once.notifications, {
      approval: true,
      completed: false,
      failure: true,
    });
    assert.ok(
      !('restoreLastProject' in once) && !('notificationPreference' in once),
    );
    assert.equal(once.version, 3);
  });
  it('defaults general controls explicitly; corrupt values fall back, never throw', () => {
    const d = defaultPreferences();
    assert.equal(d.closeToTray, false);
    assert.equal(
      validatePreferences({ closeToTray: 'yes' }).closeToTray,
      false,
    );
    assert.equal(patchPreferences(d, { closeToTray: true }).closeToTray, true);
    assert.equal(d.startupDestination, 'last-conversation');
    assert.equal(d.launchAtLogin, false);
    assert.equal(d.restoreWindowLayout, true);
    assert.equal(d.notifyPrivate, true);
    assert.equal(d.antiSuspend, 'off');
    assert.equal(d.timeFormat, 'system');
    assert.equal(d.windowCloseBehavior, 'ask');
    assert.equal(cleanNotificationPreference('all'), 'all');
    assert.equal(cleanNotificationPreference('sms'), 'important');
    assert.equal(cleanWindowCloseBehavior('quit'), 'quit');
    assert.equal(cleanWindowCloseBehavior('minimize'), 'ask');
    assert.equal(cleanWindowCloseBehavior(undefined), 'ask');
    const v = validatePreferences({
      startupDestination: 'nope',
      launchAtLogin: 'yes',
      windowCloseBehavior: 'quit',
    });
    assert.equal(v.startupDestination, 'last-conversation');
    assert.equal(v.launchAtLogin, false);
    assert.equal(v.windowCloseBehavior, 'quit');
    const patched = patchPreferences(d, {
      startupDestination: 'home',
      launchAtLogin: true,
      windowCloseBehavior: 'quit',
    });
    assert.equal(patched.startupDestination, 'home');
    assert.equal(patched.launchAtLogin, true);
    assert.equal(patched.windowCloseBehavior, 'quit');
  });
  it('acceptance-test discipline: snapshot → change → restore returns the exact preferences (beta.13.0)', () => {
    // RULE: any acceptance/visual check that temporarily changes Appearance
    // preferences MUST (1) snapshot the user's current preferences, (2) run,
    // (3) restore the exact snapshot before stopping. A patched restore of
    // the snapshot's appearance fields is a full-fidelity restore — nothing
    // test-owned may remain.
    const user = patchPreferences(defaultPreferences(), {
      theme: 'dark',
      uiScale: 1.1,
      density: 'compact',
      chatWidth: 'wide',
      textSize: 'l',
      contrastScrollbars: true,
      reducedMotion: true,
    });
    const snapshot = { ...user };
    // Simulated acceptance pass: every appearance field changed.
    const tested = patchPreferences(user, {
      theme: 'hc-dark',
      uiScale: 1.25,
      density: 'spacious',
      chatWidth: 'full',
      textSize: 's',
      contrastScrollbars: false,
      reducedMotion: false,
    });
    assert.notDeepEqual(tested, snapshot);
    // Restore: re-apply exactly the snapshotted appearance fields.
    const restored = patchPreferences(tested, {
      theme: snapshot.theme,
      uiScale: snapshot.uiScale,
      density: snapshot.density,
      chatWidth: snapshot.chatWidth,
      textSize: snapshot.textSize,
      contrastScrollbars: snapshot.contrastScrollbars,
      reducedMotion: snapshot.reducedMotion,
    });
    assert.deepEqual(restored, snapshot);
  });
});
