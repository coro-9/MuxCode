// beta.13.12 targeted tests: pinned Tabler Outline icon family (rail toggle
// pair + four project glyphs), MuxBot application mode markup, theme-aware
// GitHub/Sentry plugin marks, and the relocated rail toggle. Server markup
// plus pure-function checks; interactive legs run in the installed-app pass.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, IconButton } from './primitives.js';
import { Shell } from './shell.js';
import { MuxBotSurface } from './muxbot.js';
import { en } from './locales/en.js';
import { pluginLogoThemes, PLUGIN_LOGO_THEMES } from './plugins.js';
import {
  PROJECT_ICON_GLYPHS,
  LEGACY_PROJECT_ICON_GLYPHS,
} from './project-identity.js';
import type { PreloadApi } from '@muse-code-desktop/shared-contracts';
import type {
  AuthStatusReport,
  ConversationEntry,
  ProjectEntry,
} from '@muse-code-desktop/shared-contracts';
import type { AppPreferences } from '@muse-code-desktop/domain/preferences';

const noop = (): void => undefined;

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

const stubApi = (): PreloadApi => ({}) as unknown as PreloadApi;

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

function shellHtml(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    h(Shell, {
      api: stubApi,
      t: en,
      dir: 'ltr',
      prefs: PREFS,
      savePrefs: async () => undefined,
      initialSnap: {
        projects: [project('p1', 'Atlas')],
        conversations: [conv('c1', 'p1', 'Topic one')],
        drafts: {},
      },
      initialProjectId: 'p1',
      runtime: null,
      refreshStatus: async () => undefined,
      auth: AUTH,
      appVersion: '0.1.0',
      onSignOut: async () => undefined,
      onBounceToSignin: noop,
      onConnections: noop,
      onModeChange: noop,
      ...overrides,
    } as never),
  );
}

// ── §08/§09: pinned Tabler Outline family ───────────────────────────────

describe('beta.13.12 pinned Tabler Outline icons', () => {
  const OFFICIAL: ReadonlyArray<readonly [string, string]> = [
    // name → a path-d substring that only exists in the official v3.46.0 file
    ['sidebar-collapse', 'M15 10l-2 2l2 2'],
    ['sidebar-expand', 'M14 10l2 2l-2 2'],
    ['proj-git-branch', 'M14 14l3 -3l3 3'],
    ['proj-world', 'M3.6 9h16.8'],
    ['proj-device-mobile', 'M11 4h2'],
    ['proj-bug', 'M12 20l0 -6'],
  ];

  it('renders the six pinned glyphs from the 24×24 Tabler grid', () => {
    for (const [name, d] of OFFICIAL) {
      const html = renderToStaticMarkup(
        h(Icon, { name: name as never }),
      );
      assert.ok(html.includes('viewBox="0 0 24 24"'), `${name} on 24×24 grid`);
      assert.ok(html.includes(d), `${name} carries official geometry (${d})`);
    }
  });

  it('honors the requested 1.25 reference stroke on the toggle pair', () => {
    const collapse = renderToStaticMarkup(
      h(Icon, { name: 'sidebar-collapse', size: 22, strokeWidth: 1.25 }),
    );
    assert.ok(collapse.includes('stroke-width="1.25"'), 'stroke 1.25 rendered');
    assert.ok(collapse.includes('width="22"'), '22px size rendered');
    const expand = renderToStaticMarkup(
      h(Icon, { name: 'sidebar-expand', size: 22, strokeWidth: 1.25 }),
    );
    assert.ok(expand.includes('stroke-width="1.25"'));
  });

  it('IconButton forwards icon size and stroke overrides', () => {
    const html = renderToStaticMarkup(
      h(IconButton, {
        icon: 'sidebar-collapse',
        label: 'x',
        iconSize: 22,
        iconStrokeWidth: 1.25,
      }),
    );
    assert.ok(html.includes('stroke-width="1.25"'));
    assert.ok(html.includes('width="22"'));
  });

  it('maps the four marked project identities to the pinned Tabler glyphs', () => {
    assert.equal(PROJECT_ICON_GLYPHS.git, 'proj-git-branch');
    assert.equal(PROJECT_ICON_GLYPHS.web, 'proj-world');
    assert.equal(PROJECT_ICON_GLYPHS.mobile, 'proj-device-mobile');
    assert.equal(PROJECT_ICON_GLYPHS.bug, 'proj-bug');
    // Legacy globe identity keeps its saved id and follows the same mark.
    assert.equal(LEGACY_PROJECT_ICON_GLYPHS.globe, 'proj-world');
    // Unmarked identities stay on the established family — no global swap.
    assert.equal(PROJECT_ICON_GLYPHS.folder, 'folder');
    assert.equal(PROJECT_ICON_GLYPHS.code, 'code');
    assert.equal(PROJECT_ICON_GLYPHS.terminal, 'terminal');
    assert.equal(PROJECT_ICON_GLYPHS.launch, 'rocket');
  });
});

