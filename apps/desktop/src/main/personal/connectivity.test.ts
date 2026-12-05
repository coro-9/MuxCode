// Personal connectivity campaign tests: reactions (+ reaction-only turns),
// capability intent routing + dispatcher authority, approved-roots file
// lane, mail lane through the connector path, Telegram owner-pairing +
// round-trip through the ONE runtime, WhatsApp official webhook contract +
// pairing, config heal-on-load, Personal-namespace isolation. Live external
// APIs are faked at fetch — secrets never appear anywhere.

import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '@muse-code-desktop/persistence';
import { PersonalStore, PERSONAL_BLANK, type PersonalData } from './store.js';
import { PersonalAgentRuntime } from './runtime.js';
import { TelegramChannel, type TelegramUpdate } from './channels/telegram.js';
import { WhatsAppChannel } from './channels/whatsapp.js';
import { createPersonalLocalFiles, canonicalRootPath } from './local-files.js';
import { createPersonalMailReader } from './mail.js';
import { createPersonalWebTools } from './web.js';
import { detectPersonalCapability, dispatchPersonalCapability as dispatchAdmittedCapability, personalReactionFor, researchAckFor, PersonalCapabilityError } from './capabilities.js';
import { directMailTask } from './mail-task.js';
import { PersonalChannels } from './channels/runner.js';
import { createMemoryVault } from '../plugins/vault.js';
import { PersonalValidationError } from '../../personal/contracts.js';
import type { PersonalBot } from '../../personal/contracts.js';

// Dispatcher unit tests explicitly supply their fixture authorization. Runtime
// approval admission is exercised separately in capability-admission.test.ts.
const dispatchPersonalCapability: typeof dispatchAdmittedCapability = (intent, bot, deps, opts) =>
  dispatchAdmittedCapability(intent, bot, deps, { ...opts, authorize: async () => {} });

// ── Fixture helpers ─────────────────────────────────────────────────────────
function make() {
  const dir = mkdtempSync(join(tmpdir(), 'personal-conn-'));
  const file = join(dir, 'personal-muxbot.json');
  const inner = new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK });
  let n = 0;
  const store = new PersonalStore(inner, { id: () => `pm${(++n).toString(36).padStart(6, '0')}` });
  const disk = async () => (await new JsonStore<{ version: 1; data: PersonalData }>(file, { version: 1, data: PERSONAL_BLANK }).load()).data.data;
  return { store, dir, disk, file };
}

const localEngine = { kind: 'local' } as const;

async function bot(store: PersonalStore, name = 'Bot', connectorIds: readonly string[] = []): Promise<PersonalBot> {
  const { detail } = await store.createBot({ requestId: `mk-${name}`, name, color: 'azure', engine: localEngine, permissionPolicy: 'ask', connectorIds });
  return detail.bot;
}

function runtimeFor(store: PersonalStore, dir: string, capabilities?: ConstructorParameters<typeof PersonalAgentRuntime>[0]['capabilities']) {
  const runtime = new PersonalAgentRuntime({
    store,
    providers: { subscribe: () => () => undefined } as never,
    local: null,
    localReady: async () => ({ ok: false, reason: 'n/a' }),
    projectPathFor: async () => dir,
    sandboxRoot: dir,
    emit: e => { if (e.type === "approval" && e.approval.approvalId.startsWith("host-capability:")) queueMicrotask(() => void runtime.decide(e.botId, e.approval.approvalId, "approve")); },
    capabilities,
  });
  return runtime;
}

// ── Reactions ───────────────────────────────────────────────────────────────
describe('personal reactions', () => {
  it('user can set, change and remove a reaction; it persists to disk', async () => {
    const { store, disk } = make();
    const b = await bot(store);
    const { turn } = await store.beginTurn({ botId: b.id, text: 'hi', clientRequestId: 'r1', source: 'chat' });
    await store.appendAssistant(b.id, 'hello', turn.id, null, null);
    const conv = await store.detail(b.id);
    const assistant = conv.messages.find((m) => m.role === 'assistant')!;

    const r1 = await store.reactToMessage({ botId: b.id, messageId: assistant.id, actor: 'user', emoji: '👍' });
    assert.equal(r1.reactions?.find((x) => x.actor === 'user')?.emoji, '👍');
    const r2 = await store.reactToMessage({ botId: b.id, messageId: assistant.id, actor: 'user', emoji: '❤️' });
    assert.equal(r2.reactions?.find((x) => x.actor === 'user')?.emoji, '❤️');
    assert.equal(r2.reactions?.length, 1, 'one reaction per actor');
    const r3 = await store.reactToMessage({ botId: b.id, messageId: assistant.id, actor: 'user', emoji: '❤️' });
    assert.equal(r3.reactions === undefined || r3.reactions.length === 0, true, 'same emoji toggles off');

    await store.reactToMessage({ botId: b.id, messageId: assistant.id, actor: 'user', emoji: '✅' });
    const d = await disk();
    const onDisk = d.conversations.find((c) => c.botId === b.id)!.messages.find((m) => m.id === assistant.id)!;
    assert.equal(onDisk.reactions?.find((x) => x.actor === 'user')?.emoji, '✅', 'reaction persisted');
  });

  it('user and muxbot reactions coexist on the same message; emoji set is bounded', async () => {
    const { store } = make();
    const b = await bot(store);
    const { turn } = await store.beginTurn({ botId: b.id, text: 'ok', clientRequestId: 'r2', source: 'chat' });
    const conv = await store.detail(b.id);
    const userMsg = conv.messages.find((m) => m.role === 'user')!;
    await store.reactToMessage({ botId: b.id, messageId: userMsg.id, actor: 'muxbot', emoji: '👍' });
    const both = await store.reactToMessage({ botId: b.id, messageId: userMsg.id, actor: 'user', emoji: '😂' });
    assert.equal(both.reactions?.length, 2);
    await assert.rejects(
      () => store.reactToMessage({ botId: b.id, messageId: userMsg.id, actor: 'user', emoji: '🚀' }),
      (e) => e instanceof PersonalValidationError,
    );
  });

  it('reaction-only turn: ack text → muxbot reaction on user message, NO assistant row', async () => {
    const { store, dir } = make();
    const b = await bot(store);
    const runtime = runtimeFor(store, dir);
    const { turn } = await store.beginTurn({ botId: b.id, text: 'ok', clientRequestId: 'r3', source: 'chat' });
    await runtime.run(turn.id);
    const conv = await store.detail(b.id);
    const userMsg = conv.messages.find((m) => m.role === 'user')!;
    assert.equal(userMsg.reactions?.find((r) => r.actor === 'muxbot')?.emoji, '👍');
    assert.equal(conv.messages.filter((m) => m.role === 'assistant').length, 0, 'no empty assistant row');
    const t = conv.turns.find((x) => x.id === turn.id)!;
    assert.equal(t.status, 'completed');
    assert.equal(t.progress.some((p) => p.label.includes('Reacted')), true);
  });

  it('personalReactionFor only fires on whole-message acks, never on asks', () => {
    assert.equal(personalReactionFor('ok'), '👍');
    assert.equal(personalReactionFor('thanks!'), '❤️');
    assert.equal(personalReactionFor('lol'), '😂');
    assert.equal(personalReactionFor('perfect'), '✅');
    assert.equal(personalReactionFor('ok search my gmail'), null);
    assert.equal(personalReactionFor('what time is it'), null);
    assert.equal(personalReactionFor('sure thing can you check my inbox'), null);
    assert.equal(personalReactionFor('line one\nline two'), null);
  });

  it('researchAckFor prefaces substantive look-ups only — chat and control stay bare', () => {
    assert.match(researchAckFor('search the latest renewable energy news and compare findings') ?? '', /sources/i);
    assert.match(researchAckFor('verify whether that claim is actually true please') ?? '', /verify/i);
    assert.match(researchAckFor('ابحث عن آخر أخبار الطاقة المتجددة وقارن النتائج') ?? '', /مصادر/);
    assert.equal(researchAckFor('hi'), null, 'greeting');
    assert.equal(researchAckFor('what time is it'), null, 'quick factual');
    assert.equal(researchAckFor('what is the capital of france please'), null, 'no research cue');
    assert.equal(researchAckFor('stop this task now please'), null, 'control words never ack');
    assert.equal(researchAckFor('remember that I like tea'), null, 'memory command');
    assert.equal(researchAckFor('thanks!'), null);
  });
});

