// Remediation 3 — native web_search receipt normalization + source-ledger
// parity. The failed run proved Muse native receipts carry structured
// { query, results: [{ url, title, snippet, page_last_modified }] } output but
// no `sources` array, so the shared ledger reported 0 against 28 real URLs.
// Normalization happens ONCE at the ingestion boundary (invoker) and lazily
// at the ledger read for receipts persisted without `sources` — one
// authoritative law for Trading state, Mission Control and Replay.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  normalizeSearchResultSources,
  packetReceiptSources,
  receiptSources,
  type MuxBotInvocation,
  type MuxBotToolReceipt,
} from '../../muxbot/contracts.js';
import { TradingService, TRADING_BLANK, type TradingData } from '../trading/service.js';

/** The EXACT failed-run receipt shape: provider-native web_search output —
 * a JSON string of {query, results[]}; item fields are url/title/snippet/
 * page_last_modified (epoch SECONDS). No sources[]. */
const SEARCH = (query: string, items: { url: string; title?: string; snippet?: string; page_last_modified?: number }[]) =>
  JSON.stringify({ query, results: items });

const receipt = (over: Partial<MuxBotToolReceipt> & Pick<MuxBotToolReceipt, 'state' | 'output'>): MuxBotToolReceipt => ({
  invocationId: 'inv-r', kind: 'generic', title: 'web_search', at: '2026-10-03T19:53:43.241Z', ...over,
});

test('native web_search result normalizes into the shared source schema', () => {
  const out = normalizeSearchResultSources(receipt({ state: 'completed', output: SEARCH('BTCUSDT Bitcoin price October 2026', [
    { url: 'https://example.com/a', title: 'Article A', snippet: 'x', page_last_modified: 1790924416 },
    { url: 'https://other.org/b', title: 'Article B', snippet: 'y' },
  ]) }));
  assert.equal(out.length, 2);
  assert.equal(out[0]!.url, 'https://example.com/a');
  assert.equal(out[0]!.title, 'Article A');
  assert.equal(out[0]!.domain, 'example.com');
  assert.equal(out[0]!.tool, 'web_search');
  assert.equal(out[0]!.receiptId, 'inv-r#0');
  assert.equal(out[0]!.retrievedAt, '2026-10-03T19:53:43.241Z', 'host receipt time preserved');
  assert.equal(out[0]!.publishedAt, 1790924416 * 1000, 'provider epoch-seconds maps to epoch-ms');
  assert.equal(out[1]!.publishedAt, null, 'no structurally provided publication time stays null — never invented');
});

test('exact URL dedupe within and across receipts; malformed output normalizes to []', () => {
  const r = receipt({ state: 'completed', output: SEARCH('q', [
    { url: 'https://a.example/1' }, { url: 'https://a.example/1' }, { url: 'notaurl' }, { url: 'https://a.example/2' },
  ]) });
  assert.deepEqual(normalizeSearchResultSources(r).map((s) => s.url), ['https://a.example/1', 'https://a.example/2']);
  assert.deepEqual(normalizeSearchResultSources(receipt({ state: 'completed', output: 'not json' })), []);
  assert.deepEqual(normalizeSearchResultSources(receipt({ state: 'completed', output: undefined })), []);
  assert.deepEqual(normalizeSearchResultSources(receipt({ state: 'completed', output: JSON.stringify({ query: 'q' }) })), []);
});

test('ledger: only completed receipts count; lazy normalization for persisted receipts without sources', () => {
  const inv = {
    toolReceipts: [
      receipt({ state: 'completed', output: SEARCH('q1', [{ url: 'https://a.example' }, { url: 'https://b.example' }]) }),
      receipt({ state: 'completed', output: SEARCH('q2', [{ url: 'https://b.example' }, { url: 'https://c.example' }]) }),
      receipt({ state: 'failed', output: SEARCH('q3', [{ url: 'https://dead.example' }]) }),
      receipt({ state: 'running', output: SEARCH('q4', [{ url: 'https://open.example' }]) }),
      // Provider-declared sources win over normalization.
      receipt({ state: 'completed', output: undefined, sources: [{ id: 's1', url: 'https://declared.example' }] }),
    ] as MuxBotToolReceipt[],
  } as unknown as MuxBotInvocation;
  const urls = receiptSources([inv]).map((s) => s.url);
  assert.deepEqual(urls, ['https://a.example', 'https://b.example', 'https://c.example', 'https://declared.example'],
    'completed receipts only; exact dedupe across receipts; failed/running excluded');
});

