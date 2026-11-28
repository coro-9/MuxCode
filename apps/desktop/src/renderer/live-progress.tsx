// ── App-wide live progress (passive display layer) ─────────────────────────
// One shared projection over host-observed signals that ALREADY exist in each
// surface's state (turn events, persisted progress/receipts, approvals, deltas).
// This module reads render-time data only: it never writes into persisted
// turns/messages/receipts, never touches provider input, prompt assembly,
// memory or intent detection, and makes zero provider calls. A disabled flag
// removes ONLY this status line — execution receipts, approvals and answers
// are untouched.

import * as React from 'react';
import type { en } from './locales/en.js';
import { safeRichUrl } from './rich-content.js';

type T = typeof en;

/** Coarse phases a host can honestly claim without inventing telemetry. */
export type LivePhase =
  | 'accepted'   // turn accepted; no observable activity yet
  | 'waiting'    // prior activity observed; currently waiting for the model
  | 'tool'       // a host-observed tool/activity is running right now
  | 'approval'   // a real approval card is pending — not model latency
  | 'settling';  // answer text is already visible; run not yet terminal

/** Render-time snapshot of facts a surface already holds. Pure data in,
 * pure status out — callers never learn anything new about execution. */
export interface LiveSignals {
  /** True while the authoritative run/turn/invocation is not terminal. */
  readonly active: boolean;
  /** True once ANY answer text is visibly streaming. */
  readonly streamingText: boolean;
  /** Title of the latest host-observed running tool/activity, else null. */
  readonly toolTitle: string | null;
  /** Count of host-observed tools/events already seen this run. */
  readonly toolsSeen: number;
  /** True while a real host approval card awaits a decision. */
  readonly approvalPending: boolean;
  /** Optional concise checkpoint detail (query, step progress, or completed-results summary). */
  readonly toolDetail?: string | null;
  /** Optional count of completed tool calls in this run/turn. */
  readonly toolsCompleted?: number;
  /** Optional count of verified sources collected so far in this run/turn. */
  readonly sourcesFound?: number;
  /** Optional native provider commentary when genuinely emitted by the runtime. */
  readonly commentary?: string | null;
}

/** Bound for an untrusted remote tool title or checkpoint detail inside the status line. */
const TITLE_MAX = 80;
const DETAIL_MAX = 120;

export interface ProjectedLiveStatus {
  readonly phase: LivePhase;
  readonly title: string | null;
  readonly detail?: string;
}

function cleanDetail(s: LiveSignals): string | undefined {
  const raw =
    typeof s.toolDetail === 'string' && s.toolDetail.trim().length > 0
      ? s.toolDetail.trim()
      : typeof s.commentary === 'string' && s.commentary.trim().length > 0
        ? s.commentary.trim()
        : null;
  return raw !== null ? raw.slice(0, DETAIL_MAX) : undefined;
}

/**
 * Deterministic projection: the most informative honest fact wins.
 * Approval beats everything (the user must act). Once answer text is visibly
 * arriving it outranks a still-running tool label — a stale "searching" line
 * must not linger while the response streams; the tool's title survives as
 * bounded detail when no richer checkpoint exists.
 */
export function projectLiveStatus(
  s: LiveSignals,
  enabled: boolean,
): ProjectedLiveStatus | null {
  if (!enabled || !s.active) return null;
  const detail = cleanDetail(s);
  const withDetail = (phase: LivePhase, title: string | null): ProjectedLiveStatus =>
    detail !== undefined ? { phase, title, detail } : { phase, title };
  if (s.approvalPending) return withDetail('approval', null);
  if (s.streamingText) {
    if (detail === undefined && s.toolTitle !== null)
      return { phase: 'settling', title: null, detail: s.toolTitle.slice(0, TITLE_MAX) };
    return withDetail('settling', null);
  }
  if (s.toolTitle !== null)
    return withDetail('tool', s.toolTitle.slice(0, TITLE_MAX));
  return withDetail(s.toolsSeen > 0 ? 'waiting' : 'accepted', null);
}

// ── Shared source-provenance & tool-fact extraction (pure, read-only) ─────
// Parses only structured tool outputs and host-recorded receipt details.
// Never fabricates URLs or parses unverified model prose as tool evidence.

export interface VerifiedToolSource {
  readonly id: string;
  readonly url: string;
  readonly title: string | null;
  readonly domain: string;
  /** Human-readable operation that produced this source (e.g. 'Web search', 'Web page read'). */
  readonly operation: string;
  /** Whether the source was found in search results ('found') or fetched/read directly ('read'). */
  readonly mode: 'found' | 'read';
}