// ── Capability intent routing ───────────────────────────────────────────────
describe('personal capability intents', () => {
  it('hands natural-language mail asks to the selected engine; only whole explicit grammar dispatches', () => {
    for (const text of ['check my gmail for receipts', 'any unread in outlook?', 'search my inbox for the invoice'])
      assert.equal(detectPersonalCapability(text), null, `${text} stays engine-side`);
    const explicit = directMailTask('gmail search account=owner@example.test q=from:shop.example.test subject:receipt');
    assert.equal(explicit?.kind, 'mail');
    assert.equal(explicit?.provider, 'gmail');
    assert.equal(explicit?.query, 'from:shop.example.test subject:receipt');
    assert.equal(directMailTask('please gmail search account=owner@example.test q=receipt'), null, 'prefix text cannot activate the direct lane');
    const w = detectPersonalCapability('search the web for muxcode release notes');
    assert.equal(w?.kind, 'web-search');
    const f = detectPersonalCapability('read https://example.com/page and summarize');
    assert.equal(f?.kind, 'web-fetch');
    const l = detectPersonalCapability('find my files about taxes');
    assert.equal(l?.kind, 'file-search');
    assert.equal(detectPersonalCapability('what is the weather like today'), null);
    assert.equal(detectPersonalCapability('tell me a story about mail'), null);
  });

  it('routes whole-message capability asks and GitHub asks only', () => {
    assert.equal(detectPersonalCapability('what can you do?')?.kind, 'capability-list');
    assert.equal(detectPersonalCapability('What are your capabilities')?.kind, 'capability-list');
    assert.equal(detectPersonalCapability('إيش تقدر تسوي؟')?.kind, 'capability-list');
    // Not whole-message asks → still chat / other lanes
    assert.equal(detectPersonalCapability('what can you do with my files about taxes'), null, 'partial ask stays engine-side');
    assert.equal(detectPersonalCapability('can you do this for me?'), null);
    const gh = detectPersonalCapability('list github issues on cognitionai/devin');
    assert.equal(gh?.kind, 'github');
    assert.equal(gh?.kind === 'github' ? gh.repo : null, 'cognitionai/devin');
    assert.equal(gh?.kind === 'github' ? gh.op : null, 'issues');
    const pr = detectPersonalCapability('check github.com/acme/app pull 42');
    assert.equal(pr?.kind === 'github' && pr.op === 'pull' && pr.number === 42, true);
    assert.equal(detectPersonalCapability('github is a website'), null, 'github context without repo+ask stays chat');
  });

  it('routes repo file reads — readme keyword, explicit path, quoted repo argument, Arabic', () => {
    const rd = detectPersonalCapability('open github repo coro-9/devcheckpoint-cli and read README.md');
    assert.equal(rd?.kind === 'github' && rd.op === 'readme' && rd.repo === 'coro-9/devcheckpoint-cli', true);
    const rf = detectPersonalCapability('use github on coro-9/app to read docs/setup.md');
    assert.equal(rf?.kind === 'github' && rf.op === 'read' && rf.path === 'docs/setup.md', true);
    const nested = detectPersonalCapability('read the file docs/guide.md from github coro-9/app');
    assert.equal(nested?.kind === 'github' && nested.op === 'read' && nested.path === 'docs/guide.md', true);
    // A backticked owner/repo is argument data for an affirmative command —
    // quoting marks data, it does not cancel the unquoted command verbs.
    const quoted = detectPersonalCapability('open github `coro-9/devcheckpoint-cli` and read file README.md');
    assert.equal(quoted?.kind === 'github' && quoted.repo === 'coro-9/devcheckpoint-cli', true);
    const ar = detectPersonalCapability('افتح مستودع جيت هاب coro-9/x واقرأ ملف README.md');
    assert.equal(ar?.kind === 'github' && ar.op === 'readme', true);
    // The exact owner reproduction: affirmative lead clause + trailing
    // conditional instructions must not cancel admission.
    const owner = 'استخدم الآن إضافة GitHub Workspace التي فعّلتها لك من Connected apps.\n\nافتح المستودع `coro-9/devcheckpoint-cli` واقرأ ملف README.md، ثم أخبرني بأول عنوان فيه.\n\nمهم:\n- استخدم أداة GitHub المتصلة بحسابي، وليس البحث العام أو معلوماتك السابقة.\n- إذا لم تكن الأداة متاحة، أخبرني بالخطأ الفعلي.\n- لا تدّعِ أنك قرأت الملف دون تنفيذ الأداة.\n- قراءة فقط، لا تعدّل أي شيء.';
    const o = detectPersonalCapability(owner);
    assert.equal(o?.kind === 'github' && o.op === 'readme' && o.repo === 'coro-9/devcheckpoint-cli', true, 'owner reproduction routes to github readme');
    // Fail-closed: no affirmative verb, hypothetical lead, quoted command.
    assert.equal(detectPersonalCapability('what is in github acme/x'), null);
    assert.equal(detectPersonalCapability('if the github tool exists read acme/x README'), null, 'leading conditional stays out');
    assert.equal(detectPersonalCapability('discuss: "read github acme/x issues"'), null);
    assert.equal(detectPersonalCapability('open github.com and browse'), null, 'domain is not a file path');
  });
});

// ── Web lane ────────────────────────────────────────────────────────────────
const SEARCH_HTML = `
<div class="result results_links"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Result A</a><a class="result__snippet">Snippet A</a></div>
<div class="result results_links"><a class="result__a" href="https://private.example/x">Result B</a><a class="result__snippet">S</a></div>`;

function fakeFetch(routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; init?: unknown }[] = [];
  const fn = async (url: string | URL | Request, init?: unknown): Promise<Response> => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [pat, route] of Object.entries(routes)) {
      if (u.includes(pat)) {
        const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {});
        return new Response(body, { status: route.status ?? 200, headers: route.headers ?? { 'content-type': 'text/html' } });
      }
    }
    return new Response('not found', { status: 404 });
  };
  return { fn: fn as typeof fetch, calls };
}

/** Web transport fake: same Response-based routing as fakeFetch but through
 * the pinned `requestImpl` seam; every host resolves to a public fixture IP. */
function fakeWeb(routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const { fn, calls } = fakeFetch(routes);
  return {
    requestImpl: (async (url: URL) => fn(url)) as import('./web.js').PersonalWebRequest,
    resolveImpl: (async () => ['93.184.216.34']) as import('./web.js').PersonalWebResolve,
    calls,
  };
}

describe('personal web lane', () => {
  it('search returns bounded results with source metadata', async () => {
    const { requestImpl, resolveImpl } = fakeWeb({ 'duckduckgo.com': { body: SEARCH_HTML } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const res = await web.search('muxcode');
    assert.ok(res.results.length >= 1);
    assert.equal(res.results[0]!.url, 'https://example.com/a');
    assert.equal(res.results[0]!.title, 'Result A');
  });

  it('fetch refuses non-https, private IPs and credentialed URLs by construction', async () => {
    const web = createPersonalWebTools({});
    for (const bad of ['http://example.com', 'https://localhost/x', 'https://192.168.1.1/', 'https://10.0.0.1/', 'https://user:pass@example.com/'])
      await assert.rejects(() => web.fetch(bad), (e) => e instanceof PersonalCapabilityError && e.code === 'WEB_URL_DENIED');
  });

  it('dispatcher honors the web toggle', async () => {
    const b = await bot(make().store);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'web-search', query: 'x' }, b, { mail: null, web: createPersonalWebTools({}), files: null }, { webEnabled: false }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'WEB_DISABLED',
    );
  });
});