test('packet scope: model-only URLs are not verified; cited URLs matched to receipts are', () => {
  const job = { route: [{ kind: 'invoke', taskId: 'research', invocationId: 'r1' }] };
  const modelOnly = 'https://prose-only.example/claim'; // cited in model text, never observed by a tool
  const resultText = `I found sources at https://cited.example and ${modelOnly} supporting the thesis.`;
  const inv = {
    id: 'r1', status: 'completed', resultText,
    toolReceipts: [receipt({ invocationId: 'r1', state: 'completed', output: SEARCH('q', [{ url: 'https://cited.example' }, { url: 'https://extra.example' }]) })],
  } as unknown as MuxBotInvocation;
  const sources = packetReceiptSources(job as never, [inv], 'research');
  assert.deepEqual(sources.map((s) => s.url), ['https://cited.example', 'https://extra.example'],
    'the ledger counts receipt-observed URLs, not model prose');
  assert.ok(!sources.some((s) => s.url === modelOnly), 'a model-only citation is never verified evidence');
  // The cited URL that IS receipt-backed verifies against the ledger.
  const cited = new Set((resultText.match(/https:\/\/[^\s]+/g) ?? []).map((u) => u.replace(/[^a-z0-9./-]+$/i, '')));
  const verified = sources.filter((s) => cited.has(s.url));
  assert.deepEqual(verified.map((s) => s.url), ['https://cited.example'], 'cited-and-receipted matches');
});

const TRADING_SESSION_SOURCES = 4;
test('Trading state, Mission Control and Replay read the same ledger — identical counts', async () => {
  const job = { route: [{ kind: 'invoke', taskId: 'research', invocationId: 'r1' }] };
  const inv = {
    id: 'r1', status: 'completed',
    toolReceipts: [receipt({ invocationId: 'r1', state: 'completed', output: SEARCH('BTC', [
      { url: 'https://a.example' }, { url: 'https://b.example' }, { url: 'https://b.example' }, { url: 'https://c.example' }, { url: 'https://d.example' },
    ]) })],
  } as unknown as MuxBotInvocation;
  // Mission Control / Replay count: the shared packet ledger directly.
  const mcCount = packetReceiptSources(job as never, [inv], 'research').length;
  const replayCount = packetReceiptSources(job as never, [inv], 'research').length;
  // Trading state(): the same ledger through the service.
  const dir = mkdtempSync(join(tmpdir(), 'muxbot-src-'));
  let disk: TradingData = structuredClone(TRADING_BLANK);
  disk.sessions.push({ projectId: 'lab', jobId: 'job', environment: 'PAPER', snapshot: {} as never, quant: {} as never, evidence: null, verdict: 'RESEARCHING', review: 'PENDING', reason: null, proposalId: null });
  const service = new TradingService({
    persistence: { load: async () => ({ data: structuredClone(disk), recovered: false }), save: async (nd: TradingData) => { disk = structuredClone(nd); } },
    store: { projectDetail: async () => ({ project: { templateId: 'trading' }, jobs: [] }), getJob: async () => ({ job, invocations: [inv] }), emitActivity: async () => {} } as never,
    runner: {} as never, market: {} as never, testnet: {} as never,
  });
  const state = await service.state('lab');
  assert.equal(state.sessions[0].sources?.length, TRADING_SESSION_SOURCES, 'Trading count correct');
  assert.equal(mcCount, TRADING_SESSION_SOURCES, 'Mission Control count identical');
  assert.equal(replayCount, TRADING_SESSION_SOURCES, 'Replay count identical');
  rmSync(dir, { recursive: true, force: true, maxRetries: 60, retryDelay: 100 });
});

test('the failed-run receipt shape at scale: 3 receipts, 30 results, 28 unique', () => {
  // Mirror of the persisted run: 3 completed receipts × 10 results with 2
  // cross-receipt duplicates → 28 authoritative sources.
  const mk = (q: string, offset: number, dup?: string) => receipt({ state: 'completed', output: SEARCH(q, [
    ...(dup !== undefined ? [{ url: dup }] : []),
    ...Array.from({ length: dup === undefined ? 10 : 9 }, (_, i) => ({ url: `https://src${offset + i}.example/x` })),
  ]) });
  const inv = {
    toolReceipts: [
      mk('q1', 0),
      mk('q2', 10, 'https://src0.example/x'),
      mk('q3', 20, 'https://src1.example/x'),
    ] as MuxBotToolReceipt[],
  } as unknown as MuxBotInvocation;
  assert.equal(receiptSources([inv]).length, 28, '28 unique exact URLs — real-run scale reproduced');
});
