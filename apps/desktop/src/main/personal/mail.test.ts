// Personal mail lane — Gmail/Outlook query compilation + arg validation.
// The PluginStore path is REAL: validateArgs → fillPath → authedFetch run
// against a memory vault + stub fetch, so these tests exercise the exact
// code that produced PLUGIN_ARG_PATTERN:q on the owner machine. Zero
// network, zero real credentials, sanitized fixtures only.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginStore } from '../plugins/store.js';
import { createMemoryVault } from '../plugins/vault.js';
import { createPersonalMailReader } from './mail.js';
import { detectPersonalCapability, localizeCapabilityError, PersonalCapabilityError } from './capabilities.js';
import { directMailTask, mailInterpretationCandidate, parseMailProposal } from './mail-task.js';

// Cloud/mail fixtures model absent local tools; no machine installation discovery.
const absentLocalTool = () => ({ installed: false });

function stubFetch(handler: (url: string, init: RequestInit) => Response): typeof fetch {
  return (async (url: unknown, init?: RequestInit) => handler(String(url), init ?? {})) as typeof fetch;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

async function connectedGmail(opts: {
  onMessages: (url: string) => unknown;
}): Promise<{ store: PluginStore; urls: string[]; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'personal-mail-'));
  const urls: string[] = [];
  const store = new PluginStore(dir, createMemoryVault(), () => {}, stubFetch((url) => {
    urls.push(url);
    if (url.includes('/gmail/v1/users/me/profile')) return jsonResponse({ emailAddress: 'bot@example.com' });
    return jsonResponse(opts.onMessages(url));
  }), 'session', absentLocalTool);
  await store.storeToken('gmail', 'fake-token-for-tests');
  for (let i = 0; i < 1500; i++) {
    const s = (await store.list()).find((x) => x.id === 'gmail');
    if (s?.status === 'connected') break;
    if (i === 1499) throw new Error('gmail probe did not settle to connected');
    await new Promise((r) => setTimeout(r, 10));
  }
  return { store, urls, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function qParam(url: string): string {
  const q = new URL(url).searchParams.get('q');
  assert.ok(q !== null, `no q param in ${url}`);
  return q;
}

function boundMailFixture(onRead: (tool: string, args: Record<string, unknown>) => unknown) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const store = {
    readIdentity: async () => ({ connected: true, account: 'owner@example.test', generation: 3 }),
    bindMailRead: async (_provider: string, expectedAccount: string | undefined, check: () => Promise<void>) => {
      await check();
      if (expectedAccount && expectedAccount !== 'owner@example.test') throw new Error('MAIL_ACCOUNT_MISMATCH');
      return {
        account: 'owner@example.test', connectionId: 'host:gmail:3',
        read: async (tool: string, rawArgs: unknown) => {
          const args = rawArgs as Record<string, unknown>;
          calls.push({ tool, args });
          return { data: onRead(tool, args), truncated: false };
        },
      };
    },
  };
  return { store, calls };
}

describe('mail routing — explicit grammar and selected-engine proposals', () => {
  it('natural language is handed to the selected engine without direct host mail dispatch', () => {
    const samples = [
      'ابحث في بريدي عن رسائل من جوجل في آخر ٣٠ يوماً وأرجع العدد فقط',
      'search my gmail for invoices from alice@example.com in the last 30 days',
      'show unread messages in my inbox',
    ];
    for (const text of samples) {
      assert.equal(detectPersonalCapability(text), null, 'NL is not an implicit host command');
      assert.equal(directMailTask(text), null);
      assert.equal(mailInterpretationCandidate(text), true, 'runtime can attach the interpretation protocol');
    }
  });

  it('whole explicit command preserves the exact provider query and requested account', () => {
    const query = '{from:google from:جوجل} after:2026/09/01 -label:spam';
    const intent = directMailTask(`gmail count account=owner@example.test q=${query}`);
    assert.equal(intent?.kind, 'mail');
    if (intent?.kind !== 'mail') return;
    assert.equal(intent.provider, 'gmail');
    assert.equal(intent.query, query);
    assert.equal(intent.hints?.requestedAccount, 'owner@example.test');
    assert.equal(intent.hints?.countOnly, true);
    assert.equal(intent.hints?.newerThan, undefined, 'dates are not inferred from words');
  });

  it('accepts only the exact selected-engine proposal envelope', () => {
    const proposal = '<muxcode-mail-task>{"provider":"outlook","query":"subject:\\"invoice\\" after:2026-09-01","account":"owner@example.test","operation":"read"}</muxcode-mail-task>';
    const intent = parseMailProposal(proposal);
    assert.equal(intent?.provider, 'outlook');
    assert.equal(intent?.query, 'subject:"invoice" after:2026-09-01');
    assert.equal(intent?.hints?.requestedAccount, 'owner@example.test');
    assert.equal(intent?.hints?.readBody, true);
    assert.equal(parseMailProposal(`Example text: ${proposal}`), null, 'embedded examples cannot dispatch');
    assert.throws(() => parseMailProposal('<muxcode-mail-task>{bad}</muxcode-mail-task>'), /MAIL_PROPOSAL_INVALID/);
  });
});