// ── §07: relocated rail toggle ──────────────────────────────────────────

describe('beta.13.12 relocated rail toggle', () => {
  it('lives in the main-content header band, not the rail brand', () => {
    const html = shellHtml();
    const convTop = html.slice(
      html.indexOf('conv-top'),
      html.indexOf('conv-top') + 1200,
    );
    assert.ok(
      convTop.includes('sidebar-collapse-trigger'),
      'toggle inside .conv-top',
    );
    assert.ok(
      convTop.includes(en.collapseSidebar),
      'expanded state offers Collapse',
    );
    // The brand row keeps only mark, name, archive, search.
    const brand = html.slice(html.indexOf('class="brand"'), html.indexOf('class="brand"') + 2200);
    assert.ok(!brand.includes('sidebar-collapse-trigger'), 'no toggle in rail brand');
    assert.ok(brand.includes('archive-trigger'), 'archive still in brand');
    assert.ok(brand.includes('search-trigger'), 'search still in brand');
  });

  it('renders the pinned collapse glyph at 22px / 1.25 in the header', () => {
    const html = shellHtml();
    const convTop = html.slice(
      html.indexOf('conv-top'),
      html.indexOf('conv-top') + 1200,
    );
    assert.ok(convTop.includes('stroke-width="1.25"'), 'reference stroke');
    assert.ok(convTop.includes('M15 10l-2 2l2 2'), 'collapse glyph geometry');
  });
});

// ── §02: theme-aware plugin marks ───────────────────────────────────────

describe('beta.13.12 plugin brand contrast', () => {
  it('ships official light+dark pairs for GitHub and Sentry', () => {
    assert.deepEqual(PLUGIN_LOGO_THEMES.github, {
      light: 'brand/github-light.svg',
      dark: 'brand/github-dark.svg',
    });
    assert.deepEqual(PLUGIN_LOGO_THEMES.sentry, {
      light: 'brand/sentry-light.svg',
      dark: 'brand/sentry-dark.svg',
    });
    assert.deepEqual(pluginLogoThemes('github'), PLUGIN_LOGO_THEMES.github);
    assert.deepEqual(pluginLogoThemes('sentry'), PLUGIN_LOGO_THEMES.sentry);
    assert.equal(pluginLogoThemes('gitlab'), null, 'single-mark connectors unchanged');
  });

  it('paints the dark-card variant under BOTH dark themes (beta.13.13 IR-03)', () => {
    // hc-dark ships a pure-black surface: the light-card marks (black
    // Invertocat / #181225 Sentry glyph) would paint dark-on-dark. The
    // stylesheet must name hc-dark for the dark variant and exclude it
    // from the light variant — the sibling .provider-mark rule already
    // follows this pattern.
    // Bundled test runs at repo root — same convention as tokens.test.ts.
    const css = readFileSync(
      join(resolve('apps/desktop/src/renderer'), 'styles.css'),
      'utf8',
    );
    assert.ok(
      /\[data-theme="hc-dark"\]\s+\.plugin-logo-theme\.plugin-logo-dark/.test(css),
      'hc-dark selects the dark-card variant',
    );
    assert.ok(
      /:not\(\[data-theme="dark"\]\):not\(\[data-theme="hc-dark"\]\)\s+\.plugin-logo-theme\.plugin-logo-light/.test(
        css,
      ),
      'light variant excludes hc-dark',
    );
  });
});

// ── §05/§06: disclosure exact-label law (beta.13.13 IR-01/IR-02) ────────

