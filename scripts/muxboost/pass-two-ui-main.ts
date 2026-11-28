import { app, BrowserWindow, ipcMain } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { registerMuxBoost } from "../../apps/desktop/src/main/muxboost/ipc.js";
async function main(): Promise<void> {
  const out = resolve("scripts/muxboost/.build/pass-two-ui"),
    project = join(out, "project");
  app.setPath("userData", join(out, "electron-data"));
  app.setPath("sessionData", join(out, "electron-data"));
  app.disableHardwareAcceleration();
  await mkdir(join(project, "src"), { recursive: true });
  for (const [file, text] of [
    ["auth.ts", "export class AuthService { login() {} }"],
    [
      "quota.ts",
      "export function codexQuota() { return {used: 25, remaining: 75}; }",
    ],
    ["providers.ts", "export const providers = ['muse', 'codex', 'copilot'];"],
    ["settings.ts", "export const settings = {assist: false};"],
    ["models.ts", "export function switchModel() { return 'selected'; }"],
  ])
    await writeFile(join(project, "src", file), text + "\n");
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
      offscreen: true,
    },
  });
  const guard = {
    handle: (channel: string, fn: any) =>
      ipcMain.handle(channel, (event, ...args) => {
        if (
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame
        )
          throw Error("IPC_SENDER");
        return fn(event, ...args);
      }),
  } as typeof ipcMain;
  const api = registerMuxBoost(guard, {
    isPackaged: false,
    resolveProject: async (id) => {
      if (id !== "dev") throw Error("PROJECT_AUTHORITY");
      return project;
    },
    visibleConversation: async (p, c) => {
      if (p !== "dev" || c !== "ui") throw Error("CONVERSATION_AUTHORITY");
    },
    emit: (event) => win.webContents.send("muxboost:event", event),
  });
  const results: any = { rows: [] };
  let prefs: any;
  const js = (code: string) => win.webContents.executeJavaScript(code);
  try {
    await win.loadFile(join(out, "index.html"));
    prefs = (await js("window.muxBoost.snapshot()")).preferences;
    await js(
      "window.muxBoost.configure({master:true,assist:{enabled:false,mode:'balanced'}})",
    );
    for (let i = 0; i < 12; i++)
      results.rows.push(
        await js(
          `(async()=>{const t=performance.now();const r=await window.muxBoost.prepareTurn({projectId:'dev',conversationId:'ui',generation:'off-${i}',taskOriginal:'Find AuthService',providerTarget:'codex'});return {kind:'off',durationMs:performance.now()-t,status:r.status};})()`,
        ),
      );
    for (const mode of ["eco", "balanced", "high"]) {
      await js(
        `window.muxBoost.configure({master:true,assist:{enabled:true,mode:'${mode}'},eco:{enabled:true,gpu:false},high:{enabled:true,gpu:false}})`,
      );
      const task =
        mode === "eco"
          ? "Find AuthService"
          : mode === "balanced"
            ? "Read src/auth.ts"
            : "Find AuthService implementation";
      for (let i = 0; i < 3; i++) {
        const r = await js(
          `window.muxBoost.prepareTurn(${JSON.stringify({ projectId: "dev", conversationId: "ui", generation: `${mode}-${i}`, taskOriginal: task, providerTarget: "codex" })})`,
        );
        results.rows.push({ kind: mode, status: r.status, metrics: r.metrics });
        if (r.status !== "preview-only")
          throw Error("Expected preview: " + JSON.stringify(r));
        await js(`window.showResult(${JSON.stringify(r)})`);
      }
    }
    await new Promise((r) => setTimeout(r, 1200));
    results.wide = await js("window.uiHealth()");
    results.statuses = await js(
      "document.body.innerText.includes('Meta Muse') && document.body.innerText.includes('OpenAI Codex') && document.body.innerText.includes('GitHub Copilot') && document.body.innerText.includes('Preview only')",
    );
    await js("document.querySelector('aside details').open=true");
    await writeFile(
      join(out, "settings-wide.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    await js("document.querySelector('aside button').click()");
    results.copyExact = await js(
      "window.copiedSupplement === document.querySelector('aside pre').textContent",
    );
    win.setSize(820, 1000);
    await new Promise((r) => setTimeout(r, 300));
    results.narrow = await js("window.uiHealth()");
    await writeFile(
      join(out, "settings-narrow.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    await js("window.showResult({generation:'failure',status:'unavailable'})");
    await new Promise((r) => setTimeout(r, 100));
    results.failureQuiet = await js(
      "document.querySelector('main').innerText.includes('MuxBoost assist unavailable — sending original request')",
    );
    if (
      results.wide.overflow ||
      results.narrow.overflow ||
      !results.copyExact ||
      !results.statuses ||
      !results.failureQuiet
    )
      throw Error("UI check failed");
    console.log(JSON.stringify(results));
  } catch (e) {
    results.error = String(e);
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (prefs) await js(`window.muxBoost.configure(${JSON.stringify(prefs)})`);
    await api.dispose();
    await writeFile(
      join(out, "results.json"),
      JSON.stringify(results, null, 2),
    );
    win.destroy();
    app.exit(Number(process.exitCode ?? 0));
  }
}
void main().catch((error) => {
  console.error(error);
  app.exit(1);
});
