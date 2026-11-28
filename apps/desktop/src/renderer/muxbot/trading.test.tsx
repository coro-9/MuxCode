import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TradingConnectionCard, TradingConnectionsPanel, TradingSessionPanel, TradingTelemetry, TradingVenueCard, TradingWorkspace, tradingOperation, tradingProgress, verifiedTradingJournal, venueCanReconcile, venueExecutionOptions } from './trading.js';
import type { TradingAttempt, TradingSession } from '../../trading/contracts.js';
import { DEFAULT_RISK_POLICY } from '../../trading/contracts.js';
import { TRADING_VENUES } from '../../trading/venues.js';
import { TRADING_CONNECTION_CATALOG, TRADING_CONNECTION_SECTIONS } from '../../trading/connection-catalog.js';
const event = (action: string, extra = {}) => ({ eventId: action, at: '2026-10-02T00:00:00Z', payload: { action, trading: true, environment: 'SPOT_TESTNET', ...extra } } as any);
test('Trading telemetry consumes only the supplied replay prefix and preserves Testnet labeling', () => {
  const prefix = [event('risk-gate-rejected', { reason: 'MIN_NOTIONAL_EXCEEDS_USER_CAP' })];
  const html = renderToStaticMarkup(<TradingTelemetry events={prefix} onEvent={() => {}} />);
  assert.match(html, /Research market: LIVE PUBLIC/); assert.match(html, /BINANCE SPOT TESTNET/);
  assert.match(html, /<button[^>]*>risk-gate-rejected/); assert.match(html, /MIN_NOTIONAL_EXCEEDS_USER_CAP/);
  assert.doesNotMatch(html, /FILLED|Approve once|real P.L|expected profit/);
});
test('empty replay has no later order state or invented metrics', () => {
  const html = renderToStaticMarkup(<TradingTelemetry events={[]} onEvent={() => {}} />);
  assert.match(html, /No recorded trading facts/); assert.doesNotMatch(html, /FILLED|balance|confidence|quota/);
});

test('Trading Replay approval, execution, reconciliation and journal facts appear only at their own prefix', () => {
  const rows = [
    event('market-snapshot', { environment: 'PAPER' }),
    event('independent-risk-reviewed', { environment: 'PAPER', reason: 'RISK_PREFIX_FACT' }),
    event('manager-decision', { environment: 'PAPER', reason: 'DECISION_PREFIX_FACT' }),
    event('human-approval-requested', { environment: 'PAPER' }),
    event('human-approval-approved', { environment: 'PAPER' }),
    event('paper-order-submitted', { environment: 'PAPER', result: { status: 'NEW', executedQty: '0', averageFillPrice: null } }),
    event('order-reconciled', { environment: 'PAPER', result: { status: 'FILLED', executedQty: '0.0001', averageFillPrice: '60000' } }),
    event('trading-journal-completed', { environment: 'PAPER' }),
  ];
  for (let cursor = -1; cursor < rows.length; cursor++) {
    const html = renderToStaticMarkup(<TradingTelemetry events={rows.slice(0, cursor + 1)} onEvent={() => {}} />);
    for (let n = 0; n < rows.length; n++) assert.equal(html.includes(rows[n].payload.action), n <= cursor, `${cursor}: ${rows[n].payload.action}`);
    assert.equal(html.includes('RISK_PREFIX_FACT'), cursor >= 1);
    assert.equal(html.includes('DECISION_PREFIX_FACT'), cursor >= 2);
    assert.equal(html.includes('Recorded order status: FILLED'), cursor >= 6);
    assert.equal(html.includes('Recorded order status: NEW'), cursor === 5);
    // Replay has no live state() input: current Paper balances and actionable
    // order controls remain unavailable rather than borrowing the live ledger.
    assert.doesNotMatch(html, /Simulated available balances|Approve once|Cancel open order/);
  }
});
test('source count derives from completed research receipts — the same ledger Replay counts', () => {
  const job = { route: [
    { kind: 'invoke', taskId: 'research', invocationId: 'r1' },
    { kind: 'invoke', taskId: 'research', invocationId: 'r2' },
    { kind: 'invoke', taskId: 'quant', invocationId: 'q1' },
  ] } as any;
  const invocations = [
    { id: 'r1', toolReceipts: [{ state: 'completed', sources: [{ id: '1', url: 'https://a.example' }, { id: '2', url: 'https://b.example' }] }] },
    { id: 'r2', toolReceipts: [{ state: 'completed', sources: [{ id: '3', url: 'https://b.example' }, { id: '4', url: 'https://c.example' }] }, { state: 'running', sources: [{ id: '5', url: 'https://unverified.example' }] }] },
    { id: 'q1', toolReceipts: [{ state: 'completed', sources: [{ id: '6', url: 'https://quant.example' }] }] },
  ] as any;
  const html = renderToStaticMarkup(<TradingTelemetry events={[]} job={job} invocations={invocations} onEvent={() => {}} />);
  assert.match(html, /Sources recorded: 3/, 'a.example+b.example+c.example — deduped, completed-only, research packet only');
});

