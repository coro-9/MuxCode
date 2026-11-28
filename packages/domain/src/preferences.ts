// Application preferences: versioned, validated, durable startup state.
// Pure module (no I/O): the Electron main process persists this through
// JsonStore (atomic writes, quarantine, migrations). Secrets are NEVER
// part of this schema — authentication proof lives with the official
// runtime, never as a boolean here.
// registry-views is crypto-free, so importing it keeps this module safe
// for the browser bundle.
import { isProjectlessConversation } from './registry-views.js';

export const PREFERENCES_VERSION = 1;

export type ThemeChoice = 'light' | 'dark' | 'system' | 'hc-dark' | 'hc-light';
/** 'system' follows the OS locale (Arabic-first environments → ar). */
export type LanguageChoice = 'en' | 'ar' | 'system';
export type EffectiveLanguage = 'en' | 'ar';
export type StartupDestination = 'last-conversation' | 'last-project' | 'home';
export type TimeFormatChoice = 'system' | '12' | '24';
/** Long-task anti-suspend: off, or only while on AC power when enabled. */
export type AntiSuspendChoice = 'off' | 'ac-only';
export type SendKeyChoice = 'ctrl-enter' | 'enter';
export type TextSizeChoice = 's' | 'm' | 'l';
export type DensityChoice = 'comfortable' | 'compact' | 'spacious';
/** Global default approval mode for NEW conversations (beta.12.9). */
export type DefaultPermissionChoice = 'ask' | 'scoped-auto' | 'full';
/** IDE-wide interface scale (beta.13.0); applied through the canonical
 * Chromium zoom factor so View > Zoom stays the same underlying value. */
export type UiScaleChoice = 0.9 | 1 | 1.1 | 1.25;
/** Chat content max width on large monitors (beta.13.0). */
export type ChatWidthChoice = 'comfortable' | 'wide' | 'full';

export function cleanUiScale(v: unknown): UiScaleChoice {
  return v === 0.9 || v === 1 || v === 1.1 || v === 1.25 ? v : 1;
}

/**
 * Long-paste threshold in Unicode code points (§11). 'off' pastes everything
 * inline; an integer stages larger pastes as text attachments.
 */
export type PasteThreshold = number | 'off';

export const PASTE_THRESHOLD_DEFAULT = 8000;
export const PASTE_THRESHOLD_MIN = 2000;
export const PASTE_THRESHOLD_MAX = 20000;

/** Initial local safety cap for one staged paste (UTF-8 bytes). */
export const PASTE_MAX_BYTES = 2 * 1024 * 1024;

export function cleanPasteThreshold(v: unknown): PasteThreshold {
  if (v === 'off') return 'off';
  if (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= PASTE_THRESHOLD_MIN &&
    v <= PASTE_THRESHOLD_MAX
  ) {
    return v;
  }
  return PASTE_THRESHOLD_DEFAULT;
}

/**
 * Unreferenced-attachment retention (§08 storage). An integer keeps staged
 * snapshots that were never sent for that many days, then offers them as
 * cleanup candidates; 'keep' never offers them. Snapshots already sent
 * with a turn are never candidates either way (history references them).
 */
export type AttachmentRetentionDays = number | 'keep';

export const ATTACHMENT_RETENTION_DEFAULT = 30;
export const ATTACHMENT_RETENTION_MIN = 1;
export const ATTACHMENT_RETENTION_MAX = 365;

export function cleanAttachmentRetention(v: unknown): AttachmentRetentionDays {
  if (v === 'keep') return 'keep';
  if (
    typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= ATTACHMENT_RETENTION_MIN &&
    v <= ATTACHMENT_RETENTION_MAX
  ) {
    return v;
  }
  return ATTACHMENT_RETENTION_DEFAULT;
}

/** In-app announcement scope for approvals and completions (§08 general). */
export type NotificationPreference = 'all' | 'important' | 'none';

/** Per-category notification switches (UX3 §22: the single notification
 * preference — the legacy all/important/none value migrates once and is
 * then dropped, so no second pref can drift). */
export interface NotificationCategories {
  readonly approval: boolean;
  readonly completed: boolean;
  readonly failure: boolean;
}

export function cleanNotificationPreference(
  v: unknown,
): NotificationPreference {
  return v === 'all' || v === 'important' || v === 'none' ? v : 'important';
}

/** Explicit window-close behavior (§08 general). No hidden tray modes. */
export type WindowCloseBehavior = 'ask' | 'quit';

