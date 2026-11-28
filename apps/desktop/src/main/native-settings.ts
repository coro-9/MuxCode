// Native settings adapters (UX3 §24/§25/§26): Windows startup
// registration, close policy, notification routing, and optional power
// management. All decisions are pure functions over injected capability
// snapshots — the thin Electron calls live in ipc.ts / index.ts. Portable
// tests drive every branch with stubbed app/power objects; nothing here
// claims Windows behavior without the reviewer proofs in
// evidence/ux3-approved-patterns/OPENCODE_INDEPENDENT_REVIEW_PROMPT.txt.

// ── Windows sign-in launch (§24) ─────────────────────────────────────────────

export interface LoginItemApp {
  getPath(name: 'exe'): string;
  setLoginItemSettings(opts: {
    openAtLogin: boolean;
    name?: string;
    path?: string;
    args?: string[];
  }): void;
  getLoginItemSettings(opts?: { path?: string; args?: string[] }): {
    openAtLogin: boolean;
    launchItems?: readonly {
      name: string;
      path: string;
      args: string[];
      scope: string;
      enabled: boolean;
    }[];
  };
}

/** Login-item registration is only meaningful where Electron supports it. */
export function isLoginItemSupported(platform: string): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/**
 * Squirrel-stable launch target: never the versioned app-... folder.
 * Under Squirrel the running exe lives in app-<version>/; the stable
 * entry point is the sibling Update.exe started with --processStart and
 * the exe name. Outside Squirrel (dev, zip) there is no stable target
 * and the caller must fall back to the default registration.
 */
export function squirrelLoginTarget(
  exePath: string,
): { path: string; args: string[] } | null {
  const lower = exePath.replace(/\//g, '\\').toLowerCase();
  const marker = '\\app-';
  const idx = lower.lastIndexOf(marker);
  if (idx < 0) {
    return null;
  }
  const dir = exePath.slice(0, idx);
  const exe = exePath.slice(exePath.replace(/\//g, '\\').lastIndexOf('\\') + 1);
  if (dir === '' || exe === '') {
    return null;
  }
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\';
  return {
    path: `${dir}${sep}Update.exe`,
    args: ['--processStart', exe.replace(/\.exe$/i, '')],
  };
}

export interface LoginItemState {
  readonly supported: boolean;
  /** OS readback; null when the OS call fails or is unsupported. */
  readonly effective: boolean | null;
}

/** One-time exact-target startup migration on a future installed launch.
 * Existing enablement is preserved; foreign or machine-wide entries are ignored. */
export function migrateMuxCodeLoginItem(
  app: LoginItemApp,
  platform: string,
): 'unchanged' | 'migrated' | 'attention' {
  if (platform !== 'win32') return 'unchanged';
  const target = squirrelLoginTarget(app.getPath('exe'));
  if (!target || target.args[1] !== 'muxcode') return 'unchanged';
  const oldArgs = ['--processStart', 'muse-code'];
  const old = app.getLoginItemSettings({ path: target.path, args: oldArgs });
  const names = new Set([
    'Muse Code',
    'muse-code-desktop',
    'com.squirrel.muse_code_desktop_windows.muse-code',
  ]);
  const rows = (old.launchItems ?? []).filter(
    (i) =>
      i.scope === 'user' &&
      names.has(i.name) &&
      i.path.toLowerCase() === target.path.toLowerCase() &&
      JSON.stringify(i.args) === JSON.stringify(oldArgs),
  );
  if (!rows.length) return 'unchanged';
  const enabled = old.openAtLogin && rows.some((r) => r.enabled);
  const prior = app.getLoginItemSettings(target);
  if (
    (prior.launchItems ?? []).some(
      (r) =>
        r.name === 'MuxCode' &&
        (r.path.toLowerCase() !== target.path.toLowerCase() ||
          JSON.stringify(r.args) !== JSON.stringify(target.args)),
    )
  )
    return 'attention';
  const restore = (): void => {
    for (const row of rows) {
      try {
        app.setLoginItemSettings({
          openAtLogin: row.enabled,
          name: row.name,
          path: row.path,
          args: row.args,
        });
      } catch {
        /* Report attention below. */
      }
    }
    try {
      app.setLoginItemSettings({
        openAtLogin: prior.openAtLogin,
        name: 'MuxCode',
        path: target.path,
        args: target.args,
      });
    } catch {
      /* Report attention below. */
    }
  };
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      name: 'MuxCode',
      path: target.path,
      args: target.args,
    });
    if (app.getLoginItemSettings(target).openAtLogin !== enabled) {
      restore();
      return 'attention';
    }
    for (const row of rows)
      app.setLoginItemSettings({
        openAtLogin: false,
        name: row.name,
        path: row.path,
        args: row.args,
      });
    const after = app.getLoginItemSettings({
      path: target.path,
      args: oldArgs,
    });
    if (
      (after.launchItems ?? []).some(
        (i) =>
          i.scope === 'user' &&
          names.has(i.name) &&
          i.path.toLowerCase() === target.path.toLowerCase() &&
          JSON.stringify(i.args) === JSON.stringify(oldArgs),
      )
    ) {
      restore();
      return 'attention';
    }
    return 'migrated';
  } catch {
    restore();
    return 'attention';
  }
}

