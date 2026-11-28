// Composer card under test (§10/§11): zone order, send/stop exclusivity,
// shelf chips with counts, recovery panels, and the unavailable-send reason.
// Paste classification itself is unit-tested in paste-intake.test.ts.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Composer, emptyPickerView, groupSkillRows } from './composer.js';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import { en } from './locales/en.js';

const noop = (): void => undefined;

const CHIP: AttachmentDescriptor = {
  id: 'chip-1',
  ownerId: 'c1',
  displayName: 'Pasted text 01.txt',
  byteCount: 12000,
  charCount: 9000,
  sha256: '0'.repeat(64),
  createdAt: 't',
};

function base(overrides: Record<string, unknown> = {}): any {
  return {
    t: en,
    draft: 'hello',
    sendReady: true,
    sendReason: null,
    running: false,
    sendKey: 'ctrl-enter',
    chips: [],
    staging: false,
    stagedNote: null,
    chipError: null,
    failedPaste: null,
    oversized: null,
    picker: {
      ...emptyPickerView(),
      connected: [{ id: 'muse', name: 'Meta Muse' }],
      catalogs: {
        ...emptyPickerView().catalogs,
        muse: {
          state: 'ready',
          models: [{ modelId: 'm1', label: 'M1', favorite: false }],
          error: null,
        },
      },
      current: { providerId: 'muse', modelId: 'm1', label: 'M1' },
    },
    pickerOpen: false,
    pickerProvider: null,
    pickerPendingId: null,
    pickerError: null,
    permOptions: [
      { id: 'ask', title: en.permAsk, hint: en.permAskHint },
      { id: 'scoped-auto', title: en.permAuto, hint: en.permAutoHint },
      { id: 'full', title: en.permFull, hint: en.permFullHint },
    ],
    permRequested: 'ask',
    permMenuOpen: false,
    permEnabled: true,
    permDisabledReason: null,
    skillOpen: false,
    activeSkillCount: 0,
    skillRows: [],
    skillQuery: '',
    skillsUnavailable: null,
    skillsEmptyNote: null,
    skillsEnabled: true,
    skillsDisabledReason: null,
    confirmFull: false,
    sendKeyHint: null,
    onDraft: noop,
    onSend: noop,
    onStop: noop,
    onPaste: noop,
    onChipRemove: noop,
    onStagedUndo: noop,
    onPasteInline: noop,
    onPasteRetry: noop,
    onFailedCopy: noop,
    onFailedDiscard: noop,
    onOversizedCopy: noop,
    onOversizedDiscard: noop,
    onPickerToggle: noop,
    onPickerOpenProvider: noop,
    onPickerSelect: noop,
    onPickerFavorite: noop,
    onPickerConnections: noop,
    onPickerRetry: noop,
    onPermToggle: noop,
    onPermChange: noop,
    onSkillToggle: noop,
    onSkillQuery: noop,
    onSkillSelect: noop,
    onSkillClose: noop,
    onManageSkills: noop,
    onConfirmFull: noop,
    onCancelFull: noop,
    onDismissSendKeyHint: noop,
    modelAnchorRef: { current: null },
    permAnchorRef: { current: null },
    skillAnchorRef: { current: null },
    ...overrides,
  };
}

const render = (overrides: Record<string, unknown> = {}): string =>
  renderToStaticMarkup(h(Composer, base(overrides)));

