import { isAllowedWebUrl } from '@muse-code-desktop/shared-contracts/safety';

/** Display-only projections. Never interpret message text as host evidence. */
export const RICH_TEXT_LIMIT = 200_000;
export const HIGHLIGHT_LIMIT = 30_000;
export interface CodeProjection {
  readonly id: string;
  readonly provenance: 'model-text';
  readonly language: string;
  readonly source: string;
  readonly complete: boolean;
}
export function projectCode(messageId: string, raw: string, offset: number, fallback: string, language: string): CodeProjection {
  const opening = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?\n/.exec(raw);
  if (!opening) return { id: `${messageId}:code:${offset}`, provenance: 'model-text', language, source: fallback.replace(/\n$/, ''), complete: true };
  const marker = opening[1][0];
  const close = new RegExp(`^ {0,3}${marker}{${opening[1].length},}[ \\t]*\\r?$`, 'm');
  const body = raw.slice(opening[0].length);
  const end = close.exec(body);
  return { id: `${messageId}:code:${offset}`, provenance: 'model-text', language: opening[2].trim().split(/\s/)[0] || 'text', source: end ? body.slice(0, end.index) : body, complete: !!end };
}
export function safeRichUrl(value: string | undefined): string | null {
  if (!value || !isAllowedWebUrl(value)) return null;
  try { return new URL(value).href; } catch { return null; }
}
export function boundedRichText(text: string): string {
  return text.length > RICH_TEXT_LIMIT ? text.slice(0, RICH_TEXT_LIMIT) + '\n\n…[truncated]' : text;
}