export interface ToolReceiptInput {
  readonly id?: string;
  readonly kind?: string;
  readonly title?: string;
  readonly state?: string;
  readonly output?: string;
  readonly command?: string;
  readonly files?: readonly string[];
  readonly provenance?: string;
  readonly sources?: readonly {
    readonly id?: string;
    readonly url: string;
    readonly title?: string;
    readonly domain?: string;
    readonly tool?: string;
  }[];
  readonly detail?: {
    readonly connector?: string;
    readonly tool?: string;
    readonly action?: string;
    readonly repo?: string;
    readonly file?: string;
    readonly account?: string;
    readonly url?: string;
    readonly authenticated?: boolean;
    readonly truncated?: boolean;
    readonly approval?: string;
  };
}

export interface ExtractedToolFacts {
  readonly query: string | null;
  readonly sources: readonly VerifiedToolSource[];
  readonly operation: string;
  readonly mode: 'found' | 'read' | null;
  /** True when a completed web search/read receipt carried output text without structured URLs. */
  readonly urlsUnavailable: boolean;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function humanizeToolOperation(input: ToolReceiptInput): {
  readonly operation: string;
  readonly isSearch: boolean;
  readonly isRead: boolean;
} {
  const raw = `${input.kind ?? ''} ${input.title ?? ''} ${input.detail?.tool ?? ''} ${input.detail?.action ?? ''}`.toLowerCase();
  const isSearch =
    /web_search|web search|search the public web|files_search|mail_search/.test(raw) ||
    (/search/.test(raw) && !/file_read|read_page|web_fetch/.test(raw));
  const isRead =
    /web_fetch|read_page|read a web page|repo_|issue_|pull_|file_get|file_export|file_download|file_read/.test(raw);
  if (input.detail?.connector) {
    const op = input.detail.action ? `${input.detail.connector} · ${input.detail.action}` : input.detail.connector;
    return { operation: op, isSearch, isRead };
  }
  if (/web_search|web search/.test(raw)) return { operation: 'Web search', isSearch: true, isRead: false };
  if (/web_fetch|read_page|read a web page/.test(raw)) return { operation: 'Web page read', isSearch: false, isRead: true };
  if (/github/.test(raw)) return { operation: 'GitHub', isSearch, isRead: !isSearch };
  if (/drive/.test(raw)) return { operation: 'Google Drive', isSearch, isRead: !isSearch };
  if (/gmail|outlook|mail/.test(raw)) return { operation: 'Mail search', isSearch: true, isRead: false };
  if (input.kind === 'terminal' || /command|terminal|shell|exec/.test(raw))
    return { operation: 'Terminal command', isSearch: false, isRead: false };
  if (input.kind === 'diff' || /patch|edit|write/.test(raw))
    return { operation: 'File change', isSearch: false, isRead: false };
  return { operation: 'Tool', isSearch, isRead };
}

export function extractToolReceiptFacts(
  input: ToolReceiptInput,
  idPrefix = 'src',
): ExtractedToolFacts {
  const { operation, isSearch, isRead } = humanizeToolOperation(input);
  let query: string | null = null;
  let hadStructuredResultsArray = false;
  const seen = new Map<string, VerifiedToolSource>();

  const addSource = (
    rawUrl: unknown,
    rawTitle: unknown,
    op: string,
    mode: 'found' | 'read',
    explicitId?: string,
  ): void => {
    if (typeof rawUrl !== 'string') return;
    const url = safeRichUrl(rawUrl.trim());
    if (url === null || seen.has(url)) return;
    const domain = hostOf(url);
    if (domain === '') return;
    const title =
      typeof rawTitle === 'string' && rawTitle.trim() !== ''
        ? rawTitle.trim().slice(0, 180)
        : null;
    const id = explicitId && explicitId.trim() !== '' ? explicitId : `${idPrefix}:${seen.size + 1}`;
    seen.set(url, { id, url, title, domain, operation: op, mode });
  };

  if (typeof input.output === 'string' && input.output.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(input.output) as Record<string, unknown> | null;
      if (parsed && typeof parsed === 'object') {
        const webObj = (parsed.web && typeof parsed.web === 'object' ? parsed.web : null) as Record<string, unknown> | null;
        const pageObj = (parsed.webPage && typeof parsed.webPage === 'object' ? parsed.webPage : null) as Record<string, unknown> | null;
        const q = typeof parsed.query === 'string' ? parsed.query : typeof webObj?.query === 'string' ? webObj.query : null;
        if (q !== null && q.trim() !== '') query = q.trim().slice(0, 140);
        const results = Array.isArray(parsed.results)
          ? parsed.results
          : Array.isArray(webObj?.results)
            ? webObj.results
            : null;
        if (results !== null) {
          hadStructuredResultsArray = true;
          for (const item of results) {
            if (item && typeof item === 'object') {
              const it = item as Record<string, unknown>;
              addSource(it.url, it.title, 'Web search', 'found');
            }
          }
        }
        if (typeof parsed.url === 'string') {
          addSource(parsed.url, parsed.title, 'Web page read', 'read');
        }
        if (typeof pageObj?.url === 'string') {
          addSource(pageObj.url, pageObj.title, 'Web page read', 'read');
        }
      }
    } catch {
      // Non-JSON or truncated JSON output: fall through honestly.
    }
  }

