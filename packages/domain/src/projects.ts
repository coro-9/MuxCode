// Project registry + conversation management (pure, framework-free).
// View helpers (ordering/search) live in registry-views.ts (crypto-free
// for the renderer bundle) and are re-exported here for compatibility.
// One registry owns many projects; each project owns many conversations.
// Auth stays account/runtime scoped (never duplicated per project); every
// mutation is attributable by project/session identifiers, never by a
// mutable global. Removing a project NEVER deletes files — it only drops
// the app's references.

import { randomUUID } from 'node:crypto';
import {cleanMessageAttachments,type MessageAttachmentReceipt,cleanReasoning,cleanReasoningReceipt,type ScopedReasoningSelection,type ReasoningReceipt} from '@muse-code-desktop/shared-contracts';
import { sanitizeOwnedTools, cleanResponseOrigin, type ResponseOrigin, type ResponseRating, type OwnedToolActivity } from '@muse-code-desktop/shared-contracts';
import { LOCAL_PROJECTLESS_PROJECT_ID, PROJECTLESS_PROJECT_ID, canonicalProjectPath, findProjectByPath } from './registry-views.js';

export const REGISTRY_VERSION = 1;

/** Durability ceilings for persisted transcripts/drafts. */
export const MAX_MESSAGES_PER_CONVERSATION = 200;
export const MAX_MESSAGE_CHARS = 20_000;
export const MAX_DRAFT_CHARS = 100_000;

export interface ChatMessage {
  /** Local display only. 1.0.2 shared-provider text lacks connector provenance. */
  readonly localOnlyHistory?: 'legacy';
  readonly attachmentReceipts?:readonly MessageAttachmentReceipt[];
  readonly reasoningReceipt?:ReasoningReceipt;
  readonly responseOrigin?: ResponseOrigin;
  readonly id?: string;
  readonly work?: readonly OwnedToolActivity[];
  readonly role: 'user' | 'assistant' | 'status';
  readonly text: string;
  readonly state: string;
  readonly at: string;
}

/**
 * Curated project icon catalog, UX3 5A (21 choices, 7x3 picker grid).
 * Stored as IDs, never raw SVG. The picker offers ICON_CHOICES only;
 * PROJECT_ICONS additionally accepts legacy V2 IDs so supported old
 * values load and save without destructive migration (N10).
 */
export const PROJECT_ICON_CHOICES = [
  'folder', 'code', 'terminal', 'web', 'server', 'database', 'cube',
  'layers', 'git', 'package', 'mobile', 'desktop', 'game', 'robot',
  'intelligence', 'lab', 'book', 'document', 'design', 'shield', 'launch',
] as const;

/** Pre-UX3 icon IDs: valid in storage, rendered via the legacy glyph map. */
export const LEGACY_PROJECT_ICONS = [
  'globe', 'spark', 'flask', 'puzzle', 'gamepad', 'camera', 'wrench', 'chart',
] as const;

export const PROJECT_ICONS = [...PROJECT_ICON_CHOICES, ...LEGACY_PROJECT_ICONS,
  'bug', 'bolt', 'star', 'lock', 'cloud',
] as const;

export type ProjectIconId = (typeof PROJECT_ICONS)[number];

export type ProjectIconChoice = (typeof PROJECT_ICON_CHOICES)[number];

export function isProjectIconChoice(v: unknown): v is ProjectIconChoice {
  return typeof v === 'string' && (PROJECT_ICON_CHOICES as readonly string[]).includes(v);
}

/**
 * Curated project color families, UX3 5A (16 choices, 8x2 swatch grid).
 * PROJECT_COLORS additionally accepts legacy V2 tokens without data loss.
 */
export const PROJECT_COLOR_CHOICES = [
  'slate', 'blue', 'indigo', 'violet', 'purple', 'plum', 'pink',
  'ruby', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan',
] as const;

/** Pre-UX3 color tokens: valid in storage, mapped to existing tokens. */
export const LEGACY_PROJECT_COLORS = ['rose', 'neutral'] as const;

