import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import * as React from 'react';
import { ProviderConnectionActions } from './provider-connection-actions.js';
import { copyUserText } from './user-clipboard.js';
import { en } from './locales/en.js';

const sourceRoot = process.env.MUXCODE_CLIPBOARD_SOURCE_ROOT ?? resolve('apps/desktop/src/renderer');
const payload = 'Synthetic coding output\nconst value = 42;\n';

function sourceNode(file: string, matches: (node: ts.Node) => boolean): string {
  const source = ts.createSourceFile(file, readFileSync(resolve(sourceRoot, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: ts.Node[] = [];
  const walk = (node: ts.Node) => { if (matches(node)) found.push(node); ts.forEachChild(node, walk); };
  walk(source);
  assert.equal(found.length, 1, 'select one actual current-source callback');
  return found[0].getText(source);
}

function shellCallbacks(scope: Record<string, unknown>) {
  const names = ['copyString', 'copyText', 'exportConversation'];
  const source = names.map(name => sourceNode('shell.tsx', n => ts.isFunctionDeclaration(n) && n.name?.text === name)).join('\n');
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), code + '\nreturn {copyString,copyText,exportConversation};')(...Object.values(scope));
}

function previewCallback(scope: Record<string, unknown>): () => void {
  const source = sourceNode('muxboost/diagnostics.tsx', n => ts.isJsxAttribute(n) && n.name.getText() === 'onClick' && /(?:clipboard\.writeText|copyUserText)\(preview\)/.test(n.getText()));
  const expression = source.slice(source.indexOf('{') + 1, -1);
  const code = ts.transpileModule('const callback = ' + expression, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), code + '\nreturn callback;')(...Object.values(scope));
}

function elements(tree: unknown): React.ReactElement[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!React.isValidElement(tree)) return [];
  return [tree, ...elements((tree.props as any).children)];
}

async function exercise(options: { asyncAllowed?: boolean; focused?: boolean; active?: boolean; activationMissing?: boolean; command?: 'false' | 'throw'; loseActivation?: boolean; loseFocus?: boolean; clipboardMissing?: boolean; selectThrows?: boolean; noSelection?: boolean; noFocusedElement?: boolean } = {}, run: (scope: Record<string, any>) => Promise<void> = async s => { await s.copyUserText(payload); }) {
  const saved = ['navigator', 'document', 'window'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  let copied: string | null = null, selected = '', commands = 0, removed = 0, restoredFocus = 0, restoredRanges = 0, restoredInput = 0, asyncCalls = 0, completed = 0;
  const notices: string[] = [], copiedIds: string[] = [], exportNotes: boolean[] = [], catalogStates: string[] = [];
  const activation = { isActive: options.active !== false };
  let hasFocus = options.focused !== false;
  const field = { value: '', readOnly: false, style: { cssText: '' }, dir: '', setAttribute() {}, select() { if (options.selectThrows) throw Error('Synthetic selection failure'); selected = this.value; }, remove() { removed++; } };
  const ranges = [0, 1].map(id => ({ id, cloneRange() { return this; } }));
  const selection = { rangeCount: ranges.length, getRangeAt(i: number) { return ranges[i]; }, removeAllRanges() {}, addRange(r: unknown) { assert.ok(ranges.includes(r as any)); restoredRanges++; } };
  const focused = { selectionStart: 2, selectionEnd: 4, selectionDirection: 'backward', focus() { restoredFocus++; }, setSelectionRange(start: number, end: number, direction: string) { assert.deepEqual([start, end, direction], [2, 4, 'backward']); restoredInput++; } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userActivation: options.activationMissing ? undefined : activation, clipboard: options.clipboardMissing ? undefined : { async writeText(text: string) { asyncCalls++; if (options.loseActivation) activation.isActive = false; if (options.loseFocus) hasFocus = false; if (!options.asyncAllowed) throw Error('Synthetic async permission denial'); copied = text; } } } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { hasFocus: () => hasFocus, activeElement: options.noFocusedElement ? null : focused, body: { append() {} }, createElement: () => field, execCommand(command: string) { assert.equal(command, 'copy'); commands++; if (options.command === 'throw') throw Error('Synthetic document copy failure'); if (options.command === 'false') return false; copied = selected; return true; } } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { getSelection: () => options.noSelection ? null : selection } });
  const scope = { copyUserText, t: en, setNotice: (v: string) => notices.push(v), setCopiedId: (v: string) => copiedIds.push(v), setExportNote: (v: boolean) => exportNotes.push(v), setTimeout() {}, transcriptMarkdown: () => payload, transcriptText: () => payload, preview: payload, action: async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { notices.push((e as Error).message); } }, setCatalogCopy: (v: string) => catalogStates.push(v), done: () => { completed++; } };
  try { await run(scope); await new Promise<void>(done => setImmediate(done)); return { copied, commands, removed, restoredFocus, restoredRanges, restoredInput, asyncCalls, completed, notices, copiedIds, exportNotes, catalogStates }; }
  finally { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } }
}

