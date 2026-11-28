// R2-05 live-DOM boundary test — bundled as an IIFE (MuxHistViewportTest) and
// run inside a real Electron renderer where layout is real. Asserts the
// History results container is the scroll owner: scrollTop moves, the pager
// stays a visible fixed sibling at any scroll depth, rows stay bounded.

import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { HistoryPanel } from './history.js';
import type { MuxBotActivityEvent, MuxBotDetail } from '../../muxbot/contracts.js';

const T = '2025-06-01T12:00:00.000Z';

function ev(i: number): MuxBotActivityEvent {
  return {
    eventId: `e${i}`, projectId: 'p1', jobId: 'job-1', botId: 'b1', stepId: 's1',
    seq: i, at: new Date(Date.parse(T) + i * 1000).toISOString(),
    kind: 'invocation', evidenceClass: 'runtime',
    payload: { action: 'result', message: `history event ${i}` },
  } as unknown as MuxBotActivityEvent;
}

const DETAIL = {
  project: { id: 'p1' }, offices: [], bots: [], jobs: [], events: [],
  invocations: [], artifacts: [], links: [],
} as unknown as MuxBotDetail;

/** The required styles the component depends on (subset of styles.css —
 *  the live audit measures the real stylesheet; this fixture enforces the
 *  contract: bounded container, list scrolls, pager pinned below). */
const CSS = `
.mb-activity-panel { display:flex; flex-direction:column; min-height:0; flex:1 1 auto; overflow:hidden; }
.mb-history { display:flex; flex-direction:column; flex:1; min-height:0; }
.mb-hist-search, .mb-hist-filters, .mb-hist-pager { flex:0 0 auto; }
.mb-hist-list { flex:1 1 auto; min-height:0; overflow-y:auto; gap:2px; display:flex; flex-direction:column; }
.mb-hist-row { flex:0 0 auto; height:28px; }
.mb-hist-main { display:flex; }
.mb-hist-pager { display:flex; gap:8px; justify-content:center; padding:6px 0; }
`;

export async function runHistoryViewportTests(): Promise<string[]> {
  const out: string[] = [];
  const check = (truth: boolean, label: string, extra?: unknown) => {
    if (!truth) throw new Error(`${label} :: ${JSON.stringify(extra)}`);
    out.push(`PASS ${label}`);
  };

  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);
  const host = document.createElement('div');
  host.className = 'mb-activity-panel';
  host.style.height = '400px';
  host.style.width = '700px';
  document.body.append(host);
  const root = createRoot(host);
  const events = Array.from({ length: 1200 }, (_, i) => ev(i));
  flushSync(() => root.render(<HistoryPanel detail={DETAIL} events={events} />));
  await new Promise((r) => setTimeout(r, 30));

  const list = host.querySelector<HTMLElement>('.mb-hist-list');
  const pager = host.querySelector<HTMLElement>('.mb-hist-pager');
  check(list !== null, 'history list mounted');
  check(pager !== null, 'pager mounted for multi-page results');
  if (list === null || pager === null) return out;

  // The results list is the scroll owner — real overflowing content.
  check(list.scrollHeight > list.clientHeight, 'list scrollHeight exceeds clientHeight', { sh: list.scrollHeight, ch: list.clientHeight });
  check(getComputedStyle(list).overflowY === 'auto', 'list overflow-y:auto');

  // scrollTop actually MOVES (Astra measured it pinned at 0).
  list.scrollTop = 0;
  list.dispatchEvent(new Event('scroll'));
  check(list.scrollTop === 0, 'top: scrollTop=0');
  list.scrollTop = Math.floor(list.scrollHeight / 2);
  const mid = list.scrollTop;
  check(mid > 0, 'mid-scroll: scrollTop moved', mid);
  list.scrollTop = list.scrollHeight;
  const bottom = list.scrollTop;
  check(bottom > mid, 'bottom: scrollTop moved further', bottom);

  // The pager is a sibling OUTSIDE the scroller — visible at every depth.
  check(!list.contains(pager), 'pager is outside the scrolling list');
  const pr = pager.getBoundingClientRect();
  const hostR = host.getBoundingClientRect();
  check(pr.bottom <= hostR.bottom + 1 && pr.height > 0, 'pager visible inside the panel while scrolled to bottom', { pr, hostR });
  check(pr.top > list.getBoundingClientRect().bottom - 2, 'pager sits below the list viewport');

  // Bounded DOM: one page of rows mounted while all 1200 stay reachable.
  const rows = list.querySelectorAll('.mb-hist-row').length;
  check(rows <= 120, 'mounted rows bounded', rows);
  const nextBtn = pager.querySelector<HTMLButtonElement>('button[aria-label="Next page"]');
  check(nextBtn !== null && !nextBtn.disabled, 'next-page button enabled');
  flushSync(() => nextBtn!.click());
  await new Promise((r) => setTimeout(r, 30));
  check(pager.textContent?.includes('Page 2 of') === true, 'page 2 reachable', pager.textContent);
  const prevBtn = pager.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]');
  check(prevBtn !== null && !prevBtn.disabled, 'prev-page enabled on page 2');
  flushSync(() => prevBtn!.click());
  await new Promise((r) => setTimeout(r, 30));
  check(pager.textContent?.includes('Page 1 of') === true, 'back to page 1');

  // Search + clear still work inside the same container.
  const input = host.querySelector<HTMLInputElement>('input[type="search"]');
  check(input !== null, 'search input mounted');
  if (input) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, 'history event 1199');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    check(host.querySelectorAll('.mb-hist-row').length === 1, 'search narrows to the match');
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    check(host.querySelectorAll('.mb-hist-row').length > 1, 'clear restores pages');
  }

  root.unmount();
  return out;
}
