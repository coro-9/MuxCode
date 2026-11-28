// Beta.12.4 targeted tests: chat view-state law, fixed rail nav order,
// canonical app menus, plugins gallery filtering, review history, and the
// read-only terminal feed — all without a DOM (server markup + pure fns).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { conversationViewState } from './chat-view-state.js';
import {
  APP_MENU_LAYOUT,
  menuItems,
  menuLabel,
  type CommandRegistry,
  type CommandId,
} from './app-menus.js';
import {
  PluginsGalleryView,
  filterPlugins,
  pluginIcon,
  type PluginViewState,
} from './plugins.js';
import {
  InspectWorkspace,
  loadInspectHistory,
  saveInspectHistory,
} from './inspect-workspace.js';
import { HelpSurface } from './help.js';
import { TerminalPanel, flattenWork } from './terminal-panel.js';
import { Shell } from './shell.js';
import { en } from './locales/en.js';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';
import type {
  AuthStatusReport,
  ConversationEntry,
  ProjectEntry,
} from '@muse-code-desktop/shared-contracts';
import type { AppPreferences } from '@muse-code-desktop/domain/preferences';

const noop = (): void => undefined;

// ── chat view state ──

describe('conversationViewState (transcript-first law)', () => {
  const base = {
    local: false,
    hasPersistedMessages: false,
    hasTurns: false,
    threadLoaded: false,
    sessionReady: false,
    busy: false,
    failed: false,
    offline: false,
  };
  it('non-local committed conv with persisted messages is ready immediately', () => {
    assert.equal(
      conversationViewState({ ...base, hasPersistedMessages: true }),
      'transcript-ready',
    );
  });
  it('provider resume failure never hides the transcript', () => {
    assert.equal(
      conversationViewState({
        ...base,
        hasPersistedMessages: true,
        failed: true,
      }),
      'session-recovery',
    );
  });
  it('session failure on an empty transcript still reports recovery', () => {
    assert.equal(
      conversationViewState({ ...base, failed: true }),
      'session-recovery',
    );
  });
  it('a busy open with transcript materialized reports connecting', () => {
    assert.equal(
      conversationViewState({
        ...base,
        hasTurns: true,
        busy: true,
      }),
      'session-connecting',
    );
  });
  it('local conv loading its thread reports loading-transcript', () => {
    assert.equal(
      conversationViewState({ ...base, local: true, busy: true }),
      'loading-transcript',
    );
  });
  it('local conv whose thread failed reports transcript-error', () => {
    assert.equal(
      conversationViewState({ ...base, local: true, failed: true }),
      'transcript-error',
    );
  });
  it('local conv with loaded thread is ready', () => {
    assert.equal(
      conversationViewState({ ...base, local: true, threadLoaded: true }),
      'transcript-ready',
    );
  });
  it('offline viewing never shows connecting', () => {
    assert.equal(
      conversationViewState({
        ...base,
        hasPersistedMessages: true,
        offline: true,
      }),
      'transcript-ready',
    );
  });
});

// ── shell fixture ──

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
  messages: ConversationEntry['messages'] = [],
): ConversationEntry {
  return {
    id,
    projectId,
    title,
    createdAt: 't',
    updatedAt: 't',
    pinned: false,
    archived: false,
    messages,
    attachments: [],
  };
}

const stubApi = (): PreloadApi => ({}) as unknown as PreloadApi;