export const PROJECT_COLORS = [...PROJECT_COLOR_CHOICES, ...LEGACY_PROJECT_COLORS] as const;

export type ProjectColorToken = (typeof PROJECT_COLORS)[number] | `#${string}`;

export type ProjectColorChoice = (typeof PROJECT_COLOR_CHOICES)[number];

export function isProjectColorChoice(v: unknown): v is ProjectColorChoice {
  return typeof v === 'string' && (PROJECT_COLOR_CHOICES as readonly string[]).includes(v);
}

export function isProjectIconId(v: unknown): v is ProjectIconId {
  return typeof v === 'string' && (PROJECT_ICONS as readonly string[]).includes(v);
}

export function isProjectColorToken(v: unknown): v is ProjectColorToken {
  return typeof v === 'string' &&
    ((PROJECT_COLORS as readonly string[]).includes(v) || /^#[0-9a-f]{6}$/i.test(v));
}

export interface ProjectEntry {
  readonly id: string;
  /** Display label (renamable without touching the folder). */
  readonly label: string;
  /** Canonical Windows path — display + File Explorer authority. */
  readonly windowsPath: string;
  /** Last proven serving distro (hint; re-resolved at session open). */
  readonly distro?: string;
  /** Last proven host path (hint; re-resolved at session open). */
  readonly runtimePath?: string;
  readonly pinned: boolean;
  /** Curated identity glyph (defaults to folder on migration). */
  readonly iconId: ProjectIconId;
  /** Curated accent cue (defaults to neutral on migration). */
  readonly colorToken: ProjectColorToken;
  /** Archive timestamp; null = active. Archive hides, never deletes. */
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly lastOpenedAt: string;
}

/**
 * Canonical persisted product approval mode (beta.12.1). The single
 * conversation/session-facing source of truth for the unified three-mode
 * menu (Full Access / Ask for approval / Approve for me) across OpenAI,
 * GitHub, and MU-1. Absent (legacy rows) reads as 'ask'. Renderer-only
 * state and adapter in-memory maps are runtime caches, never the source.
 */
export type ConversationApprovalMode = 'ask' | 'scoped-auto' | 'full';

export function isConversationApprovalMode(
  v: unknown,
): v is ConversationApprovalMode {
  return v === 'ask' || v === 'scoped-auto' || v === 'full';
}

export function cleanApprovalMode(v: unknown): ConversationApprovalMode | undefined {
  return isConversationApprovalMode(v) ? v : undefined;
}

export interface ConversationEntry {
  readonly legacyContext?: true;
  readonly reasoning?:ScopedReasoningSelection;
  readonly localBackend?: { readonly kind: 'muxboost-local'; readonly modelId: 'high'; readonly threadId: string };
  /** Local response feedback; transcript saves do not overwrite this map. */
  readonly responseRatings?: Readonly<Record<string,ResponseRating>>;
  readonly id: string;
  readonly projectId: string;
  /** Persisted unified approval mode; absent means legacy row → 'ask'. */
  readonly approvalMode?: ConversationApprovalMode;
  readonly title: string;
  /** Official host session ID for resume (absent until first opened). */
  readonly hostSessionId?: string;
  /** Meta replay recovery is additive; original native logs remain addressable. */
  readonly metaResume?: { readonly previousHostSessionIds: readonly string[]; readonly seedPending: boolean };
  /** App-owned provider routing; absent means legacy Meta Muse. Preserve future records. */
  readonly provider?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Sidebar recency: new visible user turns only; metadata never advances it. */
  readonly lastActivityAt?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly messages: readonly ChatMessage[];
  /** Local attachment references (delivery proven in SLICE 06). */
  readonly attachments: readonly string[];
  /** Last read cursor for the activity inbox (used in SLICE 10). */
  readonly lastReadAt?: string;
}

export interface ProjectRegistry {
  readonly providerContextVersion?: 1;
  readonly version: 1;
  readonly projects: readonly ProjectEntry[];
  readonly conversations: readonly ConversationEntry[];
  readonly drafts: Readonly<Record<string, string>>;
  readonly draftRevisions?: Readonly<Record<string, number>>;
}

export function blankRegistry(): ProjectRegistry {
  return { version: 1, providerContextVersion: 1, projects: [], conversations: [], drafts: {} };
}

function now(): string {
  return new Date().toISOString();
}
const LEGACY_DATE = '1970-01-01T00:00:00.000Z';
function savedDate(value: unknown, fallback = LEGACY_DATE): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : fallback;
}