test('venue catalog is compact, Binance starts collapsed, and unintegrated venues expose no credential controls', () => {
  const html = renderToStaticMarkup(<TradingConnectionsPanel />);
  assert.match(html, /Trading Connections/);
  assert.match(html, /trading-venue-grid/);
  assert.match(html, /<details[^>]*aria-label="Binance venue"/);
  assert.doesNotMatch(html, /<details[^>]*\bopen=/);
  // Only the brokers remain without a venue adapter: their cards show the
  // implemented boundary plus the required owner action — no credential form.
  for (const venue of TRADING_VENUES.filter(v => v.status === 'not-integrated')) {
    const card = renderToStaticMarkup(<TradingVenueCard venue={venue} />);
    assert.ok(card.includes(venue.name));
    assert.match(card, /Integration ready · Account authorization required/);
    assert.match(card, /Required owner action:/);
    // Account onboarding surface exists; it still cannot claim a connection.
    assert.match(card, /trading-account-connect/);
    assert.doesNotMatch(card, /Connect Testnet|Connected — verified|seed|recovery phrase/);
  }
  assert.equal(TRADING_VENUES.some(v => v.id === 'forex' || v.name === 'Forex'), false, 'Forex is an asset class, never a synthetic venue');
});

test('Trading catalog groups exchanges, brokers and wallets in the requested order with one Binance card', () => {
  assert.deepEqual(TRADING_CONNECTION_SECTIONS.map(s => s.label), ['Exchanges', 'Brokers', 'Wallets']);
  const html = renderToStaticMarkup(<TradingConnectionsPanel />);
  const sections = [...html.matchAll(/<section class="trading-connection-section" aria-label="([^"]+)">([\s\S]*?)<\/section>/g)];
  assert.deepEqual(sections.map(s => s[1]), ['Exchanges', 'Brokers', 'Wallets']);
  const expected = [['Binance', 'Kraken', 'Coinbase'], ['Interactive Brokers', 'OANDA'], ['MetaMask', 'Phantom', 'Trust Wallet']];
  sections.forEach((section, i) => {
    const positions = expected[i].map(name => section[2].indexOf(name));
    assert.ok(positions.every(p => p >= 0));
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    for (const name of expected.flat().filter(name => !expected[i].includes(name))) assert.ok(!section[2].includes(name), name);
  });
  assert.equal((html.match(/aria-label="Binance venue"/g) ?? []).length, 1);
  assert.equal(TRADING_CONNECTION_CATALOG.length, 8);
  assert.equal(TRADING_CONNECTION_CATALOG.some(item => item.name === 'Forex'), false);
});

test('integrated venues reference real adapters; non-integrated catalog cards keep private controls closed', () => {
  const supported = TRADING_CONNECTION_CATALOG.filter(item => item.supported);
  assert.deepEqual(supported.map(i => i.adapterId), ['binance', 'kraken', 'coinbase']);
  assert.equal(supported[0].adapterId, 'binance');
  assert.equal(supported[0].status, 'qualified');
  assert.deepEqual(supported[0].capabilities, Object.keys(TRADING_VENUES[0].capabilities).filter(k => TRADING_VENUES[0].capabilities[k as keyof typeof TRADING_VENUES[0]['capabilities']]));
  for (const item of TRADING_CONNECTION_CATALOG.filter(item => !item.supported)) {
    assert.equal(item.status, 'not-integrated');
    assert.equal(Object.hasOwn(item, 'adapterId'), false);
    assert.deepEqual(item.capabilities, []);
    const html = renderToStaticMarkup(<TradingConnectionCard item={item} />);
    assert.match(html, /Integration ready · /);
    // Onboarding surfaces are permitted, but nothing may solicit a seed
    // phrase or claim a session; credential textareas exist only where the
    // provider genuinely uses API credentials (OANDA token, not wallets).
    assert.doesNotMatch(html, /seed|recovery phrase|Connected — verified|Connect Testnet/i);
    if (item.kind === 'wallet') {
      // Permitted wallet controls: the read-only discovery scan, the
      // owner-clicked Connect, and fixed official setup links — never a
      // credential field, signing or approval button.
      const buttons = html.match(/<button[^>]*>([^<]*)<\/button>/g) ?? [];
      assert.ok(buttons.length >= 2, 'wallet card exposes scan + connect');
      for (const b of buttons) assert.match(b, /Scan for injected wallet providers|Connect wallet|Get |WalletConnect Cloud|connect docs|project id/i, `unexpected wallet control: ${b}`);
      assert.doesNotMatch(html, /type="password"|<textarea/i);
    }
  }
});