test('source callback: conversation copy and export survive denied async permission', async () => {
  const result = await exercise({}, async scope => { await shellCallbacks(scope).copyText(payload, 'synthetic-turn'); await shellCallbacks(scope).exportConversation('md'); });
  assert.equal(result.copied, payload); assert.deepEqual(result.copiedIds, ['synthetic-turn', 'export']); assert.deepEqual(result.exportNotes, [true]);
});

test('source callback: failed-paste recovery copies exact buffer before completing', async () => {
  const result = await exercise({}, async scope => { await shellCallbacks(scope).copyString(payload, scope.done); });
  assert.equal(result.copied, payload); assert.equal(result.completed, 1);
});

test('source callback: provider catalog copy catches denial and copies exact JSON', async () => {
  let expected = '';
  const result = await exercise({}, async scope => {
    const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
    const previous = internals.ReactCurrentDispatcher.current;
    internals.ReactCurrentDispatcher.current = { useState: (value: unknown) => [value, scope.setCatalogCopy] };
    const catalog = { source: 'Synthetic catalog', rows: [], normalizedModelIds: ['synthetic-model'] };
    expected = JSON.stringify(catalog, null, 2);
    try { const tree = ProviderConnectionActions({ id: 'codex', c: { state: 'connected', authentication: 'signed-in', catalogDiagnostics: catalog } as any, busy: false, rtl: false, act: async () => { throw Error('No provider action permitted'); } }); const button = elements(tree).find(e => e.type === 'button' && (e.props as any).children === 'Copy catalog diagnostics'); assert.ok(button); (button.props as any).onClick(); await new Promise<void>(done => setImmediate(done)); }
    finally { internals.ReactCurrentDispatcher.current = previous; }
  });
  assert.equal(result.copied, expected); assert.deepEqual(result.catalogStates, ['copied']);
});

test('source callback: local-assist preview copies unchanged context', async () => {
  const result = await exercise({}, async scope => { previewCallback(scope)(); });
  assert.equal(result.copied, payload); assert.deepEqual(result.notices, []);
});

test('failed copy retains recovery buffer and never announces exported content', async () => {
  const result = await exercise({ command: 'false' }, async scope => { await shellCallbacks(scope).copyString(payload, scope.done); await shellCallbacks(scope).exportConversation('txt'); });
  assert.equal(result.copied, null); assert.equal(result.completed, 0); assert.deepEqual(result.exportNotes, []); assert.deepEqual(result.copiedIds, []); assert.equal(result.notices.length, 2);
});

test('fallback restores focus, document ranges and text-control selection; removes temporary field', async () => {
  const result = await exercise(); assert.equal(result.copied, payload); assert.equal(result.commands, 1); assert.equal(result.removed, 1); assert.equal(result.restoredFocus, 1); assert.equal(result.restoredRanges, 2); assert.equal(result.restoredInput, 1);
});

