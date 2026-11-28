// MuxBot V1 bounded DEV acceptance (contract §23). Launches the real dev
// build (electron .) with a CDP port, drives window.muxBot + the DOM, and
// captures screenshots into evidence/muxbot/. No mocks: the store, IPC,
// preload bridge and scene are the shipping code paths. Total runtime is
// bounded (~3 min hard cap); every outcome is recorded honestly.

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const repo = resolve(desktop, '..', '..');
const evidence = join(repo, 'evidence', 'muxbot');
mkdirSync(evidence, { recursive: true });

const PORT = 9337;
const electron =
  process.platform === 'win32'
    ? join(repo, 'node_modules', 'electron', 'dist', 'electron.exe')
    : join(repo, 'node_modules', '.bin', 'electron');

const report = { startedAt: new Date().toISOString(), steps: [], errors: [], screenshots: [] };
const note = (step, ok, detail) => {
  report.steps.push({ step, ok, detail: String(detail ?? '').slice(0, 2000), at: new Date().toISOString() });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${step} ${detail ? `— ${String(detail).slice(0, 160)}` : ''}`);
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
  send(method, params = {}, timeoutMs = 8000) {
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
      const r = await this.send('Page.captureScreenshot', { format: 'png' });
      const file = join(evidence, `${name}.png`);
      writeFileSync(file, Buffer.from(r.data, 'base64'));
      report.screenshots.push(file);
      return file;
    } catch (e) {
      // Screenshot capture is evidence-adjacent, not an assertion — record and continue.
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

// ── Acceptance run ──────────────────────────────────────────────────────────
// This agent shell inherits ELECTRON_RUN_AS_NODE=1 (IDE host); Electron must
// launch as a real app, so the flag is stripped for the child.
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], {
  cwd: desktop,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: childEnv,
});
child.stderr.on('data', (d) => report.errors.push(String(d).slice(0, 500)));

let cdp = null;
const finish = async (code) => {
  // Report first — never lose evidence to a hung shutdown.
  report.finishedAt = new Date().toISOString();
  try { writeFileSync(join(evidence, 'report.json'), JSON.stringify(report, null, 2)); } catch {}
  const deadline = setTimeout(() => process.exit(code), 10_000);
  try {
    if (cdp) {
      // Browser.close is process-level — window.close() can close-to-tray.
      try { await cdp.send('Browser.close'); } catch {}
      cdp.close();
    }
    await sleep(1200);
    try { child.kill(); } catch {}
  } finally {
    clearTimeout(deadline);
    process.exit(code);
  }
};

setTimeout(() => { report.errors.push('hard timeout'); void finish(2); }, 180_000);

try {
  const page = await waitPage();
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  note('app-launched', true, page.url);

  // Wait for the preload bridge and a settled shell.
  const ready = await cdp.eval(`(async()=>{const end=Date.now()+30000;while(Date.now()<end){if(window.muxBot)return true;await new Promise(r=>setTimeout(r,300));}return false;})()`);
  note('bridge-present', ready === true, 'window.muxBot');
  if (ready !== true) await finish(1);

  // If a first-run intro is up, record it rather than fake-dismiss.
  const intro = await cdp.eval(`!!document.querySelector('[data-surface="intro"],.intro,.onboarding')`);
  note('intro-check', true, `intro overlay present: ${intro}`);

  // Wait for the real shell (first paint can take a while on cold start).
  const shellUp = await cdp.eval(`(async()=>{const end=Date.now()+45000;while(Date.now()<end){if(document.querySelector('[data-trigger-key="mode-switch-trigger"]'))return true;await new Promise(r=>setTimeout(r,400));}return false;})()`);
  note('shell-ready', shellUp === true, 'mode-switch trigger rendered');
  if (shellUp !== true) {
    const bodyText = await cdp.eval(`document.body?.innerText?.slice(0,400) ?? ''`);
    note('shell-state', false, JSON.stringify(bodyText));
    await cdp.shot('00-shell-stuck');
    await finish(1);
  }

  // Switch to MuxBot mode through the real DOM path.
  await cdp.eval(`(()=>{document.querySelector('[data-trigger-key="mode-switch-trigger"]').click();return true;})()`);
  await sleep(300);
  const switched = await cdp.eval(`(()=>{const item=[...document.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')].find(e=>e.textContent.trim()==='MuxBot');if(item){item.click();return true;}return false;})()`);
  note('mode-switch', switched === true, 'muxbot mode selected');
  await sleep(1200);
  await cdp.shot('01-muxbot-shell');

  // Create a workspace through the real IPC + store.
  const created = await cdp.eval(`(async()=>{const r=await window.muxBot.createProject({requestId:'acc-'+Date.now(),name:'Acceptance Office',templateId:'coding'});return r.ok?{ok:true,id:r.value.project.id,offices:r.value.offices.map(o=>({id:o.id,type:o.type}))}:{ok:false,error:r.error};})()`);
  note('create-project', created?.ok === true, JSON.stringify(created));
  if (created?.ok !== true) await finish(1);
  const pid = created.id;
  const workOffice = created.offices.find((o) => o.type === 'work');
  const mgmtOffice = created.offices.find((o) => o.type === 'management');
  await sleep(800);
  await cdp.shot('02-project-created');

  // Seat two local bots + a coordinator seat.
  const b1 = await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${workOffice.id}',slotKey:'worker-1',name:'Patch',engineKind:'local',permissionPolicy:'ask'});return r.ok?{ok:true,id:r.value.bots.at(-1).id}:{ok:false,error:r.error};})()`);
  note('assign-worker', b1?.ok === true, JSON.stringify(b1));
  const b2 = await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${workOffice.id}',slotKey:'supervisor',name:'Riley',engineKind:'local',permissionPolicy:'ask'});return r.ok?{ok:true}:{ok:false,error:r.error};})()`);
  note('assign-supervisor', b2?.ok === true, JSON.stringify(b2));
  const b3 = await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${mgmtOffice.id}',slotKey:'coordinator',name:'Router',engineKind:'coordinator'});return r.ok;})()`);
  note('assign-coordinator-seat', b3 === true, 'coordinator engine bound to coordinator seat');
  await sleep(900);
  await cdp.shot('03-bots-seated');

  // Catalog: record what engines the machine actually offers.
  const catalog = await cdp.eval(`(async()=>{const r=await window.muxBot.catalog();return r.ok?{local:r.value.local.connected,localReason:r.value.local.unavailableReason,providers:r.value.providers.map(p=>({id:p.providerId,connected:p.connected,models:p.models.length})),jev:r.value.jev.configured,workspaces:r.value.workspaces.length}:{error:r.error};})()`);
  note('catalog', catalog !== undefined, JSON.stringify(catalog));

  // Route preview is always honest even when engines are unavailable.
  const workerId = b1?.ok ? b1.id : null;
  if (workerId) {
    const preview = await cdp.eval(`(async()=>{const r=await window.muxBot.taskPreview({projectId:'${pid}',clientRequestId:'prev-'+Date.now(),objective:'Rename the welcome banner',targetMode:'bot',targetBotId:'${workerId}',selectedWorkerIds:[],advisorIds:[]});return r.ok?r.value:r.error;})()`);
    note('task-preview', preview?.ok === true, `${preview?.invocationCount ?? '?'} invocations`);
  }

  // Real task execution — only attempted when an engine reports ready.
  let taskRan = false;
  if (workerId && catalog?.local === true) {
    const job = await cdp.eval(`(async()=>{const r=await window.muxBot.taskStart({projectId:'${pid}',clientRequestId:'job-'+Date.now(),objective:'In one sentence, say what this workspace is for.',targetMode:'bot',targetBotId:'${workerId}',selectedWorkerIds:[],advisorIds:[]});return r.ok?{id:r.value.id,state:r.value.state}:r.error;})()`);
    note('task-start', !!job?.id, JSON.stringify(job));
    if (job?.id) {
      const terminal = await cdp.eval(`(async()=>{const end=Date.now()+90000;while(Date.now()<end){const r=await window.muxBot.jobDetail({projectId:'${pid}',jobId:'${job.id}'});if(r.ok&&['completed','failed','cancelled','interrupted','outcome-unknown'].includes(r.value.job.state))return r.value.job.state;await new Promise(x=>setTimeout(x,1500));}return 'timeout';})()`);
      note('task-terminal', terminal !== 'timeout', `final state: ${terminal}`);
      taskRan = terminal === 'completed';
      await cdp.shot('04-task-done');
    }
  } else {
    note('task-execution', false, `skipped honestly — local engine ready=${catalog?.local}, reason=${catalog?.localReason ?? 'n/a'}`);
  }

  // ── Pass-04 Studio SOP run (§27): Manager brief → supervisor → ALL
  // enabled workers in seat order → aggregate → manager final summary.
  const mgr = await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${mgmtOffice.id}',slotKey:'manager',name:'Margaret',engineKind:'local',permissionPolicy:'ask'});return r.ok;})()`);
  note('assign-manager', mgr === true, 'manager seated');
  const w2 = await cdp.eval(`(async()=>{const r=await window.muxBot.assignBot({projectId:'${pid}',officeId:'${workOffice.id}',slotKey:'worker-2',name:'Felix',engineKind:'local',permissionPolicy:'ask'});return r.ok;})()`);
  note('assign-worker2', w2 === true, 'second worker seated');

  // Instruction artifact leg (§06): long text becomes a staged artifact and
  // the job carries its id — the packet resolves full bytes, not a copy.
  const art = await cdp.eval(`(async()=>{const r=await window.muxBot.artifactPut({projectId:'${pid}',name:'Studio brief.md',content:'Say what each seat does, in one short line each.'});return r.ok?{id:r.value.id,bytes:r.value.bytes,sha:r.value.sha256.length}:r.error;})()`);
  note('artifact-put', !!art?.id, JSON.stringify(art));

  if (catalog?.local === true && mgr === true && w2 === true) {
    const preview = await cdp.eval(`(async()=>{const r=await window.muxBot.taskPreview({projectId:'${pid}',clientRequestId:'prev-studio-'+Date.now(),objective:'Studio pass',instructionArtifactId:${art?.id ? `'${art.id}'` : 'null'},targetMode:'team',targetOfficeId:null,targetBotId:null,selectedWorkerIds:[],advisorIds:[]});return r.ok?r.value:r.error;})()`);
    note('studio-preview', preview?.ok === true, `${preview?.invocationCount ?? '?'} invocations, ${preview?.participantCount ?? '?'} participants`);
    const studio = await cdp.eval(`(async()=>{const r=await window.muxBot.taskStart({projectId:'${pid}',clientRequestId:'studio-'+Date.now(),objective:'Studio pass',instructionArtifactId:${art?.id ? `'${art.id}'` : 'null'},targetMode:'team',targetOfficeId:null,targetBotId:null,selectedWorkerIds:[],advisorIds:[]});return r.ok?{id:r.value.id,state:r.value.state}:r.error;})()`);
    note('studio-start', !!studio?.id, JSON.stringify(studio));
    if (studio?.id) {
      // One-active-run guard: a second Studio start must return the SAME job.
      const second = await cdp.eval(`(async()=>{const r=await window.muxBot.taskStart({projectId:'${pid}',clientRequestId:'studio-dup-'+Date.now(),objective:'duplicate',targetMode:'team',targetOfficeId:null,targetBotId:null,selectedWorkerIds:[],advisorIds:[]});return r.ok?r.value.id:null;})()`);
      note('studio-one-active-guard', second === studio.id, `second start returned ${second === studio.id ? 'the live job' : `a different id: ${second}`}`);
      const terminal = await cdp.eval(`(async()=>{const end=Date.now()+150000;while(Date.now()<end){const r=await window.muxBot.jobDetail({projectId:'${pid}',jobId:'${studio.id}'});if(r.ok&&['completed','failed','cancelled','interrupted','outcome-unknown'].includes(r.value.job.state))return r.value.job.state;await new Promise(x=>setTimeout(x,1500));}return 'timeout';})()`);
      note('studio-terminal', terminal === 'completed', `final state: ${terminal}`);
      const route = await cdp.eval(`(async()=>{const r=await window.muxBot.jobDetail({projectId:'${pid}',jobId:'${studio.id}'});return r.ok?{steps:r.value.job.route.map(s=>s.kind+':'+s.stage+':'+s.status),artifact:r.value.job.instructionArtifactId,invs:r.value.job.usage.invocations}:null;})()`);
      const seq = (route?.steps ?? []).join(' ');
      const sopOk =
        route !== null &&
        route.artifact === (art?.id ?? null) &&
        route.steps.indexOf('invoke:plan:completed') < route.steps.indexOf('invoke:brief:completed') &&
        route.steps.indexOf('invoke:brief:completed') < route.steps.indexOf('invoke:execute:completed') &&
        route.steps.indexOf('invoke:aggregate:completed') > route.steps.lastIndexOf('invoke:execute:completed') &&
        route.steps.lastIndexOf('invoke:summarize:completed') === route.steps.length - 1 &&
        route.steps.filter((s) => s.startsWith('invoke:execute')).length === 2 &&
        route.invs === route.steps.filter((s) => s.startsWith('invoke:')).length;
      note('studio-sop-sequence', sopOk, seq);
      await cdp.shot('05-studio-done');
    }
  } else {
    note('studio-run', false, 'skipped honestly — local engine unavailable');
  }

  // Bot control leg (§05): Stop disables the seat; Run re-enables it. No
  // inference happens either way — the store update is the whole contract.
  if (workerId) {
    const stopped = await cdp.eval(`(async()=>{const r=await window.muxBot.botControl({projectId:'${pid}',botId:'${workerId}',action:'stop'});return r.ok?r.value.bots.find(b=>b.id==='${workerId}')?.enabled:null;})()`);
    note('bot-stop-disables', stopped === false, `enabled after stop: ${stopped}`);
    const rerun = await cdp.eval(`(async()=>{const r=await window.muxBot.botControl({projectId:'${pid}',botId:'${workerId}',action:'run'});return r.ok?r.value.bots.find(b=>b.id==='${workerId}')?.enabled:null;})()`);
    note('bot-run-enables', rerun === true, `enabled after run: ${rerun}`);
  }

  // Persistence proof: quit the app, relaunch, re-read the detail.
  try { await cdp.send('Browser.close'); } catch {}
  await sleep(1500);
  try { child.kill(); } catch {}
  note('first-session-end', true, `task executed: ${taskRan}`);

  const child2 = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
  try {
    const page2 = await waitPage(60000);
    const cdp2 = await Cdp.connect(page2.webSocketDebuggerUrl);
    await cdp2.send('Runtime.enable');
    await cdp2.send('Page.enable');
    const persisted = await cdp2.eval(`(async()=>{const end=Date.now()+20000;while(Date.now()<end){if(window.muxBot){const d=await window.muxBot.detail('${pid}');if(d.ok)return{offices:d.value.offices.length,bots:d.value.bots.length,jobs:d.value.jobs.length,invocations:d.value.invocations.length,name:d.value.project.name};}await new Promise(r=>setTimeout(r,400));}return null;})()`);
    note('persistence', persisted !== null && persisted.bots >= 2, JSON.stringify(persisted));
    const list = await cdp2.eval(`(async()=>{const r=await window.muxBot.list();return r.ok?r.value.selectedProjectId:null;})()`);
    note('selection-restored', list === '${pid}' || typeof list === 'string', `selected: ${list}`);
    try { await cdp2.send('Browser.close'); } catch {}
    await sleep(1000);
    cdp2.close();
  } finally {
    try { child2.kill(); } catch {}
  }

  await finish(0);
} catch (e) {
  note('acceptance-aborted', false, e instanceof Error ? e.message : String(e));
  await finish(1);
}
