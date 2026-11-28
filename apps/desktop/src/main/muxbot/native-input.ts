import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MUXBOT_LIMITS } from '../../muxbot/contracts.js';

// Match the complete selector. Token extraction alone must never discard
// punctuation and silently select a different operand (or the whole input).
const JSON_SELECT_PATTERN = /^(?![\s\S]*(?:__proto__|constructor|prototype))\s*(?:(?:[A-Za-z_$][\w$]*|\[\d+\])(?:\.[A-Za-z_$][\w$]*|\[\d+\])*)?\s*$/;

/** One source for the advertised operand contract and runtime validation.
 * Policy/DNS/transport failures are deliberately outside input recovery. */
export const NATIVE_INPUT_SCHEMAS = {
  'public-http-read': z.object({
    url: z.string().min(1).max(2048).url().regex(/^[hH][tT][tT][pP][sS]?:\/\/[^\s/@?#]+(?:[/?#]|$)/).describe('One absolute HTTP/HTTPS URL; no credentials. Batch requests are unsupported.'),
    method: z.enum(['GET', 'HEAD', 'get', 'head']).optional(),
  }).strict(),
  'json-parse': z.object({ text: z.string().min(1).max(MUXBOT_LIMITS.nativeJsonTextBytes), select: z.string().max(512).regex(JSON_SELECT_PATTERN).optional() }).strict(),
  'deterministic-math': z.object({
    op: z.enum(['sum', 'mean', 'min', 'max', 'range', 'stdev', 'pct_change', 'sma', 'median', 'count']),
    values: z.array(z.number().finite()).min(1).max(MUXBOT_LIMITS.nativeMathMaxValues),
    window: z.number().int().min(1).optional(),
  }).strict(),
} as const;
export type NativeInputId = keyof typeof NATIVE_INPUT_SCHEMAS;
export const CAPABILITY_INPUT_MAX_ATTEMPTS = 2;
export function nativeInputContract(id: string): { inputSchema: unknown; constraints: Record<string, unknown> } | undefined {
  if (!Object.hasOwn(NATIVE_INPUT_SCHEMAS, id)) return undefined;
  return { inputSchema: z.toJSONSchema(NATIVE_INPUT_SCHEMAS[id as NativeInputId]), constraints: id === 'public-http-read'
    ? { urlField: 'url', batch: false, credentials: false, methods: ['GET', 'HEAD'], defaultMethod: 'GET',
        hostPolicy: 'workspace allowHosts intersect assistance scope at every hop; public addresses only; DNS pinned',
        redirects: MUXBOT_LIMITS.publicHttpRedirects, absoluteDeadlineMs: MUXBOT_LIMITS.publicHttpTimeoutMs,
        responseByteLimit: MUXBOT_LIMITS.publicHttpBody, headers: 'fixed host headers; no caller credentials, cookies or headers' }
    : id === 'deterministic-math' ? { window: 'sma requires an integer from 1 through values.length', pct_change: 'requires at least two values and a nonzero first value', result: 'non-finite results fail explicitly' } : { select: 'complete safe dot-path such as a.b[0].c or [0].a; own JSON properties only; no prototype keys' } };
}

/** Stable codes, no user-provided text in errors. No coercion or URL repair. */
export function nativeInputError(id: string, args: Record<string, unknown>): string | null {
  if (!Object.hasOwn(NATIVE_INPUT_SCHEMAS, id)) return null;
  if (id === 'public-http-read') {
    if (typeof args.url !== 'string' || args.url.length === 0 || args.url.length > 2048) return 'invalid-url';
    let url: URL;
    try { url = new URL(args.url); } catch { return 'invalid-url'; }
    if (!['http:', 'https:'].includes(url.protocol)) return 'unsupported-scheme';
    if (!/^https?:\/\//i.test(args.url) || url.username || url.password) return 'invalid-url';
    if (args.method !== undefined && !['GET', 'HEAD', 'get', 'head'].includes(args.method as string)) return 'unsupported-method';
  } else if (id === 'deterministic-math') {
    if (!NATIVE_INPUT_SCHEMAS[id].shape.op.safeParse(args.op).success) return 'unsupported-op';
    if (Array.isArray(args.values) && args.values.length > MUXBOT_LIMITS.nativeMathMaxValues) return `too-many-values: ${args.values.length} > ${MUXBOT_LIMITS.nativeMathMaxValues}`;
    if (!NATIVE_INPUT_SCHEMAS[id].shape.values.safeParse(args.values).success) return 'invalid-values';
    if (args.op === 'sma' && (typeof args.window !== 'number' || !Number.isInteger(args.window) || args.window < 1 || args.window > (args.values as number[]).length)) return 'invalid-window';
    if (args.op === 'pct_change' && ((args.values as number[]).length < 2 || (args.values as number[])[0] === 0)) return 'invalid-percent-change';
  } else {
    if (typeof args.text !== 'string' || args.text === '') return 'empty-input';
    if (args.text.length > MUXBOT_LIMITS.nativeJsonTextBytes) return 'input-too-large';
    if (!NATIVE_INPUT_SCHEMAS['json-parse'].shape.select.safeParse(args.select).success) return 'invalid-select';
  }
  return NATIVE_INPUT_SCHEMAS[id as NativeInputId].safeParse(args).success ? null : 'unsupported-input-option';
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Safe field-level representation: never retain URL queries, credentials,
 * raw paths, arbitrary string operands, unknown key names or nested values. */
export function nativeArgumentProvenance(id: string, raw: unknown): Record<string, unknown> {
  const args = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const schema = Object.hasOwn(NATIVE_INPUT_SCHEMAS, id) ? NATIVE_INPUT_SCHEMAS[id as NativeInputId] : null;
  const known = new Set(schema ? Object.keys(schema.shape) : []);
  const keys = Object.keys(args);
  const fields = keys.slice(0, 48).map(key => ({ key: known.has(key) || key === 'requests' ? key : `sha256:${sha(key)}`,
    type: Array.isArray(args[key]) ? 'array' : args[key] === null ? 'null' : typeof args[key],
    ...(typeof args[key] === 'string' ? { length: (args[key] as string).length } : Array.isArray(args[key]) ? { count: (args[key] as unknown[]).length } : {}) }));
  const canonical: Record<string, unknown> = {};
  if (id === 'public-http-read') {
    canonical.urlPresent = Object.hasOwn(args, 'url');
    if (typeof args.url === 'string') {
      try { const u = new URL(args.url); canonical.scheme = u.protocol; canonical.host = u.hostname.toLowerCase(); canonical.pathHash = sha(u.pathname); }
      catch { canonical.parseable = false; }
    }
    canonical.method = args.method === undefined ? 'GET' : ['GET', 'HEAD', 'get', 'head'].includes(args.method as string) ? (args.method as string).toUpperCase() : 'invalid';
  } else if (id === 'deterministic-math') {
    canonical.op = NATIVE_INPUT_SCHEMAS['deterministic-math'].shape.op.safeParse(args.op).success ? args.op : 'invalid';
    canonical.operandCount = Array.isArray(args.values) ? args.values.length : null;
    if (NATIVE_INPUT_SCHEMAS['deterministic-math'].shape.values.safeParse(args.values).success) canonical.operandsHash = sha(JSON.stringify(args.values));
    canonical.window = typeof args.window === 'number' && Number.isFinite(args.window) ? args.window : null;
  } else if (id === 'json-parse') canonical.textLength = typeof args.text === 'string' ? args.text.length : null;
  const error = nativeInputError(id, args);
  return { capabilityId: id, tool: 'mux_request_capability', argumentKeys: fields.map(f => f.key), fields, keyCount: keys.length,
    inputType: raw === null ? 'null' : Array.isArray(raw) ? 'array' : typeof raw, canonical, validation: { ok: error === null, code: error } };
}

export const CAPABILITY_LIST_DESCRIPTION = 'Discover the capabilities authorized for this invocation by calling mux_list_capabilities with {}. Read result.capabilities[]: each entry has an exact capabilityId and lane; Mux-native entries also include inputSchema and constraints. This is a discovery tool, not a capabilityId to send to mux_request_capability.';
export const CAPABILITY_REQUEST_DESCRIPTION = 'Request an authorized capability using an exact capabilityId from result.capabilities[] returned by calling mux_list_capabilities with {}, or from the scoped Authorized capability snapshot in your prompt. Tool names are not capability IDs; never rename, normalize punctuation, or guess an ID. args must match that entry\'s inputSchema and constraints. public-http-read takes args:{url:string,method?:GET|HEAD}, ONE absolute HTTP/HTTPS URL (no requests array). A CapabilityInputError permits one same-owner correction using recoveryObligationId; never repair a URL by guessing. Terminal/shell and side-effect capabilities remain forbidden.';
export const CAPABILITY_REQUEST_FIELDS = {
  capabilityId: z.string().min(1).describe('The exact capabilityId of an authorized registry entry returned by mux_list_capabilities or the scoped prompt snapshot. Tool names, including mux_list_capabilities and mux_request_capability, are not capability IDs. Preserve punctuation; do not invent aliases.'), purpose: z.string().optional(),
  args: z.record(z.string(), z.unknown()).optional().describe('Operands matching that entry\'s inputSchema and constraints in result.capabilities[] or the scoped prompt snapshot. public-http-read: {url: absolute HTTP/HTTPS string, method?: GET|HEAD}; no batch. Omit args for an assistance request that only needs purpose.'),
  preferredOfficeId: z.string().optional(),
  recoveryObligationId: z.string().optional().describe('The exact obligationId from CapabilityInputError when correcting the same request; total attempts are bounded to two.'),
};

/** Both provider surfaces and host admission use this exact closed envelope.
 * Operand validation stays in request(), preserving same-owner recovery. */
export const CAPABILITY_TOOL_INPUT_SCHEMAS = {
  mux_list_capabilities: z.object({}).strict(),
  mux_request_capability: z.object(CAPABILITY_REQUEST_FIELDS).strict(),
} as const;
