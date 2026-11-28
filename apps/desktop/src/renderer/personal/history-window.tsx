import * as React from 'react';

const ESTIMATE = 180, OVERSCAN = 500, MAX_ROWS = 48;
const chatHeights = new Map<string, Map<string, number>>();
function HistoryItemBody<T>({ row, renderRow }: { row: T; renderRow: (row: T) => React.ReactNode }) { return <>{renderRow(row)}</>; }
const HistoryItem = React.memo(HistoryItemBody) as typeof HistoryItemBody;
export function historyRange(offsets: readonly number[], top: number, height: number) {
  const count = offsets.length - 1;
  let start = 0;
  while (start < count && offsets[start + 1]! < Math.max(0, top - OVERSCAN)) start++;
  let end = start;
  while (end < count && offsets[end]! < top + height + OVERSCAN && end - start < MAX_ROWS) end++;
  return { start, end: Math.min(count, Math.max(start + 1, end)) };
}

/** Measured variable-height presentation. Unmounting a row has no host side effects. */
export function HistoryWindow<T extends { readonly id: string }>({ rows, scrollRef, renderRow, chatId }: {
  rows: readonly T[]; scrollRef: React.RefObject<HTMLDivElement>; renderRow: (row: T) => React.ReactNode; chatId: string;
}): React.ReactElement {
  const root = React.useRef<HTMLDivElement>(null);
  const heights = React.useRef(chatHeights.get(chatId) ?? new Map<string, number>());
  chatHeights.set(chatId, heights.current);
  const elements = React.useRef(new Map<string, HTMLDivElement>());
  const anchor = React.useRef<{ id: string; y: number }>();
  const pendingAnchor = React.useRef<{ id: string; y: number }>();
  const correctedScrollTop = React.useRef<number>();
  const captureAnchor = () => {
    const viewport = scrollRef.current?.getBoundingClientRect();
    if (!viewport) return undefined;
    const visible = [...elements.current.entries()].map(([id, row]) => ({ id, rect: row.getBoundingClientRect() }))
      .filter(row => row.rect.bottom > viewport.top && row.rect.top < viewport.bottom)
      .sort((a, b) => a.rect.top - b.rect.top)[0];
    return visible ? { id: visible.id, y: visible.rect.top - viewport.top } : undefined;
  };
  const [revision, revise] = React.useReducer(n => n + 1, 0);
  const measurementFrame = React.useRef(0);
  React.useEffect(() => () => cancelAnimationFrame(measurementFrame.current), []);
  const [viewport, setViewport] = React.useState({ top: Number.MAX_SAFE_INTEGER, height: 800 });
  const previous = React.useRef<{ ids: string[]; offsets: number[] }>();
  const offsets = React.useMemo(() => { const result = [0]; for (const row of rows) result.push(result.at(-1)! + (heights.current.get(row.id) ?? ESTIMATE)); return result; }, [rows, revision]);
  const top = Math.min(viewport.top, Math.max(0, offsets.at(-1)! - viewport.height));
  const { start, end } = historyRange(offsets, top, viewport.height);
  React.useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const read = () => {
      // Our correction also emits scroll. Do not replace the transaction's
      // original pixel target with its rounded intermediate position.
      if (el.scrollTop !== correctedScrollTop.current) {
        correctedScrollTop.current = undefined;
        pendingAnchor.current = undefined;
        anchor.current = captureAnchor();
      }
      setViewport({ top: Math.max(0, el.scrollTop - (root.current?.offsetTop ?? 0)), height: el.clientHeight });
    };
    read(); el.addEventListener('scroll', read, { passive: true });
    const resize = new ResizeObserver(read); resize.observe(el);
    return () => { el.removeEventListener('scroll', read); resize.disconnect(); };
  }, [scrollRef]);
  React.useLayoutEffect(() => {
    const el = scrollRef.current, old = previous.current;
    if (el && old && old.ids.length && old.offsets !== offsets) {
      pendingAnchor.current ??= anchor.current;
      const relative = Math.max(0, el.scrollTop - (root.current?.offsetTop ?? 0));
      let index = 0; while (index + 1 < old.ids.length && old.offsets[index + 1]! <= relative) index++;
      const nextIndex = rows.findIndex(row => row.id === old.ids[index]);
      if (nextIndex >= 0) {
        el.scrollTop += offsets[nextIndex]! - old.offsets[index]!;
        correctedScrollTop.current = el.scrollTop;
      }
    }
    // Estimated offsets bring the old anchor back into the mounted window.
    // Once mounted, correct against its actual viewport pixel, including prefix
    // controls and asynchronously measured row heights.
    const pending = pendingAnchor.current;
    const element = pending && elements.current.get(pending.id);
    if (el && pending && element) {
      el.scrollTop += element.getBoundingClientRect().top - el.getBoundingClientRect().top - pending.y;
      correctedScrollTop.current = el.scrollTop;
      anchor.current = pending;
      pendingAnchor.current = undefined;
    }
    previous.current = { ids: rows.map(row => row.id), offsets };
    if (!pendingAnchor.current && !anchor.current) anchor.current = captureAnchor();
  }, [rows, offsets, scrollRef, start, end]);
  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.historyId!;
        const height = entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
        if (height > 0 && Math.abs((heights.current.get(id) ?? ESTIMATE) - height) > 1) { heights.current.set(id, height); changed = true; }
      }
      // A range change can replace this observer before the frame runs. The
      // cache already contains these heights, so keep its invalidation alive
      // across observer replacement; only component unmount cancels the work.
      if (changed) { cancelAnimationFrame(measurementFrame.current); measurementFrame.current = requestAnimationFrame(revise); }
    });
    for (const element of elements.current.values()) observer.observe(element);
    return () => { observer.disconnect(); };
  }, [start, end, rows]);
  return <div ref={root} className="pm-history-window" style={{ position: 'relative', overflowAnchor: 'none' }}>
    <div aria-hidden="true" style={{ height: offsets[start] }}/>
    {rows.slice(start, end).map(row => <div key={row.id} data-history-id={row.id} ref={element => { if (element) elements.current.set(row.id, element); else elements.current.delete(row.id); }} style={{ display: 'flow-root' }}><HistoryItem row={row} renderRow={renderRow}/></div>)}
    <div aria-hidden="true" style={{ height: offsets.at(-1)! - offsets[end]! }}/>
  </div>;
}
