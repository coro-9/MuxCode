import * as React from 'react';
import type { Chart, DataLoadType, DataLoader, KLineData, Styles } from 'klinecharts';
import {
  MARKET_INTERVALS,
  MARKET_SYMBOLS,
  type MarketFeedRequest,
  type MarketFeedSnapshot,
  type MarketInterval,
  type MarketSymbol,
} from '../../shared/market-feed.js';
import {
  addMarketChartDrawing,
  captureMarketChartDrawings,
  clearMarketChartDrawingScope,
  MARKET_CHART_DRAWING_GROUP,
  MAX_MARKET_CHART_DRAWINGS_PER_SCOPE,
  marketChartScopeKey,
  rememberedMarketChartChoice,
  rememberMarketChartChoice,
  removeMarketChartDrawing,
  restoreMarketChartDrawings,
  type MarketChartScope,
} from './market-chart-state.js';

export interface MarketChartProps {
  projectId: string;
  active: boolean;
  read: (input: MarketFeedRequest) => Promise<MarketFeedSnapshot>;
  onUseSymbol?: (symbol: MarketSymbol) => void;
}

const POLL_MS = 30_000;
const INTERVAL_DURATION: Record<MarketInterval, number> = { '1m': 60_000, '5m': 300_000, '1h': 3_600_000, '1d': 86_400_000 };
const DRAWING_GROUP = MARKET_CHART_DRAWING_GROUP;
const periodFor = (interval: MarketInterval) => {
  switch (interval) {
    case '1m': return { type: 'minute' as const, span: 1 };
    case '5m': return { type: 'minute' as const, span: 5 };
    case '1h': return { type: 'hour' as const, span: 1 };
    case '1d': return { type: 'day' as const, span: 1 };
  }
};

function toChartData(snapshot: MarketFeedSnapshot): KLineData[] {
  return snapshot.candles.map(({ timestamp, open, high, low, close, volume }) => ({ timestamp, open, high, low, close, volume }));
}

export function barsForLoad(candles: readonly KLineData[], type: DataLoadType, timestamp: number | null): KLineData[] {
  if (type === 'init') return [...candles];
  if (type === 'backward') return [];
  if (type === 'forward') return timestamp === null ? [] : candles.filter(candle => candle.timestamp > timestamp);
  return candles.length ? [candles[candles.length - 1]] : [];
}

export function barsAfterPoll(candles: readonly KLineData[], lastRenderedTimestamp: number): KLineData[] {
  return candles.filter(candle => candle.timestamp >= lastRenderedTimestamp);
}

export function pollHasGap(candles: readonly KLineData[], lastRenderedTimestamp: number, intervalMs: number): boolean {
  if (lastRenderedTimestamp < 0) return false;
  const firstNewBar = candles.find(candle => candle.timestamp > lastRenderedTimestamp);
  return !!firstNewBar && firstNewBar.timestamp > lastRenderedTimestamp + intervalMs;
}

function chartStyles(chart: Chart): Styles {
  const root = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
  const surface = token('--surface', '#ffffff');
  const text = token('--text', '#20242b');
  const muted = token('--text-secondary', '#586273');
  const border = token('--border', '#d6dce5');
  const accent = token('--accent', '#377bf2');
  const up = token('--success', '#176b45');
  const down = token('--danger', '#b42318');
  const current = chart.getStyles();
  const candleTooltip = current.candle.tooltip;
  const font = token('--font-stack', 'system-ui, sans-serif');
  return {
    ...current,
    grid: { ...current.grid, horizontal: { ...current.grid.horizontal, color: border }, vertical: { ...current.grid.vertical, color: border } },
    candle: {
      ...current.candle,
      bar: { ...current.candle.bar, upColor: up, downColor: down, noChangeColor: muted, upBorderColor: up, downBorderColor: down, noChangeBorderColor: muted, upWickColor: up, downWickColor: down, noChangeWickColor: muted },
      tooltip: {
        ...candleTooltip,
        title: { ...candleTooltip.title, family: font, size: 12, marginLeft: 8, marginRight: 8, marginTop: 4, marginBottom: 4 },
        legend: { ...candleTooltip.legend, family: font, size: 11, marginLeft: 8, marginRight: 8, marginTop: 4, marginBottom: 4 },
        rect: { ...candleTooltip.rect, color: surface, borderColor: border, borderSize: 1, paddingLeft: 6, paddingRight: 6, paddingTop: 5, paddingBottom: 5 },
      },
    },
    indicator: { ...current.indicator, ohlc: { ...current.indicator.ohlc, upColor: up, downColor: down, noChangeColor: muted } },
    xAxis: { ...current.xAxis, axisLine: { ...current.xAxis.axisLine, color: border }, tickLine: { ...current.xAxis.tickLine, color: border }, tickText: { ...current.xAxis.tickText, color: muted } },
    yAxis: { ...current.yAxis, axisLine: { ...current.yAxis.axisLine, color: border }, tickLine: { ...current.yAxis.tickLine, color: border }, tickText: { ...current.yAxis.tickText, color: muted } },
    crosshair: {
      ...current.crosshair,
      horizontal: { ...current.crosshair.horizontal, line: { ...current.crosshair.horizontal.line, color: accent }, text: { ...current.crosshair.horizontal.text, color: text, backgroundColor: surface } },
      vertical: { ...current.crosshair.vertical, line: { ...current.crosshair.vertical.line, color: accent }, text: { ...current.crosshair.vertical.text, color: text, backgroundColor: surface } },
    },
    overlay: { ...current.overlay, line: { ...current.overlay.line, color: accent }, point: { ...current.overlay.point, color: accent, activeColor: accent } },
  };
}

