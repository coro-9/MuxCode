// Bounded document text extraction for Drive binary formats.
// OOXML (docx/pptx/xlsx): minimal ZIP reader + XML text — pure Node.
// PDF: pdfjs-dist (Mozilla's maintained engine), loaded lazily and kept
// external to the bundle so pdf.worker.mjs resolves on disk. Every parser
// is fail-closed: malformed, encrypted, oversized or unsupported input
// throws DriveContentError with an honest, sanitized code.

import { inflateRawSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export class DriveContentError extends Error {
  constructor(
    readonly code: 'DRIVE_UNREADABLE_FORMAT' | 'DRIVE_EXTRACT_FAILED' | 'DRIVE_FILE_TOO_LARGE',
    message: string,
  ) {
    super(message);
  }
}

const ZIP_MAX_ENTRIES = 4096;
const ZIP_MAX_UNCOMPRESSED_TOTAL = 32 * 1024 * 1024;
const ZIP_MAX_ENTRY = 16 * 1024 * 1024;
const PDF_MAX_BYTES = 8 * 1024 * 1024;
const PDF_MAX_PAGES = 200;
const TEXT_CAP = 120_000;

// ── Minimal ZIP reader (EOCD → central directory → local headers) ──────────
// A single shared budget is threaded through every entry read of one
// archive, so many small entries cannot exceed the aggregate bound.

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
}

/** Aggregate uncompressed-byte budget for one archive. */
interface ZipBudget {
  used: number;
}