// ── Local files lane ────────────────────────────────────────────────────────
describe('personal local files lane', () => {
  // Bare-name fallback must probe this private fixture, not the source cwd.
  // These tests run serially in this Node test process; always restore its cwd.
  async function fromFixtureDirectory<T>(dir: string, action: () => Promise<T>): Promise<T> {
    const previous = process.cwd();
    try {
      process.chdir(dir);
      return await action();
    } finally {
      process.chdir(previous);
    }
  }

  function filesFixture() {
    const dir = mkdtempSync(join(tmpdir(), 'pmfiles-'));
    const root = join(dir, 'Approved');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'notes.txt'), 'hello muxbot notes about taxes 2026');
    writeFileSync(join(root, 'data.csv'), 'a,b\n1,2\n');
    writeFileSync(join(root, '.env'), 'SECRET=shouldneverread');
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'top secret outside');
    let enabled = true;
    const roots = [{ id: 'r1', path: root, label: 'Approved', addedAt: new Date().toISOString() }];
    const files = createPersonalLocalFiles({ roots: () => roots, enabledFlag: () => enabled });
    return { files, root, outside, dir, setEnabled: (v: boolean) => { enabled = v; } };
  }

  it('list/search/read only inside approved roots', async () => {
    const { files, root, dir } = filesFixture();
    const list = await files.list(null);
    assert.ok(list.some((e) => e.name === 'notes.txt'));
    assert.equal(list.some((e) => e.name === '.env'), false, 'secret-named files never surface');
    const matches = await files.search('taxes');
    assert.equal(matches.length, 1);
    assert.equal(matches[0]!.path.startsWith(root), true);
    const read = await fromFixtureDirectory(dir, () => files.read('notes.txt'));
    assert.match(read.text, /taxes 2026/);
  });

  it('denies outside paths, traversal and secret-shaped names — fail closed', async () => {
    const { files, outside, root, dir } = filesFixture();
    await assert.rejects(() => files.read(outside), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DENIED');
    await assert.rejects(() => files.read(join(root, '..', 'outside.txt')), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DENIED');
    await assert.rejects(() => files.read(join(root, '.env')), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_SECRET_DENIED');
    await assert.rejects(() => files.read(join(dir, 'Windows', 'System32', 'config', 'sam')), (e) => e instanceof PersonalCapabilityError);
  });

  it('never resolves through a symlink that escapes the root', async (t) => {
    const { files, root, outside, dir } = filesFixture();
    try {
      symlinkSync(outside, join(root, 'escape.txt'), 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      t.skip('Windows file-symlink privilege unavailable; no symlink acceptance claimed');
      return;
    }
    await assert.rejects(() => fromFixtureDirectory(dir, () => files.read('escape.txt')), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DENIED');
  });

  it('disabled capability and missing roots fail honestly', async () => {
    const { files, setEnabled } = filesFixture();
    setEnabled(false);
    const b = await bot(make().store);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'file-search', query: 'x' }, b, { mail: null, web: null, files }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DISABLED',
    );
    setEnabled(true);
    const empty = createPersonalLocalFiles({ roots: () => [], enabledFlag: () => true });
    await assert.rejects(() => empty.list(null), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_NO_ROOTS');
  });

  it('canonicalRootPath refuses drive roots and non-directories', async () => {
    const { root } = filesFixture();
    assert.equal(await canonicalRootPath(root), root);
    assert.equal(await canonicalRootPath('C:\\'), null);
    assert.equal(await canonicalRootPath(join(root, 'nonexistent-dir-xyz')), null);
    assert.equal(await canonicalRootPath(join(root, 'notes.txt')), null);
  });
});

// ── Capability snapshot + GitHub lanes ──────────────────────────────────────
describe('personal capability snapshot + github lanes', () => {
  function fakeConnectors(connected: readonly string[], routes: Record<string, unknown> = {}) {
    const calls: { connector: string; tool: string; args: unknown }[] = [];
    return {
      calls,
      tools: {
        status: async (id: string) => ({ connected: connected.includes(id), account: 'owner@x' }),
        readTool: async (id: string, tool: string, args: Record<string, unknown>) => {
          calls.push({ connector: id, tool, args });
          return { data: routes[`${id}/${tool}`] ?? [], truncated: false };
        },
      },
    };
  }
  const fakeMail = (connected: boolean) => ({
    status: async () => ({ connected, account: connected ? 'me@x.com' : null }),
    search: async () => ({ provider: 'gmail' as const, account: null, query: '', messages: [], truncated: false }),
  });

  it('capability-list renders the real authorized snapshot — no tool call, no provider call', async () => {
    const b = await bot(make().store, 'Caps', ['github', 'gmail']);
    const { tools, calls } = fakeConnectors(['github']);
    const out = await dispatchPersonalCapability({ kind: 'capability-list' }, b, { mail: fakeMail(true), web: null, files: null, connectors: tools }, { webEnabled: false });
    assert.equal(calls.length, 0, 'snapshot never invokes a tool');
    assert.match(out.render, /GitHub/, 'granted connector listed');
    assert.match(out.render, /Gmail/, 'granted mail listed');
    assert.doesNotMatch(out.render, /Search the public web/, 'web off → not claimed');
    assert.doesNotMatch(out.render, /approved folders/, 'files off → not claimed');
  });

  it('github lane requires the grant + connection, then calls bounded read tools', async () => {
    const s = make();
    const noGrant = await bot(s.store, 'NoGrant', []);
    const gh = fakeConnectors(['github']);
    const tools = gh.tools;
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'github', op: 'issues', repo: 'a/b' }, noGrant, { mail: null, web: null, files: null, connectors: tools }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'GITHUB_NOT_GRANTED',
    );
    const granted = await bot(s.store, 'Granted', ['github']);
    const out = await dispatchPersonalCapability(
      { kind: 'github', op: 'issues', repo: 'acme/app' },
      granted,
      { mail: null, web: null, files: null, connectors: tools },
      { webEnabled: true },
    );
    assert.deepEqual(gh.calls[0], { connector: 'github', tool: 'repo_issues_list', args: { owner: 'acme', repo: 'app', per_page: 20 } });
    assert.match(out.render, /acme\/app/);
    assert.match(out.render, /Read-only/);
    // Disconnected connector → honest failure, no call
    const off = fakeConnectors([]);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'github', op: 'issues', repo: 'a/b' }, granted, { mail: null, web: null, files: null, connectors: off.tools }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'GITHUB_NOT_CONNECTED',
    );
    assert.equal(off.calls.length, 0);
  });
});

// ── Mail lane ───────────────────────────────────────────────────────────────
function fakePluginStore(routes: Record<string, unknown>, statusMap: Record<string, { status: string; accountLabel?: string | null }>) {
  const calls: { connector: string; tool: string; args: unknown }[] = [];
  const identity = async (connector: string) => {
    const state = statusMap[connector];
    const connected = state?.status === 'connected';
    return { connected, account: connected ? state?.accountLabel ?? `${connector}@example.test` : null, generation: 1 };
  };
  const readRoute = async (connector: string, tool: string, args: unknown) => {
    calls.push({ connector, tool, args });
    const key = `${connector}/${tool}`;
    if (key in routes) {
      const data = routes[key];
      // The same synthetic message payload serves every requested ID in this
      // bounded fixture, so preserve the provider's requested ID invariant.
      if (connector === 'gmail' && tool === 'message_read' && data && typeof data === 'object' && args && typeof args === 'object')
        return { data: { ...(data as Record<string, unknown>), id: (args as { id?: unknown }).id }, truncated: false };
      return { data, truncated: false };
    }
    throw new Error('not implemented');
  };
  return {
    calls,
    store: {
      list: async () => Object.entries(statusMap).map(([id, s]) => ({ id, name: id, kind: 'cloud', status: s.status, accountLabel: s.accountLabel ?? null })),
      readIdentity: identity,
      bindMailRead: async (connector: string, expectedAccount: string | undefined, check: () => Promise<void>) => {
        await check();
        const current = await identity(connector);
        if (!current.connected || current.account === null) throw new Error('MAIL_IDENTITY_UNVERIFIED');
        if (expectedAccount && expectedAccount.toLowerCase() !== current.account.toLowerCase()) throw new Error('MAIL_ACCOUNT_MISMATCH');
        return {
          account: current.account,
          connectionId: `host:${connector}:${current.generation}`,
          read: async (tool: string, args: unknown) => {
            await check();
            return readRoute(connector, tool, args);
          },
        };
      },
      readTool: readRoute,
    },
  };
}

