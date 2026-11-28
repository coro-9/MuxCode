// MuxBot scene (contract §11): a roofless office world rendered as a
// top-down floor plan. Offices are fixed footprints on a 16-unit grid;
// seats are fixed slots anchored to desks/tables; one Mux robot per seat.
// Pan/zoom via react-zoom-pan-pinch; office drag persists through the
// store (16-unit snap). No world mutation happens renderer-side.

import * as React from 'react';
import { TransformComponent, TransformWrapper, useTransformContext, useTransformEffect, type ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import {
  MUXBOT_LIMITS,
  defaultRoleFor,
  suggestedWorkerLabel,
  slotsFor,
  type MuxBotAssignment,
  type MuxBotDetail,
  type MuxBotOffice,
  type MuxBotOfficeType,
  type SlotKey,
} from '../../muxbot/contracts.js';
import { MuxBotCharacterV2 } from './approved-v2/MuxBotCharacterV2.js';
import type { CharacterFeedback, OutputScope } from './approved-v2/character-v2.mjs';
import { SEAT_CENTER, STATION_ASPECT, STATION_LABEL_H, characterPropsFor, stationAnchors } from './companion-adapter.js';
import { livePulses, type LedgerContext, type MuxPulse } from './ledger.js';
import type { MuxBotState } from './state.js';

export type Selection =
  | { readonly kind: 'project' }
  | { readonly kind: 'office'; readonly id: string }
  | { readonly kind: 'bot'; readonly id: string }
  | { readonly kind: 'seat'; readonly officeId: string; readonly slotKey: SlotKey };

/** Matches the store's authoritative footprints (store.ts MANAGEMENT_SIZE /
 * WORK_SIZE) so renderer geometry and placement invariants agree. */
export const OFFICE_SIZE = {
  management: { w: 640, h: 480 },
  work: { w: 720, h: 480 },
} as const;

const HEAD_H = 34;

/** Loose drag bounds — the store accepts any 16-grid position, so the clamp
 * only prevents flinging a room irrecoverably far off-canvas. */
const DRAG_BOUNDS = { min: -1024, max: 4096 };

// ── Floor plans ─────────────────────────────────────────────────────────────
// Seat anchors are room-space centers; furniture rects sit under/behind them.
// Management: manager desk (top-center), meeting table w/ five chairs,
// coordinator desk (bottom-right). Work: supervisor desk (top-center), six
// worker desks in a 3×2 grid, coordinator desk (top-right).

export interface FurnRect {
  readonly cls: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const FURNITURE: Record<MuxBotOfficeType, readonly FurnRect[]> = {
  management: [
    { cls: 'mb-furn-desk', x: 258, y: 66, w: 124, h: 38 }, // manager desk
    { cls: 'mb-furn-table', x: 196, y: 210, w: 248, h: 96 }, // meeting table
    { cls: 'mb-furn-desk mb-furn-coord', x: 520, y: 386, w: 88, h: 34 }, // coordinator desk
    { cls: 'mb-furn-plant', x: 26, y: 396, w: 22, h: 22 }, // corner plant
  ],
  work: [
    { cls: 'mb-furn-desk', x: 290, y: 62, w: 140, h: 38 }, // supervisor desk
    { cls: 'mb-furn-desk', x: 55, y: 172, w: 150, h: 38 }, // worker row 1
    { cls: 'mb-furn-desk', x: 285, y: 172, w: 150, h: 38 },
    { cls: 'mb-furn-desk', x: 515, y: 172, w: 150, h: 38 },
    { cls: 'mb-furn-desk', x: 55, y: 328, w: 150, h: 38 }, // worker row 2
    { cls: 'mb-furn-desk', x: 285, y: 328, w: 150, h: 38 },
    { cls: 'mb-furn-desk', x: 515, y: 328, w: 150, h: 38 },
    { cls: 'mb-furn-desk mb-furn-coord', x: 622, y: 58, w: 80, h: 32 }, // coordinator desk
    { cls: 'mb-furn-plant', x: 26, y: 60, w: 22, h: 22 },
  ],
};

/** Station rects per office type (Approved V2): normalized anchors over the
 * live floor area — height reserves the header strip plus the identity row
 * that rides under each station's artwork. */
function stationsFor(officeType: MuxBotOfficeType): Readonly<Record<string, { x: number; y: number; w: number }>> {
  const size = OFFICE_SIZE[officeType];
  const anchors = stationAnchors(officeType, size.w, size.h - HEAD_H - STATION_LABEL_H);
  const map: Record<string, { x: number; y: number; w: number }> = {};
  for (const [slot, a] of Object.entries(anchors)) map[slot] = { x: a.x, y: a.y, w: a.width };
  return map;
}

export const STATIONS: Record<MuxBotOfficeType, Readonly<Record<string, { x: number; y: number; w: number }>>> = {
  management: stationsFor('management'),
  work: stationsFor('work'),
};

const ACTIVE_STATES: readonly string[] = ['queued', 'running', 'waiting-approval', 'waiting-user', 'pause-requested', 'paused', 'cancelling'];

// ── Camera math (measured; mirrors the reviewed reference) ─────────────────
// viewportPx = world * scale + translationPx. All transforms go through the
// existing react-zoom-pan-pinch instance — no second camera system.
interface WorldRect { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
const clampN = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

function fitRects(rects: readonly WorldRect[], vw: number, vh: number, pad = 32): { x: number; y: number; scale: number } {
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  const natural = Math.min((vw - 2 * pad) / (right - left), (vh - 2 * pad) / (bottom - top));
  const scale = clampN(natural, MUXBOT_LIMITS.scaleMin, 1.25);
  return { x: vw / 2 - ((left + right) / 2) * scale, y: vh / 2 - ((top + bottom) / 2) * scale, scale };
}

/** The seat's world-space station rect (office position + kit anchor),
 * padded for camera focus. */
function seatRect(office: MuxBotOffice, slotKey: string): WorldRect | null {
  const a = STATIONS[office.type][slotKey];
  if (!a) return null;
  return {
    x: office.position.x + a.x - 24,
    y: office.position.y + HEAD_H + a.y - 24,
    w: a.w + 48,
    h: a.w * STATION_ASPECT + STATION_LABEL_H + 48,
  };
}

/** Work offices with a live job touching both them and their management
 * office — the only parent links allowed to glow. Also returns live custom
 * link ids: a job whose route carries a completed/running tagged handoff. */
function activeLinks(detail: MuxBotDetail): { parents: Set<string>; links: Set<string> } {
  const parents = new Set<string>();
  const links = new Set<string>();
  for (const job of detail.jobs) {
    if (!ACTIVE_STATES.includes(job.state)) continue;
    const touched = new Set(job.route.map((s) => s.officeId));
    for (const o of detail.offices) {
      if (o.type === 'work' && o.parentManagementOfficeId && touched.has(o.id) && touched.has(o.parentManagementOfficeId)) {
        parents.add(o.id);
      }
    }
    for (const s of job.route) {
      if (s.linkId && (s.status === 'completed' || s.status === 'running')) links.add(s.linkId);
    }
  }
  return { parents, links };
}

function Seat({
  detail,
  deltas,
  office,
  slotKey,
  bot,
  selected,
  getViewport,
  onSelect,
  onOpenOutput,
  signals,
}: {
  readonly detail: MuxBotDetail;
  readonly deltas: Readonly<Record<string, string>>;
  readonly office: MuxBotOffice;
  readonly slotKey: SlotKey;
  readonly bot: MuxBotAssignment | null;
  readonly selected: Selection;
  readonly getViewport?: (() => HTMLElement | null) | undefined;
  readonly onSelect: (sel: Selection) => void;
  readonly onOpenOutput?: ((scope: OutputScope) => void) | undefined;
  /** Replay-only: deterministic outcome glyph derived from the cursor event. */
  readonly signals?: ReadonlyMap<string, CharacterFeedback> | undefined;
}): JSX.Element | null {
  const station = STATIONS[office.type][slotKey];
  if (!station) return null;
  const role = defaultRoleFor(slotKey);
  const isSel =
    (bot !== null && selected.kind === 'bot' && selected.id === bot.id) ||
    (selected.kind === 'seat' && selected.officeId === office.id && selected.slotKey === slotKey);

  // Occupied → the approved V2 station leaf (robot + desk + rear-facing
  // laptop + white output bubble in one DOM unit). Every occupied seat gets
  // the full approved station; the leaf owns all character state.
  if (bot) {
    return (
      <div
        className={`mb-seat-station${isSel ? ' mb-selected' : ''}`}
        style={{ left: station.x, top: station.y, width: station.w, height: station.w * STATION_ASPECT + STATION_LABEL_H }}
        data-seat={slotKey}
        tabIndex={0}
        role="group"
        aria-label={`${bot.name} - ${role} - select bot settings`}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); onSelect({kind:'bot',id:bot.id}); } }}
        onClick={(e) => {
          // Direct bot selection: a robot/desk/laptop click picks THIS bot
          // and never falls through to the office select. Interactive leaf
          // controls (the white '…' output bubble) keep their own behavior —
          // opening output must not change selection.
          if ((e.target as HTMLElement).closest('button')) return;
          e.stopPropagation();
          onSelect({ kind: 'bot', id: bot.id });
        }}
      >
        {(role === 'manager' || role === 'coordinator') && <span className="mb-control-role" title={role === 'manager' ? 'Planning, decisions and final report' : 'Work packet dispatch and coordination'}>{role === 'manager' ? 'Manager' : 'Coordinator'}</span>}
        <MuxBotCharacterV2
          {...characterPropsFor(detail, deltas, bot, office, { feedback: signals?.get(bot.id) })}
          getViewport={getViewport}
          onOpenFullOutput={onOpenOutput}
        />
      </div>
    );
  }

  // Empty → unchanged add-a-bot target, centered on the station rect.
  return (
    <button
      type="button"
      className={`mb-seat mb-seat-empty${isSel ? ' mb-selected' : ''}`}
      style={{ left: station.x + station.w / 2, top: station.y + station.w * SEAT_CENTER }}
      data-seat={slotKey}
      title={`Empty ${role} seat — click to add a bot`}
      aria-label={`Add bot: ${role} seat`}
      onClick={(e) => {
        e.stopPropagation();
        onSelect({ kind: 'seat', officeId: office.id, slotKey });
      }}
    >
      <span className="mb-chair" aria-hidden="true" />
      <span className="mb-seat-plus" aria-hidden="true">+</span>
      <span className="mb-seat-label">
        {slotKey.startsWith('worker-') ? suggestedWorkerLabel(office.workflowProfile, slotKey) : role}
      </span>
    </button>
  );
}