function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.slice(0, max);
  return t.length > 0 ? t : null;
}

function cleanResponseRatings(value:unknown,messages:readonly ChatMessage[]):Readonly<Record<string,ResponseRating>>|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const rows=Object.entries(value).filter(([id,rating])=>id.length<=256&&(rating==='positive'||rating==='negative')&&messages.some(m=>m.id===id&&m.role==='assistant')).slice(-MAX_MESSAGES_PER_CONVERSATION);
  return rows.length?Object.fromEntries(rows) as Record<string,ResponseRating>:undefined;
}
/** Feedback is local metadata and never advances the conversation's activity key. */
export function rateResponse(reg:ProjectRegistry,conversationId:string,messageId:string,rating:ResponseRating|null):ProjectRegistry {
  if(rating!==null&&rating!=='positive'&&rating!=='negative')throw Error('Invalid response rating');
  const conversation=reg.conversations.find(c=>c.id===conversationId);
  if(!conversation?.messages.some(m=>m.id===messageId&&m.role==='assistant'&&m.state==='completed'))throw Error('Response is unavailable');
  const ratings={...conversation.responseRatings};if(rating===null)delete ratings[messageId];else ratings[messageId]=rating;
  return {...reg,conversations:reg.conversations.map(c=>c.id===conversationId?{...c,responseRatings:cleanResponseRatings(ratings,c.messages)}:c)};
}

function cleanMessage(m: unknown): ChatMessage | null {
  if (typeof m !== 'object' || m === null) return null;
  const r = m as Record<string, unknown>;
  const role = r.role === 'user' || r.role === 'assistant' || r.role === 'status' ? r.role : null;
  const receipts=cleanMessageAttachments(r.attachmentReceipts);
  const text = r.text===''&&receipts?.length ? '' : cleanString(r.text, MAX_MESSAGE_CHARS);
  if (role === null || text === null) return null;
  return {
    role,
    ...(r.localOnlyHistory === 'legacy' ? {localOnlyHistory: 'legacy' as const} : {}),
    id: cleanString(r.id, 256) ?? undefined,
    work: sanitizeOwnedTools(r.work),
    attachmentReceipts:role==='user'||role==='assistant'?receipts:undefined,
    responseOrigin: role==='assistant'?cleanResponseOrigin(r.responseOrigin):undefined,
    reasoningReceipt: role==='assistant'?cleanReasoningReceipt(r.reasoningReceipt):undefined,
    text,
    state: cleanString(r.state, 64) ?? 'unknown',
    at: savedDate(r.at),
  };
}

function cleanProject(p: unknown): ProjectEntry | null {
  if (typeof p !== 'object' || p === null) return null;
  const r = p as Record<string, unknown>;
  const id = cleanString(r.id, 128);
  const label = cleanString(r.label, 256);
  const windowsPath = cleanString(r.windowsPath, 32_767);
  if (id === null || label === null || windowsPath === null) return null;
  // Additive migration: entries written before icon/color/archive existed
  // get curated defaults; unknown IDs fall back rather than dropping data.
  return {
    id,
    label,
    windowsPath,
    distro: cleanString(r.distro, 128) ?? undefined,
    runtimePath: cleanString(r.runtimePath, 32_767) ?? undefined,
    pinned: r.pinned === true,
    iconId: isProjectIconId(r.iconId) ? r.iconId : 'folder',
    colorToken: isProjectColorToken(r.colorToken) ? r.colorToken : 'neutral',
    archivedAt: cleanString(r.archivedAt, 64),
    createdAt: savedDate(r.createdAt),
    lastOpenedAt: savedDate(r.lastOpenedAt, savedDate(r.createdAt)),
  };
}

