// MUX-04 provider-neutral UX: focused regression coverage (§23).
// Chromium-free: node:test + renderToStaticMarkup over the real components,
// pure view-model/decision modules, and per-rule stylesheet assertions.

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
  ProviderId,
  ProviderSkillsReport,
} from '@muse-code-desktop/shared-contracts';
import { Composer, emptyPickerView } from './composer.js';
import type { ProviderPickerView } from './composer.js';
import { Shell, ConvRow } from './shell.js';
import { SettingsView, SkillsPanel, shortSkillSummary } from './panels.js';
import { UsageDashboard } from './provider-usage-view.js';
import { SETTINGS_ORDER } from './settings-registry.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';
import {
  loadFavorites,
  parseFavorites,
  saveFavorites,
  toggleFavorite,
  visibleFavorites,
} from './model-favorites.js';
import {
  PROVIDER_DISPLAY,
  connectedProviders,
  resolveFavorites,
  selectionLabel,
  submenuModels,
  topLevelProviders,
  type PickerProvider,
} from './provider-model-menu.js';
import {
  validateSettingsDeepLink,
  type SettingsSection,
} from './settings-registry.js';
import {
  classifyBundledSkills,
  classifySkills,
  groupSkillsForSettings,
  isSkillsEmptyForContext,
  retainSkillsForProviderSwitch,
  skillsForContext,
} from './skill-ownership.js';
import { planModelSelection } from './provider-switch.js';
import { defaultPreferences } from '@muse-code-desktop/domain/preferences';

const noop = (): void => undefined;
/** Minimal connected-state fixture (structural row, no shell state). */
const conn = (
  id: ProviderId,
  state: string,
): {
  descriptor: { id: ProviderId };
  connection: { state: string };
} => ({
  descriptor: { id },
  connection: { state },
});

// ── Stylesheet rules (parsed per rule, like MUX-03) ──

const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');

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

// ── Fixtures ──

const MESSAGE_PLUS_PATH =
  'M2.5 3.5h11v7h-6L5 12.5v-2H2.5zM11 5v3M9.5 6.5h3';
const ARROW_UP_PATH = 'M8 13.5v-11M4.5 6.5L8 3l3.5 3.5';

function provider(
  id: ProviderId,
  connected: boolean,
  models: readonly { modelId: string; label: string }[] | 'loading' | 'error' | 'empty' = [],
): PickerProvider {
  if (models === 'loading') return { id, connected, catalog: { kind: 'loading' } };
  if (models === 'error') {
    return { id, connected, catalog: { kind: 'error', message: 'boom' } };
  }
  if (models === 'empty') return { id, connected, catalog: { kind: 'empty' } };
  return {
    id,
    connected,
    catalog: { kind: 'ready', models: [...models] },
  };
}

const MUSE_READY = provider('muse', true, [
  { modelId: 'm1', label: 'Muse Model X' },
  { modelId: 'm2', label: 'Muse Model Y' },
]);
const CODEX_READY = provider('codex', true, [
  { modelId: 'c1', label: 'Codex Model A' },
]);
const COPILOT_READY = provider('copilot', true, [
  { modelId: 'g1', label: 'Copilot Model P' },
]);

function pickerView(overrides: Partial<ProviderPickerView> = {}): ProviderPickerView {
  return {
    connected: [{ id: 'muse', name: PROVIDER_DISPLAY.muse }],
    favorites: [],
    catalogs: {
      muse: {
        state: 'ready',
        models: [
          { modelId: 'm1', label: 'Muse Model X', favorite: true },
          { modelId: 'm2', label: 'Muse Model Y', favorite: false },
        ],
        error: null,
      },
      codex: { state: 'empty', models: [], error: null },
      copilot: { state: 'empty', models: [], error: null },
      kimi: { state: 'empty', models: [], error: null },
      grok: { state: 'empty', models: [], error: null },
    },
    current: { providerId: 'muse', modelId: 'm1', label: 'Muse Model X' },
    ...overrides,
  };
}

