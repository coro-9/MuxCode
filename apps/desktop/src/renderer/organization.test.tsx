// Project organization under test (V2 §14/§16): grouped sidebar order and
// limits, icon-led rows, dialog-based search, menu/dialog inventories,
// identity glyphs, and the archive entry. Server markup proves structure;
// bridge flows run against main.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  AppPreferences,
  AuthStatusReport,
  ConversationEntry,
  PreloadApi,
  ProjectEntry,
} from '@muse-code-desktop/shared-contracts';
import {
  Shell,
  ConvRow,
  ProjectMenu,
  SearchDialog,
  moveSearchActive,
  MessageArticle,
  RunSection,
  splitArticleFences,
  parseArticleFence,
  truncateArticleText,
  toChatMessages,
} from './shell.js';
import {
  AddProjectDialog,
  ConfirmDialog,
  PathFailureActions,
  ProjectGlyph,
  RecoveryPanel,
  RenameDialog,
  UndoToast,
} from './panels.js';
import { PROJECT_PICKER_ICONS, PROJECT_SWATCHES } from './project-identity.js';
import { en } from './locales/en.js';

const noop = (): void => undefined;
const stubApi = (): PreloadApi => ({}) as unknown as PreloadApi;

const PREFS: AppPreferences = {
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
  defaultPermission: 'ask',
  uiScale: 1,
  contrastScrollbars: false,
  chatWidth: 'comfortable',
};

const AUTH: AuthStatusReport = {
  state: 'unauthenticated',
  detail: '',
  lastProven: false,
};

function project(
  id: string,
  label: string,
  overrides: Partial<ProjectEntry> = {},
): ProjectEntry {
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
    ...overrides,
  };
}

function conv(
  id: string,
  projectId: string,
  title: string,
  overrides: Partial<ConversationEntry> = {},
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
    ...overrides,
  };
}

