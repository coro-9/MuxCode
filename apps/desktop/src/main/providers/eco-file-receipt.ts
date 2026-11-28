/** The existing Eco MCP mutation result (eco-mcp-tools.ts), not model prose.
 * This nominates one path only. MAIN still verifies scope, change and exact bytes.
 */
export function ecoFileReceipt(tool: unknown, output: unknown): {path:string;sha256:string} | null {
  if (typeof tool !== 'string' || typeof output !== 'string' || output.length > 1024) return null;
  const name = tool.startsWith('mcp__muxcode-eco__') ? tool.slice('mcp__muxcode-eco__'.length) : tool;
  const operation = name === 'eco_write_file' ? 'WRITE' : name === 'eco_patch_file' ? 'PATCH' : null;
  if (!operation) return null;
  const match = /^ECO_(WRITE|PATCH)_OK path=([^\r\n]{1,512}) added=(?:0|[1-9]\d{0,8}) removed=(?:0|[1-9]\d{0,8}) newHash=([a-f0-9]{64})$/.exec(output);
  return match && match[1] === operation ? {path:match[2]!,sha256:match[3]!} : null;
}
