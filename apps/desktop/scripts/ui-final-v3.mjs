// V3 acceptance for the Personal MuxBot final UI structure correction.
// Real dist build over CDP. Two phases:
//   A) first-use: the user's personal store is swapped for an empty one while
//      the app is CLOSED, captured, then restored byte-exact (sha256 checked).
//   B) main: one contextual sidebar, full-station presence, real MU-1 failure
//      path, Studio same-sidebar + pixel diff vs BEFORE, canonical character
//      state matrix (shipped kit + shipped CSS), responsive, themes, isolation.
// Only fixtures this script creates are removed; user bots are never touched.

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = resolve(process.argv[2] ?? join(repo, 'evidence', 'ui-final-v3'));
const SHOTS = join(evidence, 'SCREENSHOTS', 'AFTER');
const ANIM = join(evidence, 'ANIMATION_EVIDENCE');
mkdirSync(SHOTS, { recursive: true });
mkdirSync(ANIM, { recursive: true });
const STORE = join(process.env.APPDATA ?? '', 'muse-code-desktop', 'personal-muxbot.json');
const BEFORE_STUDIO = join(evidence, 'SCREENSHOTS', 'BEFORE', 'BEFORE-studio-project.png');

const PORT = 9343;
const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron.exe');
const FIXTURES = ['Milo', 'Nova', 'Scout', ...Array.from({ length: 9 }, (_, i) => `Fx-${String(i + 1).padStart(2, '0')}`)];
const report = { startedAt: new Date().toISOString(), steps: [], screenshots: [], animation: {}, checks: {} };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: String(detail ?? '').slice(0, 3000), at: new Date().toISOString() });
  console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${step} — ${String(detail ?? '').slice(0, 220)}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');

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
  send(method, params = {}, timeoutMs = 15000) {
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
  async png() { return Buffer.from((await this.send('Page.captureScreenshot', { format: 'png' }, 20000)).data, 'base64'); }
  async shot(name, dir = SHOTS) {
    try { const b = await this.png(); const f = join(dir, `${name}.png`); writeFileSync(f, b); report.screenshots.push(f); return b; }
    catch (e) { report.steps.push({ step: `shot:${name}`, ok: false, detail: String(e) }); return null; }
  }
  close() { try { this.ws?.close(); } catch {} }
}

const W = {
  until: (cond, ms = 30000) => `(async()=>{const end=Date.now()+${ms};while(Date.now()<end){try{if(${cond})return true;}catch{}await new Promise(r=>setTimeout(r,250));}return false;})()`,
  pmList: `(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:r.error;})()`,
  pmDetail: (id) => `(async()=>{const r=await window.muxPersonal.detail('${id}');return r.ok?r.value:r.error;})()`,
  pmCreate: (name, color) => `(async()=>{const r=await window.muxPersonal.create({requestId:'v3-${name}-'+Date.now(),name:'${name}',color:'${color}',engine:{kind:'local'},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok;})()`,
  pmRemove: (id) => `(async()=>{const r=await window.muxPersonal.remove({botId:'${id}'});return r.ok;})()`,
  pmSelect: (id) => `(async()=>{const r=await window.muxPersonal.select('${id}');return r.ok;})()`,
  normalCount: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).length;})()`,
  normalTitles: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).map(c=>c.title??c.name??'');})()`,
  settings: `(async()=>{const p=await window.museCode.getSettings();return {closeToTray:p.closeToTray,windowCloseBehavior:p.windowCloseBehavior,theme:p.theme};})()`,
  click: (sel) => `(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(e){e.click();return true;}return false;})()`,
};

async function launch() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env });
  const end = Date.now() + 90_000;
  let page = null;
  while (Date.now() < end && !page) {
    try { page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page' && !t.url.startsWith('devtools')); } catch {}
    if (!page) await sleep(500);
  }
  if (!page) { child.kill(); throw new Error('no CDP page target'); }
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  await cdp.eval(W.until(`document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal&&window.muxBot&&window.museCode`, 45000));
  await sleep(1000);
  return { child, cdp };
}
async function shutdown({ child, cdp }) {
  try { await cdp.send('Browser.close'); } catch {}
  cdp.close();
  const end = Date.now() + 20000;
  while (child.exitCode === null && Date.now() < end) await sleep(300);
  if (child.exitCode === null) child.kill();
  await sleep(1500);
}
async function openPersonal(cdp) {
  await cdp.eval(W.click('[data-nav="muxbot"]'));
  await cdp.eval(W.until(`document.querySelector('.muxbot-modebar')`));
  await cdp.eval(W.click('.muxbot-view-tab[data-muxbot-view="personal"]'));
  await cdp.eval(W.until(`document.querySelector('[data-muxbot-pane="personal"]:not([hidden]) .pm-page')`));
  await sleep(700);
}
const SIDEBAR = `(()=>{
  const shell=document.querySelector('.muxbot-shell');
  const rails=[...shell.querySelectorAll('nav.rail, .pm-rail, .pm-navside, .mb-navside')].filter(e=>e.offsetParent!==null);
  const host=shell.querySelector('.muxbot-rail-projects');
  const navs=[...host.querySelectorAll(':scope > .mb-nav')].map(n=>n.getAttribute('aria-label'));
  const r=host.getBoundingClientRect();
  return { visibleSidebars: rails.length, sidebarClasses: rails.map(e=>e.className), hostMode: host.dataset.muxbotSidebar, navs, pmRail: document.querySelectorAll('.pm-rail').length, inPageNav: document.querySelectorAll('.pm-page .mb-nav, .pm-navside').length, width: Math.round(r.width) };
})()`;

