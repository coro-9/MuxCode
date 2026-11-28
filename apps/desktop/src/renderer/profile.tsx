// Local profile editor + compact account menu (UX3 §§07-08, 1A/2A/3C+A).
// One profile editor/store: Account opens this dialog; the Settings
// Account route links to this SAME editor. Local persona never proves
// authentication — the connected indicator comes from auth state only.

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AvatarCropRequest,
  LocalProfile,
  MediaPublishResult,
  ProfileAvatarRef,
  ProfilePatch,
  StagedAvatar,
  StagedMediaSource,
} from '@muse-code-desktop/shared-contracts';
import {
  AVATAR_PRESETS,
  BANNER_PRESETS,
  FRAME_STYLES,
  PROFILE_ACCENTS,
  cleanDisplayName,
  profileInitials,
  resolveAvatarRef,
  resolveBannerPresetId,
  validateProfile,
  type AvatarPresetId,
  type BannerPresetId,
  type FrameStyle,
  type ProfileAccentId,
} from '@muse-code-desktop/domain/profile';
import type { ProjectColorChoice } from '@muse-code-desktop/domain/projects';
import type { en } from './locales/en.js';
import {
  Button,
  Dialog,
  Icon,
  Meter,
  OverlayLayer,
  type IconName,
} from './primitives.js';
import { AvatarArt, AVATAR_META, AVATAR_CATEGORIES, avatarName, type AvatarCategory } from './avatars.js';
import { BannerArt, bannerName } from './banners.js';
import { ProfileFrame, frameName } from './frames.js';
import { glyphForProjectIcon, moveGridActive } from './project-identity.js';
import { placePopover } from './place-popover.js';
import { restoreFocus } from './overlay.js';
import {
  clampTransform,
  initialTransform,
  minCoverScale,
  panBy,
  rotateBy,
  zoomBy,
  type CropTransform,
} from './crop-math.js';

type T = typeof en;

/** Which profile surface a picked image is bound for. */
export type MediaTarget = 'avatar' | 'banner';

export interface CropRect {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/** Editable draft: raw name text ('' = fallback), everything else exact. */
export interface ProfileDraft {
  name: string;
  avatar: ProfileAvatarRef;
  accentId: ProfileAccentId;
  frameStyle: string;
  bannerPresetId: string;
  /** Custom uploaded banner raster; null renders the preset art. */
  bannerAssetId: string | null;
}

export function draftFromProfile(p: LocalProfile): ProfileDraft {
  // Drafts retain the stored IDs. Display fallbacks must never become edits.
  const stored = validateProfile(p);
  return {
    name: stored.displayName ?? '',
    avatar: stored.avatar,
    accentId: stored.accentId,
    frameStyle: stored.frameStyle,
    bannerPresetId: stored.bannerPresetId,
    bannerAssetId: stored.bannerAssetId,
  };
}

/** Name validity for Save gating (P03): empty = fallback (valid). */
export function draftNameError(name: string, t: T): string | null {
  if (name.trim() === '') return null;
  return cleanDisplayName(name) === null ? t.profileNameInvalid : null;
}

/** Minimal patch from a valid draft (unchanged fields still sent; main
 * re-validates and the save is one acknowledged write). */
export function patchFromDraft(draft: ProfileDraft): ProfilePatch {
  const trimmed = draft.name.trim();
  return {
    displayName: trimmed === '' ? null : cleanDisplayName(trimmed),
    avatar: draft.avatar,
    accentId: draft.accentId,
    frameStyle: draft.frameStyle,
    bannerPresetId: draft.bannerPresetId,
    bannerAssetId: draft.bannerAssetId,
  };
}

export function draftIsDirty(
  initial: LocalProfile,
  draft: ProfileDraft,
): boolean {
  const base = draftFromProfile(initial);
  return JSON.stringify({ ...base }) !== JSON.stringify({ ...draft });
}

// ── Avatar view (initials / preset / uploaded asset) ──

export function AvatarView({
  avatar: storedAvatar,
  displayName,
  assetUrl,
  size = 40,
}: {
  avatar: ProfileAvatarRef;
  displayName: string | null;
  /** Bounded data-URL preview of the published asset (main-owned). */
  assetUrl: string | null;
  size?: number;
}): JSX.Element {
  const avatar = resolveAvatarRef(storedAvatar);
  if (avatar.kind === 'preset') {
    return <AvatarArt id={avatar.presetId} size={size} />;
  }
  if (avatar.kind === 'asset' && assetUrl !== null) {
    return (
      <img
        src={assetUrl}
        width={size}
        height={size}
        alt=""
        className="avatar-img"
        style={{ width: size, height: size, borderRadius: '50%' }}
      />
    );
  }
  return (
    <span
      className="avatar avatar-initials"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.42)),
      }}
    >
      {profileInitials(displayName)}
    </span>
  );
}

// ── Accent + banner names (localized picker labels) ──