describe('composer card', () => {
  it('shows fixed OpenAI approval state independently of a prior Meta policy and opens an explanation', () => {
    const props = {
      permEnabled: false,
      permRequested: 'full',
      permInfo: { label: en.permCodexFixed, detail: en.permCodexManaged },
    };
    const closed = render(props);
    assert.ok(closed.includes(`aria-label="${en.permissions}: ${en.permCodexFixed}"`));
    assert.ok(!closed.includes(en.permFull), 'stale Meta policy never labels OpenAI');
    const trigger = closed.match(/<button[^>]*aria-label="Permissions: Ask on request"[^>]*>/)?.[0];
    assert.ok(trigger && !trigger.includes('disabled'), 'effective-policy explanation is actionable');
    const open = render({ ...props, permMenuOpen: true });
    assert.ok(open.includes('fixed by MuxCode'));
    assert.ok(open.includes('does not expose them'));
    assert.ok(!open.includes('role="menuitemradio"'), 'no invented selectable policies');
  });
  it('orders shelf, editor, toolbar; send arrow never flips', () => {
    const html = render();
    const shelf = html.indexOf('composer-shelf');
    assert.ok(html.includes('composer-card'), 'card present');
    assert.ok(html.indexOf('composer-input') > -1, 'editor present');
    assert.ok(html.includes('composer-toolbar'), 'toolbar present');
    assert.ok(shelf === -1 || shelf < html.indexOf('composer-input'), 'shelf above editor');
    assert.ok(html.includes('aria-label="Send"'), 'send arrow labeled');
    assert.ok(!html.includes('icon-flip'), 'send arrow has no RTL flip');
    assert.ok(html.includes('M1'), 'confirmed model label on the trigger');
    assert.ok(!html.includes(en.modelUnknown), 'unknown sentinel never offered');
  });

  it('shows Stop alone while running, Send alone while idle (V2 §21)', () => {
    const idle = render();
    assert.ok(idle.includes('aria-label="Send"'), 'idle shows send');
    assert.ok(!idle.includes('aria-label="Stop"'), 'idle shows no stop');
    assert.ok(!idle.includes(en.retry), 'no always-visible retry next to send');
    const running = render({ running: true, sendReady: false });
    assert.ok(running.includes('aria-label="Stop"'), 'running shows stop glyph');
    assert.ok(running.includes(`>${en.stop}<`), 'stop carries a visible text label, not color alone');
    assert.ok(!running.includes('aria-label="Send"'), 'running shows no send');
  });

  it('shows the one-time legacy send-key hint with a dismiss action (C06)', () => {
    const escaped = en.sendKeyLegacyHint.replace(/>/g, '&gt;');
    const idle = render();
    assert.ok(!idle.includes(escaped), 'no hint when unraised');
    const hinted = render({ sendKeyHint: en.sendKeyLegacyHint });
    assert.ok(hinted.includes(escaped), 'hint adjacent to the send action');
    assert.ok(hinted.includes(en.dismiss), 'dismiss offered');
    const running = render({ running: true, sendReady: false, sendKeyHint: en.sendKeyLegacyHint });
    assert.ok(!running.includes(escaped), 'hint hidden while running');
  });

  it('renders picker states without a fake catalog (MUX-04)', () => {
    const zero = render({ picker: emptyPickerView() });
    assert.ok(zero.includes(en.connectProvider), 'zero state names the action, not a model');
    assert.ok(!zero.includes(en.modelUnknown), 'no unknown option in zero state');
    const zeroOpen = render({ picker: emptyPickerView(), pickerOpen: true });
    assert.ok(zeroOpen.includes(en.connectProviderHint), 'zero menu explains compactly');
    assert.ok(zeroOpen.includes(en.openConnections), 'zero menu offers one Connections CTA');
    const choosing = render({
      picker: { ...emptyPickerView(), connected: [{ id: 'muse', name: 'Meta Muse' }] },
    });
    assert.ok(choosing.includes(en.modelChoose), 'connected-but-unselected is a choice, not a default');
    const rejected = render({ pickerError: `${en.modelRejected} busy` });
    assert.ok(rejected.includes(en.modelRejected), 'rejection shown inline with reason');
  });

  it('renders permission modes with real labels and the requested check (V2 §23)', () => {
    const html = render({ permMenuOpen: true });
    for (const label of [en.permAsk, en.permAuto, en.permFull]) {
      assert.ok(html.includes(label), `mode carries ${label}`);
    }
    assert.ok(html.includes(en.permAskHint), 'mode explanation present');
    assert.ok(html.includes('aria-checked="true"'), 'requested mode checked');
    assert.ok(!html.includes('administrator'), 'no invented privilege language');
  });

  it('renders the skills picker as a bounded popover with manage action (V2 §24)', () => {
    const html = render({
      skillOpen: true,
      skillRows: [{ id: 'plan', description: 'Draft a plan', source: 'bundled' }],
    });
    assert.ok(html.includes('pop-menu'), 'picker is a floating menu, not in-flow content');
    assert.ok(html.includes('Draft a plan'), 'readable skill name first');
    assert.ok(html.includes('/plan'), 'exact slash id in details');
    assert.ok(html.includes(en.manageSkills), 'manage action present');
    const empty = render({ skillOpen: true, skillRows: [], skillsUnavailable: 'offline' });
    assert.ok(empty.includes('offline'), 'unavailable reason shown, never false trust');
  });

  it('groups the slash menu by source with icons and keyboard hints (9A/K04)', () => {
    const html = render({
      skillOpen: true,
      skillRows: [
        { id: 'review', description: 'Review code', source: 'user' },
        { id: 'plan', description: 'Draft a plan', source: 'bundled' },
        { id: 'mystery', description: null },
      ],
    });
    const bundledAt = html.indexOf('bundled');
    const userAt = html.indexOf('>user<');
    assert.ok(bundledAt !== -1 && userAt !== -1 && bundledAt < userAt, 'known sources order first');
    assert.ok(html.includes(en.skillsOther), 'ungrouped rows land under Other');
    assert.ok(html.includes('<kbd class="pop-hint">/plan</kbd>'), 'invocation hint shown as text');
    assert.ok(html.includes('data-active="true"'), 'keyboard-active row marked');
  });

  it('groups skill rows by source with unknown sources last (pure)', () => {
    const groups = groupSkillRows([
      { id: 'b' },
      { id: 'a', source: 'user' },
      { id: 'c', source: 'built-in' },
      { id: 'd', source: 'zz-custom' },
    ]);
    assert.deepEqual(groups.map((g) => g.source), ['built-in', 'user', 'zz-custom', null]);
    assert.deepEqual(groups[0]?.rows.map((r) => r.id), ['c']);
    assert.deepEqual(groupSkillRows([]), []);
  });

  it('never renders instructional copy for an unavailable send', () => {
    // MUX-04 human repair: no persistent "Choose a project…" sentence
    // anywhere inside the composer — disabled state only, neutral
    // placeholder, project state shown elsewhere.
    const html = render({ sendReady: false, sendReason: en.chooseProjectToSend });
    assert.ok(!html.includes(en.chooseProjectToSend), 'no instructional sentence');
    assert.ok(html.includes(en.messagePlaceholder), 'neutral placeholder only');
    assert.ok(html.includes('disabled'), 'send disabled while reason stands');
  });

  it('renders staged chips with names, counts, and removal', () => {
    const html = render({ chips: [{ descriptor: CHIP, missing: false }] });
    assert.ok(html.includes('Pasted text 01.txt'), 'chip name shown');
    assert.ok(html.includes('9,000') || html.includes('9000'), 'chip char count shown');
    assert.ok(html.includes('aria-label="Remove attachment: Pasted text 01.txt"'), 'chip removal labeled');
    const missing = render({ chips: [{ descriptor: CHIP, missing: true }] });
    assert.ok(missing.includes('chip-missing'), 'missing chip reads as missing');
    assert.ok(missing.includes(en.chipMissing), 'missing state explained, content never implied');
  });

  it('exposes file attach and drop affordances', () => {
    const html = render();
    assert.ok(html.includes('aria-label="Attach files"'), 'attach button labeled');
  });

  it('renders image chips with dimensions, preview toggle, and failure reasons', () => {
    const img: AttachmentDescriptor = {
      ...CHIP, id: 'img-1', displayName: 'photo.png',
      kind: 'image', mediaType: 'image/png', width: 800, height: 600,
      status: 'ready', delivery: 'image-native',
    };
    const html = render({ chips: [{ descriptor: img, missing: false, previewOpen: false, preview: null }] });
    assert.ok(html.includes('800×600'), 'image dimensions shown');
    assert.ok(html.includes('aria-label="Preview image: photo.png"'), 'preview toggle labeled');
    const open = render({
      chips: [{
        descriptor: img, missing: false, previewOpen: true,
        preview: { dataUrl: 'data:image/png;base64,AAA', mediaType: 'image/png', width: 800, height: 600, truncated: false },
      }],
    });
    assert.ok(open.includes('<img'), 'open preview renders the image');
    const failed: AttachmentDescriptor = {
      ...img, id: 'img-2', status: 'failed', delivery: 'blocked',
      reason: '"fake.png" is not a readable image',
    };
    const bad = render({ chips: [{ descriptor: failed, missing: false, previewOpen: false, preview: null }] });
    assert.ok(bad.includes('chip-missing'), 'failed chip reads as blocked');
    assert.ok(bad.includes('not a readable image'), 'failure reason shown, never implied');
    assert.ok(!bad.includes('Preview image:'), 'failed chips offer no preview');
    const warned: AttachmentDescriptor = { ...CHIP, id: 'w-1', warning: '"tokens.txt" looks like a credential file' };
    const warn = render({ chips: [{ descriptor: warned, missing: false, previewOpen: false, preview: null }] });
    assert.ok(warn.includes('credential file'), 'credential caution visible on the chip');
  });

  it('renders staged notice with undo and both recovery panels', () => {
    const note = render({ stagedNote: { chars: 9000, bytes: 12000 } });
    assert.ok(note.includes(en.pasteStaged), 'staged notice present');
    assert.ok(note.includes(en.undo), 'staged undo adjacent');
    const failed = render({ failedPaste: { chars: 9000, bytes: 12000 } });
    for (const label of [en.pasteFailed, en.pasteInline, en.retryStage, en.copyText, en.discard]) {
      assert.ok(failed.includes(label), `recovery carries ${label}`);
    }
    const over = render({ oversized: { chars: 3000000, bytes: 3000000 } });
    for (const label of [en.oversizedTitle, en.pasteTooLarge, en.copyText, en.discard]) {
      assert.ok(over.includes(label), `oversized panel carries ${label}`);
    }
  });
});
