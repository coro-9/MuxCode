import { realpath } from "node:fs/promises";
import type { ProviderWorkerContext } from "./provider-tools.js";
import type { ProjectRegistry } from "@muse-code-desktop/domain/projects";
/** Registry metadata only; no private provider history or credential store. */
export async function resolveWorkerScope(
  registry: ProjectRegistry,
  context: ProviderWorkerContext,
): Promise<{ projectId: string; conversationId: string }> {
  const conversation = registry.conversations.find(
    (c) =>
      c.provider?.providerId === context.providerId &&
      c.provider?.runtimeSessionId === context.sessionId,
  );
  const project = registry.projects.find(
    (p) => p.id === conversation?.projectId,
  );
  if (!conversation || !project) throw Error("WORKER_CONVERSATION_AUTHORITY");
  const [registered, actual] = await Promise.all([
    realpath(project.windowsPath),
    realpath(context.projectPath),
  ]);
  if (registered.toLowerCase() !== actual.toLowerCase())
    throw Error("WORKER_PROJECT_AUTHORITY");
  return { projectId: project.id, conversationId: conversation.id };
}
