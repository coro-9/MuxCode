import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicMarketFeed } from './market-feed.js';

const T = 1_800_000_000_000;
const row = (openTime = T, closeTime = T + 59_999, patch: Partial<{ open: string; high: string; low: string; close: string; volume: string }> = {}) => [
  openTime, patch.open ?? '100', patch.high ?? '110', patch.low ?? '90', patch.close ?? '105', patch.volume ?? '2.5', closeTime,
  '0', 1, '0', '0', '0',
];
const response = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

test('public chart feed fixes endpoint, method, origin, symbol, interval, and history bound', async () => {
  let args: { url: string; init?: RequestInit } | undefined;
  const feed = createPublicMarketFeed({ now: () => T + 500_000, fetch: async (input, init) => {
    args = { url: String(input), init };
    return response([row(T, T + 5 * 60_000 - 1)]);
  } });
  const data = await feed.read({ symbol: 'ETHUSDT', interval: '5m' });
  assert.equal(args?.url, 'https://data-api.binance.vision/api/v3/klines?symbol=ETHUSDT&interval=5m&limit=300');
  assert.equal(args?.init?.method, 'GET');
  assert.equal(args?.init?.redirect, 'error');
  assert.equal(data.venue, 'binance');
  assert.equal(data.candles[0].closed, true);
  assert.equal(data.candles[0].volume, 2.5);
  assert.equal(data.state, 'connected');
});

test('feed rejects a redirect response and never follows its location', async () => {
  let calls = 0;
  const feed = createPublicMarketFeed({ now: () => T, fetch: async (_input, init) => {
    calls++;
    assert.equal(init?.redirect, 'error');
    return new Response(null, { status: 302, headers: { Location: 'https://example.invalid/redirected' } });
  } });
  const result = await feed.read({ symbol: 'BTCUSDT', interval: '1m' });
  assert.equal(calls, 1);
  assert.equal(result.state, 'unavailable');
  assert.equal(result.errorCode, 'http');
  assert.equal(result.candles.length, 0);
});

test('feed rejects invalid inputs and malformed, duplicate, unordered, or impossible candles', async () => {
  let calls = 0;
  const feed = createPublicMarketFeed({ now: () => T, wait: async () => {}, fetch: async () => { calls++; return response([row()]); } });
  assert.equal((await feed.read({ symbol: 'DOGEUSDT' as never, interval: '1m' })).errorCode, 'invalid-request');
  assert.equal(calls, 0);

  const malformed = [
    [row(), row()],
    [row(T + 60_000), row(T)],
    [row(T, T + 59_999, { high: '99' })],
    [row(T, T + 59_999, { volume: '-1' })],
    [row(T, T + 59_999, { volume: 'null' })],
    [[T + 60_000, '100', '110', '90', '105', '2', T + 119_999]],
    [['bad']],
  ];
  for (const rows of malformed) {
    const candidate = createPublicMarketFeed({ now: () => T, wait: async () => {}, fetch: async () => response(rows) });
    assert.equal((await candidate.read({ symbol: 'BTCUSDT', interval: '1m' })).errorCode, 'invalid-response');
  }
});

test('feed marks skipped intervals and open last candle without synthesizing bars', async () => {
  const feed = createPublicMarketFeed({ now: () => T + 170_000, fetch: async () => response([row(T), row(T + 120_000, T + 179_999)]) });
  const data = await feed.read({ symbol: 'BTCUSDT', interval: '1m' });
  assert.equal(data.hasGaps, true);
  assert.deepEqual(data.candles.map(candle => candle.timestamp), [T, T + 120_000]);
  assert.equal(data.candles[1].closed, false);
});

test('source freshness is measured against the selected interval', async () => {
  const dailyOpen = Math.floor(T / 86_400_000) * 86_400_000;
  const daily = createPublicMarketFeed({ now: () => dailyOpen + 12 * 60 * 60_000, fetch: async () => response([row(dailyOpen, dailyOpen + 86_400_000 - 1)]) });
  const minute = createPublicMarketFeed({ now: () => T + 180_000, fetch: async () => response([row()]) });
  const dailyData = await daily.read({ symbol: 'BTCUSDT', interval: '1d' });
  const minuteData = await minute.read({ symbol: 'BTCUSDT', interval: '1m' });
  assert.equal(dailyData.freshness, 'fresh');
  assert.equal(dailyData.sourceTime, dailyOpen);
  assert.equal(minuteData.freshness, 'stale');
});

test('feed coalesces concurrent reads and reports stale cache during bounded rate backoff', async () => {
  let now = T;
  let calls = 0;
  const feed = createPublicMarketFeed({ now: () => now, wait: async () => {}, fetch: async () => {
    calls++;
    return calls === 1 ? response([row()]) : response({ code: -1003 }, 429, { 'Retry-After': '60' });
  } });
  const [one, two] = await Promise.all([
    feed.read({ symbol: 'BNBUSDT', interval: '1m' }),
    feed.read({ symbol: 'BNBUSDT', interval: '1m' }),
  ]);
  assert.equal(calls, 1);
  assert.equal(one, two);
  assert.equal((await feed.read({ symbol: 'BNBUSDT', interval: '1m' })).delivery, 'cache');
  now += 6_000;
  const limited = await feed.read({ symbol: 'BNBUSDT', interval: '1m' });
  assert.equal(calls, 2);
  assert.equal(limited.state, 'rate-limited');
  assert.equal(limited.freshness, 'stale');
  assert.equal(limited.delivery, 'cache');
  assert.equal(limited.candles.length, 1);
  assert.equal((await feed.read({ symbol: 'BNBUSDT', interval: '1m' })).state, 'rate-limited');
  assert.equal(calls, 2);
});

test('feed enforces a streamed response byte cap', async () => {
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)); controller.close(); } });
  const feed = createPublicMarketFeed({ now: () => T, fetch: async () => new Response(body) });
  assert.equal((await feed.read({ symbol: 'BTCUSDT', interval: '1m' })).errorCode, 'invalid-response');
});

test('feed passes a finite timeout signal to fetch and converts its abort to timeout status', async () => {
  let timeoutSignal: AbortSignal | undefined;
  const feed = createPublicMarketFeed({ now: () => T, fetch: async (_input, init) => {
    timeoutSignal = init?.signal as AbortSignal;
    return await new Promise<Response>((_resolve, reject) => {
      timeoutSignal?.addEventListener('abort', () => reject(timeoutSignal?.reason), { once: true });
    });
  } });
  const start = Date.now();
  const result = await feed.read({ symbol: 'BTCUSDT', interval: '1m' });
  assert.ok(timeoutSignal instanceof AbortSignal);
  assert.equal(timeoutSignal?.aborted, true);
  assert.equal(result.errorCode, 'timeout');
  assert.ok(Date.now() - start < 10_000, 'the fixed 8-second timeout should resolve under ten seconds');
});
