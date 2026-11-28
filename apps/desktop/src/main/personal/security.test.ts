// Personal connectivity security remediation tests (F-01 / F-02).
// F-01: Windows junction/symlink/reparse containment for walk/list/search —
// authority is the canonical real target, not the lexical child path.
// F-02: web DNS/private-target/rebinding defense — every resolved address
// must be public, the dial is pinned to the validated set, and every
// redirect hop re-runs the full validation. All probes are deterministic
// local fixtures; no external network or credentials.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPersonalLocalFiles, canonicalRootPath } from './local-files.js';
import { createPersonalWebTools, isPrivateAddress, type PersonalWebRequest, type PersonalWebResolve } from './web.js';
import { PersonalCapabilityError } from './capabilities.js';
import type { PersonalFileRoot } from '../../personal/contracts.js';

// ── F-01 fixtures ────────────────────────────────────────────────────────────
function filesFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'f01-sec-'));
  const root = join(dir, 'Approved');
  const outside = join(dir, 'Outside');
  mkdirSync(join(root, 'sub', 'deep'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, 'ok.txt'), 'ordinary note inside root');
  writeFileSync(join(root, 'sub', 'deep', 'nested.txt'), 'deep note MARKER-IN');
  writeFileSync(join(outside, 'notes-outside.txt'), 'MARKER-ESCAPE private filing notes');
  writeFileSync(join(outside, 'deeper.txt'), 'MARKER-DEEP escapee');
  const roots = [{ id: 'r1', path: root, label: 'Approved', addedAt: 'x' } satisfies PersonalFileRoot];
  const files = createPersonalLocalFiles({ roots: () => roots, enabledFlag: () => true });
  return { dir, root, outside, files, roots };
}

function tryLink(target: string, link: string, type: 'junction' | 'dir' | 'file'): boolean {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch {
    return false; // privilege-limited host (dir/file symlinks need dev mode)
  }
}

describe('F-01 — local files canonical containment', () => {
  it('safe regular child file stays readable/listable/searchable', async () => {
    const { files, root } = filesFixture();
    assert.equal((await files.read(join(root, 'ok.txt'))).text, 'ordinary note inside root');
    assert.ok((await files.list('ok.txt')).some((e) => e.name === 'ok.txt'));
    assert.ok((await files.search('ordinary')).length >= 1);
  });

  it('safe nested directory descendants are allowed', async () => {
    const { files } = filesFixture();
    const m = await files.search('MARKER-IN');
    assert.equal(m.length, 1);
    assert.ok(m[0]!.path.endsWith('nested.txt'));
  });

  it('../ escape in read is denied', async () => {
    const { files, root } = filesFixture();
    await assert.rejects(() => files.read(join(root, '..', 'Outside', 'notes-outside.txt')), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DENIED');
  });

  it('directory junction inside root → outside target is not traversed or listed', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(outside, join(root, 'evil-link'), 'junction')) return t.skip('junction creation unavailable');
    const list = await files.list(null);
    assert.ok(list.every((e) => !e.path.toLowerCase().includes('evil-link')), 'junction name must not appear');
    assert.ok(list.some((e) => e.name === 'ok.txt'), 'safe entries still listed');
  });

  it('directory junction → outside target leaks nothing to search', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(outside, join(root, 'evil-link'), 'junction')) return t.skip('junction creation unavailable');
    for (const q of ['MARKER-ESCAPE', 'MARKER-DEEP', 'notes-outside']) {
      const m = await files.search(q);
      assert.equal(m.length, 0, `search '${q}' must not reach outside content`);
    }
  });

  it('directory symlink inside root → outside target is denied', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(outside, join(root, 'evil-dlink'), 'dir')) return t.skip('dir symlink requires privilege');
    assert.equal((await files.search('MARKER-ESCAPE')).length, 0);
    assert.ok((await files.list(null)).every((e) => !e.path.toLowerCase().includes('evil-dlink')));
  });

  it('file symlink inside root → outside target is denied', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(join(outside, 'notes-outside.txt'), join(root, 'evil-file.txt'), 'file')) return t.skip('file symlink requires privilege');
    assert.equal((await files.search('MARKER-ESCAPE')).length, 0);
    await assert.rejects(() => files.read(join(root, 'evil-file.txt')), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_DENIED');
  });

  it('junction → in-root target remains allowed (links are not banned blindly)', async (t) => {
    const { files, root } = filesFixture();
    if (!tryLink(join(root, 'sub'), join(root, 'inner-link'), 'junction')) return t.skip('junction creation unavailable');
    const m = await files.search('MARKER-IN');
    assert.ok(m.length >= 1, 'in-root junction target content searchable');
  });

  it('nested junction several levels deep → outside target denied', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(outside, join(root, 'sub', 'deep', 'nested-link'), 'junction')) return t.skip('junction creation unavailable');
    assert.equal((await files.search('MARKER-ESCAPE')).length, 0);
    assert.ok((await files.list(null)).every((e) => !e.path.toLowerCase().includes('nested-link')));
  });

  it('reparse cycle (junction back to root) is bounded — no loop', async (t) => {
    const { files, root } = filesFixture();
    if (!tryLink(root, join(root, 'sub', 'loop'), 'junction')) return t.skip('junction creation unavailable');
    const list = await files.list(null); // must terminate
    assert.ok(list.some((e) => e.name === 'ok.txt'));
  });

  it('removed/unreachable root fails closed', async () => {
    const { files, roots, root } = filesFixture();
    rmSync(root, { recursive: true, force: true });
    assert.equal(roots.length, 1); // config still holds the root…
    await assert.rejects(() => files.list(null), (e) => e instanceof PersonalCapabilityError && e.code === 'FILES_NO_ROOTS');
    await assert.rejects(() => files.read(join(root, 'ok.txt')), (e) => e instanceof PersonalCapabilityError);
  });

  it('drive roots are refused as approved roots', async () => {
    assert.equal(await canonicalRootPath('C:\\'), null);
    assert.equal(await canonicalRootPath('C:/'), null);
  });

  it('escaped content never reaches search results (walk does not descend)', async (t) => {
    const { files, root, outside } = filesFixture();
    if (!tryLink(outside, join(root, 'evil-link'), 'junction')) return t.skip('junction creation unavailable');
    const names = (await files.list(null)).map((e) => e.path);
    assert.ok(names.every((p) => !p.toLowerCase().includes('outside')), 'no outside path in listing');
    assert.equal((await files.search('private filing')).length, 0);
    // And the junction itself is not even named as a directory entry.
    assert.ok(names.every((p) => !p.toLowerCase().includes('evil-link')));
  });
});

