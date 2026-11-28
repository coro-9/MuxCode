// Optional bottom Terminal panel (beta.12.4): a read-only view of the
// selected conversation's sanitized agent tool activity. This is NOT a
// shell — it renders the same OwnedToolActivity records the timeline
// already shows (secret-redacted upstream), so no raw process authority
// or credentials can ever appear here.

import * as React from 'react';
import { useRef, useState } from 'react';
import type { en } from './locales/en.js';
import type { OwnedToolActivity } from './tool-timeline.js';
import { Icon } from './primitives.js';

const MIN_HEIGHT = 96;
const MAX_HEIGHT = 480;
const DEFAULT_HEIGHT = 160;

export function flattenWork(
  turns: readonly { work?: readonly OwnedToolActivity[] }[],
): readonly OwnedToolActivity[] {
  const out: OwnedToolActivity[] = [];
  for (const turn of turns) for (const w of turn.work ?? []) out.push(w);
  return out;
}

export function TerminalPanel(props: {
  t: typeof en;
  activities: readonly OwnedToolActivity[];
  onClose: () => void;
}): React.ReactElement {
  const { t } = props;
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const drag = useRef<{ startY: number; startH: number } | null>(null);

  const onDragStart = (e: React.PointerEvent): void => {
    drag.current = { startY: e.clientY, startH: height };
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent): void => {
    if (drag.current === null) return;
    const next = Math.min(
      MAX_HEIGHT,
      Math.max(MIN_HEIGHT, drag.current.startH + (drag.current.startY - e.clientY)),
    );
    setHeight(next);
  };
  const onDragEnd = (): void => {
    drag.current = null;
  };

  return (
    <section
      className="terminal-panel"
      aria-label={t.terminalTitle}
      style={{ height }}
      data-panel="terminal"
    >
      <div
        className="terminal-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label={t.terminalResize}
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
      />
      <header className="terminal-head">
        <Icon name="terminal" />
        <span className="terminal-title">{t.terminalTitle}</span>
        <span className="muted small">{t.terminalReadOnly}</span>
        <span style={{ flex: 1 }} />
        <button
          className="icon-btn"
          aria-label={t.close}
          onClick={props.onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      <div className="terminal-body scroll-quiet" role="log" aria-live="off">
        {props.activities.length === 0 && (
          <p className="muted small">{t.terminalEmpty}</p>
        )}
        {props.activities.map((a) => (
          <div key={a.invocationId} className="terminal-row" data-state={a.state}>
            <span className={`term-dot ${a.state}`} aria-hidden="true" />
            <span className="mono">{a.title}</span>
            {a.command !== undefined && (
              <span className="mono muted">{a.command}</span>
            )}
            <span className="muted small">{a.state}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
