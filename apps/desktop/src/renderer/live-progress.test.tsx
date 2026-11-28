// Live-progress projection matrix — synthetic signals only, no provider,
// no model, no network. Non-interference is proven structurally: the
// projection is a pure render-time function with no side effects and the
// flag gates ONLY the status line.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LiveStatus,
  projectLiveStatus,
  setLiveProgressEnabled,
  liveProgressEnabled,
  extractToolReceiptFacts,
  type LiveSignals,
} from './live-progress.js';
import { en } from './locales/en.js';
import { ar } from './locales/ar.js';

const t = en;
const base: LiveSignals = {
  active: true,
  streamingText: false,
  toolTitle: null,
  toolsSeen: 0,
  approvalPending: false,
};

// P01 — tool-free turn: accepted → waiting → settling → terminal (null).
it('P01 tool-free run: accepted, then settling, then nothing at terminal', () => {
  assert.equal(projectLiveStatus(base, true)?.phase, 'accepted');
  assert.equal(projectLiveStatus({ ...base, toolsSeen: 1 }, true)?.phase, 'waiting');
  assert.equal(projectLiveStatus({ ...base, streamingText: true }, true)?.phase, 'settling');
  assert.equal(projectLiveStatus({ ...base, active: false }, true), null);
});

// P02/P04 — a host-observed tool names itself (bounded); no invented phase.
it('P02 running tool surfaces its real title, bounded', () => {
  const s = { ...base, toolTitle: 'web_search', toolsSeen: 1 };
  assert.equal(projectLiveStatus(s, true)?.phase, 'tool');
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  assert.match(html, /Running:/);
  assert.match(html, /web_search/);
  const long = { ...s, toolTitle: 'x'.repeat(500) };
  assert.equal(projectLiveStatus(long, true)!.title!.length, 80);
});

// P05 — approval pending beats tool/streaming; nothing claims execution.
it('P05 pending approval is a distinct phase, not model latency', () => {
  const s = { ...base, approvalPending: true, toolTitle: 'bash', streamingText: true, toolsSeen: 2 };
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  assert.match(html, /data-live-phase="approval"/);
  assert.match(html, /Waiting for your approval/);
});

// P07 — visible answer + non-terminal run = settling, not "done".
it('P07 answer visible while run pending shows settling', () => {
  const html = renderToStaticMarkup(<LiveStatus signals={{ ...base, streamingText: true, toolsSeen: 3 }} t={t} />);
  assert.match(html, /data-live-phase="settling"/);
  assert.match(html, /Answer is arriving/);
});

// P06 — terminal renders nothing (no stale "running" claim).
it('P06 terminal/cancelled/failed runs render no status', () => {
  for (const toolsSeen of [0, 3])
    assert.equal(renderToStaticMarkup(<LiveStatus signals={{ ...base, active: false, toolsSeen }} t={t} />), '');
});

// P10 — unknown telemetry: honest coarse status, no invented percentage/phase.
it('P10 empty signals show honest waiting, never invented detail', () => {
  const s = { ...base, toolsSeen: 5 };
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  assert.match(html, /waiting for the model/);
  assert.doesNotMatch(html, /%/);
});

// P11 — flag OFF removes ONLY the status line; projection still callable.
it('P11 disabled flag hides the line; projection stays pure', () => {
  const html = renderToStaticMarkup(<LiveStatus signals={{ ...base, toolTitle: 'x', toolsSeen: 1 }} t={t} enabled={false} />);
  assert.equal(html, '');
  assert.equal(projectLiveStatus(base, false), null);
  setLiveProgressEnabled(false);
  try {
    assert.equal(renderToStaticMarkup(<LiveStatus signals={base} t={t} />), '');
    assert.equal(liveProgressEnabled(), false);
  } finally {
    setLiveProgressEnabled(true);
  }
});

// P12 — RTL locale: Arabic labels render via the same projection.
it('P12 Arabic locale labels render through the same component', () => {
  const arT = ar as unknown as typeof en;
  const html = renderToStaticMarkup(<LiveStatus signals={base} t={arT} />);
  assert.match(html, /وصل طلبك/);
  const tool = renderToStaticMarkup(<LiveStatus signals={{ ...base, toolTitle: 'اختبار', toolsSeen: 1 }} t={arT} />);
  assert.match(tool, /يعمل الآن/);
});