describe('personal mail lane', () => {
  it('production chat returns the local Google viewer instruction without an engine call, mailbox data, task receipt or account label', async () => {
    const { store, dir, disk } = make();
    const b = await bot(store, 'LocalWorkspace', ['gmail', 'drive']);
    const raw = 'secret-workspace-fixture';
    const caps = {
      googleLocalView: true, web: null, files: null, webEnabled: () => false,
      mail: { status: async () => ({connected: true, account: null}), search: async () => { throw Error(raw); } },
      connectors: { status: async () => ({connected:true,account:null}), readTool: async () => { throw Error(raw); } },
    };
    const runtime = runtimeFor(store, dir, caps);
    for (const [i,text] of ['gmail read account=fixture@example.test q=testing', 'list my Google Drive files'].entries()) {
      const {turn} = await store.beginTurn({botId:b.id, text, clientRequestId:'local-view-'+i, source:'chat'});
      await runtime.run(turn.id);
      const result = await store.detail(b.id);
      const saved = result.turns.find(row => row.id === turn.id)!;
      assert.equal(saved.status, 'completed');
      assert.equal(saved.mailTask, undefined);
      assert.deepEqual(saved.toolReceipts, []);
      assert.match(result.messages.filter(row => row.role === 'assistant').at(-1)!.text, /View results on this device/);
    }
    assert.doesNotMatch(JSON.stringify(await disk()),new RegExp(raw));
  });
  it('Gmail: list+read normalizes into bounded mail rows, read-only tools only', async () => {
    const fake = fakePluginStore(
      {
        'gmail/messages_list': { messages: [{ id: 'm1' }, { id: 'm2' }] },
        'gmail/message_read': {
          id: 'm1',
          snippet: 'Your receipt for the coffee machine',
          labelIds: ['UNREAD'],
          payload: { headers: [{ name: 'Subject', value: 'Receipt' }, { name: 'From', value: 'shop@x.com' }, { name: 'Date', value: 'Mon, 1 Oct' }] },
        },
      },
      { gmail: { status: 'connected', accountLabel: 'me@gmail.com' } },
    );
    const mail = createPersonalMailReader(fake.store as never);
    const res = await mail.search('gmail', 'receipt', 8);
    assert.equal(res.messages.length, 2);
    assert.equal(res.messages[0]!.subject, 'Receipt');
    assert.equal(res.messages[0]!.isRead, false);
    // Every connector call went through READ tools — the write surface does
    // not exist on this lane at all.
    for (const c of fake.calls) assert.ok(c.tool.startsWith('messages_') || c.tool === 'message_read');
  });

  it('Outlook: $search rows normalize with read-receipt + bounded bodyPreview', async () => {
    const fake = fakePluginStore(
      {
        'outlook/messages_search': { value: [{ id: 'o1', subject: 'Standup notes', isRead: true, receivedDateTime: '2026-10-01', from: { emailAddress: { address: 'a@b.c', name: 'Alice' } } }] },
        'outlook/message_read': { bodyPreview: 'agenda for monday' },
      },
      { outlook: { status: 'connected', accountLabel: 'me@outlook.com' } },
    );
    const mail = createPersonalMailReader(fake.store as never);
    const res = await mail.search('outlook', 'standup', 8);
    assert.equal(res.messages[0]!.subject, 'Standup notes');
    assert.equal(res.messages[0]!.from, 'a@b.c', 'normalized sender preserves the provider address');
    assert.equal(res.messages[0]!.snippet, 'agenda for monday');
  });

  it('ungranted connector and unconnected account fail honestly — never faked', async () => {
    const { store } = make();
    const ungranted = await bot(store, 'B1', []);
    const fake = fakePluginStore({}, { gmail: { status: 'connected' } });
    const mail = createPersonalMailReader(fake.store as never);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'mail', provider: 'gmail', query: 'x' }, ungranted, { mail, web: null, files: null }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'MAIL_NOT_GRANTED',
    );
    const granted = await bot(store, 'B2', ['gmail']);
    const offline = createPersonalMailReader(fakePluginStore({}, { gmail: { status: 'not-configured' } }).store as never);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'mail', provider: 'gmail', query: 'x' }, granted, { mail: offline, web: null, files: null }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'MAIL_NOT_CONNECTED',
    );
  });

  it('T02 sequence: OFF→deny / ON→read / OFF→deny / restart persists / second bot isolated', async () => {
    const { store, dir, disk } = make();
    const fake = fakePluginStore(
      { 'gmail/messages_list': { messages: [{ id: 'm1' }] }, 'gmail/message_read': { id: 'm1', snippet: 's', labelIds: [], payload: { headers: [{ name: 'Subject', value: 'Hi' }, { name: 'From', value: 'a@b' }, { name: 'Date', value: 'd' }] } } },
      { gmail: { status: 'connected', accountLabel: 'me@gmail.com' } },
    );
    const caps = { mail: createPersonalMailReader(fake.store as never), web: null, files: null, webEnabled: () => true };
    const runtime = runtimeFor(store, dir, caps);
    const b = await bot(store, 'Mailer', []);
    let qn = 0;
    const ask = async () => {
      const { turn } = await store.beginTurn({ botId: b.id, text: 'gmail search account=me@gmail.com q=invoice', clientRequestId: `q-${++qn}`, source: 'chat' });
      await runtime.run(turn.id);
      return (await store.detail(b.id)).turns.find((t) => t.id === turn.id)!;
    };
    // OFF → denied, zero external calls happen (the lane throws before any readTool)
    const off1 = await ask();
    assert.equal(off1.status, 'failed', 'a denied direct command is a failed turn, not a successful answer');
    assert.equal(off1.toolReceipts.length, 0, 'host route rejected before dispatch; this fixture has no ordinary local engine');
    // ON → real read succeeds through the authorized path
    await store.updateBot({ botId: b.id, connectorIds: ['gmail'] });
    const on = await ask();
    assert.equal(on.status, 'completed');
    assert.match((await store.detail(b.id)).messages.filter((m) => m.role === 'assistant').at(-1)!.text, /Hi/);
    // OFF again → denied again
    await store.updateBot({ botId: b.id, connectorIds: [] });
    const off2 = await ask();
    assert.equal(off2.toolReceipts.length, 0, 'revoked route cannot dispatch again');
    // restart: the persisted grant set is what was saved (off)
    const persisted = await disk();
    assert.deepEqual(persisted.bots.find((x) => x.id === b.id)!.connectorIds, [], 'grant OFF survives restart');
    // second bot never inherits access because the account is connected
    const b2 = await bot(store, 'Other', []);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'mail', provider: 'gmail', query: 'x' }, b2, caps, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'MAIL_NOT_GRANTED');
  });

  it('a granted bot gets a completed turn with receipt + honest host render', async () => {
    const { store, dir } = make();
    const b = await bot(store, 'Mailer', ['gmail']);
    const fake = fakePluginStore(
      {
        'gmail/messages_list': { messages: [{ id: 'm9' }] },
        'gmail/message_read': { id: 'm9', snippet: 'invoice total 42', labelIds: [], payload: { headers: [{ name: 'Subject', value: 'Invoice' }, { name: 'From', value: 'acct@x' }, { name: 'Date', value: 'today' }] } },
      },
      { gmail: { status: 'connected', accountLabel: 'me@gmail.com' } },
    );
    const runtime = runtimeFor(store, dir, { mail: createPersonalMailReader(fake.store as never), web: null, files: null, webEnabled: () => true });
    const { turn } = await store.beginTurn({ botId: b.id, text: 'gmail search account=me@gmail.com q=invoice', clientRequestId: 'm1', source: 'chat' });
    await runtime.run(turn.id);
    const conv = await store.detail(b.id);
    const reply = conv.messages.find((m) => m.role === 'assistant')!;
    assert.match(reply.text, /Invoice/);
    const t = conv.turns.find((x) => x.id === turn.id)!;
    assert.equal(t.status, 'completed');
    assert.equal(t.toolReceipts.some((r) => r.title.includes('Gmail')), true, 'audit receipt on the turn');
  });
});

// ── Telegram adapter — Oct-27 customer-owned local-bot design ───────────────
// Inbound updates arrive through the real getUpdates poll loop; pairing is a
// BotFather deep-link challenge minted by mintDeepLink() and bound only by the
// desktop pairConfirm() step. There is no handleMessage() entry point, no
// host-minted pairing-code path, and no remote reaction call on this adapter —
// a reaction-only outcome is stored locally and sends nothing. The channel is
// driven through PersonalChannels so every test exercises production lifecycle
// (token verification, vault slot, session generation, ownership fencing).
// All Bot API traffic is a scripted synthetic fetch — nothing reaches a network.
const TG_TOKEN = '710001:synthetic_tg_token_not_real_0000000000';
const TG_BOT_ID = 710001;
const TG_OWNER = 810001; // private chat: sender id === chat id by contract
let tgSeq = 1;

function tgUpdate(text: string, opts: { from?: number; date?: number; id?: number } = {}): TelegramUpdate & { update_id: number } {
  const from = opts.from ?? TG_OWNER;
  const id = opts.id ?? (tgSeq++ * 10);
  return { update_id: id, message: { message_id: id + 1, date: opts.date ?? Math.floor(Date.now() / 1000),
    text, chat: { id: from, type: 'private' }, from: { id: from, is_bot: false, first_name: 'Synthetic' } } };
}

function tgLocal() {
  return {
    botId: String(TG_BOT_ID), botUsername: 'fixture_tg_bot', credentialKey: 'tgabcdefghijabcdefghij',
    generation: 'a'.repeat(32), requiredOwnerId: null as string | null,
    pairedAfter: Math.floor(Date.now() / 1000) - 60, pairExpiresAt: null as string | null,
    seen: {} as Record<string, string>,
  };
}