function zipIndex(buf: Buffer): Map<string, ZipEntry> {
  // EOCD signature 0x06054b50 — search the last 64KB.
  const scan = Math.max(0, buf.length - 64 * 1024);
  let eocd = -1;
  for (let i = buf.length - 22; i >= scan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'Not a zip container (no end-of-central-directory).');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (count > ZIP_MAX_ENTRIES) throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Zip directory too large (${count} entries).`);
  const map = new Map<string, ZipEntry>();
  for (let i = 0; i < count && off + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    map.set(name, { name, method, compSize, uncompSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

function zipRead(buf: Buffer, e: ZipEntry, budget: ZipBudget): Buffer {
  const off = e.localOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50)
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Corrupt zip entry ${e.name}.`);
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const raw = buf.slice(start, start + e.compSize);
  if (e.uncompSize > ZIP_MAX_ENTRY)
    throw new DriveContentError('DRIVE_FILE_TOO_LARGE', `Zip entry ${e.name} exceeds the ${ZIP_MAX_ENTRY >> 20}MB bound.`);
  if (budget.used + e.uncompSize > ZIP_MAX_UNCOMPRESSED_TOTAL)
    throw new DriveContentError('DRIVE_FILE_TOO_LARGE', 'Decompressed archive content exceeds the aggregate safety bound.');
  let data: Buffer;
  try {
    if (e.method === 0) {
      // STORED: compressed and uncompressed sizes must agree exactly.
      if (e.compSize !== e.uncompSize || raw.length !== e.compSize)
        throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Corrupt zip entry ${e.name}.`);
      data = raw;
    }
    else if (e.method === 8) data = inflateRawSync(raw, { maxOutputLength: e.uncompSize + 1 });
    else throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Unsupported zip compression method ${e.method} for ${e.name}.`);
  } catch (err) {
    if (err instanceof DriveContentError) throw err;
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Could not inflate zip entry ${e.name}.`);
  }
  if (data.length > e.uncompSize)
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', `Zip entry ${e.name} inflated beyond its declared size.`);
  budget.used += data.length;
  return data;
}

function codePoint(n: number): string {
  return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

function xmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => codePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

const tagInnerText = (xml: string, tag: string): string[] => {
  const out: string[] = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(xmlEntities(m[1]!.replace(/<[^>]+>/g, '')));
  return out;
};

// ── DOCX ── paragraphs + tabs + table cells from word/document.xml ─────────

function extractDocx(buf: Buffer): string {
  const zip = zipIndex(buf);
  const budget: ZipBudget = { used: 0 };
  const doc = zip.get('word/document.xml');
  if (doc === undefined) throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'DOCX has no word/document.xml.');
  const xml = zipRead(buf, doc, budget).toString('utf8');
  return xml
    .replace(/<w:instrText[\s>][\s\S]*?<\/w:instrText>/g, '')   // field codes
    .replace(/<w:tab[^/]*\/>/g, '\t')
    .replace(/<w:br[^/]*\/>|<w:cr[^/]*\/>/g, '\n')
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((l) => xmlEntities(l).replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── PPTX ── one section per slide, run text from <a:t> ────────────────────

function extractPptx(buf: Buffer): string {
  const zip = zipIndex(buf);
  const budget: ZipBudget = { used: 0 };
  const slides = [...zip.keys()]
    .map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ n: Number(m[1]), name: m[0] }))
    .sort((a, b) => a.n - b.n);
  if (slides.length === 0) throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'PPTX has no slide parts.');
  const out: string[] = [];
  for (const s of slides) {
    const xml = zipRead(buf, zip.get(s.name)!, budget).toString('utf8');
    const text = tagInnerText(xml, 'a:t').join(' ').replace(/\s+/g, ' ').trim();
    if (text !== '') out.push(`Slide ${s.n}: ${text}`);
  }
  return out.join('\n\n');
}

// ── XLSX ── shared strings + sheet names + cell rows ──────────────────────

function extractXlsx(buf: Buffer): string {
  const zip = zipIndex(buf);
  const budget: ZipBudget = { used: 0 };
  const shared: string[] = [];
  const ss = zip.get('xl/sharedStrings.xml');
  if (ss !== undefined) {
    const xml = zipRead(buf, ss, budget).toString('utf8');
    for (const si of tagInnerText(xml, 'si')) shared.push(si);
  }
  const sheetFiles = [...zip.keys()]
    .map((n) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ n: Number(m[1]), name: m[0] }))
    .sort((a, b) => a.n - b.n);
  if (sheetFiles.length === 0) throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'XLSX has no worksheet parts.');
  // Sheet display names (workbook.xml sheet order = r:id order ≈ sheetN order).
  const names: string[] = [];
  const wb = zip.get('xl/workbook.xml');
  if (wb !== undefined) {
    const xml = zipRead(buf, wb, budget).toString('utf8');
    const re = /<sheet\b[^>]*\bname="([^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) names.push(xmlEntities(m[1]!));
  }
  const out: string[] = [];
  sheetFiles.forEach((s, idx) => {
    const xml = zipRead(buf, zip.get(s.name)!, budget).toString('utf8');
    const rows: string[] = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm: RegExpExecArray | null;
    while ((rm = rowRe.exec(xml)) !== null) {
      const cells: string[] = [];
      const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rm[1]!)) !== null) {
        const attrs = cm[1] ?? cm[3] ?? '';
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? '';
        const type = /\bt="(\w+)"/.exec(attrs)?.[1] ?? '';
        const inner = cm[2] ?? '';
        const v = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
        let val = '';
        if (type === 's') val = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') val = tagInnerText(inner, 't').join('');
        else val = xmlEntities(v.trim());
        if (val !== '') cells.push(`${ref !== '' ? ref : '?'}=${val}`);
      }
      if (cells.length > 0) rows.push(cells.join(' | '));
    }
    if (rows.length > 0) out.push(`Sheet ${names[idx] ?? s.n}:\n${rows.join('\n')}`);
  });
  return out.join('\n\n');
}

// ── PDF ── pdfjs-dist (maintained engine), lazy-loaded + bounded ──────────
// The module lives in node_modules, NOT inside the bundled index.js: its
// worker loader resolves pdf.worker.mjs relative to the real file on disk.

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
}

interface PdfPage {
  getTextContent(): Promise<{ items: readonly unknown[] }>;
}

interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
}

interface PdfTask {
  promise: Promise<PdfDoc>;
  destroy(): Promise<void>;
}

interface PdfJs {
  getDocument(options: Record<string, unknown>): PdfTask;
}

let pdfJsModule: Promise<PdfJs> | null = null;
let pdfJsDir: string | null = null;

function loadPdfJs(): Promise<PdfJs> {
  if (pdfJsModule === null) {
    pdfJsModule = (async () => {
      // Primary: bare specifier — resolves from the bundle's location inside
      // apps/desktop (dist-dev/main/index.js → apps/desktop/node_modules).
      try {
        pdfJsDir = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
        return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as PdfJs;
      } catch { /* fall through to explicit path resolution */ }
      // Fallbacks: test bundles live outside the repo; resolve from cwd.
      const bases = [
        join(process.cwd(), 'apps', 'desktop', 'noop.js'),
        join(process.cwd(), 'noop.js'),
      ];
      for (const base of bases) {
        try {
          const req = createRequire(base);
          pdfJsDir = dirname(req.resolve('pdfjs-dist/package.json'));
          const file = join(pdfJsDir, 'legacy', 'build', 'pdf.mjs');
          return (await import(pathToFileURL(file).href)) as PdfJs;
        } catch { /* next base */ }
      }
      throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'PDF engine could not be loaded.');
    })();
  }
  return pdfJsModule;
}

function pdfJsResources(): Record<string, unknown> {
  if (pdfJsDir === null) return {};
  // pdf.js Node mode reads cmaps/fonts via fs — plain directory paths, not URLs.
  return {
    cMapUrl: join(pdfJsDir, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(pdfJsDir, 'standard_fonts') + '/',
  };
}

async function extractPdf(buf: Buffer): Promise<{ text: string; truncated: boolean }> {
  if (!buf.slice(0, 8).toString('latin1').startsWith('%PDF'))
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'Not a PDF document.');
  // Encrypted PDFs are refused up front — we never attempt password entry.
  if (buf.includes(Buffer.from('/Encrypt')))
    throw new DriveContentError('DRIVE_UNREADABLE_FORMAT', 'This PDF is encrypted — text extraction is not available.');
  const truncatedInput = buf.length > PDF_MAX_BYTES;
  const data = truncatedInput ? buf.subarray(0, PDF_MAX_BYTES) : buf;
  const pdfjs = await loadPdfJs();
  let task: PdfTask;
  try {
    task = pdfjs.getDocument({
      data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
      ...pdfJsResources(),
    });
  } catch {
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'PDF could not be opened.');
  }
  try {
    const doc = await task.promise;
    const parts: string[] = [];
    let total = 0;
    let truncated = truncatedInput || doc.numPages > PDF_MAX_PAGES;
    const pages = Math.min(doc.numPages, PDF_MAX_PAGES);
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      for (const raw of content.items) {
        const item = raw as PdfTextItem;
        const s = typeof item.str === 'string' ? item.str : '';
        parts.push(s);
        if (item.hasEOL === true) parts.push('\n');
        total += s.length;
        if (total > TEXT_CAP) { truncated = true; break; }
      }
      if (total > TEXT_CAP) break;
    }
    const text = parts
      .join(' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (text === '')
      throw new DriveContentError(
        'DRIVE_UNREADABLE_FORMAT',
        'No extractable text found — this PDF is likely scanned images (OCR is not supported).',
      );
    return { text: text.slice(0, TEXT_CAP), truncated };
  } catch (err) {
    if (err instanceof DriveContentError) throw err;
    const msg = err instanceof Error ? err.message : '';
    if (/password|encrypted/i.test(msg))
      throw new DriveContentError('DRIVE_UNREADABLE_FORMAT', 'This PDF is encrypted — text extraction is not available.');
    throw new DriveContentError('DRIVE_EXTRACT_FAILED', 'PDF text extraction failed (malformed or unsupported structure).');
  } finally {
    await task.destroy().catch(() => {});
  }
}

// ── dispatcher ────────────────────────────────────────────────────────────

const OOXML = 'application/vnd.openxmlformats-officedocument.';

export function driveContentKind(mimeType: string): 'docx' | 'pptx' | 'xlsx' | 'pdf' | null {
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === OOXML + 'wordprocessingml.document') return 'docx';
  if (mimeType === OOXML + 'presentationml.presentation') return 'pptx';
  if (mimeType === OOXML + 'spreadsheetml.sheet') return 'xlsx';
  return null;
}

export async function extractDriveContent(mimeType: string, buf: Buffer): Promise<{ text: string; truncated: boolean }> {
  const kind = driveContentKind(mimeType);
  if (kind === null)
    throw new DriveContentError('DRIVE_UNREADABLE_FORMAT', `No extractor for MIME type ${mimeType}.`);
  if (kind === 'pdf') return extractPdf(buf);
  const text = kind === 'docx' ? extractDocx(buf) : kind === 'pptx' ? extractPptx(buf) : extractXlsx(buf);
  return { text: text.slice(0, TEXT_CAP), truncated: text.length > TEXT_CAP };
}
