import {AttachmentPreview} from './attachment-preview.js';
import { useChatTextarea } from './use-chat-textarea.js';
import type {ChatBackendId as ProviderId} from '../muxboost/chat-backend.js';
// Composer card (§10): context shelf, growing editor, compact toolbar.
// Paste staging, IME guards, and send-key semantics come from paste-intake;
// this component owns layout, focus, and the send/stop exclusivity (never a
// permanent disabled Send/Stop/Retry trio).

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Icon, IconButton, OverlayLayer, SkillsIcon } from './primitives.js';
import {
  shouldSendOnKey,
  type SendKeySetting,
} from './paste-intake.js';
import { placePopover } from './place-popover.js';
import {ProviderSkillsMenu,type ProviderSkillsMenuRow} from './provider-skills-menu.js';
import {PROVIDER_DISPLAY} from './provider-model-menu.js';
import {ProviderMark} from './provider-brand.js';
import {SlashPalette,slashQuery,filterCommands} from './slash-palette.js';
import {ThinkingControl,type ThinkingControlProps} from './thinking-control.js';
import type {CommandSnapshot,ProviderCommand} from '@muse-code-desktop/shared-contracts';
import type {ScopedProviderSkill} from '@muse-code-desktop/shared-contracts';
import {SKILL_MENTION_NAME_SRC} from '@muse-code-desktop/shared-contracts';
import type {
  AttachmentDescriptor,
  ProductPermission,
} from '@muse-code-desktop/shared-contracts';
import type { en } from './locales/en.js';

type T = typeof en;

/** Cached main-side image preview for one chip (null = not fetched yet). */
export interface ChipImagePreview {
  readonly dataUrl: string | null;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly truncated: boolean;
}

export interface ComposerChipState {
  readonly descriptor: AttachmentDescriptor;
  readonly loading?: boolean;
  readonly missing: boolean;
  readonly previewOpen: boolean;
  readonly preview: ChipImagePreview | null;
}

export interface Counts {
  readonly chars: number;
  readonly bytes: number;
}

function formatCounts(t: T, c: Counts): string {
  return `${c.chars.toLocaleString()} ${t.charsCount} · ${c.bytes.toLocaleString()} ${t.bytesCount}`;
}

/**
 * MUX-04 provider/model picker view (render-ready, computed by the caller
 * from live connection state + live per-provider catalogs + favorites).
 * Only connected providers appear; disconnected providers never leak cached
 * models into this view.
 */
export interface PickerCatalogModel {
  readonly modelId: string;
  readonly label: string;
  readonly favorite: boolean;
}

export interface PickerCatalog {
  readonly state: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  readonly models: readonly PickerCatalogModel[];
  readonly error: string | null;
}

export interface PickerProviderRow {
  readonly id: ProviderId;
  readonly name: string;
}

export interface PickerFavoriteRow {
  readonly providerId: ProviderId;
  readonly modelId: string;
  readonly label: string;
  readonly providerName: string;
}

export interface PickerSelection {
  readonly providerId: ProviderId;
  readonly modelId: string;
  /** Compact display label (already disambiguated by the caller). */
  readonly label: string;
}

export interface ProviderPickerView {
  readonly reasoning?:ThinkingControlProps;
  readonly connected: readonly PickerProviderRow[];
  readonly favorites: readonly PickerFavoriteRow[];
  readonly catalogs: Record<Exclude<ProviderId,'muxboost-local'>, PickerCatalog> & { 'muxboost-local'?:PickerCatalog };
  readonly current: PickerSelection | null;
}

/** Empty picker view: zero providers connected. */
export function emptyPickerView(): ProviderPickerView {
  const empty: PickerCatalog = { state: 'empty', models: [], error: null };
  return {
    connected: [],
    favorites: [],
    catalogs: { muse: empty, codex: empty, copilot: empty, kimi: empty, grok: empty },
    current: null,
  };
}

export interface PermOption {
  /** ProductPermission for cloud menus; 'ask' | 'readonly' for the MU-1 menu. */
  readonly id: ProductPermission | string;
  readonly title: string;
  readonly hint: string;
}

export interface SkillRow {
  readonly id: string;
  readonly description?: string | null;
  readonly source?: string;
}

export interface LocalSkillRow {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly builtin: true;
  readonly enabled: boolean;
}

/** Only explicit mentions of enabled Host metadata select a local skill.
 * The name grammar is the CANONICAL shared one ([a-z][a-z0-9-]*) — whitespace
 * boundaries remain a picker UX rule, not a divergent name contract. */
const LOCAL_SKILL_MENTION_RE = new RegExp(`(?:^|\\s)\\$(${SKILL_MENTION_NAME_SRC})(?=\\s|$)`, 'g');
export function selectedLocalSkillSlugs(text: string, rows: readonly LocalSkillRow[]): string[] {
  const selected = new Set(Array.from(text.matchAll(LOCAL_SKILL_MENTION_RE), m => m[1]));
  return rows.filter(s => s.enabled && selected.has(s.slug)).map(s => s.slug).slice(0, 5);
}