function OfficeRoom({
  detail,
  deltas,
  office,
  status,
  selected,
  getViewport,
  onSelect,
  onOpenOutput,
  onDragEnd,
  readOnly = false,
  signals,
}: {
  readonly detail: MuxBotDetail;
  readonly deltas: Readonly<Record<string, string>>;
  readonly office: MuxBotOffice;
  readonly status: 'working' | 'queued' | null;
  readonly selected: Selection;
  readonly getViewport?: (() => HTMLElement | null) | undefined;
  readonly onSelect: (sel: Selection) => void;
  readonly signals?: ReadonlyMap<string, CharacterFeedback> | undefined;
  readonly onOpenOutput?: ((scope: OutputScope) => void) | undefined;
  readonly onDragEnd: (office: MuxBotOffice, pos: { x: number; y: number }) => void;
  readonly readOnly?: boolean;
}): JSX.Element {
  const ctx = useTransformContext();
  const [drag, setDrag] = React.useState<{ x: number; y: number } | null>(null);
  const dragOrigin = React.useRef<{ pointerId: number; px: number; py: number; x: number; y: number } | null>(null);
  const moved = React.useRef(false);

  const size = OFFICE_SIZE[office.type];
  const slots = slotsFor(office.type);
  const pos = drag ?? office.position;

  const cancelDrag = React.useCallback(() => {
    dragOrigin.current = null;
    moved.current = false;
    setDrag(null);
  }, []);

  // Escape cancels an in-progress drag without committing.
  React.useEffect(() => {
    if (drag === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancelDrag();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [drag, cancelDrag]);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || dragOrigin.current || readOnly) return;
    dragOrigin.current = { pointerId: e.pointerId, px: e.clientX, py: e.clientY, x: office.position.x, y: office.position.y };
    moved.current = false;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag(office.position);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const o = dragOrigin.current;
    if (!o || e.pointerId !== o.pointerId) return;
    const scale = ctx.state.scale || 1;
    const dx = (e.clientX - o.px) / scale;
    const dy = (e.clientY - o.py) / scale;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved.current = true;
    const snap = (v: number) => Math.round(v / 16) * 16;
    setDrag({
      x: clampN(snap(o.x + dx), DRAG_BOUNDS.min, DRAG_BOUNDS.max - size.w),
      y: clampN(snap(o.y + dy), DRAG_BOUNDS.min, DRAG_BOUNDS.max - size.h),
    });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const o = dragOrigin.current;
    if (!o || e.pointerId !== o.pointerId) return;
    dragOrigin.current = null;
    const final = drag;
    setDrag(null);
    if (final && moved.current && (final.x !== office.position.x || final.y !== office.position.y)) onDragEnd(office, final);
  };

  const occupied = slots.filter((s) => office.slots[s]).length;

  // Approved V2: occupied stations draw their own desk — hide only the old
  // desk rects a station now covers (never the shared table or plants).
  const stations = STATIONS[office.type];
  const covered = (f: FurnRect): boolean => {
    if (!f.cls.includes('furn-desk')) return false;
    return slots.some((slot) => {
      if (!office.slots[slot]) return false;
      const s = stations[slot];
      if (!s) return false;
      const sh = s.w * STATION_ASPECT + STATION_LABEL_H;
      return s.x < f.x + f.w && s.x + s.w > f.x && s.y < f.y + f.h && s.y + sh > f.y;
    });
  };

  return (
    <section
      className={`mb-office mb-office-${office.type}${office.enabled ? '' : ' mb-disabled'}${selected.kind === 'office' && selected.id === office.id ? ' mb-selected' : ''}`}
      style={{ left: pos.x, top: pos.y, width: size.w, height: size.h }}
      data-office-id={office.id}
      onClick={() => onSelect({ kind: 'office', id: office.id })}
      aria-label={`${office.name || office.type} office`}
    >
      <header
        className="mb-office-head mb-drag-handle"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span className={`mb-office-tag mb-tag-${office.type}`}>{office.type === 'management' ? 'Management' : 'Work'}</span>
        <strong className="mb-office-name">{office.name || (office.type === 'management' ? 'Management Office' : 'Work Office')}</strong>
        {status !== null ? <span className={`mb-office-status mb-office-status-${status}`}>{status === 'working' ? 'Working' : 'Queued'}</span> : null}
        {!office.enabled ? <span className="mb-office-status mb-office-status-off">Office stopped</span> : null}
        <span className="mb-office-count">{occupied}/{slots.length}</span>
      </header>
      <div className="mb-floor" style={{ top: HEAD_H }}>
        {FURNITURE[office.type].map((f, i) =>
          covered(f) ? null : (
            <span key={i} className={`mb-furn ${f.cls}`} style={{ left: f.x, top: f.y, width: f.w, height: f.h }} aria-hidden="true" />
          ),
        )}
        {slots.map((slot) => {
          const botId = office.slots[slot];
          const bot = botId ? detail.bots.find((b) => b.id === botId) ?? null : null;
          return (
            <Seat
              key={slot}
              detail={detail}
              deltas={deltas}
              office={office}
              slotKey={slot}
              bot={bot}
              selected={selected}
              getViewport={getViewport}
              onSelect={onSelect}
              onOpenOutput={onOpenOutput}
              signals={signals}
            />
          );
        })}
      </div>
    </section>
  );
}