describe('gmail messages_list — q validation (real PluginStore)', () => {
  it('accepts Arabic free-text terms', async () => {
    const { store, urls, cleanup } = await connectedGmail({ onMessages: () => ({ messages: [] }) });
    try {
      const res = await store.readTool('gmail', 'messages_list', { maxResults: 5, q: 'جوجل آخر يوماً' });
      assert.deepEqual((res.data as { messages: unknown[] }).messages, []);
      assert.equal(qParam(urls.find((u) => u.includes('/messages?'))!), 'جوجل آخر يوماً');
    } finally { cleanup(); }
  });

  it('accepts legitimate Gmail operator syntax (braces, quotes, parens)', async () => {
    const { store, urls, cleanup } = await connectedGmail({ onMessages: () => ({ messages: [] }) });
    try {
      await store.readTool('gmail', 'messages_list', { q: '{from:google from:جوجل} newer_than:30d' });
      await store.readTool('gmail', 'messages_list', { q: 'subject:"invoice" has:attachment -label:spam' });
      await store.readTool('gmail', 'messages_list', { q: 'from:(a@x.com OR b@y.com) after:2026/01/01' });
      const listCalls = urls.filter((u) => u.includes('/messages?'));
      assert.equal(listCalls.length, 3);
      assert.equal(qParam(listCalls[0]!), '{from:google from:جوجل} newer_than:30d');
    } finally { cleanup(); }
  });

  it('still rejects malformed/unsafe arguments', async () => {
    const { store, cleanup } = await connectedGmail({ onMessages: () => ({ messages: [] }) });
    try {
      await assert.rejects(store.readTool('gmail', 'messages_list', { q: 'ok\u0001ctl' }), /PLUGIN_ARG_TEXT/, 'control char');
      await assert.rejects(store.readTool('gmail', 'messages_list', { q: 'x'.repeat(2049) }), /PLUGIN_ARG_TEXT/, 'overlong');
      await assert.rejects(store.readTool('gmail', 'messages_list', { q: 42 as never }), /PLUGIN_ARG_TEXT/, 'non-string');
      await assert.rejects(store.readTool('gmail', 'messages_list', { q: 'a', bogus: 'x' }), /PLUGIN_UNKNOWN_ARG/);
      await assert.rejects(store.readTool('gmail', 'messages_list', { maxResults: 0 }), /PLUGIN_ARG_RANGE/);
      await assert.rejects(store.readTool('gmail', 'message_read', { id: 'bad id!' }), /PLUGIN_ARG_PATTERN/, 'id pattern stays strict');
      await assert.rejects(store.readTool('gmail', 'messages_list', { q: '' }), /PLUGIN_ARG_TEXT/, 'empty q stays rejected');
    } finally { cleanup(); }
  });
});

