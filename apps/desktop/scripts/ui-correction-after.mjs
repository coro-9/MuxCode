// AFTER-capture for the Personal→MuxBot structural UI correction.
// Launches the CURRENT dist build over CDP and verifies the corrected
// product model: ONE global MuxBot entry → MuxBot scene → [Personal|Studio]
// mode switch → chat-first Personal surface + unchanged Studio.
// Creates disposable local-engine personal bots for the capture and removes
// them afterwards so handoff state stays first-run.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = process.argv[2] !== undefined ? resolve(process.argv[2]) : join(repo, 'evidence', 'ui-correction-after');
mkdirSync(join(evidence, 'screenshots'), { recursive: true });

const PORT = 9342;
const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron.exe');
const report = { startedAt: new Date().toISOString(), steps: [], screenshots: [], checks: {} };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: String(detail ?? '').slice(0, 2000), at: new Date().toISOString() });
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${step} — ${String(detail ?? '').slice(0, 200)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpTargets() { return (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); }

class Cdp {
  ws; seq = 0; pending = new Map();
  static async connect(wsUrl) {
    const c = new Cdp();
    c.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { c.ws.onopen = res; c.ws.onerror = rej; });
    c.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); }
    };
    return c;
  }
  send(method, params = {}, timeoutMs = 10000) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(timer); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); this.pending.delete(id); rej(e); }
    });
  }
  async eval(expression, timeoutMs = 90_000) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }
  async shot(name) {
    try {
      const r = await this.send('Page.captureScreenshot', { format: 'png' }, 20000);
      const file = join(evidence, 'screenshots', `${name}.png`);
      writeFileSync(file, Buffer.from(r.data, 'base64'));
      report.screenshots.push(file);
      return file;
    } catch (e) { report.steps.push({ step: `shot:${name}`, ok: false, detail: String(e) }); return null; }
  }
  close() { try { this.ws?.close(); } catch {} }
}

async function waitPage(timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { const page = (await cdpTargets()).find((t) => t.type === 'page' && !t.url.startsWith('devtools')); if (page) return page; } catch {}
    await sleep(500);
  }
  throw new Error('no CDP page target');
}

const JS = {
  pmList: `(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:r.error;})()`,
  pmCreate: (name, color) => `(async()=>{const r=await window.muxPersonal.create({requestId:'after-${name}-'+Date.now(),name:'${name}',color:'${color}',engine:{kind:'local'},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok?r.value:r.error;})()`,
  pmRemove: (id) => `(async()=>{const r=await window.muxPersonal.remove({botId:'${id}'});return r.ok;})()`,
  pmSelect: (id) => `(async()=>{const r=await window.muxPersonal.select('${id}');return r.ok;})()`,
  normalCount: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).length;})()`,
  normalNames: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).map(c=>c.title??c.name??'');})()`,
  settings: `(async()=>{const p=await window.museCode.getSettings();return {closeToTray:p.closeToTray,windowCloseBehavior:p.windowCloseBehavior,theme:p.theme};})()`,
  waitFor: (sel, ms = 30000) => `(async()=>{const end=Date.now()+${ms};while(Date.now()<end){if(document.querySelector('${sel}'))return true;await new Promise(r=>setTimeout(r,300));}return false;})()`,
};

const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env });
let cdp = null;
const done = async (code) => {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'after-report.json'), JSON.stringify(report, null, 2));
  try { if (cdp) { try { await cdp.send('Browser.close'); } catch {} cdp.close(); } } finally { try { child.kill(); } catch {} process.exit(code); }
};
setTimeout(() => void done(2), 420_000);

