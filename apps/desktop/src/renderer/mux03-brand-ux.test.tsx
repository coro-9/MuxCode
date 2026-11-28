// MUX-03 brand + UX polish: compact composer with two toolbar zones, the
// Blocks skills icon, and a flat sidebar hierarchy. Server markup proves
// structure against the real components; the real stylesheet proves the
// geometry and flatness declarations rule by rule (no vague substrings).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type {
  AppPreferences,
  AuthStatusReport,
  ConversationEntry,
  PreloadApi,
  ProjectEntry,
} from '@muse-code-desktop/shared-contracts';
import { Composer } from './composer.js';
import { Shell, ConvRow } from './shell.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

const noop = (): void => undefined;

const BLOCKS_PATH =
  'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5V7H9zM2.5 9H7v4.5H2.5zM9 9h4.5v4.5H9z';
const COMMAND_PATH =
  'M6 6V4.5A1.5 1.5 0 0 0 4.5 3h-.5v2M10 10v1.5a1.5 1.5 0 0 0 1.5 1.5H12v-2';

// ── Real stylesheet, parsed per rule ──

// Suite bundles run with the repository root as cwd (desktop-tests harness).
const css = readFileSync(
  'apps/desktop/src/renderer/styles.css',
  'utf8',
);

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [
    ...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g')),
  ];
  assert.ok(matches.length > 0, `stylesheet rule for ${selector}`);
  return matches
    .map((match) => (match[1] ?? '').replace(/\s+/g, ' ').trim())
    .join(' | ');
}

function declares(selector: string, declaration: string): void {
  assert.ok(
    rule(selector).includes(declaration),
    `${selector} declares ${declaration}`,
  );
}

// ── Composer fixture ──

function composer(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    h(Composer, {
      t: en,
      draft: '',
      sendReady: false,
      sendReason: en.chooseProjectToSend,
      running: false,
      sendKey: 'ctrl-enter',
      chips: [],
      staging: false,
      stagedNote: null,
      chipError: null,
      failedPaste: null,
      oversized: null,
      picker: {
        connected: [{ id: 'muse', name: 'Meta Muse' }],
        favorites: [],
        catalogs: {
          muse: {
            state: 'ready',
            models: [{ modelId: 'm1', label: 'M1', favorite: false }],
            error: null,
          },
          codex: { state: 'empty', models: [], error: null },
          copilot: { state: 'empty', models: [], error: null },
        },
        current: { providerId: 'muse', modelId: 'm1', label: 'M1' },
      },
      pickerOpen: false,
      pickerProvider: null,
      pickerPendingId: null,
      pickerError: null,
      permOptions: [
        { id: 'ask', title: en.permAsk, hint: en.permAskHint },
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
      onAttach: noop,
      onDropFiles: noop,
      onChipRemove: noop,
      onChipPreview: noop,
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
    } as never),
  );
}

// ── Sidebar fixture ──

const PREFS = {
  version: 3,
  introCompleted: true,
  theme: 'system',
  language: 'system',
  lastProjectId: null,
  sendKey: 'ctrl-enter',
  sendKeyExplicit: true,
  sendKeyLegacyReview: false,
  textSize: 'm',
  density: 'comfortable',
  reducedMotion: false,
  pasteThreshold: 8000,
  attachmentRetentionDays: 30,
  lastConversationId: null,
  startupDestination: 'last-conversation',
  launchAtLogin: false,
  restoreWindowLayout: true,
  closeToTray: false,
  notifications: { approval: true, completed: true, failure: true },
  notifySuppressWhenFocused: false,
  notifySound: false,
  notifyPrivate: true,
  antiSuspend: 'off',
  timeFormat: 'system',
  windowCloseBehavior: 'ask',
} as unknown as AppPreferences;

const AUTH: AuthStatusReport = {
  state: 'unauthenticated',
  detail: '',
  lastProven: false,
};

function project(id: string, label: string): ProjectEntry {
  return {
    id,
    label,
    windowsPath: `D:\\${label}`,
    pinned: false,
    iconId: 'folder',
    colorToken: 'neutral',
    archivedAt: null,
    createdAt: 't',
    lastOpenedAt: 't',
  };
}