  if (query === null && typeof input.title === 'string') {
    const m = /"([^"]{1,140})"/.exec(input.title);
    if (m !== null && m[1]!.trim() !== '') query = m[1]!.trim();
  }

  if (Array.isArray(input.sources)) {
    for (const s of input.sources) {
      if (s && typeof s === 'object') {
        addSource(s.url, s.title, operation, isSearch ? 'found' : 'read', s.id);
      }
    }
  }

  if (typeof input.detail?.url === 'string') {
    const label = input.detail.file ?? input.detail.repo ?? input.detail.action ?? null;
    addSource(input.detail.url, label, operation, isSearch ? 'found' : 'read');
  }

  if (
    seen.size === 0 &&
    isRead &&
    typeof input.output === 'string' &&
    /^https?:\/\/\S+$/i.test(input.output.trim())
  ) {
    addSource(input.output.trim(), null, 'Web page read', 'read');
  }

  const sources = [...seen.values()];
  const isCompleted = input.state === 'completed' || input.state === 'done';
  const isWebTool = /web_search|read_page|web_fetch/.test(`${input.title ?? ''} ${input.detail?.tool ?? ''}`.toLowerCase());
  const urlsUnavailable =
    isCompleted &&
    isWebTool &&
    typeof input.output === 'string' &&
    input.output.trim() !== '' &&
    !hadStructuredResultsArray &&
    sources.length === 0;

  return {
    query,
    sources,
    operation,
    mode: sources[0]?.mode ?? (isSearch ? 'found' : isRead ? 'read' : null),
    urlsUnavailable,
  };
}

// ── Feature switch (MUXCODE_LIVE_PROGRESS env -> native:getState readback) ──
// Display-only flag; OFF removes this projection and nothing else.
let liveEnabled = true;
let primed = false;

export function setLiveProgressEnabled(v: boolean): void {
  liveEnabled = v;
}

export function liveProgressEnabled(): boolean {
  return liveEnabled;
}

/** One-shot read of the native capability/state readback. A failed fetch
 * leaves the default ON — the flag exists to REMOVE the display, never to
 * gate execution. */
export function primeLiveProgressFlag(
  getState: () => Promise<{ readonly liveProgress?: boolean }>,
): void {
  if (primed) return;
  primed = true;
  try {
    void getState()
      .then((s) => { if (typeof s.liveProgress === 'boolean') liveEnabled = s.liveProgress; })
      .catch(() => undefined);
  } catch {
    // No bridge in this context (tests, prerender): flag stays default-on.
  }
}

/** Verb-phrase tool titles ("Searching the web", "Reading sources") already
 * read as natural sentences — no "Running:" prefix needed. Raw tool ids and
 * non-English titles keep the honest prefix. */
const VERB_PHRASE_RE = /^[A-Za-z]+ing\b/i;

/** Compact current-status line for one active run — a single element, no
 * bubble, no animation beyond the existing stylesheet. Renders null when the
 * flag is off or the run is terminal. */
export function LiveStatus({
  signals,
  t,
  enabled,
}: {
  readonly signals: LiveSignals;
  readonly t: T;
  readonly enabled?: boolean;
}): React.ReactElement | null {
  const on = enabled ?? liveProgressEnabled();
  const status = projectLiveStatus(signals, on);
  if (status === null) return null;
  const detail = status.detail;
  const detailSpan =
    detail !== undefined && status.phase !== 'approval'
      ? <span className="live-status-detail" dir="auto">· {detail}</span>
      : null;
  const text =
    status.phase === 'approval'
      ? detail !== undefined ? `${t.liveApproval} — ${detail}` : t.liveApproval
      : status.phase === 'tool'
        ? VERB_PHRASE_RE.test(status.title ?? '')
          ? status.title
          : `${t.liveToolPrefix} ${status.title ?? ''}`
        : status.phase === 'settling'
          ? t.liveSettling
          : status.phase === 'waiting'
            ? t.liveWaiting
            : t.liveAccepted;
  return (
    <p className="live-status" role="status" data-live-phase={status.phase}>
      <span className="live-status-dot" aria-hidden="true" />
      <span dir="auto">{text}{status.phase === 'tool' && VERB_PHRASE_RE.test(status.title ?? '') ? '.' : ''}</span>
      {detailSpan}
    </p>
  );
}
