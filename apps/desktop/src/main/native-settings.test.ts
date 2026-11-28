// Native-settings adapters under test (UX3-09): login-item targeting and
// readback, close policy, notification routing/content, and power
// effectiveness. Every branch runs against stubbed app/power objects —
// no Electron, no OS calls.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  antiSuspendEffective,
  applyLoginItem,
  APPROVAL_IDLE_GRACE_MS,
  cleanNotifyConversationId,
  decideClose,
  isLoginItemSupported,
  isTraySupported,
  notifyContent,
  noWork,
  readLoginItem,
  routeNotify,
  shouldHideOnClose,
  squirrelLoginTarget,
  type LoginItemApp,
  type NotifyPrefs,
} from './native-settings.js';

function stubApp(
  over: Partial<LoginItemApp> = {},
  openAtLogin = false,
): LoginItemApp {
  return {
    getPath: () =>
      'C:\\Users\\u\\AppData\\Local\\muse-code\\app-0.1.0\\muse-code.exe',
    setLoginItemSettings: () => undefined,
    getLoginItemSettings: () => ({ openAtLogin }),
    ...over,
  };
}

const PREFS: NotifyPrefs = {
  approval: true,
  completed: true,
  failure: true,
  suppressWhenFocused: true,
  sound: false,
  privat: true,
};

describe('login item (§24)', () => {
  it('is supported on Windows/macOS only', () => {
    assert.equal(isLoginItemSupported('win32'), true);
    assert.equal(isLoginItemSupported('darwin'), true);
    assert.equal(isLoginItemSupported('linux'), false);
  });

  it('targets the Squirrel-stable Update.exe, never the versioned folder', () => {
    const t = squirrelLoginTarget('C:\\a\\muse-code\\app-0.1.0\\muse-code.exe');
    assert.deepEqual(t, {
      path: 'C:\\a\\muse-code\\Update.exe',
      args: ['--processStart', 'muse-code'],
    });
    assert.ok(t !== null && !t.path.includes('app-0.1.0'));
  });

  it('falls back outside Squirrel and rejects garbage paths', () => {
    assert.equal(squirrelLoginTarget('/opt/muse/muse-code'), null);
    assert.equal(squirrelLoginTarget(''), null);
    assert.equal(squirrelLoginTarget('C:\\a\\'), null);
  });

  it('reads back OS state; unsupported platforms stay honest', () => {
    assert.deepEqual(readLoginItem(stubApp({}, true), 'win32'), {
      supported: true,
      effective: true,
    });
    assert.deepEqual(readLoginItem(stubApp({}, false), 'win32'), {
      supported: true,
      effective: false,
    });
    assert.deepEqual(readLoginItem(stubApp(), 'linux'), {
      supported: false,
      effective: null,
    });
    const failing: LoginItemApp = {
      ...stubApp(),
      getLoginItemSettings: () => {
        throw new Error('denied');
      },
    };
    assert.deepEqual(readLoginItem(failing, 'win32'), {
      supported: true,
      effective: null,
    });
  });

  it('applies then reports the readback; failures stay explicit', () => {
    let got: unknown = null;
    const app = stubApp(
      {
        setLoginItemSettings: (o) => {
          got = o;
        },
      },
      true,
    );
    const r = applyLoginItem(app, 'win32', true);
    assert.equal(r.ok, true);
    assert.equal(r.effective, true);
    assert.deepEqual(got, {
      openAtLogin: true,
      path: 'C:\\Users\\u\\AppData\\Local\\muse-code\\Update.exe',
      args: ['--processStart', 'muse-code'],
    });
    const denied: LoginItemApp = {
      ...stubApp(),
      setLoginItemSettings: () => {
        throw new Error('denied');
      },
    };
    assert.deepEqual(applyLoginItem(denied, 'win32', true).ok, false);
    assert.deepEqual(applyLoginItem(stubApp(), 'linux', true), {
      ok: false,
      effective: null,
    });
  });
});

