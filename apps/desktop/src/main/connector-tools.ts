// Provider-neutral Host connector tool layer (REAL_CONNECTOR_ONBOARDING).
// ONE canonical surface — every provider runtime that supports tool calling
// binds to these defs; no provider-specific connector stacks.
//
// Law (same as every other Host tool surface):
// - Models never see OAuth/access/refresh tokens — the store returns only
//   bounded, redacted structured data plus account/source identity.
// - Reads are connector-defined bounded tools (no raw REST URLs).
// - Local runs use connector-owned argv templates (no raw shell).
// - Mutations never execute from a tool call: they stage the same approval
//   card the product UI owns (one-shot, TTL-bound, credential-generation
//   invalidated).
// - Every call is bound to a Host-minted provider/conversation/run/
//   generation scope for telemetry; stale bindings are the caller's job
//   (each surface passes its own liveness into onEvent dispatch).

import { z } from 'zod';
import {
  PLUGIN_CONNECTOR_IDS,
  isPluginConnectorDeferred,
  isPluginConnectorId,
  isWorkspaceConnector,
  pluginConnector,
  pluginLocalTool,
  pluginModelTool,
  type PluginConnectorId,
} from '@muse-code-desktop/shared-contracts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { redactSecrets } from './muxboost/safety.js';
import type { LocalDetection, LocalRunResult } from './plugins/local.js';

export const CONNECTOR_TOOL_NAMES = [
  'plugin_list',
  'plugin_read',
  'plugin_write',
  'local_tool_info',
  'local_tool_run',
] as const;

export type ConnectorToolName = (typeof CONNECTOR_TOOL_NAMES)[number];
export function isConnectorToolName(v: unknown): v is ConnectorToolName {
  return (
    typeof v === 'string' &&
    (CONNECTOR_TOOL_NAMES as readonly string[]).includes(v)
  );
}

/** Host-minted call binding — attached to telemetry, never model-supplied. */
export interface ConnectorToolBinding {
  readonly providerId: string;
  readonly conversationId: string;
  readonly runId?: string;
  readonly generation?: string;
  readonly hostSessionId?: string;
}

/** Minimal store surface — the real PluginStore satisfies it directly; the
 * Eco MCP child runs a session-vault instance with no OS tokens. */
export interface ConnectorToolHost {
  list(): Promise<
    readonly {
      id: PluginConnectorId;
      name: string;
      category: string;
      kind: 'cloud' | 'local';
      status: string;
      accountLabel?: string;
      hasToken: boolean;
      writeTools: readonly string[];
      localTools: readonly string[];
    }[]
  >;
  readTool(
    connectorId: unknown,
    tool: unknown,
    args: unknown,
  ): Promise<{ data: unknown; truncated: boolean }>;
  requestWrite(
    connectorId: unknown,
    tool: unknown,
    summary: unknown,
    args: unknown,
  ): Promise<{
    approvalId: string;
    connectorId: PluginConnectorId;
    tool: string;
    method: string;
    url: string;
    summary: string;
  }>;
  localDetection(connectorId: unknown, refresh?: boolean): Promise<LocalDetection>;
  localAction(
    connectorId: unknown,
    tool: unknown,
    args: unknown,
  ): Promise<LocalRunResult>;
  requestLocalWrite(
    connectorId: unknown,
    tool: unknown,
    summary: unknown,
    args: unknown,
  ): Promise<{
    approvalId: string;
    connectorId: PluginConnectorId;
    tool: string;
    method: string;
    url: string;
    summary: string;
  }>;
}

export interface ConnectorToolEvent {
  readonly event:
    | 'connector.requested'
    | 'connector.completed'
    | 'connector.denied'
    | 'connector.failed';
  readonly providerId: string;
  readonly conversationId: string;
  readonly runId?: string;
  readonly generation?: string;
  readonly hostSessionId?: string;
  readonly connectorId?: string;
  readonly tool: string;
  readonly status?: string;
  readonly error?: string;
}