describe('grouped sidebar', () => {
  const p1 = project('p1', 'Atlas', {
    pinned: true,
    iconId: 'terminal',
    colorToken: 'teal',
  });
  const p2 = project('p2', 'Studio');
  const convs = Array.from({ length: 7 }, (_, i) =>
    conv(`c${i}`, 'p2', `Topic ${i}`),
  );
  const shell = h(Shell, {
    api: stubApi,
    t: en,
    dir: 'ltr',
    prefs: PREFS,
    savePrefs: async () => undefined,
    initialSnap: { projects: [p2, p1], conversations: convs, drafts: {} },
    initialProjectId: 'p2',
    runtime: null,
    refreshStatus: async () => undefined,
    auth: AUTH,
    appVersion: '0.1.0',
    onSignOut: async () => undefined,
    onBounceToSignin: noop,
  });

  it('lists pinned projects first regardless of snapshot order', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      html.indexOf('Atlas') < html.indexOf('Studio'),
      'pinned Atlas before Studio',
    );
  });

  it('renders identity glyphs with accent cues', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(html.includes('project-glyph'), 'glyph markup present');
    // beta.12.8 TH-04: token cues now carry an explicit fallback inside
    // var(), so assert the token reference rather than the literal `)` tail.
    assert.ok(html.includes('var(--project-teal'), 'teal cue applied');
  });

  it('limits expanded conversations to four rows with Show more (beta.13.12 §06)', () => {
    const html = renderToStaticMarkup(shell);
    const rows = html.match(/conv-title/g) ?? [];
    assert.equal(rows.length, 4);
    // 7 project conversations → 4 visible, the rest behind the control.
    // beta.13.13 (IR-02): the control label is exactly "Show more" — no
    // remaining-count number anywhere in the markup.
    assert.ok(html.includes('disclosure-toggle'), 'disclosure control present');
    assert.ok(html.includes(en.showMore), 'show-more label present');
    assert.ok(!html.includes(`${en.showMore} (`), 'no count in the control');
  });

  it('keeps archived items behind the header Archive control (4A)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      html.includes('data-trigger-key="archive-trigger"'),
      'archive icon trigger present',
    );
    assert.ok(
      html.indexOf('archive-trigger') < html.indexOf('search-trigger'),
      'archive before search in reading order',
    );
    assert.ok(!html.includes('archive-badge'), 'no badge for a zero count');
    assert.ok(!html.includes('archive-view'), 'archive collapsed by default');
    assert.ok(!html.includes('archive-entry'), 'no permanent Archive (0) row');
  });

  it('badges the header Archive only for a nonzero count', () => {
    const archivedShell = h(Shell, {
      api: stubApi,
      t: en,
      dir: 'ltr',
      prefs: PREFS,
      savePrefs: async () => undefined,
      initialSnap: {
        projects: [
          project('p1', 'Atlas'),
          project('p9', 'Old', { archivedAt: 't' }),
        ],
        conversations: [conv('c9', 'p9', 'Gone', { archived: true })],
        drafts: {},
      },
      initialProjectId: 'p1',
      runtime: null,
      refreshStatus: async () => undefined,
      auth: AUTH,
      appVersion: '0.1.0',
      onSignOut: async () => undefined,
      onBounceToSignin: noop,
    });
    const html = renderToStaticMarkup(archivedShell);
    assert.ok(
      html.includes('archive-badge'),
      'badge shown for a useful nonzero count',
    );
    assert.ok(
      html.includes('aria-label="Archive (2)"'),
      'badge count exposed accessibly',
    );
  });

  it('offers search from one icon trigger, not a permanent field (V2 §16)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      html.includes('data-trigger-key="search-trigger"'),
      'search icon trigger present',
    );
    assert.ok(
      html.includes(en.searchProjects),
      'trigger labeled as project/conversation search',
    );
    assert.ok(
      !html.includes('search-dialog-input'),
      'no permanent search field in the sidebar',
    );
    assert.ok(
      !html.includes('search-hit'),
      'no inline search results in the sidebar',
    );
    assert.ok(
      !html.includes('class="search-dialog"'),
      'dialog closed by default',
    );
  });

  it('offers a New Chat plus on each project and no generic Add Project plus', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      !html.includes('class="nav-row"'),
      'no standalone top New Chat row',
    );
    assert.ok(html.includes(en.projects), 'projects section headed');
    assert.equal(
      html.match(/data-trigger-key="add-project-trigger"/g)?.length ?? 0,
      0,
      'no ambiguous Add Project plus in the lower Projects header',
    );
    // Each group exposes its exact-owner chat action directly and in its menu.
    assert.ok(
      html.includes(`aria-label="${en.newChat}: Atlas"`),
      'inline new-chat plus on the project row',
    );
    assert.ok(
      html.includes(`aria-label="${en.newChat}: Studio"`),
      'inline new-chat plus on the second row',
    );
    assert.ok(
      html.includes('projmenu-'),
      'each project row keeps its menu (New chat lives there)',
    );
  });

  it('reveals long names inside their clip without moving row buttons (7A)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(html.includes('reveal-clip'), 'name travels inside a fixed clip');
    assert.ok(
      html.includes('title="★ Atlas"'),
      'full pinned name available as a tooltip',
    );
    assert.ok(
      html.includes('title="Studio"'),
      'full name available as a tooltip',
    );
  });

  it('triggers account from the local profile, never auth diagnostics (M03)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      html.includes('data-trigger-key="profile-trigger"'),
      'profile trigger present',
    );
    assert.ok(
      html.includes('avatar-initials'),
      'local avatar owns the trigger',
    );
    assert.ok(
      html.includes(`>${en.accountFallback}<`),
      'fallback name before the profile loads',
    );
  });

  it('starts a project without duplicating its name and path (V2 §19)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(html.includes('empty-home'), 'deliberate starting prompt');
    assert.ok(
      html.includes(en.emptyConvHint),
      'starting hint, not a path dump',
    );
    assert.ok(!html.includes('C:\\'), 'no raw Windows path in the empty state');
    assert.ok(html.includes(en.newChat), 'new chat action present');
  });

  it('keeps the conversation header to one compact row (V2 §19)', () => {
    const html = renderToStaticMarkup(shell);
    assert.ok(
      !html.includes('session-meta'),
      'no second technical metadata line',
    );
    assert.ok(
      !html.includes('C:\\'),
      'paths stay in details/tooltips, not headers',
    );
  });
});

