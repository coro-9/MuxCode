// Local profile preferences (UX3 §§08-09). Pure module: validation,
// defaults, additive migrations, and section-only corrupt recovery.
// Non-secret, per-device personalization. NEVER authentication proof,
// NEVER cloud sync, NEVER quota ownership.

export const PROFILE_VERSION = 1;

/** Display-name bound in Unicode code points (§08). */
export const PROFILE_NAME_MAX = 48;

/** Control characters rejected from display names (C0/C1 + U+2028/29).
 * Ordinary Arabic joining, vowel marks, and emoji survive untouched. */
const CONTROL_PATTERN = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

export function cleanDisplayName(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (trimmed === '') return null;
  if (CONTROL_PATTERN.test(trimmed)) return null;
  const points = Array.from(trimmed);
  if (points.length > PROFILE_NAME_MAX) return null;
  return trimmed;
}

/** 80 bundled original avatars (3C/UX4.1): distinct small geometric
 * identities — mascots, robots, tech glyphs, space, science. Original
 * geometric art in avatars.tsx; no Meta, product-logo, or scraped
 * imagery. */
export const AVATAR_PRESETS = [
  'bolt-bot',
  'disc-bot',
  'astro',
  'explorer',
  'navigator',
  'pixel-fox',
  'round-friend',
  'tri-guide',
  'hex-helper',
  'orbit-pal',
  'wave-mate',
  'star-scout',
  'code-brackets',
  'terminal-caret',
  'ai-node',
  'circuit-chip',
  'cube-pal',
  'layers-stack',
  'database-drum',
  'cloud-drift',
  'rocket-dash',
  'compass-rose',
  'shield-check',
  'flask-lab',
  'book-open',
  'doc-scroll',
  'gamepad-arc',
  'geo-mask',
  'black-hole',
  'atom-orbit',
  'molecule',
  'binary-bits',
  'server-stack',
  'satellite',
  'crystal',
  'energy-core',
  'hologram',
  'quantum-loop',
  'mono-m',
  'meteor',
  'cat',
  'tiger',
  'lion',
  'duck',
  'rabbit',
  'elephant',
  'mouse',
  'dog',
  'crocodile',
  'hippopotamus',
  'falcon',
  'eagle',
  'goose',
  'dove',
  'seagull',
  'fish',
  'whale',
  'shark',
  'crab',
  'shrimp',
  'butterfly',
  'dragonfly',
  'bee',
  'ladybug',
  'mantis',
  'ant',
  'companion-bot',
  'workshop-bot',
  'rover-bot',
  'orbital-bot',
  'service-bot',
  'astronaut-bot',
  'alien-explorer',
  'alien-three-eye',
  'alien-long-ear',
  'alien-navigator',
  'alien-aquatic',
  'alien-crystal',
  'alien-scientist',
  'alien-traveler',
] as const;

export type AvatarPresetId = (typeof AVATAR_PRESETS)[number];

export function isAvatarPresetId(v: unknown): v is AvatarPresetId {
  return (
    typeof v === 'string' && (AVATAR_PRESETS as readonly string[]).includes(v)
  );
}

/** Stored art IDs are opaque, bounded slugs, not registry membership proof.
 * Never use them as paths, URLs, CSS or imports; resolve before rendering. */
export const PROFILE_ART_ID_MAX = 128;
export type StoredProfileArtId = string;
export function isStoredProfileArtId(v: unknown): v is StoredProfileArtId {
  return (
    typeof v === 'string' &&
    v.length <= PROFILE_ART_ID_MAX &&
    /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(v)
  );
}

export type AvatarRef =
  | { readonly kind: 'initials' }
  | { readonly kind: 'preset'; readonly presetId: StoredProfileArtId }
  | { readonly kind: 'asset'; readonly assetId: string };

export type ResolvedAvatarRef =
  | Exclude<AvatarRef, { readonly kind: 'preset' }>
  | { readonly kind: 'preset'; readonly presetId: AvatarPresetId };

/** App-owned avatar asset IDs: 32 lowercase hex chars, never a path. */
const ASSET_ID_PATTERN = /^[0-9a-f]{32}$/;

export function isAvatarAssetId(v: unknown): v is string {
  return typeof v === 'string' && ASSET_ID_PATTERN.test(v);
}

