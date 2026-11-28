import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  consumeRestartResume,
  decideBootAction,
  resolveSecondInstance,
  shouldRelaunchAfterClose,
} from './lifecycle.js';
import { classifySquirrelArgv, shortcutOperation } from './squirrel.js';

describe('bootstrap lifecycle', () => {
  it('healthy second launch opens main directly with no bootstrap', () => {
    assert.equal(
      decideBootAction({ healthy: true, preparationNeeded: false, restartResumePending: false }),
      'open-main',
    );
  });

  it('first launch needing preparation shows preparation UI exactly once', () => {
    assert.equal(
      decideBootAction({ healthy: false, preparationNeeded: true, restartResumePending: false }),
      'prepare-once',
    );
  });

  it('user closing the app during bootstrap never triggers a relaunch', () => {
    assert.equal(shouldRelaunchAfterClose({ userClosed: true, explicitRestart: false }), false);
    assert.equal(shouldRelaunchAfterClose({ userClosed: true, explicitRestart: true }), true);
    assert.equal(shouldRelaunchAfterClose({ userClosed: false, explicitRestart: false }), true);
  });

  it('duplicate launch focuses the running instance', () => {
    assert.equal(resolveSecondInstance(), 'focus-existing');
  });

  it('restart resume is consumed once, so no relaunch loop can form', () => {
    const first = consumeRestartResume(true);
    assert.equal(first.resumeNow, true);
    assert.equal(first.stillPending, false);
    const second = consumeRestartResume(first.stillPending);
    assert.equal(second.resumeNow, false);
    const none = consumeRestartResume(false);
    assert.equal(none.resumeNow, false);
  });
});

describe('squirrel startup events', () => {
  it('handles all four installer flags on win32 only', () => {
    const cases = [
      ['--squirrel-install', 'install'],
      ['--squirrel-updated', 'updated'],
      ['--squirrel-uninstall', 'uninstall'],
      ['--squirrel-obsolete', 'obsolete'],
    ] as const;
    for (const [flag, action] of cases) {
      const e = classifySquirrelArgv(['muse-code.exe', flag], 'win32');
      assert.equal(e.handled, true);
      if (e.handled) assert.equal(e.action, action);
      assert.equal(classifySquirrelArgv(['muse-code.exe', flag], 'linux').handled, false);
    }
    assert.equal(classifySquirrelArgv(['muse-code.exe'], 'win32').handled, false);
    assert.equal(classifySquirrelArgv(['muse-code.exe', '--other'], 'win32').handled, false);
  });

  it('maps installer actions to shortcut operations', () => {
    assert.equal(shortcutOperation('install'), 'create');
    assert.equal(shortcutOperation('updated'), 'create');
    assert.equal(shortcutOperation('uninstall'), 'remove');
    assert.equal(shortcutOperation('obsolete'), 'none');
  });
});
