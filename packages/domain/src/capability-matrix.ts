// Attachment capability matrix (§12): capability first, then intake and
// delivery. Pure module (no DOM, no Node): the rows derive from the
// INSTALLED host schema authority (TurnInputPartType = text|image, closed;
// file mentions are textual) plus the product caps below — never provider
// claims, never invented upload APIs. Model-specific limits are unknown
// client-side and recorded as such; the effective limit is computed per
// send as the minimum of the known bounds.

export type AttachmentKind =
  | 'text'
  | 'code'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'archive'
  | 'binary';

export type DeliveryStrategy =
  | 'text-inline'
  | 'image-native'
  | 'blocked';

export type CapabilityStatus = 'ready' | 'unsupported';

export interface CapabilityRow {
  readonly kind: AttachmentKind;
  /** Local intake allowed (picker/drop/clipboard/paste as applicable). */
  readonly intake: boolean;
  /** Safe local preview available. */
  readonly preview: boolean;
  readonly delivery: DeliveryStrategy;
  /** Per-file product cap in bytes. */
  readonly perFileBytes: number;
  readonly status: CapabilityStatus;
  /** Exact user-facing reason when unsupported. */
  readonly reason: string | null;
  /** Where the bound comes from (shown, never invented). */
  readonly source: string;
}

const MiB = 1024 * 1024;

/** Product caps (§12), NOT provider claims. */
export const ATTACH_TURN_MAX_FILES = 10;
export const ATTACH_TURN_MAX_BYTES = 100 * MiB;
export const ATTACH_TEXT_MAX_BYTES = 5 * MiB;
export const ATTACH_IMAGE_MAX_BYTES = 20 * MiB;
export const ATTACH_IMAGE_MAX_PIXELS = 40 * 1000 * 1000;
export const ATTACH_DOCUMENT_MAX_BYTES = 25 * MiB;
export const ATTACH_MEDIA_MAX_BYTES = 100 * MiB;
export const ATTACH_UNKNOWN_MAX_BYTES = 25 * MiB;

const SCHEMA_SOURCE = 'Installed host schema: TurnInputPartType = text|image (closed)';
const PRODUCT_SOURCE = 'Product cap (§12); provider/model limits unknown client-side';

export const CAPABILITY_MATRIX: Record<AttachmentKind, CapabilityRow> = {
  text: {
    kind: 'text', intake: true, preview: true, delivery: 'text-inline',
    perFileBytes: ATTACH_TEXT_MAX_BYTES, status: 'ready', reason: null,
    source: `${SCHEMA_SOURCE}; ${PRODUCT_SOURCE}`,
  },
  code: {
    kind: 'code', intake: true, preview: true, delivery: 'text-inline',
    perFileBytes: ATTACH_TEXT_MAX_BYTES, status: 'ready', reason: null,
    source: `${SCHEMA_SOURCE}; ${PRODUCT_SOURCE}`,
  },
  image: {
    kind: 'image', intake: true, preview: true, delivery: 'image-native',
    perFileBytes: ATTACH_IMAGE_MAX_BYTES, status: 'ready', reason: null,
    source: `${SCHEMA_SOURCE}; ${ATTACH_IMAGE_MAX_PIXELS.toLocaleString()}px decoded safety cap (${PRODUCT_SOURCE})`,
  },
  document: {
    kind: 'document', intake: true, preview: false, delivery: 'blocked',
    perFileBytes: ATTACH_DOCUMENT_MAX_BYTES, status: 'unsupported',
    reason: 'Document text extraction is not available in this release.',
    source: PRODUCT_SOURCE,
  },
  audio: {
    kind: 'audio', intake: true, preview: false, delivery: 'blocked',
    perFileBytes: ATTACH_MEDIA_MAX_BYTES, status: 'unsupported',
    reason: 'No verified native audio input in the installed host schema.',
    source: `${SCHEMA_SOURCE}; ${PRODUCT_SOURCE}`,
  },
  video: {
    kind: 'video', intake: true, preview: false, delivery: 'blocked',
    perFileBytes: ATTACH_MEDIA_MAX_BYTES, status: 'unsupported',
    reason: 'No verified native video input in the installed host schema.',
    source: `${SCHEMA_SOURCE}; ${PRODUCT_SOURCE}`,
  },
  archive: {
    kind: 'archive', intake: true, preview: false, delivery: 'blocked',
    perFileBytes: ATTACH_UNKNOWN_MAX_BYTES, status: 'unsupported',
    reason: 'Archives are never executed or sent; reference only.',
    source: PRODUCT_SOURCE,
  },
  binary: {
    kind: 'binary', intake: true, preview: false, delivery: 'blocked',
    perFileBytes: ATTACH_UNKNOWN_MAX_BYTES, status: 'unsupported',
    reason: 'Unknown binary: staged for reference only, never interpreted.',
    source: PRODUCT_SOURCE,
  },
};

/** Classify a staged file by media type + extension into a matrix kind. */
export function classifyKind(mediaType: string, fileName: string): AttachmentKind {
  const mt = mediaType.toLowerCase();
  if (mt.startsWith('image/')) return 'image';
  if (mt.startsWith('audio/')) return 'audio';
  if (mt.startsWith('video/')) return 'video';
  const lower = fileName.toLowerCase();
  if (/\.(zip|tar|gz|tgz|rar|7z|jar|dmg|iso)$/.test(lower)) return 'archive';
  if (/\.(pdf|doc|docx|xls|xlsx|ppt|pptx|odt|ods|odp|rtf)$/.test(lower)) return 'document';
  if (mt.startsWith('text/') || mt === 'application/json' || mt === 'application/xml' ||
    mt === 'application/javascript' || mt === 'application/x-sh' || mt === '') {
    // Prose/data extensions (txt/md/log/csv/…) are plain text; only
    // programming, markup-data, and config extensions count as code.
    return /\.(js|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|cs|php|swift|kt|sql|sh|ps1|css|html|xml|json|ya?ml|toml)$/.test(lower)
      ? 'code'
      : 'text';
  }
  return 'binary';
}

/** Supported image media types for native image parts (schema authority). */
export const NATIVE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export type NativeImageType = (typeof NATIVE_IMAGE_TYPES)[number];

export function isNativeImageType(v: string): v is NativeImageType {
  return (NATIVE_IMAGE_TYPES as readonly string[]).includes(v.toLowerCase());
}