test('wallet entries remain separate from venue execution and cannot inherit venue auth controls', () => {
  const wallets = TRADING_CONNECTION_CATALOG.filter(item => item.kind === 'wallet');
  assert.deepEqual(wallets.map(item => item.name), ['MetaMask', 'Phantom', 'Trust Wallet']);
  assert.equal(TRADING_VENUES.length, 5);
  for (const wallet of wallets) {
    assert.equal(TRADING_VENUES.some(venue => venue.id === wallet.id), false);
    // A malformed future catalog entry resolves to the referenced venue card —
    // it may show that venue's onboarding surface but never seed material.
    const html = renderToStaticMarkup(<TradingConnectionCard item={{ ...wallet, supported: true, adapterId: 'binance' }} />);
    assert.doesNotMatch(html, /seed|recovery phrase/i);
  }
});

test('integration-ready catalog cards open into the implemented boundary plus the required owner action', () => {
  for (const item of TRADING_CONNECTION_CATALOG.filter(i => !i.supported)) {
    const html = renderToStaticMarkup(<TradingConnectionCard item={item} />);
    assert.match(html, /<details[^>]*data-status="integration-ready"/);
    assert.match(html, /<summary/, 'keyboard-reachable summary toggle');
    assert.match(html, /Integration ready · /);
    assert.match(html, /Required owner action:/);
    assert.doesNotMatch(html, /open=""/, 'collapsed by default');
    assert.doesNotMatch(html, /seed|recovery phrase|Connected — verified/i);
  }
});

test('wallet cards state read-only intent and never solicit wallet credentials', () => {
  for (const w of TRADING_CONNECTION_CATALOG.filter(i => i.kind === 'wallet')) {
    const html = renderToStaticMarkup(<TradingConnectionCard item={w} />);
    assert.match(html, /read-only/i);
    assert.match(html, /never requests wallet credentials/i);
  }
  const html = renderToStaticMarkup(<TradingConnectionsPanel />);
  assert.equal((html.match(/data-status="qualified"/g) ?? []).length, 3, 'Binance, Kraken and Coinbase carry integrated adapters');
  assert.equal((html.match(/data-status="integration-ready"/g) ?? []).length, 5, 'brokers and wallets are integration-ready');
  assert.equal((html.match(/data-status="not-integrated"/g) ?? []).length, 0);
});

test('the direct venue-card fallback for unintegrated venues renders the honest boundary detail', () => {
  for (const venue of TRADING_VENUES.filter(v => v.status === 'not-integrated')) {
    const html = renderToStaticMarkup(<TradingVenueCard venue={venue} />);
    assert.match(html, /<details[^>]*data-status="integration-ready"/, 'expandable honest detail');
    assert.match(html, /Required owner action:/);
    assert.doesNotMatch(html, /Connect Testnet|Connected — verified|seed|recovery phrase/);
  }
});

test('qualified public-data venues expose the official-environment check; Binance card does not gain it', () => {
  for (const venue of TRADING_VENUES.filter(v => v.id === 'kraken' || v.id === 'coinbase')) {
    const html = renderToStaticMarkup(<TradingVenueCard venue={venue} initialExpanded />);
    assert.match(html, /Check official environments/, venue.id);
    assert.match(html, /data-surface="sandbox-status"/);
    assert.match(html, /Read public quote/);
  }
  const binance = renderToStaticMarkup(<TradingVenueCard venue={TRADING_VENUES[0]} initialExpanded />);
  assert.doesNotMatch(binance, /sandbox-status|Check official environments/, 'Binance card surface unchanged');
});

test('wallet connect controls are owner-clicked only and never signing-shaped', () => {
  const html = renderToStaticMarkup(<TradingConnectionsPanel />);
  const walletButtons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m => m[1]);
  assert.ok(walletButtons.includes('Scan for injected wallet providers'));
  assert.ok(walletButtons.includes('Connect wallet'), 'owner-clicked connect exists per mandate');
  assert.ok(walletButtons.every(b => !/sign|send|swap|approve transaction|transfer/i.test(b)), 'no wallet signing/mutation control');
});

test('expanded Binance card preserves connection, testnet, Spot, vault and auth controls', () => {
  const html = renderToStaticMarkup(<TradingVenueCard venue={TRADING_VENUES[0]} initialExpanded initialConnection={{
    id: 'preserved-connection', venueId: 'binance', environment: 'SPOT_TESTNET', status: 'Connected', persistent: true,
    permissions: { marketData: true, accountRead: true, tradeTestnet: true },
  }} />);
  assert.match(html, /<details[^>]*open=""/);
  for (const label of ['Crypto Spot', 'Connected', 'Testnet API key', 'Testnet API secret', 'Connect Testnet', 'Disconnect', 'encrypted Connections vault', 'Fake funds only', 'enabled by account', 'verified']) assert.ok(html.includes(label), label);
  // 2 live-account read-only fields + the unchanged 2 testnet fields.
  assert.equal((html.match(/type="password"/g) ?? []).length, 4);
  assert.match(html, /Live API key|read-only/i, 'live read-only onboarding surface present');
  assert.match(html, /Mux Paper reference data/);
  assert.doesNotMatch(html, /Binance Paper|WebSocket streams|Market orders/);
});