function cleanMetaResume(value: unknown): ConversationEntry['metaResume'] {
  if (typeof value !== 'object' || value === null) return undefined;
  const r = value as Record<string, unknown>;
  if (!Array.isArray(r.previousHostSessionIds) || typeof r.seedPending !== 'boolean') return undefined;
  return { previousHostSessionIds: r.previousHostSessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128), seedPending: r.seedPending };
}

function cleanConversation(c: unknown, projectIds: ReadonlySet<string>): ConversationEntry | null {
  if (typeof c !== 'object' || c === null) return null;
  const r = c as Record<string, unknown>;
  const id = cleanString(r.id, 128);
  const projectId = cleanString(r.projectId, 128);
  const title = cleanString(r.title, 256);
  if (id === null || projectId === null || title === null) return null;
  if (!projectIds.has(projectId) && !(projectId === LOCAL_PROJECTLESS_PROJECT_ID && r.localBackend) && projectId !== PROJECTLESS_PROJECT_ID) return null;
  const local = r.localBackend as ConversationEntry['localBackend'];
  if (r.localBackend !== undefined && (!local || local.kind !== 'muxboost-local' || local.modelId !== 'high' || local.threadId !== id)) return null;
  if (local && (r.provider !== undefined || r.hostSessionId !== undefined)) return null;
  const messages = Array.isArray(r.messages)
    ? r.messages.map(cleanMessage).filter((m): m is ChatMessage => m !== null).slice(-MAX_MESSAGES_PER_CONVERSATION)
    : [];
  const attachments = Array.isArray(r.attachments)
    ? r.attachments.filter((a): a is string => typeof a === 'string' && a.length > 0 && a.length <= 512)
    : [];
  // Additive beta.12.1 migration: rows written before approvalMode
  // existed (or with an unknown value) load without it and read as 'ask'.
  // No history deletion, no default overwrite on save.
  const approvalMode = cleanApprovalMode(r.approvalMode);
  return {
    id,
    projectId,
    title,
    // Only materialize localBackend when present: an explicit undefined key
    // would differ from the value's own JSON round-trip (structuredClone and
    // JSON drop undefined keys), breaking serialization stability.
    ...(local !== undefined ? { localBackend: local } : null),
    // Same rule for approvalMode: absent stays absent on the wire.
    ...(approvalMode !== undefined ? { approvalMode } : null),
    ...(cleanReasoning(r.reasoning) ? {reasoning:cleanReasoning(r.reasoning)} : {}),
    ...(r.legacyContext === true ? {legacyContext: true as const} : {}),
    hostSessionId: cleanString(r.hostSessionId, 128) ?? undefined,
    metaResume: cleanMetaResume(r.metaResume),
    provider: r.provider === undefined ? undefined : (typeof r.provider === 'object' && r.provider !== null && !Array.isArray(r.provider) ? r.provider as Readonly<Record<string,unknown>> : {invalid:true}),
    createdAt: savedDate(r.createdAt),
    updatedAt: savedDate(r.updatedAt, savedDate(r.createdAt)),
    lastActivityAt: savedDate(r.lastActivityAt, savedDate(r.updatedAt, savedDate(r.createdAt))),
    pinned: r.pinned === true,
    archived: r.archived === true,
    messages,
    responseRatings: cleanResponseRatings(r.responseRatings,messages),
    attachments,
    lastReadAt: cleanString(r.lastReadAt, 64) ?? undefined,
  };
}

/**
 * Validate unknown input into a registry. Malformed projects,
 * conversations of missing projects, oversized transcripts, and unknown
 * fields are dropped/repaired field-by-field — a corrupt corner never
 * wipes the rest.
 */
