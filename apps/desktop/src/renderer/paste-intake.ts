// Transactional large-paste intake rules (§11). Pure module (no DOM, no
// Node): code-point counting, threshold classification, IME-aware send-key
// decisions, and post-send draft resolution are unit-tested on any platform.
// The React composer stages bytes through the main attachment store; this
// file only decides WHAT should happen to an incoming paste.

/** Unicode code points (emoji/ZWJ/combining/Arabic-safe) + UTF-8 bytes. */
export function measureText(text: string): { chars: number; bytes: number } {
  const chars = Array.from(text).length;
  const bytes = new TextEncoder().encode(text).length;
  return { chars, bytes };
}

export type PasteThresholdSetting = number | 'off';

export type PasteDecision =
  /** Inline (default path): the edit proceeds untouched. */
  | { readonly kind: 'inline' }
  /** Stage as a text attachment (chip on the context shelf). */
  | { readonly kind: 'stage'; readonly chars: number; readonly bytes: number }
  /** Over the product safety cap: blocking panel, never silent. */
  | { readonly kind: 'oversized'; readonly chars: number; readonly bytes: number };

export function classifyPaste(
  text: string,
  threshold: PasteThresholdSetting,
  maxBytes: number,
): PasteDecision {
  const { chars, bytes } = measureText(text);
  if (bytes > maxBytes) {
    return { kind: 'oversized', chars, bytes };
  }
  // Threshold compares CODE POINTS (never UTF-16 units, never bytes);
  // the counting rule itself never splits emoji or combining sequences.
  if (threshold !== 'off' && chars >= threshold) {
    return { kind: 'stage', chars, bytes };
  }
  return { kind: 'inline' };
}

export type SendKeySetting = 'ctrl-enter' | 'enter';

export interface KeyPress {
  readonly key: string;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  /** IME composition in flight (native flag or tracked state). */
  readonly composing: boolean;
  /** A composer menu (skills/model/permission) owns Enter while open (C03). */
  readonly menuOpen?: boolean;
}

/**
 * Enter-to-send decision. IME composition always wins (Enter commits the
 * composition, never sends); held-key repeat never double-submits; an open
 * composer menu owns Enter and arrows until it closes (C03).
 */
export function shouldSendOnKey(press: KeyPress, sendKey: SendKeySetting): boolean {
  if (press.key !== 'Enter' || press.repeat || press.composing || press.menuOpen === true) {
    return false;
  }
  if (sendKey === 'enter') {
    return !press.shiftKey && !press.ctrlKey && !press.metaKey;
  }
  return (press.ctrlKey || press.metaKey) && !press.shiftKey;
}

export type SendOutcome = 'accepted' | 'rejected';

/**
 * Initial local safety cap for one staged paste (UTF-8 bytes). Mirrors
 * PASTE_MAX_BYTES (domain/preferences) and ATTACH_MAX_BYTES (main store):
 * all three are 2 MiB. The renderer cannot import the domain value (it
 * would pull node:crypto into the browser bundle), so the equality is
 * pinned by the SLICE 05 evidence run, not by import.
 */
export const PASTE_MAX_BYTES_LOCAL = 2 * 1024 * 1024;

/**
 * Post-send draft resolution (§10): accepted submissions clear only the
 * sent revision (in-flight typing survives); pre-accept failures restore
 * the snapshot so nothing the user wrote is lost.
 */
export function resolvePostSendDraft(
  snapshot: string,
  current: string,
  outcome: SendOutcome,
): string {
  if (outcome === 'accepted') {
    return current === snapshot ? '' : current;
  }
  // The submitted text remains in the transcript; preserve later typing.
  return current === '' || current === snapshot ? snapshot : current;
}

/**
 * Undo restore position for a staged chip: the captured caret when it is
 * still safe, otherwise an append. Never truncates, never scrambles.
 */
export function undoInsertIndex(captured: number, currentLength: number): number {
  if (!Number.isInteger(captured) || captured < 0) {
    return currentLength;
  }
  return Math.min(captured, currentLength);
}
