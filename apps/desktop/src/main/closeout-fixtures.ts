import { documentCrc32 } from './document-text.js';
export function zip(parts: Record<string, string>, sizeOverride?: number): Buffer {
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
export const doc = (content: string) => zip({ '[Content_Types].xml': "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>", 'word/document.xml': content });
