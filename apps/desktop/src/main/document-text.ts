// Bounded OOXML text extraction. Never resolves links, writes files, or executes formulas.
import { fromBuffer } from 'yauzl';
import { DOMParser } from '@xmldom/xmldom';
const INPUT = 5 * 1024 * 1024, EXPANDED = 8 * 1024 * 1024, XML = 2 * 1024 * 1024, TEXT = 128000;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    let value = n;
    for (let k = 0; k < 8; k++)
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
});
export function documentCrc32(bytes: Uint8Array): number {
    let value = 0xffffffff;
    for (const byte of bytes)
        value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
}
export const documentTextSupported = (name: string) => /\.(docx|xlsx)$/i.test(name);
export async function extractDocumentText(bytes: Uint8Array, name: string): Promise<string> {
    if (!documentTextSupported(name) || bytes.length > INPUT || bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)
        throw Error('DOCUMENT_TYPE_OR_LIMIT');
    const parts = await new Promise<Map<string, Buffer>>((resolve, reject) => {
        fromBuffer(Buffer.from(bytes), { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
            if (error || !zip) {
                reject(Error('DOCUMENT_ZIP'));
                return;
            }
            let count = 0, total = 0, finished = false;
            const parts = new Map<string, Buffer>(), seen = new Set<string>();
            const fail = () => {
                if (finished)
                    return;
                finished = true;
                zip.close();
                reject(Error('DOCUMENT_ZIP_BUDGET_OR_PATH'));
            };
            zip.on('error', fail);
            zip.on('end', () => {
                if (!finished) {
                    finished = true;
                    zip.close();
                    resolve(parts);
                }
            });
            zip.on('entry', entry => {
                const path: string = entry.fileName;
                if (++count > 512 || seen.has(path.toLowerCase()) || path.includes('\\') || path.includes(':') || path.startsWith('/') || path.split('/').some(s => s === '..' || s === '.') || entry.generalPurposeBitFlag & 1 || entry.uncompressedSize > XML || entry.uncompressedSize > Math.max(1, entry.compressedSize) * 100) {
                    fail();
                    return;
                }
                seen.add(path.toLowerCase());
                total += entry.uncompressedSize;
                if (total > EXPANDED) {
                    fail();
                    return;
                }
                const wanted = path === '[Content_Types].xml' || path === 'word/document.xml' || /^xl\/(?:workbook.xml|_rels\/workbook.xml.rels|sharedStrings.xml|worksheets\/sheet[0-9]+.xml)$/.test(path);
                if (!wanted) {
                    zip.readEntry();
                    return;
                }
                zip.openReadStream(entry, (error, stream) => {
                    if (error || !stream) {
                        fail();
                        return;
                    }
                    let size = 0;
                    const chunks: Buffer[] = [];
                    stream.on('data', (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > XML || size > entry.uncompressedSize) {
                            stream.destroy();
                            fail();
                            return;
                        }
                        chunks.push(chunk);
                    });
                    stream.on('error', fail);
                    stream.on('end', () => {
                        if (finished)
                            return;
                        if (size !== entry.uncompressedSize) {
                            fail();
                            return;
                        }
                        const content = Buffer.concat(chunks);
                        if (documentCrc32(content) !== entry.crc32) {
                            fail();
                            return;
                        }
                        parts.set(path, content);
                        zip.readEntry();
                    });
                });
            });
            zip.readEntry();
        });
    });
    if (!parts.has('[Content_Types].xml'))
        throw Error('DOCUMENT_CONTAINER');
    const xml = (path: string) => {
        const bytes = parts.get(path);
        if (!bytes)
            throw Error('DOCUMENT_PART_MISSING');
        const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (/<!DOCTYPE|<!ENTITY/i.test(source))
            throw Error('DOCUMENT_XML_ENTITY');
        let bad = false;
        const doc = new DOMParser({ onError: () => { bad = true; } }).parseFromString(source, 'application/xml');
        if (bad || !doc.documentElement)
            throw Error('DOCUMENT_XML');
        return doc;
    };
    const elements = (node: {
        getElementsByTagName: (tag: string) => ArrayLike<{
            localName: string | null;
            namespaceURI: string | null;
            textContent: string | null;
            getAttribute: (name: string) => string | null;
            getElementsByTagName: any;
        }>;
    }, local: string) => Array.from(node.getElementsByTagName('*')).filter(e => e.localName === local && e.namespaceURI === (node as any).documentElement?.namespaceURI || e.localName === local && e.namespaceURI === (node as any).namespaceURI);
    const content = xml('[Content_Types].xml');
    if (content.documentElement?.localName !== 'Types' || content.documentElement?.namespaceURI !== 'http://schemas.openxmlformats.org/package/2006/content-types')
        throw Error('DOCUMENT_CONTENT_TYPE');
    const isWord = /\.docx$/i.test(name), part = isWord ? '/word/document.xml' : '/xl/workbook.xml', contentType = isWord ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
    if (!elements(content, 'Override').some(e => e.getAttribute('PartName') === part && e.getAttribute('ContentType') === contentType))
        throw Error('DOCUMENT_CONTENT_TYPE');
    const checkRoot = (doc: ReturnType<typeof xml>, local: string, namespace: string) => {
        if (doc.documentElement?.localName !== local || doc.documentElement?.namespaceURI !== namespace)
            throw Error('DOCUMENT_XML_NAMESPACE');
        return doc;
    };
    const list = (doc: ReturnType<typeof xml>, tag: string) => elements(doc, tag.includes(':') ? tag.split(':')[1] : tag);
    let contentFound = false;
    let text = '';
    const add = (line: string) => {
        text += line + '\n';
        if (text.length > TEXT)
            throw Error('DOCUMENT_TEXT_LIMIT');
    };
    if (/\.docx$/i.test(name)) {
        const doc = checkRoot(xml('word/document.xml'), 'document', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main');
        add('DOCX extracted paragraphs / simple table cells. Embedded objects, macros, images and links are not read or executed.');
        for (const p of list(doc, 'w:p')) {
            const words = elements(p, 't').map(t => t.textContent ?? '').join('');
            if (words.trim())
                contentFound = true;
            add(words);
        }
    }
    else {
        const book = checkRoot(xml('xl/workbook.xml'), 'workbook', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'), rels = checkRoot(xml('xl/_rels/workbook.xml.rels'), 'Relationships', 'http://schemas.openxmlformats.org/package/2006/relationships');
        const links = new Map(list(rels, 'Relationship').filter(e => e.getAttribute('TargetMode') !== 'External').map(e => [e.getAttribute('Id'), e.getAttribute('Target') ?? '']));
        const shared = parts.has('xl/sharedStrings.xml') ? list(xml('xl/sharedStrings.xml'), 'si').map(e => elements(e, 't').map(t => t.textContent ?? '').join('')) : [];
        const sheets = list(book, 'sheet');
        if (sheets.length > 8 || shared.length > 10000)
            throw Error('DOCUMENT_SHEET_LIMIT');
        add('XLSX extracted cells. Formulas are inert text; cached values may be stale. Charts, pivots, macros and external links are not read or executed.');
        let cells = 0;
        for (const sheet of sheets) {
            const target = links.get(sheet.getAttribute('r:id'));
            if (!target || !/^worksheets\/sheet[0-9]+.xml$/.test(target))
                throw Error('DOCUMENT_SHEET_PATH');
            add('Sheet: ' + (sheet.getAttribute('name') ?? ''));
            const doc = checkRoot(xml('xl/' + target), 'worksheet', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');
            for (const cell of list(doc, 'c')) {
                if (++cells > 2000)
                    throw Error('DOCUMENT_CELL_LIMIT');
                const ref = cell.getAttribute('r') ?? '?';
                const formula = elements(cell, 'f')[0]?.textContent;
                const v = elements(cell, 'v')[0]?.textContent ?? '';
                let value = v;
                if (cell.getAttribute('t') === 's') {
                    const n = Number(v);
                    if (!Number.isInteger(n) || n < 0 || n >= shared.length)
                        throw Error('DOCUMENT_SHARED_STRING');
                    value = shared[n];
                }
                else if (cell.getAttribute('t') === 'inlineStr')
                    value = elements(cell, 't').map(e => e.textContent ?? '').join('');
                if (value.trim() || formula)
                    contentFound = true;
                add(ref + ': ' + (formula ? 'Formula =' + formula + '; cached value: ' + value : value));
            }
        }
    }
    if (!contentFound)
        throw Error('DOCUMENT_NO_EXTRACTABLE_TEXT');
    if (Buffer.byteLength(text, 'utf8') > 256 * 1024)
        throw Error('DOCUMENT_TEXT_LIMIT');
    return text;
}