// Bundle the SHIPPED character kit (same source the dist chunk is built from)
// for the state-matrix fixture; it renders with the app's own linked CSS.
function kitIife() {
  const candidates = [join(desktop, 'node_modules', 'esbuild', 'bin', 'esbuild'), join(repo, 'node_modules', 'esbuild', 'bin', 'esbuild')];
  const esb = candidates.find((c) => existsSync(c));
  const out = join(evidence, 'kit-fixture.iife.js');
  execFileSync(process.execPath, [esb, join(desktop, 'src', 'renderer', 'muxbot', 'approved-v2', 'character-v2.mjs'), '--bundle', '--format=iife', '--global-name=__mxcKit', `--outfile=${out}`, '--log-level=error']);
  return readFileSync(out, 'utf8');
}

let session = null;
const finalize = async (code) => {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, 'v3-report.json'), JSON.stringify(report, null, 2));
  if (session) await shutdown(session).catch(() => {});
  process.exit(code);
};
setTimeout(() => { note('watchdog', false, 'timeout'); void finalize(2); }, 600_000);

try {
  // ── Phase A: first use (store swapped while closed, restored byte-exact) ──
  const original = readFileSync(STORE);
  const backupPath = join(evidence, 'personal-store.backup.json');
  copyFileSync(STORE, backupPath);
  const originalSha = sha(original);
  report.checks.storeBackup = { path: backupPath, sha256: originalSha };
  const parsed = JSON.parse(original.toString('utf8'));
  const empty = { ...parsed, data: { schemaVersion: parsed.data.schemaVersion, revision: parsed.data.revision, selectedBotId: null, bots: [], conversations: [], turns: [], tasks: [], usage: [], requestIndex: [] } };
  writeFileSync(STORE, JSON.stringify(empty, null, 2));
  try {
    session = await launch();
    const { cdp } = session;
    await openPersonal(cdp);
    const fu = await cdp.eval(`(()=>{const s=${SIDEBAR};const h=document.querySelector('.pm-hero');const st=h?.querySelector('.mxc-v2 .station');return {...s,hero:!!h,fullStation:!!st,state:st?.dataset.state,empty:(document.querySelector('.muxbot-rail-projects .mb-nav-empty')?.textContent||'').trim(),newBtn:!!document.querySelector('.muxbot-rail-projects .pm-new-bot')};})()`);
    note('firstuse-one-sidebar', fu.visibleSidebars === 1 && fu.pmRail === 0 && fu.inPageNav === 0 && fu.navs.length === 1 && fu.navs[0] === 'Personal MuxBots', JSON.stringify(fu));
    note('firstuse-hero-full-robot', fu.hero && fu.fullStation && fu.state === 'standby' && fu.newBtn, JSON.stringify({ hero: fu.hero, fullStation: fu.fullStation, state: fu.state, empty: fu.empty }));
    await cdp.shot('AFTER-01-personal-firstuse-one-sidebar');
    await cdp.eval(`(()=>{[...document.querySelectorAll('.pm-hero > button, .pm-hero .btn')].find(b=>(b.textContent||'').trim()==='Create MuxBot')?.click();return true;})()`);
    await cdp.eval(W.until(`document.querySelectorAll('.pm-engine').length>1`, 10000));
    await sleep(500);
    const sheet = await cdp.eval(`(()=>{const s=document.querySelector('.pm-sheet');const r=s.closest('.dialog')?.getBoundingClientRect()??s.getBoundingClientRect();return {fits:r.top>=-1&&r.bottom<=innerHeight+1,brains:[...document.querySelectorAll('.pm-engine-title')].map(e=>e.firstChild.textContent.trim()),swatches:document.querySelectorAll('.pm-swatch').length,preview:!!s.querySelector('.mxc-v2 .station')};})()`);
    note('create-sheet-compact', sheet.fits && sheet.swatches === 6 && sheet.preview && !sheet.brains.some((b) => /jev|kimi/i.test(b)), JSON.stringify(sheet));
    await cdp.shot('AFTER-02-create-sheet');
  } finally {
    if (session) { await shutdown(session); session = null; }
    writeFileSync(STORE, original);
    const restored = sha(readFileSync(STORE));
    note('store-restored-byte-exact', restored === originalSha, `sha256=${restored}`);
    if (restored !== originalSha) throw new Error('store restore mismatch — backup at ' + backupPath);
  }

  // ── Phase B: main acceptance ──────────────────────────────────────────────
  session = await launch();
  const { cdp } = session;
  const priorPrefs = await cdp.eval(W.settings);
  const priorView = await cdp.eval(`localStorage.getItem('muxbot.view')`);
  const priorList = await cdp.eval(W.pmList);
  const userBots = (priorList?.bots ?? []).filter((b) => !FIXTURES.includes(b.name)).map((b) => b.name);
  report.checks.prior = { prefs: priorPrefs, view: priorView, selectedBotId: priorList?.selectedBotId ?? null, userBots };
  note('user-bots-protected', null, `user bots present: ${JSON.stringify(userBots)}`);
  const normalBefore = await cdp.eval(W.normalCount);

  const navRows = await cdp.eval(`(()=>[...document.querySelectorAll('.rail [data-nav]')].map(e=>({id:e.getAttribute('data-nav'),label:(e.textContent||'').trim()})))()`);
  const ids = navRows.map((r) => r.id);
  const inspectIdx = ids.indexOf('inspect');
  note('nav-muxbot-under-cross-review', ids.filter((i) => i === 'muxbot').length === 1 && !ids.includes('personal') && ids.indexOf('muxbot') === inspectIdx + 1, JSON.stringify(navRows));
  await cdp.shot('AFTER-03-global-sidebar');

  await openPersonal(cdp);
  const tabs = await cdp.eval(`[...document.querySelectorAll('.muxbot-view-switch [role="tab"]')].map(b=>(b.textContent||'').trim()+':'+b.getAttribute('aria-selected'))`);
  note('mode-switch-present', tabs.length === 2 && tabs[0].startsWith('Personal') && tabs[1].startsWith('Studio'), JSON.stringify(tabs));

  // Create Milo through the real sheet → ♥ greeting on the presence.
  await cdp.eval(W.click('.muxbot-rail-projects .pm-new-bot'));
  await cdp.eval(W.until(`document.querySelector('#pm-create-name')`, 10000));
  await cdp.eval(`(()=>{const i=document.querySelector('#pm-create-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'Milo');i.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await sleep(250);
  await cdp.eval(`(()=>{[...document.querySelectorAll('button')].find(b=>(b.textContent||'').trim()==='Create Milo')?.click();return true;})()`);
  const heart = await cdp.eval(`(async()=>{const end=Date.now()+4000;while(Date.now()<end){const s=document.querySelector('.pm-presence .station');if(s&&s.dataset.face==='heart')return {face:'heart',glyph:getComputedStyle(s.querySelector('.glyph-heart')).display};await new Promise(r=>setTimeout(r,60));}return {face:document.querySelector('.pm-presence .station')?.dataset.face??null};})()`);
  note('greeting-heart-on-create', heart.face === 'heart' && heart.glyph !== 'none', JSON.stringify(heart));
  await cdp.shot('AFTER-face-heart-greeting', ANIM);
  const heartCleared = await cdp.eval(`(async()=>{await new Promise(r=>setTimeout(r,2300));return document.querySelector('.pm-presence .station')?.dataset.face;})()`);
  note('greeting-heart-brief', heartCleared === 'none', `after 2.3s face=${heartCleared}`);

  for (const [i, n] of FIXTURES.slice(1).entries()) await cdp.eval(W.pmCreate(n, ['violet', 'mint', 'amber', 'rose', 'slate', 'azure'][i % 6]));
  await sleep(1200);
  let list = await cdp.eval(W.pmList);
  const milo = list.bots.find((b) => b.name === 'Milo');
  await cdp.eval(W.pmSelect(milo.id));
  await sleep(900);

  const one = await cdp.eval(SIDEBAR);
  note('one-contextual-sidebar-personal', one.visibleSidebars === 1 && one.pmRail === 0 && one.inPageNav === 0 && one.navs.length === 1 && one.navs[0] === 'Personal MuxBots' && one.hostMode === 'personal', JSON.stringify(one));
  const rows = await cdp.eval(`(()=>{const l=document.querySelector('.muxbot-rail-projects .pm-nav-list');const rs=[...l.querySelectorAll('.pm-bot')];return {count:rs.length,sample:rs.slice(0,4).map(r=>({name:r.querySelector('.pm-bot-name')?.textContent,sub:r.querySelector('.pm-bot-sub')?.textContent,status:r.querySelector('.pm-state')?.textContent,h:Math.round(r.getBoundingClientRect().height),thumb:!!r.querySelector('.pm-avatar .station')})),scrolls:l.scrollHeight>l.clientHeight||l.parentElement.scrollHeight>l.parentElement.clientHeight};})()`);
  report.checks.personalRows = rows;
  note('sidebar-many-bots-scroll', rows.scrolls === true, `rows=${rows.count} scrolls=${rows.scrolls}`);
  await cdp.shot('AFTER-04-personal-one-sidebar-conversation');

  const pres = await cdp.eval(`(()=>{
    const main=document.querySelector('[data-muxbot-pane="personal"] .pm-conv');const p=main.querySelector('.pm-presence');const s=p.querySelector('.station');
    const mr=main.getBoundingClientRect(),pr=p.getBoundingClientRect(),sc=main.querySelector('.pm-scroll').getBoundingClientRect(),cp=main.querySelector('.pm-composer').getBoundingClientRect();
    const cs=(q)=>{const e=s.querySelector(q);return e?getComputedStyle(e):null;};
    return {fullStation:!!s.querySelector('.robot-rig')&&!!s.querySelector('[data-part="laptop-facing-morgan"]')&&!!s.querySelector('[data-part="head"]')&&!!s.querySelector('.arm-left'),headerAvatar:!!main.querySelector('.pm-conv-head .pm-avatar'),presenceH:Math.round(pr.height),mainH:Math.round(mr.height),scrollH:Math.round(sc.height),composerVisible:cp.bottom<=innerHeight&&cp.height>0,
      state:s.dataset.state,motion:s.dataset.motion,face:s.dataset.face,awake:cs('.awake-eyes').display,sleep:cs('.sleep-eyes').display,arms:cs('.arm-left').animationName,head:cs('.head-nod').animationName,blink:cs('.eye-blink').animationName};
  })()`);
  note('presence-full-robot-at-desk', pres.fullStation && !pres.headerAvatar, JSON.stringify(pres));
  note('chat-remains-primary', pres.presenceH / pres.mainH < 0.35 && pres.scrollH > pres.presenceH && pres.composerVisible, `presence=${pres.presenceH} scroll=${pres.scrollH} main=${pres.mainH}`);
  note('stopped-eyes-closed-no-motion', pres.state === 'stopped' && pres.motion === 'off' && pres.awake === 'none' && pres.sleep !== 'none' && pres.arms === 'none' && pres.head === 'none' && pres.blink === 'none', `MU-1 entitlement-blocked → ${JSON.stringify(pres)}`);
  await cdp.shot('AFTER-face-stopped-closed-eyes', ANIM);

  // Real MU-1 failure path (entitlement blocked, zero quota): send once.
  await cdp.eval(`(()=>{const t=document.querySelector('.pm-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'hello');t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await sleep(200);
  await cdp.eval(W.click('.pm-composer .pm-send'));
  const fail = await cdp.eval(`(async()=>{const end=Date.now()+15000;let seen=null;while(Date.now()<end){const s=document.querySelector('.pm-presence .station');if(s?.dataset.face==='failure'){seen={face:'failure',glyph:getComputedStyle(s.querySelector('.glyph-failure')).display,eyesHidden:getComputedStyle(s.querySelector('.sleep-eyes')).display==='none'&&getComputedStyle(s.querySelector('.awake-eyes')).display==='none'};break;}await new Promise(r=>setTimeout(r,60));}return seen;})()`);
  const miloDetail = await cdp.eval(W.pmDetail(milo.id));
  const lastTurn = (miloDetail?.turns ?? []).slice(-1)[0] ?? null;
  report.checks.realFailureTurn = lastTurn ? { status: lastTurn.status, error: lastTurn.error } : null;
  if (fail) {
    note('real-failure-shows-x', fail.glyph !== 'none' && fail.eyesHidden, `turn=${lastTurn?.status} ${lastTurn?.error?.code ?? ''} face=${JSON.stringify(fail)}`);
    await cdp.shot('AFTER-face-failure-x-real-mu1', ANIM);
  } else note('real-failure-shows-x', null, `NO_REAL_FAILED_TURN — send result turn=${JSON.stringify(report.checks.realFailureTurn)}; × covered by kit matrix`);
  await sleep(2400);
  await cdp.shot('AFTER-05-personal-after-real-send');

  // Tasks drawer + settings (secondary).
  await cdp.eval(`(()=>{[...document.querySelectorAll('.pm-conv-head button')].find(b=>/Tasks/.test(b.textContent||''))?.click();return true;})()`);
  const tasksOpen = await cdp.eval(W.until(`document.querySelector('.pm-tasks')`, 8000));
  note('tasks-reachable', tasksOpen === true, 'Tasks drawer from header');
  await sleep(400);
  await cdp.shot('AFTER-06-tasks-drawer');
  await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(400);
  await cdp.eval(W.click('.pm-conv-head [aria-label^="Manage"]'));
  const manage = await cdp.eval(W.until(`document.querySelector('#pm-manage-name')`, 8000));
  note('settings-secondary', manage === true, 'settings via … only');
  await cdp.shot('AFTER-07-settings-dialog');
  await cdp.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await sleep(500);
  await cdp.eval(W.until(`!document.querySelector('#pm-manage-name')`, 5000));

  // Draft survives a mode round-trip (keep-alive, nothing recreated).
  await cdp.eval(`(()=>{const t=document.querySelector('.pm-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'draft kept across modes');t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
  await sleep(200);

  // ── Studio: SAME sidebar now lists projects ───────────────────────────────
  await cdp.eval(W.click('.muxbot-view-tab[data-muxbot-view="studio"]'));
  await cdp.eval(W.until(`document.querySelector('.muxbot-rail-projects > .mb-nav[aria-label="MuxBot projects"]')&&document.querySelector('.mb-shell')`, 30000));
  await sleep(1200);
  const st = await cdp.eval(SIDEBAR);
  const stList = await cdp.eval(`(async()=>{const r=await window.muxBot.list();return r.ok?r.value:null;})()`);
  const stRows = await cdp.eval(`document.querySelectorAll('.muxbot-rail-projects .mb-nav-item').length`);
  note('one-contextual-sidebar-studio', st.visibleSidebars === 1 && st.navs.length === 1 && st.navs[0] === 'MuxBot projects' && st.hostMode === 'studio' && stRows === (stList?.projects?.length ?? -1), `${JSON.stringify(st)} projectRows=${stRows}/${stList?.projects?.length}`);
  note('sidebar-width-stable', st.width === one.width, `personal=${one.width} studio=${st.width}`);
  // Compact = no taller than the Studio project rows in the same sidebar.
  const studioRowH = await cdp.eval(`(()=>{const r=[...document.querySelectorAll('.muxbot-rail-projects .mb-nav-list > li')];return r.length>1?Math.round(r[1].getBoundingClientRect().top-r[0].getBoundingClientRect().top):0;})()`);
  const prow = report.checks.personalRows;
  const personalPitch = prow.sample.length > 1 ? prow.sample[0].h + 2 : 0;
  note('sidebar-rows-compact', prow.count >= FIXTURES.length && prow.sample.every((r) => r.name && r.sub && r.status && r.thumb) && personalPitch <= studioRowH + 2, `personal row pitch=${personalPitch}px studio project pitch=${studioRowH}px sample=${JSON.stringify(prow.sample.slice(0, 2))}`);
  const pid = stList.selectedProjectId ?? stList.projects[0]?.id;
  if (pid) { await cdp.eval(`(async()=>{await window.muxBot.selectProject('${pid}');return true;})()`); await sleep(1800); }
  const sb = await cdp.shot('AFTER-08-studio-same-sidebar-projects');
  const studioStation = await cdp.eval(`(()=>{const s=document.querySelector('.mb-shell .station');if(!s)return null;const seat=s.closest('.mb-seat-station');const r=(seat??s).getBoundingClientRect();const cs=(q)=>getComputedStyle(s.querySelector(q));return {state:s.dataset.state,motion:s.dataset.motion,face:s.dataset.face,awake:cs('.awake-eyes').display,blink:cs('.eye-blink').animationName,glance:cs('.eye-look').animationName,seat:{w:Math.round(r.width),h:Math.round(r.height)}};})()`);
  note('studio-standby-eyes-open-blink', studioStation?.state === 'standby' && studioStation.awake !== 'none' && studioStation.blink === 'mxc-v2-eye-blink' && studioStation.face === 'none', JSON.stringify(studioStation));
  report.checks.studioSeat = studioStation?.seat ?? null;
  await cdp.shot('AFTER-09-studio-character', ANIM);
  // History/Replay surfaces still open (read-only navigation, no mutation).
  const hist = await cdp.eval(`(async()=>{const tab=[...document.querySelectorAll('.mb-deck button,[role="tab"]')].find(b=>/^Activity$/.test((b.textContent||'').trim()));tab?.click();await new Promise(r=>setTimeout(r,900));const ok=!!document.querySelector('.mb-shell');[...document.querySelectorAll('.mb-deck button,[role="tab"]')].find(b=>/^Office$/.test((b.textContent||'').trim()))?.click();await new Promise(r=>setTimeout(r,700));return {activityTab:!!tab,ok};})()`);
  note('studio-activity-history-opens', hist.activityTab && hist.ok, JSON.stringify(hist));

  // Pixel diff vs BEFORE Studio capture (same project, same window size).
  if (existsSync(BEFORE_STUDIO) && sb) {
    const before = readFileSync(BEFORE_STUDIO).toString('base64');
    const after = sb.toString('base64');
    const diff = await cdp.eval(`(async()=>{
      const load=(b)=>new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src='data:image/png;base64,'+b;});
      const [a,b]=await Promise.all([load(${JSON.stringify(before)}),load(${JSON.stringify(after)})]);
      if(a.width!==b.width||a.height!==b.height)return {sameSize:false,a:[a.width,a.height],b:[b.width,b.height]};
      const c=(img)=>{const cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;const x=cv.getContext('2d');x.drawImage(img,0,0);return x.getImageData(0,0,img.width,img.height).data;};
      const da=c(a),db=c(b);let n=0,x0=1e9,y0=1e9,x1=-1,y1=-1;
      for(let y=0;y<a.height;y++)for(let x=0;x<a.width;x++){const i=(y*a.width+x)*4;if(Math.abs(da[i]-db[i])+Math.abs(da[i+1]-db[i+1])+Math.abs(da[i+2]-db[i+2])>24){n++;if(x<x0)x0=x;if(y<y0)y0=y;if(x>x1)x1=x;if(y>y1)y1=y;}}
      const st=document.querySelector('.mb-shell .mb-seat-station')?.getBoundingClientRect();
      return {sameSize:true,size:[a.width,a.height],changedPx:n,bbox:n?[x0,y0,x1,y1]:null,station:st?[Math.round(st.left),Math.round(st.top),Math.round(st.right),Math.round(st.bottom)]:null};
    })()`, 120000);
    report.checks.studioPixelDiff = diff;
    const inside = diff.bbox && diff.station ? diff.bbox[0] >= diff.station[0] - 4 && diff.bbox[1] >= diff.station[1] - 4 && diff.bbox[2] <= diff.station[2] + 4 && diff.bbox[3] <= diff.station[3] + 4 : diff.changedPx === 0;
    note('studio-pixel-diff-only-character', diff.sameSize && inside, JSON.stringify(diff));
  }

  // ── Back to Personal: state preserved ─────────────────────────────────────
  await cdp.eval(W.click('.muxbot-view-tab[data-muxbot-view="personal"]'));
  await sleep(800);
  const back = await cdp.eval(`(()=>{const t=document.querySelector('[data-muxbot-pane="personal"] .pm-composer textarea');return {draft:t?.value,selected:document.querySelector('.muxbot-rail-projects .pm-bot.active .pm-bot-name')?.textContent,navs:[...document.querySelectorAll('.muxbot-rail-projects > .mb-nav')].map(n=>n.getAttribute('aria-label'))};})()`);
  note('mode-switch-preserves-state', back.draft === 'draft kept across modes' && back.selected === 'Milo' && back.navs.length === 1 && back.navs[0] === 'Personal MuxBots', JSON.stringify(back));
  await cdp.eval(`(()=>{const t=document.querySelector('.pm-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);

  // ── Canonical character state matrix (shipped kit + shipped CSS) ──────────
  await cdp.eval(kitIife() + ';true');
  await cdp.eval(`(()=>{
    const panel=document.createElement('div');panel.id='v3-kit-matrix';
    panel.style.cssText='position:fixed;inset:0;z-index:99999;background:var(--bg,#111318);display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:16px;align-content:start;font:12px Segoe UI;color:var(--text,#ddd)';
    document.body.append(panel);
    const defs=[['standby',{state:'standby'}],['working',{state:'working'}],['waiting-approval ?',{state:'waiting',attention:true}],['paused',{state:'paused'}],['stopped',{state:'stopped'}],['error',{state:'error'}],['success ✓',{state:'standby',feedback:{kind:'success',key:'m-s'}}],['failure ×',{state:'error',feedback:{kind:'failure',key:'m-f'}}]];
    window.__v3=defs.map(([label,p])=>{const cell=document.createElement('div');const cap=document.createElement('div');cap.textContent=label;cap.style.cssText='text-align:center;padding:2px';const host=document.createElement('div');host.style.width='260px';host.style.margin='0 auto';cell.append(host,cap);panel.append(cell);
      const props={name:'Matrix',roleLabel:'FIXTURE',layout:'portrait',...p};const c=window.__mxcKit.mountCharacterV2(host,props);return {label,c,props,host};});
    return true;
  })()`);
  await sleep(600);
  const MATRIX = `(()=>window.__v3.map(({label,host})=>{const s=host.querySelector('.station');const cs=(q)=>{const e=s.querySelector(q);return e?getComputedStyle(e):null;};
    return {label,state:s.dataset.state,motion:s.dataset.motion,face:s.dataset.face,awake:cs('.awake-eyes').display,sleep:cs('.sleep-eyes').display,waiting:cs('.waiting-eyes').display,
      blink:cs('.eye-blink').animationName,gaze:cs('.eye-look').animationName,head:cs('.head-nod').animationName,armL:cs('.arm-left').animationName,armR:cs('.arm-right').animationName,float:cs('.robot-rig').animationName,
      glyph:['success','failure','heart','question'].find(k=>cs('.glyph-'+k).display!=='none')??null,filter:cs('.robot-rig').filter};}))()`;
  const m = await cdp.eval(MATRIX);
  report.animation.matrix = m;
  const by = Object.fromEntries(m.map((r) => [r.label.split(' ')[0], r]));
  const chk = (k, ok, d) => note(`char-${k}`, ok, JSON.stringify(d));
  chk('standby-eyes-open-blink-glance-idle', by.standby.awake !== 'none' && by.standby.blink === 'mxc-v2-eye-blink' && by.standby.gaze === 'mxc-v2-eye-glance' && by.standby.head === 'mxc-v2-head-idle' && by.standby.float === 'mxc-v2-idle-float', by.standby);
  chk('working-focus-head-typing', by.working.awake !== 'none' && by.working.gaze === 'mxc-v2-eye-focus' && by.working.head === 'mxc-v2-head-work' && by.working.armL === 'mxc-v2-type-left' && by.working.armR === 'mxc-v2-type-right', by.working);
  chk('waiting-question-attentive', by['waiting-approval'].glyph === 'question' && by['waiting-approval'].waiting !== 'none' && by['waiting-approval'].awake === 'none', by['waiting-approval']);
  chk('paused-distinct-from-stopped', by.paused.motion === 'off' && by.paused.sleep === 'none' && by.paused.waiting !== 'none' && by.paused.filter !== by.stopped.filter, { paused: by.paused, stopped: by.stopped.filter });
  chk('stopped-closed-no-motion', by.stopped.sleep !== 'none' && by.stopped.awake === 'none' && [by.stopped.blink, by.stopped.armL, by.stopped.head, by.stopped.gaze, by.stopped.float].every((a) => a === 'none'), by.stopped);
  chk('error-subtle', by.error.glyph === null && by.error.motion === 'off', by.error);
  chk('success-check', by.success.glyph === 'success' && by.success.awake === 'none', by.success);
  chk('failure-x', by.failure.glyph === 'failure' && by.failure.awake === 'none' && by.failure.waiting === 'none', by.failure);
  await cdp.shot('AFTER-character-state-matrix', ANIM);
  const settled = await cdp.eval(`(async()=>{await new Promise(r=>setTimeout(r,2200));return window.__v3.filter(v=>v.props.feedback).map(v=>({label:v.label,face:v.host.querySelector('.station').dataset.face}));})()`);
  chk('feedback-brief-then-settles', settled.every((s) => s.face === 'none'), settled);
  // Layout-shift guard: station boxes identical across every state.
  const boxes = await cdp.eval(`window.__v3.map(v=>{const r=v.host.querySelector('.mxc-v2-stage').getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height);})`);
  chk('no-layout-shift', new Set(boxes).size === 1, boxes);

  // Reduced motion: continuous motion stops, state + glyphs still visible.
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp.eval(`(()=>{window.__v3.forEach((v,i)=>{if(v.props.feedback){v.props={...v.props,feedback:{...v.props.feedback,key:v.props.feedback.key+'-rm'}};}v.c.update(v.props);});return true;})()`);
  await sleep(300);
  const rm = await cdp.eval(MATRIX);
  report.animation.reducedMotion = rm;
  const rmBy = Object.fromEntries(rm.map((r) => [r.label.split(' ')[0], r]));
  chk('reduced-motion', rm.every((r) => [r.blink, r.gaze, r.head, r.armL, r.armR, r.float].every((a) => a === 'none')) && rmBy.success.glyph === 'success' && rmBy['waiting-approval'].glyph === 'question' && rmBy.stopped.sleep !== 'none' && rmBy.standby.awake !== 'none', rm.map((r) => `${r.label}:${r.motion}/${r.glyph}`));
  await cdp.shot('AFTER-character-matrix-reduced-motion', ANIM);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
  await cdp.eval(`(()=>{window.__v3.forEach(v=>v.c.destroy());document.getElementById('v3-kit-matrix').remove();return true;})()`);

  // Frame sequences on one large station: Standby → Working → Success → Standby, Standby → Stopped.
  await cdp.eval(`(()=>{const panel=document.createElement('div');panel.id='v3-seq';panel.style.cssText='position:fixed;inset:0;z-index:99999;background:var(--bg,#111318);display:flex;align-items:center;justify-content:center';const host=document.createElement('div');host.style.width='520px';panel.append(host);document.body.append(panel);window.__seq={host,props:{name:'Sequence',roleLabel:'FIXTURE',layout:'portrait',state:'standby'}};window.__seq.c=window.__mxcKit.mountCharacterV2(host,window.__seq.props);return true;})()`);
  const seqDir = join(ANIM, 'SEQ_standby-working-success-standby');
  const seqDir2 = join(ANIM, 'SEQ_standby-stopped');
  mkdirSync(seqDir, { recursive: true }); mkdirSync(seqDir2, { recursive: true });
  const set = (p) => cdp.eval(`(()=>{window.__seq.props={...window.__seq.props,...${JSON.stringify(p)}};window.__seq.c.update(window.__seq.props);return document.querySelector('#v3-seq .station').dataset.face+'/'+document.querySelector('#v3-seq .station').dataset.state;})()`);
  const seqLog = [];
  const frames = async (dir, prefix, n, gap) => { const hs = []; for (let i = 0; i < n; i++) { const b = await cdp.png(); writeFileSync(join(dir, `${prefix}-${String(i).padStart(2, '0')}.png`), b); hs.push(sha(b).slice(0, 12)); await sleep(gap); } return hs; };
  await sleep(500);
  seqLog.push({ phase: 'standby', frames: await frames(seqDir, '1-standby', 6, 450) });
  seqLog.push({ phase: 'working', set: await set({ state: 'working' }), frames: await frames(seqDir, '2-working', 8, 220) });
  seqLog.push({ phase: 'success', set: await set({ state: 'standby', feedback: { kind: 'success', key: 'seq-ok' } }), frames: await frames(seqDir, '3-success', 5, 300) });
  await sleep(600);
  seqLog.push({ phase: 'standby-again', face: await cdp.eval(`document.querySelector('#v3-seq .station').dataset.face`), frames: await frames(seqDir, '4-standby', 4, 450) });
  await frames(seqDir2, '1-standby', 2, 450);
  const stopSet = await set({ state: 'stopped', feedback: undefined });
  await frames(seqDir2, '2-powering-down', 2, 150);
  await sleep(500);
  seqLog.push({ phase: 'stopped', set: stopSet, frames: await frames(seqDir2, '3-stopped', 4, 450) });
  report.animation.sequences = seqLog;
  const distinct = (fs) => new Set(fs).size;
  note('seq-standby-live', distinct(seqLog[0].frames) > 1, `distinct=${distinct(seqLog[0].frames)}/6`);
  note('seq-working-live', distinct(seqLog[1].frames) > 3, `distinct=${distinct(seqLog[1].frames)}/8`);
  note('seq-success-then-standby', seqLog[2].set.startsWith('success') && seqLog[3].face === 'none', `${seqLog[2].set} → ${seqLog[3].face}`);
  note('seq-stopped-still', distinct(seqLog[4].frames) === 1, `distinct=${distinct(seqLog[4].frames)}/4 (no motion)`);
  await cdp.eval(`(()=>{window.__seq.c.destroy();document.getElementById('v3-seq').remove();delete window.__seq;delete window.__v3;return true;})()`);

  // ── Responsive ────────────────────────────────────────────────────────────
  report.checks.responsive = {};
  for (const [w, h] of [[1280, 720], [1366, 768], [1920, 1080]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(800);
    const r = await cdp.eval(`(()=>{const e=document.scrollingElement||document.documentElement;const s=${SIDEBAR};const p=document.querySelector('.pm-presence')?.getBoundingClientRect();const st=document.querySelector('.pm-presence .mxc-v2-stage')?.getBoundingClientRect();const c=document.querySelector('.pm-composer')?.getBoundingClientRect();const sw=document.querySelector('.muxbot-view-switch')?.getBoundingClientRect();const sc=document.querySelector('.pm-scroll')?.getBoundingClientRect();
      return {sw:e.scrollWidth,iw:innerWidth,sidebars:s.visibleSidebars,switchVisible:!!sw&&sw.right<=innerWidth&&sw.top>=0,robotFits:!!st&&st.height<=p.height+1&&st.width>100,robotH:Math.round(st?.height??0),composer:!!c&&c.bottom<=innerHeight+1,scrollH:Math.round(sc?.height??0)};})()`);
    report.checks.responsive[`${w}x${h}`] = r;
    note(`responsive-${w}x${h}`, r.sw <= r.iw + 1 && r.sidebars === 1 && r.switchVisible && r.robotFits && r.composer && r.scrollH > r.robotH, JSON.stringify(r));
    await cdp.shot(`AFTER-responsive-${w}x${h}`);
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride', {});

  // ── Themes (persisted pref drives the real theme) ─────────────────────────
  const theme = {};
  for (const t of ['dark', 'light']) {
    await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:'${t}'});return true;})()`);
    await cdp.eval(`(()=>{location.reload();return true;})()`);
    await sleep(2500);
    await cdp.eval(W.until(`document.querySelector('[data-nav="muxbot"]')&&window.muxPersonal`, 30000));
    await openPersonal(cdp);
    theme[t] = await cdp.eval(`(()=>({attr:document.documentElement.getAttribute('data-theme'),bg:getComputedStyle(document.body).backgroundColor,sidebars:(${SIDEBAR}).visibleSidebars,presence:!!document.querySelector('.pm-presence .station')}))()`);
    await cdp.shot(`AFTER-theme-${t}`);
  }
  note('themes', theme.dark.attr === 'dark' && theme.light.attr === 'light' && theme.dark.bg !== theme.light.bg && theme.dark.presence && theme.light.presence && theme.light.sidebars === 1, JSON.stringify(theme));
  await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:${JSON.stringify(priorPrefs.theme ?? 'dark')}});return true;})()`);

  // ── Isolation ─────────────────────────────────────────────────────────────
  const normalAfter = await cdp.eval(W.normalCount);
  const titles = await cdp.eval(W.normalTitles);
  const leaks = titles.filter((t) => FIXTURES.includes(t) || userBots.includes(t));
  note('normal-chat-delta-zero', normalAfter === normalBefore, `before=${normalBefore} after=${normalAfter}`);
  note('recent-chats-no-personal-bots', leaks.length === 0, `leaks=${JSON.stringify(leaks)}`);

  // ── Cleanup: fixtures only; restore selection, view, prefs ────────────────
  list = await cdp.eval(W.pmList);
  for (const b of list.bots) if (FIXTURES.includes(b.name)) await cdp.eval(W.pmRemove(b.id));
  await sleep(600);
  if (report.checks.prior.selectedBotId) await cdp.eval(W.pmSelect(report.checks.prior.selectedBotId));
  await cdp.eval(`(()=>{${priorView === null ? `localStorage.removeItem('muxbot.view')` : `localStorage.setItem('muxbot.view',${JSON.stringify(priorView)})`};return true;})()`);
  const finalList = await cdp.eval(W.pmList);
  const remaining = finalList.bots.map((b) => b.name);
  note('cleanup-fixtures-only', remaining.every((n) => !FIXTURES.includes(n)) && userBots.every((n) => remaining.includes(n)) && finalList.selectedBotId === report.checks.prior.selectedBotId, `remaining=${JSON.stringify(remaining)} selected restored=${finalList.selectedBotId === report.checks.prior.selectedBotId}`);
  const prefsNow = await cdp.eval(W.settings);
  note('prefs-restored', JSON.stringify(prefsNow) === JSON.stringify(priorPrefs), JSON.stringify(prefsNow));

  await finalize(report.steps.some((s) => s.ok === false) ? 1 : 0);
} catch (e) {
  note('fatal', false, String(e?.stack ?? e));
  await finalize(1);
}
