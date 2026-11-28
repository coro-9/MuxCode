// Overlay controller rules under test (V3 §07): one top-level popover,
// nested subtrees, topmost-only dismissal, destructive-cancel semantics,
// unsaved-edit blocking, and trigger-or-fallback focus restoration.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeSubtree,
  closeTopmost,
  dismissTopmost,
  isInsideSubtree,
  openOverlay,
  restoreFocus,
  type OverlayNode,
} from './overlay.js';

const profile: OverlayNode = {
  id: 'profile-menu',
  triggerKey: 'profile-trigger',
  parentId: null,
  dismissal: 'transient',
};
const nested: OverlayNode = {
  id: 'context-menu',
  triggerKey: 'ctx-trigger',
  parentId: 'profile-menu',
  dismissal: 'transient',
};
const dialog: OverlayNode = {
  id: 'confirm-dialog',
  triggerKey: 'delete-trigger',
  parentId: null,
  dismissal: 'cancelable-dialog',
  destructive: true,
};

describe('openOverlay', () => {
  it('opens a root on an empty stack', () => {
    assert.deepEqual(openOverlay([], profile), [profile]);
  });

  it('replaces an unrelated root (one top-level popover at a time)', () => {
    assert.deepEqual(openOverlay([profile], dialog), [dialog]);
  });

  it('appends a nested menu under its parent', () => {
    assert.deepEqual(openOverlay([profile], nested), [profile, nested]);
  });

  it('rejects a nested open under the wrong parent', () => {
    assert.deepEqual(openOverlay([dialog], nested), [dialog]);
  });

  it('rejects a duplicate id', () => {
    assert.deepEqual(openOverlay([profile], profile), [profile]);
  });
});

describe('dismissal', () => {
  it('closeTopmost closes only the topmost overlay', () => {
    assert.deepEqual(closeTopmost([profile, nested]), [profile]);
    assert.deepEqual(closeTopmost([profile]), []);
    assert.deepEqual(closeTopmost([]), []);
  });

  it('closeSubtree removes a root and its nested menus', () => {
    assert.deepEqual(closeSubtree([profile, nested], 'profile-menu'), []);
    assert.deepEqual(closeSubtree([profile, nested], 'nav-drawer'), [profile, nested]);
  });

  it('dismissTopmost cancels a destructive dialog', () => {
    const r = dismissTopmost([dialog], { hasUnsavedEdits: false });
    assert.deepEqual(r.stack, []);
    assert.deepEqual(r.outcome, { action: 'cancel' });
  });

  it('dismissTopmost blocks on unsaved edits instead of discarding', () => {
    const r = dismissTopmost([dialog], { hasUnsavedEdits: true });
    assert.deepEqual(r.stack, [dialog]);
    assert.deepEqual(r.outcome, { action: 'needs-save-decision' });
  });
});

describe('isInsideSubtree', () => {
  it('treats nested portal clicks as inside the parent', () => {
    const stack = [profile, nested];
    assert.equal(isInsideSubtree(stack, 'profile-menu', 'context-menu'), true);
    assert.equal(isInsideSubtree(stack, 'context-menu', 'profile-menu'), false);
    assert.equal(isInsideSubtree(stack, 'profile-menu', 'profile-menu'), true);
  });
});

describe('restoreFocus', () => {
  it('returns to the trigger when it still exists', () => {
    assert.deepEqual(restoreFocus(profile, true, 'page-heading'), {
      target: 'trigger',
      triggerKey: 'profile-trigger',
    });
  });

  it('falls back to a nearby element when the trigger is gone', () => {
    assert.deepEqual(restoreFocus(profile, false, 'page-heading'), {
      target: 'fallback',
      fallbackKey: 'page-heading',
    });
  });
});
