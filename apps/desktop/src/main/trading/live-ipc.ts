import type { IpcMain } from 'electron';
import { z } from 'zod';
import { LiveFault, type LiveTradingService } from './live.js';
import { AccountFault } from './account-connections.js';
import type { LiveAccountSummary, LiveGateStatus, LiveOrderIntent, LiveOrderPreview, LiveOrderRecord } from '../../trading/live.js';

// Live-trading IPC — the ONLY order-capable surface in the app.
// Every channel is an explicit owner click in Trading Connections; there is
// no MuxBot tool, scheduler, job-runner or agent path to any of them (the
// tool gateway never receives this bridge — verified by negative tests).
// Errors collapse to safe codes; secrets never travel these channels.

const safeCode = (e: unknown): string => {
  if (e instanceof LiveFault || e instanceof AccountFault) return e.code;
  if (e instanceof z.ZodError) return 'LIVE_INPUT_INVALID';
  if (e instanceof Error && /^[A-Z0-9_:,-]+$/.test(e.message)) return e.message;
  return 'LIVE_REQUEST_REJECTED';
};

const venue = z.enum(['binance', 'oanda']);
const intentSchema = z.object({
  venue,
  symbol: z.string().regex(/^[A-Z0-9]{5,20}$/),
  side: z.enum(['BUY', 'SELL']),
  type: z.literal('LIMIT'),
  quantity: z.string().regex(/^\d+(\.\d+)?$/).max(24),
  price: z.string().regex(/^\d+(\.\d+)?$/).max(24),
}).strict();

export function registerTradingLive(ipc: IpcMain, live: LiveTradingService): void {
  const handle = (name: string, f: (input: unknown) => unknown) =>
    ipc.handle(`tradingLive:${name}`, async (_event, input) => {
      try { return await f(input); }
      catch (e) { throw new LiveFault(safeCode(e)); }
    });

  handle('status', async (): Promise<LiveGateStatus> => live.status());

  handle('accept', async (input): Promise<LiveGateStatus> => {
    z.undefined().or(z.object({}).strict()).parse(input);
    return live.accept();
  });

  handle('arm', async (input): Promise<LiveGateStatus> => {
    z.undefined().or(z.object({}).strict()).parse(input);
    return live.arm();
  });

  handle('disarm', async (): Promise<LiveGateStatus> => live.disarm());

  handle('killSwitch', async (input): Promise<LiveGateStatus> => {
    const v = z.object({ engaged: z.boolean() }).strict().parse(input);
    return live.killSwitch(v.engaged);
  });

  handle('account', async (input): Promise<LiveAccountSummary> => {
    const v = z.object({ venue }).strict().parse(input);
    return live.account(v.venue);
  });

  handle('preview', async (input): Promise<LiveOrderPreview> => {
    const v = z.object({ intent: intentSchema }).strict().parse(input);
    return live.preview(v.intent as LiveOrderIntent);
  });

  /** The only submission channel — gate + fresh-preview checks live inside
   * the service; this handler adds no authority of its own. */
  handle('confirm', async (input): Promise<LiveOrderRecord> => {
    const v = z.object({ previewId: z.string().uuid() }).strict().parse(input);
    return live.confirm(v.previewId);
  });

  handle('orders', async (input): Promise<LiveOrderRecord[]> => {
    const v = z.object({ venue }).strict().parse(input);
    return live.orders(v.venue);
  });

  handle('cancel', async (input): Promise<LiveOrderRecord> => {
    const v = z.object({ venue, clientOrderId: z.string().regex(/^MUXL[0-9a-f]{8,32}$/) }).strict().parse(input);
    return live.cancel(v.venue, v.clientOrderId);
  });
}
