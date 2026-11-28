// Personal MuxBot bounded DEV acceptance (contract §24–§27). Launches the
// real dev build (electron .) with a CDP port, drives window.muxPersonal +
// the DOM, captures screenshots into evidence. No mocks: store, IPC,
// preload bridge, MU-1 runtime, scheduler and providers are the shipping
// code paths. Provider legs only run against CURRENTLY CONNECTED
// subscription seats — anything else records DISCONNECTED_NOT_TESTED.
// Bounded (~6 min hard cap); every outcome recorded honestly.
//
// Usage: node scripts/personal-acceptance.mjs [evidenceDir]

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence =
  process.argv[2] !== undefined
    ? resolve(process.argv[2])
    : join(repo, 'evidence', 'personal-muxbot');
mkdirSync(join(evidence, 'screenshots'), { recursive: true });

const PORT = 9337;
const electron =
  process.platform === 'win32'
    ? join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
    : join(repo, 'node_modules', '.bin', 'electron');

const report = { startedAt: new Date().toISOString(), steps: [], errors: [], screenshots: [] };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: String(detail ?? '').slice(0, 3000), at: new Date().toISOString() });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${step} ${detail ? `— ${String(detail).slice(0, 200)}` : ''}`);
};
const record = (step, detail) => {
  report.steps.push({ step, ok: null, detail: String(detail ?? '').slice(0, 3000), at: new Date().toISOString() });
  console.log(`INFO ${step} — ${String(detail).slice(0, 200)}`);
};

// ── CDP plumbing (Node built-in WebSocket, no deps) ─────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return res.json();
}

class Cdp {
  ws; seq = 0; pending = new Map();
  static async connect(wsUrl) {
    const c = new Cdp();
    c.ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { c.ws.onopen = res; c.ws.onerror = rej; });
    c.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.pending.has(msg.id)) {
        c.pending.get(msg.id)(msg);
        c.pending.delete(msg.id);
      }
    };
    return c;
  }
  send(method, params = {}, timeoutMs = 10000) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, (m) => {
        clearTimeout(timer);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        rej(e);
      }
    });
  }
  async eval(expression, timeoutMs = 120_000) {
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
    } catch (e) {
      report.errors.push(`screenshot ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }
  close() { try { this.ws?.close(); } catch {} }
}

async function waitPage(timeoutMs = 90000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const list = await cdpTargets();
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('devtools'));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error('no CDP page target before timeout');
}

const launch = () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: desktop,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  child.stderr.on('data', (d) => report.errors.push(String(d).slice(0, 400)));
  return child;
};

let cdp = null;
const child = launch();
let childExited = false;
child.on('exit', () => { childExited = true; });

const finish = async (code) => {
  report.finishedAt = new Date().toISOString();
  try { writeFileSync(join(evidence, 'personal-acceptance-report.json'), JSON.stringify(report, null, 2)); } catch {}
  const deadline = setTimeout(() => process.exit(code), 10_000);
  try {
    if (cdp) { try { await cdp.send('Browser.close'); } catch {} cdp.close(); }
    await sleep(1200);
    try { child.kill(); } catch {}
  } finally {
    clearTimeout(deadline);
    process.exit(code);
  }
};

setTimeout(() => { report.errors.push('hard timeout'); void finish(2); }, 360_000);

// In-page helpers (evaluated against the live renderer).
const JS = {
  bridge: `typeof window.muxPersonal === 'object' && window.muxPersonal !== null`,
  pmList: `(async()=>{const r=await window.muxPersonal.list();return r.ok?r.value:r.error;})()`,
  pmDetail: (id) => `(async()=>{const r=await window.muxPersonal.detail('${id}');return r.ok?r.value:r.error;})()`,
  pmCatalog: `(async()=>{const r=await window.muxPersonal.catalog();return r.ok?r.value:r.error;})()`,
  normalCount: `(async()=>{const s=await window.museCode.listRecent();return (s.conversations??[]).length;})()`,
  settings: `(async()=>{const p=await window.museCode.getSettings();return {closeToTray:p.closeToTray,windowCloseBehavior:p.windowCloseBehavior,theme:p.theme};})()`,
};

