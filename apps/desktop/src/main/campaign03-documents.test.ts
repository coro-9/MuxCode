import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractDocumentText, documentCrc32 } from './document-text.js';
import { AttachmentStore } from './attachments.js';
// Tiny stored ZIP fixtures; no compressor, network, owner data or provider inference.
function zip(parts: Record<string, string>, sizeOverride?: number): Buffer {
    const files: Buffer[] = [], central: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(parts)) {
        const n = Buffer.from(name), b = Buffer.from(text);
        const h = Buffer.alloc(30);
        h.writeUInt32LE(0x04034b50);
        h.writeUInt16LE(20, 4);
        h.writeUInt32LE(documentCrc32(b), 14);
        h.writeUInt32LE(b.length, 18);
        h.writeUInt32LE(sizeOverride ?? b.length, 22);
        h.writeUInt16LE(n.length, 26);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50);
        c.writeUInt16LE(20, 4);
        c.writeUInt16LE(20, 6);
        c.writeUInt32LE(documentCrc32(b), 16);
        c.writeUInt32LE(b.length, 20);
        c.writeUInt32LE(sizeOverride ?? b.length, 24);
        c.writeUInt16LE(n.length, 28);
        c.writeUInt32LE(offset, 42);
        files.push(h, n, b);
        central.push(c, n);
        offset += h.length + n.length + b.length;
    }
    const cd = Buffer.concat(central), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(Object.keys(parts).length, 8);
    end.writeUInt16LE(Object.keys(parts).length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...files, cd, end]);
}
const doc = (content: string) => zip({ '[Content_Types].xml': "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>", 'word/document.xml': content });
test('DOCX preserves literal canary, Arabic and table paragraphs under alternate XML prefix', async () => { const text = await extractDocumentText(doc('<a:document xmlns:a="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><a:body><a:p><a:r><a:t>CANARY_DOC_03 مرحبا</a:t></a:r></a:p><a:tbl><a:tr><a:tc><a:p><a:r><a:t>Table cell</a:t></a:r></a:p></a:tc></a:tr></a:tbl></a:body></a:document>'), 'sample.docx'); assert.match(text, /CANARY_DOC_03 مرحبا/); assert.match(text, /Table cell/); });
test('ZIP traversal, expansion budgets, missing parts, DTD, malformed and empty documents fail closed', async () => {
    for (const bytes of [Buffer.from('bad'), doc('<document/>'), doc('<!DOCTYPE x [<!ENTITY steal SYSTEM "file:///secret">]><document/>'), zip({ '../word/document.xml': 'bad' }), zip({ 'word/document.xml': 'bad' }, 3 * 1024 * 1024), doc('<unclosed>')])
        await assert.rejects(() => extractDocumentText(bytes, 'sample.docx'));
});
test('XLSX lists genuine sheets, inert formulas and separately labelled cached values', async () => { const bytes = zip({ '[Content_Types].xml': "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/></Types>", 'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Arabic عربي" r:id="r1"/><sheet name="Second" r:id="r2"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>', 'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A1" t="inlineStr"><is><t>CANARY_XLSX_03</t></is></c><c r="B1"><f>SUM(1,2)</f><v>3</v></c></worksheet>', 'xl/worksheets/sheet2.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A1"><v>42</v></c></worksheet>' }); const text = await extractDocumentText(bytes, 'table.xlsx'); assert.match(text, /Arabic عربي/); assert.match(text, /Second/); assert.match(text, /Formula =SUM\(1,2\); cached value: 3/); assert.match(text, /CANARY_XLSX_03/); });
test('staged document admission binds extracted provider text to exact immutable bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'c03-doc-'));
    const store = new AttachmentStore();
    store.init(dir);
    try {
        const bytes = doc('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:t>HOST_ADMISSION_03</w:t></w:p></w:document>'), d = store.stageBytes('safe.docx', bytes, 'synthetic-conv');
        assert.equal(d.delivery, 'text-inline');
        assert.equal(d.status, 'ready');
        const admission = { transport: 'authorized-text', content: await store.modelText(d.id) };
        assert.match(admission.content, /HOST_ADMISSION_03/);
        writeFileSync(join(dir, d.id + '.bin'), Buffer.alloc(bytes.length));
        await assert.rejects(() => store.modelText(d.id), /ATTACH_CHANGED/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
test('text preview and send detect same-size tampering; preview length cannot bypass cap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'c03-text-')), store = new AttachmentStore();
    store.init(dir);
    try {
        const d = store.stageText('c', 'a'.repeat(100000), 'sample.txt');
        assert.equal(store.previewText(d.id, 0, 1000000).text.length, 65536);
        writeFileSync(join(dir, d.id + '.txt'), 'b'.repeat(100000));
        assert.throws(() => store.readText(d.id), /ATTACH_CHANGED/);
        assert.throws(() => store.previewText(d.id), /ATTACH_CHANGED/);
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
test('ZIP CRC uses standard known vector and rejects content with corrupted checksum', async () => { assert.equal(documentCrc32(Buffer.from('123456789')), 0xcbf43926); const bytes = doc('<document/>'); bytes[14] ^= 1; const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); bytes[central + 16] ^= 1; await assert.rejects(() => extractDocumentText(bytes, 'sample.docx')); });
