// Beta.13.6 targeted tests: sidebar information architecture — fixed nav,
// bounded Recent Chats (4 + Older), protected Projects area, pinned footer —
// plus the New Chat / project active-indicator derivation. Server markup
// only (same harness as beta12-4-shell.test.tsx); interactive legs are
// covered by the installed-app acceptance pass.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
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

const DEFAULT_CONVS: ConversationEntry[] = [
  conv('c1', 'p1', 'Topic one', [
    { id: 'm1', role: 'user', text: 'hello', state: 'completed', at: 't' },
  ] as unknown as ConversationEntry['messages']),
];

function shellHtml(
  conversations: ConversationEntry[] = DEFAULT_CONVS,
  overrides: Record<string, unknown> = {},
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

const projectless = (n: number): ConversationEntry[] =>
  Array.from({ length: n }, (_, i) =>
    conv(`pc${i}`, 'no-project', `Loose ${i}`, [
      { id: `m${i}`, role: 'user', text: 'x', state: 'completed', at: 't' },
    ] as unknown as ConversationEntry['messages']),
  );

describe('beta.13.6 sidebar information architecture', () => {
  it('renders nav, recent chats, projects, footer in required order', () => {
    const html = shellHtml(projectless(6));
    const nav = html.indexOf('rail-nav');
    const chats = html.indexOf('rail-chats');
    const projects = html.indexOf('rail-projects');
    const footer = html.indexOf('rail-footer');
    for (const [name, i] of [['nav', nav], ['chats', chats], ['projects', projects], ['footer', footer]] as const) {
      assert.notEqual(i, -1, `${name} present`);
    }
    assert.ok(nav < chats, 'Recent Chats below the fixed nav');
    assert.ok(chats < projects, 'Recent Chats above Projects');
    assert.ok(projects < footer, 'Projects above the footer');
    assert.ok(html.indexOf('proj-groups') > projects, 'project list lives inside the projects area');
  });

  it('caps Recent Chats at four rows with one Show more disclosure control', () => {
    const html = shellHtml(projectless(7));
    const chatsSection = html.slice(
      html.indexOf('rail-chats'),
      html.indexOf('rail-projects'),
    );
    assert.equal(
      (chatsSection.match(/conv-row/g) ?? []).length,
      4,
      'exactly four visible recent rows',
    );
    assert.ok(chatsSection.includes('disclosure-toggle'), 'Show more control present');
    assert.ok(chatsSection.includes(en.showMore), 'Show more label');
    // beta.13.13 (IR-01): no remaining-count number on the control.
    assert.ok(!chatsSection.includes('older-count'), 'no count element');
    // beta.13.12: the old subsectioned Older Chats design is gone entirely.
    assert.ok(!chatsSection.includes('older-toggle'), 'no Older Chats toggle');
    assert.ok(!chatsSection.includes(en.olderChats), 'no Older Chats label');
    assert.ok(!chatsSection.includes('older-chats'), 'no older subsection list');
    // Every chat still exists in the model — nothing dropped by the cap.
    assert.ok(chatsSection.includes('Loose 0'), 'newest visible');
  });

  it('shows no disclosure control at exactly four top-level chats', () => {
    const html = shellHtml(projectless(4));
    const chatsSection = html.slice(
      html.indexOf('rail-chats'),
      html.indexOf('rail-projects'),
    );
    assert.equal((chatsSection.match(/conv-row/g) ?? []).length, 4);
    assert.ok(!chatsSection.includes('disclosure-toggle'), 'no control needed');
  });

  it('project conversations never count toward the four-item recent cap', () => {
    const html = shellHtml([
      ...projectless(5),
      ...Array.from({ length: 6 }, (_, i) => conv(`q${i}`, 'p1', `Proj ${i}`)),
    ]);
    const chatsSection = html.slice(
      html.indexOf('rail-chats'),
      html.indexOf('rail-projects'),
    );
    assert.equal((chatsSection.match(/conv-row/g) ?? []).length, 4);
    // One chat remains behind the disclosure control; its label is exactly
    // "Show more" — no remaining-count number (beta.13.13 IR-01).
    const ctl = chatsSection.match(
      /<button[^>]*disclosure-toggle[\s\S]{0,600}?<\/button>/,
    )?.[0] ?? '';
    assert.ok(ctl.length > 0, 'disclosure control rendered');
    assert.equal(ctl.replace(/<[^>]+>/g, '').trim(), en.showMore);
  });

  it('keeps only Account in the pinned footer and mode selection in the brand', () => {
    const html = shellHtml(projectless(9));
    const footer = html.slice(html.indexOf('rail-footer'));
    assert.ok(footer.includes('profile-trigger'), 'Account/Profile in footer');
    // The development patch relocates mode selection to the brand.
    assert.ok(!footer.includes('mode-switch-trigger'), 'no mode switch in footer');
    assert.ok(html.slice(0, html.indexOf('rail-nav')).includes('mode-switch-trigger'), 'mode selector in brand');
    assert.ok(
      html.indexOf('rail-footer') > html.indexOf('proj-groups'),
      'footer renders after the project list',
    );
  });

  it('does not activate the Projects route while a chat surface is visible', () => {
    const html = shellHtml();
    const projectsBtn = html.slice(
      html.indexOf('data-nav="projects"') - 220,
      html.indexOf('data-nav="projects"'),
    );
    assert.ok(!projectsBtn.includes('rail-nav-item active'), 'Projects is an independent route');
    const newChatBtn = html.slice(
      html.indexOf('data-nav="new-chat"') - 220,
      html.indexOf('data-nav="new-chat"'),
    );
    assert.ok(
      !newChatBtn.includes('rail-nav-item active'),
      'New Chat not active without a visible draft',
    );
  });

  // beta.13.14 (ER-02): collapsed rail must keep recognizable nav icons —
  // the icon wrapper (.icon span from <Icon/>) is structurally distinct from
  // the text label (.nav-label), so the collapsed CSS can hide ONLY the text.
  it('COL: nav buttons carry a distinct .icon and .nav-label (collapsed CSS cannot blank icons)', () => {
    const html = shellHtml();
    for (const nav of ['new-chat', 'projects', 'plugins', 'inspect', 'muxbot']) {
      const btn = html.slice(
        html.indexOf(`data-nav="${nav}"`) - 1400,
        html.indexOf(`data-nav="${nav}"`) + 1600,
      );
      assert.ok(
        /<span class="icon"/.test(btn),
        `${nav} keeps an .icon wrapper distinct from its label`,
      );
      assert.ok(
        btn.includes('class="nav-label"'),
        `${nav} text label carries .nav-label`,
      );
    }
    // Nav order: new-chat, projects, plugins, inspect, muxbot (V1 — the
    // single personal-agent entry; internal bots never join the main rail).
    const order = ['new-chat', 'projects', 'plugins', 'inspect', 'muxbot'].map((n) =>
      html.indexOf(`data-nav="${n}"`),
    );
    for (let i = 1; i < order.length; i++)
      assert.ok(order[i] > order[i - 1], 'nav order preserved');
  });

  it('COL: collapsed CSS hides only .nav-label, never every direct span', () => {
    const css = readFileSync('apps/desktop/src/renderer/styles.css', 'utf8');
    assert.ok(
      css.includes('.rail.rail-collapsed .rail-nav-item > .nav-label'),
      'collapsed rule targets the text label explicitly',
    );
    assert.ok(
      !css.includes('.rail.rail-collapsed .rail-nav-item > span'),
      'the broad > span rule that hid icon wrappers is gone',
    );
    assert.ok(
      css.includes('width: 54px'),
      '54px collapsed width preserved',
    );
  });

  it('marks the selected project row active and renders the collapse trigger', () => {
    const html = shellHtml(DEFAULT_CONVS, { initialProjectId: 'p2' });
    // beta.13.12 §07: the toggle lives in the persistent main-content
    // header band (.conv-top), not the rail brand row.
    const convTop = html.slice(html.indexOf('conv-top'), html.indexOf('conv-top') + 900);
    assert.ok(convTop.includes('sidebar-collapse-trigger'), 'collapse control in main header');
    const p2row = html.slice(
      html.indexOf('data-row-id="project-p2"') - 1400,
      html.indexOf('data-row-id="project-p2"'),
    );
    assert.ok(p2row.includes('proj-row active'), 'selected project row active');
  });
});
