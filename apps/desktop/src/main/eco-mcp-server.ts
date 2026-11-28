// MuxCode Eco MCP server (session-scoped, stdio) — beta.13.8.
//
// Live Meta Muse surface: the full bounded Eco tool set backed by the REAL
// TrustedEcoExecutor, the REAL MuxBoostLocalActionAuthority, and the
// connector-spec VS Code opener (see eco-mcp-tools.ts). Muse remains the
// planner/reasoner/final-answer owner; this server is Eco-as-executor.
//
// Approval: the official host approval-gates every MCP tool call (proven
// live in beta.13.7). Mutating tools additionally flow through the shared
// authority; its parked diff card is translated 1:1 into an approval only
// for the currently executing host-approved call (exact action+path match).
//
// Spawned per Eco session with:
//   MUXCODE_ECO_PROJECT_ROOT = absolute project root (required)
//   MUXCODE_ECO_CONVERSATION_ID = owning conversation (optional)
//   MUXCODE_ECO_APPROVAL_MODE = ask|auto|full|readonly (optional, default ask)
//   MUXCODE_ECO_TOOL_ALLOWLIST = comma-separated canonical eco_* tool names
//     resolved by the session-open capability policy (optional; absent,
//     blank, or zero-valid-token values register the full canonical set —
//     a zero-tool ON server is forbidden). Unknown tokens are dropped
//     fail-closed; declarations are filtered at registration, never edited.
//   MUXCODE_ECO_CONNECTOR_TOOLS = all|none (optional, default all). 'none'
//     omits the generic connector-discovery surface (plugin_list et al.) —
//     Personal sessions broker connectors through per-bot host grants.
// and dies with the session host (its stdio owner). No shell, no network,
// no credentials, no unrestricted exec anywhere on this surface.

import { isAbsolute, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TrustedEcoExecutor } from './muxboost/eco-executor.js';
import { MuxBoostLocalActionAuthority } from './muxboost/local-action-authority.js';
import {
  buildEcoMcpTools,
  createVscodeOpener,
  ECO_MCP_TOOL_NAMES,
  type EcoMcpContext,
  type EcoMcpDeps,
} from './eco-mcp-tools.js';
import { resolveEcoToolAllowlist } from './eco-tool-subset.js';
import { buildConnectorTools } from './connector-tools.js';
import { PluginStore } from './plugins/store.js';
import { createMemoryVault } from './plugins/vault.js';
import { connectEcoLease } from './eco-revocation.js';

const lease = await connectEcoLease({endpoint:process.env.MUXCODE_ECO_LEASE_ENDPOINT??'',token:process.env.MUXCODE_ECO_LEASE_TOKEN??''}).catch(()=>{
  process.stderr.write(JSON.stringify({event:'eco_mcp_refused',reason:'revocation-channel-unavailable'})+'\n');
  process.exit(2);
});
const revoked = () => ({content:[{type:'text' as const,text:'ECO_REVOKED'}],isError:true});

const PROJECT_ROOT = process.env.MUXCODE_ECO_PROJECT_ROOT ?? '';
if (!isAbsolute(PROJECT_ROOT) || PROJECT_ROOT.length === 0 || PROJECT_ROOT.length > 32_767) {
  process.stderr.write(JSON.stringify({ event: 'eco_mcp_refused', reason: 'bad-project-root' }) + '\n');
  process.exit(2);
}
const CONVERSATION_ID = process.env.MUXCODE_ECO_CONVERSATION_ID ?? 'eco-mcp';
const APPROVAL_MODE = process.env.MUXCODE_ECO_APPROVAL_MODE ?? 'ask';
// Generic connector discovery (plugin_* / local_tool_*) is a provider-neutral
// surface, not an Eco operation — role-scoped sessions (Personal MuxBots)
// suppress it entirely; their connector grants live on the host capability
// broker, never on raw MCP discovery. Absent = 'all' (unchanged coding Eco).
const CONNECTOR_TOOLS = process.env.MUXCODE_ECO_CONNECTOR_TOOLS ?? 'all';
if (CONNECTOR_TOOLS !== 'all' && CONNECTOR_TOOLS !== 'none') {
  process.stderr.write(JSON.stringify({ event: 'eco_mcp_refused', reason: 'bad-connector-tools-mode' }) + '\n');
  process.exit(2);
}
if (APPROVAL_MODE !== 'ask' && APPROVAL_MODE !== 'auto' && APPROVAL_MODE !== 'full' && APPROVAL_MODE !== 'readonly') {
  process.stderr.write(JSON.stringify({ event: 'eco_mcp_refused', reason: 'bad-approval-mode' }) + '\n');
  process.exit(2);
}

const PROJECT_ID = 'mcp-session-project';
const ctx: EcoMcpContext = {
  projectRoot: PROJECT_ROOT,
  projectId: PROJECT_ID,
  conversationId: CONVERSATION_ID,
  providerId: 'muse',
  generation: '0',
  approvalMode: APPROVAL_MODE as EcoMcpContext['approvalMode'],
};