export function cleanWindowCloseBehavior(v: unknown): WindowCloseBehavior {
  return v === 'quit' ? 'quit' : 'ask';
}

export interface AppPreferences {
  readonly museAutoSleepMinutes?: 1 | 5 | 15 | 'never';
  readonly version: 3;
  /** First-run introduction completed (never authentication proof). */
  readonly introCompleted: boolean;
  readonly theme: ThemeChoice;
  readonly language: LanguageChoice;
  /** Last selected project (best-effort restore; missing → home). */
  readonly lastProjectId: string | null;
  /** Last open conversation (best-effort; missing → project fallback). */
  readonly lastConversationId: string | null;
  /**
   * Composer send key. UX3 C06: new/missing data defaults to Enter.
   * sendKeyExplicit records a real user choice; legacy files that stored
   * the old ctrl-enter default are adopted as Enter AND flagged for a
   * one-time hint (sendKeyLegacyReview) instead of guessing intent.
   */
  readonly sendKey: SendKeyChoice;
  readonly sendKeyExplicit: boolean;
  readonly sendKeyLegacyReview: boolean;
  readonly chatStyle?: 'modern' | 'geometric' | 'friendly' | 'classic' | 'reading' | 'editorial' | 'terminal';
  /** Presentation only; legacy terminal font migrates ON when this field is absent. */
  readonly liveCodingEnabled?: boolean;
  readonly textSize: TextSizeChoice;
  readonly density: DensityChoice;
  readonly reducedMotion: boolean;
  readonly pasteThreshold: PasteThreshold;
  readonly attachmentRetentionDays: AttachmentRetentionDays;
  /** Launch destination with a no-send fallback chain (UX3 §22). */
  readonly startupDestination: StartupDestination;
  /** Launch at Windows sign-in (default OFF; native readback in UX3-09). */
  readonly launchAtLogin: boolean;
  /** Restore window bounds/monitor/sidebar layout on launch. */
  readonly restoreWindowLayout: boolean;
  /** UX4-03: closing the window hides to tray instead of quitting. */
  readonly closeToTray: boolean;
  readonly notifications: NotificationCategories;
  /** Suppress banners while the focused view already shows the event. */
  readonly notifySuppressWhenFocused: boolean;
  /** Play the OS default sound with notifications (no custom asset). */
  readonly notifySound: boolean;
  /** Private notifications: titles only, never message text. */
  readonly notifyPrivate: boolean;
  /** Long-task anti-suspend (default OFF; effective state in UX3-09). */
  readonly antiSuspend: AntiSuspendChoice;
  readonly timeFormat: TimeFormatChoice;
  readonly windowCloseBehavior: WindowCloseBehavior;
  /** Approval mode new drafts/conversations start with; per-chat overrides
   * persist on the conversation, never rewritten by this global. */
  readonly defaultPermission: DefaultPermissionChoice;
  /** Preferred UI scale applied to the canonical webContents zoom factor
   * at startup and on change (beta.13.0). View > Zoom adjusts the same
   * value transiently. */
  readonly uiScale: UiScaleChoice;
  /** Higher-visibility scrollbar thumbs on every theme (beta.13.0). */
  readonly contrastScrollbars: boolean;
  /** Chat thread/composer max width on large monitors (beta.13.0). */
  readonly chatWidth: ChatWidthChoice;
}

export function defaultPreferences(): AppPreferences {
  return {
    version: 3,
    museAutoSleepMinutes: 5,
    introCompleted: false,
    theme: 'system',
    language: 'system',
    lastProjectId: null,
    lastConversationId: null,
    sendKey: 'enter',
    sendKeyExplicit: false,
    sendKeyLegacyReview: false,
    chatStyle: 'modern',
    liveCodingEnabled: false,
    textSize: 'm',
    density: 'comfortable',
    reducedMotion: false,
    pasteThreshold: PASTE_THRESHOLD_DEFAULT,
    attachmentRetentionDays: ATTACHMENT_RETENTION_DEFAULT,
    startupDestination: 'last-conversation',
    launchAtLogin: false,
    restoreWindowLayout: true,
    closeToTray: false,
    notifications: { approval: true, completed: true, failure: true },
    notifySuppressWhenFocused: true,
    notifySound: false,
    notifyPrivate: true,
    antiSuspend: 'off',
    timeFormat: 'system',
    windowCloseBehavior: 'ask',
    defaultPermission: 'ask',
    uiScale: 1,
    contrastScrollbars: false,
    chatWidth: 'comfortable',
  };
}