export function validateRegistry(raw: unknown): ProjectRegistry {
  if (typeof raw !== 'object' || raw === null) return blankRegistry();
  const r = raw as Record<string, unknown>;
  const projects = Array.isArray(r.projects)
    ? r.projects.map(cleanProject).filter((p): p is ProjectEntry => p !== null)
    : [];
  const ids = new Set(projects.map((p) => p.id));
  const conversations = Array.isArray(r.conversations)
    ? r.conversations.map((c) => cleanConversation(c, ids)).filter((c): c is ConversationEntry => c !== null)
    : [];
  const drafts: Record<string, string> = {};
  if (typeof r.drafts === 'object' && r.drafts !== null) {
    const convIds = new Set(conversations.map((c) => c.id));
    for (const [k, v] of Object.entries(r.drafts as Record<string, unknown>)) {
      if (typeof v === 'string' && convIds.has(k)) drafts[k] = v.slice(0, MAX_DRAFT_CHARS);
    }
  }
  const uniqueProjects = projects.filter((p, i) => projects.findIndex(x => x.id === p.id) === i);
  const uniqueConversations = conversations.filter((c, i) => conversations.findIndex(x => x.id === c.id) === i);
  const draftRevisions: Record<string, number> = {};
  if (typeof r.draftRevisions === 'object' && r.draftRevisions !== null) {
    for (const [id, rev] of Object.entries(r.draftRevisions)) {
      if (uniqueConversations.some(c => c.id === id) && typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0) draftRevisions[id] = rev;
    }
  }
  return { version: 1, ...(r.providerContextVersion === 1 ? {providerContextVersion: 1 as const} : {}), projects: uniqueProjects, conversations: uniqueConversations, drafts, draftRevisions };
}

/**
 * Legacy empty-chat cleanup: hide/prune only a conversation row that is
 * provably empty — zero user/assistant/status messages with text, zero
 * attachments, and no provider/host/local session state that must be
 * preserved. Anything else is left alone. Idempotent: pruning twice drops
 * nothing new.
 */
export function isEmptyConversationRow(c: ConversationEntry): boolean {
  if (c.legacyContext || c.provider !== undefined || c.hostSessionId !== undefined || c.localBackend !== undefined) {
    return false;
  }
  if (c.attachments.length > 0) {
    return false;
  }
  const messages = Array.isArray(c.messages) ? c.messages : [];
  return !messages.some(
    (m) =>
      m !== null &&
      typeof m === 'object' &&
      typeof (m as { text?: unknown }).text === 'string' &&
      ((m as { text: string }).text.trim() !== ''),
  );
}

export function pruneEmptyConversations(reg: ProjectRegistry): {
  registry: ProjectRegistry;
  pruned: number;
} {
  // beta.13.1 (F01): a persisted non-empty draft is durable user state — a
  // first-send conversation carries its accepted text as a draft BEFORE any
  // provider/session binding, so the row must survive this cleanup. Rows
  // with no messages, no attachments, no session state, AND no draft still
  // prune exactly as before.
  const hasDraft = (id: string): boolean => {
    const d = reg.drafts[id];
    return typeof d === 'string' && d.trim() !== '';
  };
  const kept = reg.conversations.filter(
    (c) => !isEmptyConversationRow(c) || hasDraft(c.id),
  );
  const pruned = reg.conversations.length - kept.length;
  if (pruned === 0) return { registry: reg, pruned: 0 };
  const keptIds = new Set(kept.map((c) => c.id));
  const drafts = Object.fromEntries(
    Object.entries(reg.drafts).filter(([k]) => keptIds.has(k)),
  );
  const draftRevisions = Object.fromEntries(
    Object.entries(reg.draftRevisions ?? {}).filter(([k]) => keptIds.has(k)),
  );
  return { registry: { ...reg, conversations: kept, drafts, draftRevisions }, pruned };
}

function defaultLabel(windowsPath: string): string {
  const segs = windowsPath.split(/[\\/]+/).filter((s) => s.length > 0);
  return segs[segs.length - 1] ?? windowsPath;
}

