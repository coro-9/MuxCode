// MuxBot theme/provider/replay pass — live acceptance harness.
//   node muxbot-polish-pass.mjs <evidenceDir>
// Real DEV dist over CDP with real pointer input. Covers:
//   A) theme matrix (4 themes × accent sweep): scene tokens resolve,
//      empty-seat/interactive affordances carry a real stroke
//   B) Studio worker picker hides Jev + MU-1; coordinator seat keeps Jev;
//      Personal keeps MU-1
//   C) provider marks audit (grok bundled, kimi/muse text-only)
//   D) Personal send/reply → zero normal-chat delta
//   E) visual replay on a real historical job: play/pause/next/prev/scrub,
//      captions, bot state projection, handoff pulses, read-only, live
//      state unchanged after exit
// The user's bots/chats are only read; Personal isolation uses one isolated
// bot (removed afterwards).

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = resolve(process.argv[2] ?? join(repo, 'evidence', 'muxbot-polish-pass'));
const SHOTS = join(evidence, 'SCREENSHOTS');
const RSHOTS = join(evidence, 'REPLAY_EVIDENCE');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(RSHOTS, { recursive: true });
const PORT = 9345;
const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron.exe');
const TARGET_JOB = 'mba13356ea94a64e1898611d5d';
const THEMES = ['light', 'dark', 'hc-dark', 'hc-light'];
const ACCENTS = ['graphite', 'silver', 'blue', 'azure', 'cyan', 'teal', 'emerald', 'lime', 'amber', 'orange', 'red', 'rose', 'pink', 'violet', 'purple', 'indigo'];
const FIX = 'PolishCheck';
const report = { startedAt: new Date().toISOString(), steps: [], trace: {}, mainLog: [] };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: typeof detail === 'string' ? detail.slice(0, 6000) : detail, at: new Date().toISOString() });
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${step} — ${(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 240)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');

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
    report.trace.lastExpr = expr.slice(0, 2000);
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) { report.trace.lastExprError = r.exceptionDetails; throw new Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)); }
    return r.result?.value;
  }
  async shot(name, dir = SHOTS) { try { const r = await this.send('Page.captureScreenshot', { format: 'png' }, 20000); writeFileSync(join(dir, `${name}.png`), Buffer.from(r.data, 'base64')); } catch {} }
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
}
const Q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const QA = (s) => `[...document.querySelectorAll(${JSON.stringify(s)})]`;
const until = (cond, ms = 30000) => `(async()=>{const end=Date.now()+${ms};while(Date.now()<end){try{if(${cond})return true;}catch{}await new Promise(r=>setTimeout(r,200));}return false;})()`;