function tgFixture(t: TestContext, opts: { failSend?: boolean } = {}) {
  const { store, dir } = make();
  const sent: Record<string, unknown>[] = [];
  const opened: string[] = [];
  const calls: string[] = [];
  const queue: TelegramUpdate[] = [];
  const runtime = runtimeFor(store, dir, { mail: null, web: null, files: null, webEnabled: () => false });
  const vault = createMemoryVault();
  const fn = async (url: string | URL | Request, init?: { body?: string }) => {
    const u = String(url);
    const method = u.split('/').pop()!;
    calls.push(method);
    if (method === 'getMe') return new Response(JSON.stringify({ ok: true, result: { id: TG_BOT_ID, is_bot: true, username: 'fixture_tg_bot' } }));
    if (method === 'getWebhookInfo') return new Response(JSON.stringify({ ok: true, result: { url: '' } }));
    if (method === 'getUpdates') return new Response(JSON.stringify({ ok: true, result: queue.splice(0) }));
    if (method === 'sendMessage') {
      if (opts.failSend) return new Response(JSON.stringify({ ok: false, description: 'synthetic 500' }), { status: 500 });
      const b = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
      sent.push({ channel: 'telegram', method, target: String(b.chat_id), text: b.text });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }));
    }
    if (u.includes('/messages')) {
      if (opts.failSend) return new Response(JSON.stringify({ error: { code: 190, message: 'synthetic' } }), { status: 400 });
      const b = JSON.parse(init?.body ?? '{}') as { to: string; text: { body: string } };
      sent.push({ channel: 'whatsapp', target: b.to, text: b.text.body });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.9' }] }));
    }
    return new Response(JSON.stringify({ ok: true, result: [] }));
  };
  const channels = new PersonalChannels({ store, runtime, vault, fetchImpl: fn as never,
    relayUrl: () => null, openExternal: async (url) => { opened.push(url); } });
  t.after(async () => { await channels.dispose(); });
  return { store, channels, ch: channels.telegram, sent, opened, calls, queue, dir, runtime, vault };
}

const tgWait = (ms = 8) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function tgUntil(condition: () => boolean | Promise<boolean>, label: string, timeout = 6500): Promise<void> {
  const end = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() >= end) throw new Error(`fixture deadline: ${label}`);
    await tgWait();
  }
}
async function tgLinkUp(fx: ReturnType<typeof tgFixture>, botId: string): Promise<void> {
  await fx.channels.setTelegramToken(TG_TOKEN);
  await fx.channels.bindBot('telegram', botId);
  await tgUntil(() => fx.ch.isRunning(), 'consumer running');
}
async function tgChallenge(fx: ReturnType<typeof tgFixture>): Promise<string> {
  await fx.channels.mintDeepLink();
  const payload = new URL(fx.opened.at(-1)!).searchParams.get('start');
  assert.ok(payload !== null && payload !== '', 'deep link carries the /start payload');
  return payload;
}
async function tgPair(fx: ReturnType<typeof tgFixture>, botId: string): Promise<void> {
  await tgLinkUp(fx, botId);
  const payload = await tgChallenge(fx);
  fx.queue.push(tgUpdate(`/start ${payload}`));
  await tgUntil(() => fx.store.config().channels.telegram.pendingPair !== null, 'pending pair offer');
  await fx.channels.pairConfirm('telegram');
  await tgUntil(
    () => fx.ch.isRunning() && Math.floor(Date.now() / 1000) > (fx.store.config().channels.telegram.local?.pairedAfter ?? 0),
    'paired consumer running past the pairing second',
  );
}

describe('telegram channel — local-bot poll path (Oct-27 redesign)', () => {
  it('unpaired sender is consumed without effect — no data, no turn, no tools, no reply', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgLinkUp(fx, b.id);
    await tgChallenge(fx); // an open pairing window is what lets the unpaired consumer poll
    const u = tgUpdate('give me my trading report', { from: 820002 });
    fx.queue.push(u);
    await tgUntil(() => Number(fx.store.config().channels.telegram.cursor) > u.update_id, 'receipt consumed');
    assert.equal(fx.sent.filter((s) => s.channel === 'telegram').length, 0, 'no outbound reply to a stranger');
    assert.equal((await fx.store.snapshot()).turns.length, 0, 'no turn ever ran');
    assert.equal(fx.store.config().channels.telegram.pendingPair, null);
    await fx.ch.stop();
  });

  it('deep-link offer + desktop confirm binds the owner; foreign senders stay silent', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgPair(fx, b.id);
    const cfg = fx.store.config().channels.telegram;
    assert.equal(cfg.paired?.id, `${TG_OWNER}:${TG_OWNER}`);
    assert.equal(cfg.pendingPair, null);
    assert.equal(cfg.local?.requiredOwnerId, String(TG_OWNER), 'owner identity pinned for any future bot replacement');
    assert.ok(fx.sent.every((s) => s.channel !== 'telegram' || s.target === String(TG_OWNER)),
      'every outbound message so far went to the paired owner only');
    // A different sender in any chat is ignored silently — binding is chat+sender.
    const u = tgUpdate('hi', { from: 820004 });
    fx.queue.push(u);
    await tgUntil(() => Number(fx.store.config().channels.telegram.cursor) > u.update_id, 'foreign text consumed');
    assert.equal(fx.sent.filter((s) => s.channel === 'telegram' && s.target === '820004').length, 0,
      'no reply ever leaves for a foreign sender');
    assert.equal((await fx.store.snapshot()).turns.length, 0);
    await fx.ch.stop();
  });

  it('/start payload offers pending identity; consumed or wrong payloads never bind', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgLinkUp(fx, b.id);
    const payload = await tgChallenge(fx);
    fx.queue.push(tgUpdate(`/start ${payload}`));
    await tgUntil(() => fx.store.config().channels.telegram.pendingPair !== null, 'pending identity offered');
    let cfg = fx.store.config().channels.telegram;
    assert.equal(cfg.pendingPair?.candidateId, `${TG_OWNER}:${TG_OWNER}`);
    assert.equal(cfg.paired, null, 'bearer material alone never binds — desktop confirm required');
    assert.equal(cfg.pairingLink, null, 'payload consumed — one-shot');
    assert.match(String(fx.sent.at(-1)!.text), /confirm/i, 'confirm hint goes to the offered chat');
    assert.equal(String(fx.sent.at(-1)!.target), String(TG_OWNER));

    // Replayed payload from a different sender is dead — it cannot re-offer.
    const replay = tgUpdate(`/start ${payload}`, { from: 820002 });
    fx.queue.push(replay);
    await tgUntil(() => Number(fx.store.config().channels.telegram.cursor) > replay.update_id, 'replay consumed');
    cfg = fx.store.config().channels.telegram;
    assert.equal(cfg.pendingPair?.candidateId, `${TG_OWNER}:${TG_OWNER}`, 'consumed payload cannot re-offer');
    assert.equal(cfg.paired, null);

    // A wrong payload is consumed silently — no binding, no denial, no pending change.
    const wrong = tgUpdate('/start ml_dead_wrong', { from: 820003 });
    fx.queue.push(wrong);
    await tgUntil(() => Number(fx.store.config().channels.telegram.cursor) > wrong.update_id, 'wrong payload consumed');
    cfg = fx.store.config().channels.telegram;
    assert.equal(cfg.pendingPair?.candidateId, `${TG_OWNER}:${TG_OWNER}`);
    assert.equal(cfg.paired, null);
    await fx.ch.stop();
  });

  it('host-minted pairing codes are inert on the local-bot adapter — they never bind', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgLinkUp(fx, b.id);
    await tgChallenge(fx);
    await fx.store.mintPairingCode('telegram', '111111', new Date(Date.now() + 60_000).toISOString());
    const u = tgUpdate('111111', { from: 820003 });
    fx.queue.push(u);
    await tgUntil(() => Number(fx.store.config().channels.telegram.cursor) > u.update_id, 'code text consumed');
    assert.equal(fx.store.config().channels.telegram.pendingPair, null, 'a minted code is not a binding path');
    assert.equal(fx.store.config().channels.telegram.paired, null);
    assert.equal(fx.sent.filter((s) => s.channel === 'telegram').length, 0);
    await fx.ch.stop();
  });

  it('an expired pairing window fails closed — the consumer stops and nothing binds', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgLinkUp(fx, b.id);
    await tgChallenge(fx);
    const past = new Date(Date.now() - 1000).toISOString();
    await fx.store.updateChannel('telegram', (c) => {
      if (c.pairingLink) c.pairingLink.expiresAt = past;
      if (c.local) c.local.pairExpiresAt = past;
    });
    await tgUntil(() => !fx.ch.isRunning(), 'consumer stopped after expiry');
    const cfg = fx.store.config().channels.telegram;
    assert.equal(cfg.lastError, 'telegram-pairing-expired');
    assert.equal(cfg.enabled, false, 'fatal pairing failure disables the channel');
    assert.equal(cfg.paired, null);
    assert.equal(cfg.pendingPair, null);
  });

  it('channel-disabled never polls and never dispatches', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await fx.vault.store('tgabcdefghijabcdefghij', TG_TOKEN);
    await fx.store.updateChannel('telegram', (c) => {
      c.enabled = false; c.transport = 'direct'; c.botId = b.id;
      c.local = tgLocal();
      c.paired = { id: `${TG_OWNER}:${TG_OWNER}`, label: 'Owner', pairedAt: 'x' };
    });
    fx.ch.start();
    await tgWait(40);
    assert.equal(fx.ch.isRunning(), false, 'disabled channel never starts a consumer');
    assert.equal(fx.calls.filter((m) => m === 'getUpdates' || m === 'getMe').length, 0, 'no Bot API traffic while disabled');
    assert.equal(fx.sent.length, 0);
    assert.equal((await fx.store.snapshot()).turns.length, 0);
  });

  it('paired owner text runs exactly one turn; the reply lands on the paired chat only', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgPair(fx, b.id);
    fx.queue.push(tgUpdate('remember that my favorite color is blue'));
    await tgUntil(
      () => fx.sent.some((s) => s.channel === 'telegram' && /remember/i.test(String(s.text))),
      'assistant reply sent',
    );
    const replies = fx.sent.filter((s) => s.channel === 'telegram' && /remember/i.test(String(s.text)));
    assert.equal(replies.length, 1);
    assert.equal(replies[0]!.target, String(TG_OWNER), 'bounded: the paired chat is the only possible target');
    await fx.ch.stop();
  });

  it('reaction-only ack stores a local muxbot reaction — no remote message is sent', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgPair(fx, b.id);
    const before = fx.sent.filter((s) => s.channel === 'telegram').length;
    const u = tgUpdate('ok');
    fx.queue.push(u);
    await tgUntil(async () => {
      const conv = await fx.store.detail(b.id);
      const m = conv.messages.find((x) => x.role === 'user' && x.text === 'ok');
      return (m?.reactions ?? []).some((r) => r.actor === 'muxbot' && r.emoji === '👍');
    }, 'local reaction landed');
    assert.equal(fx.sent.filter((s) => s.channel === 'telegram').length, before,
      'the reaction-only outcome sends no remote message');
    await fx.ch.stop();
  });

  it('/stop with no admitted task gets a truthful empty-state reply', async (t) => {
    const fx = tgFixture(t);
    const b = await bot(fx.store);
    await tgPair(fx, b.id);
    const u = tgUpdate('/stop');
    fx.queue.push(u);
    await tgUntil(
      () => fx.sent.some((s) => s.channel === 'telegram' && /no telegram task is active/i.test(String(s.text))),
      'empty-state stop reply',
    );
    await fx.ch.stop();
  });
});