try {
  const page = await waitPage();
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  note('app-launched', true, page.url);

  const ready = await cdp.eval(`(async()=>{const end=Date.now()+30000;while(Date.now()<end){if(${JS.bridge}&&window.museCode&&window.muxBot)return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
  note('bridge-present', ready === true, 'window.muxPersonal + museCode + muxBot');
  if (ready !== true) await finish(1);

  // Prior close-prefs — the General background setting is restored at end.
  const priorPrefs = await cdp.eval(JS.settings);
  record('prior-prefs', JSON.stringify(priorPrefs));

  const normalBefore = await cdp.eval(JS.normalCount);
  note('normal-chat-baseline', typeof normalBefore === 'number', `conversations=${normalBefore}`);

  // Wait for the real workbench rail to mount before navigating.
  const railUp = await cdp.eval(`(async()=>{const end=Date.now()+45000;while(Date.now()<end){if(document.querySelector('[data-nav="muxbot"]'))return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
  note('shell-rail-mounted', railUp === true, 'muxbot nav row present');
  const navOk = await cdp.eval(`(()=>{const b=document.querySelector('[data-nav="muxbot"]');if(b){b.click();return true;}return false;})()`);
  note('personal-nav-click', navOk === true, `nav row clicked: ${navOk}`);
  const pageUp = await cdp.eval(`(async()=>{const end=Date.now()+15000;while(Date.now()<end){if(document.querySelector('.pm-page'))return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
  note('personal-page-opened', navOk === true && pageUp === true, `.pm-page rendered: ${pageUp}`);
  await cdp.shot('00-personal-empty-or-list');

  // MU-1 may still be warming up — poll the catalog until it settles.
  const catalog = await cdp.eval(`(async()=>{const end=Date.now()+90000;let last=null;while(Date.now()<end){const r=await window.muxPersonal.catalog();if(r.ok){last=r.value;if(r.value.local.connected===true)return last;}await new Promise(x=>setTimeout(x,2000));}return last;})()`, 100_000);
  const catalogSummary = catalog?.providers
    ? {
        local: { connected: catalog.local.connected },
        providers: catalog.providers.map((p) => ({ id: p.providerId, connected: p.connected, provenance: p.auth.provenance, models: p.models.length })),
        workspaces: catalog.workspaces.length,
        connectors: catalog.connectors.length,
      }
    : catalog;
  note('catalog-fetched', !!catalog?.local, JSON.stringify(catalogSummary));

  // Pre-clean: remove leftover acceptance bots from prior runs.
  const cleaned = await cdp.eval(`(async()=>{const r=await window.muxPersonal.list();if(!r.ok)return{error:r.error};let n=0;for(const b of r.value.bots){if(/^(Nova|Milo|Acc-)/.test(b.name)){const d=await window.muxPersonal.remove({botId:b.id});if(d.ok)n++;}}return{removed:n};})()`);
  record('pre-clean', JSON.stringify(cleaned));

  // Screenshot the first-run create wizard (bot rail empty or not).
  const creatingClick = await cdp.eval(`(()=>{const b=document.querySelector('[data-trigger-key="pm-new-bot"]')??[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Create your MuxBot'));if(b){b.click();return true;}return false;})()`);
  await sleep(600);
  await cdp.shot('01-create-wizard');
  if (creatingClick === true) {
    await cdp.eval(`(()=>{const b=[...document.querySelectorAll('.pm-create-foot button')].find(x=>x.textContent.trim()==='Cancel');if(b)b.click();return true;})()`);
    await sleep(400);
  }

  // ── Creation + MU-1 live leg ──────────────────────────────────────────────
  const mk = (name, engine) => `(async()=>{const r=await window.muxPersonal.create({requestId:'acc-${Date.now()}-'+Math.random().toString(36).slice(2,8),name:'${name}',color:'azure',engine:${engine},permissionPolicy:'ask',workspace:null,connectorIds:[],instructions:''});return r.ok?{ok:true,id:r.value.bot.id}:{ok:false,error:r.error};})()`;

  const nova = await cdp.eval(mk('Nova', `{kind:'local'}`));
  note('create-local-bot', nova?.ok === true, JSON.stringify(nova));
  const novaId = nova?.id ?? null;
  await sleep(800);
  await cdp.shot('02-bot-created');

  let mu1TurnOk = false;
  if (novaId && catalog?.local?.connected === true) {
    const sent = await cdp.eval(`(async()=>{const r=await window.muxPersonal.send({botId:'${novaId}',text:'Reply with exactly one word: PONG',clientRequestId:'send-${Date.now()}'});return r.ok?{turnId:r.value.turnId}:r.error;})()`);
    note('mu1-send', !!sent?.turnId, JSON.stringify(sent));
    const terminal = await cdp.eval(`(async()=>{const end=Date.now()+120000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${novaId}');return r.ok?r.value:null;})();if(d){const t=d.turns.find(x=>x.finishedAt===null);if(!t)return{state:'settled',turns:d.turns.map(x=>x.status),msgs:d.messages.length,last:d.messages.at(-1)?.text?.slice(0,200),prov:d.messages.at(-1)?.provenance};}await new Promise(x=>setTimeout(x,1500));}return{state:'timeout'};})()`);
    note('mu1-turn-settled', terminal?.state === 'settled' && (terminal?.turns ?? []).includes('completed'), JSON.stringify(terminal));
    mu1TurnOk = (terminal?.turns ?? []).includes('completed');
    await cdp.shot('03-mu1-chat-result');
  } else {
    record('mu1-live', `skipped — local engine ready=${catalog?.local?.connected ?? 'unknown'} reason=${catalog?.local?.auth?.reason ?? 'n/a'}`);
  }

  // ── Second bot + isolation ────────────────────────────────────────────────
  const milo = await cdp.eval(mk('Milo', `{kind:'local'}`));
  note('create-second-bot', milo?.ok === true, JSON.stringify(milo));
  const miloId = milo?.id ?? null;
  if (miloId && catalog?.local?.connected === true) {
    await cdp.eval(`(async()=>{const r=await window.muxPersonal.send({botId:'${miloId}',text:'Reply with exactly one word: SECOND',clientRequestId:'send2-${Date.now()}'});return r.ok;})()`);
    await cdp.eval(`(async()=>{const end=Date.now()+120000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${miloId}');return r.ok?r.value:null;})();if(d&&!d.turns.some(t=>t.finishedAt===null))return true;await new Promise(x=>setTimeout(x,1500));}return false;})()`);
    const iso = await cdp.eval(`(async()=>{const a=await window.muxPersonal.detail('${novaId}');const b=await window.muxPersonal.detail('${miloId}');const aText=(a.ok?a.value.messages:[]).map(m=>m.text).join('|');const bText=(b.ok?b.value.messages:[]).map(m=>m.text).join('|');return{aHasPong:aText.includes('PONG')||aText.includes('one word'),bHasNovaText:bText.includes('PONG'),bHasOwn:bText.includes('SECOND')};})()`);
    note('bot-isolation', iso !== null && iso.bHasNovaText === false, JSON.stringify(iso));
    await cdp.shot('04-second-bot');
  }

  // ── Provider legs: only CURRENTLY CONNECTED subscription seats ────────────
  const providerResults = {};
  const providerBotIds = {};
  for (const p of catalog?.providers ?? []) {
    if (p.connected !== true || p.auth.provenance !== 'subscription' || p.models.length === 0) {
      providerResults[p.providerId] = 'DISCONNECTED_NOT_TESTED';
      record(`provider-${p.providerId}`, 'DISCONNECTED_NOT_TESTED');
      continue;
    }
    const modelId = p.models.find((m) => m.isDefault)?.modelId ?? p.models[0].modelId;
    const bot = await cdp.eval(mk(`Acc-${p.providerId}`, `{kind:'provider',providerId:'${p.providerId}',modelId:'${modelId}'}`));
    if (bot?.ok !== true) { providerResults[p.providerId] = `CREATE_FAILED:${JSON.stringify(bot)}`; continue; }
    const bid = bot.id;
    providerBotIds[p.providerId] = bid;
    const sent = await cdp.eval(`(async()=>{const r=await window.muxPersonal.send({botId:'${bid}',text:'Reply with exactly: OK-${p.providerId}',clientRequestId:'ps-${Date.now()}'});return r.ok?{turnId:r.value.turnId}:r.error;})()`);
    if (!sent?.turnId) { providerResults[p.providerId] = `SEND_FAILED:${JSON.stringify(sent)}`; continue; }
    const settled = await cdp.eval(`(async()=>{const end=Date.now()+120000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${bid}');return r.ok?r.value:null;})();if(d&&!d.turns.some(t=>t.finishedAt===null)){const t=d.turns.at(-1);const m=d.messages.at(-1);return{status:t?.status,prov:m?.provenance,text:m?.text?.slice(0,160)};}await new Promise(x=>setTimeout(x,1500));}return{status:'timeout'};})()`);
    providerResults[p.providerId] = settled;
    note(`provider-${p.providerId}-turn`, settled?.status === 'completed' && settled?.prov?.providerId === p.providerId, JSON.stringify(settled));
    await cdp.shot(`05-provider-${p.providerId}`);
  }
  report.providerResults = providerResults;

  // The live engine for engine-dependent legs: prefer a connected provider
  // seat (MU-1 is entitlement-gated in this environment); else MU-1 if ready.
  const liveBotId = providerBotIds.codex ?? providerBotIds.muse ?? providerBotIds.grok
    ?? (catalog?.local?.connected === true ? miloId : null);

  // Provider-bot isolation: the codex-bound prompt marker must never appear
  // in a different bot's conversation, and each bot's turns stay disjoint.
  if (providerBotIds.codex && providerBotIds.muse) {
    const iso = await cdp.eval(`(async()=>{const a=await window.muxPersonal.detail('${providerBotIds.codex}');const b=await window.muxPersonal.detail('${providerBotIds.muse}');const aMsgs=a.ok?a.value.messages:[];const bMsgs=b.ok?b.value.messages:[];const aIds=new Set(aMsgs.map(m=>m.id));const overlap=bMsgs.filter(m=>aIds.has(m.id)).length;const bLeak=bMsgs.filter(m=>JSON.stringify(m).includes('OK-codex')).length;return{aMsgs:aMsgs.length,bMsgs:bMsgs.length,overlap,bLeak};})()`);
    note('bot-isolation-provider', iso !== null && iso.overlap === 0 && iso.bLeak === 0, JSON.stringify(iso));
  }

  // ── Tasks drawer + manual run ─────────────────────────────────────────────
  if (miloId) {
    const taskBotId = liveBotId ?? miloId;
    const task = await cdp.eval(`(async()=>{const r=await window.muxPersonal.taskCreate({botId:'${taskBotId}',prompt:'Reply with exactly: TASK-OK',type:'interval',schedule:{kind:'interval',everyMinutes:60}});return r.ok?{id:r.value.tasks.at(-1)?.id}:r.error;})()`);
    note('task-create', !!task?.id, JSON.stringify(task));
    if (task?.id && liveBotId) {
      const ran = await cdp.eval(`(async()=>{const r=await window.muxPersonal.taskRun({botId:'${taskBotId}',taskId:'${task.id}'});return r.ok?r.value:r.error;})()`);
      note('task-run-now', ran?.started === true, JSON.stringify(ran));
      const taskDone = await cdp.eval(`(async()=>{const end=Date.now()+150000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${taskBotId}');return r.ok?r.value:null;})();if(d){const t=d.tasks.find(x=>x.id==='${task.id}');if(t&&t.status!=='running'&&t.lastResult!==null)return{status:t.status,msgs:d.messages.filter(m=>m.taskId==='${task.id}').length};}await new Promise(x=>setTimeout(x,1500));}return null;})()`);
      note('task-result-lands-in-bot', taskDone !== null && taskDone.msgs >= 1, JSON.stringify(taskDone));
    }
    await cdp.eval(`(async()=>{await window.muxPersonal.select('${taskBotId}');return true;})()`);
    await sleep(600);
    await cdp.eval(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='Scheduled tasks');if(b)b.click();return true;})()`);
    await sleep(700);
    await cdp.shot('06-tasks-drawer');
    await cdp.eval(`(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Close'||x.getAttribute('aria-label')==='Close');if(b)b.click();return true;})()`);
    await sleep(400);
  }

  // ── Inline approval leg (MU-1 write under 'ask') ──────────────────────────
  if (novaId && catalog?.local?.connected === true) {
    const sent = await cdp.eval(`(async()=>{const r=await window.muxPersonal.send({botId:'${novaId}',text:'Create a file named muxbot-approval-probe.txt containing the single word hello. Just create it.',clientRequestId:'ap-${Date.now()}'});return r.ok?{turnId:r.value.turnId}:r.error;})()`);
    if (sent?.turnId) {
      const pending = await cdp.eval(`(async()=>{const end=Date.now()+90000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${novaId}');return r.ok?r.value:null;})();const t=d?.turns.at(-1);if(t?.pendingApproval)return{id:t.pendingApproval.approvalId,title:t.pendingApproval.title};if(t&&t.finishedAt!==null)return{done:t.status};await new Promise(x=>setTimeout(x,800));}return null;})()`);
      note('approval-surfaced', !!pending?.id, JSON.stringify(pending));
      if (pending?.id) {
        await cdp.shot('07-inline-approval');
        const decided = await cdp.eval(`(async()=>{const r=await window.muxPersonal.decide({botId:'${novaId}',approvalId:'${pending.id}',choice:'approve'});return r.ok?r.value:r.error;})()`);
        note('approval-decided', decided?.decided === true, JSON.stringify(decided));
        const settled = await cdp.eval(`(async()=>{const end=Date.now()+90000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${novaId}');return r.ok?r.value:null;})();const t=d?.turns.at(-1);if(t&&t.finishedAt!==null)return t.status;await new Promise(x=>setTimeout(x,1200));}return'timeout';})()`);
        note('approval-turn-settled', settled === 'completed' || settled === 'cancelled' || settled === 'failed', `final: ${settled}`);
      }
    }
  }

  // ── Responsive + overflow checks ──────────────────────────────────────────
  const responsive = {};
  for (const [w, h] of [[1280, 720], [1366, 768], [1920, 1080]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const overflow = await cdp.eval(`(()=>{const e=document.scrollingElement||document.documentElement;return{sw:e.scrollWidth,iw:window.innerWidth,pm:!!document.querySelector('.pm-page')};})()`);
    responsive[`${w}x${h}`] = overflow;
    note(`responsive-${w}x${h}`, overflow?.pm === true && overflow.sw <= overflow.iw + 2, `scrollWidth=${overflow?.sw} innerWidth=${overflow?.iw}`);
    await cdp.shot(`responsive-${w}x${h}`);
  }
  report.responsive = responsive;

  // ── Dark / light ──────────────────────────────────────────────────────────
  // The persisted pref drives data-theme on boot — set, reload, re-open the
  // surface, measure the REAL applied theme (not a toggled class).
  const themeInfo = {};
  for (const theme of ['dark', 'light']) {
    await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:'${theme}'});return true;})()`);
    await cdp.eval(`(()=>{location.reload();return true;})()`);
    await sleep(2500);
    await cdp.eval(`(async()=>{const end=Date.now()+30000;while(Date.now()<end){if(${JS.bridge}&&document.querySelector('[data-nav="muxbot"]'))return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
    await cdp.eval(`(()=>{const b=document.querySelector('[data-nav="muxbot"]');if(b)b.click();return true;})()`);
    await cdp.eval(`(async()=>{const end=Date.now()+15000;while(Date.now()<end){if(document.querySelector('.pm-page'))return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
    await sleep(600);
    const themeState = await cdp.eval(`(()=>({attr:document.documentElement.getAttribute('data-theme'),bg:getComputedStyle(document.body).backgroundColor,rail:!!document.querySelector('.pm-rail')}))()`);
    themeInfo[theme] = themeState;
    await cdp.shot(`theme-${theme}`);
  }
  note('themes-render', themeInfo.dark?.attr === 'dark' && themeInfo.light?.attr === 'light' && themeInfo.dark?.bg !== themeInfo.light?.bg, `dark=${JSON.stringify(themeInfo.dark)} light=${JSON.stringify(themeInfo.light)}`);
  if (priorPrefs?.theme) await cdp.eval(`(async()=>{await window.museCode.setSettings({theme:'${priorPrefs.theme}'});return true;})()`);
  report.themes = themeInfo;

  // ── Keyboard/a11y smoke ───────────────────────────────────────────────────
  const a11y = await cdp.eval(`(()=>{const rail=document.querySelector('.pm-rail');const bots=[...document.querySelectorAll('.pm-bot')];const composer=document.querySelector('.pm-input');return{railAria:rail?.getAttribute('aria-label')??null,botButtons:bots.length,composersFocusable:composer!==null&&!composer.disabled,composersAria:composer?.getAttribute('aria-label')??null};})()`);
  note('a11y-smoke', a11y !== null && a11y.railAria !== null, JSON.stringify(a11y));

  // ── Normal-chat isolation delta ───────────────────────────────────────────
  const normalAfter = await cdp.eval(JS.normalCount);
  note('normal-chat-delta-zero', normalAfter === normalBefore, `before=${normalBefore} after=${normalAfter}`);

  // ── Closed-window background proof (contract §16/§26) ─────────────────────
  // Arm a once-task ~35s out on Milo, enable closeToTray, hide the window via
  // window.close() (real close handler → tray), verify process stays alive,
  // task completes while hidden, re-show via single-instance, verify result.
  let bgProof = 'SKIPPED';
  if (liveBotId) {
    await cdp.eval(`(async()=>{await window.museCode.setSettings({closeToTray:true,windowCloseBehavior:'quit'});return true;})()`);
    const bgTask = await cdp.eval(`(async()=>{const at=new Date(Date.now()+35000).toISOString();const r=await window.muxPersonal.taskCreate({botId:'${liveBotId}',prompt:'Reply with exactly: BG-OK',type:'once',schedule:{kind:'once',at}});return r.ok?{id:r.value.tasks.at(-1)?.id,next:r.value.tasks.at(-1)?.nextRun}:r.error;})()`);
    note('bg-task-armed', !!bgTask?.id, JSON.stringify(bgTask));
    // Hide the window via the REAL product close path — the titlebar's X
    // routes through window:chrome → mainWindow.close() → 'close' handler.
    // (Renderer window.close() bypasses the close event in this build.)
    await cdp.eval(`(async()=>{await window.museCode.windowChrome('close');return true;})()`);
    await sleep(3000);
    const aliveHidden = !childExited;
    // The hidden page may still answer CDP; if the target vanished, relaunch a
    // probe page is not possible — rely on process-alive + post-show result.
    let taskRanHidden = null;
    try {
      taskRanHidden = await cdp.eval(`(async()=>{const end=Date.now()+150000;while(Date.now()<end){const d=await (async()=>{const r=await window.muxPersonal.detail('${liveBotId}');return r.ok?r.value:null;})();const t=d?.tasks.find(x=>x.id==='${bgTask.id}');if(t&&t.lastResult!==null)return{status:t.status,msgs:d.messages.filter(m=>m.taskId==='${bgTask.id}').length};await new Promise(x=>setTimeout(x,2000));}return null;})()`, 160_000);
    } catch (e) {
      record('bg-poll', `hidden page not pollable: ${e instanceof Error ? e.message : e}`);
    }
    note('window-hidden-process-alive', aliveHidden, `electron process alive with window hidden: ${aliveHidden}`);
    note('bg-task-ran-while-hidden', taskRanHidden !== null, JSON.stringify(taskRanHidden));
    // Re-show via single-instance (second process hands off + exits).
    const reopenEnv = { ...process.env };
    delete reopenEnv.ELECTRON_RUN_AS_NODE;
    const reopener = spawn(electron, ['.'], { cwd: desktop, stdio: 'ignore', env: reopenEnv });
    reopener.on('error', () => {});
    await sleep(4000);
    const visible = await cdp.eval(`(()=>!document.hidden)()`).catch(() => null);
    record('window-reshown', `visible=${visible}`);
    await cdp.shot('08-after-reshow');
    bgProof = taskRanHidden !== null && aliveHidden ? 'PROVEN' : 'PARTIAL';
    note('background-proof', bgProof === 'PROVEN', bgProof);

    // True quit: closeToTray off + close → real app.quit path. The user's
    // prior prefs are restored via the bridge after the restart leg.
    await cdp.eval(`(async()=>{await window.museCode.setSettings({closeToTray:false,windowCloseBehavior:'quit'});return true;})()`);
    await cdp.eval(`(async()=>{await window.museCode.windowChrome('close');return true;})()`);
    await sleep(6000);
    note('true-quit-stops-runtime', childExited === true, `electron exited: ${childExited}`);
  }

  // ── Restart recovery: relaunch, verify history + no duplicate task run ────
  if (!childExited) {
    try { if (cdp) await cdp.send('Browser.close'); } catch {}
    await sleep(2500);
    try { child.kill(); } catch {}
  }
  {
    const child2 = launch();
    try {
      const page2 = await waitPage(60000);
      const cdp2 = await Cdp.connect(page2.webSocketDebuggerUrl);
      await cdp2.send('Runtime.enable');
      await cdp2.send('Page.enable');
      const restored = await cdp2.eval(`(async()=>{const end=Date.now()+25000;while(Date.now()<end){if(${JS.bridge}){const r=await window.muxPersonal.list();if(r.ok)return{bots:r.value.bots.map(b=>b.name),sel:r.value.selectedBotId};}await new Promise(x=>setTimeout(x,400));}return null;})()`);
      note('restart-bots-restored', restored !== null && (restored?.bots ?? []).length >= 2, JSON.stringify(restored));
      // Restore the user's prior close/background + theme prefs now that the
      // quit/hide legs are done.
      if (priorPrefs) {
        await cdp2.eval(`(async()=>{await window.museCode.setSettings({closeToTray:${priorPrefs.closeToTray === true},windowCloseBehavior:${JSON.stringify(priorPrefs.windowCloseBehavior ?? 'quit')},theme:${JSON.stringify(priorPrefs.theme ?? 'dark')}});return true;})()`);
        record('prefs-restored', JSON.stringify(priorPrefs));
      }
      const histBotId = liveBotId ?? novaId;
      if (histBotId) {
        const hist = await cdp2.eval(JS.pmDetail(histBotId));
        const completed = (hist?.turns ?? []).filter((t) => t.finishedAt !== null).length;
        note(
          'restart-history-preserved',
          hist?.bot?.id === histBotId && Array.isArray(hist?.messages) && hist.messages.length >= 1 && completed >= 1,
          `bot=${hist?.bot?.id === histBotId} messages=${hist?.messages?.length ?? 0} completedTurns=${completed}`,
        );
      }
      const dupeBotId = liveBotId ?? miloId;
      if (dupeBotId) {
        const d = await cdp2.eval(JS.pmDetail(dupeBotId));
        const dupes = (d?.tasks ?? []).map((t) => ({ id: t.id, runCount: t.runCount, status: t.status }));
        const dupedRun = (d?.tasks ?? []).some((t) => (t.runCount ?? 0) > 1 && t.type === 'once');
        note('restart-no-duplicate-runs', dupedRun === false, JSON.stringify(dupes));
      }
      // Studio regression: the muxbot surface still answers.
      const studioAlive = await cdp2.eval(`(async()=>{const r=await window.muxBot.list();return r.ok===true||r.ok===false;})()`);
      note('studio-bridge-alive', studioAlive === true, `muxBot.list() answered: ${studioAlive}`);
      await cdp2.shot('09-restart-restored');
      try { await cdp2.send('Browser.close'); } catch {}
      await sleep(1000);
      cdp2.close();
    } finally {
      try { child2.kill(); } catch {}
    }
  }

  await finish(0);
} catch (e) {
  note('acceptance-aborted', false, e instanceof Error ? e.message : String(e));
  await finish(1);
}