/**
 * The ONE login-item identity for this process: the canonical Squirrel
 * target when running installed, otherwise the default registration.
 * Read and write must always resolve through here — never a second
 * path-construction site.
 */
function loginTargetFor(
  app: LoginItemApp,
): { path: string; args: string[] } | null {
  try {
    return squirrelLoginTarget(app.getPath('exe'));
  } catch {
    return null;
  }
}

export function readLoginItem(
  app: LoginItemApp,
  platform: string,
): LoginItemState {
  if (!isLoginItemSupported(platform)) {
    return { supported: false, effective: null };
  }
  try {
    // win32: query with the SAME registration identity the write path
    // uses. The default query compares against process.execPath and does
    // NOT observe a Squirrel Update.exe registration, which previously
    // misreported an enabled startup as disabled (G04/G05).
    const target = platform === 'win32' ? loginTargetFor(app) : null;
    const status =
      target === null
        ? app.getLoginItemSettings()
        : app.getLoginItemSettings({ path: target.path, args: target.args });
    return { supported: true, effective: status.openAtLogin === true };
  } catch {
    return { supported: true, effective: null };
  }
}

/**
 * Apply the user's sign-in-launch choice, then read back the OS state.
 * Success is the readback, never the preference write: on failure the
 * caller rolls the displayed toggle back and keeps a useful error.
 *
 * Write failure and verification failure stay distinct. A thrown write
 * leaves the OS untouched, so "not changed" is truthful. A write that
 * succeeds but does not verify is rolled back to the prior registration
 * on a best-effort basis first — only then is "not changed" reported —
 * so no unconfirmed OS mutation is left behind silently.
 */
export function applyLoginItem(
  app: LoginItemApp,
  platform: string,
  want: boolean,
): { ok: boolean; effective: boolean | null } {
  if (!isLoginItemSupported(platform)) {
    return { ok: false, effective: null };
  }
  const target = platform === 'win32' ? loginTargetFor(app) : null;
  const identity =
    platform === 'win32' && /[\\/]muxcode\.exe$/i.test(app.getPath('exe'))
      ? { name: 'MuxCode' }
      : {};
  const write = (value: boolean): void => {
    if (target === null) {
      app.setLoginItemSettings({ openAtLogin: value, ...identity });
    } else {
      app.setLoginItemSettings({
        openAtLogin: value,
        ...identity,
        path: target.path,
        args: target.args,
      });
    }
  };
  const prior = readLoginItem(app, platform).effective;
  try {
    write(want);
  } catch {
    // Write genuinely failed: the OS registration is untouched.
    return { ok: false, effective: readLoginItem(app, platform).effective };
  }
  const after = readLoginItem(app, platform).effective;
  if (after === want) {
    return { ok: true, effective: after };
  }
  // Verified mismatch (or unreadable readback) after a successful write:
  // restore the prior registration before reporting, so the caller's
  // "not changed" state stays truthful. A null prior cannot be restored
  // to (nothing confirmed to restore), so it is reported as unknown.
  if (prior !== null) {
    try {
      write(prior);
      return { ok: false, effective: readLoginItem(app, platform).effective };
    } catch {
      return { ok: false, effective: after };
    }
  }
  return { ok: false, effective: after };
}

// ── Close policy (§24) ───────────────────────────────────────────────────────

export type ClosePref = 'ask' | 'quit';

export interface WorkSnapshot {
  readonly running: boolean;
  readonly approvalPending: boolean;
  readonly pendingSend: boolean;
}

export type CloseDecision =
  | { readonly kind: 'allow' }
  /** Idle with Ask: plain Quit/Cancel confirmation. */
  | { readonly kind: 'confirm-quit' }
  /** Active work: Return to app, or Stop work and quit (consented). */
  | { readonly kind: 'active-choice' };

export function noWork(): WorkSnapshot {
  return { running: false, approvalPending: false, pendingSend: false };
}

/**
 * Background-close decision (UX4-03): X hides to tray only when the user
 * enabled it AND the platform really supports a tray AND this is not an
 * explicit real quit (tray-quit, confirmed modal). Otherwise the normal
 * safe quit/confirmation flow owns the close.
 */
export function shouldHideOnClose(opts: {
  closeToTray: boolean;
  traySupported: boolean;
  forceQuit: boolean;
}): boolean {
  return opts.closeToTray && opts.traySupported && !opts.forceQuit;
}

/** Tray integration exists only where it is real (Windows). */
export function isTraySupported(platform: string): boolean {
  return platform === 'win32';
}

/**
 * Active model/tool work or a waiting approval always offers
 * Return / Stop-and-quit — never a silent kill, even under an explicit
 * quit preference. Idle honors the preference; anything unknown asks.
 */