// ── F-02 fixtures ────────────────────────────────────────────────────────────
const PUBLIC_IP = '93.184.216.34';

/** requestImpl that records every attempted request; routes by URL substring. */
function fakeRequest(routes: Record<string, { status?: number; body?: string; headers?: Record<string, string> }>) {
  const calls: { url: string; dialed?: string[] }[] = [];
  const impl: PersonalWebRequest = async (url, opts) => {
    const rec: { url: string; dialed?: string[] } = { url: url.toString() };
    // Exercise the pinned lookup exactly like the socket layer would.
    const dialed = await new Promise<{ address: string; family: number }[]>((res, rej) =>
      opts.lookup(url.hostname, { all: true }, (e, a) => (e ? rej(e) : res(a as { address: string; family: number }[]))),
    );
    rec.dialed = dialed.map((d) => d.address);
    calls.push(rec);
    for (const [pat, route] of Object.entries(routes)) {
      if (rec.url.includes(pat)) {
        return new Response(route.body ?? '<html><title>t</title>ok</html>', {
          status: route.status ?? 200,
          headers: route.headers ?? { 'content-type': 'text/html' },
        });
      }
    }
    return new Response('nf', { status: 404 });
  };
  return { impl, calls };
}

const deny = async (p: Promise<unknown>, code: string) =>
  assert.rejects(() => p, (e) => e instanceof PersonalCapabilityError && e.code === code);