export interface ConnectorToolDef {
  readonly name: ConnectorToolName;
  readonly description: string;
  readonly schema: Record<string, z.ZodTypeAny>;
  handle(args: unknown): Promise<CallToolResult>;
}

function jsonResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(isError ? { isError: true } : {}),
  };
}

const connectorIdSchema = z.enum(PLUGIN_CONNECTOR_IDS);
const toolNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/);
const boundedArgsSchema = z
  .record(z.string(), z.unknown())
  .optional()
  .describe('Tool arguments as declared by the connector tool spec.');

/** Where the model sees connector state without touching credentials. */
function publicState(
  s: {
    id: PluginConnectorId;
    name: string;
    category: string;
    kind: 'cloud' | 'local';
    status: string;
    accountLabel?: string;
    writeTools: readonly string[];
    localTools: readonly string[];
  },
  id: PluginConnectorId,
): Record<string, unknown> {
  const d = pluginConnector(id);
  // Deferred connectors stay visible (the card exists) but report
  // coming-soon with an empty tool set — nothing executable is offered.
  if (isPluginConnectorDeferred(id)) {
    return {
      id: s.id,
      name: s.name,
      kind: s.kind,
      category: s.category,
      status: 'deferred',
      deferred: true,
      tools: { read: [], write: [], local: [] },
    };
  }
  return {
    id: s.id,
    name: s.name,
    kind: s.kind,
    category: s.category,
    status: s.status,
    ...(!isWorkspaceConnector(id) && s.accountLabel !== undefined ? { account: s.accountLabel } : {}),
    tools: {
      read: isWorkspaceConnector(id) ? [] : d.modelTools.filter((t) => t.readOnly).map((t) => t.name),
      write: [...s.writeTools],
      local: [...s.localTools],
    },
  };
}

/**
 * Build the canonical connector tool defs bound to one store + one
 * provider/conversation/run scope.
 *
 * mutations=false: surfaces whose approval cards cannot reach the product
 * approval lane (e.g. the spawned Eco MCP child, which has no UI) refuse
 * plugin_write and non-readOnly local_tool_run with a bounded error instead
 * of parking an undecidable card.
 */