describe('row and menu inventories', () => {
  const anchors = { current: {} as Record<string, null> };

  it('carries every project action with remove as danger', () => {
    const html = renderToStaticMarkup(
      h(ProjectMenu, {
        t: en,
        project: { id: 'p1', label: 'Atlas', pinned: false },
        anchorEl: null,
        onClose: noop,
        onNewChat: noop,
        onRename: noop,
        onIdentity: noop,
        onTogglePin: noop,
        onArchive: noop,
        onRemove: noop,
      }),
    );
    for (const label of [
      en.newChat,
      en.rename,
      en.pin,
      en.archive,
      en.removeFromApp,
    ]) {
      assert.ok(html.includes(label), `project menu carries ${label}`);
    }
    assert.ok(html.includes('menu-item-danger'), 'remove reads as danger');
  });

  it('renders bulk checkbox, running state, and row menu trigger', () => {
    const html = renderToStaticMarkup(
      h(ConvRow, {
        t: en,
        conv: { id: 'c1', title: 'Deploy', pinned: true, archived: false },
        active: true,
        running: true,
        selectMode: true,
        checked: false,
        rowAnchors: anchors as never,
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
    assert.ok(html.includes('type="checkbox"'), 'bulk checkbox present');
    assert.ok(
      html.includes('run-dot'),
      'running state is a local observable, not a random dot',
    );
    assert.ok(
      html.includes('data-row-id="conv-c1"'),
      'stable row identity for focus restore',
    );
  });
});

describe('search dialog (V2 §16)', () => {
  const p1 = project('p1', 'Atlas');
  const dialog = (query: string): string =>
    renderToStaticMarkup(
      h(SearchDialog, {
        t: en,
        query,
        onQuery: noop,
        projectHits: query.trim() === '' ? [] : [p1],
        convHits:
          query.trim() === ''
            ? []
            : [{ id: 'c1', title: 'Deploy', archived: false, owner: 'Atlas' }],
        recentProjects: [p1],
        recentConvs: [
          { id: 'c9', title: 'Last week', archived: true, owner: 'Atlas' },
        ],
        onOpenProject: noop,
        onOpenConv: noop,
        onNewChat: noop,
        onAddProject: noop,
        onClose: noop,
        triggerKey: 'search-trigger',
      }),
    );

  it('renders a labeled combobox with grouped project/conversation results', () => {
    const html = dialog('at');
    assert.ok(html.includes('role="combobox"'), 'combobox semantics');
    assert.ok(html.includes('role="listbox"'), 'listbox semantics');
    assert.ok(html.includes(en.projects), 'project group labeled');
    assert.ok(html.includes(en.conversations), 'conversation group labeled');
    assert.ok(
      html.includes('search-opt-0') && html.includes('search-opt-1'),
      'stable option ids',
    );
    assert.ok(
      html.includes('title="Deploy"'),
      'full title available, not only truncated text',
    );
    assert.ok(html.includes('Atlas'), 'owner caption present');
  });

  it('shows recents with group labels on an empty query, never a session', () => {
    const html = dialog('');
    assert.ok(html.includes('Atlas'), 'recent project listed');
    assert.ok(html.includes('Last week'), 'recent conversation listed');
    assert.ok(
      !html.includes('role="status"') || html.includes(en.projects),
      'no fake progress',
    );
  });

  it('offers existing actions on no result, not a dead end', () => {
    const html = renderToStaticMarkup(
      h(SearchDialog, {
        t: en,
        query: 'zzz-no-match',
        onQuery: noop,
        projectHits: [],
        convHits: [],
        recentProjects: [],
        recentConvs: [],
        onOpenProject: noop,
        onOpenConv: noop,
        onNewChat: noop,
        onAddProject: noop,
        onClose: noop,
        triggerKey: 'search-trigger',
      }),
    );
    assert.ok(html.includes(en.noResults), 'no-result stated');
    assert.ok(html.includes(en.newChat), 'existing new-chat offered');
    assert.ok(html.includes(en.addProject), 'existing add-project offered');
  });

  it('maps list keys without creating sessions or touching drafts', () => {
    assert.equal(moveSearchActive(-1, 3, 'ArrowDown'), 0);
    assert.equal(moveSearchActive(2, 3, 'ArrowDown'), 0);
    assert.equal(moveSearchActive(-1, 3, 'ArrowUp'), 2);
    assert.equal(moveSearchActive(0, 3, 'ArrowUp'), 2);
    assert.equal(moveSearchActive(1, 3, 'Home'), 0);
    assert.equal(moveSearchActive(1, 3, 'End'), 2);
    assert.equal(moveSearchActive(0, 0, 'ArrowDown'), -1);
    assert.equal(moveSearchActive(1, 3, 'Enter'), 1);
  });
});

describe('message articles (V2 §19/§20)', () => {
  const article = (
    turn: {
      id: string;
      role: 'user' | 'assistant' | 'status';
      text: string;
      state: string;
    },
    copiedKey: string | null = null,
  ): string =>
    renderToStaticMarkup(
      h(MessageArticle, { t: en, turn, copiedKey, onCopy: noop }),
    );

  it('renders user text as a verbatim bubble, never a pre panel', () => {
    const html = article({
      id: 'm1',
      role: 'user',
      text: 'hello  there\nnewline',
      state: 'completed',
    });
    assert.ok(html.includes('user-bubble'), 'soft bubble surface');
    assert.ok(html.includes('class="chat-plain"') && html.includes('dir="ltr"'), 'English prose has isolated LTR block direction');
    assert.ok(html.includes('hello  there'), 'repeated spaces preserved');
    assert.ok(!html.includes('<pre'), 'no monospace panel');
    assert.ok(!html.includes('completed'), 'terminal state quieted');
  });

  it('renders assistant prose flat with contained code surfaces', () => {
    const html = article({
      id: 'm2',
      role: 'assistant',
      state: 'completed',
      text: 'Try this:\n```ts\nconst x: number = 1 < 2 ? 1 : 0;\n```\nDone.',
    });
    assert.ok(html.includes('msg-prose'), 'flat proportional prose');
    assert.ok(html.includes('msg-code'), 'contained code surface');
    assert.ok(html.includes('>ts<'), 'language label retained');
    assert.ok(
      html.includes('1 &lt; 2'),
      'code bytes exact, single-escaped for display',
    );
    assert.ok(!html.includes('&amp;lt;'), 'no double-escaped entities');
  });

  it('keeps Arabic shaping out of monospace and marks code LTR', () => {
    const html = article({
      id: 'm3',
      role: 'assistant',
      state: 'completed',
      text: 'مرحبا بالعالم\n```\nconsole.log("hi");\n```',
    });
    assert.ok(html.includes('dir="auto"'), 'prose bidi-isolated');
    assert.ok(html.includes('dir="ltr"'), 'code is an LTR island');
    assert.ok(html.includes('مرحبا بالعالم'), 'Arabic bytes verbatim');
  });

  it('shows live states but quiets sent/completed, with icon copy', () => {
    const failed = article({
      id: 'm4',
      role: 'assistant',
      text: 'x',
      state: 'failed',
    });
    assert.ok(failed.includes('failed'), 'failed state visible');
    assert.ok(failed.includes('msg-foot show'), 'attention footer shown');
    const quiet = article({
      id: 'm5',
      role: 'assistant',
      text: 'x',
      state: 'sent',
    });
    assert.ok(!quiet.includes('>sent<'), 'sent state quieted');
    assert.ok(
      quiet.includes('aria-label="Copy"'),
      'icon copy with accessible name',
    );
    const copied = article(
      { id: 'm5', role: 'assistant', text: 'x', state: 'sent' },
      'm5',
    );
    assert.ok(
      copied.includes('msg-foot show'),
      'copy confirmation keeps footer',
    );
  });

  it('splits fences byte-preservingly and never codes an open fence (span coalescing is not contracted)', () => {
    const text = 'a\n```js\nlet x = 1;\n```\nb ```unterminated';
    const parts = splitArticleFences(text);
    assert.equal(
      parts.map((p) => p.text).join(''),
      text,
      'concatenation equals input',
    );
    assert.deepEqual(
      parts.map((p) => p.code),
      [false, true, false, false],
    );
    assert.deepEqual(parseArticleFence('```js\nlet x = 1;\n```'), {
      lang: 'js',
      body: 'let x = 1;',
    });
    assert.deepEqual(parseArticleFence('```\nplain\n```'), {
      lang: 'code',
      body: 'plain',
    });
    const long = `x${'y'.repeat(200_005)}`;
    assert.ok(
      truncateArticleText(long).endsWith('…[truncated]'),
      'display cap with marker',
    );
    assert.equal(truncateArticleText('short'), 'short');
  });
});

describe('run sections (UX3 10A+B: W02/W06-W10)', () => {
  const seg = (
    entries: Array<{
      id: string;
      role: 'user' | 'assistant' | 'status';
      text: string;
      state: string;
      at?: string;
    }>,
    state: 'running' | 'completed' | 'stopped' | 'failed',
    durationMs: number | null,
  ) => ({
    userTurnId: 'u1',
    entries,
    state,
    startedAt: null,
    endedAt: null,
    durationMs,
  });
  const renderSection = (s: ReturnType<typeof seg>, open: boolean): string =>
    renderToStaticMarkup(
      h(RunSection, {
        t: en,
        segment: s,
        defaultOpen: open,
        renderEntry: (e) =>
          h(MessageArticle, { t: en, turn: e, copiedKey: null, onCopy: noop }),
      }),
    );

  it('shows one honest accepted status per active run before any tool activity', () => {
    const html = renderSection(
      seg(
        [
          { id: 'u1', role: 'user', text: 'Do it', state: 'sent' },
          { id: 's1', role: 'status', text: 'Thinking…', state: 'running' },
        ],
        'running',
        null,
      ),
      true,
    );
    assert.ok(html.includes('data-run-state="running"'), 'state exposed');
    assert.equal((html.match(/role="status"/g) ?? []).length, 1, 'one live status row');
    assert.ok(html.includes('data-live-phase="accepted"'), 'no tool activity means accepted, not invented work');
    assert.ok(html.includes(en.liveAccepted), 'the request-received status is visible');
    assert.ok(!html.includes('run-working'), 'no duplicate legacy Working row');
    assert.ok(!html.includes('aria-expanded'), 'no fabricated tool timeline for a thinking placeholder');
    assert.ok(!html.includes('msg-status'), 'one quiet status replaces duplicate placeholder');
  });

  it('labels terminal spans honestly and collapses only status noise', () => {
    const html = renderSection(
      seg(
        [
          { id: 'u1', role: 'user', text: 'Do it', state: 'sent' },
          { id: 's1', role: 'status', text: 'Thinking…', state: 'running' },
          {
            id: 'a1',
            role: 'assistant',
            text: 'Answer text',
            state: 'completed',
          },
        ],
        'completed',
        13_000,
      ),
      false,
    );
    // Recorded turn timing is allowed only inside the collapsed
    // "Timing details" disclosure — never a standalone work-duration row.
    const timing = /<details class="run-timing">[\s\S]*?<\/details>/.exec(html)?.[0] ?? '';
    assert.ok(timing.includes('Turn elapsed'), 'recorded timing stays inside the disclosure');
    assert.ok(!html.replace(timing, '').includes('13s'), 'a tool-free answer needs no standalone work duration');
    assert.ok(!html.includes(en.runCompleted), 'no Completed block clutter');
    assert.ok(html.includes('Answer text'), 'assistant answer stays visible');
    assert.ok(!html.includes('msg-status'), 'transient status collapses');
  });

  it('never hides failures behind a collapse (W08/W10)', () => {
    const html = renderSection(
      seg(
        [
          { id: 'u1', role: 'user', text: 'Do it', state: 'sent' },
          { id: 'a1', role: 'assistant', text: 'Answer text', state: 'failed' },
        ],
        'failed',
        null,
      ),
      false,
    );
    assert.ok(html.includes('failed'), 'actual failure state remains visible');
    assert.ok(html.includes('Answer text'), 'failed text stays visible');
  });

  it('marks streaming paragraphs with a presence caret (W09)', () => {
    const html = renderToStaticMarkup(
      h(MessageArticle, {
        t: en,
        turn: {
          id: 'a1',
          role: 'assistant',
          text: 'Answer text',
          state: 'streaming',
        },
        copiedKey: null,
        onCopy: noop,
      }),
    );
    assert.ok(
      html.includes('msg assistant streaming'),
      'streaming class present',
    );
  });
});

describe('stored transcript disclosure (Q01)', () => {
  it('marks storage truncation with the omitted count and keeps event times', () => {
    const at = '2026-01-01T00:00:00.000Z';
    const kept = toChatMessages([
      { id: 'u1', role: 'user', text: 'hi', state: 'sent', at },
      { id: 's1', role: 'status', text: 'thinking', state: 'running', at },
    ]);
    assert.equal(kept.length, 1, 'transient status not persisted');
    assert.equal(kept[0]?.at, at, 'event time persisted');
    const long = toChatMessages([
      {
        id: 'a1',
        role: 'assistant',
        text: 'x'.repeat(20_005),
        state: 'completed',
        at,
      },
    ]);
    assert.ok(
      (long[0]?.text.length ?? 0) > 20_000,
      'marker appended past the cap',
    );
    assert.ok(
      long[0]?.text.includes('truncated for storage'),
      'disclosure present',
    );
    assert.ok(
      long[0]?.text.includes('5 more characters'),
      'omitted count stated',
    );
  });
});

describe('organization dialogs', () => {
  it('previews label, path, icons, and swatches before save', () => {
    const html = renderToStaticMarkup(
      h(AddProjectDialog, {
        folderPath: 'D:\\Atlas',
        defaultLabel: 'Atlas',
        t: en,
        triggerKey: 'add-project-trigger',
        onSave: noop,
        onCancel: noop,
      }),
    );
    assert.ok(html.includes('D:\\Atlas'), 'folder path previewed');
    assert.ok(
      html.includes('value="Atlas"'),
      'default label from folder basename',
    );
    // beta.12.8 TH-04: counts come from the authoritative registries, not a
    // hard-coded total, so palette growth stays honest instead of stale.
    const icons = html.match(/class="choice-cell[\s"]/g) ?? [];
    assert.equal(
      icons.length,
      PROJECT_PICKER_ICONS.length + PROJECT_SWATCHES.length,
      'every registry entry renders a choice cell',
    );
    assert.ok(html.includes(en.save), 'explicit save, no silent record');
    assert.ok(
      html.includes('identity-preview'),
      'current-project preview shown',
    );
    assert.equal(
      (html.match(/role="radiogroup"/g) ?? []).length,
      2,
      'icon and color radio groups',
    );
    assert.equal(
      (html.match(/role="radio"/g) ?? []).length,
      PROJECT_PICKER_ICONS.length + PROJECT_SWATCHES.length,
      'every cell is a radio',
    );
    // Registry integrity: no duplicate ids or swatch values.
    assert.equal(
      new Set(PROJECT_PICKER_ICONS.map(([id]) => id)).size,
      PROJECT_PICKER_ICONS.length,
      'icon ids unique',
    );
    assert.equal(
      new Set(PROJECT_SWATCHES.map(([hex]) => hex)).size,
      PROJECT_SWATCHES.length,
      'swatch values unique',
    );
    assert.equal(
      (html.match(/aria-checked="true"/g) ?? []).length,
      2,
      'one checked cell per group',
    );
  });

  it('renames metadata only and confirms destructive scope honestly', () => {
    const rename = renderToStaticMarkup(
      h(RenameDialog, {
        title: en.rename,
        label: en.displayName,
        initial: 'Atlas',
        saveLabel: en.save,
        cancelLabel: en.cancel,
        triggerKey: 'x',
        onSave: noop,
        onCancel: noop,
      }),
    );
    assert.ok(rename.includes('value="Atlas"'), 'current label editable');
    const del = renderToStaticMarkup(
      h(ConfirmDialog, {
        title: en.deleteLocalTitle,
        body: en.deleteLocalBody,
        confirmLabel: en.deleteLocalAction,
        cancelLabel: en.cancel,
        danger: true,
        triggerKey: 'x',
        onConfirm: noop,
        onCancel: noop,
      }),
    );
    assert.ok(del.includes(en.deleteLocalBody), 'local-only scope stated');
    assert.ok(
      del.includes('btn-danger'),
      'destructive confirm reads as danger',
    );
    const toast = renderToStaticMarkup(
      h(UndoToast, {
        message: en.toastArchived,
        undoLabel: en.undo,
        onUndo: noop,
      }),
    );
    assert.ok(toast.includes('role="status"'), 'undo notice is a live region');
  });

  it('renders glyphs for every catalog id without raw SVG uploads', () => {
    for (const id of ['folder', 'terminal', 'chart', 'shield'] as const) {
      const html = renderToStaticMarkup(
        h(ProjectGlyph, { iconId: id, colorToken: 'blue' }),
      );
      assert.ok(html.includes('<svg'), `${id} renders a vetted glyph`);
      assert.ok(!html.includes('<script'), `${id} carries no markup injection`);
    }
  });
});

describe('activity inbox, focus, resume, recovery (§04)', () => {
  const home = (drafts: Record<string, string>): string =>
    renderToStaticMarkup(
      h(Shell, {
        api: stubApi,
        t: en,
        dir: 'ltr',
        prefs: PREFS,
        savePrefs: async () => undefined,
        initialSnap: {
          projects: [project('p1', 'Atlas')],
          conversations: [
            conv('c1', 'p1', 'First', { updatedAt: '2026-09-04' }),
            conv('c2', 'p1', 'Second', { updatedAt: '2026-09-05' }),
          ],
          drafts,
        },
        initialProjectId: null,
        runtime: null,
        refreshStatus: async () => undefined,
        auth: AUTH,
        appVersion: '0.1.0',
        onSignOut: async () => undefined,
        onBounceToSignin: noop,
      }),
    );

  it('keeps the sidebar quiet on a healthy home, no recovery alarm', () => {
    const html = home({});
    // beta.13.2 sidebar cleanup: Activity inbox and the sidebar Focus control
    // are gone — Focus now lives inside each conversation's header.
    assert.ok(
      !html.includes(`aria-label="${en.activity}"`),
      'no inbox entry in the sidebar',
    );
    assert.ok(
      !html.includes(`aria-label="${en.focusMode}"`),
      'no focus entry in the sidebar',
    );
    assert.ok(!html.includes('recovery-dot'), 'no recovery alarm when healthy');
    assert.ok(html.includes('class="shell"'), 'chat layout by default');
    assert.ok(!html.includes('shell focus'), 'focus class off by default');
  });

  it('shows the Focus control inside the open conversation header', () => {
    const html = renderToStaticMarkup(
      h(Shell, {
        api: stubApi,
        t: en,
        dir: 'ltr',
        prefs: PREFS,
        savePrefs: async () => undefined,
        initialSnap: {
          projects: [project('p1', 'Atlas')],
          conversations: [conv('c1', 'p1', 'First', { updatedAt: '2026-09-04' })],
          drafts: {},
        },
        initialProjectId: 'p1',
        initialConversationId: 'c1',
        runtime: null,
        refreshStatus: async () => undefined,
        auth: AUTH,
        appVersion: '0.1.0',
        onSignOut: async () => undefined,
        onBounceToSignin: noop,
      }),
    );
    const headAt = html.indexOf('conv-head');
    assert.ok(headAt !== -1, 'conversation header present');
    const head = html.slice(headAt, html.indexOf('</header>', headAt));
    assert.ok(
      head.includes(`aria-label="${en.focusMode}"`),
      'per-conversation Focus control',
    );
    assert.ok(head.includes('aria-pressed="false"'), 'focus off by default');
  });

  it('lists unfinished drafts on the resume strip, newest capped at three', () => {
    const html = home({ c1: 'half-written query' });
    const stripAt = html.indexOf('resume-strip');
    assert.ok(stripAt !== -1, 'resume strip present');
    // Scope to the strip: the sidebar lists every conversation regardless.
    const strip = html.slice(stripAt, html.indexOf('</ul>', stripAt));
    assert.ok(strip.includes(en.resumeTitle), 'resume strip titled');
    assert.ok(strip.includes('First'), 'drafted conversation listed');
    assert.ok(strip.includes(en.activityDraft), 'draft kind labeled');
    assert.ok(!strip.includes('Second'), 'undrafted conversation not listed');
    assert.ok(
      !home({}).includes('resume-strip'),
      'no strip without unfinished work',
    );
  });

  it('structures recovery around engine, sign-in, and sessions with actions', () => {
    const html = renderToStaticMarkup(
      h(RecoveryPanel, {
        api: stubApi,
        t: en,
        runtime: {
          checks: [],
          hostState: 'failed',
          auth: AUTH,
          appVersion: '0.1.0',
          diagnosticsCode: 'HOST_SPAWN_FAILED',
        },
        auth: AUTH,
        sessionFailures: { c1: { code: 'HOST_TURN_FAILED', message: 'boom' } },
        onOpenSettings: noop,
      }),
    );
    assert.ok(html.includes(en.recoveryRuntime), 'engine section present');
    assert.ok(html.includes(en.repair), 'repair action present');
    assert.ok(html.includes(en.recoveryAuth), 'sign-in section present');
    assert.ok(html.includes(en.signIn), 'sign-in action present');
    assert.ok(html.includes(en.recoverySessions), 'sessions section present');
    assert.ok(html.includes('HOST_TURN_FAILED'), 'session failure cited');
    assert.ok(
      html.includes(en.diagnosticsExport),
      'redacted copy action present',
    );
  });

  it('routes missing folders to locate/offline and present ones to retry', () => {
    const base = {
      api: stubApi,
      t: en,
      projectId: 'p1',
      onRetry: noop,
      onLocated: noop,
      onKeepOffline: noop,
    };
    const missing = renderToStaticMarkup(
      h(PathFailureActions, { ...base, initialVerdict: 'missing' }),
    );
    assert.ok(missing.includes(en.folderMissing), 'missing verdict stated');
    assert.ok(missing.includes(en.locateFolder), 'locate offered');
    assert.ok(missing.includes(en.keepOffline), 'keep-offline offered');
    assert.ok(missing.includes(en.retry), 'retry still offered');
    const present = renderToStaticMarkup(
      h(PathFailureActions, { ...base, initialVerdict: 'present' }),
    );
    assert.ok(present.includes(en.folderPresent), 'present verdict stated');
    assert.ok(!present.includes(en.locateFolder), 'no locate when present');
    assert.ok(
      !present.includes(en.keepOffline),
      'no keep-offline when present',
    );
  });

  it('stays quiet when every recovery section is healthy', () => {
    const html = renderToStaticMarkup(
      h(RecoveryPanel, {
        api: stubApi,
        t: en,
        runtime: {
          checks: [],
          hostState: 'ready',
          auth: AUTH,
          appVersion: '0.1.0',
        },
        auth: { ...AUTH, state: 'authenticated', lastProven: true },
        sessionFailures: {},
        onOpenSettings: noop,
      }),
    );
    assert.ok(!html.includes(en.repair), 'no repair button when ready');
    assert.ok(
      !html.includes(en.signIn),
      'no sign-in button when authenticated',
    );
    assert.ok(
      html.includes(en.activityEmpty),
      'healthy sessions say so quietly',
    );
  });
});