describe('login-item read/write identity (G04/G05 regression)', () => {
  const EXE =
    'C:\\Users\\u\\AppData\\Local\\muse-code\\app-0.1.0\\muse-code.exe';

  /**
   * Fake Windows registry with one slot per registration identity — the
   * real Electron semantics: a default-identity query does NOT observe a
   * Squirrel-identity registration. The pre-fix getter (default query)
   * always read the untouched default slot, misreporting enabled as
   * disabled; every test below fails against that shape.
   */
  function windowsRegistry(exe: string): {
    app: LoginItemApp;
    sets: unknown[];
    gets: unknown[];
    slot: (id: unknown) => boolean;
  } {
    const slots = new Map<string, boolean>([['default', false]]);
    const sets: unknown[] = [];
    const gets: unknown[] = [];
    const keyOf = (o: unknown): string => {
      // Real Electron semantics: omitting path/args on either call means
      // the default registration — one shared slot, not two.
      if (o === undefined) return 'default';
      const r = o as { path?: unknown; args?: unknown };
      if (r.path == null && r.args == null) return 'default';
      return JSON.stringify({ path: r.path ?? null, args: r.args ?? null });
    };
    const app: LoginItemApp = {
      getPath: () => exe,
      setLoginItemSettings: (o) => {
        sets.push(o);
        slots.set(keyOf({ path: o.path, args: o.args }), o.openAtLogin);
      },
      getLoginItemSettings: (o) => {
        gets.push(o);
        return { openAtLogin: slots.get(keyOf(o)) ?? false };
      },
    };
    return { app, sets, gets, slot: (id) => slots.get(keyOf(id)) ?? false };
  }

  it('reads with the exact identity the write path registers (G04)', () => {
    const { app, sets, gets } = windowsRegistry(EXE);
    const r = applyLoginItem(app, 'win32', true);
    assert.deepEqual(r, { ok: true, effective: true });
    assert.equal(sets.length, 1);
    assert.equal(gets.length, 2); // prior read + verification read
    const written = sets[0] as { path: string; args: string[] };
    const queried = gets[1] as { path: string; args: string[] };
    assert.deepEqual(queried, { path: written.path, args: written.args });
    const canonical = squirrelLoginTarget(EXE);
    assert.ok(canonical !== null);
    assert.equal(written.path, canonical.path);
    assert.deepEqual(written.args, canonical.args);
  });

  it('enable then disable round-trips through one OS slot (G04/G05)', () => {
    const { app, sets, gets } = windowsRegistry(EXE);
    assert.deepEqual(applyLoginItem(app, 'win32', true), {
      ok: true,
      effective: true,
    });
    assert.deepEqual(applyLoginItem(app, 'win32', false), {
      ok: true,
      effective: false,
    });
    // One identity everywhere: every set and every verification get agree.
    const ids = [...sets, gets[1], gets[3]].map((o) => {
      const r = o as { path: unknown; args: unknown };
      return JSON.stringify({ path: r.path, args: r.args });
    });
    assert.ok(new Set(ids).size === 1, JSON.stringify(ids));
    assert.deepEqual(readLoginItem(app, 'win32'), {
      supported: true,
      effective: false,
    });
  });

  it('derives the identity per process: no version hardcoding (G04)', () => {
    const other = 'D:\\apps\\muse-code\\app-9.9.9\\muse-code.exe';
    const { app, sets } = windowsRegistry(other);
    assert.deepEqual(applyLoginItem(app, 'win32', true), {
      ok: true,
      effective: true,
    });
    const written = sets[0] as {
      openAtLogin: boolean;
      path: string;
      args: string[];
    };
    assert.ok(!written.path.includes('app-'), written.path);
    assert.ok(!written.path.includes('0.1.0'), written.path);
    assert.deepEqual(
      { path: written.path, args: written.args },
      {
        path: 'D:\\apps\\muse-code\\Update.exe',
        args: ['--processStart', 'muse-code'],
      },
    );
  });

  it('uses the default identity for both paths outside Squirrel (G04)', () => {
    const { app, sets, gets } = windowsRegistry('C:\\dev\\muse-code.exe');
    assert.deepEqual(applyLoginItem(app, 'win32', true), {
      ok: true,
      effective: true,
    });
    assert.deepEqual(sets[0], { openAtLogin: true });
    assert.equal(gets[1], undefined);
  });

  it('leaves non-Windows behavior unchanged (platform boundary)', () => {
    // darwin: default identity for read and write (matching-identity
    // queries are win32-only); linux: unsupported, no OS calls at all.
    const mac = windowsRegistry(
      '/Applications/MuxCode.app/Contents/MacOS/muse-code',
    );
    assert.deepEqual(applyLoginItem(mac.app, 'darwin', true), {
      ok: true,
      effective: true,
    });
    assert.deepEqual(mac.sets[0], { openAtLogin: true });
    assert.equal(mac.gets[1], undefined);
    const lin = windowsRegistry('/opt/muse/muse-code');
    assert.deepEqual(applyLoginItem(lin.app, 'linux', true), {
      ok: false,
      effective: null,
    });
    assert.deepEqual(readLoginItem(lin.app, 'linux'), {
      supported: false,
      effective: null,
    });
    assert.equal(lin.sets.length, 0);
    assert.equal(lin.gets.length, 0);
  });

  it('a failed Windows write reports unconfirmed and changes nothing (G05)', () => {
    const { app, slot } = windowsRegistry(EXE);
    const denied: LoginItemApp = {
      ...app,
      setLoginItemSettings: () => {
        throw new Error('denied');
      },
    };
    const r = applyLoginItem(denied, 'win32', true);
    assert.equal(r.ok, false);
    // The Squirrel slot was never written: nothing to persist, and the
    // caller's "not changed" state is truthful.
    const canonical = squirrelLoginTarget(EXE);
    assert.ok(canonical !== null);
    assert.equal(slot({ path: canonical.path, args: canonical.args }), false);
  });

  it('an unverified write is rolled back before reporting (G05)', () => {
    // The verification read fails transiently after a successful write.
    // Prior (false) is confirmed, so the mutation must be undone rather
    // than left behind under a "not changed" claim.
    const { app, sets } = windowsRegistry(EXE);
    let reads = 0;
    const flaky: LoginItemApp = {
      ...app,
      getLoginItemSettings: (o) => {
        reads += 1;
        if (reads === 2) throw new Error('transient read failure');
        return app.getLoginItemSettings(o);
      },
    };
    const r = applyLoginItem(flaky, 'win32', true);
    assert.deepEqual(r, { ok: false, effective: false });
    assert.deepEqual(
      sets.map((s) => (s as { openAtLogin: boolean }).openAtLogin),
      [true, false],
      'write(true) then restore write(false)',
    );
    assert.deepEqual(readLoginItem(app, 'win32'), {
      supported: true,
      effective: false,
    });
  });

  it('a null prior with failed verification reports unknown (G05)', () => {
    // Reads entirely broken: nothing confirmed to restore to, so no
    // restore is attempted and the result stays unknown — never a false
    // "changed" or a false "unchanged".
    const { app, sets } = windowsRegistry(EXE);
    const blind: LoginItemApp = {
      ...app,
      getLoginItemSettings: () => {
        throw new Error('denied');
      },
    };
    const r = applyLoginItem(blind, 'win32', true);
    assert.deepEqual(r, { ok: false, effective: null });
    assert.equal(sets.length, 1);
  });
});

