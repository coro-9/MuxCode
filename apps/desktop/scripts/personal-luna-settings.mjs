// Personal MuxBot — Luna send path + Settings defect harness.
//   node personal-luna-settings.mjs <evidenceDir> repro   → reproduce BEFORE fix
//   node personal-luna-settings.mjs <evidenceDir> accept  → live acceptance AFTER fix
// Real DEV dist over CDP with REAL mouse/keyboard input (Input.dispatch*),
// so hit-testing / focus / inert defects are not masked by element.click().
// Uses an isolated bot ("LunaCheck"); the user's bots are only read.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = resolve(process.argv[2] ?? join(repo, 'evidence', 'personal-luna-settings'));
const mode = process.argv[3] === 'accept' ? 'accept' : 'repro';
const SHOTS = join(evidence, 'SCREENSHOTS', mode.toUpperCase());
mkdirSync(SHOTS, { recursive: true });
const PORT = 9344;
const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron.exe');
const FIX = 'LunaCheck';
const report = { mode, startedAt: new Date().toISOString(), steps: [], trace: {}, mainLog: [] };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: typeof detail === 'string' ? detail.slice(0, 4000) : detail, at: new Date().toISOString() });
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${step} — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 240)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  ws; seq = 0; pending = new Map(); console = [];
  static async connect(url) {
    const c = new Cdp(); c.ws = new WebSocket(url);
    await new Promise((res, rej) => { c.ws.onopen = res; c.ws.onerror = rej; });
    c.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); }
      else if (msg.method === 'Runtime.consoleAPICalled') c.console.push({ type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 500) });
      else if (msg.method === 'Runtime.exceptionThrown') c.console.push({ type: 'exception', text: (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text ?? '').slice(0, 800) });
    };
    return c;
  }
  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(t); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, timeoutMs = 90_000) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }
  async shot(name) { try { const r = await this.send('Page.captureScreenshot', { format: 'png' }, 20000); writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64')); } catch {} }
  /** Real pointer click at the element centre; reports what is actually hit. */
  async click(selector) {
    const at = await this.eval(`(()=>{const e=${selector};if(!e)return null;e.scrollIntoView({block:'center',inline:'center'});const b=e.getBoundingClientRect();const x=b.left+b.width/2,y=b.top+b.height/2;const hit=document.elementFromPoint(x,y);return {x,y,hitIsTarget:!!hit&&(hit===e||e.contains(hit)),hit:hit?hit.tagName+'.'+String(hit.className).slice(0,80):null};})()`);
    if (!at) return { found: false };
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await this.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    return { found: true, ...at };
  }
  async type(text) { await this.send('Input.insertText', { text }); }
  async key(key, code = key, vk = 13) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text: key === 'Enter' ? '\r' : undefined });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  }
  async selectAll() {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  }
}
const Q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const until = (cond, ms = 30000) => `(async()=>{const end=Date.now()+${ms};while(Date.now()<end){try{if(${cond})return true;}catch{}await new Promise(r=>setTimeout(r,200));}return false;})()`;
const API = {
  list: `(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:r.error;})()`,
  detail: (id) => `(async()=>{const r=await window.muxPersonal.detail('${id}');return r.ok?r.value:r.error;})()`,
  catalog: `(async()=>{const r=await window.muxPersonal.catalog();return r.ok?r.value:r.error;})()`,
  normal: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).length;})()`,
};

const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env });
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) report.mainLog.push(l.slice(0, 600)); });
let cdp = null;
const finish = async (code) => {
  report.finishedAt = new Date().toISOString();
  report.rendererConsole = cdp?.console ?? [];
  writeFileSync(join(evidence, `${mode}-report.json`), JSON.stringify(report, null, 2));
  try { await cdp?.send('Browser.close'); } catch {}
  cdp?.close?.();
  const end = Date.now() + 15000; while (child.exitCode === null && Date.now() < end) await sleep(300);
  if (child.exitCode === null) child.kill();
  process.exit(code);
};
setTimeout(() => { note('watchdog', false, 'timeout'); void finish(2); }, 420_000);

try {
  let page = null;
  for (let i = 0; i < 180 && !page; i++) { try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !t.url.startsWith('devtools')); } catch {} if (!page) await sleep(500); }
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.eval(until(`document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal&&window.museCode`, 45000));
  await sleep(1500);

  const list0 = await cdp.eval(API.list);
  // The provider runtime connects asynchronously after launch — wait for the
  // real catalog state instead of sampling the first (cold) snapshot.
  await cdp.eval(`(async()=>{const end=Date.now()+60000;while(Date.now()<end){const r=await window.muxPersonal.catalog();const c=r.ok&&r.value.providers.find(p=>p.providerId==='codex');if(c&&c.connected)return true;await new Promise(r=>setTimeout(r,1000));}return false;})()`, 70000);
  const catalog = await cdp.eval(API.catalog);
  const codex = (catalog.providers ?? []).find((p) => p.providerId === 'codex');
  const luna = codex?.models.find((m) => m.modelId === 'gpt-6-luna');
  report.trace.before = {
    bots: list0.bots.map((b) => ({ id: b.id, name: b.name, engineKind: b.engineKind, providerId: b.providerId, modelLabel: b.modelLabel, state: b.state, reason: b.stateReason })),
    selectedBotId: list0.selectedBotId,
    codex: codex ? { connected: codex.connected, provenance: codex.auth.provenance, reason: codex.auth.reason, connectionId: codex.connectionId, accountLabel: codex.accountLabel, models: codex.models.map((m) => m.modelId) } : null,
    providers: (catalog.providers ?? []).map((p) => `${p.providerId}:${p.connected}:${p.auth.provenance}`),
    local: { connected: catalog.local.connected, reason: catalog.local.auth.reason },
  };
  note('codex-luna-available', !!(codex?.connected && codex.auth.provenance === 'subscription' && luna), report.trace.before.codex);
  const boss = list0.bots.find((b) => b.name === 'boss');
  if (boss) report.trace.bossDetail = await cdp.eval(API.detail(boss.id));
  const normalBefore = await cdp.eval(API.normal);
  report.trace.normalBefore = normalBefore;

  // Isolated equivalent of the user's path: MU-1 bot → Settings → OpenAI · GPT-6 Luna → "hi".
  await cdp.eval(`(async()=>{const r=await window.muxPersonal.create({requestId:'luna-'+Date.now(),name:'${FIX}',color:'azure',engine:{kind:'local'},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok;})()`);
  await sleep(800);
  let fx = (await cdp.eval(API.list)).bots.find((b) => b.name === FIX);
  await cdp.eval(`(async()=>{await window.muxPersonal.select('${fx.id}');return true;})()`);
  await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
  await cdp.eval(until(`document.querySelector('.muxbot-modebar')`));
  await cdp.click(`document.querySelector('.muxbot-view-tab[data-muxbot-view="personal"]')`);
  await cdp.eval(until(`document.querySelector('[data-muxbot-pane="personal"]:not([hidden]) .pm-conv')`));
  await sleep(1200);
  await cdp.shot('01-isolated-bot-mu1');

  // ── Settings: open with a REAL click on the "…" control ────────────────────
  const settings = { open: null, loads: null, saveEngine: null };
  const c1 = await cdp.click(`document.querySelector('.pm-conv-head [aria-label^="Manage"]')`);
  const opened = await cdp.eval(until(`document.querySelector('#pm-manage-name')`, 4000));
  settings.open = { click: c1, opened };
  note('settings-opens-real-click', opened === true, settings.open);
  await cdp.shot('02-settings-after-click');
  if (opened) {
    settings.loads = await cdp.eval(`(()=>({name:${Q('#pm-manage-name')}.value,engine:${Q('#pm-manage-engine')}.value,engineOptions:[...${Q('#pm-manage-engine')}.options].map(o=>o.value),perm:${Q('#pm-manage-perm')}.value,activeEl:document.activeElement?.id||document.activeElement?.tagName,inertAncestor:!!${Q('#pm-manage-name')}.closest('[inert]')}))()`);
    note('settings-loads-current', settings.loads.name === FIX && settings.loads.engine === 'local', settings.loads);
    // Real interaction: retype name, pick Luna, Save — all through input events.
    const nameClick = await cdp.click(`document.querySelector('#pm-manage-name')`);
    await cdp.selectAll(); await cdp.type(`${FIX}2`);
    const typed = await cdp.eval(`${Q('#pm-manage-name')}.value`);
    note('settings-name-typing', typed === `${FIX}2`, { nameClick, typed });
    const hasLuna = settings.loads.engineOptions.includes('codex:gpt-6-luna');
    if (hasLuna) {
      // Native <select> popups are not CDP-clickable; use keyboard-equivalent value change.
      await cdp.eval(`(()=>{const s=${Q('#pm-manage-engine')};s.focus();const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'codex:gpt-6-luna');s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
    }
    await sleep(200);
    const saveClick = await cdp.click(`[...document.querySelectorAll('.dialog-footer button')].find(b=>b.textContent.trim()==='Save')`);
    const closed = await cdp.eval(until(`!document.querySelector('#pm-manage-name')`, 4000));
    await sleep(1500);
    const after = await cdp.eval(API.detail(fx.id));
    settings.saveEngine = { saveClick, closed, persisted: { name: after.bot?.name, engine: after.bot?.engine, revision: after.bot?.revision }, boundary: after.messages?.filter((m) => m.role === 'boundary').map((m) => m.text), uiError: await cdp.eval(`document.querySelector('.pm-error,[role="alert"]')?.textContent??null`) };
    note('settings-save-persists', after.bot?.name === `${FIX}2` && (!hasLuna || after.bot?.engine?.modelId === 'gpt-6-luna'), settings.saveEngine);
    await cdp.shot('03-after-settings-save');
    // Reopen → saved values shown.
    await cdp.click(`document.querySelector('.pm-conv-head [aria-label^="Manage"]')`);
    const reopened = await cdp.eval(until(`document.querySelector('#pm-manage-name')`, 4000));
    const reload = reopened ? await cdp.eval(`(()=>({name:${Q('#pm-manage-name')}.value,engine:${Q('#pm-manage-engine')}.value}))()`) : null;
    note('settings-reopen-shows-saved', reload?.name === `${FIX}2` && (!hasLuna || reload?.engine === 'codex:gpt-6-luna'), { reopened, reload });
    // Cancel must not persist a staged change.
    if (reopened) {
      await cdp.click(`document.querySelector('#pm-manage-name')`); await cdp.selectAll(); await cdp.type('ShouldNotPersist');
      await cdp.click(`[...document.querySelectorAll('.dialog-footer button')].find(b=>b.textContent.trim()==='Cancel')`);
      await cdp.eval(until(`!document.querySelector('#pm-manage-name')`, 4000));
      await sleep(800);
      const cn = (await cdp.eval(API.detail(fx.id))).bot?.name;
      note('settings-cancel-not-persisted', cn === `${FIX}2`, { nameAfterCancel: cn });
    }
  }
  report.trace.settings = settings;

  // ── Send "hi" on the new brain through the real composer ───────────────────
  fx = (await cdp.eval(API.list)).bots.find((b) => b.id === fx.id);
  const engineNow = (await cdp.eval(API.detail(fx.id))).bot.engine;
  if (engineNow.kind === 'provider' && engineNow.modelId === 'gpt-6-luna') {
    const t0 = Date.now();
    await cdp.click(`document.querySelector('.pm-composer textarea')`);
    await cdp.type('hi');
    // Sample the bot/turn state every 150ms to record UI status transitions.
    const samples = [];
    const sampler = (async () => {
      const end = Date.now() + 120_000;
      while (Date.now() < end) {
        const s = await cdp.eval(`(()=>({t:Date.now(),pill:document.querySelector('.pm-conv-head .pm-state')?.textContent,face:document.querySelector('.pm-presence .station')?.dataset.face,state:document.querySelector('.pm-presence .station')?.dataset.state,assistant:document.querySelectorAll('.pm-scroll .pm-msg-assistant').length,err:document.querySelector('.pm-turn-error')?.textContent??null,composerDisabled:document.querySelector('.pm-composer textarea')?.disabled}))()`).catch(() => null);
        if (s) { samples.push({ ...s, t: s.t - t0 }); if ((s.assistant > 0 || s.err) && samples.length > 3 && samples.at(-1).pill !== 'Working') break; }
        await sleep(150);
      }
    })();
    await cdp.key('Enter');
    await sampler;
    const d = await cdp.eval(API.detail(fx.id));
    const turn = d.turns.at(-1);
    const msgs = d.messages.map((m) => ({ role: m.role, text: m.text.slice(0, 200), provenance: m.provenance ?? null }));
    const assistant = msgs.filter((m) => m.role === 'assistant');
    report.trace.send = {
      bot: { id: d.bot.id, engine: d.bot.engine, session: d.bot.session, permissionPolicy: d.bot.permissionPolicy },
      turn, messages: msgs, state: d.state, stateReason: d.stateReason,
      uiTransitions: samples.filter((s, i) => i === 0 || JSON.stringify({ ...s, t: 0 }) !== JSON.stringify({ ...samples[i - 1], t: 0 })),
      elapsedMs: Date.now() - t0,
    };
    await cdp.shot('04-after-send-hi');
    const replied = turn?.status === 'completed' && assistant.length > 0;
    note(mode === 'repro' ? 'luna-no-reply-reproduced' : 'luna-reply', mode === 'repro' ? !replied : replied && assistant.at(-1).provenance?.modelId === 'gpt-6-luna' && turn.providerSessionId !== null, { status: turn?.status, error: turn?.error, providerSessionId: turn?.providerSessionId, assistant: assistant.length, provenance: assistant.at(-1)?.provenance ?? null, uiErrorShown: samples.some((s) => s.err) });
    if (mode === 'accept') {
      note('ui-went-through-working', samples.some((s) => s.pill === 'Working'), report.trace.send.uiTransitions.map((s) => `${s.t}ms:${s.pill}/${s.state}/${s.face}/a${s.assistant}`).join(' → '));
      note('reply-rendered-in-ui', samples.some((s) => s.assistant > 0), 'assistant bubble rendered');
      note('back-to-usable', samples.at(-1)?.composerDisabled === false && samples.at(-1)?.pill !== 'Working', samples.at(-1));
    }
  } else note('luna-binding', false, { engineNow, reason: 'Settings did not bind GPT-6 Luna — send skipped' });

  // The user's real bot: Settings opens with its CURRENT values; Cancel leaves it untouched.
  if (boss) {
    const rev0 = (await cdp.eval(API.detail(boss.id))).bot.revision;
    await cdp.click(`[...document.querySelectorAll('.muxbot-rail-projects .pm-bot')].find(r=>r.querySelector('.pm-bot-name')?.textContent==='boss')`);
    await cdp.eval(until(`document.querySelector('.pm-conv-head .pm-head-name')?.textContent==='boss'`, 8000));
    await sleep(900);
    await cdp.shot('05-boss-conversation');
    const bossLine = await cdp.eval(`[...document.querySelectorAll('.pm-turn-error')].map(e=>e.textContent)`);
    note('boss-silent-turns-now-explained', bossLine.length > 0, bossLine);
    const oc = await cdp.click(`document.querySelector('.pm-conv-head [aria-label^="Manage"]')`);
    const op = await cdp.eval(until(`document.querySelector('#pm-manage-name')`, 4000));
    const vals = op ? await cdp.eval(`(()=>({name:${Q('#pm-manage-name')}.value,engine:${Q('#pm-manage-engine')}.value,perm:${Q('#pm-manage-perm')}.value}))()`) : null;
    await cdp.shot('06-boss-settings');
    if (op) { await cdp.click(`[...document.querySelectorAll('.dialog-footer button')].find(b=>b.textContent.trim()==='Cancel')`); await cdp.eval(until(`!document.querySelector('#pm-manage-name')`, 4000)); }
    const rev1 = (await cdp.eval(API.detail(boss.id))).bot.revision;
    note('boss-settings-opens-current-values', op === true && vals?.name === 'boss' && vals?.engine === 'codex:gpt-6-luna' && rev1 === rev0, { click: oc, vals, revisionUnchanged: rev1 === rev0 });
  }

  const normalAfter = await cdp.eval(API.normal);
  note('normal-chat-delta-zero', normalAfter === normalBefore, `before=${normalBefore} after=${normalAfter}`);

  // Cleanup: remove ONLY the isolated bot; restore the user's selection.
  await cdp.eval(`(async()=>{const r=await window.muxPersonal.remove({botId:'${fx.id}'});return r.ok;})()`);
  if (list0.selectedBotId) await cdp.eval(`(async()=>{await window.muxPersonal.select('${list0.selectedBotId}');return true;})()`);
  const end = await cdp.eval(API.list);
  note('cleanup', !end.bots.some((b) => b.id === fx.id) && end.selectedBotId === list0.selectedBotId, end.bots.map((b) => b.name));
  await finish(0);
} catch (e) {
  note('fatal', false, String(e?.stack ?? e));
  await finish(1);
}
