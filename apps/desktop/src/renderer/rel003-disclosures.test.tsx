import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecoveryPanel } from './panels.js';
import { HelpSurface } from './help.js';
import { JevSettings } from './muxboost/jev-settings.js';
import { en } from './locales/en.js';

function elements(tree: unknown): React.ReactElement[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!React.isValidElement(tree)) return [];
  return [tree, ...elements((tree.props as any).children)];
}

type RecoveryInput = { hostState: string; authState: string; failures: Record<string, { code: string; message: string }> };
async function exerciseRecovery(input: RecoveryInput, options: { asyncDenied?: boolean; copyAllowed?: boolean; focused?: boolean; active?: boolean } = {}) {
  // The real component callback, with a synthetic clipboard. No browser,
  // Electron session, network, owner profile or system clipboard is used.
  const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const previousDispatcher = internals.ReactCurrentDispatcher.current;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let copied = '';
  let selected = '', commands = 0, removed = false, focusRestored = false, rangesRestored = 0;
  const notes: unknown[] = [];
  const field = { value: '', dir: '', readOnly: false, style: { cssText: '' }, setAttribute() {}, select() { selected = this.value; }, remove() { removed = true; } };
  const range = { cloneRange() { return range; } };
  const selection = { rangeCount: 1, getRangeAt() { return range; }, removeAllRanges() {}, addRange(value: unknown) { assert.equal(value, range); rangesRestored++; } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    userActivation: { isActive: options.active !== false },
    clipboard: { async writeText(value: string) { if (options.asyncDenied) throw new Error('Synthetic async permission denial'); copied = value; } },
  } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    hasFocus: () => options.focused !== false,
    activeElement: { focus() { focusRestored = true; } },
    createElement(tag: string) { assert.equal(tag, 'textarea'); return field; },
    body: { append(value: unknown) { assert.equal(value, field); } },
    execCommand(command: string) { assert.equal(command, 'copy'); commands++; if (options.copyAllowed === false) return false; copied = selected; return true; },
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { getSelection: () => selection } });
  internals.ReactCurrentDispatcher.current = { useState: (value: unknown) => [value, (note: unknown) => notes.push(note)] };
  try {
    const tree = RecoveryPanel({
      api: (() => { throw new Error('No service call is allowed'); }) as any,
      t: en,
      runtime: { hostState: input.hostState } as any,
      auth: { state: input.authState, lastProven: false, detail: '' } as any,
      sessionFailures: input.failures,
      onOpenSettings() {},
    });
    const button = elements(tree).find(node => node.type === 'button' && (node.props as any).children === en.diagnosticsExport);
    assert.ok(button, 'the existing recovery copy action remains available');
    (button.props as any).onClick();
    await new Promise<void>(resolve => setImmediate(resolve));
    return { copied, notes, commands, removed, focusRestored, rangesRestored };
  } finally {
    internals.ReactCurrentDispatcher.current = previousDispatcher;
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

async function copyRecovery(input: RecoveryInput): Promise<string> {
  return (await exerciseRecovery(input)).copied;
}

test('Recovery Copy survives denied async clipboard with sanitized document copy', async () => {
  const result = await exerciseRecovery({ hostState: 'stopped', authState: 'runtime-preparing', failures: {
    'private-session': { code: 'PROJECT_ADD_FAILED', message: 'private-path synthetic-secret' },
  } }, { asyncDenied: true });
  assert.match(result.copied, /engine: stopped/);
  assert.match(result.copied, /PROJECT_ADD_FAILED: 1/);
  assert.doesNotMatch(result.copied, /private-session|private-path|synthetic-secret/);
  assert.equal(result.commands, 1);
  assert.equal(result.removed, true);
  assert.equal(result.focusRestored, true);
  assert.equal(result.rangesRestored, 1);
  assert.deepEqual(result.notes, [en.copiedMessage]);
});

test('Recovery Copy reports a clipboard failure and cleans up if both mechanisms reject', async () => {
  const result = await exerciseRecovery({ hostState: 'stopped', authState: 'runtime-preparing', failures: {} }, { asyncDenied: true, copyAllowed: false });
  assert.equal(result.copied, '');
  assert.equal(result.removed, true);
  assert.equal(result.focusRestored, true);
  assert.deepEqual(result.notes, [en.clipboardUnavailable]);
});

test('Recovery Copy never falls back from an unfocused or inactive document', async () => {
  for (const option of [{ focused: false }, { active: false }]) {
    const result = await exerciseRecovery({ hostState: 'stopped', authState: 'runtime-preparing', failures: {} }, { asyncDenied: true, ...option });
    assert.equal(result.copied, '');
    assert.equal(result.commands, 0);
    assert.deepEqual(result.notes, [en.clipboardUnavailable]);
  }
});

test('Recovery Copy omits raw provider errors, private session identifiers and unknown codes while retaining safe diagnosis', async () => {
  const copied = await copyRecovery({
    hostState: 'failed', authState: 'authenticated',
    failures: {
      'synthetic-private-session': { code: 'PROJECT_ADD_FAILED', message: 'EACCES D:\\SyntheticPrivate\\strategy.txt bearer=synthetic-secret' },
      'synthetic-private-session-2': { code: 'PROJECT_ADD_FAILED', message: 'private synthetic customer task' },
      'synthetic-private-session-3': { code: 'UNTRUSTED_SYNTHETIC_SECRET', message: 'provider raw response' },
    },
  });
  assert.doesNotMatch(copied, /SyntheticPrivate|synthetic-secret|private synthetic|synthetic-private-session|UNTRUSTED_SYNTHETIC_SECRET|provider raw response/i);
  assert.match(copied, /engine: failed/);
  assert.match(copied, /auth: authenticated/);
  assert.match(copied, /sessions failed: 3/);
  assert.match(copied, /PROJECT_ADD_FAILED: 2/);
  assert.match(copied, /UNCLASSIFIED: 1/);
  assert.match(copied, /omitted/i);
});

test('Recovery Copy rejects free text in status fields and supports an empty recovery report', async () => {
  const copied = await copyRecovery({ hostState: 'synthetic-runtime-secret', authState: 'synthetic-auth-secret', failures: {} });
  assert.doesNotMatch(copied, /synthetic-/);
  assert.match(copied, /engine: unknown/);
  assert.match(copied, /auth: unknown/);
  assert.match(copied, /sessions failed: 0/);
});

test('Jev Settings discloses customer costs, external request text and local deletion before a key is entered', () => {
  const html = renderToStaticMarkup(React.createElement(JevSettings));
  assert.match(html, /customer.*costs|TypeSafe.*costs/i);
  assert.match(html, /4,000/);
  assert.match(html, /800/);
  assert.match(html, /MuxBot/);
  assert.match(html, /structured facts/);
  assert.match(html, /does not revoke.*TypeSafe/i);
  assert.match(html, /High Performance remains a free local model/);
  assert.match(html, /Saving alone makes no service call/);
});

test('Help provides truthful contact status and local recovery guidance without inventing a submission endpoint', () => {
  const props = { t: en, diagnostics: 'synthetic status only', appVersion: 'test', onClose() {} };
  const bug = renderToStaticMarkup(React.createElement(HelpSurface, { ...props, view: 'bug' }));
  assert.match(bug, /no configured support or private security contact/i);
  assert.match(bug, /does not send/i);
  assert.doesNotMatch(bug, /mailto:|href="https?:/i);
  const docs = renderToStaticMarkup(React.createElement(HelpSurface, { ...props, view: 'docs' }));
  assert.match(docs, /no automatic cloud sync/i);
  assert.match(docs, /does not restore/i);
  assert.match(docs, /Stop/);
  assert.match(docs, /unavailable.*original/i);
});