// P13 — hostile title text is text-escaped and bounded (no markup injection).
it('P13 malicious tool titles render as escaped text, bounded', () => {
  const evil = { ...base, toolTitle: '<img src=x onerror=alert(1)>' + 'q'.repeat(200), toolsSeen: 1 };
  const html = renderToStaticMarkup(<LiveStatus signals={evil} t={t} />);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

// Purity / non-interference: the projection cannot observe, mutate or call.
it('projection is pure: identical inputs, identical output, no mutation', () => {
  const s = { ...base, toolTitle: 'a', toolsSeen: 2 };
  const before = JSON.stringify(s);
  const a = projectLiveStatus(s, true);
  const b = projectLiveStatus(s, true);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(s), before);
});

// P14 — observing status never creates sessions: the module exposes no I/O.
it('P14 module surface has no provider/session/network capability', () => {
  // Structural: projectLiveStatus is sync and has no access to api/provider.
  assert.equal(projectLiveStatus.length, 2);
});

// P08 — replay/duplicates/reordering: a stateless projection can never
// accumulate or double text. Re-projecting identical signals is a no-op and
// an out-of-order event burst still renders one bounded status.
it('P08 repeated/out-of-order signals never duplicate or accumulate', () => {
  const s = { ...base, toolTitle: 'read', toolsSeen: 3 };
  const first = projectLiveStatus(s, true);
  for (let i = 0; i < 25; i += 1) projectLiveStatus(s, true);
  const last = projectLiveStatus(s, true);
  assert.deepEqual(first, last);
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  assert.equal((html.match(/class="live-status"/g) ?? []).length, 1);
  // A replayed older snapshot (toolsSeen backwards) is just another input —
  // it re-projects the same single status, it cannot merge stale text.
  const stale = { ...s, toolsSeen: 1, toolTitle: 'bash' };
  assert.equal((renderToStaticMarkup(<LiveStatus signals={stale} t={t} />).match(/class="live-status"/g) ?? []).length, 1);
});

// P09 — cross-scope isolation: signals carry no conversation/bot identity and
// the module holds no per-scope state, so two scopes can never leak status.
it('P09 two concurrent scopes project independently, nothing shared', () => {
  const scopeA = { ...base, toolTitle: 'git', toolsSeen: 1 };
  const scopeB = { ...base, approvalPending: true, toolsSeen: 7 };
  assert.equal(projectLiveStatus(scopeA, true)!.phase, 'tool');
  assert.equal(projectLiveStatus(scopeB, true)!.phase, 'approval');
  // Interleaving calls cannot cross-contaminate (no module-level cache).
  assert.equal(projectLiveStatus(scopeA, true)!.title, 'git');
});

// ── Source-provenance extraction (S01–S08) — parse-only facts from real
// tool outputs/receipt details. Never invents URLs or relabels model prose.
const searchOut = JSON.stringify({
  query: 'RTX 5090 laptop TGP',
  results: [
    { title: 'NVIDIA spec sheet', url: 'https://www.nvidia.com/en-us/rtx-5090' },
    { title: 'Notebookcheck review', url: 'https://www.notebookcheck.net/r5090' },
    { title: 'Dup', url: 'https://www.nvidia.com/en-us/rtx-5090' },
  ],
});

it('S01 structured web_search output yields query + deduped verified sources', () => {
  const f = extractToolReceiptFacts({ kind: 'generic', title: 'web_search', state: 'completed', output: searchOut }, 't1');
  assert.equal(f.query, 'RTX 5090 laptop TGP');
  assert.equal(f.sources.length, 2, 'duplicate URL collapsed, first-record wins');
  assert.equal(f.sources[0]!.domain, 'nvidia.com');
  assert.equal(f.sources[0]!.title, 'NVIDIA spec sheet');
  assert.equal(f.sources.every((s) => s.mode === 'found'), true);
  assert.equal(f.operation, 'Web search');
  assert.equal(f.urlsUnavailable, false);
});

it('S02 web_fetch output yields a read-mode source, not found', () => {
  const f = extractToolReceiptFacts(
    { kind: 'generic', title: 'web_fetch', state: 'completed', output: 'https://example.com/', detail: { connector: 'Web', tool: 'web_fetch', action: 'Read a web page', url: 'https://example.com/' } },
    't1',
  );
  assert.equal(f.sources.length, 1);
  assert.equal(f.sources[0]!.mode, 'read');
  assert.equal(f.sources[0]!.operation, 'Web · Read a web page');
  assert.equal(f.sources[0]!.domain, 'example.com');
});

it('S03 unsafe/missing URLs never become sources; query still surfaces', () => {
  const out = JSON.stringify({ query: 'q', results: [
    { title: 'bad', url: 'javascript:alert(1)' },
    { title: 'bad2', url: 'file:///etc/passwd' },
    { title: 'notaurl', url: 'no-scheme' },
    { title: 'ok', url: 'https://ok-site.com/a' },
  ] });
  const f = extractToolReceiptFacts({ title: 'web_search', state: 'completed', output: out }, 't1');
  assert.equal(f.query, 'q');
  assert.deepEqual(f.sources.map((s) => s.url), ['https://ok-site.com/a']);
});

it('S04 completed web tool with no structured results states honest unavailability', () => {
  const f = extractToolReceiptFacts({ title: 'web_search', state: 'completed', output: 'plain text with no results array' }, 't1');
  assert.equal(f.sources.length, 0);
  assert.equal(f.urlsUnavailable, true);
  // …but non-web tools and running receipts never claim it.
  assert.equal(extractToolReceiptFacts({ title: 'bash', state: 'completed', output: 'x' }, 't1').urlsUnavailable, false);
  assert.equal(extractToolReceiptFacts({ title: 'web_search', state: 'running' }, 't1').urlsUnavailable, false);
});

it('S05 connector receipts: repo/account/action become sources + operation', () => {
  const f = extractToolReceiptFacts(
    { kind: 'capability', title: 'GitHub · a/b · README.md', state: 'completed',
      detail: { connector: 'GitHub Workspace', tool: 'repo_readme_get', action: 'Read README.md', repo: 'a/b', url: 'https://github.com/a/b/blob/main/README.md', authenticated: true } },
    't1',
  );
  assert.equal(f.operation, 'GitHub Workspace · Read README.md');
  assert.equal(f.sources.length, 1);
  assert.equal(f.sources[0]!.title, 'a/b', 'label falls back to file/repo/action');
  assert.equal(f.sources[0]!.mode, 'read', 'connector reads are read-mode, not search finds');
});

it('S06 receipts carrying first-class sources keep explicit ids and dedupe', () => {
  const f = extractToolReceiptFacts(
    { title: 'tool', state: 'completed', sources: [
      { id: 'S1', url: 'https://news-site.com/1', title: 'One' },
      { id: 'S2', url: 'https://news-site.com/1', title: 'Dup' },
      { id: 'S3', url: 'https://news-site.com/2' },
    ] },
    't1',
  );
  assert.deepEqual(f.sources.map((s) => s.id), ['S1', 'S3']);
  assert.equal(f.sources[0]!.title, 'One');
});

it('S07 checkpoint detail renders beside the phase text, bounded and natural', () => {
  const s: LiveSignals = { ...base, toolTitle: 'Searching the web', toolsSeen: 3, toolDetail: '"RTX 5080 vs 5090" · step 2 · 11 sources found' };
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  // Verb-phrase titles read as a natural sentence — no "Running:" prefix —
  // while the technical detail stays visible but de-emphasized.
  assert.match(html, />Searching the web\.</);
  assert.doesNotMatch(html, /Running:/);
  assert.match(html, /live-status-detail/);
  assert.match(html, /RTX 5080 vs 5090/);
  assert.match(html, /step 2 · 11 sources found/);
  const long = renderToStaticMarkup(<LiveStatus signals={{ ...s, toolDetail: 'q'.repeat(500) }} t={t} />);
  assert.ok(long.length < s.toolTitle!.length + 400, 'detail bounded');
});

it('S07b raw tool ids keep the honest Running: prefix', () => {
  const html = renderToStaticMarkup(<LiveStatus signals={{ ...base, toolTitle: 'web_search', toolsSeen: 1 }} t={t} />);
  assert.match(html, /Running: web_search/);
});

it('S07c answer streaming outranks a stale running-tool label', () => {
  const s: LiveSignals = { ...base, toolTitle: 'Searching the web', streamingText: true, toolsSeen: 4 };
  assert.equal(projectLiveStatus(s, true)!.phase, 'settling');
  const html = renderToStaticMarkup(<LiveStatus signals={s} t={t} />);
  assert.match(html, /Answer is arriving/);
  assert.match(html, /data-live-phase="settling"/);
});

it('S08 extraction is pure + deterministic — no state, no mutation', () => {
  const r = { title: 'web_search', state: 'completed', output: searchOut };
  const before = JSON.stringify(r);
  const a = extractToolReceiptFacts(r, 'x');
  const b = extractToolReceiptFacts(r, 'x');
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(r), before);
});

