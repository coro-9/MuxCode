// Offline extraction tests — real container/stream bytes built in-test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { driveContentKind, extractDriveContent, DriveContentError } from './drive-content.js';

// Minimal ZIP writer — STORED by default; deflate:true uses real deflate.
function makeZip(files: Record<string, string | Buffer>, deflate = false): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const payload = deflate ? deflateRawSync(data) : data;
    const method = deflate ? 8 : 0;
    const offset = chunks.reduce((n, c) => n + c.length, 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);   // comp size
    local.writeUInt32LE(data.length, 22);      // uncomp size
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, payload);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(0, 8);            // flags
    cd.writeUInt16LE(method, 10);      // compression method
    cd.writeUInt32LE(0, 16);                   // crc (unused by reader)
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
  }
  const cdStart = chunks.reduce((n, c) => n + c.length, 0);
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  return Buffer.concat([...chunks, cdBuf, eocd]);
}

const DOCX = makeZip({
  'word/document.xml':
    '<?xml version="1.0"?><w:document><w:body>' +
    '<w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Second para</w:t></w:r><w:r><w:tab/><w:t>tabbed</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '<w:p><w:r><w:instrText> TOC </w:instrText><w:t>After field</w:t></w:r></w:p>' +
    '</w:body></w:document>',
});

const PPTX = makeZip({
  'ppt/slides/slide2.xml': '<p:sld><a:t>Second</a:t><a:t>slide</a:t></p:sld>',
  'ppt/slides/slide1.xml': '<p:sld><a:t>Title one</a:t><a:t>bullet &amp; more</a:t></p:sld>',
});

const XLSX = makeZip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Grades"/><sheet name="Totals"/></sheets></workbook>',
  'xl/sharedStrings.xml': '<sst><si><t>Alice</t></si><si><t>Bob</t></si></sst>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>95</v></c></row><row><c r="A2" t="s"><v>1</v></c><c r="B2"><v>88</v></c></row></sheetData></worksheet>',
});

