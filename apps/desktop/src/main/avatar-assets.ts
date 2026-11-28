// App-owned avatar assets (UX3 §09). Electron-free: header sniffing,
// dimension parsing, bounds enforcement, opaque IDs, and atomic publish
// are unit-tested on plain Node. The Electron dialog + nativeImage
// decode/crop glue lives in ipc.ts (main-owned) and reuses THESE checks.
//
// Accepted: PNG, JPEG, static WebP. Rejected: SVG, GIF, animated WebP,
// unknown/truncated input. Limits: 5 MiB source, 4096px per side,
// 16M decoded pixels. Headers are verified BEFORE expensive decode.

import { createHash, randomBytes } from 'node:crypto';
import {
  mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const AVATAR_MAX_DIMENSION = 4096;
export const AVATAR_MAX_PIXELS = 16_000_000;
/** Published raster: square PNG of this edge (metadata stripped). */
export const AVATAR_PUBLISH_EDGE = 256;
/** Profile banner publish contract: the .profile-banner box renders a 4:1
 * slice; assets are re-encoded at this exact raster size. */
export const BANNER_PUBLISH_WIDTH = 1024;
export const BANNER_PUBLISH_HEIGHT = 256;
/** Renderer-composited publish bytes cap (256×256 or 1024×256 PNG). */
export const MEDIA_PUBLISH_MAX_BYTES = 4 * 1024 * 1024;
/** Crop-edit staged source ceiling: bounded full-res data URL per side. */
export const STAGED_SOURCE_MAX_EDGE = 2048;

export type AvatarFormat = 'png' | 'jpeg' | 'webp';

export interface AvatarProbe {
  readonly format: AvatarFormat;
  readonly width: number;
  readonly height: number;
}

export type AvatarReject =
  | 'AVATAR_TYPE'
  | 'AVATAR_ANIMATED'
  | 'AVATAR_TOO_LARGE'
  | 'AVATAR_DIMENSIONS'
  | 'AVATAR_PIXELS'
  | 'AVATAR_TRUNCATED';

export class AvatarError extends Error {
  constructor(readonly code: AvatarReject, detail: string) {
    super(`${code}: ${detail}`);
  }
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function u32be(b: Uint8Array, o: number): number {
  return ((b[o] as number) * 0x1000000) + (((b[o + 1] as number) << 16) |
    ((b[o + 2] as number) << 8) | (b[o + 3] as number));
}

function u16be(b: Uint8Array, o: number): number {
  return (((b[o] as number) << 8) | (b[o + 1] as number));
}

function ascii(b: Uint8Array, o: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[o + i] as number);
  return s;
}

/** Sniff PNG/JPEG/WebP magic; anything else (SVG/GIF/unknown) is rejected. */
export function sniffAvatarFormat(head: Uint8Array): AvatarFormat | null {
  if (head.length >= 8 && PNG_MAGIC.every((v, i) => head[i] === v)) return 'png';
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (head.length >= 12 && ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') return 'webp';
  return null;
}

/** True when a WebP header carries the VP8X animation flag (ANIM chunk). */
export function webpAnimated(head: Uint8Array): boolean {
  if (head.length < 21 || ascii(head, 12, 4) !== 'VP8X') return false;
  // VP8X flags byte at offset 20: bit 1 (0x02) = animation.
  return (((head[20] as number) & 0x02) !== 0);
}

function pngDimensions(b: Uint8Array): { width: number; height: number } | null {
  // IHDR must start at offset 16: length(8) + 'IHDR'(4).
  if (b.length < 24 || ascii(b, 12, 4) !== 'IHDR') return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function jpegDimensions(b: Uint8Array): { width: number; height: number } | null {
  // Bounded SOF scan: markers only, capped at 1 MiB of header walk.
  let o = 2;
  const end = Math.min(b.length, 1024 * 1024);
  while (o + 9 < end) {
    if (b[o] !== 0xff) return null;
    const marker = b[o + 1] as number;
    if (marker === 0xd8 || marker === 0xd9) { o += 2; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
    const len = u16be(b, o + 2);
    if (len < 2) return null;
    // SOF0-SOF3, SOF5-SOF15 except DHT/DAC/SOI.
    const isSof = (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc);
    if (isSof) {
      if (o + 9 >= b.length) return null;
      return { height: u16be(b, o + 5), width: u16be(b, o + 7) };
    }
    o += 2 + len;
  }
  return null;
}

function webpDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  if (chunk === 'VP8 ') {
    if (b.length < 30) return null;
    // Lossy bitstream: 14-bit width/height at offset 26 (little-endian).
    const w = ((b[27] as number) << 8) | (b[26] as number);
    const h = ((b[29] as number) << 8) | (b[28] as number);
    return { width: w & 0x3fff, height: h & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (b.length < 25) return null;
    // VP8L 4-byte packed bits at offset 21.
    const b0 = b[21] as number; const b1 = b[22] as number;
    const b2 = b[23] as number; const b3 = b[24] as number;
    return { width: (b0 | ((b1 & 0x3f) << 8)) + 1, height: (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10))) + 1 };
  }
  if (chunk === 'VP8X') {
    if (b.length < 30) return null;
    const w = (((b[24] as number) << 16) | ((b[25] as number) << 8) | (b[26] as number)) + 1;
    const h = (((b[27] as number) << 16) | ((b[28] as number) << 8) | (b[29] as number)) + 1;
    return { width: w, height: h };
  }
  return null;
}

/**
 * Parse dimensions from headers only (no full decode). Returns null when
 * headers are absent/truncated — the caller must reject, never guess.
 */
export function probeAvatarDimensions(
  bytes: Uint8Array, format: AvatarFormat,
): { width: number; height: number } | null {
  switch (format) {
    case 'png': return pngDimensions(bytes);
    case 'jpeg': return jpegDimensions(bytes);
    case 'webp': return webpDimensions(bytes);
  }
}

export interface AvatarValidation {
  readonly format: AvatarFormat;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
}

/**
 * Validate candidate avatar bytes against ALL §09 bounds. Throws
 * AvatarError on the first violated bound. Pure: the caller supplies
 * bytes already read under its own size cap.
 */
export function validateAvatarBytes(bytes: Uint8Array): AvatarValidation {
  const format = sniffAvatarFormat(bytes);
  if (format === null) {
    throw new AvatarError('AVATAR_TYPE', 'only PNG, JPEG, and static WebP are accepted');
  }
  if (bytes.byteLength > AVATAR_MAX_BYTES) {
    throw new AvatarError('AVATAR_TOO_LARGE', `source exceeds ${AVATAR_MAX_BYTES} bytes`);
  }
  if (format === 'webp' && webpAnimated(bytes)) {
    throw new AvatarError('AVATAR_ANIMATED', 'animated images are not accepted for avatars');
  }
  const dims = probeAvatarDimensions(bytes, format);
  if (dims === null) {
    throw new AvatarError('AVATAR_TRUNCATED', 'image headers missing or truncated');
  }
  if (!Number.isFinite(dims.width) || !Number.isFinite(dims.height) ||
    dims.width <= 0 || dims.height <= 0 ||
    dims.width > AVATAR_MAX_DIMENSION || dims.height > AVATAR_MAX_DIMENSION) {
    throw new AvatarError('AVATAR_DIMENSIONS', `dimensions ${dims.width}x${dims.height} outside 1..${AVATAR_MAX_DIMENSION}`);
  }
  if (dims.width * dims.height > AVATAR_MAX_PIXELS) {
    throw new AvatarError('AVATAR_PIXELS', 'decoded pixels exceed 16 million');
  }
  return { format, width: dims.width, height: dims.height, byteLength: bytes.byteLength };
}

export interface CropRect {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/**
 * Validate a renderer-supplied square crop rect against the PROBED source
 * dimensions. Clamps nothing silently: out-of-range rects throw.
 */
export function validateCropRect(rect: CropRect, srcWidth: number, srcHeight: number): CropRect {
  for (const [k, v] of [['x', rect.x], ['y', rect.y], ['size', rect.size]] as const) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new AvatarError('AVATAR_DIMENSIONS', `crop ${k} is not a finite number`);
    }
  }
  if (rect.size <= 0 || rect.x < 0 || rect.y < 0 ||
    rect.x + rect.size > srcWidth || rect.y + rect.size > srcHeight) {
    throw new AvatarError('AVATAR_DIMENSIONS', 'crop rectangle outside the source image');
  }
  return { x: Math.floor(rect.x), y: Math.floor(rect.y), size: Math.floor(rect.size) };
}

/** Opaque app-owned asset ID (32 hex chars). User names never become paths. */
export function mintAvatarAssetId(): string {
  return randomBytes(16).toString('hex');
}

export function avatarAssetPath(dir: string, assetId: string): string {
  if (!/^[0-9a-f]{32}$/.test(assetId)) throw new AvatarError('AVATAR_TYPE', 'invalid asset id');
  return join(dir, `${assetId}.png`);
}

/**
 * Atomically publish a validated PNG raster under its opaque ID at the
 * declared output size. The caller supplies the re-encoded raster
 * (metadata stripped by re-encoding); this function owns staging,
 * verification, and publish.
 */
export function publishRasterAsset(
  dir: string, assetId: string, pngBytes: Uint8Array,
  expectWidth: number, expectHeight: number,
): { path: string; sha256: string } {
  mkdirSync(dir, { recursive: true });
  const dest = avatarAssetPath(dir, assetId);
  const staged = join(dir, `.stage-${assetId}.tmp`);
  writeFileSync(staged, pngBytes);
  const probe = probeAvatarDimensions(new Uint8Array(pngBytes), 'png');
  if (probe === null || probe.width !== expectWidth || probe.height !== expectHeight) {
    rmSync(staged, { force: true });
    throw new AvatarError('AVATAR_DIMENSIONS', `published raster must be a ${expectWidth}x${expectHeight} PNG`);
  }
  renameSync(staged, dest);
  const sha256 = createHash('sha256').update(pngBytes).digest('hex');
  return { path: dest, sha256 };
}

/**
 * Atomically publish a validated 256x256 PNG raster under its opaque ID.
 * The caller supplies the re-encoded raster (metadata stripped by
 * re-encoding); this function owns staging, verification, and publish.
 */
export function publishAvatarAsset(
  dir: string, assetId: string, pngBytes: Uint8Array,
): { path: string; sha256: string } {
  return publishRasterAsset(dir, assetId, pngBytes, AVATAR_PUBLISH_EDGE, AVATAR_PUBLISH_EDGE);
}

/** Remove ONLY an app-owned published asset (never the user's original). */
export function removeAvatarAsset(dir: string, assetId: string): void {
  rmSync(avatarAssetPath(dir, assetId), { force: true });
}

/** True when a path stays inside the avatar dir (traversal guard). */
export function isOwnedAvatarPath(dir: string, candidate: string): boolean {
  return candidate === join(dir, candidate.split(/[\\/]/).pop() ?? '');
}

/** Opaque staging ID for a picked-but-unpublished avatar. */
export function mintStagedAvatarId(): string {
  return `s${randomBytes(15).toString('hex')}`;
}

function stagedAvatarPath(dir: string, stagedId: string): string {
  if (!/^s[0-9a-f]{30}$/.test(stagedId)) throw new AvatarError('AVATAR_TYPE', 'invalid staged id');
  return join(dir, `.stage-${stagedId}.tmp`);
}

/** Stage validated source bytes for cropping. Returns the opaque staged ID. */
export function stageAvatarBytes(dir: string, bytes: Uint8Array): string {
  mkdirSync(dir, { recursive: true });
  const stagedId = mintStagedAvatarId();
  writeFileSync(stagedAvatarPath(dir, stagedId), bytes);
  return stagedId;
}

/** Read staged bytes back for the crop step; null when unknown/cancelled. */
export function readStagedAvatar(dir: string, stagedId: string): Uint8Array | null {
  let path: string;
  try {
    path = stagedAvatarPath(dir, stagedId);
  } catch {
    return null;
  }
  try {
    return new Uint8Array(readFileSync(path));
  } catch {
    return null;
  }
}

/** Drop staged bytes without publishing (cancel path). */
export function dropStagedAvatar(dir: string, stagedId: string): void {
  try {
    rmSync(stagedAvatarPath(dir, stagedId), { force: true });
  } catch {
    // Cancel is best-effort; startup sweep covers leftovers.
  }
}

/** Remove all leftover staged temps (startup + quit sweep). Returns count. */
export function sweepStagedAvatars(dir: string): number {
  let swept = 0;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!name.startsWith('.stage-') || !name.endsWith('.tmp')) continue;
    try {
      rmSync(join(dir, name), { force: true });
      swept++;
    } catch {
      // Keep sweeping the rest.
    }
  }
  return swept;
}

export function avatarAssetSize(path: string): number {
  return statSync(path).size;
}
