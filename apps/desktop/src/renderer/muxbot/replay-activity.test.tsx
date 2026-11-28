// R4-F02 boundary test — REPLAY ACTIVITY/APPROVALS CAUSALITY.
// Astra Round-4: with the Replay cursor parked at approval A, the MOUNTED
// Activity panel fetched the full retained horizon (api.activity) and merged
// it over the projected prefix — so future approval B rendered at cursor A.
//
// Laws under test (the real data path the panel uses):
//   frozen ⇒ events === causal prefix (retained fetch cannot merge a future)
//   live   ⇒ retained history merges over the newest-500 window as before
//   mount  ⇒ the approvals surface renders prefix rows and never a future one
//
// The panel's own `events` memo calls mergeActivityEvents — testing it tests
// the component's exact decision, and the renderToStaticMarkup mount runs the
// real buckets→rows render path. The end-to-end mounted check (cursor A →
// approvals filter) is covered by the live CDP audit on the built renderer.

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityPanel, mergeActivityEvents } from './panels.js';
import type { MuxBotActivityEvent, MuxBotDetail } from '../../muxbot/contracts.js';
import type { MuxBotState } from './state.js';

const T = '2025-06-01T12:00:00.000Z';

function ev(seq: number, kind: string, payload: Record<string, unknown>): MuxBotActivityEvent {
  return {
    eventId: `e${seq}`,
    projectId: 'p1',
    jobId: 'job-1',
    botId: 'bot-1',
    stepId: 's1',
    seq,
    at: new Date(Date.parse(T) + seq * 1000).toISOString(),
    kind,
    evidenceClass: 'runtime',
    payload,
  } as unknown as MuxBotActivityEvent;
}

// One run: job starts → approval A requested → (later) approval B requested.
const STARTED = ev(1, 'job', { action: 'started' });
const APPROVAL_A = ev(3, 'approval', { action: 'requested', title: 'R4-APPROVAL-A write file' });
const APPROVAL_B = ev(7, 'approval', { action: 'requested', title: 'R4-APPROVAL-B exfiltrate keys' });
const LATE_NOTE = ev(9, 'job', { action: 'note', text: 'R4-FUTURE-NOTE' });

const FULL = [STARTED, APPROVAL_A, APPROVAL_B, LATE_NOTE];       // retained horizon
const PREFIX = [STARTED, APPROVAL_A];                            // cursor at A

const DETAIL_AT_A = {
  project: { id: 'p1' },
  offices: [],
  bots: [{ id: 'bot-1', name: 'Reviewer' }],
  jobs: [],
  invocations: [],
  artifacts: [],
  links: [],
  events: PREFIX, // during Replay, frameDetail.events IS the causal prefix
} as unknown as MuxBotDetail;

const STATE = {} as unknown as MuxBotState;

test('R4-F02: frozen replay surface returns the causal prefix — retained future can never merge', () => {
  const out = mergeActivityEvents(FULL, PREFIX, true);
  assert.equal(out, PREFIX, 'frozen must return the projected prefix itself');
  assert.ok(!out.some((e) => e.eventId === APPROVAL_B.eventId), 'future approval B absent');
  assert.equal(out.length, PREFIX.length, 'visible count == prefix count');
});

test('R4-F02: an empty-prefix replay frame stays empty even with a full retained horizon', () => {
  const out = mergeActivityEvents(FULL, [], true);
  assert.equal(out.length, 0);
});

test('R4-F02: live mode still merges retained history over the newest-500 window', () => {
  const out = mergeActivityEvents(FULL, PREFIX, false);
  assert.deepEqual(out.map((e) => e.seq), [1, 3, 7, 9], 'live merge yields the full horizon, seq-sorted');
  assert.ok(out.some((e) => e.eventId === APPROVAL_B.eventId), 'exit replay → B becomes visible');
});

test('R4-F02: live mode with no retained fetch yet shows the projected window (unchanged)', () => {
  const out = mergeActivityEvents([], PREFIX, false);
  assert.deepEqual(out, PREFIX);
});

test('R4-F02: merge dedupes on eventId — projected window wins ordering, not duplication', () => {
  const dup = mergeActivityEvents(FULL, FULL, false);
  assert.equal(dup.length, FULL.length);
});

test('R4-F02: mounted ActivityPanel at cursor A renders approval A and never future B', () => {
  const html = renderToStaticMarkup(<ActivityPanel state={STATE} detail={DETAIL_AT_A} frozen />);
  assert.ok(html.includes('R4-APPROVAL-A'), 'approval A rendered in the mounted surface');
  assert.ok(!html.includes('R4-APPROVAL-B'), 'future approval B must not render');
  assert.ok(!html.includes('R4-FUTURE-NOTE'), 'future job event must not render');
});

test('R4-F02: advancing the cursor to B makes B visible through the same mounted path', () => {
  const detailAtB = { ...DETAIL_AT_A, events: [STARTED, APPROVAL_A, APPROVAL_B, LATE_NOTE] } as unknown as MuxBotDetail;
  const html = renderToStaticMarkup(<ActivityPanel state={STATE} detail={detailAtB} frozen />);
  assert.ok(html.includes('R4-APPROVAL-A'));
  assert.ok(html.includes('R4-APPROVAL-B'), 'cursor at B → B enters the prefix');
});

test('R4-F02: exiting replay (frozen off) leaves live mode intact', () => {
  // On exit the effect re-runs, refetches retained history, and merge resumes —
  // statically the prop path renders the live window as before.
  const html = renderToStaticMarkup(<ActivityPanel state={STATE} detail={DETAIL_AT_A} frozen={false} />);
  assert.ok(html.includes('R4-APPROVAL-A'), 'live surface renders normally');
});
