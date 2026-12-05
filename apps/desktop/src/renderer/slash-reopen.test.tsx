// Browser-only functional suite. Bundle as an IIFE named MuxSlashTest and run
// runSlashReopenTests() in an isolated Electron BrowserWindow (no app preload).
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Composer, emptyPickerView } from './composer.js';
import { en } from './locales/en.js';
import type { ProviderId, ProviderCommand } from '@muse-code-desktop/shared-contracts';

export async function runSlashReopenTests(): Promise<string[]> {
  const receipts: string[] = [], writes: string[] = [], selected: string[] = [];
  const noop = () => {};
  let changeProvider!: (id: ProviderId) => void, restoreDraft!: (draft: string) => void;
  const node = document.createElement('main');
  document.body.append(node);
  const outside = document.createElement('button');
  outside.textContent = 'outside'; document.body.append(outside);
  function Fixture() {
    const [draft, setDraft] = useState(''), [provider, setProvider] = useState<ProviderId>('muse');
    changeProvider = setProvider; restoreDraft = setDraft;
    const commands: ProviderCommand[] = ['model', 'skills', 'usage', 'status'].map(name => ({ commandId: name, providerId: provider, name, description: name, source: 'MUXCODE_UI_ALIAS', executionKind: 'LOCAL_UI', requiresArguments: false, availability: 'available', mayInvokeModel: false, scope: 'local', runtimeProvenance: 'fixture' }));
    const props: React.ComponentProps<typeof Composer> = {
      t: en, draft, sendReady: true, sendReason: null, running: false, sendKey: 'ctrl-enter', chips: [], staging: false, stagedNote: null, chipError: null, failedPaste: null, oversized: null,
      picker: emptyPickerView(), pickerOpen: false, pickerProvider: null, pickerPendingId: null, pickerError: null,
      permOptions: [{ id: 'ask', title: en.permAsk, hint: en.permAskHint }], permRequested: 'ask', permMenuOpen: false, permEnabled: true, permDisabledReason: null,
      skillOpen: false, activeSkillCount: 0, skillRows: [], skillQuery: '', skillsUnavailable: null, skillsEmptyNote: null, skillsEnabled: true, skillsDisabledReason: null, confirmFull: false, sendKeyHint: null,
      commands: { revision: 'fixture', context: { providerId: provider, connectionId: provider, runtimeId: provider, generation: 1, conversationId: 'conversation-' + provider, sessionId: 'session-' + provider, modelId: 'fixture' }, commands },
      onDraft: value => { writes.push(value); setDraft(value); }, onCommandSelect: c => { selected.push(c.name); setDraft(''); },
      onSend: noop, onStop: noop, onPaste: noop, onAttach: noop, onDropFiles: noop, onFolderDrop: noop, onChipPreview: noop, onChipRemove: noop, onStagedUndo: noop, onPasteInline: noop, onPasteRetry: noop, onFailedCopy: noop, onFailedDiscard: noop, onOversizedCopy: noop, onOversizedDiscard: noop,
      onPickerToggle: noop, onPickerOpenProvider: noop, onPickerSelect: noop, onPickerFavorite: noop, onPickerConnections: noop, onPickerRetry: noop, onPermToggle: noop, onPermChange: noop, onSkillToggle: noop, onSkillQuery: noop, onSkillSelect: noop, onSkillClose: noop, onManageSkills: noop, onConfirmFull: noop, onCancelFull: noop, onDismissSendKeyHint: noop,
      modelAnchorRef: { current: null }, permAnchorRef: { current: null }, skillAnchorRef: { current: null },
    };
    return <Composer {...props} />;
  }
  const root = createRoot(node);
  flushSync(() => root.render(<Fixture />));
  const area = node.querySelector('textarea')!;
  const tick = async (fn: () => void) => { flushSync(fn); await new Promise(resolve => setTimeout(resolve, 0)); };
  const check = (truth: boolean, label: string) => { if (!truth) throw new Error(`${label}: ${JSON.stringify({ active: document.activeElement?.tagName, expanded: area.getAttribute('aria-expanded'), value: area.value, writes: writes.slice(-3), options: Array.from(document.querySelectorAll('[role="option"]')).map(e => e.textContent) })}`); };
  const opened = () => !!document.querySelector('.slash-palette');
  // Hidden test windows do not receive OS activation; drive React's DOM focus
  // event explicitly while retaining the real textarea and portal elements.
  const focus = () => { area.focus(); area.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); };
  const edit = async (value: string) => tick(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value); area.dispatchEvent(new Event('input', { bubbles: true })); });
  const key = async (value: string) => tick(() => { area.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })); });
  const dismiss = async () => tick(() => { outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); outside.focus(); });
  try {
    for (const provider of ['muse', 'codex', 'copilot', 'kimi', 'grok'] as const) {
      await tick(() => changeProvider(provider));
      for (let cycle = 0; cycle < 10; cycle++) {
        await tick(focus); await edit(''); await edit('/'); check(opened(), provider + ' initial open');
        await dismiss(); check(!opened(), provider + ' outside dismiss');
        const before = writes.length;
        await tick(focus); check(!opened(), provider + ' unchanged refocus must stay dismissed');
        check(writes.length === before && area.value === '/', 'dismiss/focus must not mutate draft');
        await edit(''); await edit('/'); check(opened(), provider + ' outside -> edit -> reopen');
        await key('Escape'); check(!opened(), provider + ' Escape closes');
        await edit('/u'); await edit('/'); check(opened(), provider + ' Escape -> edit -> reopen');
        await edit('/us');
        check(document.querySelectorAll('[role="option"]').length === 2 && document.querySelector('[role="option"]')!.textContent!.includes('/usage'), '/us substring filtering (usage/status)');
        await key('Enter'); check(selected.at(-1) === 'usage' && !opened(), 'keyboard selection closes');
        await edit('/'); check(opened(), 'reopen after selection');
        await key('ArrowDown'); check(area.getAttribute('aria-activedescendant') === 'composer-command-1', 'ArrowDown');
        await key('ArrowUp'); check(area.getAttribute('aria-activedescendant') === 'composer-command-0', 'ArrowUp');
        await tick(() => (document.querySelectorAll('[role="option"]')[2] as HTMLElement).click());
        check(selected.at(-1) === 'usage' && !opened(), 'mouse selection closes');
        await edit('/'); check(opened(), 'reopen after mouse selection');
        const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
        area.dispatchEvent(contextMenu); check(!contextMenu.defaultPrevented && area.value === '/', 'right-click/default editing unchanged');
        await key('Escape');
      }
      receipts.push(provider + ': 10 outside/Escape/selection cycles; filtering, arrows, mouse, refocus, context menu, draft callbacks PASS');
    }
    await tick(() => changeProvider('muse')); check(opened(), 'provider switch re-arms identical slash');
    await key('Escape'); await tick(() => restoreDraft('restored draft'));
    check(area.value === 'restored draft' && !opened(), 'external draft restore');
    await tick(() => restoreDraft('/')); check(opened(), 'external draft edit re-arms slash');
    receipts.push('provider switch and persisted draft hydration PASS');
    return receipts;
  } finally { flushSync(() => root.unmount()); node.remove(); outside.remove(); }
}