function conv(
  id: string,
  projectId: string,
  title: string,
): ConversationEntry {
  return {
    id,
    projectId,
    title,
    createdAt: 't',
    updatedAt: 't',
    pinned: false,
    archived: false,
    messages: [],
    attachments: [],
  };
}

const stubApi = (): PreloadApi => ({}) as unknown as PreloadApi;

function shellHtml(dir: 'ltr' | 'rtl' = 'ltr'): string {
  return renderToStaticMarkup(
    h(Shell, {
      api: stubApi,
      t: dir === 'rtl' ? ar : en,
      dir,
      prefs: PREFS,
      savePrefs: async () => undefined,
      initialSnap: {
        projects: [project('p1', 'Atlas'), project('p2', 'Studio')],
        conversations: [
          conv('c1', 'p1', 'Topic one'),
          conv('c2', 'p1', 'Topic two'),
          conv('c3', 'p2', 'Topic three'),
        ],
        drafts: {},
      },
      initialProjectId: 'p1',
      runtime: null,
      refreshStatus: async () => undefined,
      auth: AUTH,
      appVersion: '0.1.0',
      onSignOut: async () => undefined,
      onBounceToSignin: noop,
    }),
  );
}

describe('MUX-03 compact composer', () => {
  it('starts at a comfortable two-line input with restrained chrome', () => {
    const html = composer();
    assert.ok(html.includes('rows="1"'), 'single-line editor');
    // MUX-04 human acceptance (H3): two comfortable text lines (2×23px).
    declares('.composer-card textarea', 'min-height: 46px');
    declares('.composer-card', 'gap: var(--space-1)');
    declares(
      '.composer-card',
      'padding: var(--space-2) var(--space-2) var(--space-1)',
    );
  });

  it('splits the toolbar into local and execution zones in order', () => {
    const html = composer();
    const local = html.indexOf('composer-actions-local');
    const exec = html.indexOf('composer-actions-exec');
    assert.ok(local !== -1 && exec !== -1, 'both zones present');
    assert.ok(local < exec, 'local actions lead, execution trails');
    const localZone = html.slice(local, exec);
    assert.ok(localZone.includes('aria-label="Attach files"'), 'attach is local');
    assert.ok(
      localZone.includes('data-trigger-key="skill-trigger"'),
      'skills is local',
    );
    assert.ok(localZone.includes('perm-trigger'), 'approval mode is local');
    // MUX-05 supersedes the prior placement: model immediately precedes Send.
    assert.ok(
      !localZone.includes('data-trigger-key="model-trigger"'),
      'no duplicate model in the local group',
    );
    const execZone = html.slice(exec);
    assert.ok(
      execZone.includes('data-trigger-key="model-trigger"'),
      'model belongs beside Send',
    );
    assert.ok(execZone.includes('aria-label="Send"'), 'send stays trailing');
    declares('.composer-toolbar', 'gap: 6px');
    declares('.composer-toolbar', 'flex-wrap: wrap');
    declares('.composer-actions-exec', 'margin-inline-start: auto');
  });

  it('keeps exactly one skills control and one model control', () => {
    const html = composer();
    assert.equal(
      html.split('data-trigger-key="skill-trigger"').length - 1,
      1,
      'one skills trigger',
    );
    assert.equal(
      html.split('data-trigger-key="model-trigger"').length - 1,
      1,
      'one model trigger',
    );
  });

  it('preserves Send/Stop exclusivity', () => {
    const idle = composer();
    assert.ok(idle.includes('aria-label="Send"'), 'idle sends');
    assert.ok(!idle.includes('aria-label="Stop"'), 'idle never stops');
    const running = composer({ running: true, sendReady: false });
    assert.ok(running.includes('aria-label="Stop"'), 'running stops');
    assert.ok(!running.includes('aria-label="Send"'), 'running never sends');
  });
});

describe('MUX-03 skills icon semantics', () => {
  it('uses the Blocks icon with the Skills label, not the command glyph', () => {
    const html = composer();
    assert.ok(html.includes(BLOCKS_PATH), 'blocks icon rendered');
    assert.ok(!html.includes(COMMAND_PATH), 'no command glyph in composer');
    assert.ok(html.includes(`>${en.skills}<`), 'Skills label retained');
  });

  it('keeps the Arabic label understandable', () => {
    assert.equal(typeof ar.skills, 'string');
    assert.ok(ar.skills.length > 0, 'localized skills name present');
  });
});