// ── WhatsApp adapter (official Cloud API contract) ─────────────────────────
function waFixture(opts: { token?: string; secret?: string; verify?: string } = {}) {
  const { store, dir } = make();
  const sent: Record<string, unknown>[] = [];
  const runtime = runtimeFor(store, dir, { mail: null, web: null, files: null, webEnabled: () => false });
  const fn = async (url: string | URL | Request, init?: { body?: string }) => {
    const u = String(url);
    if (init?.body) sent.push(JSON.parse(init.body) as Record<string, unknown>);
    if (u.includes('fields=display_phone_number')) return new Response(JSON.stringify({ display_phone_number: '+15550100' }));
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }));
  };
  const ch = new WhatsAppChannel({
    store,
    runtime,
    accessToken: async () => opts.token ?? 'EAAG-fake',
    appSecret: async () => opts.secret ?? 'app-secret-1',
    verifyToken: async () => opts.verify ?? 'verify-me',
    cfg: () => store.config().channels.whatsapp,
    saveCfg: (fn2) => store.updateChannel('whatsapp', fn2 as never),
    setError: async () => undefined,
    fetchImpl: fn as never,
  });
  return { store, ch, sent, dir };
}

describe('whatsapp channel — official Cloud API contract', () => {
  it('webhook GET verification returns the challenge only on token match', async () => {
    const { ch } = waFixture();
    assert.equal(await ch.verifyWebhook({ mode: 'subscribe', token: 'verify-me', challenge: 'CHAL-1' }), 'CHAL-1');
    assert.equal(await ch.verifyWebhook({ mode: 'subscribe', token: 'wrong', challenge: 'CHAL-1' }), null);
    assert.equal(await ch.verifyWebhook({ mode: 'unsubscribe', token: 'verify-me', challenge: 'X' }), null);
  });

  it('X-Hub-Signature-256 validated via app secret — constant-time, refused when missing', async () => {
    const { ch } = waFixture({ secret: 's3cret-app' });
    const body = '{"entry":[]}';
    const { createHmac } = await import('node:crypto');
    const sig = `sha256=${createHmac('sha256', 's3cret-app').update(body).digest('hex')}`;
    assert.equal(await ch.validSignature(body, sig), true);
    assert.equal(await ch.validSignature(body, sig.replace('a', 'b')), false);
    assert.equal(await ch.validSignature(body, 'sha256=zz'), false);
    const bare = new WhatsAppChannel({
      store: make().store,
      runtime: runtimeFor(make().store, tmpdir()),
      accessToken: async () => 't',
      appSecret: async () => null,
      verifyToken: async () => 'v',
      cfg: () => make().store.config().channels.whatsapp,
      saveCfg: async () => undefined,
      setError: async () => undefined,
    });
    assert.equal(await bare.validSignature(body, sig), false, 'no secret → always refuse');
  });

  it('webhook payload parsing extracts only text messages with bounded fields', async () => {
    const { ch } = waFixture();
    const body = {
      entry: [{ changes: [{ value: {
        contacts: [{ wa_id: '15551234', profile: { name: 'Ada' } }],
        messages: [
          { id: 'wamid.A', from: '15551234', type: 'text', text: { body: 'hello' } },
          { id: 'wamid.B', from: '15551234', type: 'image', image: { id: 'x' } },
          { id: 'wamid.C', from: '15551234', type: 'text', text: { body: '   ' } },
        ],
      } }] }],
    };
    const msgs = ch.parseWebhookMessages(body);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.senderLabel, 'Ada');
    assert.equal(msgs[0]!.text, 'hello');
  });

  it('pairing code → owner bound → reaction-only outcome maps to official reaction message', async () => {
    const { store, ch, sent } = waFixture();
    const b = await bot(store);
    await store.updateChannel('whatsapp', (c) => { c.enabled = true; c.botId = b.id; c.phoneNumberId = '12345'; });
    await store.mintPairingCode('whatsapp', '654321', new Date(Date.now() + 60_000).toISOString());
    await ch.handleInbound({ waId: '15551234', messageId: 'w1', senderLabel: 'Ada', text: '654321' });
    assert.equal(store.config().channels.whatsapp.paired?.id, '15551234');
    assert.equal(sent.at(-1)!.type, 'text');

    await ch.handleInbound({ waId: '15551234', messageId: 'w2', senderLabel: 'Ada', text: 'ok' });
    const reaction = sent.find((s) => s.type === 'reaction');
    assert.ok(reaction, 'official reaction message payload used');
    assert.deepEqual(reaction!.reaction, { message_id: 'w2', emoji: '👍' });
    const conv = await store.detail(b.id);
    assert.equal(conv.messages.filter((m) => m.role === 'assistant').length, 0, 'no text row for reaction-only');
  });

  it('unpaired senders are denied; webhook dedupe drops repeats; disabled drops all', async () => {
    const { store, ch, sent } = waFixture();
    const b = await bot(store);
    await store.updateChannel('whatsapp', (c) => { c.enabled = true; c.botId = b.id; (c as { phoneNumberId: string | null }).phoneNumberId = '12345'; });
    await ch.handleInbound({ waId: '999', messageId: 'x1', senderLabel: 'Stranger', text: 'show my files' });
    const denial = sent.at(-1)!.text as { body?: string } | undefined;
    assert.match(String(denial?.body ?? ''), /not paired/i);
    assert.equal((await store.snapshot()).turns.length, 0);
    // same message id again → dedupe, no second denial
    const n = sent.length;
    await ch.handleInbound({ waId: '999', messageId: 'x1', senderLabel: 'Stranger', text: 'show my files' });
    assert.equal(sent.length, n);
  });
});