export function accentName(
  id: ProfileAccentId,
  t: {
    accentGraphite: string;
    accentSilver: string;
    accentBlue: string;
    accentAzure: string;
    accentCyan: string;
    accentTeal: string;
    accentEmerald: string;
    accentLime: string;
    accentAmber: string;
    accentOrange: string;
    accentRed: string;
    accentRose: string;
    accentPink: string;
    accentViolet: string;
    accentPurple: string;
    accentIndigo: string;
  },
): string {
  switch (id) {
    case 'graphite':
      return t.accentGraphite;
    case 'silver':
      return t.accentSilver;
    case 'blue':
      return t.accentBlue;
    case 'azure':
      return t.accentAzure;
    case 'cyan':
      return t.accentCyan;
    case 'teal':
      return t.accentTeal;
    case 'emerald':
      return t.accentEmerald;
    case 'lime':
      return t.accentLime;
    case 'amber':
      return t.accentAmber;
    case 'orange':
      return t.accentOrange;
    case 'red':
      return t.accentRed;
    case 'rose':
      return t.accentRose;
    case 'pink':
      return t.accentPink;
    case 'violet':
      return t.accentViolet;
    case 'purple':
      return t.accentPurple;
    case 'indigo':
      return t.accentIndigo;
  }
}

/**
 * Canonical default appearance (UX4-07/UX4.1): the Reset-appearance
 * source of truth. Locked to the domain defaults by unit test.
 */
export function defaultAppearance(): {
  accentId: ProfileAccentId;
  frameStyle: FrameStyle;
  bannerPresetId: BannerPresetId;
} {
  return {
    accentId: 'graphite',
    frameStyle: 'thin',
    bannerPresetId: 'minimal-void',
  };
}

