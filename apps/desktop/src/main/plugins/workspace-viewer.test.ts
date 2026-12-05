import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { MessageBoxOptions } from 'electron';
import { PluginStore } from './store.js';
import { createMemoryVault } from './vault.js';
import { createWorkspaceViewer } from './workspace-viewer.js';
import { registerPluginIpc } from './ipc.js';

const email = 'fixture@example.test';
const secretText = 'synthetic preview content';
async function fixture(id: 'gmail' | 'drive', body = secretText, language: 'ar' | 'en' = 'en') {
  const root = await mkdtemp(join(tmpdir(), 'mux-workspace-view-'));
  const calls: URL[] = [], windows: MessageBoxOptions[] = [];
  const store = new PluginStore(root, createMemoryVault(), () => {}, async input => {
    const url = new URL(String(input)); calls.push(url);
    const json = (obj: unknown) => new Response(JSON.stringify(obj));
    if (url.pathname.endsWith('/about')) return json({ user: { emailAddress: email } });
    if (url.pathname.endsWith('/profile')) return json({ emailAddress: email });
    if (url.pathname.endsWith('/export')) return new Response(JSON.stringify({value: body}));
    if (url.pathname.endsWith('/files')) return json({ files: [{id:'document1',name:'Local title',mimeType:'application/vnd.google-apps.document'}] });
    if (url.pathname.endsWith('/messages')) return json({ messages: [{id:'m1'}] });
    if (url.pathname.endsWith('/messages/m1')) return json({ id:'m1', payload: { mimeType:'text/plain', headers:[{name:'Subject',value:'Local subject'}],
      body: { data: Buffer.from(body).toString('base64url'), size: Buffer.byteLength(body) } } });
    throw Error('unexpected fixture route');
  });
  await store.storeToken(id, 'synthetic-placeholder');
  for (let i=0; i<100 && !(await store.readIdentity(id)).connected; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await store.readIdentity(id)).account, email);
  calls.length = 0;
  let sequence: number[] = [1,1,0];
  let hook = async (_: number) => {};
  let focused = true;
  const viewer = createWorkspaceViewer(store, async options => {
    windows.push(options);
    await hook(windows.length);
    return sequence.shift() ?? 0;
  }, () => focused);
  const handlers = new Map<string, (...args: any[]) => any>();
  registerPluginIpc({handle: (name, handler) => { handlers.set(name, handler); }},store, event => event === (valid as any),{workspaceView: viewer});
  const valid = {};
  return { store, calls, windows, setChoices: (choices: number[]) => {sequence = choices;}, setHook: (fn: typeof hook) => {hook = fn;},
    focus: (value: boolean) => {focused = value;}, invoke: (query: string, sender = valid) => handlers.get('plugin:workspaceView')!(sender,id,query,language),
    cleanup: () => rm(root,{recursive:true,force:true}) };
}

for (const id of ['gmail','drive'] as const) test(id + ' explicit native search, choice and inert preview; IPC returns no Workspace data',async () => {
  const f = await fixture(id);
  try {
    const result = await f.invoke(id === 'gmail' ? 'in:inbox' : 'Local');
    assert.equal(result, undefined);
    assert.equal(f.windows.length,3);
    assert.match(f.windows[0].detail!, /fixture@example\.test/);
    assert.match(f.windows[1].detail!, /Local/);
    assert.match(f.windows[2].detail!, /synthetic preview content/);
    assert.ok(f.calls.every(x => x.hostname === 'www.googleapis.com'));
    assert.equal(f.calls.filter(x => x.pathname.endsWith('/export') || x.searchParams.get('format') === 'full').length,1);
    if (id === 'drive') assert.equal(f.windows[2].detail,JSON.stringify({value:secretText}));
  } finally { await f.cleanup(); }
});

for (const language of ['en','ar'] as const) test(language + ' native summary selects excerpts locally, and Back returns to the original text', async () => {
  const sentences = language === 'en'
    ? ['The project opens on Tuesday.', 'The project needs customer feedback.', 'Customer feedback arrives on Friday.', 'Music plays outside.']
    : ['يبدأ المشروع يوم الثلاثاء.', 'يحتاج المشروع إلى مراجعة المستخدم.', 'تصل مراجعة المستخدم يوم الجمعة.', 'تعزف الموسيقى في الخارج.'];
  const f = await fixture('gmail',sentences.join(' '),language);
  try {
    f.setChoices([1,1,1,1,0]);
    assert.equal(await f.invoke('in:inbox'),undefined);
    const excerpts = f.windows[3].detail!.split('\n\n');
    assert.equal(excerpts.length,3);
    assert.deepEqual(excerpts,sentences.slice(0,3));
    assert.equal(f.windows[4].detail,sentences.join(' '));
    assert.ok(f.calls.every(x => x.hostname === 'www.googleapis.com'));
    assert.equal(f.calls.filter(x => x.searchParams.get('format') === 'full').length,1);
  } finally { await f.cleanup(); }
});

test('cancel, malformed query, background call and untrusted sender have no Workspace network effects', async () => {
  const f = await fixture('drive');
  try {
    await assert.rejects(f.invoke('title',{}),/IPC_SENDER/);
    await assert.rejects(f.invoke("title' or x"),/PLUGIN_VIEW_QUERY/);
    f.focus(false); await assert.rejects(f.invoke('title'),/PLUGIN_VIEW_UNAVAILABLE/);
    f.focus(true); f.setChoices([0]); await f.invoke('title');
    assert.equal(f.windows.length,1); assert.equal(f.calls.length,0);
  } finally { await f.cleanup(); }
});

test('disconnect after choosing a result fences its body; a second native viewer cannot interleave', async () => {
  const f = await fixture('gmail');
  try {
    f.setHook(async index => {
      if(index === 1) await assert.rejects(f.invoke('in:inbox'),/PLUGIN_VIEW_UNAVAILABLE/);
      if(index === 2) await f.store.forget('gmail');
    });
    await assert.rejects(f.invoke('in:inbox'),/PLUGIN_VIEW_CONNECTION/);
    assert.equal(f.windows.length,2);
    assert.ok(!f.calls.some(call => call.searchParams.get('format') === 'full'));
    assert.doesNotMatch(JSON.stringify(f.windows),/synthetic preview content/);
  } finally { await f.cleanup(); }
});