// ── Namespace isolation + config heal ───────────────────────────────────────
describe('personal namespace + config', () => {
  it('channel turns carry Personal channel tags — no other store is touched by construction', async () => {
    const { store, disk } = make();
    const b = await bot(store);
    await store.beginTurn({
      botId: b.id, text: 'hi from tg', clientRequestId: 'c1', source: 'chat',
      channel: { channel: 'telegram', externalMessageId: '42', senderLabel: 'Owner', replyTarget: '555' },
    });
    const d = await disk();
    const msg = d.conversations.find((c) => c.botId === b.id)!.messages[0]!;
    assert.equal(msg.channel?.channel, 'telegram');
    assert.equal(msg.channel?.replyTarget, '555');
    const turn = d.turns[0]!;
    assert.equal(turn.channel?.channel, 'telegram');
  });

  it('legacy persisted data heals config defaults (files off, channels off, web on)', async () => {
    const { store } = make();
    // The blank config was already healed in; prove the defaults.
    const cfg = store.config();
    assert.equal(cfg.web.enabled, true);
    assert.equal(cfg.files.enabled, false);
    assert.equal(cfg.files.roots.length, 0);
    assert.equal(cfg.channels.telegram.enabled, false);
    assert.equal(cfg.channels.whatsapp.enabled, false);
  });

  it('markDelivery records channel delivery state on assistant messages', async () => {
    const { store, disk } = make();
    const b = await bot(store);
    const { turn } = await store.beginTurn({ botId: b.id, text: 'hi', clientRequestId: 'dv1', source: 'chat' });
    await store.appendAssistant(b.id, 'reply', turn.id, null, null);
    const conv = await store.detail(b.id);
    const assistant = conv.messages.find((m) => m.role === 'assistant')!;
    await store.markDelivery(b.id, assistant.id, { channel: 'telegram', target: '555', state: 'sent', externalId: '77', at: new Date().toISOString() });
    const d = await disk();
    const m = d.conversations.find((c) => c.botId === b.id)!.messages.find((x) => x.id === assistant.id)!;
    assert.equal(m.delivery?.state, 'sent');
    assert.equal(m.delivery?.channel, 'telegram');
  });
});

// ── Explicit desktop → paired-channel delivery ──────────────────────────────
// The renderer supplies only {channel, botId, messageId}; the host resolves
// the stored message text and the paired peer itself — no arbitrary payload
// or target can cross the bridge. The epoch guard requires the delivery-time
// config to match a live local-bot session exactly, so pairTelegram() builds
// one through the same config/vault surfaces the product uses. Vault is
// in-memory; provider calls faked.
function deliverFixture(t: TestContext, opts: { failSend?: boolean } = {}) {
  const fx = tgFixture(t, opts);
  const pairTelegram = async (botId: string) => {
    await fx.vault.store('tgabcdefghijabcdefghij', TG_TOKEN);
    await fx.store.updateChannel('telegram', (c) => {
      c.enabled = true; c.transport = 'direct'; c.botId = botId;
      c.local = tgLocal();
      c.paired = { id: `${TG_OWNER}:${TG_OWNER}`, label: 'Owner', pairedAt: 'x' };
    });
    fx.ch.start();
    await tgUntil(() => fx.calls.includes('getUpdates'), 'telegram session established');
  };
  return { ...fx, pairTelegram };
}

async function assistantMessage(store: PersonalStore, b: PersonalBot, text = 'report body') {
  const { turn } = await store.beginTurn({ botId: b.id, text: 'hi', clientRequestId: `dv-${text.length}`, source: 'chat' });
  await store.appendAssistant(b.id, text, turn.id, null, null);
  const conv = await store.detail(b.id);
  return conv.messages.find((m) => m.role === 'assistant')!;
}

describe('explicit desktop → paired-channel delivery', () => {
  it('no paired owner → channel-setup-required, nothing sent, nothing stamped', async (t) => {
    const { store, channels, sent } = deliverFixture(t);
    const b = await bot(store);
    const msg = await assistantMessage(store, b);
    await assert.rejects(
      () => channels.deliverMessage('telegram', b.id, msg.id),
      (e) => e instanceof PersonalValidationError && e.code === 'channel-setup-required',
    );
    assert.equal(sent.length, 0);
    assert.equal((await store.detail(b.id)).messages.find((m) => m.id === msg.id)!.delivery, undefined);
  });

  it('paired telegram owner: stored text goes to the paired chat only; delivery stamps sent', async (t) => {
    const { store, channels, sent, pairTelegram } = deliverFixture(t);
    const b = await bot(store);
    await pairTelegram(b.id);
    const msg = await assistantMessage(store, b, 'invoice total is 42');
    const res = await channels.deliverMessage('telegram', b.id, msg.id);
    assert.equal(res.sent, true);
    const tgSends = sent.filter((s) => s.channel === 'telegram');
    assert.equal(tgSends.length, 1);
    assert.equal(tgSends[0]!.target, String(TG_OWNER), 'bounded: paired chat id only — never arbitrary');
    assert.equal(tgSends[0]!.text, 'invoice total is 42', 'host resolved the stored text');
    const stamped = (await store.detail(b.id)).messages.find((m) => m.id === msg.id)!;
    assert.equal(stamped.delivery?.state, 'sent');
    assert.equal(stamped.delivery?.channel, 'telegram');
    assert.equal(stamped.delivery?.target, String(TG_OWNER));
  });

  it('legacy Google history stays local on explicit Telegram forwarding and transport retries', async (t) => {
    const { store, channels, sent, pairTelegram } = deliverFixture(t);
    const b = await bot(store);
    await pairTelegram(b.id);
    const msg = await assistantMessage(store, b, 'synthetic earlier evidence');
    const data = await store.load();
    data.conversations.find(c=>c.botId===b.id)!.messages.find(m=>m.id===msg.id)!.localOnlyHistory='legacy-google';
    data.turns.find(row=>row.id===msg.turnId)!.localOnlyHistory='legacy-google';
    await assert.rejects(channels.deliverMessage('telegram', b.id, msg.id), /only on this device/);
    await (channels.telegramRelay as unknown as {deliverResult(b:string,t:string,c:string,active:()=>boolean):Promise<void>}).deliverResult(b.id,msg.turnId!,'fixture',()=>true);
    await (channels.whatsapp as unknown as {deliverResult(b:string,t:string,c:string):Promise<void>}).deliverResult(b.id,msg.turnId!,'fixture');
    assert.equal(sent.length,0);
    assert.equal((await store.detail(b.id)).messages.find(m=>m.id===msg.id)!.text,'synthetic earlier evidence');
  });

  it('paired whatsapp owner: delivers to the paired wa_id via the official payload', async (t) => {
    const { store, channels, sent, vault } = deliverFixture(t);
    await vault.store('whatsapptoken', 'EAAG-fake-token');
    const b = await bot(store);
    await store.updateChannel('whatsapp', (c) => {
      c.enabled = true;
      c.botId = b.id;
      c.paired = { id: '15551234', label: 'Ada', pairedAt: 'x' };
      (c as { phoneNumberId: string | null }).phoneNumberId = '12345';
    });
    const msg = await assistantMessage(store, b, 'weekly report ready');
    await channels.deliverMessage('whatsapp', b.id, msg.id);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.channel, 'whatsapp');
    assert.equal(sent[0]!.target, '15551234');
    assert.equal(sent[0]!.text, 'weekly report ready');
    assert.equal((await store.detail(b.id)).messages.find((m) => m.id === msg.id)!.delivery?.state, 'sent');
  });

  it('unknown message → not-found; an unverifiable send stamps uncertain honestly', async (t) => {
    const { store, channels, sent, pairTelegram } = deliverFixture(t);
    const b = await bot(store);
    await pairTelegram(b.id);
    await assert.rejects(
      () => channels.deliverMessage('telegram', b.id, 'missing-msg'),
      (e) => e instanceof PersonalValidationError && e.code === 'not-found',
    );
    assert.equal(sent.filter((s) => s.channel === 'telegram').length, 0);

    await channels.dispose(); // release the one-consumer-per-bot slot before the next fixture
    const failing = deliverFixture(t, { failSend: true });
    const fb = await bot(failing.store);
    await failing.pairTelegram(fb.id);
    const fmsg = await assistantMessage(failing.store, fb);
    await assert.rejects(
      () => failing.channels.deliverMessage('telegram', fb.id, fmsg.id),
      (e) => e instanceof PersonalValidationError && e.code === 'delivery-uncertain',
    );
    assert.equal(
      (await failing.store.detail(fb.id)).messages.find((m) => m.id === fmsg.id)!.delivery?.state,
      'uncertain',
      'a 500 proves nothing about delivery — never stamped sent or failed',
    );
  });
});