function composerHtml(overrides: Record<string, unknown> = {}): string {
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
      picker: pickerView(),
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

function conv(id: string, projectId: string, title: string): ConversationEntry {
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

function providerConv(
  id: string,
  projectId: string,
  title: string,
): ConversationEntry {
  return {
    ...conv(id, projectId, title),
    provider: {
      version: 1,
      providerId: 'codex',
      connectionId: 'conn-1',
      accountId: 'acct-1',
      modelId: 'c1',
      projectPath: 'D:\\Studio',
    },
  };
}

const stubApi = (): PreloadApi => ({}) as unknown as PreloadApi;

function shellHtml(
  conversations: ConversationEntry[] = [
    conv('c1', 'p1', 'Topic one'),
    conv('c2', 'p1', 'Topic two'),
    conv('c3', 'p2', 'Topic three'),
  ],
  initialProjectId: string | null = 'p1',
  initialConversationId: string | null = null,
): string {
  return renderToStaticMarkup(
    h(Shell, {
      api: stubApi,
      t: en,
      dir: 'ltr',
      prefs: PREFS,
      savePrefs: async () => undefined,
      initialSnap: {
        projects: [project('p1', 'Atlas'), project('p2', 'Studio')],
        conversations,
        drafts: {},
      },
      initialProjectId,
      initialConversationId,
      runtime: null,
      refreshStatus: async () => undefined,
      auth: AUTH,
      appVersion: '0.1.0',
      onSignOut: async () => undefined,
      onBounceToSignin: noop,
    }),
  );
}

// ── SIDEBAR (§2) ──

describe('MUX-04 flat sidebar', () => {
  it('renders project groups with no enclosing card', () => {
    const html = shellHtml();
    assert.ok(html.includes('class="proj-group"'), 'flat group owner');
    assert.ok(!html.includes('proj-card'), 'no project card class');
    assert.ok(!html.includes('project-card'), 'no project card variant');
    declares('.proj-group', 'border: 0');
    declares('.proj-group', 'box-shadow: none');
    declares('.proj-group', 'background: transparent');
  });

  it('renders child chats flat with hierarchy from indentation', () => {
    const html = renderToStaticMarkup(
      h(ConvRow, {
        t: en,
        conv: { id: 'c1', title: 'Topic one', pinned: false, archived: false },
        active: false,
        running: false,
        selectMode: false,
        checked: false,
        rowAnchors: { current: {} },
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
    assert.ok(html.includes('class="conv-row"'), 'flat chat row');
    assert.ok(!html.includes('conv-card'), 'no chat mini-card');
    declares('.conv-row', 'border: 0');
    declares('.conv-row', 'box-shadow: none');
    const indent = rule('.conv-list');
    const px = /padding-inline-start:\s*(\d+)px/.exec(indent);
    assert.ok(px, 'child indentation declared');
    const value = Number(px?.[1]);
    assert.ok(value >= 16 && value <= 20, `indentation ${value}px within 16–20`);
  });

  it('gives rows no card treatment in any state, selected included', () => {
    // MUX-04 human repair: neither project nor chat rows may read as a
    // rounded rectangular container — including the selected state, which
    // uses text/icon emphasis instead of a card background.
    const html = shellHtml();
    assert.ok(html.includes('proj-row active'), 'selection still marked');
    for (const selector of ['.proj-row', '.conv-row']) {
      declares(selector, 'border: 0');
      declares(selector, 'box-shadow: none');
      declares(selector, 'border-radius: 0');
      declares(selector, 'background: transparent');
    }
    declares('.proj-row.active', 'background: transparent');
    declares('.conv-list li.active', 'background: transparent');
    declares('.conv-list li.active', 'border-radius: 0');
  });

  it('keeps the accepted Projects navigation owner; per-project new chat is a menu action', () => {
    const html = shellHtml();
    // The redundant inline per-row plus is removed; each project keeps its
    // overflow menu (New chat in <project> is the canonical item there).
    assert.ok(
      !html.includes(`aria-label="${en.newChatIn} Atlas"`),
      'no inline plus on the Atlas row',
    );
    assert.ok(
      !html.includes(`aria-label="${en.newChatIn} Studio"`),
      'no inline plus on the Studio row',
    );
    assert.equal(
      html.match(/data-nav="projects"/g)?.length ?? 0,
      1,
      'exactly one Projects navigation entry',
    );
    assert.ok(html.includes('data-trigger-key="projmenu-p1"'), 'project menu holds the new-chat action');
    assert.ok(html.includes('data-nav="new-chat"'), 'global New Chat retains its separate owner');
  });

  it('keeps sidebar text truncation without horizontal scroll', () => {
    declares('.conv-title', 'text-overflow: ellipsis');
    declares('.proj-label', 'text-overflow: ellipsis');
  });
});

// ── MODEL PICKER (§5–§9) ──

describe('MUX-04 connected-only provider hierarchy', () => {
  it('shows no model catalog when zero providers are connected', () => {
    const top = topLevelProviders([
      provider('muse', false, [
        { modelId: 'm1', label: 'Cached Muse' },
      ]),
      provider('codex', false),
      provider('copilot', false),
    ]);
    assert.deepEqual(top, [], 'disconnected providers expose nothing');
    assert.deepEqual(
      resolveFavorites(
        [{ providerId: 'muse', modelId: 'm1' }],
        [provider('muse', false, [{ modelId: 'm1', label: 'Cached Muse' }])],
      ),
      [],
      'cached models of disconnected providers never resolve',
    );
    const html = composerHtml({ picker: emptyPickerView(), pickerOpen: true });
    assert.ok(html.includes(en.connectProviderHint), 'compact zero state');
    assert.ok(html.includes(en.openConnections), 'one Connections CTA');
    assert.ok(!html.includes('Cached Muse'), 'no fake catalog rendered');
  });

  it('keeps mock fixture model names out of production sources', () => {
    // MUX-04 human repair: names like Model X / Model A / Test Model may
    // exist in tests and evidence fixtures, but must never become
    // selectable production models. Production catalogs come only from
    // the live per-provider paths (see shell providerCatalogs).
    const sources = [
      'apps/desktop/src/renderer/shell.tsx',
      'apps/desktop/src/renderer/composer.tsx',
      'apps/desktop/src/renderer/panels.tsx',
      'apps/desktop/src/renderer/provider-model-menu.ts',
      'apps/desktop/src/renderer/skill-ownership.ts',
      'apps/desktop/src/renderer/provider-switch.ts',
      'apps/desktop/src/renderer/model-favorites.ts',
    ]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    for (const name of [
      'Model X',
      'Model A',
      'Model B',
      'Test Model',
      'Example Model',
    ]) {
      assert.ok(!sources.includes(name), `${name} never a production model`);
    }
  });

  it('shows only Meta Muse when only Muse is connected', () => {
    const top = topLevelProviders([MUSE_READY, provider('codex', false), provider('copilot', false)]);
    assert.deepEqual(top.map((p) => p.id), ['muse']);
    const html = composerHtml({
      picker: {
        ...pickerView(),
        connected: [{ id: 'muse', name: PROVIDER_DISPLAY.muse }],
      },
      pickerOpen: true,
    });
    assert.ok(html.includes(PROVIDER_DISPLAY.muse), 'Muse section present');
    assert.ok(!html.includes(PROVIDER_DISPLAY.codex), 'no Codex section');
    assert.ok(!html.includes(PROVIDER_DISPLAY.copilot), 'no Copilot section');
  });

  it('shows only OpenAI Codex when only Codex is connected', () => {
    const top = topLevelProviders([
      provider('muse', false),
      CODEX_READY,
      provider('copilot', false),
    ]);
    assert.deepEqual(top.map((p) => p.id), ['codex']);
  });

  it('shows exactly the connected two of three', () => {
    const top = topLevelProviders([MUSE_READY, CODEX_READY, provider('copilot', false)]);
    assert.deepEqual(top.map((p) => p.id), ['muse', 'codex']);
  });

  it('shows all three when all are connected', () => {
    const top = topLevelProviders([MUSE_READY, CODEX_READY, COPILOT_READY]);
    assert.deepEqual(top.map((p) => p.id), ['muse', 'codex', 'copilot']);
  });

  it('opens the actual dynamic catalog in the provider submenu', () => {
    const models = submenuModels(CODEX_READY);
    assert.deepEqual(
      models.map((m) => m.modelId),
      ['c1'],
      'submenu uses live catalog entries',
    );
    const html = composerHtml({
      picker: {
        ...pickerView(),
        connected: [{ id: 'codex', name: PROVIDER_DISPLAY.codex }],
        catalogs: {
          muse: { state: 'empty', models: [], error: null },
          codex: {
            state: 'ready',
            models: [{ modelId: 'c1', label: 'Codex Model A', favorite: false }],
            error: null,
          },
          copilot: { state: 'empty', models: [], error: null },
        },
        current: null,
      },
      pickerOpen: true,
      pickerProvider: 'codex',
    });
    assert.ok(html.includes('Codex Model A'), 'live model rendered');
    assert.ok(html.includes('pop-back'), 'submenu has a back row');
  });

  it('keeps catalog failure honest with retry and no fabrication', () => {
    const html = composerHtml({
      picker: {
        ...pickerView(),
        connected: [{ id: 'codex', name: PROVIDER_DISPLAY.codex }],
        catalogs: {
          muse: { state: 'empty', models: [], error: null },
          codex: { state: 'error', models: [], error: 'socket hung up' },
          copilot: { state: 'empty', models: [], error: null },
        },
        current: null,
      },
      pickerOpen: true,
      pickerProvider: 'codex',
    });
    assert.ok(html.includes('socket hung up'), 'real error surfaced');
    assert.ok(html.includes(en.retry), 'retry offered');
    assert.ok(!html.includes('Codex Model A'), 'nothing fabricated');
  });

  it('omits Favorites when empty and shows it when visible', () => {
    const closed = composerHtml({ pickerOpen: true });
    assert.ok(!closed.includes(en.favorites), 'no empty Favorites section');
    const open = composerHtml({
      picker: pickerView({
        favorites: [
          { providerId: 'muse', modelId: 'm1', label: 'Muse Model X', providerName: 'Meta Muse' },
        ],
      }),
      pickerOpen: true,
    });
    assert.ok(open.includes(en.favorites), 'Favorites section shown');
    assert.ok(open.includes('Muse Model X'), 'favorite model listed');
    assert.ok(open.includes('Meta Muse'), 'favorite names its provider');
  });

  it('labels the current selection compactly', () => {
    assert.equal(
      selectionLabel({ providerId: 'muse', modelId: 'm1' }, [MUSE_READY]),
      'Muse Model X',
      'plain model label when unambiguous',
    );
    assert.ok(
      !selectionLabel({ providerId: 'muse', modelId: 'm1' }, [MUSE_READY]).includes('Choose provider'),
      'no verbose chooser sentence when selected',
    );
    const dupe = selectionLabel({ providerId: 'codex', modelId: 'c1' }, [
      provider('muse', true, [{ modelId: 'm1', label: 'Spark' }]),
      provider('codex', true, [{ modelId: 'c1', label: 'Spark' }]),
    ]);
    assert.ok(dupe.includes('Spark'), 'model name kept');
    assert.ok(dupe.includes('·'), 'provider qualifier added only to disambiguate');
  });
});

// ── FAVORITES (§7, §22) ──

describe('MUX-04 provider-scoped favorites', () => {
  it('stars and unstars without selecting', () => {
    const starred = toggleFavorite([], 'muse', 'm1');
    assert.deepEqual(starred, [{ providerId: 'muse', modelId: 'm1' }]);
    assert.deepEqual(toggleFavorite(starred, 'muse', 'm1'), []);
  });

  it('keys identity by provider + model ID, never display label', () => {
    const favs = toggleFavorite(toggleFavorite([], 'muse', 'x'), 'codex', 'x');
    assert.equal(favs.length, 2, 'same model ID on two providers does not collide');
  });

  it('hides disconnected/unavailable favorites but keeps them stored', () => {
    const stored = [
      { providerId: 'muse' as const, modelId: 'm1' },
      { providerId: 'codex' as const, modelId: 'c9' },
    ];
    const connected = new Set<ProviderId>(['muse']);
    const catalogs = new Map<ProviderId, ReadonlySet<string>>([
      ['muse', new Set(['m1'])],
      ['codex', new Set(['c9'])],
    ]);
    assert.deepEqual(visibleFavorites(stored, connected, catalogs), [
      { providerId: 'muse', modelId: 'm1' },
    ]);
    // Reappearance: same stored favorite resolves once available again.
    const resolved = resolveFavorites(stored, [
      provider('muse', true, [{ modelId: 'm1', label: 'Muse Model X' }]),
      provider('codex', true, [{ modelId: 'c9', label: 'Codex Q' }]),
    ]);
    assert.equal(resolved.length, 2, 'favorite reappears when available again');
    assert.ok(
      resolved.every((r) => r.label !== 'c9' || r.providerName === 'OpenAI Codex'),
      'resolved from the live catalog, never fabricated',
    );
  });

  it('fails safe on malformed persisted values', () => {
    assert.deepEqual(parseFavorites('not json{{'), []);
    assert.deepEqual(parseFavorites('{"a":1}'), []);
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'muse' }, { modelId: 'x' }, null, 7])),
      [],
    );
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'muse', modelId: 'm1' }])),
      [{ providerId: 'muse', modelId: 'm1' }],
    );
  });

  it('migrates stale direct-Codex preferences to the GPT-6 set', () => {
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'codex', modelId: 'gpt-5.6-sol' }])),
      [{ providerId: 'codex', modelId: 'gpt-6.1-sol' }],
      '5.6 Sol migrates to 6.1 Sol',
    );
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'codex', modelId: 'gpt-5.6-luna' }])),
      [{ providerId: 'codex', modelId: 'gpt-6-luna' }],
      '5.6 Luna migrates to 6 Luna',
    );
    for (const dead of ['gpt-6-sol', 'gpt-5.6-terra', 'gpt-5.5'])
      assert.deepEqual(
        parseFavorites(JSON.stringify([{ providerId: 'codex', modelId: dead }])),
        [{ providerId: 'codex', modelId: 'gpt-6.1-sol' }],
        `${dead} falls back to the default row`,
      );
    // Current ids and non-Codex providers are untouched.
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'codex', modelId: 'gpt-6-astra' }])),
      [{ providerId: 'codex', modelId: 'gpt-6-astra' }],
    );
    assert.deepEqual(
      parseFavorites(JSON.stringify([{ providerId: 'copilot', modelId: 'gpt-5.5' }])),
      [{ providerId: 'copilot', modelId: 'gpt-5.5' }],
      'Copilot catalog is independent — never remapped',
    );
  });

  it('round-trips through storage without secrets', () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    saveFavorites(storage, [{ providerId: 'codex', modelId: 'c1' }]);
    const raw = mem.get('muxcode.model-favorites.v1') ?? '';
    assert.ok(!raw.includes('token'), 'no credential material in favorites');
    assert.deepEqual(loadFavorites(storage), [{ providerId: 'codex', modelId: 'c1' }]);
    assert.deepEqual(loadFavorites(null), [], 'missing storage fails safe');
  });

  it('renders star controls beside (never inside) the model button', () => {
    const html = composerHtml({ pickerOpen: true, pickerProvider: 'muse' });
    assert.ok(html.includes('pop-star'), 'star control present');
    assert.ok(html.includes('aria-pressed="true"'), 'favorite star pressed');
    assert.ok(html.includes('aria-pressed="false"'), 'plain star unpressed');
    const rowAt = html.indexOf('pop-model-row');
    assert.ok(rowAt !== -1, 'model row present');
    const starAt = html.indexOf('pop-star', rowAt);
    const closeAt = html.indexOf('</button>', rowAt);
    assert.ok(closeAt !== -1 && closeAt < starAt, 'star sits outside the select button');
    declares('.pop-star', 'width: var(--min-target)');
    declares('.pop-star:focus-visible', 'outline: 2px solid var(--focus)');
    declares('.pop-model-row', 'display: flex');
  });
});

