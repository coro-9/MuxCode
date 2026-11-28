// MuxCode Trading MCP server (session-scoped, stdio) — role-isolated lane.
//
// Spawned per trading seat invocation with a whitelist env (NO inherited
// secrets — the spawn config passes only the four variables below):
//   MUXCODE_TRADING_POLICY_FILE   = JSON policy written by the host surface
//     compiler (version/policyHash/invocationId/allowedToolIds). Required,
//     schema-checked; a missing or malformed file refuses startup.
//   MUXCODE_TRADING_SESSION_TOKEN = loopback bearer for this invocation's
//     surface only. Required, never logged, never in a tool schema.
//   MUXCODE_TRADING_GATEWAY_URL   = 127.0.0.1 loopback endpoint of the host
//     TradingToolGateway. Required. Every tools/call is a POST /tools/call
//     with Authorization: Bearer <token> — the gateway owns authority.
//
// tools/list answers EXACTLY the policy file's allowedToolIds (canonical
// declarations from tool-specs.ts — subset registration, never rewritten).
// This child holds no trading data, no credentials, no filesystem or
// network access beyond that loopback POST; dies with the session host.

import { readFileSync } from 'node:fs';
import { CAPABILITY_LIST_DESCRIPTION, CAPABILITY_REQUEST_DESCRIPTION, CAPABILITY_TOOL_INPUT_SCHEMAS } from '../muxbot/native-input.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TRADING_TOOL_SPEC_BY_NAME, isTradingToolId, tradingToolInputSchema } from './tool-specs.js';

const refused = (reason: string): never => {
  process.stderr.write(JSON.stringify({ event: 'trading_mcp_refused', reason }) + '\n');
  process.exit(2);
};

const POLICY_FILE = process.env.MUXCODE_TRADING_POLICY_FILE ?? '';
const TOKEN = process.env.MUXCODE_TRADING_SESSION_TOKEN ?? '';
const GATEWAY_URL = process.env.MUXCODE_TRADING_GATEWAY_URL ?? '';
if (POLICY_FILE === '') refused('no-policy-file');
if (TOKEN === '' || !/^trs_[a-z0-9]+$/.test(TOKEN)) refused('no-session-token');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(GATEWAY_URL)) refused('bad-gateway-url');

interface TradingPolicyFile {
  version: number; policyHash: string; invocationId: string; jobId: string;
  allowedToolIds: string[];
  /** Capability & Assistance layer: the generic mux_* primitives the host
   * advertised for this invocation (proxied through the same loopback). */
  muxToolIds?: string[];
}
let policy: TradingPolicyFile;
try {
  const raw: unknown = JSON.parse(readFileSync(POLICY_FILE, 'utf8'));
  const p = raw as TradingPolicyFile;
  if (p.version !== 1 || typeof p.policyHash !== 'string' || typeof p.invocationId !== 'string'
    || !Array.isArray(p.allowedToolIds)
    || p.allowedToolIds.some((t) => !isTradingToolId(t))
    || (p.muxToolIds !== undefined && (!Array.isArray(p.muxToolIds) || p.muxToolIds.some(t => !Object.hasOwn(CAPABILITY_TOOL_INPUT_SCHEMAS, t))))
    || (p.allowedToolIds.length === 0 && (p.muxToolIds?.length ?? 0) === 0)) refused('bad-policy-file');
  policy = p;
} catch {
  refused('policy-file-unreadable');
}

const server = new McpServer({ name: 'muxcode-trading', version: '1.0.0' });
let registered = 0;
const names: string[] = [];
const callGateway = async (toolName: string, args: unknown) => {
  try {
    const res = await fetch(`${GATEWAY_URL}/tools/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ tool: toolName, arguments: args ?? {} }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { content?: { text?: string }[]; isError?: boolean };
    const text = (body.content ?? []).map((c) => String(c.text ?? '')).join('\n').slice(0, 60_000);
    return { content: [{ type: 'text' as const, text }], ...(body.isError === true || !res.ok ? { isError: true as const } : {}) };
  } catch (e) {
    return { content: [{ type: 'text' as const, text: `TRADING_GATEWAY_UNREACHABLE ${e instanceof Error ? e.message.slice(0, 120) : ''}` }], isError: true as const };
  }
};

for (const name of policy!.allowedToolIds) {
  const spec = TRADING_TOOL_SPEC_BY_NAME.get(name as never);
  if (spec === undefined) continue; // fail-closed per tool
  try {
    server.registerTool(spec.name, { description: spec.description, inputSchema: tradingToolInputSchema(spec) }, async (args) => callGateway(spec.name, args));
    registered += 1;
    names.push(spec.name);
  } catch (e) {
    process.stderr.write(JSON.stringify({ event: 'trading_mcp_tool_skipped', tool: spec.name, code: e instanceof Error ? e.message : String(e) }) + '\n');
  }
}
// Capability & Assistance layer: the generic mux_* primitives ride the same
// loopback — the gateway resolves them under this surface's own scope.
for (const name of policy!.muxToolIds ?? []) {
  if (!Object.hasOwn(CAPABILITY_TOOL_INPUT_SCHEMAS, name)) continue;
  try {
    server.registerTool(name, { description: name === 'mux_list_capabilities'
      ? CAPABILITY_LIST_DESCRIPTION
      : CAPABILITY_REQUEST_DESCRIPTION,
      inputSchema: CAPABILITY_TOOL_INPUT_SCHEMAS[name as keyof typeof CAPABILITY_TOOL_INPUT_SCHEMAS] },
      async (args: Record<string, unknown>) => callGateway(name, args));
    registered += 1;
    names.push(name);
  } catch (e) {
    process.stderr.write(JSON.stringify({ event: 'trading_mcp_tool_skipped', tool: name, code: e instanceof Error ? e.message : String(e) }) + '\n');
  }
}
if (registered === 0) refused('no-tools-registered');

const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(
  JSON.stringify({
    event: 'trading_mcp_ready',
    policyHash: policy!.policyHash,
    invocationId: policy!.invocationId,
    tools: names,
    registered,
  }) + '\n',
);