export function decideClose(
  pref: ClosePref,
  work: WorkSnapshot,
): CloseDecision {
  if (work.running || work.approvalPending) {
    return { kind: 'active-choice' };
  }
  if (work.pendingSend) {
    return { kind: 'confirm-quit' };
  }
  return pref === 'quit' ? { kind: 'allow' } : { kind: 'confirm-quit' };
}

// ── Notifications (§25) ──────────────────────────────────────────────────────

export type NotifyCategory = 'approval' | 'completed' | 'failure';

export interface NotifyPrefs {
  readonly approval: boolean;
  readonly completed: boolean;
  readonly failure: boolean;
  readonly suppressWhenFocused: boolean;
  readonly sound: boolean;
  readonly privat: boolean;
}

export interface NotifyRequest {
  readonly category: NotifyCategory;
  readonly conversationId: string;
  /** Renderer snapshot at emit time: focused window showing this conversation. */
  readonly focusedSameView: boolean;
}

export type NotifyVerdict =
  | { readonly kind: 'send' }
  | {
      readonly kind: 'drop';
      readonly reason: 'disabled-category' | 'duplicate' | 'suppressed-focused';
    };

/**
 * Single owner for OS banners: category toggles gate, one banner per
 * unique event id (reconnect/replay never re-notifies), and the focused
 * same-view banner stays off when the user asked. Activity records and
 * inline approvals are untouched by a drop here.
 */
export function routeNotify(
  req: NotifyRequest,
  prefs: NotifyPrefs,
  seenIds: ReadonlySet<string>,
  eventId: string,
): NotifyVerdict {
  if (prefs[req.category] !== true) {
    return { kind: 'drop', reason: 'disabled-category' };
  }
  if (seenIds.has(eventId)) {
    return { kind: 'drop', reason: 'duplicate' };
  }
  if (prefs.suppressWhenFocused && req.focusedSameView) {
    return { kind: 'drop', reason: 'suppressed-focused' };
  }
  return { kind: 'send' };
}

export interface NotifyContent {
  readonly title: string;
  readonly body: string;
}

/**
 * Private-by-default content: generic titles, never prompt/message/file
 * content. Non-private mode still never carries secrets — it only names
 * the conversation scope the user already sees.
 */
export function notifyContent(
  category: NotifyCategory,
  privat: boolean,
  scopeLabel: string | null,
): NotifyContent {
  const scope =
    scopeLabel === null || scopeLabel === '' ? 'MuxCode' : scopeLabel;
  switch (category) {
    case 'approval':
      return {
        title: 'Approval required',
        body: privat ? scope : `${scope} is waiting for your decision`,
      };
    case 'completed':
      return {
        title: 'Run finished',
        body: privat ? scope : `${scope} finished a run`,
      };
    case 'failure':
      return {
        title: 'Run needs attention',
        body: privat ? scope : `${scope} hit an error`,
      };
  }
}

/** Bounded, stable conversation id for routing; null rejects garbage. */
export function cleanNotifyConversationId(v: unknown): string | null {
  if (typeof v !== 'string') {
    return null;
  }
  const t = v.trim();
  return t === '' || t.length > 256 ? null : t;
}

// ── Optional power management (§26) ──────────────────────────────────────────

/** Approval waits alone never hold a laptop awake past this grace. */
export const APPROVAL_IDLE_GRACE_MS = 60_000;

export interface PowerCaps {
  readonly supported: boolean;
  readonly acPower: boolean | null;
}

export interface PowerActivity {
  readonly running: boolean;
  readonly approvalWaiting: boolean;
  readonly approvalIdleMs: number;
}

export type AntiSuspendEffective =
  | 'inactive'
  | 'active-ac'
  | 'paused-battery'
  | 'unsupported';

/**
 * Effective block = user enabled AND on AC power AND genuinely active.
 * Unknown power under the AC-only policy means do NOT hold (show
 * unknown, never assume AC). Quota refresh, open menus, an idle host,
 * or a hover animation are never activity — only running work, or a
 * fresh approval wait inside its grace, counts.
 */
export function wantedAntiSuspend(
  enabled: boolean,
  power: PowerCaps,
  activity: PowerActivity,
): boolean {
  if (!enabled || !power.supported) {
    return false;
  }
  if (power.acPower !== true) {
    return false;
  }
  if (activity.running) {
    return true;
  }
  return (
    activity.approvalWaiting && activity.approvalIdleMs < APPROVAL_IDLE_GRACE_MS
  );
}

export function antiSuspendEffective(
  enabled: boolean,
  power: PowerCaps,
  activity: PowerActivity,
): AntiSuspendEffective {
  if (!enabled) {
    return 'inactive';
  }
  if (!power.supported) {
    return 'unsupported';
  }
  if (power.acPower !== true) {
    return power.acPower === false ? 'paused-battery' : 'inactive';
  }
  return wantedAntiSuspend(enabled, power, activity) ? 'active-ac' : 'inactive';
}