/** Subtle curved path from each work office to its parent management office,
 * drawn under the rooms; the receiving end carries a small arrowhead. Live
 * links (a real active job spanning both offices) get the accent stroke.
 * Handoff pulses (final pass §07) ride the SAME path as SMIL motion — they
 * exist only while a real handoff event is inside its TTL and never persist. */
function Links({
  detail,
  pulses,
  reducedMotion,
  onPacket,
}: {
  readonly detail: MuxBotDetail;
  readonly pulses: readonly MuxPulse[];
  readonly reducedMotion: boolean;
  readonly onPacket?: ((pulse: MuxPulse) => void) | undefined;
}): JSX.Element {
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const offices = detail.offices;
  const byId = new Map(offices.map((o) => [o.id, o]));
  const live = activeLinks(detail);
  const segs: { d: string; key: string; linkId: string | null; fromOfficeId: string; toOfficeId: string; live: boolean; custom: boolean; disabled: boolean; xs: number[]; ys: number[] }[] = [];
  // Management → Work reporting lines (unchanged look).
  for (const o of offices) {
    if (o.type !== 'work' || !o.parentManagementOfficeId) continue;
    const p = byId.get(o.parentManagementOfficeId);
    if (!p) continue;
    const x1 = p.position.x + OFFICE_SIZE.management.w / 2;
    const y1 = p.position.y + OFFICE_SIZE.management.h; // mgmt bottom edge
    const x2 = o.position.x + OFFICE_SIZE.work.w / 2;
    const y2 = o.position.y; // work top edge
    const midY = (y1 + y2) / 2;
    segs.push({ key: `p-${o.id}`, linkId: null, fromOfficeId: o.parentManagementOfficeId, toOfficeId: o.id, d: `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`, live: live.parents.has(o.id), custom: false, disabled: false, xs: [x1, x2], ys: [y1, y2] });
  }
  // Custom Work→Work handoff edges (Pass-05 §12): distinct accent style,
  // facing-edge ports, arrow into the receiving office.
  for (const l of detail.links) {
    const from = byId.get(l.fromOfficeId);
    const to = byId.get(l.toOfficeId);
    if (!from || !to) continue;
    const fa = { cx: from.position.x + OFFICE_SIZE.work.w / 2, cy: from.position.y + OFFICE_SIZE.work.h / 2 };
    const tb = { cx: to.position.x + OFFICE_SIZE.work.w / 2, cy: to.position.y + OFFICE_SIZE.work.h / 2 };
    let x1: number, y1: number, x2: number, y2: number;
    if (Math.abs(tb.cx - fa.cx) >= Math.abs(tb.cy - fa.cy)) {
      x1 = tb.cx > fa.cx ? from.position.x + OFFICE_SIZE.work.w : from.position.x;
      y1 = fa.cy;
      x2 = tb.cx > fa.cx ? to.position.x : to.position.x + OFFICE_SIZE.work.w;
      y2 = tb.cy;
    } else {
      y1 = tb.cy > fa.cy ? from.position.y + OFFICE_SIZE.work.h : from.position.y;
      x1 = fa.cx;
      y2 = tb.cy > fa.cy ? to.position.y : to.position.y + OFFICE_SIZE.work.h;
      x2 = tb.cx;
    }
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    segs.push({ key: `l-${l.id}`, linkId: l.id, fromOfficeId: l.fromOfficeId, toOfficeId: l.toOfficeId, d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`, live: live.links.has(l.id), custom: true, disabled: !l.enabled, xs: [x1, x2], ys: [y1, y2] });
  }
  if (segs.length === 0) return <></>;
  const minX = Math.min(...segs.flatMap((s) => s.xs)) - 60;
  const maxX = Math.max(...segs.flatMap((s) => s.xs)) + 60;
  const minY = Math.min(...segs.flatMap((s) => s.ys)) - 60;
  const maxY = Math.max(...segs.flatMap((s) => s.ys)) + 60;
  const pause = () => svgRef.current?.pauseAnimations();
  const resume = () => svgRef.current?.unpauseAnimations();
  return (
    <svg
      ref={svgRef}
      className="mb-links"
      style={{ left: minX, top: minY, width: maxX - minX, height: maxY - minY }}
      viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`}
      aria-hidden="true"
    >
      <defs>
        <marker id="mb-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--border)" />
        </marker>
        <marker id="mb-arrow-live" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--accent)" />
        </marker>
        <marker id="mb-arrow-link" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--mb-link-accent, #7c9cff)" />
        </marker>
      </defs>
      {segs.map((s) => {
        // F13: link pulses match by linkId; management-edge pulses (linkId
        // null) match by endpoint pair — either direction.
        const segPulses = s.linkId !== null
          ? pulses.filter((p) => p.linkId === s.linkId)
          : pulses.filter(
              (p) =>
                p.linkId === null &&
                ((p.fromOfficeId === s.fromOfficeId && p.toOfficeId === s.toOfficeId) ||
                  (p.fromOfficeId === s.toOfficeId && p.toOfficeId === s.fromOfficeId)),
            );
        const x1 = s.xs[0];
        const y1 = s.ys[0];
        const x2 = s.xs[1];
        const y2 = s.ys[1];
        return (
          <React.Fragment key={s.key}>
            <path
              className={`mb-link${s.live ? ' mb-link-live' : ''}${s.custom ? ' mb-link-custom' : ''}${s.disabled ? ' mb-link-off' : ''}${segPulses.length > 0 && reducedMotion ? ' mb-link-pulse-static' : ''}`}
              d={s.d}
              markerEnd={s.custom ? 'url(#mb-arrow-link)' : `url(#mb-arrow${s.live ? '-live' : ''})`}
            />
            {segPulses.map((p) => {
              // F13: the segment path is drawn management→work / link→link;
              // a pulse moving the other way (work→management review) traverses
              // it in reverse via keyPoints so direction stays truthful.
              const rev = p.fromOfficeId === s.toOfficeId && p.toOfficeId === s.fromOfficeId;
              return reducedMotion ? (
                // Reduced motion (§07): a brief static destination flash —
                // no moving packet. The hit corridor still opens the packet.
                <React.Fragment key={p.eventId}>
                  <circle cx={rev ? x1 : x2} cy={rev ? y1 : y2} r="7" className={`mb-pulse-end mb-pulse-${p.kind}`} />
                  <path d={s.d} className="mb-pulse-hit" onClick={() => onPacket?.(p)} />
                </React.Fragment>
              ) : (
                <g key={p.eventId}>
                  {/* Trail: same path, lagging behind the core via keyPoints. */}
                  {p.kind === 'result' ? (
                    <rect x="-3" y="-3" width="6" height="6" className={`mb-pulse-trail mb-pulse-${p.kind}`}>
                      <animateMotion dur={`${p.durationMs}ms`} begin="0s" path={s.d} calcMode="linear" keyPoints={rev ? '1;0.12' : '0;0.88'} keyTimes="0;1" />
                    </rect>
                  ) : (
                    <circle r="2.5" className={`mb-pulse-trail mb-pulse-${p.kind}`}>
                      <animateMotion dur={`${p.durationMs}ms`} begin="0s" path={s.d} calcMode="linear" keyPoints={rev ? '1;0.12' : '0;0.88'} keyTimes="0;1" />
                    </circle>
                  )}
                  {p.kind === 'result' ? (
                    <rect x="-4.5" y="-4.5" width="9" height="9" className={`mb-pulse mb-pulse-${p.kind}`}>
                      <animateMotion dur={`${p.durationMs}ms`} begin="0s" fill="freeze" path={s.d} calcMode="linear" {...(rev ? { keyPoints: '1;0', keyTimes: '0;1' } : {})} />
                    </rect>
                  ) : (
                    <circle r="4.5" className={`mb-pulse mb-pulse-${p.kind}`}>
                      <animateMotion dur={`${p.durationMs}ms`} begin="0s" fill="freeze" path={s.d} calcMode="linear" {...(rev ? { keyPoints: '1;0', keyTimes: '0;1' } : {})} />
                    </circle>
                  )}
                  {/* Wide invisible hit corridor (§08): hover pauses the SMIL
                      clock — a VISUAL freeze only; the job is untouched. */}
                  <path
                    d={s.d}
                    className="mb-pulse-hit"
                    onMouseEnter={pause}
                    onMouseLeave={resume}
                    onClick={() => onPacket?.(p)}
                  />
                </g>
              );
            })}
          </React.Fragment>
        );
      })}
    </svg>
  );
}