export function cleanAvatarRef(v: unknown): AvatarRef {
  if (typeof v === 'object' && v !== null) {
    const r = v as Record<string, unknown>;
    if (r.kind === 'preset' && isStoredProfileArtId(r.presetId)) {
      return { kind: 'preset', presetId: r.presetId };
    }
    if (r.kind === 'asset' && isAvatarAssetId(r.assetId)) {
      return { kind: 'asset', assetId: r.assetId };
    }
  }
  return { kind: 'initials' };
}

/** Display-only resolution. The optional catalog models an older registry;
 * even that catalog cannot authorize anything outside known local artwork. */
export function resolveAvatarRef(
  stored: unknown,
  available: readonly AvatarPresetId[] = AVATAR_PRESETS,
): ResolvedAvatarRef {
  const avatar = cleanAvatarRef(stored);
  if (avatar.kind !== 'preset') return avatar;
  return isAvatarPresetId(avatar.presetId) && available.includes(avatar.presetId)
    ? { kind: 'preset', presetId: avatar.presetId }
    : { kind: 'initials' };
}

/**
 * 16 profile accent colors (UX4.1): a profile-owned family, deliberately
 * decoupled from project identity colors. Stored as stable ids; rendered
 * from `--accent-<id>` theme tokens (tokens.css). The pre-UX4.1 profile
 * reused project color ids — those map forward via LEGACY_ACCENT_MAP.
 */
export const PROFILE_ACCENTS = [
  'graphite',
  'silver',
  'blue',
  'azure',
  'cyan',
  'teal',
  'emerald',
  'lime',
  'amber',
  'orange',
  'red',
  'rose',
  'pink',
  'violet',
  'purple',
  'indigo',
] as const;

export type ProfileAccentId = (typeof PROFILE_ACCENTS)[number];

export function isProfileAccentId(v: unknown): v is ProfileAccentId {
  return (
    typeof v === 'string' && (PROFILE_ACCENTS as readonly string[]).includes(v)
  );
}

/**
 * Forward map for pre-UX4.1 stored accent ids (project color family) to
 * the profile accent family. Closest-hue mapping; unlisted values fall
 * back to graphite via cleanAccent.
 */
const LEGACY_ACCENT_MAP: Record<string, ProfileAccentId> = {
  slate: 'graphite',
  blue: 'blue',
  indigo: 'indigo',
  violet: 'violet',
  purple: 'purple',
  plum: 'rose',
  pink: 'pink',
  ruby: 'red',
  red: 'red',
  orange: 'orange',
  amber: 'amber',
  yellow: 'amber',
  lime: 'lime',
  green: 'emerald',
  teal: 'teal',
  cyan: 'cyan',
  rose: 'rose',
  neutral: 'graphite',
};

export const FRAME_STYLES = ["none","thin","double","soft-glow","neon-halo","gradient-rim","orbital-arcs","segmented-ring","circuit-rim","rounded-square","hexagonal","prism-edge"] as const;
export type FrameStyle = (typeof FRAME_STYLES)[number];

export function isFrameStyle(v: unknown): v is FrameStyle {
  return typeof v === 'string' && (FRAME_STYLES as readonly string[]).includes(v);
}

export function resolveFrameStyle(
  stored: unknown,
  available: readonly FrameStyle[] = FRAME_STYLES,
): FrameStyle {
  return isFrameStyle(stored) && available.includes(stored) ? stored : 'thin';
}

/**
 * 24 original futuristic banner presets (UX4.1): dark-space mini artworks
 * rendered as local SVG in banners.tsx. No external art, no brand marks.
 * The six pre-UX4.1 CSS-pattern ids map forward via LEGACY_BANNER_MAP.
 */
export const BANNER_PRESETS = [
  'singularity',
  'event-horizon',
  'neutron-star',
  'deep-nebula',
  'orbital',
  'quantum-field',
  'neural-lattice',
  'circuit-core',
  'energy-reactor',
  'photon-wave',
  'data-stream',
  'holographic-grid',
  'stellar-map',
  'particle-tunnel',
  'cyber-geometry',
  'minimal-void',
  'silicon-city',
  'aurora-arc',
  'magnetic-flux',
  'supernova-shell',
  'qubit-chamber',
  'cosmic-equations',
  'orbital-station',
  'quantum-garden',
] as const;