function shellHtml(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    h(Shell, {
      api: stubApi,
      t: en,
      dir: 'ltr',
      prefs: PREFS,
      savePrefs: async () => undefined,
      initialSnap: {
        projects: [project('p1', 'Atlas'), project('p2', 'Studio')],
        conversations: [
          conv('c1', 'p1', 'Topic one', [
            { id: 'm1', role: 'user', text: 'hello', state: 'completed', at: 't' },
          ] as unknown as ConversationEntry['messages']),
          conv('c3', 'no-project', 'Loose chat', [
            { id: 'm2', role: 'user', text: 'hey', state: 'completed', at: 't' },
          ] as unknown as ConversationEntry['messages']),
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
      ...overrides,
    } as never),
  );
}

describe('fixed sidebar nav (beta.12.4)', () => {
  it('renders the five fixed rows in exact order before dynamic lists', () => {
    const html = shellHtml();
    const order = ['new-chat', 'projects', 'plugins', 'inspect', 'muxbot'].map((k) =>
      html.indexOf(`data-nav="${k}"`),
    );
    for (const i of order) assert.notEqual(i, -1, 'nav row present');
    assert.ok(order[0]! < order[1]!, 'New Chat first');
    assert.ok(order[1]! < order[2]!, 'Projects second');
    assert.ok(order[2]! < order[3]!, 'Plugins third, Inspect fourth');
    assert.ok(order[3]! < order[4]!, 'MuxBot fifth — the only personal-agent entry');
    const dynamic = html.indexOf('proj-groups');
    assert.ok(dynamic > order[4]!, 'dynamic project list renders below nav');
    assert.ok(!html.includes('>Review<'), 'no Review label remains');
    assert.ok(html.includes(`>${en.navInspect}<`), 'Inspect label');
    assert.ok(html.includes(`>${en.appMuxBot}<`), 'MuxBot label');
  });
});

describe('transcript-first rendering (beta.12.4)', () => {
  it('a committed project chat renders even while another project is active', () => {
    // c1 belongs to p1 but p2 is the selected project — the transcript
    // must still render, never the Create Project / empty-home surface.
    const html = shellHtml({
      initialProjectId: 'p2',
      initialConversationId: 'c1',
    });
    assert.ok(html.includes('conv-title'), 'conversation header renders');
    assert.ok(html.includes('Topic one'), 'transcript title renders');
    assert.ok(!html.includes(en.emptyShellTitle), 'no empty-home surface');
  });
  it('a projectless chat never renders the empty-home surface', () => {
    const html = shellHtml({
      initialProjectId: null,
      initialConversationId: 'c3',
    });
    assert.ok(html.includes('Loose chat'), 'projectless transcript renders');
    assert.ok(!html.includes(en.emptyShellTitle), 'no empty-home surface');
  });
});

// ── app menus ──

function registry(): CommandRegistry {
  const entries = {} as Record<CommandId, never>;
  for (const m of APP_MENU_LAYOUT) {
    for (const item of m.items) {
      if (item === '-' || item === 'recent-list') continue;
      (entries as Record<string, unknown>)[item] = {
        id: item,
        label: `L:${item}`,
        enabled: true,
        run: noop,
      };
    }
  }
  return entries as unknown as CommandRegistry;
}

describe('canonical app menus', () => {
  it('declares File/View/Tools/Help in order', () => {
    assert.deepEqual(
      APP_MENU_LAYOUT.map((m) => m.id),
      ['file', 'view', 'tools', 'help'],
    );
    assert.equal(menuLabel(en, 'file'), en.menuFile);
    assert.equal(menuLabel(en, 'help'), en.menuHelp);
  });
  it('Help menu items are all real runnable commands', () => {
    const items = menuItems(en, 'help', registry(), [], noop);
    const keys = items.filter((i) => i.header !== true).map((i) => i.key);
    assert.deepEqual(keys, [
      'help-docs',
      'help-shortcuts',
      'help-whatsnew',
      'help-bug',
      'help-about',
    ]);
    for (const item of items.filter((i) => i.header !== true)) {
      assert.ok(item.disabled !== true, `${item.key} enabled`);
      assert.equal(typeof item.onSelect, 'function', `${item.key} runnable`);
    }
  });
  it('every visible item resolves a registry command with a run action', () => {
    const reg = registry();
    for (const m of APP_MENU_LAYOUT) {
      const items = menuItems(en, m.id, reg, [], noop);
      for (const item of items) {
        if (item.header === true) continue;
        if (item.disabled === true) continue;
        assert.equal(typeof item.onSelect, 'function', `${item.key} runnable`);
      }
    }
  });
  it('File menu expands recent projects as real items', () => {
    const items = menuItems(
      en,
      'file',
      registry(),
      [
        { id: 'p1', label: 'Atlas' },
        { id: 'p2', label: 'Studio' },
      ],
      noop,
    );
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes('Atlas') && labels.includes('Studio'));
  });
  it('File menu honestly reports no recents', () => {
    const items = menuItems(en, 'file', registry(), [], noop);
    const empty = items.find((i) => i.key === 'open-recent-empty');
    assert.ok(empty !== undefined && empty.disabled === true);
  });
});

// ── plugins gallery ──

const cloudState = (s: Omit<PluginViewState, 'kind' | 'localTools' | 'oauth' | 'connect'>): PluginViewState => ({ oauth: false, connect: { state: 'idle' }, ...s, kind: 'cloud', localTools: [] });
const pluginStates: PluginViewState[] = [
  cloudState({ id: 'github', name: 'GitHub Workspace', category: 'code', status: 'connected', clientIdConfigured: false, hasToken: true, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'gitlab', name: 'GitLab', category: 'code', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'drive', name: 'Google Drive', category: 'storage', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'onedrive', name: 'OneDrive & SharePoint', category: 'storage', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'dropbox', name: 'Dropbox', category: 'storage', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'linear', name: 'Linear', category: 'tracking', status: 'connected', clientIdConfigured: false, hasToken: true, registrationUrl: '', setupSteps: [], writeTools: [] }),
  cloudState({ id: 'sentry', name: 'Sentry', category: 'monitoring', status: 'needs-app-registration', clientIdConfigured: false, hasToken: false, registrationUrl: '', setupSteps: [], writeTools: [] }),
];

