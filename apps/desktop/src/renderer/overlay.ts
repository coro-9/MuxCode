// Shared overlay controller core (V3 §07). Typed overlay IDs, triggering
// element identity, parent-child nesting, and dismissal policy live here as
// pure stack operations so the rules are unit-testable without a DOM.
// DOM effects (portal mount, focus restore, inert background) are applied by
// the React primitives from these decisions — never the reverse.
//
// Rules encoded:
// - One top-level popover at a time; nested menus are one logical subtree.
// - Outside pointerdown closes the whole topmost subtree (never a control
//   behind a backdrop: a second deliberate click is required there).
// - Escape closes the topmost overlay only; destructive dialogs cancel.
// - Focus returns to the trigger when it still exists, else a fallback id.

/** Every overlay surface in the app. Extend here, never with ad-hoc strings. */
export type OverlayId =
  | 'profile-menu'
  | 'model-picker'
  | 'permission-menu'
  | 'skills-picker'
  | 'search-dialog'
  | 'command-palette'
  | 'header-menu'
  | 'context-menu'
  | 'activity-drawer'
  | 'nav-drawer'
  | 'confirm-dialog'
  | 'details-dialog';

export type DismissalPolicy =
  /** Outside pointerdown + Escape dismiss. */
  | 'transient'
  /** Backdrop click cancels; Escape cancels; unsaved edits force Save/Discard. */
  | 'cancelable-dialog';

export interface OverlayNode {
  readonly id: OverlayId;
  /** Identity of the triggering element (for focus restoration). */
  readonly triggerKey: string;
  /** Parent overlay for nested menus; null for a top-level overlay. */
  readonly parentId: OverlayId | null;
  readonly dismissal: DismissalPolicy;
  /** Destructive dialogs must cancel rather than confirm on dismiss. */
  readonly destructive?: boolean;
}

export type OverlayStack = readonly OverlayNode[];

/** Open a node. A root open closes any unrelated open subtree (one top-level
 * popover at a time); a nested open must reference the current topmost node
 * as its parent, otherwise the request is rejected (returned unchanged). */
export function openOverlay(stack: OverlayStack, node: OverlayNode): OverlayStack {
  if (node.parentId === null) {
    return [node];
  }
  const top = stack[stack.length - 1];
  if (top === undefined || top.id !== node.parentId) {
    return stack;
  }
  if (stack.some((n) => n.id === node.id)) {
    return stack;
  }
  return [...stack, node];
}

/** Escape / outside pointerdown: close the topmost overlay only. */
export function closeTopmost(stack: OverlayStack): OverlayStack {
  return stack.slice(0, -1);
}

/** Close a node and its whole nested subtree (used for root dismissal). */
export function closeSubtree(stack: OverlayStack, id: OverlayId): OverlayStack {
  const idx = stack.findIndex((n) => n.id === id);
  if (idx === -1) {
    return stack;
  }
  return stack.slice(0, idx);
}

/** Whether a pointerdown target inside `innerId` counts as inside `outerId`. */
export function isInsideSubtree(
  stack: OverlayStack,
  outerId: OverlayId,
  innerId: OverlayId,
): boolean {
  if (outerId === innerId) {
    return true;
  }
  const inner = stack.find((n) => n.id === innerId);
  let current = inner?.parentId ?? null;
  while (current !== null) {
    if (current === outerId) {
      return true;
    }
    current = stack.find((n) => n.id === current)?.parentId ?? null;
  }
  return false;
}

export type DismissOutcome =
  | { readonly action: 'cancel' }
  | { readonly action: 'needs-save-decision' };

/** Dismissal semantics for the topmost node: destructive dialogs always
 * cancel; dialogs with unsaved edits must route through Save/Discard. */
export function dismissTopmost(
  stack: OverlayStack,
  opts: { hasUnsavedEdits: boolean },
): { readonly stack: OverlayStack; readonly outcome: DismissOutcome } {
  const top = stack[stack.length - 1];
  if (top === undefined) {
    return { stack, outcome: { action: 'cancel' } };
  }
  if (top.dismissal === 'cancelable-dialog' && opts.hasUnsavedEdits) {
    return { stack, outcome: { action: 'needs-save-decision' } };
  }
  return { stack: closeTopmost(stack), outcome: { action: 'cancel' } };
}

export type FocusRestore =
  | { readonly target: 'trigger'; readonly triggerKey: string }
  | { readonly target: 'fallback'; readonly fallbackKey: string };

/** Focus restoration: trigger when it still exists, else a sensible nearby
 * element supplied by the caller (e.g. the page heading on navigation). */
export function restoreFocus(
  node: OverlayNode,
  triggerExists: boolean,
  fallbackKey: string,
): FocusRestore {
  if (triggerExists) {
    return { target: 'trigger', triggerKey: node.triggerKey };
  }
  return { target: 'fallback', fallbackKey };
}