/** Resolve a language choice against the OS locale (BCP-47 tag). */
export function resolveLanguage(
  choice: LanguageChoice,
  osLocale: string,
): EffectiveLanguage {
  if (choice === 'en' || choice === 'ar') return choice;
  return /^ar\b/i.test(osLocale.trim()) ? 'ar' : 'en';
}

/** One-way legacy migration: all/important/none → category switches. */
export function migrateNotificationPreference(
  v: unknown,
): NotificationCategories {
  switch (v) {
    case 'none':
      return { approval: false, completed: false, failure: false };
    case 'important':
      return { approval: true, completed: false, failure: true };
    case 'all':
    default:
      return { approval: true, completed: true, failure: true };
  }
}

function cleanNotifications(
  v: unknown,
  legacy: unknown,
): NotificationCategories {
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const r = v as Record<string, unknown>;
    const d = defaultPreferences().notifications;
    return {
      approval: typeof r.approval === 'boolean' ? r.approval : d.approval,
      completed: typeof r.completed === 'boolean' ? r.completed : d.completed,
      failure: typeof r.failure === 'boolean' ? r.failure : d.failure,
    };
  }
  return migrateNotificationPreference(legacy);
}

function pick<T extends string>(
  v: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : fallback;
}

/**
 * Validate unknown input into preferences. Every field falls back to its
 * default independently (a corrupt theme never wipes the project), unknown
 * fields are dropped, and the version is pinned — so old, new, and
 * hand-edited files all load safely.
 */
export function validatePreferences(raw: unknown): AppPreferences {
  const d = defaultPreferences();
  if (typeof raw !== 'object' || raw === null) return d;
  const r = raw as Record<string, unknown>;
  const storedSendKey =
    typeof r.sendKey === 'string' &&
    (['ctrl-enter', 'enter'] as const).includes(r.sendKey as SendKeyChoice)
      ? (r.sendKey as SendKeyChoice)
      : null;
  // Explicit user choices survive; everything else adopts the Enter
  // default. A stored ctrl-enter without an explicit flag is ambiguous
  // legacy: adopt Enter AND raise the one-time review hint (C06).
  const explicit = r.sendKeyExplicit === true && storedSendKey !== null;
  const legacyCtrlEnter = !explicit && storedSendKey === 'ctrl-enter';
  const nonEmpty = (v: unknown): string | null =>
    typeof v === 'string' && v.length > 0 ? v : null;
  // Legacy restore toggle maps onto the destination once, then drops.
  const legacyRestore =
    typeof r.restoreLastProject === 'boolean' ? r.restoreLastProject : null;
  const storedDestination =
    typeof r.startupDestination === 'string' &&
    (['last-conversation', 'last-project', 'home'] as const).includes(
      r.startupDestination as StartupDestination,
    )
      ? (r.startupDestination as StartupDestination)
      : null;
  return {
    version: 3,
    museAutoSleepMinutes: r.museAutoSleepMinutes === 1 || r.museAutoSleepMinutes === 5 || r.museAutoSleepMinutes === 15 || r.museAutoSleepMinutes === 'never' ? r.museAutoSleepMinutes : 5,
    introCompleted:
      typeof r.introCompleted === 'boolean'
        ? r.introCompleted
        : d.introCompleted,
    theme: pick(
      r.theme,
      ['light', 'dark', 'system', 'hc-dark', 'hc-light'] as const,
      d.theme,
    ),
    language: pick(r.language, ['en', 'ar', 'system'] as const, d.language),
    lastProjectId: nonEmpty(r.lastProjectId),
    lastConversationId: nonEmpty(r.lastConversationId),
    sendKey: explicit ? (storedSendKey as SendKeyChoice) : 'enter',
    sendKeyExplicit: explicit,
    sendKeyLegacyReview:
      legacyCtrlEnter || (!explicit && r.sendKeyLegacyReview === true),
    chatStyle: ['modern','geometric','friendly','classic','reading','editorial','terminal'].includes(String(r.chatStyle)) ? r.chatStyle as AppPreferences['chatStyle'] : undefined,
    liveCodingEnabled: typeof r.liveCodingEnabled === 'boolean' ? r.liveCodingEnabled : r.chatStyle === 'terminal',
    textSize: pick(r.textSize, ['s', 'm', 'l'] as const, d.textSize),
    density: pick(
      r.density,
      ['comfortable', 'compact', 'spacious'] as const,
      d.density,
    ),
    reducedMotion:
      typeof r.reducedMotion === 'boolean' ? r.reducedMotion : d.reducedMotion,
    pasteThreshold: cleanPasteThreshold(r.pasteThreshold),
    attachmentRetentionDays: cleanAttachmentRetention(
      r.attachmentRetentionDays,
    ),
    startupDestination:
      storedDestination ??
      (legacyRestore === null
        ? d.startupDestination
        : legacyRestore
          ? 'last-conversation'
          : 'home'),
    launchAtLogin:
      typeof r.launchAtLogin === 'boolean' ? r.launchAtLogin : d.launchAtLogin,
    restoreWindowLayout:
      typeof r.restoreWindowLayout === 'boolean'
        ? r.restoreWindowLayout
        : d.restoreWindowLayout,
    closeToTray:
      typeof r.closeToTray === 'boolean' ? r.closeToTray : d.closeToTray,
    notifications: cleanNotifications(
      r.notifications,
      r.notificationPreference,
    ),
    notifySuppressWhenFocused:
      typeof r.notifySuppressWhenFocused === 'boolean'
        ? r.notifySuppressWhenFocused
        : d.notifySuppressWhenFocused,
    notifySound:
      typeof r.notifySound === 'boolean' ? r.notifySound : d.notifySound,
    notifyPrivate:
      typeof r.notifyPrivate === 'boolean' ? r.notifyPrivate : d.notifyPrivate,
    antiSuspend: pick(
      r.antiSuspend,
      ['off', 'ac-only'] as const,
      d.antiSuspend,
    ),
    timeFormat: pick(
      r.timeFormat,
      ['system', '12', '24'] as const,
      d.timeFormat,
    ),
    windowCloseBehavior: cleanWindowCloseBehavior(r.windowCloseBehavior),
    defaultPermission: pick(
      r.defaultPermission,
      ['ask', 'scoped-auto', 'full'] as const,
      d.defaultPermission,
    ),
    uiScale: cleanUiScale(r.uiScale),
    contrastScrollbars:
      typeof r.contrastScrollbars === 'boolean'
        ? r.contrastScrollbars
        : d.contrastScrollbars,
    chatWidth: pick(
      r.chatWidth,
      ['comfortable', 'wide', 'full'] as const,
      d.chatWidth,
    ),
  };
}