// Structurally valid PDF: catalog → pages → page → compressed content
// stream + real xref table — the shape pdfjs expects from a real export.
function makePdf(pages: string[], { encrypt = false }: { encrypt?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  const offs: number[] = [];
  const size = () => parts.reduce((n, c) => n + c.length, 0);
  const add = (s: string | Buffer) => parts.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'latin1'));
  const obj = (n: number, s: string | Buffer) => { offs[n] = size(); add(`${n} 0 obj\n`); add(s); add('\nendobj\n'); };
  const stream = (n: number, data: Buffer) => { offs[n] = size(); add(`${n} 0 obj\n<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`); add(data); add('\nendstream\nendobj\n'); };
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  const fontObj = 3 + pages.length * 2;
  pages.forEach((ops, i) => {
    const pageN = 3 + i * 2;
    obj(pageN, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageN + 1} 0 R /Resources << /Font << /F1 ${fontObj} 0 R >> >> >>`);
    stream(pageN + 1, deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td ${ops} ET`, 'latin1')));
  });
  obj(fontObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const xref = size();
  const count = fontObj + 1;
  add(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) add(`${String(offs[i]).padStart(10, '0')} 00000 n \n`);
  add(`trailer\n<< /Size ${count} /Root 1 0 R ${encrypt ? '/Encrypt 99 0 R' : ''}>>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

test('docx extracts paragraphs, tabs, table cells and skips field codes', async () => {
  const { text, truncated } = await extractDriveContent('application/vnd.openxmlformats-officedocument.wordprocessingml.document', DOCX);
  assert.equal(truncated, false);
  assert.ok(text.includes('Hello & welcome'));
  assert.ok(text.includes('Second para'));
  assert.ok(text.includes('tabbed'));
  assert.ok(text.includes('A1') && text.includes('B1'));
  assert.ok(!text.includes('TOC'), 'field instructions are not content');
  assert.ok(text.includes('After field'));
});

test('docx tolerates malformed/out-of-range XML entities without throwing', async () => {
  const z = makeZip({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>ok &#x110000; bad &#xZZ; &#99999999; done</w:t></w:r></w:p></w:body></w:document>',
  });
  const { text } = await extractDriveContent('application/vnd.openxmlformats-officedocument.wordprocessingml.document', z);
  assert.ok(text.includes('ok') && text.includes('done'));
});

test('pptx emits per-slide text in numeric order', async () => {
  const { text } = await extractDriveContent('application/vnd.openxmlformats-officedocument.presentationml.presentation', PPTX);
  assert.ok(text.indexOf('Slide 1:') < text.indexOf('Slide 2:'));
  assert.ok(text.includes('Title one') && text.includes('bullet & more') && text.includes('Second slide'));
});

test('pptx aggregate decompression bound: many small slides cannot exceed the shared budget', async () => {
  // 7 slides x ~4.9MB each — each entry under the 16MB per-entry cap,
  // but ~34MB total exceeds the 32MB aggregate budget. Deflates tiny.
  const slideBody = `<a:t>${'x'.repeat(4)}</a:t>`.repeat(350_000);
  const files: Record<string, string> = {};
  for (let i = 1; i <= 7; i++) files[`ppt/slides/slide${i}.xml`] = `<p:sld>${slideBody}</p:sld>`;
  await assert.rejects(
    extractDriveContent('application/vnd.openxmlformats-officedocument.presentationml.presentation', makeZip(files, true)),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_FILE_TOO_LARGE',
  );
});

test('xlsx resolves shared strings and numeric cells per sheet', async () => {
  const { text } = await extractDriveContent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', XLSX);
  assert.ok(text.includes('Sheet Grades:'));
  assert.ok(text.includes('A1=Alice') && text.includes('B1=95') && text.includes('A2=Bob') && text.includes('B2=88'));
});

test('xlsx aggregate bound applies across shared strings + sheets together', async () => {
  // sharedStrings ~10MB + three ~8MB sheets — every entry under the
  // 16MB per-entry cap, ~34MB combined trips the aggregate budget.
  const sheetXml = `<worksheet><sheetData><row><c r="A1"><v>${'z'.repeat(8_000_000)}</v></c></row></sheetData></worksheet>`;
  const files: Record<string, string> = {
    'xl/sharedStrings.xml': `<sst>${'<si><t>y</t></si>'.repeat(600_000)}</sst>`,
    'xl/worksheets/sheet1.xml': sheetXml,
    'xl/worksheets/sheet2.xml': sheetXml,
    'xl/worksheets/sheet3.xml': sheetXml,
  };
  await assert.rejects(
    extractDriveContent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', makeZip(files, true)),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_FILE_TOO_LARGE',
  );
});

test('pdf: real text PDF — Tj, TJ arrays, octal escapes — via pdfjs', async () => {
  const { text, truncated } = await extractDriveContent('application/pdf', makePdf([
    '(Hello Real World) Tj [(Arr) 30(ay)] TJ',
    '(Second page text) Tj',
  ]));
  assert.equal(truncated, false);
  assert.ok(text.includes('Hello Real World'), text.slice(0, 120));
  assert.ok(text.includes('Second page'));
});

test('pdf page-count bound marks truncation honestly', async () => {
  const pages = Array.from({ length: 210 }, (_, i) => `(page ${i + 1} body) Tj`);
  const { truncated } = await extractDriveContent('application/pdf', makePdf(pages));
  assert.equal(truncated, true);
});

test('pdf text output cap marks truncation honestly', async () => {
  // 90 pages x 40 advancing lines ≈ 150KB of real text — trips TEXT_CAP
  // before the page bound. (pdfjs merges same-position runs; lines must advance.)
  const page = `BT /F1 10 Tf 72 720 Td ${Array.from({ length: 40 }, (_, i) => `(doc line ${i} ${'w'.repeat(30)}) Tj T*`).join('')} ET`;
  const { text, truncated } = await extractDriveContent('application/pdf', makePdf(Array.from({ length: 90 }, () => page)));
  assert.equal(truncated, true);
  assert.ok(text.length <= 120_000);
});

test('encrypted, malformed and textless pdf fail honestly; corrupt containers too', async () => {
  await assert.rejects(
    extractDriveContent('application/pdf', makePdf(['(x) Tj'], { encrypt: true })),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_UNREADABLE_FORMAT',
  );
  await assert.rejects(
    extractDriveContent('application/pdf', Buffer.from('not a pdf')),
    (e: unknown) => e instanceof DriveContentError,
  );
  // Valid PDF structure, but the page draws nothing — no extractable text.
  await assert.rejects(
    extractDriveContent('application/pdf', makePdf([''])),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_UNREADABLE_FORMAT',
  );
  await assert.rejects(
    extractDriveContent('application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('garbage')),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_EXTRACT_FAILED',
  );
  await assert.rejects(
    extractDriveContent('application/x-msdownload', Buffer.from('MZ')),
    (e: unknown) => e instanceof DriveContentError && e.code === 'DRIVE_UNREADABLE_FORMAT',
  );
});

test('driveContentKind maps only genuinely-supported MIMEs', async () => {
  assert.equal(driveContentKind('application/pdf'), 'pdf');
  assert.equal(driveContentKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'docx');
  assert.equal(driveContentKind('application/vnd.openxmlformats-officedocument.presentationml.presentation'), 'pptx');
  assert.equal(driveContentKind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'xlsx');
  assert.equal(driveContentKind('application/msword'), null, 'legacy .doc is not OOXML — honest unsupported');
  assert.equal(driveContentKind('image/png'), null);
  assert.equal(driveContentKind('text/plain'), null, 'text goes through the download path, not the parser');
});
