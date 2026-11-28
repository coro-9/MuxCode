// Conversation-open route law (beta.12.7): a committed conversation row is a
// canonical navigation action from ANY sidebar-visible route. The pure law is
// unit-tested here; the real click matrix (T1-T8) is proven on the installed
// app via CDP because node tests have no DOM event loop.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationOpenRoute, type MainRoute } from './chat-open.js';

const SRC = resolve('apps/desktop/src/renderer');
const SHELL = readFileSync(join(SRC, 'shell.tsx'), 'utf8');

const routes: MainRoute[] = [
  { name: 'chat' },
  { name: 'projects' },
  { name: 'plugins' },
  { name: 'inspect' },
  { name: 'settings', section: 'general', returnKey: 'profile-trigger' },
];

describe('conversation-open route law', () => {
  it('lands on the chat route from every main-shell route', () => {
    for (const from of routes) {
      assert.deepEqual(
        conversationOpenRoute(from),
        { name: 'chat' },
        `open from ${from.name} must navigate to chat`,
      );
    }
  });

  it('is owned by the canonical openConversation, not per-page logic', () => {
    // The open function applies the transition itself; no page may duplicate
    // "if route == plugins then navigate" special-casing.
    assert.ok(
      SHELL.includes('setRoute(conversationOpenRoute(route))'),
      'openConversation must own the route transition',
    );
    // Both sidebar row surfaces (project groups + projectless Chats section)
    // funnel through the same openConversation owner.
    const openCalls = SHELL.match(/openConversation\(c\.id/g) ?? [];
    assert.ok(
      openCalls.length >= 3,
      'project-bound and projectless rows share the canonical open owner',
    );
    // No route may re-implement conversation navigation.
    assert.ok(
      !/route\.name === 'plugins'[^\n]*openConversation/.test(SHELL),
      'no plugins-route special-casing of conversation open',
    );
  });
});