export function marketSourceLabel(snapshot: MarketFeedSnapshot | null): string {
  if (!snapshot) return 'Waiting for public market data';
  if (snapshot.delivery === 'cache') {
    if (snapshot.errorCode === 'blocked') return 'Cached public data · Binance access blocked';
    if (snapshot.errorCode === 'rate-limited') return 'Cached public data · rate limited · stale';
    if (snapshot.freshness === 'stale') return 'Cached public data · stale';
    return 'Recent cached public data';
  }
  if (snapshot.errorCode === 'blocked') return 'Binance public data is temporarily blocked';
  if (snapshot.errorCode === 'rate-limited') return 'Binance rate limit reached';
  if (snapshot.state === 'unavailable') return 'Public market data unavailable';
  if (snapshot.freshness === 'stale') return 'Binance source data is stale for this interval';
  return `Binance public data · acquired ${new Date(snapshot.acquiredAt).toLocaleTimeString()}`;
}

/** Key the stateful view by project so a prop switch cannot briefly render another project's choices or data. */
export function MarketChart(props: MarketChartProps) {
  return <MarketChartView key={props.projectId} {...props} />;
}

/** Trading-only read view. The bridge is injected by the host and never exposed as an action. */
function MarketChartView({ projectId, active, read, onUseSymbol }: MarketChartProps) {
  const initialChoice = rememberedMarketChartChoice(projectId, 'binance');
  const [symbol, setSymbol] = React.useState<MarketSymbol>(initialChoice.symbol);
  const [interval, setMarketInterval] = React.useState<MarketInterval>(initialChoice.interval);
  const [snapshot, setSnapshot] = React.useState<MarketFeedSnapshot | null>(null);
  const [drawing, setDrawing] = React.useState<'trend' | 'horizontal' | null>(null);
  const [pollGap, setPollGap] = React.useState(false);
  const [chartReady, setChartReady] = React.useState(false);
  const [error, setError] = React.useState('');
  const [errorScope, setErrorScope] = React.useState('');
  const [annotations, setAnnotations] = React.useState<Array<{ id: string; name: string }>>([]);
  const hostRef = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<Chart | null>(null);
  const readRef = React.useRef(read);
  readRef.current = read;
  const chartSnapshotRef = React.useRef<MarketFeedSnapshot | null>(null);
  const lastRenderedTimestampRef = React.useRef(-1);

  React.useEffect(() => {
    if (!active || !hostRef.current) return;
    setSnapshot(null);
    setError('');
    setErrorScope('');
    setChartReady(false);
    setDrawing(null);
    setAnnotations([]);
    setPollGap(false);
    chartSnapshotRef.current = null;
    lastRenderedTimestampRef.current = -1;
    let live = true;
    let chart: Chart | null = null;
    let poll: ReturnType<typeof setInterval> | undefined;
    let unsubscribeVisibility: (() => void) | undefined;
    let subscriber: ((bar: KLineData) => void) | undefined;
    let pollBusy = false;
    let restoredDrawings = false;
    let generation = 0;
    const request: MarketFeedRequest = { symbol, interval };
    const scope: MarketChartScope = { projectId, venue: 'binance', symbol, interval };

    const load = async () => {
      const ownGeneration = ++generation;
      try {
        const next = await readRef.current(request);
        if (!live || ownGeneration !== generation) return next;
        chartSnapshotRef.current = next;
        setSnapshot(next);
        setError(next.candles.length === 0 ? `Market data: ${next.errorCode ?? 'unavailable'}` : '');
        setErrorScope(marketChartScopeKey(scope));
        return next;
      } catch {
        if (live && ownGeneration === generation) { setError('Market data request failed'); setErrorScope(marketChartScopeKey(scope)); }
        return null;
      }
    };

    const setup = async () => {
      try {
        const kline = await import('klinecharts');
        if (!live || !hostRef.current) return;
        chart = kline.init(hostRef.current, { locale: 'en-US', timezone: 'UTC', zoomAnchor: 'cursor', layout: { yAxis: { position: 'right' } } });
        if (!chart) throw Error('CHART_INIT_FAILED');
        chartRef.current = chart;
        chart.setStyles(chartStyles(chart));
        chart.setDataLoader({
          getBars: async ({ type, timestamp, callback }) => {
            const result = type === 'init' ? await load() : chartSnapshotRef.current;
            if (!live) return;
            const bars = barsForLoad(result ? toChartData(result) : [], type, timestamp);
            callback(bars, { backward: false, forward: false });
            if (type === 'init' && bars.length) lastRenderedTimestampRef.current = bars[bars.length - 1].timestamp;
            if (type === 'init' && !restoredDrawings) {
              restoredDrawings = true;
              restoreMarketChartDrawings(chart!, scope, () => {
                setAnnotations(chart!.getOverlays({ groupId: DRAWING_GROUP }).map(overlay => ({ id: overlay.id, name: overlay.name })));
              });
              setAnnotations(chart!.getOverlays({ groupId: DRAWING_GROUP }).map(overlay => ({ id: overlay.id, name: overlay.name })));
            }
          },
          subscribeBar: ({ callback }) => { subscriber = callback; },
          unsubscribeBar: () => { subscriber = undefined; },
        } satisfies DataLoader);
        // Display precision only; order rules and analysis remain host-owned.
        chart.setSymbol({ ticker: symbol, pricePrecision: 2, volumePrecision: 4 });
        chart.setPeriod(periodFor(interval));
        chart.createIndicator('VOL');
        setChartReady(true);
        const pollOnce = async () => {
          if (!live || pollBusy || document.visibilityState === 'hidden') return;
          pollBusy = true;
          try {
            const result = await load();
            if (!live || !result || result.candles.length === 0 || !subscriber) return;
            const bars = toChartData(result);
            if (pollHasGap(bars, lastRenderedTimestampRef.current, INTERVAL_DURATION[interval])) setPollGap(true);
            const pending = barsAfterPoll(bars, lastRenderedTimestampRef.current);
            for (const bar of pending) {
              subscriber(bar);
              lastRenderedTimestampRef.current = bar.timestamp;
            }
          } finally { pollBusy = false; }
        };
        poll = globalThis.setInterval(() => { void pollOnce(); }, POLL_MS);
        const onVisibility = () => { if (document.visibilityState === 'visible') void pollOnce(); };
        document.addEventListener('visibilitychange', onVisibility);
        unsubscribeVisibility = () => document.removeEventListener('visibilitychange', onVisibility);
        const resizeObserver = new ResizeObserver(() => chart?.resize());
        resizeObserver.observe(hostRef.current!);
        const themeObserver = new MutationObserver(() => chart?.setStyles(chartStyles(chart!)));
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
        const stopObservers = () => { resizeObserver.disconnect(); themeObserver.disconnect(); };
        const oldCleanup = unsubscribeVisibility;
        unsubscribeVisibility = () => { oldCleanup?.(); stopObservers(); };
      } catch {
        if (live) { setError('Chart could not be initialized'); setErrorScope(marketChartScopeKey(scope)); }
      }
    };
    void setup();
    return () => {
      live = false;
      generation++;
      if (poll) clearInterval(poll);
      unsubscribeVisibility?.();
      subscriber = undefined;
      if (chart) captureMarketChartDrawings(scope, chart.getOverlays({ groupId: DRAWING_GROUP }));
      chartRef.current = null;
      if (chart) import('klinecharts').then(module => module.dispose(chart!)).catch(() => undefined);
      setChartReady(false);
    };
  }, [active, projectId, symbol, interval]);

  const refreshAnnotations = () => {
    setAnnotations(chartRef.current?.getOverlays({ groupId: DRAWING_GROUP }).map(overlay => ({ id: overlay.id, name: overlay.name })) ?? []);
  };
  const addDrawing = (kind: 'trend' | 'horizontal') => {
    const chart = chartRef.current;
    if (!chartReady || !chart) return;
    if (chart.getOverlays({ groupId: DRAWING_GROUP }).length >= MAX_MARKET_CHART_DRAWINGS_PER_SCOPE) {
      setError(`Drawing limit reached: up to ${MAX_MARKET_CHART_DRAWINGS_PER_SCOPE} annotations per project, symbol, and interval.`);
      setErrorScope(currentScopeKey);
      return;
    }
    setDrawing(kind);
    addMarketChartDrawing(chart, kind, refreshAnnotations);
    refreshAnnotations();
  };

  const changeSymbol = (next: MarketSymbol) => {
    rememberMarketChartChoice(projectId, { symbol: next, interval }, 'binance');
    setSnapshot(null); setError(''); setErrorScope(''); setChartReady(false); setDrawing(null); setAnnotations([]);
    setSymbol(next);
  };
  const changeInterval = (next: MarketInterval) => {
    rememberMarketChartChoice(projectId, { symbol, interval: next }, 'binance');
    setSnapshot(null); setError(''); setErrorScope(''); setChartReady(false); setDrawing(null); setAnnotations([]);
    setMarketInterval(next);
  };

  if (!active) return null;
  const shownSnapshot = snapshot?.venue === 'binance' && snapshot?.symbol === symbol && snapshot.interval === interval ? snapshot : null;
  const currentScopeKey = marketChartScopeKey({ projectId, venue: 'binance', symbol, interval });

  return <section className="market-chart" aria-label="Public Binance market chart" data-active={active ? 'true' : 'false'}>
    <header className="market-chart-header">
      <div><h3><bdi>{symbol}</bdi> · Market chart</h3><p className="market-chart-source" role="status">{marketSourceLabel(shownSnapshot)}</p>{shownSnapshot?.candles.length ? <p className="market-chart-quote"><strong><bdi dir="ltr">{shownSnapshot.candles[shownSnapshot.candles.length - 1].close}</bdi></strong><span>USDT · latest candle close</span></p> : null}</div>
      <div className="market-chart-controls">
        <label>Symbol <select aria-label="Market symbol" value={symbol} onChange={event => changeSymbol(event.target.value as MarketSymbol)}>
          {MARKET_SYMBOLS.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label><span className="market-chart-catalog-note">Supported symbols: BTCUSDT, ETHUSDT, BNBUSDT</span>
        <label>Interval <select aria-label="Chart interval" value={interval} onChange={event => changeInterval(event.target.value as MarketInterval)}>
          {MARKET_INTERVALS.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <button type="button" disabled={!chartReady} onClick={() => addDrawing('trend')}>Trend line</button>
        <button type="button" disabled={!chartReady} onClick={() => addDrawing('horizontal')}>Horizontal line</button>
        <button type="button" disabled={!chartReady || annotations.length === 0} aria-label={`Clear drawings for this project · Binance ${symbol} · ${interval}`} onClick={() => {
          const chart = chartRef.current;
          if (!chart) return;
          clearMarketChartDrawingScope(chart, { projectId, venue: 'binance', symbol, interval });
          setAnnotations([]); setDrawing(null);
        }}>Clear drawings for this project · {symbol} · {interval}</button>
        {annotations.map((annotation, index) => <button key={annotation.id} type="button" disabled={!chartReady} onClick={() => {
          const chart = chartRef.current;
          if (!chart || !removeMarketChartDrawing(chart, annotation.id)) return;
          setAnnotations(chart.getOverlays({ groupId: DRAWING_GROUP }).map(overlay => ({ id: overlay.id, name: overlay.name })));
          captureMarketChartDrawings({ projectId, venue: 'binance', symbol, interval }, chart.getOverlays({ groupId: DRAWING_GROUP }));
        }}>Remove {annotation.name === 'segment' ? 'trend line' : 'horizontal line'} {index + 1} for this project view</button>)}
        {onUseSymbol && <button type="button" onClick={() => onUseSymbol(symbol)}>Use {symbol} in next analysis</button>}
      </div>
    </header>
    {shownSnapshot?.sourceTime !== null && shownSnapshot?.sourceTime !== undefined && <p className="market-chart-meta">
      Source: Binance · {symbol} · {interval} · source time {new Date(shownSnapshot.sourceTime).toLocaleString()} · acquired {new Date(shownSnapshot.acquiredAt).toLocaleString()} · {shownSnapshot.candles[shownSnapshot.candles.length - 1]?.closed ? 'last candle closed' : 'last candle open'}{shownSnapshot.hasGaps || pollGap ? ' · gaps in history' : ''}
    </p>}
    {error && errorScope === currentScopeKey && <p role="alert" className="market-chart-error">{error}</p>}
    {!shownSnapshot?.candles.length && <p className="market-chart-empty">Candles and volume will appear when public data is available.</p>}
    <div className="market-chart-canvas" ref={hostRef}  aria-label={`${symbol} ${interval} candlestick chart with volume`} />
    {drawing && <span className="market-chart-drawing-state" role="status">{drawing === 'trend' ? 'Trend line tool selected' : 'Horizontal line tool selected'}</span>}
    <p className="market-chart-note">Read-only public market data. Drawings are temporary in-memory display annotations for this Studio project and instrument; they do not change analysis snapshots or orders and are not saved to disk.</p>
  </section>;
}
