import type { PluginStore } from '../plugins/store.js';
import { PersonalCapabilityError, type PersonalMailHints, type PersonalMailMessage, type PersonalMailReader, type PersonalMailResult } from './capabilities.js';
import { readGmailBody } from './mail-body.js';

type Binding = Awaited<ReturnType<PluginStore['bindMailRead']>>;
const str = (v: unknown, max = 512): string => typeof v === 'string' ? v.slice(0, max) : '';
function header(headers: unknown, name: string): string {
  if (!Array.isArray(headers)) return '';
  return str(headers.find(h => h?.name?.toLowerCase() === name.toLowerCase())?.value);
}
function queryFor(query: string, hints?: PersonalMailHints): string {
  // Structured compatibility only; never strip NL, invent a date or clip q.
  const q = [hints?.from && !/\bfrom:/i.test(query) ? `from:${hints.from}` : '',
    hints?.newerThan && !/\b(?:newer_than|older_than|after|before):/i.test(query) ? `newer_than:${hints.newerThan}` : '',
    hints?.unread && !/\bis:/i.test(query) ? 'is:unread' : '', query].filter(Boolean).join(' ').trim();
  if (!q || q.length > 2048 || /[\x00-\x1f]/.test(q)) throw new PersonalCapabilityError('MAIL_QUERY_INVALID', 'A complete bounded mail query is required.');
  return q;
}
async function page(bound: Binding, q: string, token?: string) {
  const result = await bound.read('messages_list', { q, maxResults: 25, ...(token ? { pageToken: token } : {}) });
  const data = result.data as { messages?: { id?: unknown }[]; nextPageToken?: unknown };
  if (!data || typeof data !== 'object' || (data.messages !== undefined && !Array.isArray(data.messages))) throw new Error('MAIL_RESPONSE_INVALID');
  return { ids: [...new Set((data.messages ?? []).map(m => str(m.id, 128)).filter(Boolean))], next: str(data.nextPageToken), truncated: result.truncated };
}
export async function readGmailMessage(bound: Binding, id: string, readBody: boolean): Promise<PersonalMailMessage> {
  const res = await bound.read(readBody ? 'message_body_read' : 'message_read', { id });
  const msg = res.data as { id?: string; snippet?: string; labelIds?: string[]; payload?: { headers?: unknown } };
  if (!msg || typeof msg !== 'object' || !msg.payload || msg.id && msg.id !== id) throw new Error('MAIL_RESPONSE_INVALID');
  const body = readBody ? await readGmailBody(msg.payload, async attachmentId => (await bound.read('message_body_part', { id, attachmentId })).data) : undefined;
  return { id, subject: header(msg.payload.headers, 'Subject'), from: header(msg.payload.headers, 'From'), date: header(msg.payload.headers, 'Date'), snippet: str(msg.snippet, 300), isRead: Array.isArray(msg.labelIds) ? !msg.labelIds.includes('UNREAD') : undefined, ...(body ? { body } : {}) };
}
async function gmail(bound: Binding, q: string, hints: PersonalMailHints | undefined, limit: number, check: () => Promise<void>) {
  if (hints?.countOnly) {
    const ids = new Set<string>(), tokens = new Set<string>();
    let token: string | undefined, truncated = false;
    const deadline = Date.now() + 30000;
    for (let i = 0; i < 20; i++) {
      await check();
      if (Date.now() >= deadline) { truncated = true; break; }
      const p = await page(bound, q, token);
      for (const id of p.ids) if (ids.size < 500) ids.add(id);
      truncated = p.truncated || !!p.next;
      if (!p.next || ids.size >= 500 || tokens.has(p.next)) break;
      tokens.add(p.next); token = p.next;
    }
    return { messages: [], count: ids.size, truncated };
  }
  const p = await page(bound, q);
  const cap = Math.min(5, Math.max(1, limit));
  const messages: PersonalMailMessage[] = [];
  for (const id of p.ids.slice(0, cap)) {
    await check();
    messages.push(await readGmailMessage(bound, id, hints?.readBody === true));
  }
  return { messages, truncated: p.truncated || !!p.next || p.ids.length > cap };
}
export function createPersonalMailReader(store: PluginStore): PersonalMailReader {
  return {
    async status(provider) { return store.readIdentity(provider); },
    async search(provider, query, limit, hints, check = async () => {}): Promise<PersonalMailResult> {
      try {
        await check();
        const q = queryFor(query, hints);
        const bound = await store.bindMailRead(provider, hints?.requestedAccount, check);
        if (provider === 'gmail') {
          const result = await gmail(bound, q, hints, limit, check);
          await check();
          return { provider, account: bound.account, connectionId: bound.connectionId, query: q, ...result };
        }
        if (hints?.readBody) throw new PersonalCapabilityError('MAIL_BODY_UNSUPPORTED', 'Full Outlook body reading is not available in this lane.');
        if (q.length > 256 || q.includes('"')) throw new PersonalCapabilityError('MAIL_QUERY_INVALID', 'This Outlook query cannot be represented without changing it.');
        const res = await bound.read('messages_search', { query: q, top: hints?.countOnly ? 25 : Math.min(8, limit) });
        const rows = (res.data as { value?: any[] })?.value;
        if (!Array.isArray(rows)) throw new Error('MAIL_RESPONSE_INVALID');
        const unique = [...new Map(rows.map(row => [row.id, row])).values()];
        const messages: PersonalMailMessage[] = [];
        if (!hints?.countOnly) for (const row of unique) {
          const msg = (await bound.read('message_read', { id: row.id })).data as { bodyPreview?: string };
          messages.push({ id: str(row.id), subject: str(row.subject), from: str(row.from?.emailAddress?.address), date: str(row.receivedDateTime), snippet: str(msg?.bodyPreview, 300), isRead: row.isRead });
        }
        await check();
        return { provider, account: bound.account, connectionId: bound.connectionId, query: q, messages, truncated: res.truncated || rows.length >= (hints?.countOnly ? 25 : Math.min(8, limit)), ...(hints?.countOnly ? { count: unique.length } : {}) };
      } catch (error) {
        if (error instanceof PersonalCapabilityError) throw error;
        const code = error instanceof Error ? error.message : '';
        if (code === 'PLUGIN_DEFERRED')
          throw new PersonalCapabilityError('PLUGIN_DEFERRED', 'That connector is deferred — coming soon.');
        if (/^MAIL_(?:ACCOUNT_MISMATCH|BINDING_CHANGED|IDENTITY_UNVERIFIED|SCOPE_DENIED|POLICY_CHANGED)$/.test(code))
          throw new PersonalCapabilityError(code, code === 'MAIL_ACCOUNT_MISMATCH' ? 'The requested account does not match the granted connection.' : 'The mailbox binding could not be verified; no result was delivered.');
        throw new PersonalCapabilityError(code === 'PLUGIN_AUTH_REJECTED' ? 'MAIL_AUTH' : 'MAIL_FAILED', `Mailbox read failed (${/^PLUGIN_[A-Z_0-9]+$/.test(code) ? code : 'REQUEST_FAILED'}).`);
      }
    },
  };
}