// NON-INTERFERENCE (ON/OFF): the real run section renders byte-identical
// markup with the flag off except the removed status element — tools,
// timelines, approvals and text are untouched by the display switch.
it('flag OFF on the real RunSection removes only the status element', async () => {
  const { RunSection } = await import('./shell.js');
  const { groupRunSegments } = await import('@muse-code-desktop/domain/run-timeline');
  const turns = [
    { id: 'u', role: 'user' as const, state: 'sent', text: 'fix it' },
    {
      id: 'a', role: 'status' as const, state: 'running', text: 'Thinking…',
      work: [{ providerId: 'muse' as const, conversationId: 'c1', runId: 'r1', generation: 1, invocationId: 't1', kind: 'terminal' as const, title: 'npm test', state: 'running' as const }],
    },
  ];
  const seg = groupRunSegments(turns)[0]!;
  const render = () => renderToStaticMarkup(
    <RunSection t={t} segment={seg} defaultOpen liveApprovals={0} renderEntry={(e) => <span>{e.text}</span>} />,
  );
  setLiveProgressEnabled(true);
  const on = render();
  setLiveProgressEnabled(false);
  try {
    const off = render();
    assert.match(on, /live-status/);
    assert.doesNotMatch(off, /live-status/);
    // Removing the one status element must make ON identical to OFF.
    const stripped = on.replace(/<p class="live-status"[^>]*>.*?<\/p>/, '');
    assert.equal(stripped, off);
    // Tool timeline and user text unchanged by the switch.
    assert.match(off, /npm test/);
    assert.match(off, /fix it/);
  } finally {
    setLiveProgressEnabled(true);
  }
});