export function LocalSkillsMenu({t,rows,busy,error,query,onQuery,onToggle,onSelect,onManage}:{t:T;rows:readonly LocalSkillRow[];busy?:string|null;error?:string|null;query:string;onQuery:(q:string)=>void;onToggle:(slug:string)=>void;onSelect:(slug:string)=>void;onManage:()=>void}):React.ReactElement {
  return <div className="provider-skills-menu" data-skills-level="muxboost-local">
    <p className="pop-title"><SkillsIcon size={14}/> MU-1 · {t.skills}</p>
    <div className="pop-search"><input aria-label={t.skillsSearch} value={query} onChange={e=>onQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}/></div>
    {error&&<p className="pop-note" role="alert">{error}</p>}
    <ul className="pop-list provider-skills-scroll">{rows.filter(s=>`${s.name} ${s.description}`.toLowerCase().includes(query.trim().toLowerCase())).map(s=><li key={s.slug} className="pop-item-wrap">
      <div className="pop-item"><span className="pop-main"><strong>{s.name}</strong><small className="muted">{s.description}</small><small className="muted">{t.skillsBuiltIn}</small></span><button type="button" role="switch" aria-label={s.name} aria-checked={s.enabled} disabled={!!busy} onClick={()=>onToggle(s.slug)}>{s.enabled?t.skillDisable:t.skillEnable}</button></div>
      {s.enabled&&<button type="button" className="pop-item" disabled={!!busy} onClick={()=>onSelect(s.slug)}>{t.skillsUse} {s.name}</button>}
    </li>)}</ul>
    <div className="pop-foot"><button type="button" onClick={onManage}>{t.manageSkills}</button></div>
  </div>;
}

export interface SkillGroup {
  /** Host-provided source, or null for ungrouped rows. */
  readonly source: string | null;
  readonly rows: readonly SkillRow[];
}

const SKILL_SOURCE_ORDER = ['built-in', 'bundled', 'user', 'project', 'plugin'];

/**
 * Group slash-menu rows by host-provided source for the grouped command
 * list (9A). Unknown sources follow in encounter order; ungrouped rows
 * land last under a generic header. Pure: order stable, rows untouched.
 */
export function groupSkillRows(rows: readonly SkillRow[]): SkillGroup[] {
  const buckets = new Map<string | null, SkillRow[]>();
  for (const row of rows) {
    const key = row.source ?? null;
    const bucket = buckets.get(key);
    if (bucket !== undefined) {
      bucket.push(row);
    } else {
      buckets.set(key, [row]);
    }
  }
  const groups: SkillGroup[] = [];
  for (const source of SKILL_SOURCE_ORDER) {
    const bucket = buckets.get(source);
    if (bucket !== undefined) {
      groups.push({ source, rows: bucket });
      buckets.delete(source);
    }
  }
  for (const [source, bucket] of buckets) {
    if (source !== null) {
      groups.push({ source, rows: bucket });
    }
  }
  const ungrouped = buckets.get(null);
  if (ungrouped !== undefined) {
    groups.push({ source: null, rows: ungrouped });
  }
  return groups;
}

/** Anchored transient popover shared by the composer menus (V2 §18):
 * measured placement with viewport collision, Escape closes, outside
 * pointerdown dismisses without submitting the enclosing form, and focus
 * returns to the trigger. Presentation only; all decisions stay in props. */
export function AnchoredMenu({ anchorEl, onClose, triggerKey, width, preferBelow, label, children }: {
  anchorEl: HTMLElement | null;
  onClose: () => void;
  triggerKey: string;
  width: number;
  preferBelow: boolean;
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0, width, height: 320 });
  // Re-place on content growth (e.g. an expanded provider catalog), window
  // resize, and scroll: the initial mount measures the collapsed menu, so
  // without this the grown list would overflow the viewport bottom with
  // its lower rows cut off. The guarded set keeps this convergent.
  const measure = useCallback(() => {
    const anchor = anchorEl?.getBoundingClientRect() ?? null;
    if (anchor === null || typeof window === 'undefined') {
      return;
    }
    const el = popRef.current;
    const h = el ? Math.max(el.offsetHeight,el.scrollHeight+2) : 0;
    const placed = placePopover(
      { width: window.innerWidth, height: window.innerHeight },
      { x: anchor.left, y: anchor.top, width: anchor.width, height: anchor.height },
      { width, height: Math.max(h, 40) },
      {
        preferBelow,
        rtl: document.documentElement.dir === 'rtl',
        width,
        maxHeight: Math.min(320, window.innerHeight - 24),
      },
    );
    setPos((prev) =>
      prev.left === placed.left &&
      prev.top === placed.top &&
      prev.width === placed.width && prev.height === placed.height
        ? prev
        : { left: placed.left, top: placed.top, width: placed.width, height: placed.height },
    );
  }, [anchorEl, preferBelow, width, children]);
  useEffect(() => {
    measure();
  }, [measure]);
  useEffect(() => {
    if(!popRef.current||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(measure);observer.observe(popRef.current);
    return ()=>observer.disconnect();
  },[measure]);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [measure]);
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const pop = popRef.current;
      const target = e.target as Node | null;
      if (pop !== null && target !== null && !pop.contains(target) && !anchorEl?.contains(target)) {
        e.preventDefault();
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [anchorEl, onClose]);
  useEffect(() => {
    return () => {
      const trigger = typeof document !== 'undefined'
        ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
        : null;
      if (trigger instanceof HTMLElement && document.contains(trigger)) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [triggerKey]);
  return (
    <OverlayLayer>
      <div
        ref={popRef}
        role="menu"
        aria-label={label}
        className="pop-menu"
        style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.height }}
      >
        {children}
      </div>
    </OverlayLayer>
  );
}