describe('personal mail reader — gmail query compilation', () => {
  it('passes an explicit Gmail query unchanged; no alias or date is invented', async () => {
    const query = '{from:جوجل from:google} after:2026/09/01 -label:spam';
    const { store, calls } = boundMailFixture(() => ({ messages: [] }));
    const reader = createPersonalMailReader(store as never);
    const res = await reader.search('gmail', query, 8, { countOnly: true, requestedAccount: 'owner@example.test' });
    assert.equal(res.query, query);
    assert.equal(res.count, 0);
    assert.equal(calls[0]?.args.q, query);
  });

  it('count-only lane pages IDs — zero message_read calls, exact count', async () => {
    const { store, calls } = boundMailFixture((_tool, args) => args.pageToken === undefined
      ? { messages: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }], nextPageToken: 'p2' }
      : { messages: [{ id: 'm4' }, { id: 'm5' }] });
    const reader = createPersonalMailReader(store as never);
    const res = await reader.search('gmail', 'invoices', 8, { countOnly: true });
    assert.equal(res.count, 5, 'exact paged count');
    assert.equal(res.truncated, false);
    assert.equal(res.messages.length, 0);
    assert.deepEqual(calls.map(c => c.args.pageToken ?? null), [null, 'p2']);
    assert.equal(calls.some(c => c.tool === 'message_read'), false, 'count never retrieves body details');
  });

  it('count lane is bounded — caps at 500 and reports truncated', async () => {
    let page = 0;
    const { store, calls } = boundMailFixture(() => {
      const offset = page++ * 25;
      return { messages: Array.from({ length: 25 }, (_, i) => ({ id: `x${offset + i}` })), nextPageToken: `p${page}` };
    });
    const reader = createPersonalMailReader(store as never);
    const res = await reader.search('gmail', '*', 8, { countOnly: true });
    assert.equal(res.count, 500);
    assert.equal(res.truncated, true);
    assert.equal(calls.length, 20, 'bounded to 20 pages');
  });

  it('empty query is rejected instead of receiving an implicit date range', async () => {
    const { store, calls } = boundMailFixture(() => ({ messages: [] }));
    const reader = createPersonalMailReader(store as never);
    await assert.rejects(reader.search('gmail', '', 8), /complete bounded mail query/);
    assert.deepEqual(calls, [], 'no mailbox operation for an incomplete query');
  });

  it('compatibility hints do not override explicit query facets', async () => {
    const { store, calls } = boundMailFixture(() => ({ messages: [] }));
    const reader = createPersonalMailReader(store as never);
    const query = 'from:bob@example.test subject:report';
    const res = await reader.search('gmail', query, 8, { from: 'alice@example.test', newerThan: '7d' });
    assert.equal(res.query, 'newer_than:7d from:bob@example.test subject:report');
    assert.equal(calls[0]?.args.q, res.query);
  });
});

describe('friendly user-facing errors (codes stay internal)', () => {
  it('MAIL_FAILED: EN reply carries no raw code', () => {
    const err = new PersonalCapabilityError('MAIL_FAILED', 'Gmail search failed (PLUGIN_ARG_PATTERN:q).');
    const msg = localizeCapabilityError(err, { kind: 'mail', provider: 'gmail', query: '' }, 'search my mail');
    assert.doesNotMatch(msg, /PLUGIN_ARG_PATTERN|MAIL_FAILED/);
    assert.match(msg, /Gmail/);
  });
  it('MAIL_FAILED: AR reply localized, code-free', () => {
    const err = new PersonalCapabilityError('MAIL_FAILED', 'Gmail search failed (PLUGIN_ARG_PATTERN:q).');
    const msg = localizeCapabilityError(err, { kind: 'mail', provider: 'gmail', query: '' }, 'ابحث في بريدي');
    assert.match(msg, /[\u0600-\u06FF]/);
    assert.doesNotMatch(msg, /PLUGIN_ARG_PATTERN|MAIL_FAILED/);
  });
  it('unknown codes still strip the parenthesized internal code', () => {
    const err = new PersonalCapabilityError('WEB_FAILED', 'Fetch failed (WEB_DNS_BLOCKED).');
    const msg = localizeCapabilityError(err, { kind: 'web-fetch', url: 'https://x' }, 'fetch x');
    assert.doesNotMatch(msg, /WEB_DNS_BLOCKED/);
  });
});
