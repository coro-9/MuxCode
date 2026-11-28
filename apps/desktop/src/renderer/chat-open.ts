// Canonical conversation-open navigation law (beta.12.7): opening a committed
// conversation is a route transition owned by the open function, not by each
// page. Any main-shell route that keeps the sidebar visible (Plugins,
// Cross-Review, chat itself) must land on the chat transcript when a
// conversation row is clicked. Pure so the law is unit-testable without a DOM.

import type { SettingsSection } from './settings-registry.js';

export type MainRoute =
  | { name: 'chat' }
  | { name: 'projects' }
  | { name: 'plugins' }
  | { name: 'inspect' }
  | { name: 'settings'; section: SettingsSection; returnKey: string };

/**
 * The route a committed-conversation open must land on. From ANY current
 * route — Plugins, Cross-Review, chat, or a future sidebar route — the
 * answer is always the canonical chat transcript route. Selection,
 * hydration, and project resolution are owned by openConversation; this
 * function owns only the route transition law.
 */
export function conversationOpenRoute(_current: MainRoute): MainRoute {
  return { name: 'chat' };
}
