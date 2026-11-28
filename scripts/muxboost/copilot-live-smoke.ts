/** Reviewer-only module. Never imported by production. No provider call occurs on import/preparation. */
import type { CopilotProvider } from "../../apps/desktop/src/main/providers/copilot.js";
import { CopilotMuxBoostTools } from "../../apps/desktop/src/main/muxboost/copilot-tools.js";
import type { ProviderWorkerHost } from "../../apps/desktop/src/main/muxboost/provider-tools.js";

export function prepareCopilotLiveSmoke(input: {
  provider: CopilotProvider;
  host: ProviderWorkerHost;
  restoreBridge: CopilotMuxBoostTools;
  projectPath: string;
  modelId: string;
  development: boolean;
}) {
  if (!input.development) throw Error("REVIEWER_DEVELOPMENT_ONLY");
  const prompt =
    "Use muxboost_read to read muxboost-smoke.txt lines 1 through 4. Report its exact marker and cite the file. Do not modify files, execute commands, delegate, or access any other file. If the tool is unavailable, say so.";
  let used = false;
  const bridge = new CopilotMuxBoostTools(input.host, true);
  return {
    preview: {
      prompt,
      projectPath: input.projectPath,
      modelId: input.modelId,
      sessionCount: 1,
      providerTurns: 1,
      tools: "Only the four read-only MuxBoost tools",
      consentRequired: true,
      mayConsumeProviderUsage: true,
    },
    async run(consent: "RUN_ONE_READ_ONLY_COPILOT_TURN") {
      if (consent !== "RUN_ONE_READ_ONLY_COPILOT_TURN" || used)
        throw Error("LIVE_SMOKE_NOT_AUTHORIZED_OR_ALREADY_USED");
      used = true;
      if (!(await input.host.enabled())) throw Error("MUXBOOST_OFF");
      const before = input.provider.connection();
      let session: Awaited<ReturnType<CopilotProvider["create"]>> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let permissionRequested = false;
      try {
        input.provider.configureMuxBoost(bridge);
        session = await input.provider.create(input.projectPath, input.modelId);
        const sessionId = session.id;
        timer = setTimeout(() => void input.provider.cancel(sessionId), 60000);
        const result = await input.provider.send(
          sessionId,
          { text: prompt },
          {
            delta: () => {},
            resolved: () => {},
            approval: () => {
              permissionRequested = true;
              void input.provider.cancel(sessionId);
            },
          },
        );
        return {
          result,
          diagnostics: bridge.diagnostics(),
          sessionId: session.id,
          permissionRequested,
          connectionUnchanged:
            JSON.stringify(input.provider.connection()) ===
            JSON.stringify(before),
          humanChecks: [
            "Provider selected a tool",
            "Answer uses the marker",
            "Project bytes unchanged",
            "One session and one turn",
            "Existing account/session unaffected",
          ],
        };
      } finally {
        clearTimeout(timer);
        input.provider.configureMuxBoost(input.restoreBridge);
        if (session) await input.provider.release(session.id);
      }
    },
  };
}