export type PreferencesPatch = Partial<Omit<AppPreferences, 'version'>>;

/**
 * Apply a renderer-supplied patch onto stored prefs. Unknown keys are
 * ignored (never stored); the result is re-validated so a bad patch can
 * neither corrupt the file nor throw into the IPC handler.
 */
export function patchPreferences(
  current: AppPreferences,
  patch: unknown,
): AppPreferences {
  if (typeof patch !== 'object' || patch === null) return current;
  return validatePreferences({
    ...current,
    ...(patch as Record<string, unknown>),
    version: 1,
  });
}

/**
 * Startup route derived from prefs + registry validity (pure, testable).
 * Fallback chain: last conversation → last project → home. Never sends —
 * restoring opens state only (UX3 §22).
 */
export type StartupRoute =
  | { readonly kind: 'onboarding' }
  | {
      readonly kind: 'shell';
      readonly projectId: string | null;
      readonly conversationId: string | null;
    };

export function routeStartup(
  prefs: AppPreferences,
  knownProjectIds: readonly string[],
  knownConversations: readonly { id: string; projectId: string }[] = [],
): StartupRoute {
  if (!prefs.introCompleted) return { kind: 'onboarding' };
  if (prefs.startupDestination === 'home') {
    return { kind: 'shell', projectId: null, conversationId: null };
  }
  const projectKnown =
    prefs.lastProjectId !== null &&
    knownProjectIds.includes(prefs.lastProjectId);
  if (prefs.startupDestination === 'last-conversation') {
    const conv = knownConversations.find(
      (c) => c.id === prefs.lastConversationId,
    );
    // Projectless conversations (New Chat) restore with a null project:
    // they are never dropped merely for having no Project entry.
    const projectless = conv !== undefined && isProjectlessConversation(conv);
    if (conv !== undefined && (projectless || knownProjectIds.includes(conv.projectId))) {
      return {
        kind: 'shell',
        projectId: projectless ? null : conv.projectId,
        conversationId: conv.id,
      };
    }
  }
  if (projectKnown) {
    return {
      kind: 'shell',
      projectId: prefs.lastProjectId,
      conversationId: null,
    };
  }
  return { kind: 'shell', projectId: null, conversationId: null };
}