describe('plugins main-screen gallery', () => {
  it('shows all seven connectors with icons and status chips', () => {
    const html = renderToStaticMarkup(
      h(PluginsGalleryView, {
        t: en,
        states: pluginStates,
        pending: [],
        vaultPersistent: true,
        onConfigure: noop,
        onStoreToken: noop,
        onForget: noop,
        onDecide: noop,
        onOpenExternal: noop,
        onRedetect: () => Promise.resolve(),
        onConnectStart: () => Promise.resolve(),
        onConnectOpen: () => Promise.resolve(),
        onConnectCancel: () => Promise.resolve(),
        onSetupInfo: () => Promise.resolve({ mode: 'OFFICIAL_DOWNLOAD_PAGE', displayName: 'Tool', officialDownloadUrl: 'https://example.invalid/', installed: false }),
        onInstall: () => Promise.resolve(),
        onInstallCancel: () => Promise.resolve(),
        onOpenDownload: () => Promise.resolve(),
      }),
    );
    for (const s of pluginStates) {
      assert.ok(html.includes(`data-plugin="${s.id}"`), s.id);
      assert.ok(html.includes(s.name.replaceAll('&', '&amp;')), s.id);
      // beta.13.12: github/sentry ship theme variants (`<id>-light.svg` /
      // `<id>-dark.svg`); other marks keep the flat `brand/<id>.<ext>` name.
      assert.ok(
        html.includes(`brand/${s.id}.`) || html.includes(`brand/${s.id}-`),
        `${s.id} brand mark`,
      );
    }
    assert.equal((html.match(/plugin-tile-head/g) ?? []).length, 7);
    assert.ok(html.includes('gallery-search'), 'search box');
    assert.ok(html.includes('status-chip'), 'status chips');
  });
  it('filters by connected status and by query', () => {
    assert.equal(filterPlugins(pluginStates, '', 'all').length, 7);
    assert.deepEqual(
      filterPlugins(pluginStates, '', 'connected').map((s) => s.id),
      ['github', 'linear'],
    );
    assert.deepEqual(
      filterPlugins(pluginStates, 'drop', 'all').map((s) => s.id),
      ['dropbox'],
    );
    assert.equal(filterPlugins(pluginStates, 'drop', 'connected').length, 0);
  });
  it('maps each connector to a stable icon', () => {
    for (const s of pluginStates) assert.ok(typeof pluginIcon(s.id) === 'string');
    assert.equal(pluginIcon('unknown-x'), 'cable');
  });
});

// ── inspect workspace ──

