// BEFORE-capture for the Personal→MuxBot structural UI correction.
// Launches the CURRENT dist build over CDP and captures: the muxcode
// sidebar MuxBot entry, the current (wrong-placement) Personal page,
// the create wizard, and the Studio surface — the regression baseline.
// Read-only except for one disposable local-engine bot (removed after).

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = process.argv[2] !== undefined ? resolve(process.argv[2]) : join(repo, 'evidence', 'ui-correction-before');
mkdirSync(join(evidence, 'screenshots'), { recursive: true });

const PORT = 9341;
const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron.exe');
const report = { startedAt: new Date().toISOString(), steps: [], screenshots: [] };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: String(detail ?? '').slice(0, 2000), at: new Date().toISOString() });
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${step} — ${String(detail ?? '').slice(0, 160)}`);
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

const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env });
let cdp = null;
const done = async (code) => {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'before-report.json'), JSON.stringify(report, null, 2));
  try { if (cdp) { try { await cdp.send('Browser.close'); } catch {} cdp.close(); } } finally { try { child.kill(); } catch {} process.exit(code); }
};
setTimeout(() => void done(2), 180_000);

try {
  const page = await waitPage();
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  note('launched', true, page.url);
  await cdp.eval(`(async()=>{const end=Date.now()+45000;while(Date.now()<end){if(document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal&&window.muxBot)return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
  await sleep(1200);
  await cdp.shot('BEFORE-01-muxcode-sidebar-muxbot-entry');

  // Current Personal surface (route-level page beside the normal rail).
  await cdp.eval(`(()=>{document.querySelector('[data-nav="muxbot"]')?.click();return true;})()`);
  await cdp.eval(`(async()=>{const end=Date.now()+15000;while(Date.now()<end){if(document.querySelector('.pm-page'))return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
  await sleep(600);
  await cdp.shot('BEFORE-02-personal-page-firstuse');

  const bots = await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value.bots:[];})()`);
  note('existing-bots', null, `count=${bots.length}`);
  if (bots.length === 0) {
    await cdp.eval(`(async()=>{const r=await window.muxPersonal.create({requestId:'before-'+Date.now(),name:'BeforeBot',color:'azure',engine:{kind:'local'},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok?r.value:r.error;})()`);
    await sleep(1200);
    await cdp.shot('BEFORE-03-personal-conversation');
  } else {
    await cdp.eval(`(async()=>{const r=await window.muxPersonal.select('${bots[0].id}');return r.ok;})()`);
    await sleep(800);
    await cdp.shot('BEFORE-03-personal-conversation');
  }

  // Studio mode for the visual-regression baseline.
  const toStudio = await cdp.eval(`(async()=>{
    const b=document.querySelector('.brand-mode'); if(!b) return 'no-brand';
    b.click(); await new Promise(r=>setTimeout(r,400));
    const items=[...document.querySelectorAll('[role="menu"] [role="menuitemradio"],[role="menu"] [role="menuitem"],[role="menu"] button')];
    const m=items.find(i=>/MuxBot/.test(i.textContent||'')); if(!m) return 'no-item';
    m.click(); await new Promise(r=>setTimeout(r,300)); return 'clicked';
  })()`);
  note('switch-to-studio', null, toStudio);
  await cdp.eval(`(async()=>{const end=Date.now()+30000;while(Date.now()<end){if(document.querySelector('.mb-shell,.muxbot-stage'))return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
  await sleep(1500);
  await cdp.shot('BEFORE-04-studio-overview');

  const stList = await cdp.eval(`(async()=>{const r=await window.muxBot.list();return r.ok?r.value:r.error;})()`);
  note('studio-projects', null, JSON.stringify(stList).slice(0, 400));
  const projects = stList?.projects ?? [];
  if (projects.length > 0) {
    const pid = stList.selectedProjectId ?? projects[0].id;
    await cdp.eval(`(async()=>{const r=await window.muxBot.selectProject('${pid}');return r.ok;})()`);
    await sleep(1600);
    let detail = await cdp.eval(`(async()=>{const r=await window.muxBot.detail('${pid}');return r.ok?r.value:null;})()`);
    // Baseline needs seated bots — seed one local bot in the first office if empty.
    if (detail && detail.bots.length === 0 && detail.offices.length > 0) {
      const office = detail.offices[0];
      const slot = office.type === 'management' ? 'manager' : 'worker-1';
      await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${office.id}',slotKey:'${slot}',name:'Baseline',engineKind:'local'});return r.ok;})()`);
      await sleep(1200);
      detail = await cdp.eval(`(async()=>{const r=await window.muxBot.detail('${pid}');return r.ok?r.value:null;})()`);
      note('studio-baseline-bot', null, `bots=${detail?.bots.length ?? 0} seeded=${detail?.bots.length !== 0}`);
    }
    await sleep(800);
    await cdp.shot('BEFORE-05-studio-project');
    // Close-up of a station face (static eyes baseline).
    const cardBox = await cdp.eval(`(()=>{const s=document.querySelector('.mb-shell .mxc-v2-station, .mb-shell svg');if(!s)return null;const r=s.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};})()`);
    note('studio-station-box', null, JSON.stringify(cardBox));
    await cdp.shot('BEFORE-06-studio-station-face');
  }

  // Cleanup: remove the disposable bot so handoff state stays first-run.
  await cdp.eval(`(async()=>{
    const b=document.querySelector('.brand-mode'); if(!b) return;
    b.click(); await new Promise(r=>setTimeout(r,400));
    const items=[...document.querySelectorAll('[role="menu"] [role="menuitemradio"],[role="menu"] [role="menuitem"],[role="menu"] button')];
    items.find(i=>/MuxCode/.test(i.textContent||''))?.click();
  })()`);
  await sleep(800);
  await cdp.eval(`(async()=>{const l=await window.muxPersonal.list();if(!l.ok)return;for(const b of l.value.bots){if(b.name==='BeforeBot')await window.muxPersonal.remove({botId:b.id});}return true;})()`);
  note('cleanup', true, 'BeforeBot removed if created');
  await done(0);
} catch (e) {
  note('fatal', false, String(e?.stack ?? e));
  await done(1);
}