// ── Feed + scholar lanes (T07-C/E) ──────────────────────────────────────────
const RSS_XML = `<?xml version="1.0"?><rss version="2.0"><channel><title>Dev News</title>
<item><title>Release One</title><link>https://news.example/one</link><pubDate>Mon, 06 Oct 2026 10:00:00 GMT</pubDate></item>
<item><title><![CDATA[Release Two &amp; more]]></title><link>https://news.example/two</link><pubDate>Tue, 07 Oct 2026 09:00:00 GMT</pubDate></item>
<item><title>Release One</title><link>https://news.example/one</link><pubDate>dup</pubDate></item>
</channel></rss>`;
const ATOM_XML = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Feed</title>
<entry><title>Entry A</title><link href="https://a.example/x"/><published>2026-10-07T08:00:00Z</published></entry>
<entry><title>Entry B</title><link href="https://a.example/y"/><updated>2026-10-07T09:00:00Z</updated></entry>
</feed>`;
const CROSSREF_JSON = {
  message: { items: [
    { DOI: '10.1234/abc', title: ['Attention Is All You Need'], author: [{ given: 'A', family: 'Vaswani' }, { given: 'N', family: 'Shazeer' }], issued: { 'date-parts': [[2017]] }, 'container-title': ['NeurIPS'], type: 'proceedings-article' },
    { DOI: '10.5555/xyz', title: ['BERT'], author: [{ given: 'J', family: 'Devlin' }], issued: { 'date-parts': [[2019]] }, 'container-title': ['NAACL'], type: 'proceedings-article' },
  ] },
};

describe('personal feed lane (T07-C)', () => {
  it('parses RSS items — title/link/date, deduped, bounded', async () => {
    const { requestImpl, resolveImpl } = fakeWeb({ 'news.example': { body: RSS_XML, headers: { 'content-type': 'application/rss+xml' } } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const b = await bot(make().store);
    const out = await dispatchPersonalCapability({ kind: 'feed', url: 'https://news.example/rss.xml' }, b, { mail: null, web, files: null }, { webEnabled: true });
    const feedData = out.data as { feed: { title: string }; items: { title: string; url: string; date: string | null }[] };
    assert.equal(feedData.feed.title, 'Dev News');
    assert.equal(feedData.items.length, 2, 'dup item removed');
    assert.match(out.render, /Release One/);
    assert.match(out.render, /Release Two & more/, 'CDATA decoded');
    assert.equal(out.tool, 'feed_read');
  });

  it('parses Atom entries — link href + published/updated dates', async () => {
    const { requestImpl, resolveImpl } = fakeWeb({ 'a.example': { body: ATOM_XML, headers: { 'content-type': 'application/atom+xml' } } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const b = await bot(make().store);
    const out = await dispatchPersonalCapability({ kind: 'feed', url: 'https://a.example/feed' }, b, { mail: null, web, files: null }, { webEnabled: true });
    const feedData = out.data as { feed: { title: string }; items: { url: string }[] };
    assert.equal(feedData.feed.title, 'Atom Feed');
    assert.equal(feedData.items.length, 2);
    assert.equal(feedData.items[0]!.url, 'https://a.example/x');
  });

  it('empty feed and disabled web fail honestly', async () => {
    const { requestImpl, resolveImpl } = fakeWeb({ 'empty.example': { body: '<rss><channel><title>T</title></channel></rss>', headers: { 'content-type': 'application/rss+xml' } } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const b = await bot(make().store);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'feed', url: 'https://empty.example/f' }, b, { mail: null, web, files: null }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'FEED_EMPTY');
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'feed', url: 'https://empty.example/f' }, b, { mail: null, web, files: null }, { webEnabled: false }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'WEB_DISABLED');
  });

  it('routes feed URLs to the feed lane, not the HTML fetcher', () => {
    assert.deepEqual(detectPersonalCapability('read this feed https://x.example/rss.xml'), { kind: 'feed', url: 'https://x.example/rss.xml' });
    assert.deepEqual(detectPersonalCapability('fetch https://x.example/feed.rss'), { kind: 'feed', url: 'https://x.example/feed.rss' });
    assert.equal(detectPersonalCapability('fetch https://x.example/article.html')?.kind, 'web-fetch', 'normal pages still hit web-fetch');
  });
});

describe('personal scholar lane (T07-E)', () => {
  it('returns bounded bibliographic records with DOI links', async () => {
    const { requestImpl, resolveImpl, calls } = fakeWeb({ 'api.crossref.org': { body: JSON.stringify(CROSSREF_JSON), headers: { 'content-type': 'application/json' } } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const b = await bot(make().store);
    const out = await dispatchPersonalCapability({ kind: 'scholar', query: 'attention transformer' }, b, { mail: null, web, files: null }, { webEnabled: true });
    const data = out.data as { items: unknown[] };
    assert.equal(data.items.length, 2);
    assert.match(calls[0]!.url, /api\.crossref\.org\/works/);
    assert.match(out.render, /10\.1234\/abc/);
    assert.match(out.render, /Metadata only/, 'honest about no full text');
  });

  it('unparseable response fails honestly', async () => {
    const { requestImpl, resolveImpl } = fakeWeb({ 'api.crossref.org': { body: 'not json{{', headers: { 'content-type': 'application/json' } } });
    const web = createPersonalWebTools({ requestImpl, resolveImpl });
    const b = await bot(make().store);
    await assert.rejects(
      () => dispatchPersonalCapability({ kind: 'scholar', query: 'x' }, b, { mail: null, web, files: null }, { webEnabled: true }),
      (e) => e instanceof PersonalCapabilityError && e.code === 'SCHOLAR_PARSE');
  });

  it('routes explicit scholarly asks; "research" alone stays out', () => {
    assert.equal(detectPersonalCapability('find the paper about transformers')?.kind, 'scholar');
    assert.equal(detectPersonalCapability('who wrote the BERT paper')?.kind, 'scholar');
    assert.notEqual(detectPersonalCapability('research the market')?.kind, 'scholar');
  });
});

// ── Memory + progress lanes (T09/T05) ───────────────────────────────────────
describe('personal memory + progress lanes', () => {
  it('detects remember/forget/list in EN and AR', () => {
    assert.deepEqual(detectPersonalCapability('remember that I prefer short answers'), { kind: 'remember', note: 'I prefer short answers' });
    assert.equal(detectPersonalCapability('تذكر أني أحب القهوة')?.kind, 'remember');
    assert.deepEqual(detectPersonalCapability('forget everything'), { kind: 'forget', query: null });
    assert.equal(detectPersonalCapability('forget the coffee preference')?.kind, 'forget');
    assert.equal(detectPersonalCapability('forget it'), null, 'casual dismissal is never a wipe');
    assert.equal(detectPersonalCapability('what do you remember')?.kind, 'memory-list');
    assert.equal(detectPersonalCapability('ماذا تتذكر')?.kind, 'memory-list');
    assert.equal(detectPersonalCapability('وين وصلت؟')?.kind, 'progress-ask');
    assert.equal(detectPersonalCapability("what's the progress?")?.kind, 'progress-ask');
    assert.equal(detectPersonalCapability('how is my day'), null, 'ordinary chat untouched');
  });

  it('remember → persist → forget → gone; notes stay per-bot', async () => {
    const { store, dir } = make();
    const b = await bot(store, 'Memo');
    const b2 = await bot(store, 'Other');
    const runtime = runtimeFor(store, dir, { mail: null, web: null, files: null, webEnabled: () => false });
    const say = async (botId: string, text: string, reqId: string) => {
      const { turn } = await store.beginTurn({ botId, text, clientRequestId: reqId, source: 'chat' });
      await runtime.run(turn.id);
      const conv = await store.detail(botId);
      return conv.messages.filter((m) => m.role === 'assistant').at(-1)!.text;
    };
    assert.match(await say(b.id, 'remember that my favorite color is blue', 'r1'), /I'll remember/);
    const after1 = await store.detail(b.id);
    assert.deepEqual(after1.bot.memoryNotes, ['my favorite color is blue'], 'persisted on the bot');
    assert.equal((await store.detail(b2.id)).bot.memoryNotes.length, 0, 'never leaks across bots');
    assert.match(await say(b.id, 'what do you remember', 'r2'), /favorite color is blue/);
    assert.match(await say(b.id, 'forget favorite color', 'r3'), /Forgot 1 note/);
    assert.equal((await store.detail(b.id)).bot.memoryNotes.length, 0);
    assert.match(await say(b.id, 'what do you remember', 'r4'), /nothing remembered/i);
    await say(b.id, 'remember that a', 'r5');
    await say(b.id, 'remember that b', 'r6');
    assert.match(await say(b.id, 'forget everything', 'r7'), /Forgot all 2 notes/);
  });

  it('progress-ask renders the previous turn outcome truthfully', async () => {
    const { store, dir } = make();
    const b = await bot(store, 'Prog');
    const runtime = runtimeFor(store, dir, { mail: null, web: null, files: null, webEnabled: () => false });
    const say = async (text: string, reqId: string) => {
      const { turn } = await store.beginTurn({ botId: b.id, text, clientRequestId: reqId, source: 'chat' });
      await runtime.run(turn.id);
      const conv = await store.detail(b.id);
      return conv.messages.filter((m) => m.role === 'assistant').at(-1)!.text;
    };
    assert.match(await say('what is the progress', 'p1'), /no task record/i);
    await say('remember that x', 'p2');
    assert.match(await say('وين وصلت؟', 'p3'), /Last task: Done/);
  });
});
