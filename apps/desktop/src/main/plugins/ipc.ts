// Plugin connector IPC (beta.11, main process). Sender/frame validated by
// the caller-provided guard; every argument re-validated by the store.

import type { IpcMainInvokeEvent } from "electron";
import { isPluginConnectorId, pluginConnector } from "@muse-code-desktop/shared-contracts";
import type { PluginStore } from "./store.js";
import type { LocalToolSetupManager } from "./setup.js";

export function registerPluginIpc(
  ipc: { handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void },
  store: PluginStore,
  valid: (event: IpcMainInvokeEvent) => boolean,
  deps?: {
    setup?: LocalToolSetupManager;
    workspaceView?: (id: unknown, query: unknown, language: unknown) => Promise<void>;
    /** Opens the connector's own allowlisted download page. */
    openExternal?: (url: string) => void | Promise<void>;
  },
): void {
  const handle = (
    name: string,
    fn: (...args: unknown[]) => unknown,
  ): void => {
    ipc.handle(name, async (event, ...args) => {
      if (!valid(event)) throw Error("IPC_SENDER");
      return fn(...args);
    });
  };
  const localId = (id: unknown) => {
    if (!isPluginConnectorId(id)) throw Error("PLUGIN_UNKNOWN_CONNECTOR");
    if (pluginConnector(id).kind !== "local") throw Error("PLUGIN_NOT_LOCAL");
    return id;
  };
  const developerHandle = (name: string, fn: (...args: unknown[]) => unknown): void => {
    handle(name, (...args) => {
      if (store.devMode !== true) throw Error("PLUGIN_DEV_CONTROLS_DISABLED");
      return fn(...args);
    });
  };
  handle("plugin:openWorkspaceWeb", async (...args) => {
    const [id] = args;
    if (args.length !== 1 || (id !== "gmail" && id !== "drive")) throw Error("PLUGIN_WORKSPACE_WEB_ID");
    if (!deps?.openExternal) throw Error("PLUGIN_WORKSPACE_WEB_FAILED");
    try { await deps.openExternal(id === "gmail" ? "https://mail.google.com/mail/" : "https://drive.google.com/drive/"); }
    catch { throw Error("PLUGIN_WORKSPACE_WEB_FAILED"); }
  });
  handle("plugin:workspaceView", async (id, query, language) => {
    if (!deps?.workspaceView) throw Error("PLUGIN_VIEW_UNAVAILABLE");
    await deps.workspaceView(id, query, language);
  });
  handle("plugin:states", () => store.list());
  handle("plugin:vault", () => ({ persistent: store.vaultKind === "os", dev: store.devMode }));
  developerHandle("plugin:configure", (id, clientId, clientSecret) =>
    store.configureApp(id, clientId, clientSecret),
  );
  developerHandle("plugin:storeToken", (id, token) => store.storeToken(id, token));
  handle("plugin:forget", (id) => store.forget(id));
  handle("plugin:connectStart", (id) => store.connectStart(id));
  // Re-open the in-flight provider connect page in the system browser —
  // host-side only: the URI came from the flow manager, never the caller.
  handle("plugin:connectOpen", (id) => store.connectOpen(id));
  handle("plugin:connectCancel", (id) => store.connectCancel(id));
  handle("plugin:proposeWrite", (id, tool, summary, args) => store.requestWrite(id, tool, summary, args));
  handle("plugin:decide", (approvalId, choice) => store.decide(approvalId, choice));
  handle("plugin:pending", () => store.pendingApprovals());
  // Shared write-execution receipt ring — same record for every surface.
  handle("plugin:writeAudit", () => store.writeAudit());
  // Local developer tools (beta.12.7): bounded argv actions; non-read-only
  // tools stage the same approval card as HTTP writes.
  handle("plugin:localAction", (id, tool, args) => store.localAction(id, tool, args));
  handle("plugin:localWrite", (id, tool, summary, args) => store.requestLocalWrite(id, tool, summary, args));
  handle("plugin:redetect", (id) => store.localDetection(id, true));
  // Local tool onboarding: allowlisted winget install (human-approved) or
  // the connector's own official download page — never caller-supplied ids
  // or URLs.
  handle("plugin:setupInfo", (id) => {
    if (deps?.setup === undefined) throw Error("PLUGIN_SETUP_UNAVAILABLE");
    return deps.setup.info(localId(id));
  });
  handle("plugin:install", (id, consent) => {
    if (deps?.setup === undefined) throw Error("PLUGIN_SETUP_UNAVAILABLE");
    return deps.setup.install(localId(id), consent === true);
  });
  handle("plugin:installCancel", (id) => deps?.setup?.cancel(localId(id)));
  handle("plugin:openDownload", async (id) => {
    if (deps?.setup === undefined) throw Error("PLUGIN_SETUP_UNAVAILABLE");
    const url = deps.setup.downloadUrl(localId(id));
    await deps.openExternal?.(url);
  });
}