/** Compact packet inspector (§08): public packet facts only — ids, offices,
 * type, time, status, bounded summary. No hidden reasoning ever renders. */
function PacketInspector({
  pulse,
  detail,
  onClose,
  onOpenEvent,
  onReplayFrom,
}: {
  readonly pulse: MuxPulse;
  readonly detail: MuxBotDetail;
  readonly onClose: () => void;
  readonly onOpenEvent?: ((eventId: string) => void) | undefined;
  readonly onReplayFrom?: ((jobId: string, eventId: string) => void) | undefined;
}): JSX.Element {
  const fromBot = pulse.fromBotId !== null ? detail.bots.find((b) => b.id === pulse.fromBotId) ?? null : null;
  return (
    <aside className="mb-packet" role="dialog" aria-label="Handoff packet">
      <header className="mb-packet-head">
        <strong>Packet</strong>
        <span className={`mb-pulse-tag mb-pulse-${pulse.kind}`}>{pulse.action}</span>
        <button type="button" className="btn mb-packet-x" aria-label="Close packet" onClick={onClose}>
          ×
        </button>
      </header>
      <dl className="mb-packet-grid">
        <dt>From</dt>
        <dd>{fromBot !== null ? `${fromBot.name} · ` : ''}{pulse.fromOfficeName}</dd>
        <dt>To</dt>
        <dd>{pulse.toOfficeName}</dd>
        <dt>Type</dt>
        <dd>{pulse.kind === 'result' ? 'Result delivery' : pulse.kind === 'review' ? 'Review handoff' : pulse.kind === 'assist' ? 'Coordinator assist' : pulse.kind === 'error' ? 'Bypass / error' : 'Execute handoff'}</dd>
        <dt>Time</dt>
        <dd>{new Date(pulse.at).toLocaleTimeString()}</dd>
        <dt>Status</dt>
        <dd>{pulse.status}</dd>
      </dl>
      <p className="mb-packet-summary">{pulse.summary}</p>
      <div className="mb-packet-ids muted small">
        {pulse.jobId !== null ? <span>run {pulse.jobId.slice(0, 8)}</span> : null}
        {pulse.stepId !== null ? <span>step {pulse.stepId}</span> : null}
        {pulse.packetRef !== null ? <span>packet {pulse.packetRef.slice(0, 12)}</span> : null}
        <span>event {pulse.eventId.slice(0, 8)}</span>
      </div>
      <div className="mb-packet-actions">
        {onOpenEvent ? (
          <button type="button" className="btn" onClick={() => onOpenEvent(pulse.eventId)}>
            Open Activity Event
          </button>
        ) : null}
        {onReplayFrom && pulse.jobId !== null ? (
          <button type="button" className="btn" onClick={() => onReplayFrom(pulse.jobId ?? '', pulse.eventId)}>
            Replay from here
          </button>
        ) : null}
      </div>
    </aside>
  );
}

