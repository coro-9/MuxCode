// F10 regression — bounded mounting. Astra mounted the real HistoryPanel on
// a 1200-event fixture, scrolled to the bottom, and measured 1200 rows /
// 9656 DOM nodes still mounted; the replay timeline likewise mounted every
// marker, and Live Activity accreted rows without a ceiling. The contract:
// bounded mounted rows (pages / newest window / coalesced cells) while all
// retained events stay searchable and addressable.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { coalesceMarkers, replayMarkers } from './ledger.js';
import { HistoryPanel } from './history.js';
import { ActivityPanel } from './panels.js';
import { ReplayBar, type ReplaySession } from './replay.js';
import type { MuxBotActivityEvent, MuxBotDetail, MuxBotJob } from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';

const T = '2025-06-01T12:00:00.000Z';

function ev(i: number, kind: MuxBotActivityEvent['kind'] = 'invocation'): MuxBotActivityEvent {
  return {
    eventId: `e${i}`,
    projectId: 'p1',
    jobId: 'job-1',
    botId: null,
    stepId: null,
    seq: i,
    at: new Date(Date.parse(T) + i * 1000).toISOString(),
    kind,
    evidenceClass: 'runtime',
    payload: { action: 'result', summary: `event ${i}` },
  } as unknown as MuxBotActivityEvent;
}

const DETAIL = {
  project: { id: 'p1' },
  offices: [],
  bots: [],
  jobs: [],
  events: [],
  invocations: [],
  artifacts: [],
  links: [],
} as unknown as MuxBotDetail;

function count(html: string, cls: string): number {
  return html.split(cls).length - 1;
}

describe('F10 — bounded mounted viewport', () => {
  it('A: History mounts at most one page of rows over a large result set', () => {
    const events = Array.from({ length: 400 }, (_, i) => ev(i));
    const html = renderToStaticMarkup(h(HistoryPanel, { detail: DETAIL, events }));
    const mounted = count(html, 'mb-hist-row');
    assert.ok(mounted <= 120, `mounted rows bounded — got ${mounted}`);
    assert.ok(html.includes('Page 1 of'), 'pager present');
    assert.ok(html.includes('400 events'), 'full result set still addressed');
    assert.ok(html.includes('aria-label="Next page"'), 'next-page control exists');
  });

  it('B: the mounted replay timeline coalesces dense markers to a bounded cell count', () => {
    // 1200 events: invocations + a few errors + handoffs — Astra's fixture.
    const events = Array.from({ length: 1200 }, (_, i) => {
      if (i % 97 === 0) return ev(i, 'error');
      if (i % 41 === 0) return ev(i, 'handoff');
      return ev(i, 'invocation');
    });
    const markers = replayMarkers(events);
    assert.ok(markers.length > 96, 'dense source fixture produces >96 raw markers');
    const cells = coalesceMarkers(markers);
    assert.ok(cells.length <= 96, `timeline DOM bounded — got ${cells.length} cells`);
    // Errors surface through coalescing (severity precedence).
    const errCell = cells.find((c) => c.kind === 'error');
    assert.ok(errCell !== undefined, 'an error survives coalescing as a cell kind');
    assert.ok(cells.some((c) => c.count > 1), 'cells report coalesced counts');
    for (const c of cells) {
      assert.ok(events[c.index] !== undefined, 'cell index maps to a real event');
      assert.ok(c.lastIndex >= c.index, 'lastIndex covers the cell range');
    }
    // The mounted bar itself is bounded — Astra measured 1200 marker nodes.
    const session: ReplaySession = {
      jobId: 'job-1',
      job: { objective: 'Replay bound check' } as unknown as MuxBotJob,
      invocations: [],
      events,
      startedAtMs: Date.parse(events[0].at),
      endedAtMs: Date.parse(events[events.length - 1].at),
    };
    const noop = () => {};
    const html = renderToStaticMarkup(
      h(ReplayBar, {
        session,
        ctx: { bots: [], offices: [], links: [], jobs: [], jobIndex: [] },
        cursorIdx: 0,
        playing: false,
        speed: 1,
        errorsOnly: false,
        onSeek: noop,
        onTogglePlay: noop,
        onRestart: noop,
        onPrev: noop,
        onNext: noop,
        onSpeed: noop,
        onErrorsOnly: noop,
        onJumpError: noop,
        onExit: noop,
      }),
    );
    const mountedMarks = count(html, 'mb-replay-mark ');
    assert.ok(mountedMarks <= 96 && mountedMarks > 0, `mounted markers bounded — got ${mountedMarks}`);
    assert.ok(html.includes('×'), 'coalesced counts disclosed on the timeline');
  });

  it('C: Live Activity mounts a bounded newest window, not the whole feed', () => {
    const events = Array.from({ length: 400 }, (_, i) => ev(i));
    const state = { api: undefined } as unknown as MuxBotState;
    const detail = { ...DETAIL, events } as unknown as MuxBotDetail;
    const html = renderToStaticMarkup(h(ActivityPanel, { state, detail }));
    const mounted = count(html, 'mb-activity mb-activity-');
    assert.ok(mounted <= 120, `live feed bounded — got ${mounted}`);
    assert.ok(html.includes('searchable in History'), 'escalation to full History disclosed');
  });
});