describe('MUX-03 flat sidebar hierarchy', () => {
  it('renders project groups with no card container', () => {
    const html = shellHtml();
    assert.ok(html.includes('class="proj-group"'), 'flat group owner');
    assert.ok(html.includes('proj-row'), 'project row present');
    assert.ok(!html.includes('proj-card'), 'no project card class');
    assert.ok(!html.includes('project-card'), 'no renamed card class');
    assert.ok(!html.includes('group-card'), 'no group card class');
    declares('.proj-group', 'border: 0');
    declares('.proj-group', 'box-shadow: none');
    declares('.proj-group', 'background: transparent');
    declares('.proj-row', 'border: 0');
    declares('.proj-row', 'box-shadow: none');
  });

  it('renders child chats flat with logical indentation and group spacing', () => {
    const html = shellHtml();
    assert.ok(html.includes('conv-list'), 'chat list present');
    assert.ok(html.includes('conv-row'), 'chat row present');
    assert.ok(!html.includes('conv-card'), 'no chat card class');
    declares('.conv-list', 'padding-inline-start: 18px');
    declares('.conv-list', 'border: 0');
    declares('.conv-row', 'border: 0');
    declares('.conv-row', 'box-shadow: none');
    declares('.proj-groups', 'gap: var(--space-2)');
  });

  it('keeps selected, hover, and focus-visible row states perceivable', () => {
    const html = shellHtml();
    assert.ok(html.includes('proj-row active'), 'selected project marked');
    // MUX-04 human repair: selection is text/icon emphasis only — it must
    // never recreate a rounded-rectangle card background.
    declares('.proj-row.active', 'background: transparent');
    declares('.proj-row', 'border-radius: 0');
    declares('.conv-row', 'border-radius: 0');
    declares('.conv-list li.active', 'background: transparent');
    declares('.proj-row:hover', 'background: var(--hover)');
    declares('.conv-row:hover', 'background: var(--hover)');
    declares('.proj-row:focus-visible', 'outline: 2px solid var(--focus)');
    declares('.conv-row:focus-visible', 'outline: 2px solid var(--focus)');
  });

  it('keeps project New Chat and overflow actions', () => {
    const html = shellHtml();
    // Sidebar ownership patch (accepted): each project row carries its own
    // inline new-chat plus bound to that exact project; Add Project lives in
    // the Projects section overflow, and add-project-trigger belongs to the
    // Add Project dialog only (absent from the static rail render).
    assert.ok(
      html.includes(`aria-label="${en.newChat}: Atlas"`),
      'per-project inline new-chat plus bound to the owner',
    );
    assert.ok(
      html.includes('data-trigger-key="projects-menu"'),
      'Projects section overflow holds Add Project',
    );
    assert.ok(
      !html.includes('data-trigger-key="add-project-trigger"'),
      'no standalone Add Project control in the rail',
    );
    assert.ok(
      html.includes('data-trigger-key="projmenu-p1"'),
      'project overflow menu trigger (canonical New chat action)',
    );
  });

  it('renders a real conversation row flat with its menu', () => {
    const html = renderToStaticMarkup(
      h(ConvRow, {
        t: en,
        conv: conv('c1', 'p1', 'Topic one'),
        active: true,
        running: false,
        selectMode: false,
        checked: false,
        rowAnchors: {
          current: {} as Record<string, HTMLElement | null>,
        },
        rowMenuOpen: false,
        onToggleCheck: noop,
        onOpen: noop,
        onToggleMenu: noop,
        onCloseMenu: noop,
        onRename: noop,
        onToggleFlag: noop,
        onExport: noop,
        onDelete: noop,
      }),
    );
    assert.ok(html.includes('class="conv-row"'), 'flat chat button');
    assert.ok(html.includes('Topic one'), 'chat title shown');
    assert.ok(
      html.includes('data-trigger-key="convmenu-c1"'),
      'chat overflow trigger',
    );
  });

  it('renders RTL without structural changes', () => {
    const html = shellHtml('rtl');
    assert.ok(html.includes('class="proj-group"'), 'flat groups in RTL');
    assert.ok(html.includes('conv-list'), 'chat hierarchy in RTL');
  });
});
