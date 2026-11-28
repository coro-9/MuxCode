// Typed settings registry (V3 §08): one source for navigation order,
// section icons, search targets, and deep-link validity. Labels come from
// the locale table at render time; the keyword index below is stable
// English metadata plus section IDs — it never contains transcript text,
// so settings search cannot leak private conversation content.

import type { IconName } from './primitives.js';
import type { en } from './locales/en.js';
import type { AppPreferences } from '@muse-code-desktop/domain/preferences';
import { defaultPreferences } from '@muse-code-desktop/domain/preferences';

export type SettingsSection =
  | 'muxboost'
  | 'general'
  | 'appearance'
  | 'chat'
  | 'projects'
  | 'models'
  | 'permissions'
  | 'skills'
  | 'plugins'
  | 'usage'
  | 'account'
  | 'runtime'
  | 'about';

/**
 * Navigation order (§08). Back-to-app and search are chrome, not sections.
 * MUX-04 §04: the legacy standalone Models entry is removed — canonical
 * model selection lives in the composer picker. The 'models' section id is
 * retained in the union (old deep-links still validate) and redirects to
 * the workspace composer (see shell openSettings).
 * Beta.12.4: 'plugins' likewise leaves Settings — the main-screen gallery
 * is the primary destination and deep-links redirect there. Its id stays
 * valid for compatibility.
 */
export const SETTINGS_ORDER: readonly SettingsSection[] = [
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
];

export interface SectionMeta {
  readonly id: SettingsSection;
  readonly icon: IconName;
  readonly titleKey: keyof typeof en;
  readonly scopeKey: keyof typeof en;
  /** Stable search keywords (English). Labels are matched separately. */
  readonly keywords: readonly string[];
}

export const SETTINGS_SECTIONS: Record<SettingsSection, SectionMeta> = {
  muxboost: {
    id: 'muxboost', icon: 'cpu', titleKey: 'runtimeDiagnostics', scopeKey: 'scopeRuntime',
    keywords: ['muxboost', 'local', 'eco', 'high performance', 'gpu', 'model download', 'memory', 'context pack', 'jev', 'typesafe', 'decision engine', 'customer key'],
  },
  general: {
    id: 'general',
    icon: 'settings-2',
    titleKey: 'general',
    scopeKey: 'scopeGeneral',
    keywords: [
      'language',
      'system',
      'time',
      'startup',
      'launch',
      'sign-in',
      'window',
      'layout',
      'notifications',
      'approval',
      'sound',
      'private',
      'suspend',
      'muse', 'automatic sleep', 'wake', 'idle',
      'keep awake',
      'introduction',
      'close',
      'background',
      'tray',
    ],
  },
  appearance: {
    id: 'appearance',
    icon: 'eye',
    titleKey: 'appearance',
    scopeKey: 'scopeAppearance',
    keywords: [
      'theme',
      'light',
      'dark',
      'system',
      'density',
      'compact',
      'comfortable',
      'text size',
      'motion',
      'thread width',
      'typography',
      'Live Coding',
      'البرمجة المباشرة',
      'الخط',
      'focus mode',
    ],
  },
  chat: {
    id: 'chat',
    icon: 'message',
    titleKey: 'chatAttachments',
    scopeKey: 'scopeChat',
    keywords: [
      'send',
      'enter',
      'paste',
      'attachment',
      'threshold',
      'preview',
      'follow',
      'retention',
    ],
  },
  projects: {
    id: 'projects',
    icon: 'folder',
    titleKey: 'projectsStorage',
    scopeKey: 'scopeProjects',
    keywords: [
      'project',
      'folder',
      'path',
      'storage',
      'export',
      'cleanup',
      'icon',
      'color',
    ],
  },
  models: {
    id: 'models',
    icon: 'cpu',
    titleKey: 'models',
    scopeKey: 'scopeModels',
    keywords: ['model', 'catalog', 'default'],
  },
  permissions: {
    id: 'permissions',
    icon: 'shield',
    titleKey: 'permissions',
    scopeKey: 'scopePermissions',
    keywords: [
      'permission',
      'approval',
      'auto-approve',
      'full access',
      'sandbox',
    ],
  },
  skills: {
    id: 'skills',
    icon: 'blocks',
    titleKey: 'skills',
    scopeKey: 'scopeSkills',
    keywords: ['skill', 'install', 'enable', 'disable', 'import', 'bundled'],
  },
  plugins: {
    id: 'plugins',
    icon: 'cable',
    titleKey: 'plugins',
    scopeKey: 'scopePlugins',
    keywords: ['plugins', 'plugin', 'connect', 'github', 'gitlab', 'drive', 'onedrive', 'dropbox', 'linear', 'sentry', 'integration'],
  },
  usage: {
    id: 'usage',
    icon: 'wallet-cards',
    titleKey: 'usageBilling',
    scopeKey: 'scopeUsage',
    keywords: [
      'usage',
      'tokens',
      'context',
      'allowance',
      'billing',
      'subscription',
    ],
  },
  account: {
    id: 'account',
    icon: 'link-2',
    titleKey: 'connections',
    scopeKey: 'scopeAccount',
    keywords: [
      'account',
      'sign in',
      'sign out',
      'meta',
      'profile',
      'avatar',
      'display name',
    ],
  },
  runtime: {
    id: 'runtime',
    icon: 'alert',
    titleKey: 'runtimeDiagnostics',
    scopeKey: 'scopeRuntime',
    keywords: ['runtime', 'engine', 'diagnostics', 'repair', 'native'],
  },
  about: {
    id: 'about',
    icon: 'info',
    titleKey: 'about',
    scopeKey: 'scopeAbout',
    keywords: ['about', 'version', 'build', 'support'],
  },
};