/** Small selected-state check badge (visual; state is in aria-checked). */
function ChoiceCheck(): JSX.Element {
  return (
    <span className="choice-check" aria-hidden="true">
      <svg viewBox="0 0 12 12" width="12" height="12" focusable="false">
        <path
          d="M2 6.5l2.6 2.6L10 3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

/**
 * Composite profile preview (UX4-07): a real wide banner with the framed
 * avatar overlapping it and the display name beside it. Rendered at the
 * top of BOTH tabs from the live draft, so unsaved choices preview
 * immediately without touching saved state.
 */
export function ProfilePreview({
  t,
  name,
  avatar,
  assetUrl,
  accentId,
  frameStyle,
  bannerPresetId,
  bannerAssetId = null,
  bannerUrl = null,
}: {
  t: T;
  name: string;
  avatar: ProfileAvatarRef;
  assetUrl: string | null;
  accentId: ProfileAccentId;
  frameStyle: string;
  bannerPresetId: string;
  /** Custom banner raster; when set it replaces the preset art. */
  bannerAssetId?: string | null;
  /** Bounded data-URL preview of the custom banner (main-owned). */
  bannerUrl?: string | null;
}): JSX.Element {
  const label = name.trim() === '' ? t.accountFallback : name.trim();
  return (
    <div className="profile-preview">
      <BannerView
        preset={bannerPresetId}
        assetUrl={bannerAssetId !== null ? bannerUrl : null}
      />
      <div className="profile-preview-id">
        <ProfileFrame frame={frameStyle} accent={accentId} size={56}>
          <AvatarView
            avatar={avatar}
            displayName={name.trim() === '' ? null : name.trim()}
            assetUrl={assetUrl}
            size={56}
          />
        </ProfileFrame>
        <strong>{label}</strong>
      </div>
    </div>
  );
}

/**
 * Appearance tab body, extracted so the reset action, visual frame
 * options, and wide banner thumbnails render-test standalone from the
 * editor's tab state. Patch application stays the editor's `set`.
 */
export function AppearancePanel({
  t,
  draft,
  assetUrl,
  bannerUrl = null,
  onPatch,
}: {
  t: T;
  draft: ProfileDraft;
  assetUrl: string | null;
  /** Bounded data-URL preview of the custom banner (main-owned). */
  bannerUrl?: string | null;
  onPatch: (patch: Partial<ProfileDraft>) => void;
}): JSX.Element {
  return (
    <div className="appearance-panel" aria-label={t.tabAppearance}>
      <div className="accent-group">
        <span className="accent-title" aria-hidden="true">
          {t.accentChoice}
        </span>
        <div
          role="radiogroup"
          aria-label={t.accentChoice}
          className="accent-cells"
        >
          {PROFILE_ACCENTS.map((c) => {
            const selected = c === draft.accentId;
            const name = accentName(c, t);
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={name}
                title={name}
                className={
                  selected ? 'accent-cell selected' : 'accent-cell'
                }
                onClick={() => onPatch({ accentId: c })}
              >
                <span
                  className="accent-swatch"
                  style={{ background: `var(--accent-${c})` }}
                  aria-hidden="true"
                />
                {selected ? <ChoiceCheck /> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div role="radiogroup" aria-label={t.frameChoice} className="frame-modes">
        {FRAME_STYLES.map((f) => {
          const selected = draft.frameStyle === f;
          const name = frameName(f, t);
          return (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={name}
              title={name}
              className={
                selected ? 'choice-cell selected' : 'choice-cell'
              }
              onClick={() => onPatch({ frameStyle: f })}
            >
              <ProfileFrame frame={f} accent={draft.accentId} size={32}>
                <AvatarView
                  avatar={draft.avatar}
                  displayName={draft.name.trim() || null}
                  assetUrl={assetUrl}
                  size={32}
                />
              </ProfileFrame>
              <span className="muted small">{name}</span>
              {selected ? <ChoiceCheck /> : null}
            </button>
          );
        })}
      </div>
      <div
        role="radiogroup"
        aria-label={t.bannerChoice}
        className="banner-modes"
      >
        {draft.bannerAssetId !== null ? (
          <button
            type="button"
            role="radio"
            aria-checked={true}
            aria-label={t.bannerCustom}
            title={t.bannerCustom}
            className="banner-cell selected"
          >
            <BannerView preset={draft.bannerPresetId} assetUrl={bannerUrl} />
            <ChoiceCheck />
          </button>
        ) : null}
        {BANNER_PRESETS.map((b) => {
          const selected =
            draft.bannerAssetId === null && draft.bannerPresetId === b;
          const name = bannerName(b, t);
          return (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={name}
              title={name}
              className={
                selected ? 'banner-cell selected' : 'banner-cell'
              }
              onClick={() =>
                onPatch({ bannerPresetId: b, bannerAssetId: null })
              }
            >
              <BannerView preset={b} />
              {selected ? <ChoiceCheck /> : null}
            </button>
          );
        })}
      </div>
      <div className="appearance-footer">
        <Button
          small
          variant="ghost"
          onClick={() =>
          onPatch({ ...defaultAppearance(), bannerAssetId: null })
        }
        >
          {t.resetAppearance}
        </Button>
      </div>
    </div>
  );
}

export function BannerView({
  preset,
  assetUrl = null,
}: {
  preset: string;
  /** Custom banner raster preview; when set it replaces the preset art. */
  assetUrl?: string | null;
}): JSX.Element {
  return (
    <div className="profile-banner" aria-hidden="true">
      {assetUrl !== null ? (
        <img src={assetUrl} alt="" className="profile-banner-img" />
      ) : (
        <BannerArt id={resolveBannerPresetId(preset)} />
      )}
    </div>
  );
}

// ── Avatar picker: initials / bounded local catalog / appearance ──
// PF-01 selector grammar: Initials | Character | Appearance. Uploads are
// separate actions below the picker — never a selector mode.

export type AvatarMode = 'initials' | 'preset' | 'appearance';

export function avatarModeOf(avatar: ProfileAvatarRef): AvatarMode {
  if (avatar.kind === 'preset' || avatar.kind === 'asset') return 'preset';
  return 'initials';
}

export function AvatarPicker({
  t,
  draft,
  assetUrl,
  bannerUrl = null,
  onPatch,
}: {
  t: T;
  draft: ProfileDraft;
  assetUrl: string | null;
  bannerUrl?: string | null;
  onPatch: (patch: Partial<ProfileDraft>) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<AvatarCategory>('all');
  const filtered = AVATAR_PRESETS.filter(id =>
    (category === 'all' || AVATAR_META[id].category === category) &&
    `${avatarName(id, t)} ${AVATAR_META[id].name} ${id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const categoryLabels: Record<AvatarCategory, string> = {
    all: t.avatarCategoryAll, characters: t.avatarCategoryCharacters, animals: t.avatarCategoryAnimals,
    insects: t.avatarCategoryInsects, robots: t.avatarCategoryRobots, aliens: t.avatarCategoryAliens,
    science: t.avatarCategoryScience, tools: t.avatarCategoryTools,
  };
  // PF-01: Appearance is an explicit selector state, not derivable from the
  // draft — the last explicit choice wins, else the draft's avatar kind.
  const [chosen, setChosen] = useState<AvatarMode | null>(null);
  const mode = chosen ?? avatarModeOf(draft.avatar);
  const setMode = (m: AvatarMode): void => setChosen(m);
  const presetIndex = Math.max(
    0,
    filtered.indexOf(
      (draft.avatar.kind === 'preset'
        ? draft.avatar.presetId
        : 'bolt-bot') as AvatarPresetId,
    ),
  );

  const onPresetKey = (e: React.KeyboardEvent): void => {
    const grid = e.currentTarget as HTMLElement;
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>('.avatar-cell'));
    const current = buttons.indexOf(e.target as HTMLButtonElement);
    const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
    const rtl = getComputedStyle(grid).direction === 'rtl';
    const key = rtl && e.key === 'ArrowRight' ? 'ArrowLeft' : rtl && e.key === 'ArrowLeft' ? 'ArrowRight' : e.key;
    const next = moveGridActive(current < 0 ? presetIndex : current, filtered.length, columns, key);
    if (next === null) return;
    e.preventDefault();
    const id = filtered[next];
    if (id !== undefined) {
      onPatch({ avatar: { kind: 'preset', presetId: id } });
      buttons[next]?.focus();
    }
  };

  const modes: Array<{ key: AvatarMode; label: string }> = [
    { key: 'initials', label: t.avatarInitials },
    { key: 'preset', label: t.avatarCharacter },
    { key: 'appearance', label: t.tabAppearance },
  ];

  return (
    <div className="avatar-picker">
      <div
        role="radiogroup"
        aria-label={t.avatarLabel}
        className="avatar-modes"
      >
        {modes.map((m) => (
          <button
            key={m.key}
            type="button"
            role="radio"
            aria-checked={mode === m.key}
            className={mode === m.key ? 'choice-cell selected' : 'choice-cell'}
            onClick={() => {
              setMode(m.key);
              if (m.key === 'initials') {
                onPatch({ avatar: { kind: 'initials' } });
              } else if (
                m.key === 'preset' &&
                draft.avatar.kind === 'initials'
              ) {
                onPatch({ avatar: { kind: 'preset', presetId: 'bolt-bot' } });
              }
            }}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'appearance' ? (
        <AppearancePanel
          t={t}
          draft={draft}
          assetUrl={assetUrl}
          bannerUrl={bannerUrl}
          onPatch={onPatch}
        />
      ) : null}
      {mode === 'preset' ? (
        <>
        <div className="avatar-filter-row">
          <label className="field-label">{t.avatarSearch}<input type="search" value={query} onChange={e => setQuery(e.currentTarget.value)} /></label>
          <label className="field-label">{t.avatarCategory}<select value={category} onChange={e => setCategory(e.currentTarget.value as AvatarCategory)}>
            {AVATAR_CATEGORIES.map(c => <option key={c} value={c}>{categoryLabels[c]}</option>)}
          </select></label>
        </div>
        <div
          role="radiogroup"
          aria-label={t.avatarCharacter}
          className="avatar-grid"
          onKeyDown={onPresetKey}
        >
          {filtered.map((id, i) => {
            const selected =
              draft.avatar.kind === 'preset' && draft.avatar.presetId === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={avatarName(id, t)}
                title={avatarName(id, t)}
                tabIndex={i === presetIndex ? 0 : -1}
                className={selected ? 'avatar-cell selected' : 'avatar-cell'}
                onClick={() =>
                  onPatch({ avatar: { kind: 'preset', presetId: id } })
                }
              >
                <AvatarArt id={id} size={40} />
                {selected ? <ChoiceCheck /> : null}
              </button>
            );
          })}
        </div>
        {filtered.length === 0 && <p className="muted small" role="status">{t.avatarNoResults}</p>}
        </>
      ) : null}
    </div>
  );
}

// ── Nested crop view (Back, not a second modal stack) ──
// CR-01..03: canvas editor with pan (drag), zoom (wheel + slider), and
// rotate (slider). The frame is fixed; the transform is clamped so the
// frame can never expose blank source corners. Apply composites a PNG at
// the publish contract size and hands it to the caller for `avatar:publish`.

const AVATAR_FRAME = { width: 320, height: 320 } as const;
const BANNER_FRAME = { width: 432, height: 108 } as const;
const AVATAR_OUT = { width: 256, height: 256 } as const;
const BANNER_OUT = { width: 1024, height: 256 } as const;

function frameFor(target: MediaTarget): { width: number; height: number } {
  return target === 'avatar' ? AVATAR_FRAME : BANNER_FRAME;
}

function outFor(target: MediaTarget): { width: number; height: number } {
  return target === 'avatar' ? AVATAR_OUT : BANNER_OUT;
}

export function CropView({
  t,
  staged,
  target = 'avatar',
  onStagedSource,
  onBack,
  onApply,
}: {
  t: T;
  staged: StagedAvatar;
  /** 'avatar' crops a circular result; 'banner' a wide 4:1 rectangle. */
  target?: MediaTarget;
  /** Bounded full-res staged source loader (main-owned, no file paths). */
  onStagedSource?: (stagedId: string) => Promise<StagedMediaSource>;
  onBack: () => void;
  /** Composited PNG bytes at the publish contract size. */
  onApply: (png: Uint8Array, outWidth: number, outHeight: number) => void;
}): JSX.Element {
  const frame = frameFor(target);
  const out = outFor(target);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const srcRef = useRef(onStagedSource);
  srcRef.current = onStagedSource;
  const [source, setSource] = useState<StagedMediaSource | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [transform, setTransform] = useState<CropTransform | null>(null);

  // Load the full-res staged source once (bounded data URL from main).
  useEffect(() => {
    if (srcRef.current === undefined) return;
    let live = true;
    srcRef
      .current(staged.stagedId)
      .then((s) => {
        if (!live) return;
        setSource(s);
        const img = new Image();
        img.onload = () => {
          if (!live) return;
          imgRef.current = img;
          setTransform(
            initialTransform({ width: s.width, height: s.height }, frame),
          );
        };
        img.onerror = () => {
          if (live) setFailed(true);
        };
        img.src = s.dataUrl;
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staged.stagedId]);

  // Paint the preview canvas from the clamped transform.
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (canvas === null || img === null || transform === null) return;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    const { width: w, height: h } = frame;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2 + transform.offsetX, h / 2 + transform.offsetY);
    ctx.rotate((transform.rotationDeg * Math.PI) / 180);
    ctx.scale(transform.scale, transform.scale);
    ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
    ctx.restore();
    if (target === 'avatar') {
      // Dim everything outside the circular crop, then ring it.
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.arc(w / 2, h / 2, w / 2 - 1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(8, 10, 16, 0.55)';
      ctx.fill('evenodd');
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, w / 2 - 1, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }, [transform, source, target, frame]);

  // Non-passive wheel listener so zoom doesn't scroll the dialog.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const img = imgRef.current;
      if (img === null) return;
      setTransform((cur) =>
        cur === null
          ? cur
          : zoomBy(
              { width: img.naturalWidth, height: img.naturalHeight },
              frame,
              cur,
              Math.exp(-e.deltaY * 0.0015),
            ),
      );
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [frame, source]);

  const dims =
    imgRef.current !== null
      ? {
          width: imgRef.current.naturalWidth,
          height: imgRef.current.naturalHeight,
        }
      : source !== null
        ? { width: source.width, height: source.height }
        : null;
  const minScale =
    dims !== null && transform !== null
      ? minCoverScale(dims, frame, transform.rotationDeg)
      : 1;

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    dragRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const last = dragRef.current;
    if (last === null) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    dragRef.current = { x: e.clientX, y: e.clientY };
    if (dims === null) return;
    setTransform((cur) =>
      cur === null ? cur : panBy(dims, frame, cur, dx, dy),
    );
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const applyCrop = (): void => {
    const img = imgRef.current;
    const canvas = transform === null ? null : document.createElement('canvas');
    if (img === null || canvas === null || transform === null || busy) return;
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext('2d');
    if (ctx === null) return;
    const os = out.width / frame.width;
    ctx.save();
    if (target === 'avatar') {
      // Circular avatar result: clip first so corners are transparent.
      ctx.beginPath();
      ctx.arc(out.width / 2, out.height / 2, out.width / 2, 0, Math.PI * 2);
      ctx.clip();
    }
    ctx.translate(
      out.width / 2 + transform.offsetX * os,
      out.height / 2 + transform.offsetY * os,
    );
    ctx.rotate((transform.rotationDeg * Math.PI) / 180);
    ctx.scale(transform.scale * os, transform.scale * os);
    ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
    ctx.restore();
    setBusy(true);
    canvas.toBlob((blob) => {
      if (blob === null) {
        setBusy(false);
        setFailed(true);
        return;
      }
      void blob.arrayBuffer().then((buf) => {
        onApply(new Uint8Array(buf), out.width, out.height);
      });
    }, 'image/png');
  };

  const title = target === 'avatar' ? t.cropAvatar : t.cropBanner;
  return (
    <div className="crop-view">
      <button type="button" className="link-btn" onClick={onBack}>
        ← {t.cropBack}
      </button>
      <h3>{title}</h3>
      <canvas
        ref={canvasRef}
        width={frame.width}
        height={frame.height}
        className={
          target === 'avatar' ? 'crop-canvas crop-canvas-circle' : 'crop-canvas'
        }
        role="img"
        aria-label={title}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      {source === null && !failed ? (
        <p className="muted small" role="status">
          {t.cropLoading}
        </p>
      ) : null}
      {failed ? (
        <p className="field-error" role="alert">
          {t.avatarUploadFailed}
        </p>
      ) : null}
      <label className="field-label">
        {t.cropZoom}
        <input
          type="range"
          min={1}
          max={4}
          step={0.01}
          value={
            transform !== null && minScale > 0
              ? Math.max(1, transform.scale / minScale)
              : 1
          }
          disabled={dims === null || transform === null}
          onChange={(e) => {
            if (dims === null) return;
            const factor = Number(e.currentTarget.value);
            setTransform((cur) =>
              cur === null
                ? cur
                : clampTransform(dims, frame, {
                    ...cur,
                    scale: minScale * factor,
                  }),
            );
          }}
        />
      </label>
      <label className="field-label">
        {t.cropRotate}
        <input
          type="range"
          min={-180}
          max={180}
          step={1}
          value={transform?.rotationDeg ?? 0}
          disabled={dims === null || transform === null}
          onChange={(e) => {
            if (dims === null) return;
            const next = Number(e.currentTarget.value);
            setTransform((cur) =>
              cur === null
                ? cur
                : rotateBy(dims, frame, cur, next - cur.rotationDeg),
            );
          }}
        />
      </label>
      <div className="dialog-actions">
        <button
          type="button"
          className="link-btn"
          disabled={dims === null}
          onClick={() => {
            if (dims !== null) setTransform(initialTransform(dims, frame));
          }}
        >
          {t.cropReset}
        </button>
        <button
          type="button"
          disabled={transform === null || busy}
          onClick={applyCrop}
        >
          {busy ? t.saving : t.cropApply}
        </button>
      </div>
    </div>
  );
}

// ── Profile editor dialog (Identity / Appearance, draft-preserving tabs) ──

export interface ProfileEditorProps {
  t: T;
  triggerKey: string;
  initial: LocalProfile;
  assetUrl: string | null;
  /** Bounded data-URL preview of the custom banner asset (main-owned). */
  bannerUrl?: string | null;
  pendingExternal?: boolean;
  onPickFile: (target: MediaTarget) => Promise<StagedAvatar | null>;
  /** Full-res staged source for the crop canvas (bounded data URL). */
  onStagedSource: (stagedId: string) => Promise<StagedMediaSource>;
  /** Publish renderer-composited PNG bytes into the target asset store. */
  onPublish: (req: {
    stagedId: string;
    png: Uint8Array;
    outWidth: number;
    outHeight: number;
    target: MediaTarget;
  }) => Promise<MediaPublishResult>;
  onCancelStaged: (stagedId: string) => void;
  onSave: (patch: ProfilePatch) => Promise<void>;
  onCancel: () => void;
}

export function ProfileEditor(props: ProfileEditorProps): JSX.Element {
  const { t, triggerKey, initial, onSave, onCancel } = props;
  const [draft, setDraft] = useState<ProfileDraft>(() =>
    draftFromProfile(initial),
  );
  const [staged, setStaged] = useState<StagedAvatar | null>(null);
  const [stagedTarget, setStagedTarget] = useState<MediaTarget>('avatar');
  const [cropping, setCropping] = useState(false);
  const [assetUrl, setAssetUrl] = useState<string | null>(props.assetUrl);
  const [bannerUrl, setBannerUrl] = useState<string | null>(
    props.bannerUrl ?? null,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const stagedRef = useRef<StagedAvatar | null>(null);
  stagedRef.current = staged;
  const cancelRef = useRef(props.onCancelStaged);
  cancelRef.current = props.onCancelStaged;

  // Unmount-only cleanup: cancelled staging temps are dropped here and at
  // startup sweep. NEVER keyed on `props` — inline callbacks make props a
  // new object every render, which deleted the staged file mid-crop.
  useEffect(
    () => () => {
      const s = stagedRef.current;
      if (s !== null) {
        cancelRef.current(s.stagedId);
      }
    },
    [],
  );

  const nameError = draftNameError(draft.name, t);
  const dirty = draftIsDirty(initial, draft);
  const set = (patch: Partial<ProfileDraft>): void => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
  };

  const pickFile = (target: MediaTarget): void => {
    void props
      .onPickFile(target)
      .then((s) => {
        if (s !== null) {
          const prev = stagedRef.current;
          if (prev !== null) {
            props.onCancelStaged(prev.stagedId);
          }
          setStaged(s);
          setStagedTarget(target);
          setCropping(true);
        }
      })
      .catch(() => {
        setError(t.avatarUploadFailed);
      });
  };

  // CR-03: Apply publishes the composited PNG into a DRAFT asset reference;
  // nothing is persisted until Save.
  const applyCrop = (
    png: Uint8Array,
    outWidth: number,
    outHeight: number,
  ): void => {
    const s = stagedRef.current;
    if (s === null) return;
    const target = stagedTarget;
    setPending(true);
    void props
      .onPublish({
        stagedId: s.stagedId,
        png,
        outWidth,
        outHeight,
        target,
      })
      .then((r) => {
        setStaged(null);
        setCropping(false);
        setPending(false);
        if (target === 'avatar') {
          setAssetUrl(r.previewUrl);
          set({ avatar: { kind: 'asset', assetId: r.assetId } });
        } else {
          setBannerUrl(r.previewUrl);
          set({ bannerAssetId: r.assetId });
        }
      })
      .catch(() => {
        setPending(false);
        setError(t.avatarUploadFailed);
      });
  };

  const save = (): void => {
    if (!dirty || nameError !== null || pending) return;
    setPending(true);
    setError(null);
    void onSave(patchFromDraft(draft))
      .then(() => {
        setPending(false);
        onCancel();
      })
      .catch(() => {
        // Storage failure: retain the editable draft, show an error, never
        // falsely show Saved (P05).
        setPending(false);
        setError(t.profileSaveFailed);
      });
  };

  const requestClose = (): void => {
    if (dirty && !confirmClose) {
      setConfirmClose(true);
      return;
    }
    onCancel();
  };

  return (
    <Dialog
      title={t.profileTitle}
      triggerKey={triggerKey}
      onCancel={requestClose}
      hasUnsavedEdits={dirty}
      onSaveDiscard={() => setConfirmClose(true)}
      wide
    >
      <p className="muted small">{t.profileLocalOnly}</p>
      {cropping && staged !== null ? (
        <CropView
          t={t}
          staged={staged}
          target={stagedTarget}
          onStagedSource={props.onStagedSource}
          onBack={() => setCropping(false)}
          onApply={applyCrop}
        />
      ) : (
        <div className="profile-editor-body" aria-label={t.profileTitle}>
          <ProfilePreview
            t={t}
            name={draft.name}
            avatar={draft.avatar}
            assetUrl={assetUrl}
            accentId={draft.accentId}
            frameStyle={draft.frameStyle}
            bannerPresetId={draft.bannerPresetId}
            bannerAssetId={draft.bannerAssetId}
            bannerUrl={bannerUrl}
          />
          <div className="profile-identity-head">
            <label className="field-label">
              {t.displayNameLabel}
              <input
                value={draft.name}
                maxLength={128}
                onChange={(e) => set({ name: e.currentTarget.value })}
                aria-invalid={nameError !== null}
                aria-describedby={
                  nameError !== null ? 'profile-name-error' : undefined
                }
              />
            </label>
          </div>
          {nameError !== null ? (
            <p id="profile-name-error" role="alert" className="field-error">
              {nameError}
            </p>
          ) : null}
          <AvatarPicker
            t={t}
            draft={draft}
            assetUrl={assetUrl}
            bannerUrl={bannerUrl}
            onPatch={set}
          />
          {staged !== null ? (
            <div className="avatar-upload" role="group" aria-label={t.cropAvatar}>
              <img src={staged.previewUrl} alt="" className="avatar-staged" />
              <p className="muted small">
                {staged.width} × {staged.height}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setCropping(true)}
                >
                  {stagedTarget === 'avatar' ? t.cropAvatar : t.cropBanner}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => pickFile(stagedTarget)}
                >
                  {t.changeImage}
                </button>
              </div>
            </div>
          ) : null}
          <div className="row profile-upload-row">
            <button type="button" onClick={() => pickFile('avatar')}>
              {t.uploadProfileImage}
            </button>
            <button type="button" onClick={() => pickFile('banner')}>
              {t.uploadBackgroundImage}
            </button>
          </div>
        </div>
      )}
      {error !== null ? (
        <p role="alert" className="field-error">
          {error}
        </p>
      ) : null}
      {confirmClose ? (
        <div
          className="dialog-actions"
          role="group"
          aria-label={t.discardTitle}
        >
          <span className="muted">{t.discardTitle}</span>
          <button type="button" onClick={onCancel}>
            {t.discard}
          </button>
          <button type="button" onClick={() => setConfirmClose(false)}>
            {t.keepEditing}
          </button>
        </div>
      ) : (
        <div className="dialog-actions">
          <button type="button" onClick={requestClose}>
            {t.cancel}
          </button>
          <button
            type="button"
            disabled={
              !dirty ||
              nameError !== null ||
              pending ||
              props.pendingExternal === true
            }
            onClick={save}
          >
            {pending ? t.saving : t.save}
          </button>
        </div>
      )}
    </Dialog>
  );
}

// ── Compact account menu (1A + 2A) ──

export interface AccountMeterView {
  readonly label: string;
  readonly trailing: string;
  readonly value: number | null;
  readonly note?: string;
}

export function AccountMenu({
  quota,
  providerNeutral=false,
  t,
  profile,
  assetUrl,
  connected,
  current,
  weekly,
  anchorEl,
  triggerKey,
  onOpenUsage,
  onOpenSettings,
  onOpenAccount,
  onSignOut,
  onSignIn,
  onClose,
}: {
  quota?: React.ReactNode;
  providerNeutral?:boolean;
  t: T;
  profile: LocalProfile;
  assetUrl: string | null;
  /** Connected ONLY from actual auth/host state — never from profile data. */
  connected: boolean;
  current: AccountMeterView;
  weekly: AccountMeterView;
  /** Trigger element: the menu opens upward from it into the overlay layer. */
  anchorEl: HTMLElement | null;
  triggerKey: string;
  onOpenUsage: () => void;
  onOpenSettings: () => void;
  onOpenAccount: () => void;
  onSignOut: () => void;
  onSignIn: () => void;
  onClose: () => void;
}): JSX.Element {
  const name = profile.displayName ?? t.accountFallback;
  const rows: Array<{
    key: string;
    icon: IconName;
    label: string;
    run: () => void;
  }> = [
    { key: 'usage', icon: 'wallet-cards', label: t.usageBilling, run: onOpenUsage },
    { key: 'settings', icon: 'settings-2', label: t.settings, run: onOpenSettings },
    { key: 'account', icon: 'user', label: t.account, run: onOpenAccount },
  ];
  const popRef = useRef<HTMLDivElement>(null);
  // Compact geometry: preferred 240px, 12px viewport margin (M01/M02).
  const [pos, setPos] = useState({ left: 0, top: 0, width: 240, height:280 });

  const measure = useCallback(() => {
    if (anchorEl === null || typeof window === 'undefined') {
      return;
    }
    const r = anchorEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(240, vw - 24);
    const placed = placePopover(
      { width: vw, height: vh },
      { x: r.left, y: r.top, width: r.width, height: r.height },
      { width, height: popRef.current ? Math.max(popRef.current.offsetHeight,popRef.current.scrollHeight+2) : 280 },
      {
        preferBelow: false,
        rtl:
          typeof document !== 'undefined' &&
          document.documentElement.dir === 'rtl',
        width,
        maxHeight: vh - 24,
      },
    );
    setPos(previous=>previous.left===placed.left&&previous.top===placed.top&&previous.width===placed.width&&previous.height===placed.height?previous:{left:placed.left,top:placed.top,width:placed.width,height:placed.height});
  }, [anchorEl]);

  useEffect(() => {
    measure();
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

  useEffect(()=>{
    if(!popRef.current||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(measure);observer.observe(popRef.current);
    return()=>observer.disconnect();
  },[measure]);

  // Outside pointerdown closes without click-through; Escape closes once.
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const onDown = (e: PointerEvent): void => {
      const pop = popRef.current;
      const target = e.target as Node | null;
      if (
        pop !== null &&
        target !== null &&
        !pop.contains(target) &&
        !anchorEl?.contains(target)
      ) {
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

  // Focus returns to the profile trigger when it still exists (M06).
  useEffect(() => {
    const trigger =
      typeof document !== 'undefined'
        ? document.querySelector(`[data-trigger-key="${triggerKey}"]`)
        : null;
    return () => {
      const decision = restoreFocus(
        {
          id: 'profile-menu',
          triggerKey,
          parentId: null,
          dismissal: 'transient',
        },
        trigger instanceof HTMLElement && document.contains(trigger),
        'page-heading',
      );
      if (decision.target === 'trigger') {
        (trigger as HTMLElement).focus({ preventScroll: true });
      } else {
        document
          .getElementById(decision.fallbackKey)
          ?.focus({ preventScroll: true });
      }
    };
  }, [triggerKey]);

  return (
    <OverlayLayer>
      <div
        ref={popRef}
        role="menu"
        aria-label={t.account}
        className="menu-pop menu-pop-compact account-menu"
        style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight:pos.height,boxSizing:'border-box' }}
      >
        <div className="account-identity" role="presentation">
          <ProfileFrame frame={profile.frameStyle} accent={profile.accentId} size={24}><AvatarView
            avatar={profile.avatar}
            displayName={profile.displayName}
            assetUrl={assetUrl}
            size={24}
          /></ProfileFrame>
          <span className="account-name">{name}</span>
          {connected && !providerNeutral ? (
            <span className="account-connected">{t.connectedShort}</span>
          ) : null}
        </div>
        {providerNeutral && quota}
        {!providerNeutral&&<div className="account-meters" role="presentation">
          <Meter
            label={current.label}
            trailing={current.trailing}
            value={current.value}
            statusNote={current.note}
          />
          <Meter
            label={weekly.label}
            trailing={weekly.trailing}
            value={weekly.value}
            statusNote={weekly.note}
          />
        </div>}
        <div className="menu-sep" role="separator" />
        {rows.map((r) => (
          <button
            key={r.key}
            role="menuitem"
            className="menu-item"
            onClick={() => {
              r.run();
              onClose();
            }}
          >
            <Icon name={r.icon} />
            <span className="menu-item-label">{r.label}</span>
          </button>
        ))}
        {providerNeutral?<button role="menuitem" className="menu-item" onClick={()=>{onSignIn();onClose();}}><Icon name="link-2"/><span className="menu-item-label">{t.connections}</span></button>:connected ? (
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              onSignOut();
              onClose();
            }}
          >
            <Icon name="logout" />
            <span className="menu-item-label">{t.signOut}</span>
          </button>
        ) : (
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              onSignIn();
              onClose();
            }}
          >
            <Icon name="login" />
            <span className="menu-item-label">{t.signIn}</span>
          </button>
        )}
      </div>
    </OverlayLayer>
  );
}

/** Glyph for a stored project icon (shared by rows and pickers). */
export function projectGlyphName(iconId: string): IconName {
  return glyphForProjectIcon(iconId as never).glyph;
}

export type { AvatarCropRequest };