test('capability-limited venue cannot expose auth or unsupported execution modes', () => {
  const publicOnly = { ...TRADING_VENUES[0], id: 'public-fixture', name: 'Public fixture', auth: 'none' as const, environments: ['PUBLIC' as const], capabilities: { ...TRADING_VENUES[0].capabilities, testnet: false, privateAccountRead: false, paperReferenceData: false } };
  const html = renderToStaticMarkup(<TradingVenueCard venue={publicOnly} initialExpanded />);
  assert.doesNotMatch(html, /<form|<input|Connect Testnet|Disconnect|Mux Paper reference data/);
  assert.deepEqual(venueExecutionOptions(publicOnly), []);
  assert.deepEqual(venueExecutionOptions({ ...publicOnly, capabilities: { ...publicOnly.capabilities, paperReferenceData: true } }), ['PAPER']);
  assert.deepEqual(venueExecutionOptions(TRADING_VENUES[0]), ['PAPER', 'SPOT_TESTNET']);
  // Kraken/Coinbase are public-data venues: Mux Paper only, no testnet.
  for (const venue of TRADING_VENUES.slice(1, 3)) assert.deepEqual(venueExecutionOptions(venue), ['PAPER']);
  for (const venue of TRADING_VENUES.slice(3)) assert.deepEqual(venueExecutionOptions(venue), []);
  assert.deepEqual(venueExecutionOptions(undefined), []);
  assert.deepEqual(venueExecutionOptions({ ...TRADING_VENUES[0], environments: ['TESTNET'] }), [], 'all workspace executions require public reference data');
  assert.deepEqual(venueExecutionOptions({ ...TRADING_VENUES[0], capabilities: { ...TRADING_VENUES[0].capabilities, marketData: false } }), []);
});

test('reconciliation controls require Mux Paper or an integrated venue reconciliation capability', () => {
  assert.equal(venueCanReconcile('PAPER', undefined), true, 'Mux owns simulated order state');
  assert.equal(venueCanReconcile('SPOT_TESTNET', TRADING_VENUES[0]), true);
  assert.equal(venueCanReconcile('SPOT_TESTNET', undefined), false);
  assert.equal(venueCanReconcile('SPOT_TESTNET', { ...TRADING_VENUES[0], capabilities: { ...TRADING_VENUES[0].capabilities, orderReconciliation: false } }), false);
  for (const venue of TRADING_VENUES.slice(1)) assert.equal(venueCanReconcile('SPOT_TESTNET', venue), false);
});

test('unavailable vault keeps secret entry disabled and reports the actual limitation', () => {
  const html = renderToStaticMarkup(<TradingVenueCard venue={TRADING_VENUES[0]} initialExpanded initialConnection={{
    environment: 'SPOT_TESTNET', status: 'Disconnected', persistent: false,
    permissions: { marketData: true, accountRead: false, tradeTestnet: null },
  }} />);
  assert.match(html, /Encrypted vault unavailable/);
  assert.equal((html.match(/type="password"[^>]*disabled=""/g) ?? []).length, 2);
});