export function buildConnectorTools(deps: {
  host: ConnectorToolHost;
  binding: ConnectorToolBinding;
  onEvent?: (event: ConnectorToolEvent) => void;
  mutations?: boolean;
}): readonly ConnectorToolDef[] {
  const mutations = deps.mutations !== false;
  const emit = (
    event: ConnectorToolEvent['event'],
    tool: string,
    extra: Partial<ConnectorToolEvent> = {},
  ) => {
    deps.onEvent?.({
      event,
      providerId: deps.binding.providerId,
      conversationId: deps.binding.conversationId,
      ...(deps.binding.runId !== undefined ? { runId: deps.binding.runId } : {}),
      ...(deps.binding.generation !== undefined
        ? { generation: deps.binding.generation }
        : {}),
      ...(deps.binding.hostSessionId !== undefined
        ? { hostSessionId: deps.binding.hostSessionId }
        : {}),
      tool,
      ...extra,
    });
  };
  const fail = async (
    tool: ConnectorToolName,
    connectorId: string | undefined,
    error: unknown,
  ): Promise<CallToolResult> => {
    const message =
      error instanceof Error ? redactSecrets(error.message) : 'ERROR';
    emit('connector.failed', tool, {
      ...(connectorId !== undefined ? { connectorId } : {}),
      status: 'error',
      error: message.slice(0, 300),
    });
    return jsonResult({ status: 'error', error: message.slice(0, 300) }, true);
  };

  return [
    {
      name: 'plugin_list',
      description:
        'List all plugin connectors (accounts/tools) with connection status ' +
        'and their bounded tool names. Read-only; never returns secrets.',
      schema: {},
      handle: async () => {
        emit('connector.requested', 'plugin_list');
        try {
          const states = await deps.host.list();
          const connectors = states.map((s) => publicState(s, s.id));
          emit('connector.completed', 'plugin_list', { status: 'completed' });
          return jsonResult({ status: 'completed', connectors });
        } catch (e) {
          return fail('plugin_list', undefined, e);
        }
      },
    },
    {
      name: 'plugin_read',
      description:
        'Run one bounded read-only tool of a cloud connector (bounded ' +
        'structured data, account identity attached). Never exposes tokens; ' +
        'raw REST URLs are not accepted — tool names only.',
      schema: {
        connector: connectorIdSchema.describe('Plugin connector id from plugin_list.'),
        tool: toolNameSchema.describe('Read-only tool name from plugin_list tools.read.'),
        args: boundedArgsSchema,
      },
      handle: async (rawArgs) => {
        emit('connector.requested', 'plugin_read');
        try {
          const parsed = z
            .object({
              connector: connectorIdSchema,
              tool: toolNameSchema,
              args: boundedArgsSchema,
            })
            .parse(rawArgs ?? {});
          if (isPluginConnectorDeferred(parsed.connector))
            throw new Error('PLUGIN_DEFERRED');
          const tool = pluginModelTool(parsed.connector, parsed.tool);
          if (!tool.readOnly) throw new Error('PLUGIN_WRITE_REQUIRES_APPROVAL');
          if (isWorkspaceConnector(parsed.connector)) throw new Error('PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW');
          const { data, truncated } = await deps.host.readTool(
            parsed.connector,
            parsed.tool,
            parsed.args ?? {},
          );
          const states = await deps.host.list();
          const account = states.find((s) => s.id === parsed.connector)?.accountLabel;
          emit('connector.completed', 'plugin_read', {
            connectorId: parsed.connector,
            status: 'completed',
          });
          return jsonResult({
            status: 'completed',
            connector: parsed.connector,
            tool: parsed.tool,
            ...(account !== undefined ? { account } : {}),
            truncated,
            data,
          });
        } catch (e) {
          const conn = isPluginConnectorId(
            (rawArgs as { connector?: unknown } | null)?.connector,
          )
            ? ((rawArgs as { connector: PluginConnectorId }).connector)
            : undefined;
          return fail('plugin_read', conn, e);
        }
      },
    },
    {
      name: 'plugin_write',
      description:
        'Request one bounded mutating tool of a cloud connector. This stages ' +
        'an explicit MuxCode approval card — the human decides; the tool ' +
        'returns approval_required and never executes the mutation itself.',
      schema: {
        connector: connectorIdSchema,
        tool: toolNameSchema.describe('Write tool name from plugin_list tools.write.'),
        summary: z
          .string()
          .min(1)
          .max(500)
          .describe('Human-readable intent shown on the approval card.'),
        args: boundedArgsSchema,
      },
      handle: async (rawArgs) => {
        emit('connector.requested', 'plugin_write');
        const conn = isPluginConnectorId(
          (rawArgs as { connector?: unknown } | null)?.connector,
        )
          ? ((rawArgs as { connector: PluginConnectorId }).connector)
          : undefined;
        try {
          if (!mutations)
            throw new Error('CONNECTOR_WRITE_REQUIRES_HOST_SURFACE');
          const parsed = z
            .object({
              connector: connectorIdSchema,
              tool: toolNameSchema,
              summary: z.string().min(1).max(500),
              args: boundedArgsSchema,
            })
            .parse(rawArgs ?? {});
          if (isPluginConnectorDeferred(parsed.connector))
            throw new Error('PLUGIN_DEFERRED');
          const tool = pluginModelTool(parsed.connector, parsed.tool);
          if (tool.readOnly) throw new Error('PLUGIN_READ_TOOL');
          const card = await deps.host.requestWrite(
            parsed.connector,
            parsed.tool,
            parsed.summary,
            parsed.args ?? {},
          );
          emit('connector.completed', 'plugin_write', {
            connectorId: parsed.connector,
            status: 'approval_required',
          });
          return jsonResult({
            status: 'approval_required',
            approvalId: card.approvalId,
            connector: card.connectorId,
            tool: card.tool,
            method: card.method,
            url: card.url,
            summary: card.summary,
          });
        } catch (e) {
          return fail('plugin_write', conn, e);
        }
      },
    },
    {
      name: 'local_tool_info',
      description:
        'Detection/setup state of local tool connectors (installed, ' +
        'version, setup mode, official download page). Read-only.',
      schema: {
        connector: z
          .enum(PLUGIN_CONNECTOR_IDS)
          .optional()
          .describe('Local connector id; omit for all local tools.'),
      },
      handle: async (rawArgs) => {
        emit('connector.requested', 'local_tool_info');
        try {
          const parsed = z
            .object({ connector: connectorIdSchema.optional() })
            .parse(rawArgs ?? {});
          const ids =
            parsed.connector !== undefined
              ? [parsed.connector]
              : [...PLUGIN_CONNECTOR_IDS];
          const tools = [];
          for (const id of ids) {
            const d = pluginConnector(id);
            // Hybrid connectors (excel) expose a local side too — local
            // capability is detected independently of any cloud grant.
            if (d.local === undefined) {
              if (parsed.connector !== undefined)
                throw new Error('PLUGIN_NOT_LOCAL');
              continue;
            }
            const det = await deps.host.localDetection(id, false);
            tools.push({
              id,
              name: d.name,
              installed: det.installed,
              ...(det.version !== undefined ? { version: det.version } : {}),
              tools: (d.localTools ?? []).map((t) => ({
                name: t.name,
                readOnly: t.readOnly,
              })),
              setup: { officialDownloadUrl: d.registrationUrl },
            });
          }
          emit('connector.completed', 'local_tool_info', { status: 'completed' });
          return jsonResult({ status: 'completed', tools });
        } catch (e) {
          const conn = isPluginConnectorId(
            (rawArgs as { connector?: unknown } | null)?.connector,
          )
            ? ((rawArgs as { connector: PluginConnectorId }).connector)
            : undefined;
          return fail('local_tool_info', conn, e);
        }
      },
    },
    {
      name: 'local_tool_run',
      description:
        'Run one bounded local tool action (fixed connector-owned argv — ' +
        'no shell strings). Read-only tools run immediately with bounded ' +
        'output; other tools stage an explicit MuxCode approval card first.',
      schema: {
        connector: connectorIdSchema.describe('Local connector id from local_tool_info.'),
        tool: toolNameSchema.describe('Local tool name from local_tool_info.'),
        args: boundedArgsSchema,
        summary: z
          .string()
          .max(500)
          .optional()
          .describe('Intent text for the approval card (non-readOnly tools).'),
      },
      handle: async (rawArgs) => {
        emit('connector.requested', 'local_tool_run');
        const conn = isPluginConnectorId(
          (rawArgs as { connector?: unknown } | null)?.connector,
        )
          ? ((rawArgs as { connector: PluginConnectorId }).connector)
          : undefined;
        try {
          const parsed = z
            .object({
              connector: connectorIdSchema,
              tool: toolNameSchema,
              args: boundedArgsSchema,
              summary: z.string().max(500).optional(),
            })
            .parse(rawArgs ?? {});
          const tool = pluginLocalTool(parsed.connector, parsed.tool);
          if (tool.readOnly) {
            const run = await deps.host.localAction(
              parsed.connector,
              parsed.tool,
              parsed.args ?? {},
            );
            emit('connector.completed', 'local_tool_run', {
              connectorId: parsed.connector,
              status: 'completed',
            });
            return jsonResult({
              status: 'completed',
              connector: parsed.connector,
              tool: parsed.tool,
              exitCode: run.exitCode,
              timedOut: run.timedOut,
              truncated: run.truncated,
              stdout: run.stdout,
              ...(run.stderr ? { stderr: run.stderr } : {}),
            });
          }
          if (!mutations)
            throw new Error('CONNECTOR_RUN_REQUIRES_HOST_SURFACE');
          const card = await deps.host.requestLocalWrite(
            parsed.connector,
            parsed.tool,
            parsed.summary ?? `Run ${parsed.connector}.${parsed.tool}`,
            parsed.args ?? {},
          );
          emit('connector.completed', 'local_tool_run', {
            connectorId: parsed.connector,
            status: 'approval_required',
          });
          return jsonResult({
            status: 'approval_required',
            approvalId: card.approvalId,
            connector: card.connectorId,
            tool: card.tool,
            method: card.method,
            url: card.url,
            summary: card.summary,
          });
        } catch (e) {
          return fail('local_tool_run', conn, e);
        }
      },
    },
  ];
}

