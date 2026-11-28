import type { IpcMain } from 'electron';
import { z } from 'zod';
import { TradingVenueRegistry, type TradingConnectionAdapter } from './venue.js';
import { DEFAULT_TRADING_VENUE_ID } from '../../trading/venues.js';
import type { TradingService } from './service.js';
import { assertTradingAutomationReady } from './authority.js';
import {createPublicMarketFeed} from './market-feed.js';
import type {TradingReportSnapshot} from './report.js';
const id = z.string().min(1).max(128);
const proposal = z.object({ projectId: id, proposalId: id }).strict();
export function registerTrading(ipc: IpcMain, service: TradingService, connections: TradingVenueRegistry | TradingConnectionAdapter, reports?: (projectId:string,jobId?:string) => Promise<TradingReportSnapshot>) {
  // Separate fixed channel set. There is deliberately no provider/model tool
  // for credentials, approve, placeOrder, arbitrary URL, or arbitrary HTTP.
  const handle = (name: string, f: (input: unknown) => unknown) => ipc.handle(`trading:${name}`, async (_event, input) => {
    try { return await f(input); } catch (e) {
      // Validation diagnostics can include user input. Never serialize them.
      throw Error(e instanceof Error && /^[A-Z0-9_-]+$/.test(e.message) ? e.message : 'TRADING_REQUEST_REJECTED');
    }
  });
  const selection = z.object({ venueId: id }).strict().optional();
  const feed=createPublicMarketFeed();
  // registerTrading receives the application's sender/frame-validated IPC wrapper.
  // These reads have no connection, service.state, preflight or execution path.
  handle('marketCandles', input => feed.read(z.object({symbol:z.enum(['BTCUSDT','ETHUSDT','BNBUSDT']),interval:z.enum(['1m','5m','1h','1d'])}).strict().parse(input)));
  handle('report', input => { const v=z.object({projectId:id,jobId:id.optional()}).strict().parse(input); if(!reports)throw Error('REPORT_UNAVAILABLE');return reports(v.projectId,v.jobId); });
  const connection = (venueId = DEFAULT_TRADING_VENUE_ID) => {
    if (connections instanceof TradingVenueRegistry) return connections.connection(venueId);
    if (venueId !== DEFAULT_TRADING_VENUE_ID) throw Error('TRADING_VENUE_NOT_INTEGRATED');
    return connections; // Previous registerTrading signature remains valid.
  };
  handle('connection', input => connection(selection.parse(input)?.venueId).probe());
  handle('connect', input => { const v = z.object({ apiKey: z.string().max(256), secret: z.string().max(256), venueId: id.optional() }).strict().parse(input); const adapter = connection(v.venueId); return service.connectionChange(() => adapter.connect({ apiKey: v.apiKey, secret: v.secret })); });
  handle('disconnect', input => { const adapter = connection(selection.parse(input)?.venueId); return service.connectionChange(() => adapter.disconnect()); });
  handle('state', async input => {
    const projectId = id.parse(input);
    await service.preflight(projectId);
    return service.state(projectId);
  });
  handle('setPolicy', input => { const v = z.object({ projectId: id, policy: z.unknown() }).strict().parse(input); return service.setPolicy(v.projectId, v.policy); });
  // Readiness that cannot be reported is unreadiness — the interlock stays
  // closed rather than letting a broken service object lift it.
  const ready = (): boolean => { try { return service.automationReady() === true; } catch { return false; } };
  // Dispatch lanes: the readiness gate runs FIRST (fail-closed before any
  // arg validation or service contact), then args are validated against the
  // service's own contract and the method is invoked EXACTLY ONCE. The real
  // result/error is returned — never swallowed, never duplicated.
  const startInput = z.object({ projectId: id, symbol: z.string().regex(/^[A-Z0-9._/-]{1,32}$/), environment: z.enum(['PAPER', 'SPOT_TESTNET']), objective: z.string().trim().min(1).max(2000), venueId: id.optional(), venueConnectionId: id.nullable().optional() }).strict();
  const prepareInput = z.object({ projectId: id, jobId: id }).strict();
  handle('start', input => { assertTradingAutomationReady(ready()); return service.start(startInput.parse(input)); });
  handle('prepare', input => { assertTradingAutomationReady(ready()); const v = prepareInput.parse(input); return service.prepare(v.projectId, v.jobId); });
  handle('approve', input => { const v = proposal.extend({ hash: z.string().regex(/^[a-f0-9]{64}$/), choice: z.enum(['approve', 'reject']) }).parse(input); if (v.choice === 'approve') assertTradingAutomationReady(ready()); return service.approve(v.projectId, v.proposalId, v.hash, v.choice); });
  handle('setPaperFee', input => { const v = z.object({ projectId: id, feeBps: z.number().int().min(0).max(100) }).strict().parse(input); return service.setPaperFee(v.projectId, v.feeBps); });
  handle('reconcile', input => { const v = proposal.parse(input); return service.reconcile(v.projectId, v.proposalId); });
  handle('cancel', input => { const v = proposal.parse(input); return service.reconcile(v.projectId, v.proposalId, true); });
}