const authority = new MuxBoostLocalActionAuthority(
  async (id: string) => {
    // Single-root confinement: the spawned root is the only authorized
    // project, so wrong-project calls are impossible by construction.
    if (id !== PROJECT_ID) throw new Error('ECO_PROJECT_DENIED');
    return PROJECT_ROOT;
  },
  [],
);
const opener = createVscodeOpener();
const executor = new TrustedEcoExecutor({
  resolveProject: async (id: string) => {
    if (id !== PROJECT_ID) throw new Error('ECO_PROJECT_DENIED');
    return PROJECT_ROOT;
  },
  actions: authority,
  vscode: opener,
});

const deps: EcoMcpDeps = {
  executor,
  authority,
  vscode: opener,
  onEvent: (event) => {
    process.stderr.write(JSON.stringify(event) + '\n');
  },
};

const server = new McpServer({ name: 'muxcode-eco', version: '1.0.0' });

// Session-open tool subset: the policy's allowlist only filters which of
// the canonical declarations register. Declarations themselves are reused
// untouched — retained tools are byte-identical to the full set.
const toolAllowlist = resolveEcoToolAllowlist(
  process.env.MUXCODE_ECO_TOOL_ALLOWLIST,
  ECO_MCP_TOOL_NAMES,
);

let registered = 0;
const registeredNames: string[] = [];
const registrations: {disable():void}[] = [];
lease.signal.addEventListener('abort',()=>{
  for(const tool of registrations)tool.disable();
  process.stderr.write(JSON.stringify({event:'eco_mcp_revoked'})+'\n');
},{once:true});
for (const tool of buildEcoMcpTools(deps, ctx)) {
  if (!(toolAllowlist.names as readonly string[]).includes(tool.name)) continue;
  try {
    registrations.push(server.tool(tool.name, tool.description, tool.schema, async (args, extra) => {
      if(lease.signal.aborted)return revoked();
      const signal = extra?.signal ? AbortSignal.any([extra.signal,lease.signal]) : lease.signal;
      return tool.handle(args as Record<string, unknown>, {
        signal,
        live: () => !lease.signal.aborted,
        hostSessionId: extra?.sessionId,
      });
    }));
    registered += 1;
    registeredNames.push(tool.name);
  } catch (err) {
    // Fail-closed per tool: a tool that cannot register is absent (OFF-like
    // for that op), never a broken handler. The server stays up for the rest.
    process.stderr.write(
      JSON.stringify({ event: 'eco_mcp_tool_skipped', tool: tool.name, code: err instanceof Error ? err.message : String(err) }) + '\n',
    );
  }
}
// Canonical provider-neutral connector tools (REAL_CONNECTOR_ONBOARDING):
// the SAME bounded Host surface other providers bind to, backed by a
// session PluginStore — memory vault (no OS tokens ever enter this child),
// real local detection, bounded HTTPS reads (unauthenticated public GitHub;
// authenticated connectors honestly report NOT_CONFIGURED). Mutating tools
// are absent here: this surface cannot reach the product approval lane, so
// they return a bounded refusal instead of parking an undecidable card.
// MUXCODE_ECO_CONNECTOR_TOOLS='none' keeps them off the manifest entirely —
// Personal MuxBot sessions broker connectors through per-bot grants instead.
if (CONNECTOR_TOOLS === 'all') {
  const connectorStore = new PluginStore(
    join(tmpdir(), `muxcode-mcp-plugins-${process.pid}`),
    createMemoryVault(),
    (event) => process.stderr.write(JSON.stringify(event) + '\n'),
  );
  for (const tool of buildConnectorTools({
    host: connectorStore,
    binding: {
      providerId: 'muse',
      conversationId: CONVERSATION_ID,
      generation: '0',
    },
    onEvent: (event) => process.stderr.write(JSON.stringify(event) + '\n'),
    mutations: false,
  })) {
    try {
      registrations.push(server.tool(tool.name, tool.description, tool.schema, async (args) => {
        if(lease.signal.aborted)return revoked();
        const result=await tool.handle(args as Record<string, unknown>);
        return lease.signal.aborted?revoked():result;
      }));
      registered += 1;
      registeredNames.push(tool.name);
    } catch (err) {
      process.stderr.write(
        JSON.stringify({ event: 'eco_mcp_tool_skipped', tool: tool.name, code: err instanceof Error ? err.message : String(err) }) + '\n',
      );
    }
  }
}

if (registered === 0) {
  process.stderr.write(JSON.stringify({ event: 'eco_mcp_refused', reason: 'no-tools-registered' }) + '\n');
  process.exit(2);
}

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(
  JSON.stringify({
    event: 'eco_mcp_ready',
    root: resolve(PROJECT_ROOT),
    // The actually-registered set — never a static constant: when an
    // allowlist narrows exposure this log must say so truthfully.
    tools: registeredNames,
    registered,
    toolAllowlist: {
      active: toolAllowlist.active,
      source: toolAllowlist.source,
      ...(toolAllowlist.ignored.length > 0 ? { ignored: toolAllowlist.ignored } : {}),
    },
    connectorTools: CONNECTOR_TOOLS,
    approvalMode: APPROVAL_MODE,
  }) + '\n',
);