/** Add an existing folder. Returns the new registry plus the entry. */
export function addProject(
  reg: ProjectRegistry, windowsPath: string, label?: string,
): { registry: ProjectRegistry; project: ProjectEntry } {
  const input = cleanString(windowsPath, 32_767);
  if (input === null) throw new Error('PROJECT_PATH: empty');
  const path = canonicalProjectPath(input);
  const existing = findProjectByPath(reg, path);
  if (existing) return { registry: reg, project: existing };
  const at = now();
  const project: ProjectEntry = {
    id: randomUUID(),
    label: cleanString(label, 256) ?? defaultLabel(path),
    windowsPath: path,
    pinned: false,
    iconId: 'folder',
    colorToken: 'neutral',
    archivedAt: null,
    createdAt: at,
    lastOpenedAt: at,
  };
  return { registry: { ...reg, projects: [...reg.projects, project] }, project };
}

export interface ProjectPatch {
  readonly label?: string;
  readonly pinned?: boolean;
  readonly iconId?: ProjectIconId;
  readonly colorToken?: ProjectColorToken;
  readonly archivedAt?: string | null;
  /** Relocate the entry to a new folder (missing-folder Locate flow). */
  readonly windowsPath?: string;
}

export function updateProject(
  reg: ProjectRegistry, id: string, patch: ProjectPatch,
): ProjectRegistry {
  if (patch.iconId !== undefined && !isProjectIconId(patch.iconId)) {
    throw new Error(`PROJECT_ICON: ${String(patch.iconId)}`);
  }
  if (patch.colorToken !== undefined && !isProjectColorToken(patch.colorToken)) {
    throw new Error(`PROJECT_COLOR: ${String(patch.colorToken)}`);
  }
  if (patch.archivedAt !== undefined && patch.archivedAt !== null &&
    (typeof patch.archivedAt !== 'string' || patch.archivedAt.length === 0)) {
    throw new Error('PROJECT_ARCHIVE: archivedAt must be a timestamp or null');
  }
  if (patch.windowsPath !== undefined) {
    const relocated = cleanString(patch.windowsPath, 32_767);
    if (relocated === null) throw new Error('PROJECT_PATH: empty');
    const taken = reg.projects.some((p) =>
      p.id !== id && canonicalProjectPath(p.windowsPath) === canonicalProjectPath(relocated));
    if (taken) throw new Error('PROJECT_PATH_TAKEN: another project already points at that folder');
  }
  let found = false;
  const projects = reg.projects.map((p) => {
    if (p.id !== id) return p;
    found = true;
    const label = patch.label !== undefined ? cleanString(patch.label, 256) ?? p.label : p.label;
    return {
      ...p,
      label,
      pinned: patch.pinned ?? p.pinned,
      iconId: patch.iconId ?? p.iconId,
      colorToken: patch.colorToken ?? p.colorToken,
      archivedAt: patch.archivedAt !== undefined ? cleanString(patch.archivedAt, 64) : p.archivedAt,
      windowsPath: patch.windowsPath !== undefined
        ? (cleanString(patch.windowsPath, 32_767) ?? p.windowsPath)
        : p.windowsPath,
    };
  });
  if (!found) throw new Error(`PROJECT_UNKNOWN: ${id}`);
  return { ...reg, projects };
}

/** Archive hides from active navigation but keeps all data. */
export function archiveProject(reg: ProjectRegistry, id: string): ProjectRegistry {
  return updateProject(reg, id, { archivedAt: now() });
}

/** Unarchive restores a project to active navigation. */
export function unarchiveProject(reg: ProjectRegistry, id: string): ProjectRegistry {
  return updateProject(reg, id, { archivedAt: null });
}




/**
 * Remove a project from the APP list (files untouched by construction —
 * this layer has no filesystem access). Its conversations and drafts go
 * with the reference.
 */
