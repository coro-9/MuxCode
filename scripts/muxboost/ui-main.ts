import { app, BrowserWindow, ipcMain } from "electron";
import { join, resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { registerMuxBoost } from "../../apps/desktop/src/main/muxboost/ipc.js";
const out = resolve("scripts/muxboost/.build/ui");
app.setPath("userData", join(out, "electron-data"));
app.setPath("sessionData", join(out, "electron-data"));
app.disableHardwareAcceleration();
async function main(): Promise<void> {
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
    handle: (channel: string, fn: (event: any, ...args: any[]) => unknown) =>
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
      if (id !== "dev") throw Error("project");
      return process.cwd();
    },
    emit: (event) => win.webContents.send("muxboost:event", event),
  });
  const results: any = {};
  let prefs: any;
  try {
    await win.loadFile(join(out, "index.html"));
    await win.webContents.executeJavaScript("window.muxBoost.snapshot()");
    await new Promise((r) => setTimeout(r, 1200));
    const snapshot = await win.webContents.executeJavaScript(
      "window.muxBoost.snapshot()",
    );
    prefs = snapshot.preferences;
    results.settings = await win.webContents.executeJavaScript(
      `({cards:document.querySelectorAll('.mb-card').length,hasEco:document.body.innerText.includes('Smart Eco System'),hasHigh:document.body.innerText.includes('High Performance System'),health:window.muxBoostUiHealth()})`,
    );
    await writeFile(
      join(out, "settings.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    await win.webContents.executeJavaScript(
      `document.querySelectorAll('.mb-tabs button')[1].click()`,
    );
    await new Promise((r) => setTimeout(r, 300));
    results.localChat = await win.webContents.executeJavaScript(
      `document.body.innerText.includes('MuxBoost Local · High Performance')`,
    );
    await writeFile(
      join(out, "chat.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    await win.webContents.executeJavaScript(
      `window.muxBoost.configure({master:true,eco:{enabled:true,gpu:false}})`,
    );
    results.metrics = await win.webContents.executeJavaScript(
      `window.muxBoost.benchmark('eco')`,
    );
    results.responsiveness = await win.webContents.executeJavaScript(
      "window.muxBoostUiHealth()",
    );
    await win.webContents.executeJavaScript(
      `window.muxBoost.configure({high:{enabled:true,gpu:false}})`,
    );
    await win.webContents.executeJavaScript(
      `{const select=document.querySelector('.mb select');select.value='';select.dispatchEvent(new Event('change',{bubbles:true}));}`,
    );
    await new Promise((r) => setTimeout(r, 500));
    await win.webContents.executeJavaScript(
      `{const input=document.querySelector('textarea[aria-label="Local message"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Reply with exactly: LOCAL_OK');input.dispatchEvent(new Event('input',{bubbles:true}));}`,
    );
    await new Promise((r) => setTimeout(r, 100));
    await win.webContents.executeJavaScript(
      `{const button=Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Send locally');if(button.disabled)throw Error('Send locally disabled');button.click();}`,
    );
    for (let i = 0; i < 120; i++) {
      const done = await win.webContents.executeJavaScript(
        `!!Array.from(document.querySelectorAll('.msg.assistant .msg-prose')).find(e=>e.textContent.trim()==='LOCAL_OK')`,
      );
      if (done) {
        results.localChatSend = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!results.localChatSend)
      throw Error("Local chat UI did not produce LOCAL_OK");
    await writeFile(
      join(out, "chat.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    await win.webContents.executeJavaScript(
      `document.querySelectorAll('.mb-tabs button')[0].click()`,
    );
    win.setSize(820, 1000);
    await new Promise((r) => setTimeout(r, 500));
    results.narrow = await win.webContents.executeJavaScript(
      "window.muxBoostUiHealth()",
    );
    await writeFile(
      join(out, "narrow.png"),
      (await win.webContents.capturePage()).toPNG(),
    );
    console.log(JSON.stringify(results));
  } catch (e) {
    results.error = String(e);
    console.error(e);
    process.exitCode = 1;
  } finally {
    if (prefs)
      await win.webContents.executeJavaScript(
        `window.muxBoost.configure(${JSON.stringify(prefs)})`,
      );
    await api.dispose();
    await writeFile(
      join(out, "results.json"),
      JSON.stringify(results, null, 2),
    );
    win.destroy();
    app.quit();
  }
}
void main().catch((e) => {
  console.error(e);
  app.exit(1);
});