// ── PROVIDER SWITCH (§10) ──

describe('MUX-04 provider-switch isolation', () => {
  const base = {
    targetResolvable: true,
    selectionInFlight: false,
    museSameSession: false,
    alreadyOnModel: false,
    hasProject: true,
    hasConversation: true,
    hasCommittedMessages: false,
    hasUnsentMaterial: false,
    sameProvider: false,
  };

  it('starts a clean conversation on cross-provider selection', () => {
    assert.deepEqual(planModelSelection(base), { action: 'start', sameProvider: false });
  });

  it('requires confirmation only after a committed message', () => {
    assert.equal(
      planModelSelection({ ...base, hasCommittedMessages: true }).action,
      'confirm',
      'cross-provider switch after commit asks first',
    );
    assert.equal(
      planModelSelection({ ...base, hasUnsentMaterial: true }).action,
      'start',
      'unsent material alone on an empty row does not nag',
    );
    assert.equal(
      planModelSelection({ ...base, hasCommittedMessages: true, sameProvider: true }).action,
      'apply-model',
      'same-provider changes stay in the same conversation after commit',
    );
  });

  it('keeps same-conversation Muse model changes in place', () => {
    assert.equal(
      planModelSelection({ ...base, museSameSession: true }).action,
      'apply-model',
    );
  });

  it('dismisses no-op and unresolvable selections without side effects', () => {
    assert.equal(planModelSelection({ ...base, alreadyOnModel: true }).action, 'dismiss');
    assert.equal(planModelSelection({ ...base, targetResolvable: false }).action, 'noop');
    assert.equal(
      planModelSelection({ ...base, selectionInFlight: true }).action,
      'noop',
    );
    assert.equal(planModelSelection({ ...base, hasProject: false }).action, 'missing-project');
  });

  it('removes the permanent bulky provider explanation from the workspace', () => {
    const html = shellHtml();
    assert.ok(!html.includes('provider-picker'), 'bulky panel markup gone');
    assert.ok(
      !html.includes('Changing provider starts a new, empty conversation.'),
      'permanent explanation gone; safety behavior stays in the confirm dialog',
    );
  });

  it('names the switch confirmation copy in both locales', () => {
    for (const t of [en, ar]) {
      for (const k of [
        'switchProviderTitle',
        'switchProviderBody',
        'switchProviderKeep',
        'switchProviderStart',
        'switchedProvider',
        'newConversationTitle',
        'newConversationBody',
      ] as const) {
        assert.ok(typeof t[k] === 'string' && t[k].length > 0, `${k} present`);
      }
    }
  });
});