export function removeProject(
  reg: ProjectRegistry, id: string,
): { registry: ProjectRegistry; removed: ProjectEntry } {
  const removed = reg.projects.find((p) => p.id === id);
  if (!removed) throw new Error(`PROJECT_UNKNOWN: ${id}`);
  const drafts: Record<string, string> = {};
  for (const [k, v] of Object.entries(reg.drafts)) {
    if (!reg.conversations.some((c) => c.id === k && c.projectId === id)) drafts[k] = v;
  }
  return {
    registry: {
      ...reg,
      projects: reg.projects.filter((p) => p.id !== id),
      conversations: reg.conversations.filter((c) => c.projectId !== id),
      drafts,
    },
    removed,
  };
}

/** Mark opened + record the proven mapping hint (re-resolved at open). */
export function touchProject(
  reg: ProjectRegistry, id: string, distro?: string, runtimePath?: string,
): ProjectRegistry {
  let found = false;
  const projects = reg.projects.map((p) => {
    if (p.id !== id) return p;
    found = true;
    return {
      ...p,
      lastOpenedAt: now(),
      distro: distro ?? p.distro,
      runtimePath: runtimePath ?? p.runtimePath,
    };
  });
  if (!found) throw new Error(`PROJECT_UNKNOWN: ${id}`);
  return { ...reg, projects };
}

export function addConversation(
  reg: ProjectRegistry, projectId: string, title?: string,
): { registry: ProjectRegistry; conversation: ConversationEntry } {
  if (projectId !== PROJECTLESS_PROJECT_ID && !reg.projects.some((p) => p.id === projectId)) {
    throw new Error(`PROJECT_UNKNOWN: ${projectId}`);
  }
  const at = now();
  const existing = reg.conversations.filter((c) => c.projectId === projectId).length;
  const conversation: ConversationEntry = {
    id: randomUUID(),
    projectId,
    title: cleanString(title, 256) ?? `Chat ${existing + 1}`,
    createdAt: at,
    updatedAt: at,
    lastActivityAt: at,
    pinned: false,
    archived: false,
    messages: [],
    attachments: [],
  };
  return { registry: { ...reg, conversations: [...reg.conversations, conversation] }, conversation };
}


export interface ConversationPatch {
  readonly reasoning?:ScopedReasoningSelection;
  readonly metaResume?: ConversationEntry['metaResume'];
  readonly title?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly hostSessionId?: string;
  readonly provider?: Readonly<Record<string, unknown>>;
  readonly approvalMode?: ConversationApprovalMode;
  readonly messages?: readonly ChatMessage[];
  readonly attachments?: readonly string[];
  readonly lastReadAt?: string;
}

export function updateConversation(
  reg: ProjectRegistry, id: string, patch: ConversationPatch,
): ProjectRegistry {
  let found = false;
  const conversations = reg.conversations.map((c) => {
    if (c.id !== id) return c;
    found = true;
    const messages = patch.messages !== undefined
      ? patch.messages.map(cleanMessage).filter((m): m is ChatMessage => m !== null)
        .slice(-MAX_MESSAGES_PER_CONVERSATION)
      : c.messages;
    const attachments = patch.attachments !== undefined
      ? patch.attachments.filter((a) => typeof a === 'string' && a.length > 0 && a.length <= 512)
      : c.attachments;
    const oldUserTurns = new Set(c.messages.filter(m => m.role === 'user').map(m => `${m.at}\0${m.text}`));
    const newActivity = messages.filter(m => m.role === 'user' && !oldUserTurns.has(`${m.at}\0${m.text}`));
    const lastActivityAt = newActivity.reduce((at, m) => m.at > at ? m.at : at, c.lastActivityAt ?? c.updatedAt);
    // approvalMode patches are validated: unknown values never overwrite
    // the stored mode (a corrupt patch keeps the previous mode, never ask).
    const nextApprovalMode =
      patch.approvalMode !== undefined
        ? (cleanApprovalMode(patch.approvalMode) ?? c.approvalMode)
        : c.approvalMode;
    return {
      ...c,
      ...(patch.reasoning ? {reasoning:cleanReasoning(patch.reasoning)??c.reasoning}:{}),
      metaResume: patch.metaResume ?? c.metaResume,
      provider: patch.provider ?? c.provider,
      ...(nextApprovalMode !== undefined ? { approvalMode: nextApprovalMode } : null),
      title: patch.title !== undefined ? cleanString(patch.title, 256) ?? c.title : c.title,
      pinned: patch.pinned ?? c.pinned,
      archived: patch.archived ?? c.archived,
      hostSessionId: patch.hostSessionId !== undefined
        ? cleanString(patch.hostSessionId, 128) ?? c.hostSessionId
        : c.hostSessionId,
      messages,
      attachments,
      lastReadAt: patch.lastReadAt !== undefined
        ? cleanString(patch.lastReadAt, 64) ?? c.lastReadAt
        : c.lastReadAt,
      updatedAt: now(),
      lastActivityAt,
    };
  });
  if (!found) throw new Error(`CONVERSATION_UNKNOWN: ${id}`);
  return { ...reg, conversations };
}