test('async success does not create a fallback copy', async () => {
  const result = await exercise({ asyncAllowed: true }); assert.equal(result.copied, payload); assert.equal(result.commands, 0); assert.equal(result.removed, 0);
});

test('explicit active focus is required; expired activation cannot reach fallback', async () => {
  for (const options of [{ focused: false }, { active: false }, { activationMissing: true }, { loseActivation: true }]) { const result = await exercise(options, async scope => { await assert.rejects(scope.copyUserText(payload), /Clipboard unavailable/); }); assert.equal(result.copied, null); assert.equal(result.commands, 0); assert.equal(result.removed, 0); }
});

test('false or throwing document copy reports failure and restores state', async () => {
  for (const command of ['false', 'throw'] as const) { const result = await exercise({ command }, async scope => { await assert.rejects(scope.copyUserText(payload)); }); assert.equal(result.copied, null); assert.equal(result.removed, 1); assert.equal(result.restoredFocus, 1); assert.equal(result.restoredRanges, 2); assert.equal(result.restoredInput, 1); }
});

test('focus lost during async denial prevents fallback and success indicators', async () => {
  const result = await exercise({ loseFocus: true }, async scope => { await shellCallbacks(scope).copyString(payload, scope.done); });
  assert.equal(result.asyncCalls, 1); assert.equal(result.commands, 0); assert.equal(result.removed, 0);
  assert.equal(result.copied, null); assert.equal(result.completed, 0); assert.deepEqual(result.notices, [en.clipboardUnavailable]);
});

test('inactive, unknown activation or unfocused calls never reach even an allowed async clipboard', async () => {
  for (const options of [{ focused: false }, { active: false }, { activationMissing: true }]) {
    const result = await exercise({ ...options, asyncAllowed: true }, async scope => { await assert.rejects(scope.copyUserText(payload), /Clipboard unavailable/); });
    assert.equal(result.asyncCalls, 0); assert.equal(result.commands, 0); assert.equal(result.copied, null);
  }
});

test('missing async API uses the focused fallback without requiring a permission grant', async () => {
  const result = await exercise({ clipboardMissing: true });
  assert.equal(result.asyncCalls, 0); assert.equal(result.commands, 1); assert.equal(result.copied, payload); assert.equal(result.removed, 1);
});

test('selection failure cleans up without copying and restores the previous selection', async () => {
  const result = await exercise({ selectThrows: true }, async scope => { await assert.rejects(scope.copyUserText(payload), /Synthetic selection failure/); });
  assert.equal(result.commands, 0); assert.equal(result.copied, null); assert.equal(result.removed, 1);
  assert.equal(result.restoredFocus, 1); assert.equal(result.restoredRanges, 2); assert.equal(result.restoredInput, 1);
});

test('fallback works with no previous focused control or document selection', async () => {
  const result = await exercise({ noSelection: true, noFocusedElement: true });
  assert.equal(result.copied, payload); assert.equal(result.removed, 1);
  assert.equal(result.restoredFocus, 0); assert.equal(result.restoredRanges, 0); assert.equal(result.restoredInput, 0);
});

test('user-selected text preserves empty content, Unicode, whitespace and code exactly', async () => {
  for (const text of ['', '  const label = "\u00e9\u{1f642}";\r\n\t<synthetic>&\n']) {
    const result = await exercise({}, async scope => { await scope.copyUserText(text); });
    assert.equal(result.copied, text); assert.equal(result.commands, 1);
  }
});

test('async success after activation expires is not copied again by the fallback', async () => {
  const result = await exercise({ asyncAllowed: true, loseActivation: true, loseFocus: true });
  assert.equal(result.copied, payload); assert.equal(result.asyncCalls, 1); assert.equal(result.commands, 0); assert.equal(result.removed, 0);
});

test('local preview reports both-method denial without a success or hidden copy', async () => {
  const result = await exercise({ command: 'false' }, async scope => { previewCallback(scope)(); });
  assert.equal(result.copied, null); assert.equal(result.removed, 1); assert.deepEqual(result.notices, ['Clipboard unavailable']);
});