export type BannerPresetId = (typeof BANNER_PRESETS)[number];

export function isBannerPresetId(v: unknown): v is BannerPresetId {
  return (
    typeof v === 'string' && (BANNER_PRESETS as readonly string[]).includes(v)
  );
}

/** Forward map for the six pre-UX4.1 banner ids to the art library. */
const LEGACY_BANNER_MAP: Record<string, BannerPresetId> = {
  neutral: 'minimal-void',
  accent: 'energy-reactor',
  gradient: 'deep-nebula',
  wave: 'photon-wave',
  grid: 'holographic-grid',
  dots: 'stellar-map',
};

export interface LocalProfile {
  readonly version: 1;
  /** Null means the default fallback ('Meta account' / 'Account'). */
  readonly displayName: string | null;
  readonly avatar: AvatarRef;
  readonly accentId: ProfileAccentId;
  readonly frameStyle: StoredProfileArtId;
  readonly bannerPresetId: StoredProfileArtId;
  /** App-owned uploaded banner raster ID; null renders bannerPresetId art.
   * Additive post-UX4.1 field — absent in older profiles reads as null. */
  readonly bannerAssetId: string | null;
}

export function defaultProfile(): LocalProfile {
  return {
    version: 1,
    displayName: null,
    avatar: { kind: 'initials' },
    accentId: 'graphite',
    frameStyle: 'thin',
    bannerPresetId: 'minimal-void',
    bannerAssetId: null,
  };
}

function cleanAccent(v: unknown): ProfileAccentId {
  if (typeof v !== 'string') return 'graphite';
  if (isProfileAccentId(v)) return v;
  return LEGACY_ACCENT_MAP[v] ?? 'graphite';
}

function cleanBanner(v: unknown): StoredProfileArtId {
  if (!isStoredProfileArtId(v)) return 'minimal-void';
  // Only explicit legacy aliases migrate. Unknown slugs keep their provenance.
  return Object.hasOwn(LEGACY_BANNER_MAP, v) ? LEGACY_BANNER_MAP[v]! : v;
}

export function resolveBannerPresetId(
  stored: unknown,
  available: readonly BannerPresetId[] = BANNER_PRESETS,
): BannerPresetId {
  const id = cleanBanner(stored);
  return isBannerPresetId(id) && available.includes(id) ? id : 'minimal-void';
}

/** Validate stored shape, not artwork availability. Malformed fields fall
 * back independently; safe unknown art IDs survive; version stays pinned. */
export function validateProfile(raw: unknown): LocalProfile {
  const d = defaultProfile();
  if (typeof raw !== 'object' || raw === null) return d;
  const r = raw as Record<string, unknown>;
  return {
    version: 1,
    displayName: cleanDisplayName(r.displayName),
    avatar: cleanAvatarRef(r.avatar),
    accentId: cleanAccent(r.accentId),
    frameStyle: isStoredProfileArtId(r.frameStyle) ? r.frameStyle : d.frameStyle,
    bannerPresetId: cleanBanner(r.bannerPresetId),
    bannerAssetId: isAvatarAssetId(r.bannerAssetId) ? r.bannerAssetId : null,
  };
}

export type ProfilePatch = Partial<Omit<LocalProfile, 'version'>>;

/** Apply a renderer-supplied patch onto the stored profile; re-validated
 * so a bad patch can neither corrupt the file nor throw into IPC. */
export function patchProfile(
  current: LocalProfile,
  patch: unknown,
): LocalProfile {
  if (typeof patch !== 'object' || patch === null) return current;
  return validateProfile({
    ...current,
    ...(patch as Record<string, unknown>),
    version: 1,
  });
}

/**
 * Additive migration runner: idempotent, repeat-safe. Unknown profile
 * versions keep known fields and reset the version pin; older shapes map
 * once. Never touches auth/projects/attachments — section-only (P13).
 */
export function migrateProfile(raw: unknown): LocalProfile {
  return validateProfile(raw);
}

/** Initials for the fallback avatar (first letters, bounded). */
export function profileInitials(displayName: string | null): string {
  if (displayName === null) return 'M';
  const letters = Array.from(displayName.trim()).filter((ch) =>
    /\p{L}|\p{N}/u.test(ch),
  );
  if (letters.length === 0) return 'M';
  return (letters[0] as string).toUpperCase();
}