/**
 * Minimal connector read access for runtimes whose wire format is a single
 * read verb (MU-1 native tool_calls). Dispatches through the SAME bounded
 * store methods — never a provider-specific stack. Read-only by
 * construction: non-readOnly tools are rejected before any call.
 */
export interface ConnectorReadAccess {
  read(args: {
    connector: string;
    tool: string;
    args?: Record<string, unknown>;
  }): Promise<unknown>;
}

export function createConnectorReadAccess(
  host: ConnectorToolHost,
): ConnectorReadAccess {
  return {
    read: async (args) => {
      const connector = args?.connector;
      const tool = args?.tool;
      const inner =
        args?.args !== undefined && typeof args.args === 'object'
          ? args.args
          : {};
      if (!isPluginConnectorId(connector))
        throw new Error('PLUGIN_UNKNOWN_CONNECTOR');
      if (typeof tool !== 'string' || !/^[a-z0-9_]{1,64}$/.test(tool))
        throw new Error('PLUGIN_UNKNOWN_TOOL');
      const d = pluginConnector(connector);
      if (d.kind === 'local') {
        if (tool === 'detect' || tool === 'info')
          return host.localDetection(connector, false);
        const lt = pluginLocalTool(connector, tool);
        if (!lt.readOnly) throw new Error('PLUGIN_WRITE_REQUIRES_APPROVAL');
        return host.localAction(connector, tool, inner);
      }
      // Hybrid connectors (excel) resolve declared local tool names on
      // their local side — detection state is independent of cloud auth.
      if (d.local !== undefined && (tool === 'detect' || tool === 'info'))
        return host.localDetection(connector, false);
      const lt = d.localTools?.find((t) => t.name === tool);
      if (lt !== undefined) {
        if (!lt.readOnly) throw new Error('PLUGIN_WRITE_REQUIRES_APPROVAL');
        return host.localAction(connector, tool, inner);
      }
      if (isPluginConnectorDeferred(connector))
        throw new Error('PLUGIN_DEFERRED');
      if (isWorkspaceConnector(connector)) throw new Error('PLUGIN_READ_IN_LOCAL_WORKSPACE_VIEW');
      const mt = pluginModelTool(connector, tool);
      if (!mt.readOnly) throw new Error('PLUGIN_WRITE_REQUIRES_APPROVAL');
      return host.readTool(connector, tool, inner);
    },
  };
}

/** JSON-Schema view of the canonical defs for runtimes that take plain
 * JSON Schema (Copilot dynamic tools, MU-1 native wire). */
export function connectorToolJsonSchemas(): readonly {
  name: ConnectorToolName;
  description: string;
  parameters: Record<string, unknown>;
}[] {
  // One def build against an inert host purely for name/description/schema.
  const host: ConnectorToolHost = {
    list: async () => [],
    readTool: async () => ({ data: null, truncated: false }),
    requestWrite: async () => {
      throw new Error('unreachable');
    },
    localDetection: async () => ({ installed: false }),
    localAction: async () => ({
      stdout: '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      truncated: false,
    }),
    requestLocalWrite: async () => {
      throw new Error('unreachable');
    },
  };
  return buildConnectorTools({
    host,
    binding: { providerId: 'schema', conversationId: 'schema' },
  }).map((def) => ({
    name: def.name,
    description: def.description,
    parameters: z.toJSONSchema(z.object(def.schema)) as Record<string, unknown>,
  }));
}