/**
 * MUX-04 hierarchical provider/model picker. Top level: Favorites (only when
 * non-empty) + one row per CONNECTED provider. Opening a provider row shows
 * its live catalog with per-model star toggles. Zero connected providers
 * shows a compact "Connect a provider" state with one Connections CTA —
 * never a fake model list.
 */
export function ProviderModelMenu({ t, view, anchorEl, triggerRef, open, openProvider, pendingId, error, onToggle, onOpenProvider, onSelect, onFavorite, onConnections, onRetry, triggerKey }: {
  t: T;
  view: ProviderPickerView;
  anchorEl: HTMLElement | null;
  triggerRef: React.RefObject<HTMLSpanElement>;
  open: boolean;
  /** Provider whose submenu is open, or null for the top level. */
  openProvider: ProviderId | null;
  /** Model selection in flight (shown apart from the confirmed current). */
  pendingId: string | null;
  error: string | null;
  onToggle: () => void;
  onOpenProvider: (id: ProviderId | null) => void;
  onSelect: (providerId: ProviderId, modelId: string) => void;
  onFavorite: (providerId: ProviderId, modelId: string) => void;
  onConnections: () => void;
  onRetry: (providerId: ProviderId) => void;
  triggerKey: string;
}): React.ReactElement {
  const label =
    view.current !== null
      ? view.current.label
      : view.connected.length > 0
        ? t.modelChoose
        : t.connectProvider;
  const activeProvider =
    openProvider !== null
      ? view.connected.find((p) => p.id === openProvider) ?? null
      : null;
  const activeCatalog =
    activeProvider !== null ? view.catalogs[activeProvider.id] ?? null : null;
  const [modelQuery,setModelQuery]=useState('');
  const matches=(label:string,id:string)=>`${label} ${id}`.toLocaleLowerCase().includes(modelQuery.trim().toLocaleLowerCase());
  return (
    <>
      <span ref={triggerRef} data-trigger-key={triggerKey} style={{ display: 'inline-flex', minWidth: 0 }}>
        <button
          type="button"
          className="model-trigger"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${t.modelLabel}: ${label}`}
          title={view.current !== null ? `${view.current.label} (${view.current.modelId})` : t.connectProviderHint}
          onClick={onToggle}
        >
          {view.current !== null && (
            <ProviderMark id={view.current.providerId} size={22} />
          )}
          <span className="model-trigger-label">{label}</span>
          <Icon name="chevron-down" size={14} />
        </button>
      </span>
      {open && (
        <AnchoredMenu anchorEl={anchorEl} onClose={onToggle} triggerKey={triggerKey} width={340} preferBelow={false} label={t.modelLabel}>
          <div className="pop-search"><input aria-label="Search models" placeholder="Search models" value={modelQuery} onChange={e=>setModelQuery(e.target.value)}/></div>
          {view.reasoning&&<ThinkingControl {...view.reasoning}/>}
          {view.connected.length === 0 && (
            <div className="pop-note" role="status">
              <p>{t.connectProviderHint}</p>
              <Button small onClick={onConnections}>{t.openConnections}</Button>
            </div>
          )}
          {view.connected.length > 0 && activeProvider === null && (
            <>
              {view.favorites.length > 0 && (
                <>
                  <p className="pop-group" role="presentation">★ {t.favorites}</p>
                  <ul className="pop-list">
                    {view.favorites.filter(f=>matches(f.label,f.modelId)).map((f) => {
                      const selected =
                        view.current !== null &&
                        view.current.providerId === f.providerId &&
                        view.current.modelId === f.modelId;
                      return (
                        <li key={`${f.providerId}\n${f.modelId}`}>
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className="pop-item"
                            data-active={selected}
                            title={`${f.label} (${f.modelId})`}
                            onClick={() => onSelect(f.providerId, f.modelId)}
                          >
                            <span className="pop-check" aria-hidden="true">
                              {selected && <Icon name="check" size={14} />}
                            </span>
                            <ProviderMark id={f.providerId} size={22} />
                            <span className="pop-main">{f.label}</span>
                            <span className="pop-sub">{f.providerName}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              <ul className="pop-list">
                {view.connected.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      role="menuitem"
                      className="pop-item"
                      aria-haspopup="menu"
                      onClick={() => onOpenProvider(p.id)}
                    >
                      <ProviderMark id={p.id} size={22} />
                      <span className="pop-main">{p.name}</span>
                      <span className="pop-hint" aria-hidden="true">›</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {activeProvider !== null && activeCatalog !== null && (
            <>
              <div className="pop-nav">
                <button
                  type="button"
                  className="pop-back"
                  aria-label={t.back}
                  onClick={() => onOpenProvider(null)}
                >
                  <span aria-hidden="true">‹</span>
                  <ProviderMark id={activeProvider.id} size={20} /> {activeProvider.name}
                </button>
              </div>
              {(activeCatalog.state === 'loading' ||
                activeCatalog.state === 'idle') && (
                <p className="pop-note" role="status">{t.catalogLoading}</p>
              )}
              {activeCatalog.state === 'empty' && (
                <p className="pop-note" role="status">{t.catalogEmpty}</p>
              )}
              {activeCatalog.state === 'error' && (
                <div className="pop-note" role="alert">
                  <p>{activeCatalog.error ?? t.catalogError}</p>
                  <Button small onClick={() => onRetry(activeProvider.id)}>{t.retry}</Button>
                </div>
              )}
              {activeCatalog.state === 'ready' && (
                <ul className="pop-list pop-scroll">
                  {activeCatalog.models.filter(m=>matches(m.label,m.modelId)).map((m) => {
                    const selected =
                      view.current !== null &&
                      view.current.providerId === activeProvider.id &&
                      view.current.modelId === m.modelId;
                    const pending =
                      pendingId !== null && pendingId === m.modelId;
                    return (
                      <li key={m.modelId} className="pop-model-row">
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          className="pop-item"
                          data-active={selected}
                          disabled={pendingId !== null}
                          title={m.modelId}
                          onClick={() => onSelect(activeProvider.id, m.modelId)}
                        >
                          <span className="pop-check" aria-hidden="true">
                            {selected && <Icon name="check" size={14} />}
                          </span>
                          <span className="pop-main">{m.label}</span>
                          {pending && <span className="pop-pending" role="status">…</span>}
                        </button>
                        {activeProvider.id!=='muxboost-local'&&<button
                          type="button"
                          className="pop-star"
                          aria-pressed={m.favorite}
                          aria-label={`${m.favorite ? t.removeFavorite : t.addFavorite}: ${m.label}`}
                          title={m.favorite ? t.removeFavorite : t.addFavorite}
                          onClick={(e) => {
                            // Star toggles favorite only — never selects.
                            e.stopPropagation();
                            onFavorite(activeProvider.id, m.modelId);
                          }}
                        >
                          <Icon
                            name="star"
                            size={14}
                            filled={m.favorite}
                            label={undefined}
                          />
                        </button>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
          {error !== null && <p className="pop-note" role="alert">{error}</p>}
        </AnchoredMenu>
      )}
    </>
  );
}

/** Permission trigger + menu over the three implemented product modes
 * (V2 §23). Host-offered choices only; failed switches never appear active. */
export function PermissionMenu({ t, options, requested, anchorEl, triggerRef, open, onToggle, onSelect, triggerKey }: {
  t: T;
  options: readonly PermOption[];
  requested: string;
  anchorEl: HTMLElement | null;
  triggerRef: React.RefObject<HTMLSpanElement>;
  open: boolean;
  onToggle: () => void;
  onSelect: (p: string) => void;
  triggerKey: string;
}): React.ReactElement {
  const current = options.find((o) => o.id === requested);
  return (
    <>
      <span ref={triggerRef} data-trigger-key={triggerKey} style={{ display: 'inline-flex', minWidth: 0 }}>
        <button
          type="button"
          className="perm-trigger"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${t.permissions}: ${current?.title ?? requested}`}
          title={current?.hint ?? requested}
          onClick={onToggle}
        >
          <Icon name="shield" size={14} />
          <span className="perm-trigger-label">{current?.title ?? requested}</span>
          <Icon name="chevron-down" size={14} />
        </button>
      </span>
      {open && (
        <AnchoredMenu anchorEl={anchorEl} onClose={onToggle} triggerKey={triggerKey} width={320} preferBelow={false} label={t.permissions}>
          <ul className="pop-list">
            {options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={o.id === requested}
                  className="pop-item pop-item-wrap"
                  data-perm={o.id}
                  data-active={o.id === requested}
                  onClick={() => onSelect(o.id)}
                >
                  <span className="pop-check" aria-hidden="true">
                    {o.id === requested && <Icon name="check" size={14} />}
                  </span>
                  <span className="pop-main">
                    <strong>
                      {o.title}
                      {o.id === 'full' && (
                        <span className="perm-warn" aria-hidden="true">
                          {' '}<Icon name="triangle-alert" size={12} />
                        </span>
                      )}
                    </strong>
                    <small className="muted">{o.hint}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </AnchoredMenu>
      )}
    </>
  );
}

