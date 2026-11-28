// Registry view helpers: pure ordering/search/canonicalization over the
// project registry. CRYPTO-FREE on purpose: the Electron renderer imports
// this module directly (`@muse-code-desktop/domain/registry-views`), and
// the browser bundle must never pull node:crypto (see projects.ts).
// Only `import type` from projects.js here — any runtime import would leak
// node:crypto into the renderer bundle and fail the packaging gate.

import type {
  ConversationEntry,
  ProjectEntry,
} from './projects.js';

/**
 * Minimal structural view both domain registries and bridge snapshots
 * satisfy (bridge snapshots lack the domain `version` field).
 */
export interface RegistryView {
  readonly projects: readonly ProjectEntry[];
  readonly conversations: readonly ConversationEntry[];
}

/**
 * Projectless conversations (New Chat): general chat with no project
 * attached. No Project entry is created; project tools are unavailable
 * for that turn and project-root operations report PROJECT_REQUIRED.
 * The local backend keeps its historical 'muxboost-no-project' sentinel.
 * This module stays crypto-free so the renderer can import it directly.
 */
export const PROJECTLESS_PROJECT_ID = 'no-project';
export const LOCAL_PROJECTLESS_PROJECT_ID = 'muxboost-no-project';

/** True for any projectless conversation, local or cloud. */
export function isProjectlessConversation(
  c: { readonly projectId?: unknown } | null | undefined,
): boolean {
  return (
    c?.projectId === PROJECTLESS_PROJECT_ID ||
    c?.projectId === LOCAL_PROJECTLESS_PROJECT_ID
  );
}

/**
 * Normalize separators for drive paths and remove trailing separators while
 * preserving filesystem roots. Non-Windows paths retain their case.
 */
export function canonicalProjectPath(windowsPath: string): string {
  const path = windowsPath.trim();
  if (/^[a-z]:[\\/]/i.test(path)) {
    const parts: string[] = [];
    for (const part of path.slice(3).split(/[\\/]+/)) {
      if (part === '..') parts.pop();
      else if (part !== '' && part !== '.') parts.push(part);
    }
    return `${path[0]!.toUpperCase()}:\\${parts.join('\\')}`;
  }
  return path.replace(/[\\/]+$/, '') || (path.startsWith('/') ? '/' : '');
}

/** Existing entry for a folder, if any (focus instead of duplicating). */
export function findProjectByPath(
  reg: RegistryView, windowsPath: string,
): ProjectEntry | null {
  const want = canonicalProjectPath(windowsPath);
  if (want === '') return null;
  return reg.projects.find((p) => canonicalProjectPath(p.windowsPath) === want) ?? null;
}

/**
 * Sidebar order: pinned projects first, then recent; stable tie-break by ID
 * so reordering never disorients keyboard focus. Archived projects are
 * excluded unless requested (they live behind the Archive entry).
 */
export function orderedProjects(
  reg: RegistryView, includeArchived = false,
): ProjectEntry[] {
  return reg.projects
    .filter((p) => includeArchived || p.archivedAt === null)
    .sort((a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (b.lastOpenedAt < a.lastOpenedAt ? -1 : b.lastOpenedAt > a.lastOpenedAt ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

export function byPinnedRecent(
  a: ConversationEntry, b: ConversationEntry,
): number {
  return Number(b.pinned) - Number(a.pinned) ||
    ((b.lastActivityAt ?? b.updatedAt) < (a.lastActivityAt ?? a.updatedAt) ? -1 : (b.lastActivityAt ?? b.updatedAt) > (a.lastActivityAt ?? a.updatedAt) ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Visible conversations for a project (pinned first, then recent; stable
 * tie-break by ID so list updates never disorient keyboard focus).
 */
export function visibleConversations(
  reg: RegistryView, projectId: string, includeArchived = false,
): ConversationEntry[] {
  return reg.conversations
    .filter((c) => c.projectId === projectId && (includeArchived || !c.archived))
    .sort(byPinnedRecent);
}

/** Case-insensitive search over titles + message text (never archived). */
export function searchConversations(
  reg: RegistryView, projectId: string, query: string,
): ConversationEntry[] {
  const q = query.trim().toLowerCase();
  if (q === '') return visibleConversations(reg, projectId);
  return visibleConversations(reg, projectId).filter((c) =>
    c.title.toLowerCase().includes(q) ||
    c.messages.some((m) => m.text.toLowerCase().includes(q)),
  );
}

/**
 * Cross-project search (All projects / Archived scopes). Stale snapshots
 * must not open the wrong session: callers re-resolve IDs against a fresh
 * registry before opening.
 */
export function searchAllConversations(
  reg: RegistryView, query: string, includeArchived = false,
): ConversationEntry[] {
  const q = query.trim().toLowerCase();
  return reg.conversations
    .filter((c) => includeArchived || !c.archived)
    .filter((c) =>
      q === '' ||
      c.title.toLowerCase().includes(q) ||
      c.messages.some((m) => m.text.toLowerCase().includes(q)),
    )
    .sort(byPinnedRecent);
}

/**
 * Local default title: first 48 visible characters of the first message.
 * User-renamed titles are never overwritten by callers (no title-generation
 * model call). Empty input yields null so the caller keeps `Chat N`.
 */
export function defaultConversationTitle(firstMessage: string): string | null {
  const visible = firstMessage.replace(/\s+/g, ' ').trim().slice(0, 48).trim();
  return visible === '' ? null : visible;
}