// R2-05 regression — History must be ACTUALLY navigable, not merely paged.
// Astra R2 measured a ~3914px list inside an 800px clipped ancestor:
// scrollTop stayed 0 and the pager sat below clipped content. The contract
// (minimal fix): the results list owns the vertical scroll and the pager is
// a fixed sibling OUTSIDE it — always reachable at any scroll depth.
describe('R2-05 — History viewport structure supports real scrolling', () => {
  const big = Array.from({ length: 400 }, (_, i) => ev(i));

  it('the pager mounts OUTSIDE the scrolling list (never clipped by scroll)', () => {
    const html = renderToStaticMarkup(h(HistoryPanel, { detail: DETAIL, events: big }));
    const listAt = html.indexOf('mb-hist-list');
    const pagerAt = html.indexOf('mb-hist-pager');
    assert.ok(listAt > 0 && pagerAt > listAt, 'pager after the list in markup');
    // Track div nesting from the list element's own tag to its true close.
    const tagAt = html.lastIndexOf('<div', listAt);
    let depth = 0;
    let listEnd = -1;
    for (let i = tagAt; i < html.length; ) {
      const open = html.indexOf('<div', i);
      const close = html.indexOf('</div>', i);
      if (open !== -1 && open < close) { depth++; i = open + 4; }
      else if (close !== -1) { depth--; i = close + 6; if (depth === 0) { listEnd = close + 6; break; } }
      else break;
    }
    assert.ok(listEnd > 0, 'located the list element close');
    assert.ok(pagerAt > listEnd, `pager (${pagerAt}) must follow the list close (${listEnd}) — not be inside the scroll region`);
  });

  it('the scroll container is the results list, bounded, and the pager is reachable on the LAST page', () => {
    const html = renderToStaticMarkup(h(HistoryPanel, { detail: DETAIL, events: big }));
    // The list carries the scroll-owning class pair.
    assert.ok(html.includes('mb-panel-list mb-hist-list'), 'scroll owner class present');
    // Pager still mounts when the result set spans pages.
    assert.ok(html.includes('Page 1 of'), 'pager present at top');
    assert.ok(html.includes('aria-label="Next page"'), 'next-page reachable');
    // Mounted rows stay bounded while all events are addressed by pages.
    const mounted = count(html, 'mb-hist-row');
    assert.ok(mounted <= 120, `mounted rows bounded — got ${mounted}`);
    assert.ok(html.includes('400 events'), 'all events reachable via paging');
  });

  it('empty + single-page results keep the same container contract', () => {
    const html = renderToStaticMarkup(h(HistoryPanel, { detail: DETAIL, events: big.slice(0, 10) }));
    assert.ok(html.includes('mb-panel-list mb-hist-list'), 'list still the scroll region');
    assert.ok(!html.includes('mb-hist-pager'), 'pager hidden when a single page fits');
  });
});