describe('background close (UX4-03)', () => {
  it('hides only when enabled, supported, and not force-quitting', () => {
    assert.equal(
      shouldHideOnClose({
        closeToTray: true,
        traySupported: true,
        forceQuit: false,
      }),
      true,
    );
    assert.equal(
      shouldHideOnClose({
        closeToTray: false,
        traySupported: true,
        forceQuit: false,
      }),
      false,
    );
    assert.equal(
      shouldHideOnClose({
        closeToTray: true,
        traySupported: false,
        forceQuit: false,
      }),
      false,
    );
    assert.equal(
      shouldHideOnClose({
        closeToTray: true,
        traySupported: true,
        forceQuit: true,
      }),
      false,
    );
  });

  it('offers a tray only where it is real', () => {
    assert.equal(isTraySupported('win32'), true);
    assert.equal(isTraySupported('darwin'), false);
    assert.equal(isTraySupported('linux'), false);
  });
});

describe('close policy (§24)', () => {
  it('never silently kills active work, even under an explicit quit pref', () => {
    assert.deepEqual(decideClose('quit', { ...noWork(), running: true }), {
      kind: 'active-choice',
    });
    assert.deepEqual(
      decideClose('quit', { ...noWork(), approvalPending: true }),
      { kind: 'active-choice' },
    );
    assert.deepEqual(decideClose('ask', { ...noWork(), running: true }), {
      kind: 'active-choice',
    });
  });

  it('confirms pending sends and idle Ask; idle Quit closes', () => {
    assert.deepEqual(decideClose('quit', { ...noWork(), pendingSend: true }), {
      kind: 'confirm-quit',
    });
    assert.deepEqual(decideClose('ask', noWork()), { kind: 'confirm-quit' });
    assert.deepEqual(decideClose('quit', noWork()), { kind: 'allow' });
  });
});