const uiSession = (extra: Partial<TradingSession> = {}): TradingSession => ({
  projectId: 'project', jobId: 'run', venueId: 'binance', environment: 'PAPER',
  snapshot: { symbol: 'BTCUSDT', capturedAt: 1700000000000 } as TradingSession['snapshot'],
  quant: {} as TradingSession['quant'], evidence: null, verdict: 'WAIT', review: 'REJECT', reason: 'Evidence does not justify a trade.', proposalId: null,
  observedSources: [{ url: 'https://observed.example' }, { url: 'https://another.example' }], citedSources: [{ url: 'https://observed.example' }],
  finalization: { version: 1, status: 'completed', decisionRef: 'decision', reviewRef: 'review', journalRef: 'journal', journal: { version: 1, invocationId: 'journal', decisionRef: 'decision', reviewRef: 'review', evidenceHash: 'evidence-hash', outcomeHash: 'outcome-hash', report: 'WAIT. Independent Risk REJECT. No order requested.', committedAt: 1700000000100 } }, ...extra,
});
const renderSession = (s: TradingSession, attempts: TradingAttempt[] = [], handlers = {}) => renderToStaticMarkup(<TradingSessionPanel session={s} attempts={attempts} {...handlers} />);
const uiAttempt = (extra: Partial<TradingAttempt> = {}): TradingAttempt => ({
  state: 'AWAITING_APPROVAL', approvalId: null, clientOrderId: 'order', result: null, reason: null,
  preview: { proposalId: 'proposal', hash: 'immutable-hash', jobId: 'run', environment: 'PAPER', venueId: 'binance', venue: 'Mux Paper', intent: { symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.0001', price: '60000' }, notional: '6', referencePrice: '60000',
    rules: { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, orderTypes: ['LIMIT'], filters: [], exchangeFilters: [], fetchedAt: 1700000000000, environment: 'PAPER' },
    evidence: { generatedAt: 1700000000000, symbol: 'BTCUSDT', snapshotId: 'snapshot', horizon: 'short', sources: [], catalysts: [], contradictoryEvidence: [], uncertainty: [], thesis: 'test', invalidation: 'test', entryLogic: 'test', exitLogic: 'test', riskNotes: [] },
    quant: { snapshotId: 'snapshot', returns: [], realizedVolatility: 0, movingAverage: 60000, spreadBps: 1, bookImbalance: 0, definition: 'test' }, managerRef: 'decision', riskRef: 'review', executionRef: 'executor', policy: DEFAULT_RISK_POLICY, estimatedFees: '0.01', riskResult: 'PASS', createdAt: Date.now(), expiresAt: Date.now() + 60000 }, ...extra,
});
test('canonical WAIT and NO_TRADE retain actual Risk REJECT and expose only linked Manager reports', () => {
  for (const verdict of ['WAIT', 'NO_TRADE'] as const) {
    const s = uiSession({ verdict }); s.finalization!.journal!.report = `${verdict}. Independent Risk REJECT. No order requested.`;
    const html = renderSession(s);
    assert.ok(verifiedTradingJournal(s)); assert.match(html, /Verified Manager report/); assert.match(html, /Manager report — as authored/);
    assert.match(html, /Independent review: <strong>REJECT/); assert.match(html, /Observed sources: 2 · Cited sources: 1/);
    assert.match(html, /No order requested/); assert.doesNotMatch(html, /Approve once|Trading order request|<strong>PASS/);
    assert.equal(tradingOperation(s, []).label, 'Report ready');
  }
});
test('historical host WAIT and mismatched journal proof cannot claim verified completion', () => {
  const historical = uiSession({ finalization: undefined, reason: 'TRADING_OPERATION_FAILED' });
  const invalid = uiSession(); invalid.finalization!.journalRef = 'other-author';
  for (const s of [historical, invalid]) {
    const html = renderSession(s);
    assert.equal(verifiedTradingJournal(s), null); assert.match(html, /Report not verified/); assert.doesNotMatch(html, /Manager report — as authored|Verified Manager report|Report ready/);
  }
  assert.match(renderSession(historical), /Stored verdict<\/dt><dd>WAIT/);
});
test('stage validation failure stays distinct from an authoritative business WAIT', () => {
  const s = uiSession({ finalization: { version: 1, status: 'validation_failed', error: { stage: 'quant', code: 'TRADING_QUANT_RESULT_INVALID', invocationId: 'invalid-quant' } } });
  const html = renderSession(s);
  assert.equal(tradingOperation(s, []).label, 'Validation failed'); assert.match(html, /Quant analysis could not be validated/);
  assert.match(html, /Evidence and technical details/); assert.match(html, /TRADING_QUANT_RESULT_INVALID/);
  assert.doesNotMatch(html, /Verified Manager report|Manager report — as authored|Report ready/);
});
test('a recorded decision awaiting journal is different from ongoing analysis and missing historical proof', () => {
  const s = uiSession({ finalization: { version: 1, status: 'journal_pending', decisionRef: 'decision', reviewRef: 'review' } });
  const html = renderSession(s);
  assert.equal(tradingOperation(s, []).label, 'Preparing the report'); assert.match(html, /<p class="trading-decision">WAIT/);
  assert.match(html, /Report: <strong>In progress/); assert.doesNotMatch(html, /Manager report — as authored/);
});
test('progress uses actual graph facts and never borrows completed job truth for a missing decision', () => {
  const s = uiSession({ review: 'PENDING', finalization: { version: 1, status: 'analysis_running' } });
  const job = { state: 'completed', route: [], workGraph: { packages: { research: { state: 'completed' }, quant: { state: 'running' }, risk: { state: 'queued' } } } } as any;
  assert.deepEqual(tradingProgress(s, job).map(stage => stage.status), ['Complete', 'In progress', 'Queued', 'Not recorded', 'Not recorded']);
  assert.equal(tradingOperation(s, [], job).label, 'Validating the analysis');
});
test('approval facts stay visible and expired previews cannot expose an enabled approve control', () => {
  const s = uiSession({ verdict: 'PAPER_TRADE_REQUEST', review: 'PASS' }), attempt = uiAttempt();
  const html = renderSession(s, [attempt], { onApprove: () => undefined });
  assert.equal(tradingOperation(s, [attempt]).label, 'Awaiting your approval'); assert.match(html, /Your approval is required/);
  for (const fact of ['Approve once', 'Reject', '0.0001', '60000', 'proposal']) assert.ok(html.includes(fact));
  const expired = { ...attempt, preview: { ...attempt.preview, expiresAt: 1 } };
  const expiredHtml = renderSession(s, [expired], { onApprove: () => undefined });
  assert.equal(tradingOperation(s, [expired]).label, 'Approval expired'); assert.match(expiredHtml, /disabled=""[^>]*>Approve once/);
  assert.match(expiredHtml, /EXPIRED — approval unavailable/);
});
test('completed report does not conceal UNKNOWN, partial fill or open order state', () => {
  const s = uiSession({ verdict: 'PAPER_TRADE_REQUEST', review: 'PASS' });
  for (const [status, label] of [['UNKNOWN', 'Order status unknown'], ['PARTIALLY_FILLED', 'Order partially filled'], ['NEW', 'Order open']] as const) {
    const a = uiAttempt({ state: status === 'UNKNOWN' ? 'UNKNOWN' : 'SETTLED', approvalId: 'approval', result: { clientOrderId: 'order', orderId: 'venue-order', status, executedQty: status === 'PARTIALLY_FILLED' ? '0.00005' : '0', cumulativeQuoteQty: '0', averageFillPrice: null, fee: null, feeAsset: null, observedAt: 1700000000200 } });
    assert.equal(tradingOperation(s, [a]).label, label);
    const html = renderSession(s, [a], { onReconcile: () => undefined, onCancel: () => undefined });
    assert.match(html, /Verified Manager report/); assert.ok(html.includes(label)); assert.ok(html.includes(status));
    assert.match(html, /Reconcile status|Cancel open order/);
  }
});
test('journal prose stays inert text and cannot introduce an action surface', () => {
  const s = uiSession(); s.finalization!.journal!.report = '<button onclick="approve()">Approve this order</button>';
  const html = renderSession(s);
  assert.match(html, /&lt;button/); assert.doesNotMatch(html, /<button[^>]*onclick|dangerouslySetInnerHTML/);
});
test('Trading landing provides one analysis action and collapsed details/history without auto validation', () => {
  const html = renderToStaticMarkup(<TradingWorkspace projectId="project" onNavigate={() => undefined} />);
  for (const label of ['Current operation', 'Start analysis', 'View details', 'History', 'Connections', 'SIMULATED / PAPER', 'Public market data']) assert.ok(html.includes(label), label);
  assert.equal((html.match(/>Start analysis<\/button>/g) ?? []).length, 1);
  assert.match(html, /aria-label="Trading details"/); assert.match(html, /aria-label="Trading history"/);
  assert.doesNotMatch(html, /<details[^>]*\bopen=|Validate completed research|Manager report — as authored/);
});
test('Replay report proof and cited source counts appear only at their own event prefix', () => {
  const journal = uiSession().finalization!.journal!;
  const rows = [event('research-source-added', { source: { url: 'https://cited.example' } }),
    event('trading-journal-completed', { managerRef: journal.invocationId, decisionRef: journal.decisionRef, reviewRef: journal.reviewRef, journal }),
    event('trading-journal-withheld', { reason: 'HOST_OUTCOME_CHANGED_DURING_JOURNAL' })];
  const before = renderToStaticMarkup(<TradingTelemetry events={rows.slice(0, 1)} onEvent={() => {}} />);
  assert.match(before, /Sources recorded: 0 observed · Cited sources: 1/); assert.doesNotMatch(before, /Verified Manager report|Manager report — as authored/);
  const completed = renderToStaticMarkup(<TradingTelemetry events={rows.slice(0, 2)} onEvent={() => {}} />);
  assert.match(completed, /Verified Manager report|Manager report — as authored/); assert.match(completed, /Independent Risk REJECT/);
  const withheld = renderToStaticMarkup(<TradingTelemetry events={rows} onEvent={() => {}} />);
  assert.match(withheld, /Unavailable or not verified at this point/); assert.doesNotMatch(withheld, /Verified Manager report|Manager report — as authored/);
  const hostOnly = renderToStaticMarkup(<TradingTelemetry events={[event('trading-journal-completed', { source: 'host gate; no order' })]} onEvent={() => {}} />);
  assert.doesNotMatch(hostOnly, /Verified Manager report|Manager report — as authored/);
});
test('actual Attempt 1 dependency failure overrides stale analysis_running without inventing a decision or report', () => {
  // Exact failure fields retained in ATTEMPT_1/FAILED_BEFORE_SHUTDOWN.json.
  const job = { id: 'mb801ff886b39d49fa92dcc2cb', state: 'failed', error: { code: 'dependency-blocked', message: 'Required packet "quant" is blocked — dependencies never completed: research (failed).' }, interruptionReason: null, activeInvocationId: null, finishedAt: '2026-10-05T05:03:31.189Z' } as any;
  const s = uiSession({ jobId: job.id, verdict: 'RESEARCHING', review: 'PENDING', reason: null, finalization: { version: 1, status: 'analysis_running' } });
  assert.equal(tradingOperation(s, [], job).label, 'Analysis failed');
  const html = renderToStaticMarkup(<TradingSessionPanel session={s} job={job} attempts={[]} />);
  assert.match(html, /Analysis failed/); assert.match(html, /required step failed/); assert.match(html, /dependency-blocked/);
  assert.match(html, /dependencies never completed: research \(failed\)/);
  assert.doesNotMatch(html, /Verified Manager report|Manager report — as authored|Report ready|>WAIT<|>NO_TRADE</);
  assert.equal(s.finalization?.status, 'analysis_running', 'display projection does not rewrite retained session facts');
  // Actual post-shutdown/restart projection observed in the rebuilt DEV UI:
  // technical finalization failure must not describe this failed analysis as completed.
  const restarted = { ...s, finalization: { version: 1 as const, status: 'validation_failed' as const, error: { stage: 'validation', code: 'RESTART_FINALIZATION_REQUIRED' } } };
  const restartedHtml = renderToStaticMarkup(<TradingSessionPanel session={restarted} job={job} attempts={[]} />);
  assert.match(restartedHtml, /Analysis failed/); assert.match(restartedHtml, /RESTART_FINALIZATION_REQUIRED/);
  assert.match(restartedHtml, /required step failed/); assert.doesNotMatch(restartedHtml, /The completed analysis|Verified Manager report|Manager report — as authored/);
});
test('interrupted, cancelled and unknown core outcomes remain explicit with bounded inert technical details', () => {
  const s = uiSession({ verdict: 'RESEARCHING', review: 'PENDING', reason: null, finalization: { version: 1, status: 'analysis_running' } });
  for (const [state, label] of [['interrupted', 'Analysis interrupted'], ['cancelled', 'Analysis cancelled'], ['outcome-unknown', 'Analysis outcome unknown']] as const) {
    const job = { state, error: { code: 'failure'.repeat(100), message: '<button>untrusted</button>' + 'x'.repeat(1000) + 'TAIL_MUST_NOT_RENDER' }, interruptionReason: 'APPLICATION_STOPPED' } as any;
    const html = renderToStaticMarkup(<TradingSessionPanel session={s} job={job} attempts={[]} />);
    assert.equal(tradingOperation(s, [], job).label, label); assert.ok(html.includes(label));
    assert.match(html, /APPLICATION_STOPPED|&lt;button&gt;/); assert.doesNotMatch(html, /TAIL_MUST_NOT_RENDER|<button>untrusted|Verified Manager report|Manager report — as authored/);
  }
});
// Exact retained Attempt 3 journal prose (ATTEMPT_3/ASTRA_AUTHORED_REPORT.txt), authored before host finalization.
const AUTHOR_TIME_REPORT = 'Completed: reviewed full Research, Quant, Challenge and Risk packets. BTCUSDT PAPER evidence establishes no edge after fees and slippage; Risk PASS supports abstention. Limitations: bound quote is stale, source publication times are unverified, and BTC-paid fees plus quantity-step rounding would leave the minimum-size scenario below the $5 exit minimum. Unfinished: host validation remains analysis_running with stored verdict RESEARCHING. Recorded outcome is NO_ORDER: no proposal, approval or execution; recorded open orders are zero. This report grants no approval.';
const unescapeHtml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const quotedReports = (html: string) => [...html.matchAll(/<blockquote class="trading-report-text" dir="auto">([\s\S]*?)<\/blockquote>/g)].map(m => unescapeHtml(m[1]));
const reportNote = (html: string) => html.match(/<p class="trading-report-context" role="note">([^<]*)<\/p>/)?.[1] ?? '';
test('authored Manager report is verbatim author-time context beneath the primary verified status', () => {
  const s = uiSession({ verdict: 'NO_TRADE', review: 'PASS', reason: 'No edge after fees and slippage.' }); s.finalization!.journal!.report = AUTHOR_TIME_REPORT;
  const retained = structuredClone(s);
  const html = renderSession(s);
  assert.deepEqual(s, retained, 'rendering never rewrites retained session or journal facts');
  assert.deepEqual(quotedReports(html), [AUTHOR_TIME_REPORT], 'prose is byte-identical, including its author-time RESEARCHING wording');
  const decisionAt = html.indexOf('<p class="trading-decision">NO_TRADE</p>'), reviewAt = html.indexOf('Independent review: <strong>PASS</strong>'), reportAt = html.indexOf('<details class="trading-report"');
  assert.ok(decisionAt >= 0 && reviewAt > decisionAt && reportAt > reviewAt, 'verified decision and review render before the retained report');
  assert.match(html, /<summary>Manager report — as authored<\/summary>/);
  assert.match(reportNote(html), /author-time view, written before Mux finalized the run/); assert.match(reportNote(html), /current verified Trading status shown by Mux is authoritative/);
  assert.ok(html.indexOf('trading-report-context') < html.indexOf('<blockquote'), 'host context precedes the quoted prose');
  assert.equal(tradingOperation(s, []).label, 'Report ready', 'current status comes from structured fields, never from the prose');
});
test('author-time note stays outcome-neutral across WAIT, NO_TRADE and trade branches', () => {
  const filled = uiAttempt({ state: 'SETTLED', approvalId: 'approval', result: { clientOrderId: 'order', orderId: 'venue-order', status: 'FILLED', executedQty: '0.0001', cumulativeQuoteQty: '6', averageFillPrice: '60000', fee: null, feeAsset: null, observedAt: 1700000000200 } });
  const notes = new Set<string>();
  for (const [verdict, attempts] of [['WAIT', []], ['NO_TRADE', []], ['PAPER_TRADE_REQUEST', [filled]]] as const) {
    const s = uiSession({ verdict, review: 'PASS' }); s.finalization!.journal!.report = AUTHOR_TIME_REPORT;
    const html = renderSession(s, [...attempts]);
    notes.add(reportNote(html)); assert.deepEqual(quotedReports(html), [AUTHOR_TIME_REPORT]);
    assert.ok(html.includes(`<p class="trading-decision">${verdict}</p>`), 'canonical decision remains distinct');
    if (attempts.length) { assert.ok(html.indexOf('Order: <strong>FILLED') > html.indexOf('</blockquote>'), 'order facts stay outside the authored report'); }
  }
  assert.equal(notes.size, 1, 'one generic host note for every outcome');
  for (const note of notes) assert.doesNotMatch(note, /NO_TRADE|WAIT|PAPER_TRADE|RESEARCHING|PASS|REJECT/);
});
test('Replay/Live telemetry shows the same verbatim authored report with a view-neutral note and no added control', () => {
  const journal = { ...uiSession().finalization!.journal!, report: AUTHOR_TIME_REPORT };
  const rows = [event('manager-no-trade', { reason: 'LONG_RECORDED_REASON '.repeat(30) }),
    event('trading-journal-completed', { managerRef: journal.invocationId, decisionRef: journal.decisionRef, reviewRef: journal.reviewRef, journal })];
  const html = renderToStaticMarkup(<TradingTelemetry events={rows} onEvent={() => {}} />);
  assert.match(html, /^<section class="trading-telemetry" aria-label="Trading Mission Control">/);
  assert.deepEqual(quotedReports(html), [AUTHOR_TIME_REPORT]);
  assert.match(html, /<summary>Manager report — as authored<\/summary>/);
  assert.match(reportNote(html), /author-time view/); assert.match(reportNote(html), /recorded Trading facts shown by Mux in this view are authoritative/);
  assert.equal((html.match(/<button/g) ?? []).length, rows.length, 'one event control per recorded fact; the report adds none');
  assert.deepEqual([...html.matchAll(/<button[^>]*class="btn"[^>]*>([\s\S]*?)<\/button>/g)].map(m => m[1].split(' · ')[0]), rows.map(r => r.payload.action), 'replay audit action extraction unchanged');
});
test('LiveTradingSection renders the persistent OFF gate — acceptance control only, no order surface', async () => {
  const { LiveTradingSection } = await import('./trading.js');
  const gate = { reviewAccepted: false, acceptedAt: null, armed: false, armedAt: null, killSwitchEngaged: false, killSwitchAt: null, blockedReason: 'LIVE_REVIEW_PENDING', policy: { maxOrderNotional: '50', maxDailyExecutedNotional: '200', maxOpenOrders: 2, allowedSymbols: ['BTCUSDT'], allowedQuoteAssets: ['USDT'] }, venues: { binance: { credentialPresent: true, verified: true, environment: 'LIVE_SPOT', accountLabel: 'acct', permissions: ['spot-trade'] }, oanda: { credentialPresent: false, verified: false, environment: null, accountLabel: null, permissions: [] } } };
  (globalThis as any).window = { muxLive: { status: async () => gate } };
  try {
    const html = renderToStaticMarkup(<LiveTradingSection venue="binance" />);
    assert.match(html, /Live Trading · LIVE SPOT — REAL MONEY/);
    assert.match(html, /OFF · pending owner acceptance \+ independent review/);
    assert.match(html, /Record owner acceptance/);
    // Before acceptance there is no arm, no order form, no confirm surface.
    assert.doesNotMatch(html, /Arm live trading|Preview order|CONFIRM|New LIVE SPOT/);
  } finally { delete (globalThis as any).window; }
});
test('LiveTradingSection first paint is always the OFF banner — armed state can never render before gate status resolves', async () => {
  const { LiveTradingSection } = await import('./trading.js');
  // Even when the backend gate is armed, the component's first paint (before
  // the status effect resolves) defaults to the honest OFF/pending branch —
  // there is no render path that flashes order controls early.
  const gate = { reviewAccepted: true, acceptedAt: 1, armed: true, armedAt: 2, killSwitchEngaged: false, killSwitchAt: null, blockedReason: null, policy: { maxOrderNotional: '50', maxDailyExecutedNotional: '200', maxOpenOrders: 2, allowedSymbols: ['BTCUSDT'], allowedQuoteAssets: ['USDT'] }, venues: { binance: { credentialPresent: true, verified: true, environment: 'LIVE_SPOT', accountLabel: 'acct', permissions: ['spot-trade'] }, oanda: { credentialPresent: false, verified: false, environment: null, accountLabel: null, permissions: [] } } };
  (globalThis as any).window = { muxLive: { status: async () => gate } };
  try {
    const html = renderToStaticMarkup(<LiveTradingSection venue="binance" />);
    assert.match(html, /pending owner acceptance \+ independent review/);
    assert.doesNotMatch(html, /ARMED for this session|Preview order|CONFIRM/);
  } finally { delete (globalThis as any).window; }
});