/**
 * Deep-link validity: only registry IDs route anywhere, plus the legacy
 * 'models' id (MUX-04 §04: no standalone Models page — shell redirects it
 * to the workspace composer with draft intact).
 */
export function validateSettingsDeepLink(
  value: string,
): SettingsSection | null {
  // 'models' and 'plugins' remain valid deep-links although neither is a
  // Settings page anymore: shell redirects them to the composer picker
  // and the main-screen plugins gallery respectively.
  if (value === 'models' || value === 'plugins') return value;
  const found = SETTINGS_ORDER.find((id) => id === value);
  return found ?? null;
}

// ── General row registry (UX3 §22/§23) ──
//
// One canonical row per stored General setting: ID, group, label and
// description keys, control type/options, default, reset patch,
// stored-vs-effective distinction, and platform/capability owner.
// Validators live in packages/domain/src/preferences.ts (clean*/pick);
// this registry references their outcomes via defaults, never a second
// copy of the rules. Management actions (show-modified, layout reset
// link) are UI state/navigation, not stored prefs, so they are not rows.

export type GeneralGroup =
  | 'language-time'
  | 'startup-window'
  | 'notifications'
  | 'long-tasks';

export type GeneralCapability =
  | 'local'
  | 'os-login-item'
  | 'os-window'
  | 'os-close'
  | 'os-tray'
  | 'os-notification'
  | 'os-power';

/** Where the displayed effective value comes from. */
export type EffectiveSource =
  | { readonly kind: 'stored' }
  | {
      readonly kind: 'os-readback';
      readonly nativeKey: 'loginItemEffective' | 'antiSuspendEffective';
    };

export interface GeneralRow {
  readonly id: string;
  readonly group: GeneralGroup;
  readonly labelKey: keyof typeof en;
  readonly descKey?: keyof typeof en;
  readonly kind: 'boolean' | 'select';
  /** Allowed stored values for select rows. */
  readonly options?: readonly string[];
  readonly capability: GeneralCapability;
  readonly effective: EffectiveSource;
  /** Current stored value (nested prefs preserved by reference shape). */
  readonly get: (prefs: AppPreferences) => unknown;
  /** Canonical default for this row. */
  readonly defaultValue: unknown;
  /** Field-level patch restoring this row only (§23: never a full form). */
  readonly resetPatch: (prefs: AppPreferences) => Partial<AppPreferences>;
}

function boolRow(
  id: string,
  group: GeneralGroup,
  labelKey: keyof typeof en,
  descKey: keyof typeof en | undefined,
  capability: GeneralCapability,
  effective: EffectiveSource,
  get: (prefs: AppPreferences) => boolean,
  defaultValue: boolean,
  resetPatch: (prefs: AppPreferences) => Partial<AppPreferences>,
): GeneralRow {
  return {
    id,
    group,
    labelKey,
    descKey,
    kind: 'boolean',
    capability,
    effective,
    get,
    defaultValue,
    resetPatch,
  };
}

function selectRow(
  id: string,
  group: GeneralGroup,
  labelKey: keyof typeof en,
  descKey: keyof typeof en | undefined,
  capability: GeneralCapability,
  options: readonly string[],
  get: (prefs: AppPreferences) => string,
  defaultValue: string,
  resetPatch: (prefs: AppPreferences) => Partial<AppPreferences>,
): GeneralRow {
  return {
    id,
    group,
    labelKey,
    descKey,
    kind: 'select',
    options,
    capability,
    effective: { kind: 'stored' },
    get,
    defaultValue,
    resetPatch,
  };
}