describe('notifications (§25)', () => {
  const req = {
    category: 'completed' as const,
    conversationId: 'c1',
    focusedSameView: false,
  };

  it('sends enabled categories once; replays never re-notify', () => {
    assert.deepEqual(routeNotify(req, PREFS, new Set(), 'e1'), {
      kind: 'send',
    });
    assert.deepEqual(routeNotify(req, PREFS, new Set(['e1']), 'e1'), {
      kind: 'drop',
      reason: 'duplicate',
    });
  });

  it('drops disabled categories and focused same-view banners', () => {
    assert.deepEqual(
      routeNotify(req, { ...PREFS, completed: false }, new Set(), 'e2'),
      { kind: 'drop', reason: 'disabled-category' },
    );
    assert.deepEqual(
      routeNotify({ ...req, focusedSameView: true }, PREFS, new Set(), 'e3'),
      { kind: 'drop', reason: 'suppressed-focused' },
    );
    // Other views still notify.
    assert.deepEqual(routeNotify(req, PREFS, new Set(), 'e4'), {
      kind: 'send',
    });
  });

  it('keeps content private by default and bounds routing ids', () => {
    // Private mode carries the scope label only — prompt/message/file
    // content cannot enter by construction (no such parameter exists).
    const c = notifyContent('approval', true, 'Home');
    assert.equal(c.title, 'Approval required');
    assert.equal(c.body, 'Home');
    const open = notifyContent('failure', false, 'Home');
    assert.ok(open.body.includes('Home'));
    assert.equal(cleanNotifyConversationId('c1'), 'c1');
    assert.equal(cleanNotifyConversationId(''), null);
    assert.equal(cleanNotifyConversationId('x'.repeat(257)), null);
    assert.equal(cleanNotifyConversationId(42), null);
  });
});

describe('power (§26)', () => {
  it('documents the approval idle grace (60s, §26)', () => {
    assert.equal(APPROVAL_IDLE_GRACE_MS, 60_000);
  });

  it('labels effective state honestly, never assuming AC', () => {
    const on = { supported: true, acPower: true as boolean | null };
    const run = { running: true, approvalWaiting: false, approvalIdleMs: 0 };
    assert.equal(antiSuspendEffective(true, on, run), 'active-ac');
    assert.equal(antiSuspendEffective(false, on, run), 'inactive');
    assert.equal(
      antiSuspendEffective(true, { supported: false, acPower: true }, run),
      'unsupported',
    );
    assert.equal(
      antiSuspendEffective(true, { supported: true, acPower: false }, run),
      'paused-battery',
    );
    // Unknown power under AC-only policy: no hold, shown inactive.
    assert.equal(
      antiSuspendEffective(true, { supported: true, acPower: null }, run),
      'inactive',
    );
    // A stale approval wait past its grace releases the block.
    assert.equal(
      antiSuspendEffective(true, on, {
        running: false,
        approvalWaiting: true,
        approvalIdleMs: 61_000,
      }),
      'inactive',
    );
    assert.equal(
      antiSuspendEffective(true, on, {
        running: false,
        approvalWaiting: true,
        approvalIdleMs: 5_000,
      }),
      'active-ac',
    );
    // Idle menus and quota refreshes are never activity.
    assert.equal(
      antiSuspendEffective(true, on, {
        running: false,
        approvalWaiting: false,
        approvalIdleMs: 0,
      }),
      'inactive',
    );
  });
});