try {
  const page = await waitPage();
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  note('launched', true, page.url);
  await cdp.eval(`(async()=>{const end=Date.now()+45000;while(Date.now()<end){if(document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal&&window.muxBot&&window.museCode)return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
  await sleep(1200);

  const priorPrefs = await cdp.eval(JS.settings);
  report.checks.priorPrefs = priorPrefs;
  const normalBefore = await cdp.eval(JS.normalCount);
  const normalNamesBefore = await cdp.eval(JS.normalNames);
  note('normal-chat-baseline', typeof normalBefore === 'number', `conversations=${normalBefore}`);

  // ── NAV: one global MuxBot entry, no Personal entry ────────────────────────
  const nav = await cdp.eval(`(()=>{
    const rows=[...document.querySelectorAll('.rail [data-nav]')].map(e=>e.getAttribute('data-nav'));
    return { rows, personalEntries: rows.filter(r=>r==='personal').length, muxbotEntries: rows.filter(r=>r==='muxbot').length };
  })()`);
  note('nav-one-muxbot-entry', nav.muxbotEntries === 1 && nav.personalEntries === 0, JSON.stringify(nav));
  await cdp.shot('AFTER-01-global-sidebar-one-muxbot');

  // ── Open MuxBot → modebar + default Personal hero ──────────────────────────
  await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
  const sceneUp = await cdp.eval(JS.waitFor('.muxbot-modebar'));
  note('muxbot-modebar', sceneUp === true, 'mode switch mounted inside MuxBot');
  // Persisted view may be 'studio' — land on Personal deterministically.
  await cdp.eval(`(()=>{document.querySelector('[data-muxbot-view="personal"]')?.click();return true;})()`);
  await cdp.eval(JS.waitFor('.pm-page, .pm-hero, .muxbot-stage', 30000));
  await sleep(1000);
  const switchInfo = await cdp.eval(`(()=>{
    const tabs=[...document.querySelectorAll('.muxbot-view-switch [role="tab"]')].map(b=>({label:(b.textContent||'').trim(),selected:b.getAttribute('aria-selected')}));
    return { tabs, view: document.querySelector('[data-muxbot-view]')?.getAttribute('data-muxbot-view') };
  })()`);
  note('view-switch-two-tabs', switchInfo.tabs.length === 2, JSON.stringify(switchInfo));
  await cdp.shot('AFTER-02-personal-firstuse-hero');
  const heroInfo = await cdp.eval(`(()=>{
    const h=document.querySelector('.pm-hero'); if(!h) return { hero:false };
    const st=h.querySelector('.mxc-v2 .station');
    return { hero:true, canonicalChar: !!st, state: st?.getAttribute('data-state'), motion: st?.getAttribute('data-motion') };
  })()`);
  note('hero-canonical-character', heroInfo.hero === true && heroInfo.canonicalChar === true, JSON.stringify(heroInfo));

  // ── Create sheet (fits viewport, compact) ─────────────────────────────────
  await cdp.eval(`(()=>{[...document.querySelectorAll('button')].find(b=>/^Create MuxBot$/.test((b.textContent||'').trim())||b.getAttribute('data-trigger-key')==='pm-new-bot')?.click();return true;})()`);
  await cdp.eval(JS.waitFor('.pm-sheet'));
  await cdp.eval(`(async()=>{const end=Date.now()+8000;while(Date.now()<end){if(document.querySelectorAll('.pm-engine').length>1)return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
  await sleep(400);
  const sheetInfo = await cdp.eval(`(()=>{
    const s=document.querySelector('.pm-sheet'); if(!s) return null;
    const r=s.getBoundingClientRect();
    return { top:r.top, bottom:r.bottom, withinViewport: r.top >= -2 && r.bottom <= window.innerHeight + 2, swatches: document.querySelectorAll('.pm-swatch').length, brains: document.querySelectorAll('.pm-engine').length, canonicalPreview: !!s.querySelector('.mxc-v2 .station') };
  })()`);
  note('create-sheet-fits', sheetInfo !== null && sheetInfo.withinViewport === true, JSON.stringify(sheetInfo));
  await cdp.shot('AFTER-03-create-sheet');

  // ── Standby micro-animation evidence on the live sheet preview ────────────
  // (Real bots may be 'stopped' when their engine seat is unavailable — the
  // preview is the guaranteed standby/idle surface.)
  const animInfo = await cdp.eval(`(()=>{
    const st=document.querySelector('.pm-sheet .mxc-v2 .station'); if(!st) return null;
    const el=(q)=>st.querySelector(q);
    const cs=(e)=>e?getComputedStyle(e).animationName:null;
    const vis=(e)=>e?getComputedStyle(e).display:null;
    return { state:st.getAttribute('data-state'), motion:st.getAttribute('data-motion'), blinkAnim:cs(el('.eye-blink')), rigAnim:cs(el('.robot-rig')), awake:vis(el('.awake-eyes')), asleep:vis(el('.sleep-eyes')) };
  })()`);
  note('standby-eyes-open-blink', animInfo !== null && animInfo.state === 'standby' && /eye-blink/.test(animInfo.blinkAnim ?? '') && animInfo.awake !== 'none' && animInfo.asleep === 'none', JSON.stringify(animInfo));

  // Frame burst: pixel diff proves a live, subtle animation loop.
  const frames = [];
  for (let i = 0; i < 6; i++) {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, 20000);
    frames.push(createHash('sha256').update(Buffer.from(r.data, 'base64')).digest('hex'));
    await sleep(320);
  }
  const distinct = new Set(frames).size;
  note('animation-frames-live', distinct > 1, `distinctFrames=${distinct}/6`);

  // Reduced-motion: animation names must collapse to none while state stays readable.
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(400);
  const reducedInfo = await cdp.eval(`(()=>{
    const st=document.querySelector('.pm-sheet .mxc-v2 .station'); if(!st) return null;
    const el=(q)=>st.querySelector(q);
    return { blinkAnim: getComputedStyle(el('.eye-blink')).animationName, rigAnim: getComputedStyle(el('.robot-rig')).animationName, state: st.getAttribute('data-state'), awake: getComputedStyle(el('.awake-eyes')).display };
  })()`);
  note('reduced-motion-respected', reducedInfo !== null && (reducedInfo.blinkAnim === 'none' || reducedInfo.blinkAnim === '') && (reducedInfo.rigAnim === 'none' || reducedInfo.rigAnim === '') && reducedInfo.awake !== 'none', JSON.stringify(reducedInfo));
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
  await sleep(300);

  // Fill name → real create through the sheet (default brain = MU-1 local).
  await cdp.eval(`(()=>{
    const input=document.querySelector('#pm-create-name');
    const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    setter.call(input,'Milo'); input.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  })()`);
  await sleep(300);
  await cdp.eval(`(()=>{[...document.querySelectorAll('button')].find(b=>/^Create Milo$/.test((b.textContent||'').trim()))?.click();return true;})()`);
  await cdp.eval(JS.waitFor('.pm-conv, .pm-bot', 20000));
  await sleep(1000);
  await cdp.shot('AFTER-04-personal-conversation');

  // Two more bots via the real API → multi-bot rail.
  await cdp.eval(JS.pmCreate('Nova', 'violet'));
  await cdp.eval(JS.pmCreate('Scout', 'mint'));
  await sleep(1200);
  const bots = await cdp.eval(JS.pmList);
  const railInfo = await cdp.eval(`(()=>{
    const rows=[...document.querySelectorAll('.pm-bot')].map(r=>({name:r.querySelector('.pm-bot-name')?.textContent,sub:r.querySelector('.pm-bot-sub')?.textContent,status:r.querySelector('.pm-state')?.textContent}));
    const rail=document.querySelector('.pm-rail'); const rect=rail?.getBoundingClientRect();
    return { rows, railWidth: rect?.width, stations: rail ? rail.querySelectorAll('.mxc-v2 .station').length : 0 };
  })()`);
  note('multi-bot-rail', railInfo.rows.length >= 3 && railInfo.stations >= 3 && railInfo.railWidth >= 180 && railInfo.railWidth <= 300, JSON.stringify(railInfo));
  // Reselect Milo for the conversation shot.
  const milo = (bots?.bots ?? []).find((b) => b.name === 'Milo');
  if (milo) await cdp.eval(JS.pmSelect(milo.id));
  await sleep(600);
  await cdp.shot('AFTER-05-multibot-rail');

  // ── Stopped state: eyes closed, no motion (real disconnected-local bots) ───
  const stoppedInfo = await cdp.eval(`(()=>{
    const st=document.querySelector('.pm-rail .mxc-v2 .station'); if(!st) return null;
    const el=(q)=>st.querySelector(q);
    const vis=(e)=>e?getComputedStyle(e).display:null;
    return { state:st.getAttribute('data-state'), motion:st.getAttribute('data-motion'), awake:vis(el('.awake-eyes')), asleep:vis(el('.sleep-eyes')), blinkAnim:(()=>{const e=el('.eye-blink');return e?getComputedStyle(e).animationName:null;})() };
  })()`);
  note('stopped-eyes-closed', stoppedInfo !== null && stoppedInfo.state === 'stopped' && stoppedInfo.awake === 'none' && stoppedInfo.asleep !== 'none', JSON.stringify(stoppedInfo));

  // ── Tasks drawer ───────────────────────────────────────────────────────────
  if (milo) {
    await cdp.eval(`(async()=>{const at=new Date(Date.now()+86400000).toISOString();const r=await window.muxPersonal.taskCreate({botId:'${milo.id}',prompt:'Collect UI evidence summary',type:'once',schedule:{kind:'once',at}});return r.ok?r.error===undefined:r.error;})()`);
    await sleep(500);
    await cdp.eval(`(()=>{[...document.querySelectorAll('.pm-conv-head button')].find(b=>/Tasks/.test(b.textContent||''))?.click();return true;})()`);
    await cdp.eval(JS.waitFor('.pm-tasks', 10000));
    await sleep(400);
    await cdp.shot('AFTER-06-tasks-drawer');
    await cdp.eval(`(()=>{document.querySelector('.pm-tasks [data-close], .pm-tasks button[data-close]')?.click();return true;})()`).catch(() => {});
    await cdp.eval(`(()=>{const t=document.querySelector('.pm-tasks');if(!t)return true;const b=[...t.querySelectorAll('button')].find(x=>/Close|Done|×/i.test(x.textContent||''));b?.click();return true;})()`).catch(() => {});
    await sleep(300);
    await cdp.eval(`(()=>{const d=document.querySelector('.pm-tasks');if(d&&getComputedStyle(d).display!=='none'){document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));}return true;})()`).catch(() => {});
  }

  // ── Manage dialog (secondary controls) ─────────────────────────────────────
  await cdp.eval(`(()=>{document.querySelector('.pm-conv-head [aria-label^="Manage"]')?.click();return true;})()`);
  await sleep(600);
  const manageOpen = await cdp.eval(`(()=>!!document.querySelector('#pm-manage-name'))()`);
  note('manage-dialog', manageOpen === true, `open=${manageOpen}`);
  await cdp.shot('AFTER-07-manage-dialog');
  await cdp.eval(`(()=>{document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return true;})()`).catch(() => {});
  await sleep(300);

  // ── Switch to Studio — unchanged surface ───────────────────────────────────
  await cdp.eval(`(()=>{document.querySelector('[data-muxbot-view="studio"]')?.click();return true;})()`);
  await cdp.eval(JS.waitFor('.mb-shell, .muxbot-stage', 30000));
  await sleep(1800);
  await cdp.shot('AFTER-09-studio-overview');
  const studioCheck = await cdp.eval(`(()=>{
    return { shell: !!document.querySelector('.mb-shell'), hiddenPersonal: document.querySelector('[data-muxbot-pane="personal"]')?.hidden ?? 'absent', view: document.querySelector('.muxbot-shell')?.getAttribute('data-muxbot-view') };
  })()`);
  note('studio-preserved', studioCheck.shell === true || studioCheck.view === 'studio', JSON.stringify(studioCheck));

  const stList = await cdp.eval(`(async()=>{const r=await window.muxBot.list();return r.ok?r.value:r.error;})()`);
  const projects = stList?.projects ?? [];
  if (projects.length > 0) {
    const pid = stList.selectedProjectId ?? projects[0].id;
    await cdp.eval(`(async()=>{const r=await window.muxBot.selectProject('${pid}');return r.ok;})()`);
    await sleep(1600);
    await cdp.shot('AFTER-10-studio-project');
    const stInfo = await cdp.eval(`(()=>{
      const st=document.querySelector('.mb-shell .mxc-v2 .station');
      if(!st) return null;
      const eb=st.querySelector('.eye-blink');
      return { count: document.querySelectorAll('.mb-shell .mxc-v2 .station').length, state: st.getAttribute('data-state'), motion: st.getAttribute('data-motion'), eyesAnim: eb ? getComputedStyle(eb).animationName : null };
    })()`);
    note('studio-station-animated', stInfo !== null && stInfo.count > 0, JSON.stringify(stInfo));
    await cdp.shot('AFTER-11-studio-station-face');
  }

  // ── Switch back to Personal — state preserved (keep-alive) ────────────────
  await cdp.eval(`(()=>{document.querySelector('[data-muxbot-view="personal"]')?.click();return true;})()`);
  await sleep(800);
  const preserved = await cdp.eval(`(()=>{
    const pane=document.querySelector('[data-muxbot-pane="personal"]');
    return { visible: pane && !pane.hidden, railRows: document.querySelectorAll('.pm-bot').length, conv: !!document.querySelector('.pm-conv, .pm-hero') };
  })()`);
  note('switch-preserves-state', preserved.visible === true && preserved.railRows >= 3, JSON.stringify(preserved));
  await cdp.shot('AFTER-12-personal-back-from-studio');

  // ── Responsive ─────────────────────────────────────────────────────────────
  const responsive = {};
  for (const [w, h] of [[1280, 720], [1366, 768], [1920, 1080]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const ov = await cdp.eval(`(()=>{const e=document.scrollingElement||document.documentElement;return{sw:e.scrollWidth,iw:window.innerWidth,modebar:!!document.querySelector('.muxbot-modebar'),rail:!!document.querySelector('.pm-rail'),composer:!!document.querySelector('.pm-composer'),switchVisible:(()=>{const r=document.querySelector('.muxbot-view-switch')?.getBoundingClientRect();return r?r.right<=window.innerWidth&&r.left>=0:false;})()};})()`);
    responsive[`${w}x${h}`] = ov;
    note(`responsive-${w}x${h}`, ov.modebar === true && ov.sw <= ov.iw + 2, JSON.stringify(ov));
    await cdp.shot(`AFTER-responsive-${w}x${h}`);
  }
  report.checks.responsive = responsive;
  await cdp.send('Emulation.clearDeviceMetricsOverride', {});

  // ── Themes (persisted pref → real applied theme) ───────────────────────────
  const themeInfo = {};
  for (const theme of ['dark', 'light']) {
    await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:'${theme}'});return true;})()`);
    await cdp.eval(`(()=>{location.reload();return true;})()`);
    await sleep(3000);
    await cdp.eval(`(async()=>{const end=Date.now()+30000;while(Date.now()<end){if(window.muxPersonal&&document.querySelector('[data-nav="muxbot"]'))return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
    await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
    await cdp.eval(JS.waitFor('.pm-page, .muxbot-modebar', 20000));
    await sleep(800);
    themeInfo[theme] = await cdp.eval(`(()=>({attr:document.documentElement.getAttribute('data-theme'),bg:getComputedStyle(document.body).backgroundColor}))()`);
    await cdp.shot(`AFTER-theme-${theme}`);
  }
  note('themes-render', themeInfo.dark?.attr === 'dark' && themeInfo.light?.attr === 'light' && themeInfo.dark?.bg !== themeInfo.light?.bg, JSON.stringify(themeInfo));
  if (priorPrefs?.theme) {
    await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:${JSON.stringify(priorPrefs.theme)}});return true;})()`);
  }

  // ── Normal-chat isolation delta ────────────────────────────────────────────
  const normalAfter = await cdp.eval(JS.normalCount);
  const normalNamesAfter = await cdp.eval(JS.normalNames);
  const botNames = (bots?.bots ?? []).map((b) => b.name);
  const leaks = (normalNamesAfter ?? []).filter((n) => botNames.includes(n));
  note('normal-chat-delta-zero', normalAfter === normalBefore, `before=${normalBefore} after=${normalAfter}`);
  note('recent-chats-no-personal-bots', leaks.length === 0, `leaks=${JSON.stringify(leaks)}`);

  // ── Cleanup: remove capture bots → first-run handoff state ────────────────
  for (const b of bots?.bots ?? []) {
    if (['Milo', 'Nova', 'Scout'].includes(b.name)) await cdp.eval(JS.pmRemove(b.id));
  }
  await sleep(800);
  const finalList = await cdp.eval(JS.pmList);
  note('cleanup-bots-removed', (finalList?.bots ?? []).filter((b) => ['Milo', 'Nova', 'Scout'].includes(b.name)).length === 0, `remaining=${(finalList?.bots ?? []).length}`);

  await done(0);
} catch (e) {
  note('fatal', false, String(e?.stack ?? e));
  await done(1);
}