describe('F-02 — web DNS / private-target / rebinding defense', () => {
  it('literal private/local targets are denied', async () => {
    const web = createPersonalWebTools({ resolveImpl: async () => [PUBLIC_IP] });
    for (const bad of ['https://127.0.0.1/', 'https://[::1]/', 'https://192.168.1.1/', 'https://10.1.2.3/', 'https://169.254.169.254/latest/meta-data', 'https://172.16.0.1/', 'http://example.com/', 'file:///c:/windows/system32/config/sam', 'https://localhost./x'])
      await deny(web.fetch(bad), 'WEB_URL_DENIED');
  });

  it('hostname resolving only to a public IP is allowed by policy', async () => {
    const { impl, calls } = fakeRequest({ 'pub.example': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP] });
    const r = await web.fetch('https://pub.example/page');
    assert.ok(r.text.includes('ok'));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.dialed, [PUBLIC_IP]); // socket bound to the validated address
  });

  it('hostname resolving to a private IP is denied before any dial', async () => {
    const { impl, calls } = fakeRequest({ 'rebind.example': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => ['127.0.0.1'] });
    await deny(web.fetch('https://rebind.example/'), 'WEB_URL_DENIED');
    assert.equal(calls.length, 0); // no request was ever attempted
  });

  it('mixed public+private DNS answers fail closed', async () => {
    const { impl, calls } = fakeRequest({ 'mixed.example': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP, '192.168.0.5'] });
    await deny(web.fetch('https://mixed.example/'), 'WEB_URL_DENIED');
    assert.equal(calls.length, 0);
  });

  it('IPv4-mapped IPv6 resolved address is denied', async () => {
    assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateAddress('::ffff:7f00:1'), true);
    assert.equal(isPrivateAddress('::ffff:10.0.0.1'), true);
    assert.equal(isPrivateAddress('fe80::1%eth0'), true);
    assert.equal(isPrivateAddress('fd00::1'), true);
    const { impl, calls } = fakeRequest({ 'v6.example': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => ['::ffff:127.0.0.1'] });
    await deny(web.fetch('https://v6.example/'), 'WEB_URL_DENIED');
    assert.equal(calls.length, 0);
  });

  it('redirect to a private literal is denied', async () => {
    const { impl, calls } = fakeRequest({ 'pub.example': { status: 302, headers: { location: 'https://127.0.0.1/internal' } } });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP] });
    await deny(web.fetch('https://pub.example/redir'), 'WEB_REDIRECT_DENIED'); // cross-origin + private both deny
    assert.equal(calls.length, 1); // the private target was never dialed
  });

  it('redirect to a private-resolving hostname is denied', async () => {
    const { impl, calls } = fakeRequest({ 'pub.example': { status: 302, headers: { location: 'https://internal.example/x' } } });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP] });
    await deny(web.fetch('https://pub.example/redir'), 'WEB_REDIRECT_DENIED');
    assert.equal(calls.length, 1);
  });

  it('every redirect hop revalidates — same-origin hop where DNS flips to private is denied', async () => {
    let resolves = 0;
    const resolveImpl: PersonalWebResolve = async () => {
      resolves += 1;
      return resolves === 1 ? [PUBLIC_IP] : ['127.0.0.1']; // hop 2 re-resolves to private
    };
    const { impl, calls } = fakeRequest({ 'hop.example/a': { status: 302, headers: { location: '/b' } }, 'hop.example/b': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl });
    await deny(web.fetch('https://hop.example/a'), 'WEB_URL_DENIED');
    assert.equal(calls.length, 1); // hop 2 denied BEFORE dialing
    assert.equal(resolves, 2); // resolution re-ran for the hop
  });

  it('redirect chains are bounded', async () => {
    const routes: Record<string, { status?: number; headers?: Record<string, string>; body?: string }> = {};
    for (let i = 0; i < 6; i++) routes[`hop.example/${i}`] = { status: 302, headers: { location: `/${i + 1}` } };
    const { impl } = fakeRequest(routes);
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP] });
    await deny(web.fetch('https://hop.example/0'), 'WEB_REDIRECT_DENIED');
  });

  it('unsupported schemes are denied by construction', async () => {
    const web = createPersonalWebTools({ resolveImpl: async () => [PUBLIC_IP] });
    for (const bad of ['gopher://x/', 'ftp://x/', 'data:text/html,hi', 'javascript:alert(1)'])
      await deny(web.fetch(bad), 'WEB_URL_DENIED');
  });

  it('timeout fails closed as WEB_TIMEOUT', async () => {
    const slow: PersonalWebRequest = (_url, opts) =>
      new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))));
    const web = createPersonalWebTools({ requestImpl: slow, resolveImpl: async () => [PUBLIC_IP], timeoutMs: 25 });
    await deny(web.fetch('https://slow.example/'), 'WEB_TIMEOUT');
  });

  it('response body is byte-capped', async () => {
    const { impl } = fakeRequest({ 'big.example': { body: 'x'.repeat(300 * 1024) } });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl: async () => [PUBLIC_IP] });
    const r = await web.fetch('https://big.example/');
    assert.ok(Buffer.byteLength(r.text) <= 240 * 1024);
  });

  it('DNS rebinding: dial-time lookup cannot escape the validated set', async () => {
    let resolves = 0;
    const resolveImpl: PersonalWebResolve = async () => {
      resolves += 1;
      return resolves === 1 ? [PUBLIC_IP] : ['127.0.0.1']; // attacker "flips" DNS after validation
    };
    const { impl, calls } = fakeRequest({ 'rebind.example': {} });
    const web = createPersonalWebTools({ requestImpl: impl, resolveImpl });
    const r = await web.fetch('https://rebind.example/');
    assert.ok(r.text.length > 0);
    assert.equal(resolves, 1); // resolution ran ONCE — the pin never re-resolves
    assert.deepEqual(calls[0]!.dialed, [PUBLIC_IP]); // dial bound to the validated address only
  });

  it('real loopback fixture: a private-resolving host never opens a socket', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      res.end('secret');
    });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    try {
      const web = createPersonalWebTools({ resolveImpl: async () => ['127.0.0.1'] });
      await deny(web.fetch('https://loopback-real.example/'), 'WEB_URL_DENIED');
      assert.equal(hits, 0); // no connection was attempted to the private target
    } finally {
      server.close();
    }
  });
});