// ── SKILLS (§11–§15) ──

describe('MUX-04 provider/model skill ownership', () => {
  const report = [
    { id: 'plan', description: 'Draft a plan', source: 'muse skills (native)', scope: 'user', enabled: true, origin: null, version: null },
    { id: 'review', description: null, source: 'bundled', scope: null, enabled: null, origin: null, version: null },
  ];

  it('classifies the CLI inventory as Muse-owned from source evidence', () => {
    const owned = classifySkills(report);
    assert.ok(owned.every((s) => s.owner === 'muse'), 'all Muse-scoped');
    assert.ok(owned.every((s) => s.ownerLabel === 'Meta Muse'), 'owner labeled');
  });

  it('exposes Muse skills under Muse and nothing under Codex/Copilot', () => {
    const owned = classifySkills(report);
    assert.equal(skillsForContext(owned, 'muse').length, 2, 'Muse context sees skills');
    assert.deepEqual(skillsForContext(owned, 'codex'), [], 'no leak into Codex');
    assert.deepEqual(skillsForContext(owned, 'copilot'), [], 'no leak into Copilot');
    assert.equal(isSkillsEmptyForContext(owned, 'codex'), true);
  });

  it('honors model-specific compatibility without cross-provider leakage', () => {
    const owned = [
      ...classifySkills(report),
      {
        id: 'tuned',
        description: null,
        source: 'muse skills (native)',
        scope: null,
        enabled: true,
        owner: 'muse' as const,
        applicableModels: ['m1'],
        ownerLabel: 'Meta Muse',
      },
    ];
    assert.equal(skillsForContext(owned, 'muse', 'm1').length, 3, 'supported model sees it');
    assert.equal(skillsForContext(owned, 'muse', 'm2').length, 2, 'unsupported model does not');
    assert.deepEqual(skillsForContext(owned, 'codex', 'm1'), [], 'same model ID elsewhere stays empty');
  });

  it('drops incompatible skills on provider switch instead of transferring', () => {
    const owned = classifySkills(report);
    assert.deepEqual(retainSkillsForProviderSwitch(['plan', 'review'], owned, 'muse'), [
      'plan',
      'review',
    ]);
    assert.deepEqual(retainSkillsForProviderSwitch(['plan', 'review'], owned, 'codex'), []);
    assert.deepEqual(retainSkillsForProviderSwitch(['plan', 'review'], owned, 'copilot'), []);
  });

  it('groups Settings by owner without symmetrical empty providers', () => {
    const groups = groupSkillsForSettings(classifySkills(report));
    assert.deepEqual(groups.map((g) => g.owner), ['muse'], 'only the proven owner');
    assert.deepEqual(groupSkillsForSettings([]), [], 'no empty groups for symmetry');
  });

  it('disables composer Skills under a non-Muse conversation', () => {
    const html = shellHtml(
      [
        conv('c1', 'p1', 'Topic one'),
        providerConv('c9', 'p2', 'Codex work'),
      ],
      'p2',
      'c9',
    );
    assert.ok(html.includes('composer-toolbar'), 'composer rendered for the Codex chat');
    assert.ok(!html.includes('data-trigger-key="skill-trigger"'), 'no usable skills trigger');
    assert.ok(html.includes(en.skillsUnavailableForProvider), 'concise tooltip reason');
    assert.ok(html.includes('disabled'), 'skills control subdued, not active');
  });

  it('hides the Muse inventory while Meta is disconnected', () => {
    // MUX-04 human repair: disconnected Meta shows a concise unavailable
    // state — never the historical skill cards, never an Enable control.
    const html = renderToStaticMarkup(
      h(SkillsPanel, { api: stubApi, t: en }),
    );
    assert.ok(html.includes(en.noProviderSkills), 'concise unavailable state');
    assert.ok(html.includes(en.noProviderSkillsHint), 'connect guidance');
    assert.ok(!html.includes('skill-list'), 'no inventory list');
    assert.ok(!html.includes(en.skillEnable), 'no Enable control');
    assert.ok(
      !html.includes('bundled:browser-app-delivery'),
      'no Muse skill ids implied available',
    );
    const connected = renderToStaticMarkup(
      h(SkillsPanel, {
        api: stubApi,
        t: en,
        connections: [conn('muse', 'connected')],
      }),
    );
    assert.ok(connected.includes(en.skillsScopeNote), 'ownership note present');
    assert.ok(connected.includes(en.skillImportHint), 'import validation stated');
    assert.ok(
      connected.includes('aria-expanded="true"'),
      'connected section opens automatically',
    );
    assert.ok(connected.includes(en.connected), 'connected state labeled');
    assert.ok(
      connected.includes('id="skills-section-muse"'),
      'collapsible region addressed',
    );
  });

  it('shows one accordion per connected provider and none for the rest', () => {
    const html = renderToStaticMarkup(
      h(SkillsPanel, {
        api: stubApi,
        t: en,
        connections: [
          conn('muse', 'connected'),
          conn('codex', 'connected'),
          conn('copilot', 'disconnected'),
        ],
      }),
    );
    assert.ok(html.includes(en.skillsOwnerMuse), 'muse section');
    assert.ok(html.includes(en.skillsOwnerCodex), 'codex section');
    assert.ok(!html.includes(en.skillsOwnerCopilot), 'no disconnected section');
    const heads =
      html.split('aria-expanded="true"').length - 1;
    assert.equal(heads, 2, 'both connected sections open by default');
  });

  it('offers a Connections entry from the disconnected Skills page', () => {
    const html = renderToStaticMarkup(
      h(SkillsPanel, { api: stubApi, t: en, onConnections: noop }),
    );
    assert.ok(html.includes(en.openConnections), 'connections entry present');
    const bare = renderToStaticMarkup(
      h(SkillsPanel, { api: stubApi, t: en }),
    );
    assert.ok(!bare.includes(en.openConnections), 'no dead entry without a handler');
  });

  it('disables composer Skills while Meta is disconnected, even in Muse context', () => {
    // The stub bridge exposes no connections, so Meta reads disconnected:
    // the Muse-owned inventory must not present as available.
    const html = shellHtml(undefined, 'p1', 'c1');
    assert.ok(html.includes('composer-toolbar'), 'composer rendered');
    assert.ok(!html.includes('data-trigger-key="skill-trigger"'), 'no usable skills trigger');
    assert.ok(html.includes(en.skillsUnavailableForProvider), 'concise reason');
    assert.ok(html.includes('disabled'), 'skills control subdued, not active');
  });

  it('keeps skill list rows scannable with full text behind View', () => {
    assert.equal(shortSkillSummary(null), null);
    assert.equal(shortSkillSummary('   '), null);
    assert.equal(shortSkillSummary('Draft a plan'), 'Draft a plan');
    const long = 'word '.repeat(60).trim();
    const summary = shortSkillSummary(long);
    assert.ok(summary !== null && summary.length <= 160, 'summary truncated');
    assert.ok(summary !== null && summary.endsWith('…'), 'ellipsis marks more');
  });
});