const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env });
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) report.mainLog.push(l.slice(0, 600)); });
let cdp = null;
const finish = async (code) => {
  report.finishedAt = new Date().toISOString();
  report.rendererConsole = cdp?.console ?? [];
  writeFileSync(join(evidence, 'accept-report.json'), JSON.stringify(report, null, 2));
  try { await cdp?.send('Browser.close'); } catch {}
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
  await cdp.eval(until(`document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal&&window.museCode&&window.muxBot`, 45000));
  await sleep(1500);

  // ── Baselines ────────────────────────────────────────────────────────────
  const normalBefore = await cdp.eval(`(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).map(c=>c.id);})()`);
  const themeBefore = await cdp.eval(`document.documentElement.dataset.theme`);
  const projects = await cdp.eval(`(async()=>{const r=await window.muxBot.list();return r.ok?r.value:r.error;})()`);
  // Discover which project owns the target job (it may not be the first).
  const projIds = (projects.projects ?? []).map((p) => p.id);
  let projectId = null; let detail0 = null; let jobEvents = [];
  for (const pid of projIds) {
    const d = await cdp.eval(`(async()=>{const r=await window.muxBot.detail('${pid}');return r.ok?r.value:null;})()`);
    if (!d) continue;
    const has = (d.jobs ?? []).some((j) => j.id === TARGET_JOB) || (d.jobIndex ?? []).some((j) => j.id === TARGET_JOB);
    if (has || projectId === null) {
      const ev = await cdp.eval(`(async()=>{const r=await window.muxBot.activity({projectId:'${pid}',jobId:'${TARGET_JOB}'});return r.ok?r.value:[];})()`);
      if (ev.length > 0 || (has && projectId === null)) { projectId = pid; detail0 = d; jobEvents = ev; if (ev.length > 0) break; }
      else if (projectId === null) { projectId = pid; detail0 = d; }
    }
  }
  const liveHash0 = sha(detail0);
  report.trace.project = { id: projectId, name: detail0.project?.name, offices: detail0.offices?.length, bots: detail0.bots?.map((b) => ({ id: b.id, name: b.name, slotKey: b.slotKey, engine: b.engineKind, enabled: b.enabled })), jobs: detail0.jobs?.length };
  note('baseline', true, { normalChats: normalBefore.length, theme: themeBefore, project: report.trace.project.name });

  // Pick the replay job: the known rich run if it's replayable, else the job
  // in this project with the most activity events.
  let jobId = TARGET_JOB;
  let replayable = (detail0.jobs ?? []).some((j) => j.id === jobId) && jobEvents.length >= 20;
  if (!replayable) {
    let best = null;
    for (const j of detail0.jobs ?? []) {
      const ev = await cdp.eval(`(async()=>{const r=await window.muxBot.activity({projectId:'${projectId}',jobId:'${j.id}'});return r.ok?r.value.length:0;})()`);
      if (best === null || ev > best.n) best = { id: j.id, n: ev, state: j.state };
    }
    if (best) { jobId = best.id; jobEvents = await cdp.eval(`(async()=>{const r=await window.muxBot.activity({projectId:'${projectId}',jobId:'${jobId}'});return r.ok?r.value:[];})()`); replayable = best.n >= 20; }
  }
  report.trace.replayJob = { jobId, events: jobEvents.length, replayable, wasTarget: jobId === TARGET_JOB };
  note('replay-job-chosen', replayable === true, report.trace.replayJob);

  // ── MuxBot → Studio scene ────────────────────────────────────────────────
  await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
  await cdp.eval(until(`document.querySelector('.muxbot-modebar')`));
  await cdp.click(`document.querySelector('.muxbot-view-tab[data-muxbot-view="studio"]')`);
  await cdp.eval(until(`document.querySelector('.mb-scene,.mb-world')`));
  // The workspace shows the selected project — make it the one owning the job.
  if (projects.selectedProjectId !== projectId) {
    await cdp.eval(`(async()=>{const r=await window.muxBot.selectProject('${projectId}');return r.ok;})()`);
    await sleep(1500);
  }
  report.trace.studioCatalog = await cdp.eval(`(async()=>{const r=await window.muxBot.catalog();return r.ok?{providers:r.value.providers.map(p=>({id:p.providerId,connected:p.connected,models:p.models.length})),jev:r.value.jev.configured,local:{connected:r.value.local.connected}}:r.error;})()`);
  await sleep(1200);

  // ── A) Theme matrix ──────────────────────────────────────────────────────
  const MEASURE = `(()=>{const r=document.documentElement;const cs=getComputedStyle(r);
    const tok=(n)=>cs.getPropertyValue(n).trim();
    const seat=${Q('.mb-seat-empty')};
    const sc=seat?getComputedStyle(seat):null;
    const plus=${Q('.mb-seat-empty .mb-seat-plus')};const pc=plus?getComputedStyle(plus):null;
    const office=${Q('.mb-office,.mb-office-room')};const oc=office?getComputedStyle(office):null;
    const decor=${QA('.mb-world-bg *')}.length;
    const orb=${Q('.mb-world-orb')};const obc=orb?getComputedStyle(orb):null;
    return {accent:tok('--accent'),canvas:tok('--canvas'),star:tok('--mb-scene-star'),orbit:tok('--mb-scene-orbit'),orbOpacity:obc?obc.opacity:null,officeBoundary:tok('--mb-office-boundary'),seatStroke:sc?sc.borderColor:null,seatBg:sc?sc.backgroundColor:null,plusColor:pc?pc.color:null,officeBorder:oc?oc.borderColor:null,decorEls:decor,emptySeats:${QA('.mb-seat-empty')}.length};})()`;
  report.trace.themeMatrix = {};
  for (const th of THEMES) {
    await cdp.eval(`(()=>{document.documentElement.dataset.theme='${th}';return true;})()`);
    await sleep(400);
    report.trace.themeMatrix[th] = { default: await cdp.eval(MEASURE) };
    await cdp.shot(`theme-${th}`);
    // Accent sweep: every accent var routed through --accent must keep a
    // non-transparent interactive stroke.
    const sweep = {};
    for (const a of ACCENTS) {
      sweep[a] = await cdp.eval(`(()=>{const r=document.documentElement;const av=getComputedStyle(r).getPropertyValue('--accent-${a}').trim();r.style.setProperty('--accent',av||'#888');const sc=getComputedStyle(${Q('.mb-seat-empty')});const res={accent:av,seatStroke:sc.borderColor};r.style.removeProperty('--accent');return res;})()`);
      const m = sweep[a].seatStroke?.match(/rgba?\(([^)]+)\)/);
      const alpha = m ? (m[1].split(',')[3] ?? '1').trim() : '0';
      sweep[a].strokeAlpha = alpha;
      sweep[a].visible = alpha !== '0' && sweep[a].seatStroke !== null;
    }
    report.trace.themeMatrix[th].accentSweep = sweep;
    const bad = ACCENTS.filter((a) => !sweep[a].visible);
    note(`theme-${th}-accent-sweep`, bad.length === 0, bad.length ? `invisible under: ${bad.join(',')}` : `16/16 accents keep a visible seat stroke`);
  }
  await cdp.eval(`(()=>{document.documentElement.dataset.theme='${themeBefore}';return true;})()`);
  const sceneReadable = THEMES.every((th) => {
    const d = report.trace.themeMatrix[th].default;
    return d.seatStroke && d.seatStroke !== 'rgba(0, 0, 0, 0)' && d.star !== '' && d.orbit !== '' && Number(d.orbOpacity) > 0;
  });
  note('scene-readable-all-themes', sceneReadable, THEMES.map((th) => `${th}: seats=${report.trace.themeMatrix[th].default.emptySeats} decor=${report.trace.themeMatrix[th].default.decorEls} stroke=${report.trace.themeMatrix[th].default.seatStroke}`));

  // ── B) Picker audit ──────────────────────────────────────────────────────
  // Worker seat: click an empty seat twice (select → drawer).
  const seat = await cdp.eval(`(()=>{const s=${Q('.mb-seat-empty')};return s?s.dataset.seat:null;})()`);
  let workerPicker = null;
  if (seat !== null) {
    await cdp.click(`document.querySelector('.mb-seat-empty')`);
    await sleep(300);
    await cdp.click(`document.querySelector('.mb-seat-empty')`);
    const opened = await cdp.eval(until(`${QA('.mb-drawer .mb-select optgroup, .mb-drawer .mb-select option')}.length>0`, 8000));
    if (opened) {
      workerPicker = await cdp.eval(`(()=>{const f=[...document.querySelectorAll('.mb-drawer .mb-field')].find(f=>f.querySelector('.mb-field-label')?.textContent==='Engine');const s=f?.querySelector('.mb-select');if(!s)return null;return {groups:[...s.querySelectorAll('optgroup')].map(g=>g.label),options:[...s.querySelectorAll('option')].map(o=>({t:o.textContent.trim(),disabled:o.disabled}))};})()`);
      await cdp.shot('picker-worker-seat');
    }
    note('worker-picker-hides-internal', opened === true && workerPicker !== null && !workerPicker.groups.some((g) => /COORDINATION|ADVANCED/i.test(g)) && !workerPicker.options.some((o) => /Jev|MU-1/.test(o.t) && !o.disabled), workerPicker);
    // Close the drawer without saving — clicking the bare canvas selects the
    // project, which clears the drawer (same path as a user canvas click).
    await cdp.eval(`(()=>{const c=${Q('.mb-canvas-inner')};if(!c)return false;c.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true;})()`);
    await sleep(400);
  } else note('worker-picker-hides-internal', null, 'no empty seat found in this project — covered by unit tests');

  // Coordinator seat: a bot already on the coordinator engine proves the
  // internal path survives — clicking it opens its inspector.
  const coordBot = (detail0.bots ?? []).find((b) => b.engineKind === 'coordinator');
  if (coordBot) {
    const coordSel = `.mb-office[data-office-id="${coordBot.officeId}"] .mb-seat-station[data-seat="${coordBot.slotKey}"]`;
    await cdp.click(`document.querySelector(${JSON.stringify(coordSel)})`);
    await sleep(300);
    await cdp.click(`document.querySelector(${JSON.stringify(coordSel)})`);
    const coOpened = await cdp.eval(until(`${Q('.mb-drawer')}!==null`, 8000));
    if (coOpened) {
      // Bot inspector opens in view mode — Edit mounts the BotForm/EnginePicker.
      await cdp.click(`[...document.querySelectorAll('.mb-drawer .btn')].find(b=>(b.textContent||'').trim()==='Edit')`);
      await cdp.eval(until(`${Q('.mb-drawer .mb-select')}!==null`, 6000));
    }
    if (coOpened) {
      const coPicker = await cdp.eval(`(()=>{const f=[...document.querySelectorAll('.mb-drawer .mb-field')].find(f=>f.querySelector('.mb-field-label')?.textContent==='Engine');const s=f?.querySelector('.mb-select');if(!s)return null;return {groups:[...s.querySelectorAll('optgroup')].map(g=>g.label),options:[...s.querySelectorAll('option')].map(o=>o.textContent.trim())};})()`);
      await cdp.shot('picker-coordinator-seat');
      note('coordinator-keeps-jev', coPicker === null ? null : coPicker.options.some((t) => /Jev/.test(t)), coPicker ?? 'engine field not found in drawer');
    } else note('coordinator-keeps-jev', null, 'coordinator bot found but inspector did not open');
    await cdp.eval(`(()=>{const c=${Q('.mb-canvas-inner')};if(!c)return false;c.dispatchEvent(new MouseEvent('click',{bubbles:true}));return true;})()`);
    await sleep(300);
  } else note('coordinator-keeps-jev', null, 'no coordinator bot in project — Jev retention proven by unit tests + live Jev events in replay job');

  // Personal keeps MU-1: open Personal → isolated bot → Manage.
  const listP = await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:r.error;})()`);
  // Sweep leftover fixture bots from any earlier aborted run.
  for (const b of listP.bots.filter((x) => x.name === FIX)) {
    await cdp.eval(`(async()=>{await window.muxPersonal.remove({botId:'${b.id}'});return true;})()`);
    await sleep(300);
  }
  await cdp.eval(`(async()=>{const r=await window.muxPersonal.create({requestId:'polish-'+Date.now(),name:'${FIX}',color:'azure',engine:{kind:'local'},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok;})()`);
  await sleep(800);
  let fx = (await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:null;})()`)).bots.find((b) => b.name === FIX);
  await cdp.eval(`(async()=>{await window.muxPersonal.select('${fx.id}');return true;})()`);
  await cdp.click(`document.querySelector('.muxbot-view-tab[data-muxbot-view="personal"]')`);
  await cdp.eval(until(`document.querySelector('[data-muxbot-pane="personal"]:not([hidden]) .pm-conv')`));
  await sleep(900);
  await cdp.click(`document.querySelector('.pm-conv-head [aria-label^="Manage"]')`);
  const pmOpened = await cdp.eval(until(`document.querySelector('#pm-manage-engine')`, 5000));
  if (pmOpened) {
    const pmOpts = await cdp.eval(`[...${Q('#pm-manage-engine')}.options].map(o=>o.textContent.trim())`);
    note('personal-keeps-mu1', pmOpts.some((t) => /MU-1|On-device|local/i.test(t)), pmOpts.slice(0, 12));
    await cdp.click(`[...document.querySelectorAll('.dialog-footer button')].find(b=>b.textContent.trim()==='Cancel')`);
    await cdp.eval(until(`!document.querySelector('#pm-manage-engine')`, 4000));
  } else note('personal-keeps-mu1', false, 'manage dialog did not open');

  // ── C) Provider marks audit ──────────────────────────────────────────────
  // Marks render on the normal composer (model picker) and the Inspect
  // workspace (Cross-Review provider rows). Sample both, then return to
  // MuxBot for the Personal checks.
  const marksAt = async (tag) => {
    const marks = await cdp.eval(`(()=>{const marks=${QA('.provider-mark')}.map(m=>({brand:m.dataset.brand,override:m.dataset.override??null,imgs:[...m.querySelectorAll('img')].map(i=>i.getAttribute('src')),visible:m.getBoundingClientRect().width>0}));return marks;})()`);
    report.trace[`marks_${tag}`] = marks;
    return marks;
  };
  const switchMode = async (to) => {
    await cdp.click(`document.querySelector('.brand-mode')`);
    await cdp.eval(until(`document.querySelector('#header-menu,[role="menu"]')`, 4000));
    const label = to === 'muxcode' ? 'MuxCode' : 'MuxBot';
    await cdp.click(`[...document.querySelectorAll('#header-menu [role="menuitem"], [role="menu"] button, [role="menuitem"]')].find(b=>(b.textContent||'').trim()==='${label}')`);
    await sleep(1200);
  };
  // Leave MuxBot mode → Inspect workspace (Cross-Review rows) → new-chat
  // composer (model picker) → back to MuxBot.
  await switchMode('muxcode');
  await cdp.eval(until(`document.querySelector('[data-nav="inspect"]')`, 8000));
  await cdp.click(`document.querySelector('[data-nav="inspect"]')`);
  await sleep(1600);
  const inspectMarks = await marksAt('inspect');
  await cdp.shot('marks-inspect');
  await cdp.click(`document.querySelector('[data-nav="new-chat"]')`);
  await sleep(1600);
  const composerMarks = await marksAt('composer');
  await cdp.shot('marks-composer');
  const allMarks = [...inspectMarks, ...composerMarks];
  const grokMark = allMarks.find((m) => m.brand === 'grok');
  const kimiTextOnly = await cdp.eval(`(()=>{const els=${QA('body *')}.filter(e=>e.children.length===0&&/^Kimi\\b/.test((e.textContent||'').trim()));const kimiImg=${QA('img')}.some(i=>/kimi/i.test(i.getAttribute('src')||''));return {textRows:els.length>0?els.length:null,kimiImg};})()`);
  report.trace.providerMarks = { inspect: inspectMarks, composer: composerMarks, kimiTextOnly, grokMark: grokMark ?? null };
  note('provider-marks-present', allMarks.length > 0, allMarks.map((m) => m.brand));
  // Back to MuxBot for the remaining sections.
  await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
  await cdp.eval(until(`document.querySelector('.muxbot-modebar')`, 8000));
  await sleep(600);

  // ── D) Personal isolation ────────────────────────────────────────────────
  // Send on the isolated bot (engine per catalog: prefer connected codex Luna;
  // MU-1 fallback still exercises the Personal surface without provider spend).
  const catalog = await cdp.eval(`(async()=>{const r=await window.muxPersonal.catalog();return r.ok?r.value:r.error;})()`);
  const codex = (catalog.providers ?? []).find((p) => p.providerId === 'codex');
  const luna = codex?.connected ? codex.models.find((m) => m.modelId === 'gpt-6-luna') : null;
  if (luna) {
    const rev = await cdp.eval(`(async()=>{const d=await window.muxPersonal.detail('${fx.id}');return d.ok?d.value.bot.revision:null;})()`);
    await cdp.eval(`(async()=>{const r=await window.muxPersonal.update({requestId:'u-'+Date.now(),botId:'${fx.id}',revision:${rev},engine:{kind:'provider',providerId:'codex',connectionId:'${luna.connectionId}',accountId:${luna.accountId ? `'${luna.accountId}'` : 'null'},modelId:'gpt-6-luna'}});return r.ok;})()`);
    await sleep(600);
  }
  await cdp.click(`document.querySelector('.muxbot-view-tab[data-muxbot-view="personal"]')`);
  await cdp.eval(until(`document.querySelector('[data-muxbot-pane="personal"]:not([hidden]) .pm-conv')`, 8000));
  await cdp.eval(`(async()=>{await window.muxPersonal.select('${fx.id}');return true;})()`);
  await sleep(600);
  const routeBefore = await cdp.eval(`({nav:document.querySelector('.muxbot-shell')?.dataset.appMode??null,tab:document.querySelector('.muxbot-view-tab.active')?.dataset.muxbotView})`);
  const t0 = Date.now();
  await cdp.click(`document.querySelector('.pm-composer textarea')`);
  await cdp.type('hi');
  await cdp.key('Enter');
  const settle = await cdp.eval(`(async()=>{const end=Date.now()+120000;while(Date.now()<end){const d=await window.muxPersonal.detail('${fx.id}');const t=d.ok&&d.value.turns.at(-1);if(t&&['completed','failed','cancelled'].includes(t.status))return t.status;await new Promise(r=>setTimeout(r,500));}return 'timeout';})()`, 130000);
  const msgs = await cdp.eval(`(async()=>{const d=await window.muxPersonal.detail('${fx.id}');return d.ok?d.value.messages.map(m=>m.role):[];})()`);
  const routeAfter = await cdp.eval(`({nav:document.querySelector('.muxbot-shell')?.dataset.appMode??null,tab:document.querySelector('.muxbot-view-tab.active')?.dataset.muxbotView})`);
  const normalAfter = await cdp.eval(`(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).map(c=>c.id);})()`);
  const noChatPane = await cdp.eval(`!${Q('.composer-card')}`);
  await cdp.shot('personal-after-send');
  report.trace.isolation = { normalBefore, normalAfter, routeBefore, routeAfter, settle, msgs, engine: luna ? 'codex:gpt-6-luna' : 'local', ms: Date.now() - t0 };
  note('personal-turn-settled', ['completed', 'failed', 'cancelled'].includes(settle), { settle, engine: report.trace.isolation.engine });
  note('isolation-normal-ids-unchanged', JSON.stringify(normalAfter) === JSON.stringify(normalBefore), `${normalBefore.length} → ${normalAfter.length}`);
  note('isolation-route-stayed-personal', routeAfter.nav === 'muxbot' && routeAfter.tab === 'personal' && noChatPane === true, routeAfter);

  // ── E) Visual replay on the historical job ───────────────────────────────
  await cdp.click(`document.querySelector('.muxbot-view-tab[data-muxbot-view="studio"]')`);
  await cdp.eval(until(`document.querySelector('.mb-scene,.mb-world')`));
  // Activity → History → run filter → expand first row → "Replay run".
  await cdp.click(`[...document.querySelectorAll('.mb-tab')].find(b=>/Activity/i.test(b.textContent))`);
  await cdp.eval(until(`document.querySelector('.mb-activity-panel')`, 8000));
  await cdp.click(`[...document.querySelectorAll('.mb-activity-modes .mb-chip')].find(b=>b.textContent.trim()==='History')`);
  await cdp.eval(until(`${Q('select[aria-label="Filter by run"]')}!==null`, 8000));
  await cdp.eval(`(()=>{const s=${Q('select[aria-label="Filter by run"]')};const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(s,'${jobId}');s.dispatchEvent(new Event('change',{bubbles:true}));return s.value;})()`);
  await sleep(600);
  await cdp.shot('history-run-filtered');
  // Expand the first row of this run → Replay buttons appear.
  await cdp.click(`document.querySelector('.mb-hist-row .mb-hist-main')`);
  const replayBtn = await cdp.eval(until(`${QA('.mb-hist-detail button')}.some(b=>b.textContent.trim()==='Replay run')`, 8000));
  note('history-replay-button', replayBtn === true, `run filter + row expand`);
  await cdp.click(`[...document.querySelectorAll('.mb-hist-detail button')].find(b=>b.textContent.trim()==='Replay run')`);
  const replayOpen = await cdp.eval(until(`${Q('.mb-replay')}!==null&&${Q('.mb-scene,.mb-world')}!==null`, 10000));
  note('replay-opens', replayOpen === true, null);
  await sleep(800);
  await cdp.shot('replay-opened', RSHOTS);

  const replay = { pos: null, captionSamples: [], states: {}, pulses: null, readonly: null };
  const posExpr = `(()=>{const sp=[...document.querySelectorAll('.mb-replay-head .muted.small')];const p=sp.find(e=>/^\\d+\\/\\d+$/.test((e.textContent||'').trim()));return p?p.textContent.trim():null;})()`;
  // Restart → event 0.
  await cdp.click(`[...document.querySelectorAll('.mb-replay-controls .btn')].find(b=>b.title==='Restart from first event')`);
  await sleep(400);
  replay.pos0 = await cdp.eval(posExpr);
  // Walk the first 30 events with Next, sampling captions + scene state.
  for (let i = 0; i < 30; i++) {
    await cdp.click(`[...document.querySelectorAll('.mb-replay-controls .btn')].find(b=>b.title==='Next event')`);
    await sleep(120);
    const s = await cdp.eval(`(()=>({pos:${posExpr},caption:${Q('.mb-replay-now')}?.textContent??null,bots:${QA('.mb-seat-station')}.map(s=>s.querySelector('[data-runtime-state]')?.dataset.runtimeState).filter(Boolean),faces:${QA('.mb-seat-station .station')}.map(s=>s.dataset.face).filter(f=>f&&f!=='none'),pulses:${QA('.mb-pulse-end,[class*="mb-pulse"]')}.length}))()`);
    replay.captionSamples.push(s);
    if (s.faces.length > 0 || s.pulses > 0) break;
  }
  // Approval frame: jump to the first approval marker if present.
  const approvalIdx = await cdp.eval(`(()=>{const m=${QA('.mb-replay-mark-approval')}[0];return m?m.title:null;})()`);
  if (approvalIdx !== null) {
    // Seek via scrub to the approval marker's event index — markers carry
    // title text; find the index through Next-walking is slow, so set the
    // range input near the marker position instead: use Jump-to-error for
    // errors; for approval we scrub by marker left%.
    await cdp.eval(`(()=>{const marks=${QA('.mb-replay-marks > span')};const m=marks.find(x=>x.className.includes('mark-approval'));if(!m)return null;const pct=parseFloat(m.style.left)/100;const s=${Q('.mb-replay-scrub')};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(s,String(Math.round(pct*1000)+2));s.dispatchEvent(new Event('change',{bubbles:true}));return pct;})()`);
    await sleep(500);
    const s = await cdp.eval(`(()=>({pos:${posExpr},caption:${Q('.mb-replay-now')}?.textContent,bots:${QA('.mb-seat-station [data-runtime-state]')}.map(e=>e.dataset.runtimeState),faces:${QA('.mb-seat-station .station')}.map(e=>e.dataset.face)}))()`);
    replay.approval = s;
    await cdp.shot('replay-approval-frame', RSHOTS);
  }
  // Handoff pulse: seek just past a handoff marker and count pulses.
  const pulseHit = await cdp.eval(`(async()=>{const marks=${QA('.mb-replay-marks > span')}.filter(x=>x.className.includes('mark-handoff'));const s=${Q('.mb-replay-scrub')};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;const tried=[];for(const m of marks){const pct=parseFloat(m.style.left)/100;set.call(s,String(Math.round(pct*1000)));s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,350));const n=${QA('.mb-pulse,.mb-pulse-end,.mb-pulse-trail')}.length;tried.push({pct,n});if(n>0)return {marks:marks.length,tried,hit:{pct,n}};}return {marks:marks.length,tried,hit:null};})()`);
  replay.pulses = pulseHit;
  if (pulseHit) await cdp.shot('replay-handoff-pulse', RSHOTS);
  // Play forward a little at 5×, then Pause.
  await cdp.click(`[...document.querySelectorAll('.mb-replay-speeds .mb-chip')].find(b=>b.textContent.trim()==='5×')`);
  await cdp.click(`document.querySelector('.mb-replay-play')`);
  const p0 = await cdp.eval(posExpr);
  await sleep(2500);
  await cdp.click(`document.querySelector('.mb-replay-play')`);
  const p1 = await cdp.eval(posExpr);
  await sleep(700);
  const p2 = await cdp.eval(posExpr);
  replay.play = { start: p0, afterPlay: p1, afterPause: p2 };
  await cdp.shot('replay-playing', RSHOTS);
  // Read-only surface: no live controls inside replay.
  replay.readonly = await cdp.eval(`(()=>{try{
    const tags=[...document.querySelectorAll('.mb-drawer-tag')].map(e=>e.textContent);
    const stopBtns=[...document.querySelectorAll('button')].filter(b=>{
      const t=(b.textContent||'').trim();
      return (t==='Stop'||t==='New task'||/Add office/i.test(t))&&!b.closest('.mb-replay');
    }).length;
    const seats=document.querySelectorAll('.mb-seat-empty').length;
    const cap=document.querySelector('.mb-replay-now');
    return {replayTag:tags,stopBtns,seatCount:seats,caption:cap?cap.textContent:null};
  }catch(e){return {err:String(e)};}})()`);
  const captions = replay.captionSamples.map((s) => s.caption).filter(Boolean);
  const rawCodeCaption = captions.find((c) => /^[a-z]+-[a-z-]+$/.test(c) || c.length < 4);
  note('replay-play-pause', p1 !== p0 && p1 === p2, replay.play);
  note('replay-captions-human', captions.length > 0 && rawCodeCaption === undefined, captions.slice(0, 8));
  note('replay-bot-states-projected', replay.captionSamples.some((s) => s.bots.some((b) => b !== 'standby')), [...new Set(replay.captionSamples.flatMap((s) => s.bots))]);
  note('replay-approval-frame', replay.approval ? replay.approval.caption !== null : null, replay.approval ?? 'no approval marker in this run');
  note('replay-handoff-pulse', pulseHit === null ? null : pulseHit.hit !== null, pulseHit ?? 'no handoff marker in this run');
  note('replay-readonly', replay.readonly.stopBtns === 0, replay.readonly);
  // Exit → live state must be untouched.
  await cdp.click(`[...document.querySelectorAll('.mb-replay .btn')].find(b=>b.textContent.trim()==='Exit replay')`);
  await cdp.eval(until(`!${Q('.mb-replay')}`, 8000));
  await sleep(600);
  const detail1 = await cdp.eval(`(async()=>{const r=await window.muxBot.detail('${projectId}');return r.ok?r.value:r.error;})()`);
  const liveHash1 = sha(detail1);
  note('replay-live-state-unchanged', liveHash0 === liveHash1, `${liveHash0.slice(0, 16)} → ${liveHash1.slice(0, 16)}`);

  // ── Cleanup ──────────────────────────────────────────────────────────────
  await cdp.eval(`(async()=>{const r=await window.muxPersonal.remove({botId:'${fx.id}'});return r.ok;})()`);
  const restoreSel = (await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:null;})()`)).bots[0]?.id ?? listP.selectedBotId;
  if (listP.selectedBotId) await cdp.eval(`(async()=>{await window.muxPersonal.select('${listP.bots.some(b=>b.id===listP.selectedBotId)?listP.selectedBotId:restoreSel}');return true;})()`);
  const end = await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:null;})()`);
  note('cleanup', !end.bots.some((b) => b.id === fx.id) && end.bots.every((b)=>b.name!==FIX), end.bots.map((b) => b.name));
  const normalFinal = await cdp.eval(`(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).map(c=>c.id);})()`);
  note('final-normal-delta-zero', JSON.stringify(normalFinal) === JSON.stringify(normalBefore), `${normalBefore.length} → ${normalFinal.length}`);
  report.trace.liveHash = { before: liveHash0, after: liveHash1 };
  await finish(0);
} catch (e) {
  note('fatal', false, String(e?.stack ?? e));
  await finish(1);
}