/**
 * Delete a LOCAL conversation reference, transcript, and draft. The official
 * host keeps its own copy — this never claims remote erasure and never
 * touches workspace files. Not reversible: callers confirm with scope first.
 */
export function deleteConversation(
  reg: ProjectRegistry, id: string,
): { registry: ProjectRegistry; removed: ConversationEntry } {
  const removed = reg.conversations.find((c) => c.id === id);
  if (!removed) throw new Error(`CONVERSATION_UNKNOWN: ${id}`);
  const drafts = { ...reg.drafts };
  delete drafts[id];
  return {
    registry: {
      ...reg,
      conversations: reg.conversations.filter((c) => c.id !== id),
      drafts,
    },
    removed,
  };
}

/**
 * Bulk archive/unarchive across an explicit ID set. Returns the applied
 * count; unknown IDs throw before any change (all-or-nothing per call).
 * Callers exclude the active run — never bulk-archive an invisible run.
 */
export function bulkSetConversationArchived(
  reg: ProjectRegistry, ids: readonly string[], archived: boolean,
): { registry: ProjectRegistry; count: number } {
  const wanted = new Set(ids);
  for (const id of wanted) {
    if (!reg.conversations.some((c) => c.id === id)) {
      throw new Error(`CONVERSATION_UNKNOWN: ${id}`);
    }
  }
  const conversations = reg.conversations.map((c) =>
    wanted.has(c.id) && c.archived !== archived ? { ...c, archived, updatedAt: now() } : c,
  );
  return { registry: { ...reg, conversations }, count: wanted.size };
}

/** Explicit empty text is durable. Older/equal async revisions cannot overwrite it. */
export function setDraft(reg: ProjectRegistry, conversationId: string, text: string, revision?: number): ProjectRegistry {
  if (!reg.conversations.some((c) => c.id === conversationId)) {
    throw new Error(`CONVERSATION_UNKNOWN: ${conversationId}`);
  }
  const previous = reg.draftRevisions?.[conversationId] ?? 0;
  const next = revision ?? previous + 1;
  if (!Number.isSafeInteger(next) || next < 1) throw new Error('DRAFT_REVISION');
  if (next <= previous) return reg;
  return { ...reg, drafts: { ...reg.drafts, [conversationId]: text.slice(0, MAX_DRAFT_CHARS) }, draftRevisions: { ...reg.draftRevisions, [conversationId]: next } };
}




// ── Re-exported view helpers (implemented in registry-views.js) ─────────────
export {
  LOCAL_PROJECTLESS_PROJECT_ID,
  PROJECTLESS_PROJECT_ID,
  canonicalProjectPath,
  defaultConversationTitle,
  findProjectByPath,
  isProjectlessConversation,
  orderedProjects,
  searchAllConversations,
  searchConversations,
  visibleConversations,
} from './registry-views.js';