describe('inspect workspace', () => {
  it('round-trips bounded history through storage', () => {
    const bag = new Map<string, string>();
    const storage = {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => void bag.set(k, v),
    };
    saveInspectHistory(storage, [
      {
        at: '2026-09-14T00:00:00Z',
        providerId: 'muxboost-local',
        providerLabel: 'MU-1',
        modelId: 'high',
        targetSummary: 'conversation "c1"',
        focus: 'general',
        mode: 'review',
        status: 'OK',
        durationMs: 42,
        unchanged: null,
        permissionRequested: false,
        preview: 'Verdict: PASS',
      },
    ]);
    const back = loadInspectHistory(storage);
    assert.equal(back.length, 1);
    assert.equal(back[0]?.status, 'OK');
    assert.equal(back[0]?.providerId, 'muxboost-local');
  });
  it('drops malformed history honestly', () => {
    const storage = { getItem: () => '{"nope":1}', setItem: noop };
    assert.deepEqual(loadInspectHistory(storage), []);
  });
  it('renders source/scope/reviewer/model/focus with all four reviewers', () => {
    const html = renderToStaticMarkup(
      h(InspectWorkspace, {
        t: en,
        api: null,
        projects: [{ id: 'p1', label: 'Atlas' }],
        conversations: [{ id: 'c1', title: 'Topic one', projectLabel: 'Atlas' }],
        providers: [
          { id: 'copilot' as const, label: 'GitHub Copilot', connected: true, reason: null, models: [{ modelId: 'gpt-x', displayName: 'GPT-X', isDefault: true }] },
          { id: 'muse' as const, label: 'Meta Muse', connected: false, reason: null, models: [] },
          { id: 'muxboost-local' as const, label: 'MU-1', connected: true, reason: null, models: [{ modelId: 'high', displayName: 'MU-1 High', isDefault: true }] },
        ],
      }),
    );
    assert.ok(html.includes(en.inspectTitle), 'Cross-Review title');
    // beta.12.8: SOURCE card (not a plain conversation dropdown) + explicit
    // SCOPE group defaulting to Last response.
    assert.ok(html.includes(en.inspectSource), 'source section');
    assert.ok(html.includes(en.inspectScope), 'scope section');
    assert.ok(html.includes(en.inspectSelectSource), 'select-source action');
    assert.ok(html.includes(en.inspectScopeLastResponse), 'last-response scope');
    assert.ok(html.includes(en.inspectScopeSelected), 'selected-messages scope');
    assert.ok(html.includes(en.inspectScopeRange), 'message-range scope');
    assert.ok(html.includes(en.inspectScopeEntire), 'entire-conversation scope');
    assert.ok(html.includes('aria-checked="true"'), 'default scope checked');
    assert.ok(html.includes(en.inspectReviewer), 'reviewer section');
    assert.ok(html.includes(en.inspectFocus), 'focus select');
    assert.ok(html.includes(en.inspectTargetProjectChanges), 'project-changes alternate');
    assert.ok(html.includes('MU-1'), 'local reviewer');
    assert.ok(html.includes(en.inspectAvailabilityChecking), 'reviewer availability waits for MAIN verification');
    assert.ok(!html.includes('Meta Muse'), 'disconnected external reviewer is not offered');
    assert.ok(html.includes(en.inspectRunOnce), 'single Run Cross-Review action');
    assert.ok(html.includes(en.inspectSafetyNote), 'read-only safety line');
    assert.ok(!html.includes(`>${en.inspectPrepare}<`), 'no separate Prepare step');
    assert.ok(!html.includes(`>${en.inspectMode}<`), 'no Pass selector');
  });
  it('help surfaces render real content for every view', () => {
    for (const view of ['docs', 'shortcuts', 'whatsnew', 'bug', 'about'] as const) {
      const html = renderToStaticMarkup(
        h(HelpSurface, {
          t: en,
          view,
          diagnostics: 'MuxCode 0.1.0-beta.12.6-review\nHost: ready',
          appVersion: '0.1.0-beta.12.6-review',
          onClose: noop,
        }),
      );
      assert.ok(html.length > 100, `${view} renders`);
    }
    const about = renderToStaticMarkup(
      h(HelpSurface, {
        t: en, view: 'about', diagnostics: '',
        appVersion: '0.1.0-beta.12.6-review', onClose: noop,
      }),
    );
    assert.ok(about.includes('0.1.0-beta.12.6-review'), 'about shows version');
    const shortcuts = renderToStaticMarkup(
      h(HelpSurface, {
        t: en, view: 'shortcuts', diagnostics: '',
        appVersion: null, onClose: noop,
      }),
    );
    assert.ok(shortcuts.includes('Ctrl+K'), 'real shortcut listed');
    const bug = renderToStaticMarkup(
      h(HelpSurface, {
        t: en, view: 'bug', diagnostics: 'DIAG-TEXT',
        appVersion: null, onClose: noop,
      }),
    );
    assert.ok(bug.includes('DIAG-TEXT'), 'diagnostics shown');
    assert.ok(bug.includes(en.helpCopyDiagnostics), 'copy action');
  });
});

// ── terminal panel ──

describe('terminal panel (read-only activity)', () => {
  it('flattens per-turn work into a single feed', () => {
    const a = { invocationId: 'i1', kind: 'terminal', title: 'A', state: 'completed' } as never;
    const b = { invocationId: 'i2', kind: 'files', title: 'B', state: 'running' } as never;
    assert.deepEqual(
      flattenWork([{ work: [a] }, { work: [b] }, {}]).map((x) => x.invocationId),
      ['i1', 'i2'],
    );
  });
  it('renders a labelled read-only panel with a close action', () => {
    const html = renderToStaticMarkup(
      h(TerminalPanel, {
        t: en,
        activities: [
          {
            invocationId: 'i1',
            kind: 'terminal',
            title: 'read muxboost-smoke.txt',
            state: 'completed',
            command: 'cat f',
            providerId: 'copilot',
            conversationId: 'c1',
            runId: 'r1',
            generation: 0,
          },
        ],
        onClose: noop,
      }),
    );
    assert.ok(html.includes('data-panel="terminal"'));
    assert.ok(html.includes(en.terminalReadOnly), 'read-only marker');
    assert.ok(html.includes('read muxboost-smoke.txt'), 'activity title');
    assert.ok(html.includes(en.close), 'close button');
  });
});