/** prefers-reduced-motion — re-checks on change so a live OS toggle applies. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
  );
  React.useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduced;
}

export function MuxBotWorld({
  state,
  detail,
  selected,
  onSelect,
  onAddOffice,
  onOpenOutput,
  pulsesOverride,
  readOnly = false,
  onOpenEvent,
  onReplayFrom,
  signals,
}: {
  readonly state: MuxBotState;
  readonly detail: MuxBotDetail;
  readonly selected: Selection;
  readonly onSelect: (sel: Selection) => void;
  readonly onAddOffice: () => void;
  readonly onOpenOutput?: ((scope: OutputScope) => void) | undefined;
  /** Replay supplies cursor-derived pulses; undefined = live derivation. */
  readonly pulsesOverride?: readonly MuxPulse[] | undefined;
  /** Replay supplies per-bot outcome glyphs keyed by the cursor event;
   * undefined in live mode (no transient face signals are synthesized). */
  readonly signals?: ReadonlyMap<string, CharacterFeedback> | undefined;
  /** Replay capability surface (F05): camera/zoom stay transient in the
   * transform layer, office drags and creation affordances are inert — no
   * mutation call ever reaches the store. */
  readonly readOnly?: boolean;
  readonly onOpenEvent?: ((eventId: string) => void) | undefined;
  readonly onReplayFrom?: ((jobId: string, eventId: string) => void) | undefined;
}): JSX.Element {
  const reducedMotion = useReducedMotion();
  const [inspected, setInspected] = React.useState<MuxPulse | null>(null);
  // Live handoff pulses (§07): derived from events younger than their TTL —
  // nothing is persisted for animation. The wake-up timer fires ONCE at the
  // next pulse expiry; idle scenes run zero timers and zero animation.
  const ledgerCtx = React.useMemo<LedgerContext>(
    () => ({ bots: detail.bots, offices: detail.offices, links: detail.links, jobs: detail.jobs }),
    [detail],
  );
  const [pulseNow, setPulseNow] = React.useState(0);
  React.useEffect(() => {
    if (pulsesOverride !== undefined) return;
    const fresh = livePulses(detail.events, ledgerCtx, Date.now());
    setPulseNow(Date.now());
    if (fresh.length === 0) return;
    const expiry = Math.min(...fresh.map((p) => p.atMs + p.durationMs));
    const t = setTimeout(() => setPulseNow(Date.now()), Math.max(40, expiry - Date.now()));
    return () => clearTimeout(t);
  }, [detail.events, ledgerCtx, pulsesOverride]);
  const pulses = React.useMemo(
    () => (pulsesOverride !== undefined ? pulsesOverride : pulseNow > 0 ? livePulses(detail.events, ledgerCtx, pulseNow) : []),
    [pulsesOverride, detail.events, ledgerCtx, pulseNow],
  );
  // The inspector shows DURABLE event facts — it stays open after the
  // animation window ends (the pulse dies, the handoff record never does).

  /** Live office status chips: any in-flight step marks the room. */
  const officeStatus = React.useMemo(() => {
    const map = new Map<string, 'working' | 'queued'>();
    for (const job of detail.jobs) {
      if (!ACTIVE_STATES.includes(job.state)) continue;
      for (const s of job.route) {
        if (s.status === 'running' || s.status === 'waiting-approval') map.set(s.officeId, 'working');
        else if (!map.has(s.officeId) && s.status === 'pending' && s.kind !== 'relay') map.set(s.officeId, 'queued');
      }
    }
    return map;
  }, [detail.jobs]);
  const cam = detail.project.camera;
  const camRef = React.useRef(cam);
  /** The bubble popup positions against the real scene viewport — the
   * .mb-world element, excluding the deck/composer — never the scaled layer. */
  const getViewport = React.useCallback(() => worldRef.current, []);
  camRef.current = cam;
  const persistTimer = React.useRef<number | undefined>(undefined);
  const transformRef = React.useRef<ReactZoomPanPinchRef | null>(null);
  React.useEffect(() => () => { transformRef.current = null; }, []);
  const worldRef = React.useRef<HTMLDivElement | null>(null);
  const detailRef = React.useRef(detail);
  detailRef.current = detail;

  const persistCamera = React.useCallback(
    (x: number, y: number, scale: number) => {
      if (readOnly) return; // replay camera is transient — never persisted
      window.clearTimeout(persistTimer.current);
      persistTimer.current = window.setTimeout(() => {
        const c = camRef.current;
        if (Math.abs(c.x - x) < 1 && Math.abs(c.y - y) < 1 && Math.abs(c.scale - scale) < 0.001) return;
        // Camera moves are geometry-only: no revision check (it churns).
        void state.call((api) => api.updateProject({ projectId: detail.project.id, camera: { x, y, scale } }));
      }, 600);
    },
    [state, detail.project.id, readOnly],
  );

  const moveOffice = React.useCallback(
    (office: MuxBotOffice, pos: { x: number; y: number }) => {
      if (readOnly) return; // replay geometry is transient — never persisted
      void state.call((api) =>
        api.moveOffice({ projectId: detail.project.id, officeId: office.id, revision: office.revision, position: pos }),
      );
    },
    [state, detail.project.id, readOnly],
  );

  // Measured viewport controls: Fit covers all rooms; 100% keeps the current
  // center at real scale; Reset returns to the stored/default camera.
  const fitView = React.useCallback(() => {
    const t = transformRef.current;
    const el = worldRef.current;
    const rects = detailRef.current.offices.map((o) => ({ x: o.position.x, y: o.position.y, w: OFFICE_SIZE[o.type].w, h: OFFICE_SIZE[o.type].h }));
    if (!t || !el || el.clientWidth === 0 || rects.length === 0) return;
    const r = fitRects(rects, el.clientWidth, el.clientHeight);
    void t.setTransform(r.x, r.y, r.scale, 200);
  }, []);

  const zoomHundred = React.useCallback(() => {
    const t = transformRef.current;
    const el = worldRef.current;
    if (!t || !el || el.clientWidth === 0) return;
    const s = t.state;
    const cx = (el.clientWidth / 2 - s.positionX) / s.scale;
    const cy = (el.clientHeight / 2 - s.positionY) / s.scale;
    void t.setTransform(el.clientWidth / 2 - cx, el.clientHeight / 2 - cy, 1, 200);
  }, []);

  /** Center the selected room/seat (or the whole scene) — used by the
   * toolbar Focus button and the selection-follow effect. */
  const focusSelected = React.useCallback((zoom = false) => {
    const t = transformRef.current;
    const el = worldRef.current;
    if (!t || !el || el.clientWidth === 0) return;
    const d = detailRef.current;
    let rect: WorldRect | null = null;
    if (selected.kind === 'office') {
      const o = d.offices.find((x) => x.id === selected.id);
      if (o) rect = { x: o.position.x, y: o.position.y, w: OFFICE_SIZE[o.type].w, h: OFFICE_SIZE[o.type].h };
    } else if (selected.kind === 'bot') {
      const b = d.bots.find((x) => x.id === selected.id);
      const o = b ? d.offices.find((x) => x.id === b.officeId) : null;
      if (b && o) rect = seatRect(o, b.slotKey);
    } else if (selected.kind === 'seat') {
      const o = d.offices.find((x) => x.id === selected.officeId);
      if (o) rect = seatRect(o, selected.slotKey);
    }
    if (zoom && rect !== null) {
      const pad = 56;
      const r = fitRects([rect], el.clientWidth, el.clientHeight);
      void t.setTransform(r.x - pad / 2, r.y - pad / 2, Math.min(r.scale, 1.4), 200);
      return;
    }
    if (rect) return rect;
    return null;
  }, [selected]);

  // Selection → focus: a selected room/seat that sits outside the viewport
  // glides into view at the current zoom. Never fights an in-progress pan.
  // R2-02: skip the mount-time run — on Replay exit the world remounts with
  // a selection Replay made transiently, and the persisted live camera must
  // be restored exactly, not pulled toward it. The Focus button covers the
  // intentional re-center.
  const focusMounted = React.useRef(false);
  React.useEffect(() => {
    if (!focusMounted.current) {
      focusMounted.current = true;
      return;
    }
    const t = transformRef.current;
    const el = worldRef.current;
    if (!t || !el || el.clientWidth === 0) return;
    const rect = focusSelected();
    if (!rect) return;
    const s = t.state;
    const pad = 24;
    const l = rect.x * s.scale + s.positionX;
    const tp = rect.y * s.scale + s.positionY;
    const r = (rect.x + rect.w) * s.scale + s.positionX;
    const bo = (rect.y + rect.h) * s.scale + s.positionY;
    if (l >= pad && tp >= pad && r <= el.clientWidth - pad && bo <= el.clientHeight - pad) return;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    void t.setTransform(el.clientWidth / 2 - cx * s.scale, el.clientHeight / 2 - cy * s.scale, s.scale, 180);
  }, [selected, focusSelected]);

  const hasManagement = detail.offices.some((o) => o.type === 'management');
  const [zoomPct, setZoomPct] = React.useState(() => Math.round(cam.scale * 100));

  // Windows wheel zoom (Pass-05 §21, retuned Pass-06 §08): the library's
  // default smooth mode multiplied step by |deltaY| — a 120px notch produced
  // a 6.0 scale delta, the reported 100%→240%/45% slam. Library wheel
  // handling stays disabled; this normalizer feeds pointer-anchored
  // zoomToPoint() a multiplicative curve — one ordinary notch ≈ 18%
  // (K=720 on exp scale; Pass-05 K=1000 ≈ 12.7% felt too slow), deltaMode-
  // safe, device-clamped. Real samples land in window.__mbWheelSamples.
  React.useEffect(() => {
    const el = worldRef.current;
    if (!el) return;
    const samples = (((window as unknown) as { __mbWheelSamples?: { deltaY: number; deltaMode: number; from: number; to: number; at: number }[] }).__mbWheelSamples ??= []);
    const onWheel = (e: WheelEvent) => {
      const t = transformRef.current;
      const target = e.target as HTMLElement | null;
      if (!t || !target || !(target instanceof Element)) return;
      // Scene surface zooms; the toolbar and any overlay keep native events.
      if (target.closest('.mb-world-toolbar, [role="dialog"], .mb-drawer')) return;
      if (e.ctrlKey) return; // trackpad pinch gesture stays with the browser
      e.preventDefault();
      e.stopPropagation();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;                 // DOM_DELTA_LINE
      else if (e.deltaMode === 2) dy *= el.clientHeight; // DOM_DELTA_PAGE
      dy = clampN(dy, -240, 240);
      const { scale } = t.instance.state;
      const next = clampN(scale * Math.exp(-dy / 720), MUXBOT_LIMITS.scaleMin, MUXBOT_LIMITS.scaleMax);
      void t.zoomToPoint(next, e.clientX, e.clientY, 90);
      samples.push({ deltaY: e.deltaY, deltaMode: e.deltaMode, from: Math.round(scale * 1000) / 1000, to: Math.round(next * 1000) / 1000, at: Date.now() });
      if (samples.length > 64) samples.splice(0, samples.length - 64);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** Debounced camera persistence + live zoom readout for the toolbar. */
  const CameraPersister = React.useCallback((): JSX.Element => {
    useTransformEffect(({ state: ts }) => {
      persistCamera(ts.positionX, ts.positionY, ts.scale);
      setZoomPct(Math.round(ts.scale * 100));
      return undefined;
    });
    return <></>;
  }, [persistCamera]);

  return (
    <div className="mb-world" ref={worldRef} onClick={(e) => e.target === e.currentTarget && onSelect({ kind: 'project' })}>
      {/* Mux orbital backdrop (Pass-05 §22): static CSS-only depth layers —
          deep gradient + fine floor grid + a gas-giant orb offscreen edge.
          No canvas, no animation, pointer-transparent. */}
      <div className="mb-world-bg" aria-hidden="true">
        <span className="mb-world-orb" />
        <span className="mb-world-orb mb-world-orb-2" />
      </div>
      <TransformWrapper
        key={detail.project.id}
        onInit={value => { transformRef.current = value; }}
        initialScale={cam.scale}
        initialPositionX={cam.x}
        initialPositionY={cam.y}
        minScale={MUXBOT_LIMITS.scaleMin}
        maxScale={MUXBOT_LIMITS.scaleMax}
        limitToBounds={false}
        panning={{ excluded: ['mb-drag-handle', 'mb-seat', 'mb-seat-station', 'mb-inspector', 'mb-navside', 'button', 'input', 'textarea', 'select', 'a'] }}
        wheel={{ disabled: true }}
        doubleClick={{ disabled: true }}
      >
        <CameraPersister />
        <TransformComponent wrapperClass="mb-canvas" contentClass="mb-canvas-content">
          <div className="mb-canvas-inner" onClick={(e) => e.target === e.currentTarget && onSelect({ kind: 'project' })}>
            <Links detail={detail} pulses={pulses} reducedMotion={reducedMotion} onPacket={setInspected} />
            {detail.offices.map((office) => (
              <OfficeRoom
                key={office.id}
                detail={detail}
                deltas={state.deltas}
                office={office}
                status={officeStatus.get(office.id) ?? null}
                selected={selected}
                getViewport={getViewport}
                onSelect={onSelect}
                onOpenOutput={onOpenOutput}
                onDragEnd={moveOffice}
                readOnly={readOnly}
                signals={signals}
              />
            ))}
            {detail.offices.length === 0 ? <p className="mb-empty muted">No offices yet.</p> : null}
          </div>
        </TransformComponent>
      </TransformWrapper>
      <div className="mb-role-legend" aria-label="Studio control roles">
        {detail.bots.filter(b=>['manager','coordinator'].includes(defaultRoleFor(b.slotKey))).map(b=><button type="button" className="btn" key={b.id} onClick={()=>onSelect({kind:'bot',id:b.id})} title={defaultRoleFor(b.slotKey)==='manager'?'Plans work and composes final reports':'Dispatches and coordinates work packets'}>{defaultRoleFor(b.slotKey)==='manager'?'Manager':'Coordinator'}: {b.name}</button>)}
      </div>
      <div className="mb-world-toolbar" role="toolbar" aria-label="Scene view">
        <button type="button" className="btn" onClick={fitView} title="Fit all offices in view">
          Fit
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => focusSelected(true)}
          disabled={selected.kind === 'project'}
          title="Focus the selected office or bot"
        >
          Focus
        </button>
        <button type="button" className="btn" onClick={() => void transformRef.current?.zoomOut(0.2, 160)} title="Zoom out">
          −
        </button>
        <button type="button" className="btn mb-zoom-pct" onClick={zoomHundred} title="Real size">
          {zoomPct}%
        </button>
        <button type="button" className="btn" onClick={() => void transformRef.current?.zoomIn(0.2, 160)} title="Zoom in">
          +
        </button>
        <button type="button" className="btn" onClick={() => transformRef.current?.resetTransform(180)}>
          Reset
        </button>
        {!readOnly ? <button type="button" className="btn" onClick={onAddOffice}>+ Work office</button> : null}
        {!hasManagement && !readOnly ? (
          <button
            type="button"
            className="btn"
            onClick={() => void state.call((api) => api.createOffice({ projectId: detail.project.id, type: 'management' }))}
          >
            + Management office
          </button>
        ) : null}
      </div>
      {inspected !== null ? (
        <PacketInspector
          pulse={inspected}
          detail={detail}
          onClose={() => setInspected(null)}
          onOpenEvent={onOpenEvent}
          onReplayFrom={onReplayFrom}
        />
      ) : null}
    </div>
  );
}
