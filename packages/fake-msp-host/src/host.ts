// Deterministic fake MSP host: JSON-RPC 2.0 over NDJSON stdio, mirroring the
// real `muse serve` framing (one JSON object per line). Used for contract
// tests, UI development, and onboarding demos. NEVER shipped as a model
// backend: it returns canned data and labels itself `fake` everywhere.

import { createInterface } from 'node:readline';

export const FAKE_FINGERPRINT = 'sha256:fakehost0000000000000000000000000000000000000000000000000000';

interface RpcRequest {
  jsonrpc: string;
  id?: string | number;
  method?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params?: any;
}

function send(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function now(): string {
  return new Date().toISOString();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function sessionObject(id: string, workspace: string | null): Record<string, unknown> {
  return {
    activeTurnId: null,
    createdAt: now(),
    forkedFrom: null,
    modelId: 'fake-model-a',
    path: '',
    providerId: 'fake',
    sessionId: id,
    status: 'idle',
    turnCount: 0,
    updatedAt: now(),
    workspaceRoot: workspace,
  };
}

let counter = 0;

function handle(req: RpcRequest): void {
  const { id, method, params } = req;
  if (req.jsonrpc !== '2.0' || typeof method !== 'string' || id === undefined) return;
  const echoCommandId = params !== null && typeof params === 'object' && 'commandId' in params
    ? { commandId: (params as { commandId: unknown }).commandId }
    : {};
  const ok = (result: Record<string, unknown>): void =>
    send({ jsonrpc: '2.0', id, result: { ...result, ...echoCommandId } });
  const err = (code: number, message: string, kind: string): void =>
    send({ jsonrpc: '2.0', id, error: { code, message, data: { kind } } });

  switch (method) {
    case 'initialize':
      ok({
        experimentalApi: false,
        grantedCapabilities: ['session.start', 'session.resume', 'model.list'],
        museHome: '/tmp/fake-muse-home',
        platformFamily: 'unix',
        platformOs: 'linux',
        schema: { fingerprint: FAKE_FINGERPRINT, version: 1 },
        serverInfo: { name: 'fake-msp-host', version: '0.1.0' },
        sessionDurability: 'durable',
      });
      break;
    case 'session/start': {
      counter += 1;
      // The real SDK sends `workspaceRoot`; accept the legacy `workspace`
      // alias only so older harnesses keep working.
      const ws = typeof params?.workspaceRoot === 'string'
        ? params.workspaceRoot
        : typeof params?.workspace === 'string' ? params.workspace : null;
      ok({ session: sessionObject(`fake-session-${counter}`, ws), viewCursor: 'cursor-0' });
      break;
    }
    case 'session/resume': {
      const sid = typeof params?.sessionId === 'string' ? params.sessionId : 'fake-session-0';
      const ws = typeof params?.workspace === 'string' ? params.workspace : null;
      ok({
        history: { items: [], cursor: 'cursor-0' },
        pendingRequests: [],
        session: sessionObject(sid, ws),
        viewCursor: 'cursor-0',
      });
      break;
    }
    case 'model/list':
      // Wire-faithful ModelCatalogEntry field names (modelId/displayLabel):
      // row-shape drift here would let the app's mapper rot unnoticed.
      ok({
        models: [
          {
            modelId: 'fake-model-a', displayLabel: 'Fake Model A',
            isActive: true, isDefault: true,
            contextLimit: null, cost: null, description: null,
            outputLimit: null, profileId: null, providerId: 'fake',
            releaseDate: null,
          },
          {
            modelId: 'fake-model-b', displayLabel: 'Fake Model B',
            isActive: false, isDefault: false,
            contextLimit: null, cost: null, description: null,
            outputLimit: null, profileId: null, providerId: 'fake',
            releaseDate: null,
          },
        ],
        profileId: null,
        providerId: 'fake',
        source: 'test',
      });
      break;
    case 'session/setModel': {
      // Canned admission ack (labeled fake everywhere): proves the
      // command lane + commandId echo without a model backend.
      const model = isRecord(params?.model) ? params.model : {};
      if (typeof model.modelId !== 'string' || model.modelId.length === 0) {
        err(-32602, 'invalid params: model.modelId', 'invalidParams');
        break;
      }
      ok({ status: 'accepted' });
      break;
    }
    case 'session/setApprovalMode': {
      const mode = params?.mode;
      if (mode !== 'allowAll' && mode !== 'promptUnmatched' && mode !== 'onRequest' && mode !== 'denyUnmatched') {
        err(-32602, 'invalid params: unknown approval mode', 'invalidParams');
        break;
      }
      ok({ applyOutcome: 'completed', effectiveMode: { mode, source: 'replay', lastCommandId: null } });
      break;
    }
    default:
      err(-32601, `method not found: ${method}`, 'methodNotFound');
  }
}

export function run(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    try {
      handle(JSON.parse(line) as RpcRequest);
    } catch {
      // Malformed frame: real hosts emit a protocol error; the fake stays
      // alive and ignores it (covered by malformed-frame tests at the client).
    }
  });
}