export const GENERAL_ROWS: readonly GeneralRow[] = [
  selectRow('museAutoSleepMinutes', 'startup-window', 'museAutoSleep', 'museAutoSleepHint', 'local',
    ['1', '5', '15', 'never'], p=>String(p.museAutoSleepMinutes??5), '5', ()=>({museAutoSleepMinutes:5})),
  selectRow(
    'language',
    'language-time',
    'language',
    'languageSystemHint',
    'local',
    ['system', 'en', 'ar'],
    (p) => p.language,
    'system',
    () => ({ language: 'system' }),
  ),
  selectRow(
    'timeFormat',
    'language-time',
    'timeFormat',
    undefined,
    'local',
    ['system', '12', '24'],
    (p) => p.timeFormat,
    'system',
    () => ({ timeFormat: 'system' }),
  ),
  selectRow(
    'startupDestination',
    'startup-window',
    'startupDestination',
    'startupNoSend',
    'local',
    ['last-conversation', 'last-project', 'home'],
    (p) => p.startupDestination,
    'last-conversation',
    () => ({ startupDestination: 'last-conversation' }),
  ),
  boolRow(
    'launchAtLogin',
    'startup-window',
    'launchAtLogin',
    'launchAtLoginHint',
    'os-login-item',
    { kind: 'os-readback', nativeKey: 'loginItemEffective' },
    (p) => p.launchAtLogin,
    false,
    () => ({ launchAtLogin: false }),
  ),
  boolRow(
    'restoreWindowLayout',
    'startup-window',
    'restoreWindowLayout',
    undefined,
    'os-window',
    { kind: 'stored' },
    (p) => p.restoreWindowLayout,
    true,
    () => ({ restoreWindowLayout: true }),
  ),
  boolRow(
    'closeToTray',
    'startup-window',
    'closeToTray',
    'closeToTrayHint',
    'os-tray',
    { kind: 'stored' },
    (p) => p.closeToTray,
    false,
    () => ({ closeToTray: false }),
  ),
  selectRow(
    'windowCloseBehavior',
    'startup-window',
    'closeBehavior',
    'closeBehaviorHint',
    'os-close',
    ['ask', 'quit'],
    (p) => p.windowCloseBehavior,
    'ask',
    () => ({ windowCloseBehavior: 'ask' }),
  ),
  boolRow(
    'notifications.approval',
    'notifications',
    'notifyApproval',
    undefined,
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifications.approval,
    true,
    (p) => ({ notifications: { ...p.notifications, approval: true } }),
  ),
  boolRow(
    'notifications.completed',
    'notifications',
    'notifyCompleted',
    undefined,
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifications.completed,
    true,
    (p) => ({ notifications: { ...p.notifications, completed: true } }),
  ),
  boolRow(
    'notifications.failure',
    'notifications',
    'notifyFailure',
    undefined,
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifications.failure,
    true,
    (p) => ({ notifications: { ...p.notifications, failure: true } }),
  ),
  boolRow(
    'notifySuppressWhenFocused',
    'notifications',
    'notifySuppress',
    'notifySuppressHint',
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifySuppressWhenFocused,
    true,
    () => ({ notifySuppressWhenFocused: true }),
  ),
  boolRow(
    'notifySound',
    'notifications',
    'notifySound',
    undefined,
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifySound,
    false,
    () => ({ notifySound: false }),
  ),
  boolRow(
    'notifyPrivate',
    'notifications',
    'notifyPrivate',
    'notifyPrivateHint',
    'os-notification',
    { kind: 'stored' },
    (p) => p.notifyPrivate,
    true,
    () => ({ notifyPrivate: true }),
  ),
  selectRow(
    'antiSuspend',
    'long-tasks',
    'antiSuspend',
    'antiSuspendHint',
    'os-power',
    ['off', 'ac-only'],
    (p) => p.antiSuspend,
    'off',
    () => ({ antiSuspend: 'off' }),
  ),
];

export function generalRowById(id: string): GeneralRow | null {
  return GENERAL_ROWS.find((row) => row.id === id) ?? null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Rows whose stored value differs from the canonical default (§23
 * show-modified: System-valued options count as unmodified while they
 * hold 'system', because 'system' IS their documented default).
 */
export function modifiedGeneralRows(prefs: AppPreferences): GeneralRow[] {
  return GENERAL_ROWS.filter(
    (row) => !sameValue(row.get(prefs), row.defaultValue),
  );
}

/**
 * Row-level search over resolved labels/descriptions (never transcripts).
 * Empty query matches every row; matching is substring, case-insensitive.
 */
export function matchGeneralRow(
  row: GeneralRow,
  query: string,
  label: string,
  description?: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return true;
  }
  return (
    label.toLowerCase().includes(q) ||
    (description ?? '').toLowerCase().includes(q) ||
    row.id.toLowerCase().includes(q)
  );
}

/** True when every registry default agrees with the domain canonical defaults. */
export function generalDefaultsMatchDomain(): boolean {
  const d = defaultPreferences();
  return GENERAL_ROWS.every((row) => sameValue(row.get(d), row.defaultValue));
}

/**
 * Filter sections by query across section ID, translated label, and stable
 * keywords. Empty query returns the full order. Only registry metadata is
 * consulted — transcripts are never in scope.
 */
export function searchSettingsSections(
  query: string,
  labels: Readonly<Record<SettingsSection, string>>,
): SettingsSection[] {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return [...SETTINGS_ORDER];
  }
  return SETTINGS_ORDER.filter((id) => {
    const meta = SETTINGS_SECTIONS[id];
    if (id.includes(q)) {
      return true;
    }
    if (labels[id].toLowerCase().includes(q)) {
      return true;
    }
    // Narrowing only: the query must occur inside a keyword. The reverse
    // direction (query containing a keyword) would match whole sentences
    // and is deliberately unsupported.
    return meta.keywords.some((k) => k.toLowerCase().includes(q));
  });
}
