import { app, BrowserWindow, ipcMain } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { MuxBoostService } from "../../apps/desktop/src/main/muxboost/service.js";
import { Artifacts } from "../../apps/desktop/src/main/muxboost/artifacts.js";
import { ModelDownloads } from "../../apps/desktop/src/main/muxboost/downloads.js";
import { assetRoot } from "../../apps/desktop/src/main/muxboost/owned-paths.js";
async function main(): Promise<void> {
  app.disableHardwareAcceleration();
  const out = resolve("scripts/muxboost/.build/pass-four-ui"),
    root = join(out, "fixture-" + randomUUID()),
    results: any = {
      kind: "Real Electron UI and service/persistence; model completion fixture, no inference",
      checks: {},
    };
  await mkdir(root, { recursive: true });
  const project=join(root,'project');await mkdir(join(project,'.git'),{recursive:true});await writeFile(join(project,'preview.ts'),'export class UiPreviewSource {}\n');
  app.setPath("userData", join(root, "electron"));
  app.setPath("sessionData", join(root, "electron"));

  await app.whenReady();
  const win = new BrowserWindow({
    width: 1360,
    height: 1000,
    show: false,
    webPreferences: {
      preload: join(out, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 2) console.error("Renderer:", message);
  });
  const watchdog = setTimeout(() => {
    console.error("UI fixture deadline");
    win.destroy();
    app.exit(1);
  }, 60000);
  const completions: any[] = [];
  let slow = false;
  let unresolved = false;
  const makeService = () => {
    const s = new MuxBoostService(
      root,
      async () => project,
      false,
      (e) => win.webContents.send("muxboost:event", e),
    );
    Object.assign(s, {
      artifacts: new Artifacts(assetRoot()),
      downloads: new ModelDownloads(assetRoot()),
    });
    const installed=new Artifacts(assetRoot());s.tools.artifacts.executable=installed.executable.bind(installed);s.tools.artifacts.verify=installed.verify.bind(installed);
    s.runtime.complete = async (id, gpu, messages, options: any) => {
      completions.push({ id, gpu });
      if (slow)
        await new Promise<void>((res, rej) => {
          const t = setTimeout(res, 3000);
          options.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              rej(Error("Stopped"));
            },
            { once: true },
          );
        });
      options.signal.throwIfAborted();
      const content =
        id === "eco"
          ? '{"issues":[],"status":"NO_ADDITIONAL_ISSUES"}'
          : unresolved ? "I ran the command successfully." : "Local fixture answer, persisted by MuxBoost.";
      options.onToken?.(content);
      return { choices: [{ message: { content }, finish_reason: "stop" }] };
    };
    return s;
  };
  let service = makeService();
  const bind = (channel: string, fn: (...a: any[]) => unknown) =>
    ipcMain.handle("muxboost:" + channel, (event, ...args) => {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame
      )
        throw Error("IPC_SENDER");
      return fn(...args);
    });
  bind("snapshot", () => service.snapshot());
  bind("configure", (p) => service.configure(p));
  bind("thread", (p) => service.thread(p));
  bind("chat", (p, t) => service.chat(p, t));
  bind("stop", () => service.stop());
  bind('preview',(p,t)=>service.preview(p,t));
  const js = (code: string) => win.webContents.executeJavaScript(code);
  const settle = () => new Promise((r) => setTimeout(r, 220));
  const capture = async (file: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const frame = await Promise.race([
        win.webContents.capturePage(),
        new Promise<null>((r) => {
          timer = setTimeout(() => r(null), 2500);
        }),
      ]);
      if (frame) await writeFile(join(out, file), frame.toPNG());
      else
        results.capture =
          "Electron capturePage did not settle within 2.5 seconds; DOM layout checks continued.";
    } finally {
      clearTimeout(timer);
    }
  };
  const check = (name: string, value: unknown) => {
    results.checks[name] = value;
    console.log(name, value);
    if (value !== true) throw Error("UI check: " + name);
  };
  const click = async (label: string) => {
    await js(
      `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b)throw Error('Button missing');b.click();})()`,
    );
    await settle();
  };
  const toggle = async (label: string) => {
    await js(
      `(()=>{const l=[...document.querySelectorAll('label')].find(l=>l.textContent.trim()===${JSON.stringify(label)});if(!l)throw Error('Toggle missing');l.querySelector('input').click();})()`,
    );
    await settle();
  };
  try {
    await service.configure({
      master: true,
      assist: { enabled: true, mode: "balanced" },
      eco: { enabled: false, gpu: false },
      high: { enabled: false, gpu: false },
      localChat: {
        high: { gpu: false },
        ecoReviewer: { enabled: false, gpu: false },
      },
    });
    await win.loadFile(join(out, "index.html"));
    await settle();
    win.setPosition(-10000, -10000);
    win.showInactive();
    await settle();
    for (
      let i = 0;
      i < 30 &&
      !(await js("document.body.innerText.includes('Local High Chat')"));
      i++
    )
      await settle();
    await toggle("Local High GPU acceleration");
    await toggle("Eco critic");
    await toggle("Eco critic GPU acceleration");
    const localPrefs = structuredClone(service.preferences);
    check(
      "local toggles do not alter helpers",
      localPrefs.eco.gpu === false &&
        localPrefs.high.gpu === false &&
        localPrefs.localChat?.high.gpu === true &&
        localPrefs.localChat?.ecoReviewer.gpu === true,
    );
    await toggle("Eco Helper GPU acceleration");
    await toggle("High Helper GPU acceleration");
    check(
      "helper toggles do not alter local preferences",
      JSON.stringify(localPrefs.localChat) ===
        JSON.stringify(service.preferences.localChat),
    );
    await toggle("Eco Helper GPU acceleration");
    await toggle("High Helper GPU acceleration");
    check(
      "compatibility shown truthfully",
      await js(
        "['GitHub Copilot','OpenAI Codex','Meta Muse','deferred','Preview ready','Evaluated not adopted'].every(t=>document.body.innerText.includes(t))",
      ),
    );
    await js(
      "document.querySelector('[aria-label=\"Local High Chat compute\"]').scrollIntoView({block:'center'}); true",
    );
    await settle();
    console.log("Capturing layout");
    results.wide = await js("window.uiHealth()");
    await capture("settings-wide.png");
    win.setSize(820, 1000);
    await settle();
    results.narrow = await js("window.uiHealth()");
    await capture("settings-narrow.png");
    check(
      "no horizontal overflow",
      !results.wide.overflow && !results.narrow.overflow,
    );
    await click("Open High local chat");
    await js("(()=>{const s=document.querySelector('.mb-row select');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));})()");await settle();
    await js(
      "(()=>{const t=document.querySelector('textarea');const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;set.call(t,'Reply briefly.');t.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
    await settle();
    await click("Send locally");
    for (
      let i = 0;
      i < 40 &&
      !(await service.thread(null)).messages.some(
        (m) => m.role === "assistant",
      );
      i++
    )
      await settle();
    check(
      "local chat works with both helpers disabled",
      (await service.thread(null)).messages.some((m) => m.role === "assistant"),
    );
    check(
      "independent local GPU requests reach runtime",
      completions.length === 2 &&
        completions.every((c) => c.gpu === true) &&
        completions[0].id === "high" &&
        completions[1].id === "eco",
    );
    await settle();
    await capture("local-chat.png");
    await js(
      "document.querySelectorAll('.mb-tool').forEach(e=>e.open=true); true",
    );
    check(
      "review timeline appears",
      await js(
        "document.body.innerText.includes('Local verification') && document.body.innerText.includes('NO_ADDITIONAL_ISSUES')",
      ),
    );
    const saved = await service.thread(null),
      prefs = structuredClone(service.preferences);
    await service.dispose();
    service = makeService();
    await win.reload();
    await settle();
    check(
      "recreated service restores local chat",
      JSON.stringify(await service.thread(null)) === JSON.stringify(saved),
    );
    check(
      "preferences survive recreated service",
      JSON.stringify((await service.snapshot()).preferences) ===
        JSON.stringify(prefs),
    );
    slow = true;
    await js(
      "window.stoppedChat=window.muxBoost.chat(null,'Stop this fixture.'); true",
    );
    await settle();
    await js("window.muxBoost.stop()");
    await js("window.stoppedChat");
    check(
      "Stop persists a status without late answer",
      (await service.thread(null)).messages.at(-1)?.text === "Stopped",
    );
    check(
      "cloud account and quota UI absent",
      await js(
        "!document.querySelector('main').innerText.includes('Sign in') && !document.querySelector('main').innerText.includes('Weekly quota')",
      ),
    );
    slow=false;unresolved=true;await service.configure({localChat:{high:{gpu:true},ecoReviewer:{enabled:false,gpu:false}}});
    const unresolvedThread=await service.chat(null,'Report command execution.');
    check('unresolved verification persists separately from answer',unresolvedThread.messages.at(-1)?.verification?.final.status==='NEEDS_REVISION'&&unresolvedThread.messages.at(-1)?.text==='I ran the command successfully.');
    await click('Local Chat');await js("(()=>{const s=document.querySelector('.mb-row select');s.value='';s.dispatchEvent(new Event('change',{bubbles:true}));})()");await settle();
    await js("document.querySelectorAll('.mb-tool').forEach(e=>e.open=true); true");
    check('quiet unresolved warning is expandable',await js("document.body.innerText.includes('Local verification found unresolved issues') && document.body.innerText.includes('OVERSTATED_SUCCESS')"));
    await capture('unresolved-warning.png');
    await click('Local assist');
    await js("(()=>{const s=document.querySelector('.mb-row select');s.value='p';s.dispatchEvent(new Event('change',{bubbles:true}));})()");await settle();
    await js("(()=>{const t=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Find class UiPreviewSource');t.dispatchEvent(new Event('input',{bubbles:true}));})()");await settle();
    await click('Run local assist preview');
    for(let i=0;i<35&&!(await js("document.body.innerText.includes('Copy MuxBoost context')"));i++)await settle();
    check('manual preview uses current source without model',await js("document.body.innerText.includes('preview.ts') && document.body.innerText.includes('UiPreviewSource')"));
    await js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedContext=text}}}); true");
    await click('Copy MuxBoost context');
    check('copy matches bounded supplement',await js("window.copiedContext===document.querySelector('.mb-card pre').textContent && new TextEncoder().encode(window.copiedContext).length<=8192"));
    await click('Clear preview');check('clear preview removes only preview',await js("!document.body.innerText.includes('Copy MuxBoost context')"));
    results.health = await js("window.uiHealth()");
    results.completions = completions;
  } catch (e) {
    results.error = String(e);
    console.error(e);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    await service.dispose();
    await writeFile(
      join(out, "results.json"),
      JSON.stringify(results, null, 2),
    );
    console.log(JSON.stringify(results));
    win.destroy();
    app.exit(Number(process.exitCode ?? 0));
  }
}
void main().catch((e) => {
  console.error(e);
  app.exit(1);
});



