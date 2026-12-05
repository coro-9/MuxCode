import { createHash, randomUUID } from 'node:crypto';

type Read = (kind: 'metadata' | 'bytes') => Promise<{ data: unknown; truncated: boolean }>;
const SOURCE_LIMIT = 40_000;
const ADDITION_LIMIT = 20_000;
function refuse(): never { throw new Error('PLUGIN_COPY_SOURCE_UNVERIFIED'); }

/** Produce one new file in My Drive from a proved, complete snapshot. The
 * source bytes never appear in an approval card, renderer reply or audit. */
export async function driveTextCopyBody(args: Record<string, string | number>, read: Read) {
  const {fileId, sourceName, name, content} = args;
  if (typeof fileId !== 'string' || typeof sourceName !== 'string' || typeof name !== 'string' ||
      typeof content !== 'string' || !content.trim() || /[\\/]/.test(name)) refuse();
  const sameName = (a: string, b: string) => a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase();
  if (sameName(sourceName, name)) refuse();
  const suffix = Buffer.from(content, 'utf8');
  if (suffix.length > ADDITION_LIMIT || suffix.toString('utf8') !== content) refuse();
  async function metadata() {
    const result = await read('metadata');
    const m = result.data as {id?:string;name?:string;mimeType?:string;version?:string;size?:string;sha256Checksum?:string;trashed?:boolean;capabilities?:{canCopy?:boolean;canDownload?:boolean}} | null;
    if (result.truncated || m?.id !== fileId || typeof m.name !== 'string' || !sameName(m.name, String(sourceName)) ||
        typeof m.mimeType !== 'string' || !/^(?:text\/[a-z0-9.+-]+|application\/(?:json|xml|rtf))$/i.test(m.mimeType) ||
        m.trashed !== false || m.capabilities?.canCopy !== true || m.capabilities?.canDownload !== true ||
        typeof m.size !== 'string' || !/^\d{1,6}$/.test(m.size) || Number(m.size) > SOURCE_LIMIT ||
        typeof m.version !== 'string' || !/^\d+$/.test(m.version) ||
        typeof m.sha256Checksum !== 'string' || !/^[a-f0-9]{64}$/.test(m.sha256Checksum)) refuse();
    return {mime:m.mimeType,size:Number(m.size),version:m.version,digest:m.sha256Checksum};
  }
  const first = await metadata();
  const raw = await read('bytes');
  if (raw.truncated || typeof raw.data !== 'string' || raw.data.length !== 4 * Math.ceil(first.size / 3)) refuse();
  const original = Buffer.from(raw.data, 'base64');
  if (original.length !== first.size || original.toString('base64') !== raw.data ||
      createHash('sha256').update(original).digest('hex') !== first.digest) refuse();
  try { new TextDecoder('utf-8', {fatal:true}).decode(original); } catch { refuse(); }
  const current = await metadata();
  if (current.version !== first.version || current.digest !== first.digest || current.mime !== first.mime || current.size !== first.size) refuse();
  const boundary = 'muxcode-' + randomUUID().replace(/-/g, '');
  const separator = original.length && ![10,13].includes(original[original.length - 1]!) ? '\n' : '';
  const meta = JSON.stringify({name,mimeType:first.mime});
  const body = Buffer.concat([
    Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n'),
    Buffer.from('--' + boundary + '\r\nContent-Type: ' + first.mime + '\r\nContent-Transfer-Encoding: binary\r\n\r\n'),
    original, Buffer.from(separator), suffix, Buffer.from('\r\n--' + boundary + '--'),
  ]);
  return {body,contentType:'multipart/related; boundary=' + boundary};
}