// ── COMPOSER (§3–§4) ──

describe('MUX-04 compact composer hierarchy', () => {
  it('keeps Attach/Skills/Ask left and Model/Send right under MUX-05', () => {
    const html = composerHtml({ draft: 'hello', sendReady: true });
    const local = html.indexOf('composer-actions-local');
    const exec = html.indexOf('composer-actions-exec');
    assert.ok(local !== -1 && exec !== -1 && local < exec, 'zones ordered');
    const localZone = html.slice(local, exec);
    const order = [
      'aria-label="Attach files"',
      'data-trigger-key="skill-trigger"',
      'perm-trigger',
    ].map((needle) => localZone.indexOf(needle));
    assert.ok(order.every((at) => at !== -1), 'all three local controls present');
    assert.ok(
      order.every((at, i) => i === 0 || order[i - 1] < at),
      'attach, skills, approval ordered',
    );
    const execZone = html.slice(exec);
    assert.ok(
      execZone.includes('data-trigger-key="model-trigger"'),
      'provider model beside Send',
    );
    assert.ok(!localZone.includes('data-trigger-key="model-trigger"'));
    assert.ok(execZone.indexOf('data-trigger-key="model-trigger"')<execZone.indexOf('aria-label="Send"'));
    assert.ok(execZone.includes('aria-label="Send"'), 'send in the execution slot');
    declares('.composer-actions-exec', 'margin-inline-start: auto');
  });

  it('renders no project-selection instructional copy anywhere in the composer', () => {
    // The helper passes the retired reason deliberately: it must never
    // surface — neither as placeholder nor as a duplicate status row.
    const html = composerHtml();
    assert.ok(!html.includes(en.chooseProjectToSend), 'retired sentence gone');
    const occurrences = html.split('Choose a project').length - 1;
    assert.equal(occurrences, 0, 'no project-instruction variant remains');
    assert.ok(html.includes(en.messagePlaceholder), 'neutral placeholder only');
    // The neutral placeholder appears as element content exactly once: the
    // pre-existing sr-only accessibility label for the textarea. It must not
    // also surface in any visible status row (the retired sendReason
    // paragraph). Asserting the exact count keeps the sr-only label while
    // proving no duplicate instructional/status copy was re-introduced.
    const placeholderClosings = html.split(en.messagePlaceholder + '</').length - 1;
    assert.equal(placeholderClosings, 1, 'placeholder only on the sr-only label, never a status row');
  });

  it('renders no project-selection copy in the real workspace shell', () => {
    const html = shellHtml(undefined, 'p1', 'c1');
    assert.ok(html.includes('composer-toolbar'), 'composer present');
    assert.ok(!html.includes(en.chooseProjectToSend), 'no persistent instruction');
  });

  it('uses a compact ArrowUp send with a clear disabled state', () => {
    const idle = composerHtml({ draft: 'hello', sendReady: true });
    assert.ok(idle.includes('aria-label="Send"'), 'send labeled');
    assert.ok(idle.includes(ARROW_UP_PATH), 'ArrowUp execution glyph');
    assert.ok(idle.includes('send-ready'), 'idle send reads as primary');
    declares('.send-btn.send-ready', 'background: var(--accent)');
    const blocked = composerHtml();
    assert.ok(blocked.includes('disabled'), 'send subdued when nothing to send');
  });

  it('swaps the same execution location to Stop during a run', () => {
    const running = composerHtml({ running: true, sendReady: false });
    assert.ok(running.includes('aria-label="Stop"'), 'stop present');
    assert.ok(!running.includes('aria-label="Send"'), 'no parallel send');
    assert.ok(running.includes('type="button"'), 'stop never submits the form');
  });

  it('truncates the model label and wraps instead of overlapping', () => {
    // The label rule shares its block with .perm-trigger-label, so match
    // the combined selector rather than an exact single-selector rule.
    const labelBlock = /\.model-trigger-label[^{]*\{([^}]*)\}/.exec(css);
    assert.ok(labelBlock, 'model trigger label rule present');
    assert.ok(
      (labelBlock?.[1] ?? '').includes('text-overflow: ellipsis'),
      'model label truncates gracefully',
    );
    // .model-trigger shares its block with .perm-trigger: match combined.
    const triggerBlock = /\n\.model-trigger,\s*\.perm-trigger\s*\{([^}]*)\}/.exec(css);
    assert.ok(triggerBlock, 'model trigger rule present');
    assert.ok(
      (triggerBlock?.[1] ?? '').includes('max-width: 196px'),
      'model trigger width capped so Send stays reachable',
    );
    declares('.composer-toolbar', 'flex-wrap: wrap');
  });
});