describe('beta.13.12 disclosure exact labels', () => {
  const topLevel = (n: number): ConversationEntry[] =>
    Array.from({ length: n }, (_, i) =>
      conv(`t${i}`, 'no-project', `Top ${i}`),
    );

  it('global Show more carries NO remaining-count number', () => {
    const html = shellHtml({
      initialSnap: {
        projects: [],
        conversations: topLevel(9),
        drafts: {},
      },
      initialProjectId: null,
    });
    const toggle = html.match(
      /<button[^>]*disclosure-toggle[\s\S]{0,800}?<\/button>/,
    )?.[0];
    assert.ok(toggle !== undefined, 'global disclosure control rendered');
    assert.ok(!toggle.includes('older-count'), 'no count element rendered');
    assert.ok(toggle.includes(en.showMore), 'Show more text present');
    const text = toggle.replace(/<[^>]+>/g, '').trim();
    assert.equal(text, en.showMore, `visible text is exactly "${en.showMore}"`);
  });

  it('project Show more carries NO parenthesized count', () => {
    const html = shellHtml({
      initialSnap: {
        projects: [project('p1', 'Atlas')],
        conversations: Array.from({ length: 7 }, (_, i) =>
          conv(`pc${i}`, 'p1', `Proj ${i}`),
        ),
        drafts: {},
      },
      initialProjectId: 'p1',
    });
    const toggles =
      html.match(/<button[^>]*disclosure-toggle[\s\S]{0,600}?<\/button>/g) ??
      [];
    assert.ok(toggles.length >= 1, 'project disclosure control rendered');
    for (const t of toggles) {
      const text = t.replace(/<[^>]+>/g, '').trim();
      assert.ok(
        text === en.showMore || text === en.showLess,
        `visible text is exactly Show more/Show less: ${JSON.stringify(text)}`,
      );
    }
  });
});

// ── §11–§16: MuxBot application mode ────────────────────────────────────

describe('beta.13.12 MuxBot application mode', () => {
  it('renders the isolated MuxBot scene from the same mounted Shell', () => {
    const html = shellHtml({ appMode: 'muxbot' });
    assert.ok(html.includes('muxbot-shell'), 'muxbot shell present');
    assert.ok(html.includes('data-app-mode="muxbot"'), 'mode marked');
    assert.ok(html.includes('muxbot-stage'), 'dedicated stage surface');
    assert.ok(html.includes(en.appMuxBot), 'MuxBot brand name');
    assert.ok(html.includes(en.muxBotStageNote), 'stage note');
    // Minimal rail: no nav list, no chats, no projects — but the same
    // pinned footer contract (Profile only).
    assert.ok(html.includes('muxbot-rail'), 'minimal muxbot rail');
    assert.ok(!html.includes('rail-nav'), 'no workbench nav in MuxBot');
    assert.ok(!html.includes('rail-chats'), 'no chat lists in MuxBot');
    assert.ok(html.includes('profile-trigger'), 'shared Profile entry');
    assert.ok(html.includes('mode-switch-trigger'), 'switch back to MuxCode');
    assert.ok(html.includes('MuxBot: Switch mode'), 'current mode and action announced at top');
  });

  it('does not render the workbench rail toggle or disclosure in MuxBot', () => {
    const html = shellHtml({ appMode: 'muxbot' });
    assert.ok(!html.includes('sidebar-collapse-trigger'), 'no rail toggle');
    assert.ok(!html.includes('disclosure-toggle'), 'no disclosure control');
  });

  it('MuxBot workspace reports background MuxCode work honestly', async () => {
    // The workspace is lazy: render the real component with a stub bridge so
    // the assertion exercises the shipped surface, not the load fallback.
    const Workspace = (await import('./muxbot/workspace.js')).default;
    (globalThis as Record<string, unknown>).window = { muxBot: {} };
    try {
      const busy = renderToStaticMarkup(
        h(Workspace, {
          t: en,
          codeRunning: true,
          approvalPending: true,
        }),
      );
      assert.ok(busy.includes(en.muxBotCodeRunning), 'running truth shown');
      assert.ok(busy.includes(en.muxBotApprovalWaiting), 'approval truth shown');
      assert.ok(busy.includes('mb-nav'), 'project navigator renders');
      assert.ok(busy.includes('mb-deck'), 'control deck renders');
      const idle = renderToStaticMarkup(
        h(Workspace, {
          t: en,
          codeRunning: false,
          approvalPending: false,
        }),
      );
      assert.ok(!idle.includes(en.muxBotCodeRunning), 'quiet when idle');
      assert.ok(!idle.includes(en.muxBotApprovalWaiting), 'quiet when idle');
      // The surface mounts no send/session/tool machinery — the only bridge
      // it can touch is the bounded window.muxBot API, so mode switching can
      // never initiate inference.
    } finally {
      delete (globalThis as Record<string, unknown>).window;
    }
  });

  it('keeps the workbench untouched when mode is muxcode', () => {
    const html = shellHtml({ appMode: 'muxcode' });
    assert.ok(!html.includes('muxbot-shell'), 'no muxbot scene');
    assert.ok(html.includes('rail-nav'), 'workbench nav intact');
    assert.ok(html.includes('mode-switch-trigger'), 'mode selector in brand');
  });
});
