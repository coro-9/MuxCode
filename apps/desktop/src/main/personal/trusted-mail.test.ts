import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginStore } from '../plugins/store.js';
import { createMemoryVault } from '../plugins/vault.js';
import { createPersonalMailReader } from './mail.js';
import { readGmailBody } from './mail-body.js';
import { directMailTask, parseMailProposal } from './mail-task.js';
import { detectPersonalCapability } from './capabilities.js';

async function fixture(fn: (url: URL) => unknown | Promise<unknown>) {
  const dir = await mkdtemp(join(tmpdir(), 'mux-trusted-'));
  const calls: URL[] = [];
  const store = new PluginStore(dir, createMemoryVault(), () => {}, (async (url: any) => {
    const u = new URL(String(url));
    calls.push(u);
    const result = u.pathname.endsWith('/profile') ? { emailAddress: 'owner@example.test' } : await fn(u);
    return result instanceof Response ? result : new Response(JSON.stringify(result), { status: 200 });
  }) as typeof fetch);
  await store.storeToken('gmail', 'synthetic-only');
  for (let i = 0; i < 100; i++) { if ((await store.readIdentity('gmail')).connected) break; await new Promise(r => setTimeout(r, 5)); }
  assert.equal((await store.readIdentity('gmail')).account, 'owner@example.test');
  calls.length = 0;
  return { store, reader: createPersonalMailReader(store), calls, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
test('account mismatch and failed policy fence cause no mailbox or discovery IO', async () => {
  const f = await fixture(() => ({ messages: [] }));
  try {
    await assert.rejects(f.reader.search('gmail', 'from:shop.example.test', 5, { requestedAccount: 'other@example.test' }), /requested account/i);
    await assert.rejects(f.reader.search('gmail', 'subject:invoice', 5, undefined, async () => { throw new Error('MAIL_POLICY_CHANGED'); }));
    assert.equal(f.calls.length, 0);
    await f.reader.status('gmail'); assert.equal(f.calls.length, 0);
  } finally { await f.cleanup(); }
});
test('exact query survives quotes, OR, exclusions and more than 256 characters', async () => {
  const f = await fixture(() => ({ messages: [] }));
  const q = '{from:a@example.test from:b@example.test} subject:"رسوم اشتراك" -newer_than:30d ' + 'x'.repeat(270);
  try {
    const result = await f.reader.search('gmail', q, 5);
    assert.equal(result.query, q); assert.equal(f.calls[0].searchParams.get('q'), q);
    await assert.rejects(f.reader.search('gmail', '', 5), /query/i);
    assert.equal(f.calls.length, 1);
  } finally { await f.cleanup(); }
});
test('count deduplicates IDs and repeated page tokens stop with a lower bound', async () => {
  const f = await fixture(() => ({ messages: [{ id: 'm1' }, { id: 'm1' }, { id: 'm2' }], nextPageToken: 'same' }));
  try {
    const result = await f.reader.search('gmail', 'in:anywhere', 5, { countOnly: true });
    assert.equal(result.count, 2); assert.equal(result.truncated, true);
    assert.equal(f.calls.length, 2); assert.ok(f.calls.every(u => u.pathname.endsWith('/messages')));
  } finally { await f.cleanup(); }
});
test('revocation during list fences its result and prevents message reads', async () => {
  let revoke = async () => {};
  const f = await fixture(async () => { await revoke(); return { messages: [{ id: 'm1' }] }; });
  revoke = async () => { await f.store.forget('gmail'); };
  try { await assert.rejects(f.reader.search('gmail', 'in:inbox', 5)); assert.equal(f.calls.length, 1); }
  finally { await f.cleanup(); }
});
test('HTTP failure is never rendered as empty success', async () => {
  const f = await fixture(() => new Response('{}', { status: 503 }));
  try { await assert.rejects(f.reader.search('gmail', 'in:inbox', 5), /failed/i); }
  finally { await f.cleanup(); }
});
test('full MIME survives PluginStore string bounds; reads only IDs selected in same search', async () => {
  const text = 'محتوى مؤكد '.repeat(420);
  const f = await fixture(u => u.pathname.endsWith('/messages') ? { messages: [{ id: 'm1' }] } : { id: 'm1', payload: { mimeType: 'text/plain', headers: [{ name: 'Subject', value: 'اختبار' }], body: { data: Buffer.from(text).toString('base64url'), size: Buffer.byteLength(text) } } });
  try {
    const result = await f.reader.search('gmail', 'subject:اختبار', 5, { readBody: true });
    assert.equal(result.messages[0].body?.text, text.trim()); assert.equal(result.messages[0].body?.state, 'complete');
    assert.equal(f.calls[1].searchParams.get('format'), 'full'); assert.equal(f.calls.length, 2);
  } finally { await f.cleanup(); }
});
test('MIME alternatives prefer plain, attached files are excluded, HTML stays inert', async () => {
  const data = (s: string) => Buffer.from(s).toString('base64url');
  let reads = 0;
  const result = await readGmailBody({ mimeType: 'multipart/mixed', parts: [
    { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: data('<script>attack()</script><p>HTML</p>') } }, { mimeType: 'text/plain', body: { data: data('نص واضح') } }] },
    { mimeType: 'text/plain', filename: 'private.txt', body: { attachmentId: 'secret' } },
  ] }, async () => { reads++; return {}; });
  assert.equal(result.text, 'نص واضح'); assert.equal(reads, 0);
  const html = await readGmailBody({ mimeType: 'text/html', body: { data: data('<p>Hello &amp; world</p><img src="https://tracking.invalid"><script>send()</script>') } }, async () => { throw Error('unexpected'); });
  assert.match(html.text, /Hello & world/); assert.doesNotMatch(html.text, /tracking|send/);
});
test('proposal schema is data-only and direct grammar preserves q exactly', () => {
  const q = '{from:a from:b} subject:"contract" -label:spam';
  assert.equal(directMailTask(`gmail read account=owner@example.test q=${q}`)?.query, q);
  assert.equal(directMailTask('Can you access my Gmail?'), null);
  assert.equal(parseMailProposal('Here is an example: <muxcode-mail-task>{}</muxcode-mail-task>'), null);
  assert.throws(() => parseMailProposal('<muxcode-mail-task>{"provider":"gmail","query":"x","account":"owner@example.test","operation":"delete"}</muxcode-mail-task>'));
});

test('mail query data never activates web, scholarship or GitHub capabilities', () => {
  for (const q of ['https://example.test/rss.xml', 'subject:paper', 'github.com/acme/repo issues', 'subject:"search the web"']) {
    const intent = detectPersonalCapability(`gmail read account=owner@example.test q=${q}`);
    assert.equal(intent?.kind, 'mail');
    if (intent?.kind === 'mail') assert.equal(intent.query, q);
  }
});