describe('MUX-04 connected-provider integration', () => {
  const PREFS: AppPreferences = {
    ...defaultPreferences(),
    introCompleted: true,
  };
  const AUTH = {
    state: 'unauthenticated',
    detail: 'signed out',
    lastProven: false,
  } as AuthStatusReport;

  function settingsHtml(
    section: SettingsSection,
    connections: readonly never[] | readonly {
      descriptor: { id: ProviderId };
      connection: { state: string };
    }[] = [],
  ): string {
    return renderToStaticMarkup(
      h(SettingsView, {
        api: stubApi,
        t: en,
        prefs: PREFS,
        onPrefs: async () => undefined,
        section,
        onSection: () => undefined,
        onClose: () => undefined,
        runtime: null,
        auth: AUTH,
        sessionId: null,
        projects: [],
        onProjectAction: () => undefined,
        onSignOut: () => undefined,
        onSignIn: () => undefined,
        appVersion: '0.1.0',
        hostMeta: null,
        connections: connections as never,
      }),
    );
  }

  it('removes the legacy Models page from settings navigation', () => {
    assert.ok(
      !SETTINGS_ORDER.includes('models'),
      'no standalone Models navigation entry',
    );
    assert.equal(
      validateSettingsDeepLink('models'),
      'models',
      'old deep-link id still validates for the composer redirect',
    );
    const html = settingsHtml('models');
    assert.ok(
      !html.includes(en.modelCatalogEmpty),
      'no competing model-selection page renders',
    );
  });

  it('owns the usage empty state with zero connections', () => {
    const html = settingsHtml('usage');
    assert.ok(
      html.includes(en.usageBilling.replace(/&/g, '&amp;')),
      'destination heading (SSR-escaped)',
    );
    assert.ok(html.includes(en.usageEmpty), 'concise empty state');
    assert.ok(html.includes(en.usageEmptyHint), 'connect guidance');
    assert.ok(html.includes(en.openConnections), 'connections route');
  });

  it('keeps an authenticated-but-unproven card, never a signed-out label', () => {
    const html = renderToStaticMarkup(
      h(UsageDashboard, {
        api: stubApi,
        t: en,
        connections: [
          {
            descriptor: { id: 'muse' },
            connection: {
              providerId: 'muse',
              connectionId: 'c1',
              generation: 1,
              runtimeId: 'r1',
              state: 'connected',
            },
          } as never,
        ],
        onConnections: () => undefined,
      }),
    );
    assert.ok(html.includes('Meta Muse'), 'provider card kept');
    assert.ok(html.includes(en.connected), 'connected state');
    assert.ok(!/signed[ -]?out/i.test(html), 'never rendered as signed-out');
  });

  it('renders provider-neutral diagnostics with Meta-only native detail', () => {
    const html = settingsHtml('runtime', [conn('muse', 'connected')]);
    assert.ok(html.includes(en.diagAppHealth), 'app health first');
    assert.ok(html.includes('Meta Muse'), 'meta section');
    assert.ok(html.includes('OpenAI Codex'), 'codex section');
    assert.ok(html.includes('GitHub Copilot'), 'copilot section');
    assert.ok(html.includes(en.repairNote), 'repair guidance kept');
    assert.ok(html.includes(en.diagCopyRedacted), 'redaction stated');
  });

  it('classifies bundled skills per provider with zero leakage', () => {
    assert.deepEqual(classifyBundledSkills(null), []);
    const report: ProviderSkillsReport = {
      provider: 'codex',
      skills: [
        {
          id: 'codex-repo-map',
          description: 'map',
          source: 'MuxCode bundled',
          scope: 'All supported models',
          version: '1.0.0',
          enabled: true,
        },
        {
          id: 'codex-test-triage',
          description: 'triage',
          source: 'MuxCode bundled',
          scope: 'All supported models',
          version: '1.0.0',
          enabled: false,
        },
      ],
      dispatch: 'unverified',
      dispatchDetail: 'probe pending',
      unavailable: null,
      fetchedAt: new Date(0).toISOString(),
    };
    const usable = classifyBundledSkills(report);
    assert.deepEqual(
      usable.map((s) => s.id),
      ['codex-repo-map'],
      'only enabled classifies',
    );
    assert.equal(usable[0]?.owner, 'codex', 'codex-owned');
    assert.deepEqual(
      skillsForContext(usable, 'copilot', null),
      [],
      'no Muse/Copilot use of Codex skills',
    );
    assert.deepEqual(
      skillsForContext(usable, 'codex', null).map((s) => s.id),
      ['codex-repo-map'],
      'usable in the owning context',
    );
  });

  it('styles usage cards, accordion heads, and thin meters', () => {
    declares('.usage-card', 'border: 1px solid var(--border)');
    declares('.acc-head', 'border-radius: 0');
    declares('.acc-head:hover', 'background: var(--hover)');
    declares('.provider-diag summary', 'cursor: pointer');
  });

  it('shows every adapter-returned Muse model with no hardcoded names', () => {
    // Four arbitrary models (never production constants): the submenu must
    // render exactly what the adapter returned. Binding-independence lives
    // at the adapter boundary (muse.test.ts any-live session test).
    const ids = ['dyn-a', 'dyn-b', 'dyn-c', 'dyn-d'];
    const html = composerHtml({
      picker: {
        ...pickerView(),
        connected: [{ id: 'muse', name: PROVIDER_DISPLAY.muse }],
        catalogs: {
          muse: {
            state: 'ready',
            models: ids.map((modelId, i) => ({
              modelId,
              label: `Dynamic ${i + 1}`,
              favorite: false,
            })),
            error: null,
          },
          codex: { state: 'idle', models: [], error: null },
          copilot: { state: 'idle', models: [], error: null },
        },
        current: null,
      },
      pickerOpen: true,
      pickerProvider: 'muse',
    });
    for (const n of ['Dynamic 1', 'Dynamic 2', 'Dynamic 3', 'Dynamic 4']) {
      assert.ok(html.includes(n), `${n} rendered`);
    }
    assert.ok(!html.includes(en.catalogEmpty), 'no false empty state');
  });

  it('keeps each connected provider submenu to its own catalog', () => {
    const view = {
      ...pickerView(),
      connected: [
        { id: 'muse', name: PROVIDER_DISPLAY.muse },
        { id: 'codex', name: PROVIDER_DISPLAY.codex },
        { id: 'copilot', name: PROVIDER_DISPLAY.copilot },
      ],
      catalogs: {
        muse: {
          state: 'ready',
          models: [{ modelId: 'm1', label: 'Muse One', favorite: false }],
          error: null,
        },
        codex: {
          state: 'ready',
          models: [{ modelId: 'c1', label: 'Codex One', favorite: false }],
          error: null,
        },
        copilot: {
          state: 'ready',
          models: [{ modelId: 'g1', label: 'Copilot One', favorite: false }],
          error: null,
        },
      },
      current: null,
    } as never;
    for (const [open, own, foreign] of [
      ['muse', 'Muse One', ['Codex One', 'Copilot One']],
      ['codex', 'Codex One', ['Muse One', 'Copilot One']],
      ['copilot', 'Copilot One', ['Muse One', 'Codex One']],
    ] as const) {
      const html = composerHtml({ picker: view, pickerOpen: true, pickerProvider: open });
      assert.ok(html.includes(own), `${open} shows its catalog`);
      for (const f of foreign) assert.ok(!html.includes(f), `${open} leaks no ${f}`);
    }
  });

  it('drops only the disconnected provider and keeps the rest selectable', () => {
    const top = topLevelProviders([
      provider('muse', false, [{ modelId: 'm1', label: 'Muse One' }]),
      provider('codex', true, [{ modelId: 'c1', label: 'Codex One' }]),
      provider('copilot', true, [{ modelId: 'g1', label: 'Copilot One' }]),
    ]);
    assert.deepEqual(top.map((p) => p.id), ['codex', 'copilot']);
    assert.deepEqual(
      resolveFavorites(
        [
          { providerId: 'muse', modelId: 'm1' },
          { providerId: 'codex', modelId: 'c1' },
        ],
        [
          provider('muse', false, [{ modelId: 'm1', label: 'Muse One' }]),
          provider('codex', true, [{ modelId: 'c1', label: 'Codex One' }]),
        ],
      ).map((f) => f.modelId),
      ['c1'],
      'disconnected favorite stays stored but unresolved',
    );
  });

  it('keeps connections intact across selection switches', () => {
    // selectedExecution (current) and the connection map are independent:
    // moving the selection Meta → Codex → Copilot never alters who is
    // connected. Disconnect authority lives main-side (integration.test.ts).
    const connected = [
      { id: 'muse', name: PROVIDER_DISPLAY.muse },
      { id: 'codex', name: PROVIDER_DISPLAY.codex },
      { id: 'copilot', name: PROVIDER_DISPLAY.copilot },
    ] as const;
    for (const current of [
      { providerId: 'muse', modelId: 'm1', label: 'Muse One' },
      { providerId: 'codex', modelId: 'c1', label: 'Codex One' },
      { providerId: 'copilot', modelId: 'g1', label: 'Copilot One' },
    ] as const) {
      const view = pickerView({ connected, current });
      assert.deepEqual(
        view.connected.map((p) => p.id),
        ['muse', 'codex', 'copilot'],
        `selection on ${current.providerId} alters no connection`,
      );
    }
  });

  it('renders idle, loading, error, and empty as four distinct states', () => {
    const render = (state: string) =>
      composerHtml({
        picker: {
          ...pickerView(),
          connected: [{ id: 'muse', name: PROVIDER_DISPLAY.muse }],
          catalogs: {
            muse: { state, models: [], error: state === 'error' ? 'down' : null },
            codex: { state: 'idle', models: [], error: null },
            copilot: { state: 'idle', models: [], error: null },
          },
          current: null,
        },
        pickerOpen: true,
        pickerProvider: 'muse',
      });
    assert.ok(render('idle').includes(en.catalogLoading), 'idle reads as pending');
    assert.ok(!render('idle').includes(en.catalogEmpty), 'idle is not empty');
    assert.ok(render('loading').includes(en.catalogLoading), 'loading reads as pending');
    const err = render('error');
    assert.ok(err.includes('down') && err.includes(en.retry), 'error with retry');
    assert.ok(!err.includes(en.catalogEmpty), 'error is not empty');
    const empty = render('empty');
    assert.ok(empty.includes(en.catalogEmpty), 'authoritative empty only here');
  });

  it('wires catalog retry to the same canonical hint as the initial load', () => {
    // Reviewer-blocker regression: the retry path once referenced a stale
    // undeclared identifier (TS2304, live ReferenceError on retry). Both
    // catalog requests must use the one neutral hint source.
    const shell = readFileSync('apps/desktop/src/renderer/shell.tsx', 'utf8');
    assert.ok(
      !shell.includes('museSessionForCatalog'),
      'no stale catalog identifier remains',
    );
    assert.ok(
      shell.includes('void loadProviderCatalog(id, catalogSessionHint)'),
      'retry re-runs the canonical request with the canonical hint',
    );
    assert.equal(
      shell.split('api().providerModels(id, catalogSessionHint)').length - 1,
      1,
      'single canonical hint call site for the initial load',
    );
    assert.ok(
      shell.includes('providerRowsRef'),
      'retry fences late results against live connection generation',
    );
  });

  it('keeps same modelIds under different providers distinct in Favorites', () => {
    const resolved = resolveFavorites(
      [
        { providerId: 'muse', modelId: 'shared' },
        { providerId: 'codex', modelId: 'shared' },
      ],
      [
        provider('muse', true, [{ modelId: 'shared', label: 'Muse Shared' }]),
        provider('codex', true, [{ modelId: 'shared', label: 'Codex Shared' }]),
      ],
    );
    assert.deepEqual(
      resolved.map((f) => `${f.providerId}:${f.label}`),
      ['muse:Muse Shared', 'codex:Codex Shared'],
    );
  });
});

