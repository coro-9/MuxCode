import { DOMParser } from '@xmldom/xmldom';
import { redactSecrets } from '../muxboost/safety.js';

export interface MailBody {
  text: string;
  state: 'complete' | 'truncated' | 'unavailable';
  reason?: string;
}
type Part = { mimeType?: string; filename?: string; headers?: { name?: string; value?: string }[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] };
const MAX_TEXT = 16000;

/** Inert DOM traversal. No browser, resource loader, URL fetch or HTML render. */
function htmlText(html: string): string {
  const doc = new DOMParser({ onError: () => {} }).parseFromString(`<html><body>${html}</body></html>`, 'text/html');
  const walk = (node: { nodeType: number; nodeValue: string | null; nodeName: string; childNodes: ArrayLike<any> }, depth: number): string => {
    if (depth > 80) return '';
    if (node.nodeType === 3) return node.nodeValue ?? '';
    if (['script', 'style', 'head', 'iframe', 'object', 'embed', 'img', 'svg', 'noscript'].includes(node.nodeName.toLowerCase())) return '';
    return Array.from(node.childNodes ?? []).map(n => walk(n, depth + 1)).join(' ') + (/^(?:p|div|br|li|tr)$/i.test(node.nodeName) ? '\n' : '');
  };
  return walk(doc, 0).replace(/[\t ]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

/** Prefer plain alternatives, decode only textual body parts. Attachments
 * (including text files with filenames) cannot become a body-read request. */
export async function readGmailBody(payload: unknown, readPart: (id: string) => Promise<unknown>): Promise<MailBody> {
  const parts: Part[] = [];
  let visited = 0, bounded = false;
  const visit = (p: Part, depth: number): void => {
    if (!p || typeof p !== 'object') return;
    if (++visited > 80 || depth > 10) { bounded = true; return; }
    const disposition = p.headers?.find(h => h.name?.toLowerCase() === 'content-disposition')?.value ?? '';
    if (p.filename || /^attachment\b/i.test(disposition)) return;
    const type = (p.mimeType ?? '').toLowerCase();
    if (type === 'multipart/alternative') {
      const selected = p.parts?.find(x => x.mimeType === 'text/plain') ?? p.parts?.find(x => x.mimeType === 'text/html') ?? p.parts?.[0];
      if (selected) visit(selected, depth + 1);
    } else if (type === 'text/plain' || type === 'text/html') parts.push(p);
    else if (type.startsWith('multipart/')) for (const child of p.parts ?? []) visit(child, depth + 1);
  };
  visit(payload as Part, 0);
  const texts: string[] = [];
  let used = 0, fetches = 0, missing = false;
  for (const p of parts) {
    if (used >= MAX_TEXT) { bounded = true; break; }
    if ((p.body?.size ?? 0) > 60000) { bounded = true; continue; }
    let encoded = p.body?.data;
    if (!encoded && p.body?.attachmentId) {
      if (++fetches > 3) { bounded = true; continue; }
      const result = await readPart(p.body.attachmentId) as { data?: string };
      encoded = result?.data;
    }
    if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(encoded)) { missing = true; continue; }
    if (encoded.length > 80000) { bounded = true; continue; }
    const charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(p.headers?.find(h => h.name?.toLowerCase() === 'content-type')?.value ?? '')?.[1] ?? 'utf-8';
    let decoded: string;
    try { decoded = new TextDecoder(charset, { fatal: true }).decode(Buffer.from(encoded, 'base64url')); }
    catch { missing = true; continue; }
    let inert: string;
    try { inert = p.mimeType === 'text/html' ? htmlText(decoded) : decoded; }
    catch { missing = true; continue; }
    const text = redactSecrets(inert).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    if (text.length > MAX_TEXT - used) bounded = true;
    texts.push(text.slice(0, MAX_TEXT - used)); used += text.length;
  }
  const text = texts.join('\n').trim();
  return { text, state: text === '' ? 'unavailable' : bounded || missing ? 'truncated' : 'complete', ...(missing || text === '' ? { reason: 'missing-or-undecodable-text-part' } : {}) };
}
