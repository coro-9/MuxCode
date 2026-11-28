import type { Overlay, OverlayCreate } from 'klinecharts';
import type { MarketInterval, MarketSymbol } from '../../shared/market-feed.js';

export type MarketChartVenue = string;
export interface MarketChartScope {
  projectId: string;
  venue: MarketChartVenue;
  symbol: MarketSymbol;
  interval: MarketInterval;
}
export interface MarketChartChoice { symbol: MarketSymbol; interval: MarketInterval }

const MAX_SCOPES = 12;
const MAX_PROJECTS = 12;
const MAX_DRAWINGS_PER_SCOPE = 24;
const DRAWING_GROUP = 'mux-market-user-drawing';
const drawingsByScope = new Map<string, OverlayCreate[]>();
const choicesByProject = new Map<string, MarketChartChoice>();

export function marketChartScopeKey(scope: MarketChartScope): string {
  return JSON.stringify([scope.projectId, scope.venue, scope.symbol, scope.interval]);
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

export function rememberedMarketChartChoice(projectId: string, venue: MarketChartVenue = 'binance'): MarketChartChoice {
  return choicesByProject.get(choiceKey(projectId, venue)) ?? { symbol: 'BTCUSDT', interval: '1h' };
}

export function rememberMarketChartChoice(projectId: string, choice: MarketChartChoice, venue: MarketChartVenue = 'binance'): void {
  rememberBounded(choicesByProject, choiceKey(projectId, venue), choice, MAX_PROJECTS);
}

function choiceKey(projectId: string, venue: MarketChartVenue): string { return JSON.stringify([projectId, venue]); }

export function captureMarketChartDrawings(scope: MarketChartScope, overlays: readonly Overlay[]): void {
  const saved = overlays.filter(overlay => overlay.groupId === DRAWING_GROUP).slice(-MAX_DRAWINGS_PER_SCOPE).map(overlay => ({
    name: overlay.name,
    groupId: DRAWING_GROUP,
    points: overlay.points.map(point => ({ timestamp: point.timestamp, dataIndex: point.dataIndex, value: point.value })),
    visible: overlay.visible,
    lock: overlay.lock,
    zLevel: overlay.zLevel,
    needDefaultPointFigure: overlay.needDefaultPointFigure,
    needDefaultXAxisFigure: overlay.needDefaultXAxisFigure,
    needDefaultYAxisFigure: overlay.needDefaultYAxisFigure,
    mode: overlay.mode,
    modeSensitivity: overlay.modeSensitivity,
    styles: overlay.styles ?? undefined,
  } satisfies OverlayCreate));
  rememberBounded(drawingsByScope, marketChartScopeKey(scope), saved, MAX_SCOPES);
}

export function rememberedMarketChartDrawings(scope: MarketChartScope): OverlayCreate[] {
  return (drawingsByScope.get(marketChartScopeKey(scope)) ?? []).map(overlay => ({
    ...overlay,
    points: overlay.points?.map(point => ({ ...point })) ?? [],
  }));
}

export function restoreMarketChartDrawings(chart: Pick<import('klinecharts').Chart, 'createOverlay'>, scope: MarketChartScope, onChange?: () => void): string[] {
  const saved = rememberedMarketChartDrawings(scope).map(overlay => ({
    ...overlay,
    onRemoved: onChange ? () => queueMicrotask(onChange) : undefined,
  }));
  if (!saved.length) return [];
  const result = chart.createOverlay(saved);
  return (Array.isArray(result) ? result : [result]).filter((id): id is string => typeof id === 'string');
}

export function addMarketChartDrawing(chart: Pick<import('klinecharts').Chart, 'createOverlay'>, kind: 'trend' | 'horizontal', onChange?: () => void): string | null {
  const id = chart.createOverlay({
    name: kind === 'trend' ? 'segment' : 'horizontalStraightLine',
    groupId: DRAWING_GROUP,
    onDrawEnd: onChange ? () => onChange() : undefined,
    onRemoved: onChange ? () => queueMicrotask(onChange) : undefined,
  });
  return typeof id === 'string' ? id : null;
}

export function removeMarketChartDrawing(chart: Pick<import('klinecharts').Chart, 'removeOverlay'>, id: string): boolean {
  return chart.removeOverlay({ id, groupId: DRAWING_GROUP });
}

export function clearMarketChartDrawingScope(chart: Pick<import('klinecharts').Chart, 'removeOverlay'>, scope: MarketChartScope): boolean {
  const removed = chart.removeOverlay({ groupId: DRAWING_GROUP });
  captureMarketChartDrawings(scope, []);
  return removed;
}

export const MAX_MARKET_CHART_DRAWINGS_PER_SCOPE = MAX_DRAWINGS_PER_SCOPE;
export const MARKET_CHART_DRAWING_GROUP = DRAWING_GROUP;
