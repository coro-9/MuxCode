// Paste-intake rules under test (§11/§10): code-point measurement, the
// 8000 boundary (7999/8000/8001), threshold Off/custom, multibyte and
// bidi scripts, CRLF pairs, IME guards, and post-send draft resolution.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPaste,
  measureText,
  resolvePostSendDraft,
  shouldSendOnKey,
  undoInsertIndex,
} from './paste-intake.js';

const MAX = 2 * 1024 * 1024;

describe('measureText', () => {
  it('counts code points, not UTF-16 units, with UTF-8 bytes', () => {
    assert.deepEqual(measureText('abc'), { chars: 3, bytes: 3 });
    assert.deepEqual(measureText('🌍'), { chars: 1, bytes: 4 });
    // ZWJ family is one visible unit here, counted as its code points.
    assert.equal(measureText('👩‍💻').chars, Array.from('👩‍💻').length);
    // Combining mark does not split the base letter for the threshold.
    assert.equal(measureText('é').chars, 2);
    assert.deepEqual(measureText('مرحبا'), { chars: 5, bytes: 10 });
    // CRLF line endings count as pasted (two code points per break).
    assert.deepEqual(measureText('a\r\nb'), { chars: 4, bytes: 4 });
  });
});

describe('classifyPaste', () => {
  it('holds the 7999/8000/8001 boundary on code points', () => {
    assert.equal(classifyPaste('a'.repeat(7999), 8000, MAX).kind, 'inline');
    const at = classifyPaste('a'.repeat(8000), 8000, MAX);
    assert.equal(at.kind, 'stage');
    assert.equal((at as { chars: number }).chars, 8000);
    assert.equal(classifyPaste('a'.repeat(8001), 8000, MAX).kind, 'stage');
  });

  it('never stages just under the boundary in multibyte scripts', () => {
    // 7999 latin + one emoji = 8000 code points → stages (rule is honest).
    assert.equal(classifyPaste(`${'a'.repeat(7999)}🌍`, 8000, MAX).kind, 'stage');
    // 3999 Arabic chars (7998 bytes) stays inline: chars rule, not bytes.
    assert.equal(classifyPaste('م'.repeat(3999), 8000, MAX).kind, 'inline');
  });

  it('honors Off and custom thresholds', () => {
    assert.equal(classifyPaste('a'.repeat(50000), 'off', MAX).kind, 'inline');
    assert.equal(classifyPaste('a'.repeat(1999), 2000, MAX).kind, 'inline');
    assert.equal(classifyPaste('a'.repeat(2000), 2000, MAX).kind, 'stage');
    assert.equal(classifyPaste('a'.repeat(19999), 20000, MAX).kind, 'inline');
    assert.equal(classifyPaste('a'.repeat(20000), 20000, MAX).kind, 'stage');
  });

  it('reports oversized pastes with exact counts, never truncating', () => {
    const text = 'z'.repeat(MAX + 1);
    const d = classifyPaste(text, 8000, MAX);
    assert.equal(d.kind, 'oversized');
    if (d.kind === 'oversized') {
      assert.equal(d.chars, MAX + 1);
      assert.equal(d.bytes, MAX + 1);
    }
  });

  it('handles the 1 MiB log-paste fixture as one staged unit', () => {
    const line = 'INFO deploy shard-7 ok\n';
    const text = line.repeat(Math.ceil(1024 * 1024 / line.length));
    const d = classifyPaste(text, 8000, MAX);
    assert.equal(d.kind, 'stage');
    if (d.kind === 'stage') {
      assert.ok(d.bytes <= MAX, 'under the product cap');
      assert.ok(d.chars >= 8000, 'over the staging threshold');
    }
  });
});

describe('shouldSendOnKey', () => {
  const base = {
    key: 'Enter', repeat: false, shiftKey: false,
    ctrlKey: false, metaKey: false, composing: false,
  };
  it('sends on plain Enter only in enter mode', () => {
    assert.equal(shouldSendOnKey(base, 'enter'), true);
    assert.equal(shouldSendOnKey(base, 'ctrl-enter'), false);
    assert.equal(shouldSendOnKey({ ...base, shiftKey: true }, 'enter'), false);
    assert.equal(
      shouldSendOnKey({ ...base, ctrlKey: true }, 'ctrl-enter'), true);
    assert.equal(
      shouldSendOnKey({ ...base, metaKey: true }, 'ctrl-enter'), true);
  });

  it('never sends during IME composition or key repeat', () => {
    assert.equal(shouldSendOnKey({ ...base, composing: true }, 'enter'), false);
    assert.equal(
      shouldSendOnKey({ ...base, composing: true, ctrlKey: true }, 'ctrl-enter'), false);
    assert.equal(shouldSendOnKey({ ...base, repeat: true }, 'enter'), false);
    assert.equal(shouldSendOnKey({ ...base, key: 'a' }, 'enter'), false);
  });

  it('yields Enter to an open composer menu (C03)', () => {
    assert.equal(shouldSendOnKey({ ...base, menuOpen: true }, 'enter'), false);
    assert.equal(shouldSendOnKey({ ...base, menuOpen: true, ctrlKey: true }, 'ctrl-enter'), false);
    assert.equal(shouldSendOnKey({ ...base, menuOpen: false }, 'enter'), true);
    assert.equal(shouldSendOnKey(base, 'enter'), true);
  });
});

describe('resolvePostSendDraft', () => {
  it('clears only the sent revision, restoring on failure', () => {
    assert.equal(resolvePostSendDraft('hi', 'hi', 'accepted'), '');
    // Typing during flight survives an accepted send.
    assert.equal(resolvePostSendDraft('hi', 'hi + more', 'accepted'), 'hi + more');
    // Pre-accept failure restores the snapshot verbatim.
    assert.equal(resolvePostSendDraft('draft text', '', 'rejected'), 'draft text');
    assert.equal(resolvePostSendDraft('draft text', 'changed', 'rejected'), 'changed');
  });
});

describe('undoInsertIndex', () => {
  it('reuses the caret when safe, appends otherwise', () => {
    assert.equal(undoInsertIndex(10, 100), 10);
    assert.equal(undoInsertIndex(200, 100), 100);
    assert.equal(undoInsertIndex(-1, 50), 50);
  });
});
