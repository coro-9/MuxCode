import { createHash } from "node:crypto";
import {
  sameProviderScope,
  providerSkillCatalog,
  skillApplies,
  type CommandContext,
  type CommandRequest,
  type CommandResolution,
  type CommandSnapshot,
  type ProviderCommand,
  type ProviderId,
  type ProviderScope,
  type ProviderSkillsReport,
  type ScopedProviderSkill,
  type SkillListReport,
} from "@muse-code-desktop/shared-contracts";
import { ProviderFault, type ProviderCoordinator } from "./core.js";
import { redactSecrets } from "@muse-code-desktop/shared-contracts/safety";

const aliases = [
  ["model", "Choose a model using the current model picker."],
  ["skills", "Open the existing provider Skills menu."],
  ["usage", "Open canonical provider allowance and Usage & billing."],
  ["status", "Open the current conversation and provider details."],
] as const;
const sameContext = (a: CommandContext, b: CommandContext): boolean =>
  sameProviderScope(a, b) &&
  a.conversationId === b.conversationId &&
  a.sessionId === b.sessionId &&
  a.modelId === b.modelId;
type Catalog = { scope: ProviderScope; skills: readonly ScopedProviderSkill[] };
/** Metadata projected from existing trusted Skills reads, never a second discovery process. */
export class ProviderCommands {
  private readonly native = new Map<ProviderId, Catalog>();
  private muse: Catalog | undefined;
  private museRevision = 0;
  private museMutations = 0;
  private readonly refreshers = new Map<string, () => Promise<unknown>>();
  constructor(private readonly coordinator: ProviderCoordinator) {}
  learn(report: ProviderSkillsReport): void {
    const scope =
      report.runtime?.scope ??
      this.coordinator.adapter(report.provider).connection();
    if (
      sameProviderScope(
        scope,
        this.coordinator.adapter(report.provider).connection(),
      )
    )
      this.native.set(report.provider, {
        scope,
        skills: providerSkillCatalog(report),
      });
  }
  learnMuse(
    report: SkillListReport,
    scope: ProviderScope,
    revision = this.museRevision,
  ): void {
    if (revision !== this.museRevision || this.museMutations) return;
    if (
      report.unavailable ||
      !sameProviderScope(scope, this.coordinator.adapter("muse").connection())
    ) {
      this.muse = undefined;
      return;
    }
    this.muse = {
      scope,
      skills: report.skills.map((s) => ({
        skillId: s.id,
        providerId: "muse",
        source: "provider-runtime",
        displayName: s.id,
        description: s.description,
        enabled: s.enabled === true,
        providerWide: true,
        toggleSupported: s.enabled !== null,
        sourceLabel: s.source,
      })),
    };
  }
  invalidate(id: ProviderId): void {
    this.native.delete(id);
    if (id === "muse") this.invalidateMuseRuntime();
  }
  invalidateMuseRuntime(): number {
    this.muse = undefined;
    return ++this.museRevision;
  }
  beginMuseMutation(): () => void {
    this.museMutations++;
    this.invalidateMuseRuntime();
    return () => {
      this.museMutations--;
      this.invalidateMuseRuntime();
    };
  }
  setRefresh(
    key: ProviderId | "muse-runtime",
    read: () => Promise<unknown>,
  ): void {
    this.refreshers.set(key, read);
  }
  async refresh(id: ProviderId): Promise<void> {
    for (const key of [
      id,
      ...(id === "muse" ? ["muse-runtime" as const] : []),
    ]) {
      if (id === "muse" && this.museMutations) throw new ProviderFault("busy");
      const read = this.refreshers.get(key);
      if (read) await read();
    }
    if (id === "muse" && this.museMutations) throw new ProviderFault("busy");
  }
  private skills(context: CommandContext): readonly ScopedProviderSkill[] {
    return [
      this.native.get(context.providerId),
      ...(context.providerId === "muse" ? [this.muse] : []),
    ]
      .flatMap((c) =>
        c && sameProviderScope(c.scope, context) ? c.skills : [],
      )
      .filter((s) => skillApplies(s, context.providerId, context.modelId));
  }
  private skillName(skill: ScopedProviderSkill): string | null {
    const name =
      skill.providerId === "muse"
        ? skill.displayName.replace(/^bundled:/, "")
        : skill.displayName;
    return /^[a-z0-9_][a-z0-9:_-]{0,255}$/i.test(name) ? name : null;
  }
  snapshot(context: CommandContext): CommandSnapshot {
    const adapter = this.coordinator.adapter(context.providerId),
      connection = adapter.connection();
    if (
      !sameProviderScope(context, connection) ||
      connection.state !== "connected"
    )
      throw new ProviderFault("stale-binding");
    const commands: ProviderCommand[] = aliases.map(([name, description]) => ({
      commandId: `${context.providerId}:ui:${name}`,
      providerId: context.providerId,
      name,
      description,
      source: "MUXCODE_UI_ALIAS",
      executionKind: "LOCAL_UI",
      requiresArguments: false,
      availability: "available",
      mayInvokeModel: false,
      scope: name === "usage" ? "account" : "local",
      runtimeProvenance: `MuxCode UI · ${adapter.descriptor.runtime} · ${connection.version ?? "current connection"}`,
    }));
    // ACP runtime-advertised commands (kimi/grok): verbatim from the
    // official runtime's available_commands_update, session-scoped.
    const runtimeSessionId = context.runtimeSessionId;
    if (typeof adapter.runtimeCommands === "function" && runtimeSessionId)
      for (const rc of adapter.runtimeCommands(runtimeSessionId).slice(0, 64)) {
        if (
          !/^[a-z0-9_][a-z0-9:_-]{0,63}$/i.test(rc.name) ||
          commands.some((c) => c.name === rc.name)
        )
          continue;
        commands.push({
          commandId: `${context.providerId}:runtime:${rc.name}`,
          providerId: context.providerId,
          name: rc.name,
          description: redactSecrets(rc.description || "Provider runtime command.").slice(0, 1024),
          source: "PROVIDER_RUNTIME",
          executionKind: "PROVIDER_COMMAND",
          requiresArguments: false,
          availability: "available",
          mayInvokeModel: true,
          scope: "session",
          runtimeProvenance: `${adapter.descriptor.runtime} · ${connection.version ?? "current connection"}`,
        });
      }
    const names = new Set(commands.map((c) => c.name));
    for (const skill of this.skills(context)) {
      const nativeName = this.skillName(skill);
      if (
        !nativeName ||
        commands.some(
          (c) => c.commandId === `${context.providerId}:skill:${skill.skillId}`,
        )
      )
        continue;
      let name = nativeName;
      if (names.has(name)) name = `skill:${skill.skillId}`;
      while (names.has(name)) name = "skill:" + name;
      names.add(name);
      commands.push({
        commandId: `${context.providerId}:skill:${skill.skillId}`,
        providerId: context.providerId,
        name,
        description: redactSecrets(
          skill.description ?? "Use this provider Skill with an explicit task.",
        ).slice(0, 1024),
        source: "PROVIDER_SKILL",
        executionKind: "PROVIDER_SKILL",
        requiresArguments: true,
        argumentHint: "Describe the task",
        availability: skill.enabled ? "available" : "unavailable",
        unavailableReason: skill.enabled
          ? undefined
          : "Enable this Skill in the existing Skills menu.",
        mayInvokeModel: true,
        scope: "session",
        runtimeProvenance: redactSecrets(
          `${skill.sourceLabel} · ${connection.version ?? adapter.descriptor.runtime}`,
        ).slice(0, 512),
      });
    }
    const revision = createHash("sha256")
      .update(JSON.stringify({ context, commands }))
      .digest("hex");
    return {
      context,
      revision,
      commands,
      limitation:
        context.providerId === "copilot"
          ? "Provider-native ACP commands are unavailable on this SDK connection. These are MuxCode aliases and canonical Skills."
          : undefined,
    };
  }
  resolve(request: CommandRequest, current: CommandContext): CommandResolution {
    if (
      !request ||
      !request.context ||
      !sameContext(request.context, current) ||
      typeof request.commandId !== "string" ||
      typeof request.revision !== "string" ||
      typeof request.arguments !== "string" ||
      request.arguments.length > 100_000 ||
      /[\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(request.arguments) ||
      !["insert", "execute"].includes(request.mode)
    )
      throw new ProviderFault("invalid-input");
    const snapshot = this.snapshot(current);
    if (snapshot.revision !== request.revision)
      throw new ProviderFault(
        "stale-binding",
        "The command inventory changed. Select the command again.",
      );
    const command = snapshot.commands.find(
      (c) => c.commandId === request.commandId,
    );
    if (
      !command ||
      command.providerId !== current.providerId ||
      command.availability !== "available"
    )
      throw new ProviderFault(
        "unsupported",
        "This command is not available in the current provider session.",
      );
    if (command.executionKind === "LOCAL_UI") {
      if (request.arguments.trim())
        throw new ProviderFault(
          "invalid-input",
          "This local command takes no arguments.",
        );
      return {
        kind: "local",
        action: command.name as "model" | "skills" | "usage" | "status",
        context: current,
      };
    }
    if (command.executionKind === "PROVIDER_COMMAND") {
      // The official runtime interprets the literal slash text; arguments
      // are appended verbatim (bounded above at request validation).
      const text =
        "/" + command.name + (request.arguments.trim() ? " " + request.arguments.trim() : "");
      return { kind: "command", commandId: command.commandId, context: current, text };
    }
    if (command.executionKind !== "PROVIDER_SKILL")
      throw new ProviderFault("unsupported");
    const skill = this.skills(current).find(
      (s) =>
        command.commandId === `${current.providerId}:skill:${s.skillId}` &&
        s.enabled,
    );
    if (!skill) throw new ProviderFault("stale-binding");
    if (request.mode === "execute" && !request.arguments.trim())
      throw new ProviderFault(
        "invalid-input",
        "Describe the task for this Skill.",
      );
    const marker =
      (current.providerId === "muse" ? "/" : "$") + this.skillName(skill);
    const inserted =
      current.providerId === "muse" && request.mode === "insert"
        ? "/" + command.name
        : marker;
    return {
      kind: "skill",
      context: current,
      skillId: skill.skillId,
      marker,
      text: inserted + " " + request.arguments,
      selection:
        current.providerId === "muse" && skill.source === "provider-runtime"
          ? undefined
          : {
              providerId: current.providerId,
              skillId: skill.skillId,
              scope: current,
            },
    };
  }
}
const owners = new WeakMap<ProviderCoordinator, ProviderCommands>();
export function commandsFor(
  coordinator: ProviderCoordinator,
): ProviderCommands {
  let owner = owners.get(coordinator);
  if (!owner) {
    owner = new ProviderCommands(coordinator);
    owners.set(coordinator, owner);
  }
  return owner;
}
