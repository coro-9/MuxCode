import { gunzipSync, inflateRawSync } from 'node:zlib';
import { ProviderFault } from './core.js';

export interface ArchiveFile { readonly path: string; readonly bytes: Buffer }
const MAX_BYTES = 1024 * 1024 * 1024;
const invalid = (): never => { throw new ProviderFault('invalid-input', 'The runtime archive layout is unsafe or unsupported.'); };
export function archivePath(name: string): string {
  if (!name || name.includes('\\') || name.includes(':') || /[\x00-\x1f]/.test(name) || name.startsWith('/')) invalid();
  const path = name.replace(/^\.\//, '').replace(/\/$/, '');
  if (!path || path.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) invalid();
  return path;
}
/** Narrow distribution decoder. Rejects links, extensions, encryption and zip64. */
export function decodeRuntimeArchive(input: Buffer, format: 'zip' | 'tar.gz' | 'exe', entrypoint?: string): ArchiveFile[] {
  if (format === 'exe') {
    // Single-file official executable distribution (Kimi Code, Grok Build).
    // The file inventory in the manifest carries the exact bytes hash.
    if (typeof entrypoint !== 'string' || input.length > MAX_BYTES)
      return invalid();
    return [{ path: archivePath(entrypoint), bytes: input }];
  }
  const files: ArchiveFile[] = [], seen = new Set<string>();
  let total = 0;
  const add = (name: string, bytes: Buffer, directory: boolean): void => {
    const path = archivePath(name), key = path.toLowerCase();
    if (seen.has(key) || seen.size >= 10000) invalid();
    seen.add(key);
    total += bytes.length;
    if (total > MAX_BYTES) invalid();
    if (!directory) files.push({path, bytes});
  };
  if (format === 'tar.gz') {
    const data = gunzipSync(input, {maxOutputLength: MAX_BYTES});
    for (let offset = 0; offset + 512 <= data.length;) {
      const h = data.subarray(offset, offset + 512);
      if (h.every(b => b === 0)) break;
      const str = (start: number, end: number): string => h.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
      const sizeText = str(124,136).trim();
      if (!/^[0-7]+$/.test(sizeText)) invalid();
      const size = parseInt(sizeText, 8), type = h[156];
      const checksum = parseInt(str(148,156).trim(),8);
      const sum = h.reduce((v,b,i) => v + (i>=148 && i<156 ? 32 : b),0);
      if (checksum !== sum || ![0,48,53,120].includes(type) || size > MAX_BYTES || offset+512+size>data.length) invalid();
      if (type === 120) {
        // Official package uses per-entry fractional mtimes. Reject path/link/size overrides.
        const pax=data.subarray(offset+512,offset+512+size).toString('utf8');
        if (!/^(?:\d+ (?:mtime|atime|ctime)=-?\d+(?:\.\d+)?\n)+$/.test(pax)) invalid();
        for(const line of pax.match(/[^\n]*\n/g) ?? []) if(Number(line.split(' ')[0])!==Buffer.byteLength(line)) invalid();
        offset += 512 + Math.ceil(size/512)*512;
        continue;
      }
      const prefix = str(345,500), name = (prefix ? prefix+'/' : '') + str(0,100);
      if (!(type === 53 && (name === './' || name === '.')))
        add(name, data.subarray(offset+512,offset+512+size),type===53);
      offset += 512 + Math.ceil(size/512)*512;
    }
  } else {
    let end = input.length - 22;
    while (end >= Math.max(0,input.length-65557) && input.readUInt32LE(end)!==0x06054b50) end--;
    if (end < Math.max(0,input.length-65557)) invalid();
    const count=input.readUInt16LE(end+10), central=input.readUInt32LE(end+16);
    if (count>10000 || input.readUInt16LE(end+4)!==0 || input.readUInt16LE(end+6)!==0 || input.readUInt16LE(end+8)!==count || end+22+input.readUInt16LE(end+20)!==input.length) invalid();
    let cursor=central;
    for(let i=0;i<count;i++) {
      if(cursor+46>input.length || input.readUInt32LE(cursor)!==0x02014b50) invalid();
      const flags=input.readUInt16LE(cursor+8), method=input.readUInt16LE(cursor+10), compressed=input.readUInt32LE(cursor+20), size=input.readUInt32LE(cursor+24), names=input.readUInt16LE(cursor+28), extra=input.readUInt16LE(cursor+30), comment=input.readUInt16LE(cursor+32), attrs=input.readUInt32LE(cursor+38), local=input.readUInt32LE(cursor+42);
      if(flags&1 || ![0,8].includes(method) || size>MAX_BYTES-total || local+30>central || ((attrs>>>16)&0xf000)===0xa000 || (attrs&0x400)!==0) invalid();
      const name=input.subarray(cursor+46,cursor+46+names).toString('utf8');
      if(input.readUInt32LE(local)!==0x04034b50 || input.readUInt16LE(local+8)!==method) invalid();
      const localNames=input.readUInt16LE(local+26), localExtra=input.readUInt16LE(local+28), start=local+30+localNames+localExtra;
      if(input.subarray(local+30,local+30+localNames).toString('utf8')!==name || start+compressed>central) invalid();
      const raw=input.subarray(start,start+compressed), bytes=method===0?raw:inflateRawSync(raw,{maxOutputLength:Math.max(1,size)});
      if(bytes.length!==size) invalid();
      add(name,bytes,name.endsWith('/'));
      cursor+=46+names+extra+comment;
    }
    if(cursor!==end) invalid();
  }
  if(!files.length) invalid();
  for(const f of files) for(const other of files) if(other.path.toLowerCase().startsWith(f.path.toLowerCase()+'/')) invalid();
  return files;
}
