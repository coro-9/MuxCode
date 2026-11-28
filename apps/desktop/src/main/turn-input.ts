// Turn input builder (§12): assembles SDK TurnInputPart arrays from the
// draft plus staged attachments. Main-side only (imports the SDK type and
// the domain matrix). The renderer never sends bytes — it passes staged
// attachment IDs and main resolves them through the AttachmentStore.
// No Electron import: unit-tested on plain Node.

import type { SendUserTurnOptions } from '@muse-code/sdk';

/** SDK turn input parts (authority: SendUserTurnOptions['input']). */
export type TurnParts = SendUserTurnOptions<unknown>['input'];
import {
  ATTACH_TURN_MAX_BYTES,
  ATTACH_TURN_MAX_FILES,
  CAPABILITY_MATRIX,
  isNativeImageType,
} from '@muse-code-desktop/domain/capability-matrix';
import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';

/** Staged text/code attachment content resolved by main before a send. */
export interface TextAttachmentContent {
  readonly displayName: string;
  readonly text: string;
}

/** Staged image attachment content resolved by main before a send. */
export interface ImageAttachmentContent {
  readonly displayName: string;
  readonly mediaType: string;
  readonly base64Data: string;
  readonly width?: number;
  readonly height?: number;
}

/** Estimated wire length of n raw bytes once base64-encoded. */
export function base64Length(byteCount: number): number {
  return 4 * Math.ceil(byteCount / 3);
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

/** Strict base64: shape, padding, and non-empty decoded payload. */
export function assertBase64Payload(base64Data: string, displayName: string): number {
  if (typeof base64Data !== 'string' || base64Data.length === 0 ||
    base64Data.length % 4 !== 0 || !BASE64_PATTERN.test(base64Data)) {
    throw new Error(`TURN_INPUT_IMAGE: "${displayName}" is not valid base64`);
  }
  const decoded = Buffer.from(base64Data, 'base64').length;
  if (decoded === 0) {
    throw new Error(`TURN_INPUT_IMAGE: "${displayName}" decodes to zero bytes`);
  }
  return decoded;
}

function assertDims(width: number | undefined, height: number | undefined, displayName: string): void {
  if ((width === undefined) !== (height === undefined)) {
    throw new Error(`TURN_INPUT_IMAGE: "${displayName}" needs width and height together or neither`);
  }
  if (width !== undefined && height !== undefined) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error(`TURN_INPUT_IMAGE: "${displayName}" has invalid dimensions`);
    }
  }
}

export interface BuiltTurnInput {
  readonly displayText: string;
  readonly input: TurnParts;
}

/**
 * Build the SDK turn input. Draft first, then one text part per
 * text/code attachment (`[Attachment: name]` header + exact staged text),
 * then one image part per image attachment. Throws TURN_INPUT_* naming
 * the offending attachment; never coerces or drops content silently.
 */
export function buildTurnInput(
  draftText: string,
  texts: readonly TextAttachmentContent[],
  images: readonly ImageAttachmentContent[],
): BuiltTurnInput {
  const draft = typeof draftText === 'string' ? draftText : '';
  const input: TurnParts = [];
  if (draft !== '') {
    input.push({ type: 'text', text: draft });
  }
  const summary: string[] = [];
  for (const t of texts) {
    if (typeof t.text !== 'string' || typeof t.displayName !== 'string') {
      throw new Error('TURN_INPUT_TEXT: staged text attachment is malformed');
    }
    input.push({ type: 'text', text: `[Attachment: ${t.displayName}]\n${t.text}` });
    summary.push(`[Attachment: ${t.displayName}]`);
  }
  for (const img of images) {
    if (typeof img.displayName !== 'string') {
      throw new Error('TURN_INPUT_IMAGE: staged image attachment is malformed');
    }
    const mediaType = img.mediaType.toLowerCase();
    if (!isNativeImageType(mediaType)) {
      throw new Error(
        `TURN_INPUT_IMAGE: "${img.displayName}" uses ${img.mediaType}, which the model cannot receive natively`,
      );
    }
    assertBase64Payload(img.base64Data, img.displayName);
    assertDims(img.width, img.height, img.displayName);
    input.push({
      type: 'image',
      mediaType,
      base64Data: img.base64Data,
      ...(img.width !== undefined && img.height !== undefined
        ? { width: img.width, height: img.height }
        : {}),
    });
    const dims = img.width !== undefined && img.height !== undefined
      ? `, ${img.width}×${img.height}`
      : '';
    summary.push(`[Attachment: ${img.displayName} (${mediaType}${dims})]`);
  }
  if(Buffer.byteLength(input.filter(p=>p.type==='text').map(p=>(p as {text:string}).text).join('\n'),'utf8')>256*1024)throw Error('TURN_INPUT_TEXT_LIMIT: extracted content exceeds 256 KiB.');
  if (input.length === 0) {
    throw new Error('TURN_INPUT_EMPTY: a turn needs prompt text or at least one attachment');
  }
  const displayText = [draft, ...summary].filter((s) => s !== '').join('\n');
  return { displayText, input };
}

export interface TurnBudget {
  readonly files: number;
  readonly bytes: number;
  /** Human reason when over budget, null when the selection fits. */
  readonly over: string | null;
}

/**
 * Pre-send budget over staged descriptors: at most ATTACH_TURN_MAX_FILES
 * files and ATTACH_TURN_MAX_BYTES total, with image bytes counted at
 * their base64 wire size. Pure over descriptors: no bytes are loaded.
 */
export function checkTurnBudget(descriptors: readonly AttachmentDescriptor[]): TurnBudget {
  const files = descriptors.length;
  if (files > ATTACH_TURN_MAX_FILES) {
    return {
      files,
      bytes: 0,
      over: `${files} attachments exceed the per-turn limit of ${ATTACH_TURN_MAX_FILES}`,
    };
  }
  let bytes = 0;
  for (const d of descriptors) {
    bytes += d.kind === 'image' ? base64Length(d.byteCount) : d.byteCount;
  }
  if (bytes > ATTACH_TURN_MAX_BYTES) {
    return {
      files,
      bytes,
      over: `attachments total ~${bytes} bytes on the wire; the per-turn limit is ${ATTACH_TURN_MAX_BYTES}`,
    };
  }
  return { files, bytes, over: null };
}