/** Bounded floating skills picker over the composer (V2 §24). Selection
 * invokes the existing slash-insertion semantics exactly (no auto-send). */
export function SkillsPopover({ t, rows, query, onQuery, unavailable, emptyNote, anchorEl, onSelect, onManage, onClose, triggerKey }: {
  t: T;
  rows: readonly SkillRow[];
  query: string;
  onQuery: (q: string) => void;
  unavailable: string | null;
  /** Provider/model-scoped empty state (MUX-04): shown instead of rows. */
  emptyNote: string | null;
  anchorEl: HTMLElement | null;
  onSelect: (id: string) => void;
  onManage: () => void;
  onClose: () => void;
  triggerKey: string;
}): React.ReactElement {
  const groups = groupSkillRows(rows);
  const flat = groups.flatMap((g) => g.rows);
  const [activeId, setActiveId] = useState<string | null>(flat[0]?.id ?? null);
  const active = activeId ?? flat[0]?.id ?? null;

  const move = (dir: 1 | -1): void => {
    if (flat.length === 0) {
      return;
    }
    const at = Math.max(0, flat.findIndex((s) => s.id === active));
    const next = flat[(at + (dir === 1 ? 1 : flat.length - 1)) % flat.length];
    if (next !== undefined) {
      setActiveId(next.id);
    }
  };

  const onSearchKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter' && active !== null) {
      // The open menu owns Enter (C03): select, never send.
      e.preventDefault();
      onSelect(active);
    }
  };

  return (
    <AnchoredMenu anchorEl={anchorEl} onClose={onClose} triggerKey={triggerKey} width={340} preferBelow={false} label={t.skills}>
      <p className="pop-title">{t.skills}</p>
      <div className="pop-search">
        <input
          aria-label={t.skillsSearch}
          placeholder={t.skillsSearch}
          value={query}
          autoFocus
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </div>
      {unavailable !== null && <p className="pop-note" role="status">{unavailable}</p>}
      {unavailable === null && emptyNote !== null && <p className="pop-note" role="status">{emptyNote}</p>}
      {unavailable === null && emptyNote === null && rows.length === 0 && <p className="pop-note" role="status">{t.skillsEmpty}</p>}
      {groups.map((g) => (
        <div key={g.source ?? 'other'}>
          <p className="pop-group" role="presentation">{g.source ?? t.skillsOther}</p>
          <ul className="pop-list pop-scroll">
            {g.rows.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="pop-item pop-item-wrap"
                  title={`/${s.id}`}
                  data-active={s.id === active}
                  onMouseEnter={() => setActiveId(s.id)}
                  onFocus={() => setActiveId(s.id)}
                  onClick={() => onSelect(s.id)}
                >
                  <SkillsIcon size={14} />
                  <span className="pop-main">
                    <strong>{s.description ?? s.id}</strong>
                    <small className="muted">/{s.id}{s.source ? ` · ${s.source}` : ''}</small>
                  </span>
                  <kbd className="pop-hint">/{s.id}</kbd>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="pop-foot">
        <Button small variant="ghost" onClick={onManage}>{t.manageSkills}</Button>
      </div>
    </AnchoredMenu>
  );
}

export function Composer({ t, draft, sendReady, running, sendKey,
  commands,onCommandSelect,
  chips, staging, stagedNote, chipError, failedPaste, oversized,
  picker, pickerOpen, pickerProvider, pickerPendingId, pickerError,
  permOptions, permRequested, permMenuOpen, permEnabled, permDisabledReason, permInfo,
  skillOpen, activeSkillCount, skillRows, skillQuery, skillsUnavailable, skillsEmptyNote,
  skillsEnabled, skillsDisabledReason, skillProviders, onScopedSkillToggle, onScopedSkillSelect,
  localSkills, localSkillBusy, localSkillError, onLocalSkillToggle, onLocalSkillSelect,
  confirmFull, sendKeyHint,
  onDraft, onSend, onStop, onPaste, onAttach, onDropFiles, onFolderDrop, onOpenFolder,
  onChipRemove, onChipPreview, onStagedUndo, onChipErrorDismiss,
  onPasteInline, onPasteRetry, onFailedCopy, onFailedDiscard,
  onOversizedCopy, onOversizedDiscard,
  onPickerToggle, onPickerOpenProvider, onPickerSelect, onPickerFavorite, onPickerConnections, onPickerRetry,
  onPermToggle, onPermChange,
  onSkillToggle, onSkillQuery, onSkillSelect, onSkillClose, onManageSkills,
  onConfirmFull, onCancelFull, onDismissSendKeyHint,
  modelAnchorRef, permAnchorRef, skillAnchorRef, context,
}: {
  commands?:CommandSnapshot|null;
  onCommandSelect?:(command:ProviderCommand)=>void;
  t: T;
  context?: React.ReactNode;
  draft: string;
  /** Send is available (project bound, idle, text or chips present). */
  sendReady: boolean;
  /**
   * Retained for caller API compatibility. MUX-04 human repair: the
   * composer never renders this as instructional copy — an unavailable
   * Send is a disabled state only, with project state shown elsewhere.
   */
  sendReason?: string | null;
  running: boolean;
  sendKey: SendKeySetting;
  chips: readonly ComposerChipState[];
  staging: boolean;
  stagedNote: Counts | null;
  chipError: string | null;
  failedPaste: Counts | null;
  oversized: Counts | null;
  /** MUX-04 hierarchical picker view (connected providers only). */
  picker: ProviderPickerView;
  pickerOpen: boolean;
  pickerProvider: ProviderId | null;
  pickerPendingId: string | null;
  pickerError: string | null;
  permOptions: readonly PermOption[];
  permRequested: ProductPermission | string;
  permMenuOpen: boolean;
  /** False in provider-run contexts where product permission is a no-op. */
  permEnabled: boolean;
  permDisabledReason: string | null;
  /** Effective fixed policy with an accessible explanation, never fake choices. */
  permInfo?: { readonly label: string; readonly detail: string };
  skillOpen: boolean;
  activeSkillCount: number;
  skillRows: readonly SkillRow[];
  skillQuery: string;
  skillsUnavailable: string | null;
  /** Provider/model-scoped empty state (non-Muse contexts). */
  skillsEmptyNote: string | null;
  /** False under providers with no applicable skills (MUX-04 scoping). */
  skillsEnabled: boolean;
  skillProviders?: readonly ProviderSkillsMenuRow[];
  localSkills?: readonly LocalSkillRow[];
  localSkillBusy?: string | null;
  localSkillError?: string | null;
  onLocalSkillToggle?: (slug: string) => void;
  onLocalSkillSelect?: (slug: string) => void;
  onScopedSkillToggle?: (skill:ScopedProviderSkill)=>void;
  onScopedSkillSelect?: (skill:ScopedProviderSkill)=>void;
  skillsDisabledReason: string | null;
  confirmFull: boolean;
  /** One-time ambiguous-legacy send-key hint (C06); null when not raised. */
  sendKeyHint: string | null;
  onDraft: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  onAttach: () => void;
  onDropFiles: (files: readonly File[]) => void;
  onFolderDrop: () => void;
  onOpenFolder?: () => void;
  onChipRemove: (id: string) => void;
  onChipErrorDismiss?: () => void;
  onChipPreview: (id: string) => void;
  onStagedUndo: () => void;
  onPasteInline: () => void;
  onPasteRetry: () => void;
  onFailedCopy: () => void;
  onFailedDiscard: () => void;
  onOversizedCopy: () => void;
  onOversizedDiscard: () => void;
  onPickerToggle: () => void;
  onPickerOpenProvider: (id: ProviderId | null) => void;
  onPickerSelect: (providerId: ProviderId, modelId: string) => void;
  onPickerFavorite: (providerId: ProviderId, modelId: string) => void;
  onPickerConnections: () => void;
  onPickerRetry: (providerId: ProviderId) => void;
  onPermToggle: () => void;
  onPermChange: (p: string) => void;
  onSkillToggle: () => void;
  onSkillQuery: (q: string) => void;
  onSkillSelect: (id: string) => void;
  onSkillClose: () => void;
  onManageSkills: () => void;
  onConfirmFull: () => void;
  onCancelFull: () => void;
  onDismissSendKeyHint: () => void;
  modelAnchorRef: React.RefObject<HTMLSpanElement>;
  permAnchorRef: React.RefObject<HTMLSpanElement>;
  skillAnchorRef: React.RefObject<HTMLSpanElement>;
}): JSX.Element {
  const [previewFile,setPreviewFile]=useState<AttachmentDescriptor|null>(null);
  // Navigation/removal dismisses the modal permanently; returning to the chat
  // must not reopen a preview that was hidden while another owner was selected.
  useEffect(() => {
    if (previewFile && !chips.some(chip => chip.descriptor.id === previewFile.id && chip.descriptor.ownerId === previewFile.ownerId)) setPreviewFile(null);
  }, [chips, previewFile]);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [editorFocused,setEditorFocused]=useState(false),[slashDismissed,setSlashDismissed]=useState(false),[slashActive,setSlashActive]=useState(0);
  const query=slashQuery(draft),matches=commands&&query!==null?filterCommands(commands.commands,query):[];
  const slashOpen=editorFocused&&!running&&!skillOpen&&!pickerOpen&&!permMenuOpen&&!!commands&&query!==null&&!slashDismissed;
  // Dismiss one unchanged trigger, not every future occurrence of its text.
  useEffect(()=>{setSlashDismissed(false);},[draft,commands?.context.providerId,commands?.context.conversationId]);
  useEffect(()=>{setSlashActive(0);},[query,commands?.revision]);
  const closeSlash=()=>setSlashDismissed(true);
  const selectCommand=(command:ProviderCommand)=>{if(command.availability!=='available')return;closeSlash();onCommandSelect?.(command);areaRef.current?.focus();};

  useChatTextarea(areaRef, draft);

  return (
    <form
      className="composer-card"
      onSubmit={(e) => {
        e.preventDefault();
        onSend();
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        // Chromium exposes dropped directories as File entries too. Folder
        // access needs the native project picker before any contents are read.
        if (Array.from(e.dataTransfer.items ?? []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
          e.preventDefault();
          onFolderDrop();
          return;
        }
        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0) return;
        e.preventDefault();
        onDropFiles(files);
      }}
    >
      {previewFile&&chips.some(c=>c.descriptor.id===previewFile.id&&c.descriptor.ownerId===previewFile.ownerId)&&<AttachmentPreview file={previewFile} triggerKey={'attachment-'+previewFile.id} onClose={()=>setPreviewFile(null)} rtl={t.settings==='الإعدادات'}/>}
      {(chips.length > 0 || staging) && (
        <div className="composer-shelf" aria-label={t.shelfLabel}>
          {chips.map((chip) => {
            const d = chip.descriptor;
            const blocked = !chip.missing && d.status !== undefined && d.status !== 'ready';
            const isImage = d.kind === 'image';
            const detail = chip.loading ? (t.settings === 'الإعدادات' ? 'جارٍ تحميل المرفق…' : 'Loading attachment…') : chip.missing
              ? t.chipMissing
              : blocked
                ? (d.reason ?? t.chipMissing)
                : isImage && d.width !== undefined && d.height !== undefined
                  ? `${d.mediaType ?? 'image'} · ${d.width}×${d.height}`
                  : formatCounts(t, { chars: d.charCount, bytes: d.byteCount });
            return (
              <span key={d.id} className={chip.missing || blocked ? 'chip chip-missing' : 'chip'}>
                <Icon name={chip.missing || blocked ? 'alert' : isImage ? 'paperclip' : 'message'} />
                <span className="chip-info">
                  <button type="button" className="chip-name" disabled={chip.loading} data-trigger-key={'attachment-'+d.id} onClick={()=>setPreviewFile(d)} title={`${d.displayName} — ${detail}`}>{d.displayName}</button>
                  <span className="chip-meta" title={detail}>{chip.loading ? detail : <>{d.displayName.includes('.') ? d.displayName.split('.').at(-1)?.toUpperCase() + ' · ' : ''}{chip.missing?t.chipMissing:blocked?(t.settings==='الإعدادات'?'غير مدعوم — أزله لإرسال البقية':'Unsupported · remove to send others'):(t.settings==='الإعدادات'?'جاهز':'Ready')}</>}</span>
                </span>
                {d.warning && <span className="muted small" title={d.warning}>⚠</span>}
                {isImage && !chip.missing && d.status === 'ready' && (
                  <IconButton
                    icon="eye"
                    label={chip.previewOpen ? `${t.hidePreview}: ${d.displayName}` : `${t.previewImage}: ${d.displayName}`}
                    aria-pressed={chip.previewOpen}
                    onClick={() => onChipPreview(d.id)}
                  />
                )}
                <IconButton
                  icon="x"
                  label={`${t.chipRemove}: ${d.displayName}`}
                  onClick={() => onChipRemove(d.id)}
                />
                {chip.previewOpen && isImage && (
                  <span className="chip-preview">
                    {chip.preview?.dataUrl ? (
                      <img src={chip.preview.dataUrl} alt={d.displayName} />
                    ) : (
                      <span className="muted small">
                        {chip.preview !== null && chip.preview.truncated
                          ? t.previewTooLarge
                          : t.previewUnavailable}
                      </span>
                    )}
                  </span>
                )}
              </span>
            );
          })}
          {staging && <span role="status" className="muted small">{t.stagingNow}</span>}
        </div>
      )}
      {stagedNote !== null && (
        <p role="status" className="small">
          {t.pasteStaged} {formatCounts(t, stagedNote)}{' '}
          <Button small variant="ghost" onClick={onStagedUndo}>{t.undo}</Button>
        </p>
      )}
      {chipError !== null && <div role="alert" className="attachment-notice"><span>{chipError}</span>{chipError === t.folderAttachmentHint && onOpenFolder && <Button small onClick={onOpenFolder}>{t.menuOpenProject}</Button>}{onChipErrorDismiss&&<button type="button" onClick={onChipErrorDismiss} aria-label="Dismiss attachment notice">×</button>}</div>}
      {failedPaste !== null && (
        <div className="paste-recovery" role="alert">
          <p><strong>{t.pasteFailed}</strong></p>
          <p className="muted small">{formatCounts(t, failedPaste)}</p>
          <div className="row">
            <Button small onClick={onPasteInline}>{t.pasteInline}</Button>
            <Button small variant="ghost" onClick={onPasteRetry}>{t.retryStage}</Button>
            <Button small variant="ghost" onClick={onFailedCopy}>{t.copyText}</Button>
            <Button small variant="ghost" onClick={onFailedDiscard}>{t.discard}</Button>
          </div>
        </div>
      )}
      {oversized !== null && (
        <div className="paste-recovery" role="alert">
          <p><strong>{t.oversizedTitle}</strong></p>
          <p className="muted small">{formatCounts(t, oversized)} — {t.pasteTooLarge}</p>
          <div className="row">
            <Button small onClick={onOversizedCopy}>{t.copyText}</Button>
            <Button small variant="ghost" onClick={onOversizedDiscard}>{t.discard}</Button>
          </div>
        </div>
      )}
      <label className="sr-only" htmlFor="composer-input">{t.messagePlaceholder}</label>
      <textarea
        ref={areaRef}
        id="composer-input"
        dir="auto"
        rows={1}
        value={draft}
        aria-autocomplete={commands ? 'list' : 'none'}
        aria-haspopup={commands ? 'listbox' : undefined}
        aria-controls={slashOpen?'composer-commands':undefined}
        aria-activedescendant={slashOpen&&matches[slashActive]?`composer-command-${slashActive}`:undefined}
        placeholder={t.messagePlaceholder}
        onFocus={()=>setEditorFocused(true)}
        onBlur={()=>setEditorFocused(false)}
        onChange={(e) => { setSlashDismissed(false); onDraft(e.currentTarget.value); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onPaste={onPaste}
        onKeyDown={(e) => {
          const native = e.nativeEvent as unknown as { isComposing?: boolean };
          if(slashOpen&&!composing.current&&!native.isComposing&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
            if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeSlash();return;}
            if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();setSlashActive(i=>matches.length?(i+(e.key==='ArrowDown'?1:matches.length-1))%matches.length:0);return;}
            if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(matches[slashActive])selectCommand(matches[slashActive]);return;}
          }
          const press = {
            key: e.key,
            repeat: e.repeat,
            shiftKey: e.shiftKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            composing: composing.current || native.isComposing === true,
            // An open composer menu owns Enter/arrows until it closes (C03).
            menuOpen: slashOpen || skillOpen || pickerOpen || permMenuOpen,
          };
          if (shouldSendOnKey(press, sendKey)) {
            e.preventDefault();
            onSend();
          }
        }}
      />
      {/* MUX-05: Attach/Skills/Ask left; Context/Model/Send right. */}
      {slashOpen&&commands&&<SlashPalette anchor={areaRef.current} commands={matches} active={slashActive} provider={PROVIDER_DISPLAY[commands.context.providerId]} onSelect={selectCommand} onClose={closeSlash}/>}
      <div className="composer-toolbar" role="toolbar" aria-label={t.messagePlaceholder}>
        <span className="composer-actions-local">
          <IconButton
            icon="paperclip"
            label={t.attachFiles}
            onClick={onAttach}
            disabled={false}
            title={undefined}
          />
          <span ref={skillAnchorRef} style={{ display: 'inline-flex' }}>
            <Button
              small
              variant="ghost"
              type="button"
              aria-pressed={skillsEnabled ? skillOpen : undefined}
              aria-haspopup={skillsEnabled ? 'dialog' : undefined}
              aria-expanded={skillsEnabled ? skillOpen : undefined}
              data-trigger-key={skillsEnabled ? 'skill-trigger' : undefined}
              disabled={!skillsEnabled}
              title={skillsEnabled ? undefined : (skillsDisabledReason ?? undefined)}
              onClick={onSkillToggle}
            >
              <SkillsIcon size={14} />
              {t.skills}{activeSkillCount > 0 ? ` (${activeSkillCount})` : ''}
            </Button>
          </span>
          {permInfo ? (
            <>
              <span ref={permAnchorRef} data-trigger-key="perm-trigger" style={{ display: 'inline-flex', minWidth: 0 }}>
                <button type="button" className="perm-trigger" aria-haspopup="menu" aria-expanded={permMenuOpen}
                  aria-label={`${t.permissions}: ${permInfo.label}`} title={permInfo.detail} onClick={onPermToggle}>
                  <Icon name="shield" size={14} />
                  <span className="perm-trigger-label">{permInfo.label}</span>
                  <Icon name="chevron-down" size={14} />
                </button>
              </span>
              {permMenuOpen && (
                <AnchoredMenu anchorEl={permAnchorRef.current} onClose={onPermToggle} triggerKey="perm-trigger" width={320} preferBelow={false} label={t.permissions}>
                  <p className="pop-title">{permInfo.label}</p>
                  <p className="pop-note" role="status">{permInfo.detail}</p>
                  <button type="button" role="menuitem" className="pop-item" onClick={onPermToggle}>{t.close}</button>
                </AnchoredMenu>
              )}
            </>
          ) : permEnabled ? (
            <PermissionMenu
              t={t}
              options={permOptions}
              requested={permRequested}
              anchorEl={permAnchorRef.current}
              triggerRef={permAnchorRef}
              open={permMenuOpen}
              onToggle={onPermToggle}
              onSelect={onPermChange}
              triggerKey="perm-trigger"
            />
          ) : (
            <span ref={permAnchorRef} style={{ display: 'inline-flex' }}>
              <Button
                small
                variant="ghost"
                type="button"
                disabled
                title={permDisabledReason ?? undefined}
              >
                <Icon name="shield" size={14} />
                {permOptions.find((o) => o.id === permRequested)?.title ?? permRequested}
              </Button>
            </span>
          )}
        </span>
        <span className="composer-actions-exec">
          {context}
          <ProviderModelMenu
            t={t}
            view={picker}
            anchorEl={modelAnchorRef.current}
            triggerRef={modelAnchorRef}
            open={pickerOpen}
            openProvider={pickerProvider}
            pendingId={pickerPendingId}
            error={pickerError}
            onToggle={onPickerToggle}
            onOpenProvider={onPickerOpenProvider}
            onSelect={onPickerSelect}
            onFavorite={onPickerFavorite}
            onConnections={onPickerConnections}
            onRetry={onPickerRetry}
            triggerKey="model-trigger"
          />
          {running ? (
            <button
              type="button"
              className="send-btn send-stop"
              aria-label={t.stop}
              title={t.stop}
              onClick={onStop}
            >
              <Icon name="stop" />
              <span>{t.stop}</span>
            </button>
          ) : (
            <IconButton
              type="submit"
              className="send-btn send-ready"
              icon="arrow-up"
              label={t.send}
              disabled={!sendReady}
              title={t.send}
            />
          )}
        </span>
      </div>
      {pickerError !== null && <p role="alert" className="muted small">{pickerError}</p>}
      {sendKeyHint !== null && !running && (
        <p className="muted small">
          {sendKeyHint}{' '}
          <Button small variant="ghost" onClick={onDismissSendKeyHint}>{t.dismiss}</Button>
        </p>
      )}
      {confirmFull && (
        <Dialog
          title={t.permFullChatTitle}
          triggerKey="perm-trigger"
          onCancel={onCancelFull}
        >
          <div className="perm-full-warn">
            <p>{t.permFullChatBody1}</p>
            <p>{t.permFullChatBody2}</p>
            <p className="muted small">{t.permFullChatBody3}</p>
          </div>
          <div className="dialog-actions">
            <Button variant="ghost" onClick={onCancelFull}>{t.cancel}</Button>
            <Button variant="danger" onClick={onConfirmFull}>{t.permFullChatConfirm}</Button>
          </div>
        </Dialog>
      )}
      {skillOpen && skillsEnabled && (
        localSkills ? <AnchoredMenu anchorEl={skillAnchorRef.current} onClose={onSkillClose} triggerKey="skill-trigger" width={380} preferBelow={false} label={t.skills}>
          <LocalSkillsMenu t={t} rows={localSkills} busy={localSkillBusy} error={localSkillError} query={skillQuery} onQuery={onSkillQuery} onToggle={slug=>onLocalSkillToggle?.(slug)} onSelect={slug=>onLocalSkillSelect?.(slug)} onManage={onManageSkills}/>
        </AnchoredMenu> : skillProviders ? <AnchoredMenu anchorEl={skillAnchorRef.current} onClose={onSkillClose} triggerKey="skill-trigger" width={380} preferBelow={false} label={t.skills}>
          <ProviderSkillsMenu t={t} providers={skillProviders} onToggle={s=>onScopedSkillToggle?.(s)} onUse={s=>onScopedSkillSelect?.(s)} onManage={onManageSkills}/>
        </AnchoredMenu> : <SkillsPopover
          t={t}
          rows={skillRows}
          query={skillQuery}
          onQuery={onSkillQuery}
          unavailable={skillsUnavailable}
          emptyNote={skillsEmptyNote}
          anchorEl={skillAnchorRef.current}
          onSelect={onSkillSelect}
          onManage={onManageSkills}
          onClose={onSkillClose}
          triggerKey="skill-trigger"
        />
      )}
    </form>
  );
}
