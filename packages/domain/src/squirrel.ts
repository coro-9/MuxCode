// Squirrel (Windows install/update/uninstall) startup-event classifier.
// Squirrel launches the installed exe with `--squirrel-*` flags during
// install, update, and uninstall. Those launches must be handled BEFORE any
// window is created and then quit immediately: booting the full UI for an
// installer event is what produces stray duplicate windows that outlive (or
// reopen after) the user's real window.

export type SquirrelAction = 'install' | 'updated' | 'uninstall' | 'obsolete';

export type SquirrelEvent =
  | { readonly handled: true; readonly action: SquirrelAction }
  | { readonly handled: false };

const FLAG_TO_ACTION: Readonly<Record<string, SquirrelAction>> = {
  '--squirrel-install': 'install',
  '--squirrel-updated': 'updated',
  '--squirrel-uninstall': 'uninstall',
  '--squirrel-obsolete': 'obsolete',
};

/**
 * Classify process argv. Only meaningful on win32; on other platforms (and
 * for normal launches) this always reports unhandled so the app boots fast.
 */
export function classifySquirrelArgv(argv: readonly string[], platform: string): SquirrelEvent {
  if (platform !== 'win32' || argv.length < 2) return { handled: false };
  const action = FLAG_TO_ACTION[argv[1] ?? ''];
  return action === undefined ? { handled: false } : { handled: true, action };
}

/** Shortcuts must be (re)created on install/update, removed on uninstall. */
export function shortcutOperation(action: SquirrelAction): 'create' | 'remove' | 'none' {
  if (action === 'install' || action === 'updated') return 'create';
  if (action === 'uninstall') return 'remove';
  return 'none';
}
