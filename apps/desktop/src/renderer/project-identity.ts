// Project identity presentation helpers (UX3 5A/6A/7A). Pure module (no
// DOM, no React): semantic project icon IDs map onto the single local
// 16px stroke vocabulary (primitives IconName); legacy V2 IDs render via
// an explicit fallback map without touching stored values (N10). Long
// names reveal through revealDurationMs (7A): overflow-only, once, slow.

import type { IconName } from './primitives.js';
import type { ProjectColorToken, ProjectIconId } from '@muse-code-desktop/shared-contracts';

/** Approved Lucide mapping (§11), drawn as local originals (SOURCE_MAP.md).
 * beta.13.12: the four user-marked choices (branch, world, mobile, bug) now
 * resolve to the pinned official Tabler Outline geometries (proj-* names in
 * primitives TABLER24); stored IDs, labels and grid positions are unchanged. */
export const PROJECT_ICON_GLYPHS: Record<string, IconName> = {
  folder: 'folder',
  code: 'code',
  terminal: 'terminal',
  web: 'proj-world',
  server: 'server',
  database: 'database',
  cube: 'cube',
  layers: 'layers',
  git: 'proj-git-branch',
  package: 'package',
  mobile: 'proj-device-mobile',
  desktop: 'desktop',
  game: 'gamepad',
  robot: 'bot',
  intelligence: 'brain',
  lab: 'flask',
  book: 'book',
  document: 'file-text',
  design: 'pen-tool',
  shield: 'shield',
  launch: 'rocket',
  bug: 'proj-bug',
  bolt: 'bolt',
  star: 'star',
  lock: 'lock',
  cloud: 'cloud',
};

/** Legacy V2 IDs keep their established glyphs (no silent restyle); the
 * legacy `globe` mark follows the same improved official world geometry as
 * the picker `web` id so the same saved identity renders consistently. */
export const LEGACY_PROJECT_ICON_GLYPHS: Record<string, IconName> = {
  globe: 'proj-world',
  spark: 'spark',
  flask: 'flask',
  puzzle: 'puzzle',
  gamepad: 'gamepad',
  camera: 'camera',
  wrench: 'wrench',
  chart: 'chart',
};

export interface GlyphResolution {
  readonly glyph: IconName;
  /** False when the stored ID is unrecognized and folder was substituted. */
  readonly known: boolean;
}

/** Resolve a stored icon ID to a glyph. Never throws; never rewrites storage. */
export function glyphForProjectIcon(iconId: ProjectIconId): GlyphResolution {
  const direct = PROJECT_ICON_GLYPHS[iconId];
  if (direct !== undefined) return { glyph: direct, known: true };
  const legacy = LEGACY_PROJECT_ICON_GLYPHS[iconId];
  if (legacy !== undefined) return { glyph: legacy, known: true };
  return { glyph: 'folder', known: false };
}

/** Picker-only catalog; previously saved IDs retain their established glyphs. */
export const PROJECT_PICKER_ICONS = [
  ['folder', 'Folder'], ['code', 'Code'], ['terminal', 'Terminal'],
  ['git', 'Git Branch'], ['database', 'Database'], ['server', 'Server'],
  ['web', 'Globe'], ['desktop', 'Desktop'], ['mobile', 'Mobile'],
  ['package', 'Package'], ['bug', 'Bug'], ['lab', 'Flask / Test'],
  ['launch', 'Rocket'], ['bolt', 'Lightning / Bolt'], ['star', 'Star'],
  ['shield', 'Shield'], ['lock', 'Lock'], ['cloud', 'Cloud'],
  ['robot', 'Robot / Bot'], ['wrench', 'Tools / Wrench'],
] as const satisfies readonly (readonly [ProjectIconId, string])[];

/** Literal colors, independent of theme; saved in the existing colorToken field. */
export const PROJECT_SWATCHES = [
  ['#EF4444', 'Red'], ['#F97316', 'Orange'], ['#F59E0B', 'Amber'],
  ['#EAB308', 'Yellow'], ['#84CC16', 'Lime'], ['#22C55E', 'Green'],
  ['#10B981', 'Emerald'], ['#14B8A6', 'Teal'], ['#06B6D4', 'Cyan'],
  ['#0EA5E9', 'Sky'], ['#3B82F6', 'Blue'], ['#6366F1', 'Indigo'],
  ['#8B5CF6', 'Violet'], ['#A855F7', 'Purple'], ['#D946EF', 'Fuchsia'],
  ['#EC4899', 'Pink'], ['#F43F5E', 'Rose'], ['#64748B', 'Slate'],
  ['#78716C', 'Stone'], ['#94A3B8', 'Cool Gray'],
] as const;

/** Legacy tokens keep their theme color; custom hex values are never rewritten. */
export function projectColorValue(color: ProjectColorToken): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^[a-z]+$/.test(color)) return `var(--project-${color}, var(--text-secondary))`;
  return 'var(--text-secondary)';
}

/** Choose the higher WCAG contrast against an opaque six-digit swatch. */
export function swatchCheckColor(hex: string): '#000000' | '#FFFFFF' {
  const channels = [1, 3, 5].map((at) => {
    const s = parseInt(hex.slice(at, at + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
  return luminance > 0.179 ? '#000000' : '#FFFFFF';
}

/**
 * Grid keyboard target (picker 5x4, mirrors moveSearchActive): arrows
 * move by one cell/row with wraparound, Home/End jump, other keys return
 * null (no move). Selection follows the target; nothing executes.
 */
export function moveGridActive(
  current: number, count: number, columns: number, key: string,
): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight': return (current + 1) % count;
    case 'ArrowLeft': return (current - 1 + count) % count;
    case 'ArrowDown': return (current + columns) % count;
    case 'ArrowUp': return (current - columns + count) % count;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}

/** 600ms hover/focus dwell before the reveal starts (7A). */
export const REVEAL_DELAY_MS = 600;
/** Reveal travel speed: ~18 CSS px/second. */
export const REVEAL_PX_PER_SECOND = 18;
/** Minimum travel duration so short overflows stay readable. */
export const REVEAL_MIN_DURATION_MS = 2400;

/**
 * Travel duration for a measured overflow width. Returns 0 when nothing
 * overflows (static), when reduced motion is on (tooltip instead), or for
 * non-positive input. Travels once and rests; the caller cancels on
 * leave/blur/menu-open/unmount (N11-N13).
 */
export function revealDurationMs(overflowPx: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0;
  if (!Number.isFinite(overflowPx) || overflowPx <= 1) return 0;
  return Math.max(REVEAL_MIN_DURATION_MS, Math.round((overflowPx / REVEAL_PX_PER_SECOND) * 1000));
}
