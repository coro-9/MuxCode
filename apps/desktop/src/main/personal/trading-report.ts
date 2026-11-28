import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PersonalBot } from '../../personal/contracts.js';
import type { MuxBotData } from '../muxbot/store.js';
import type { TradingData } from '../trading/service.js';
import { projectTradingReport, type TradingReportSnapshot } from '../trading/report.js';

export const TRADING_REPORT_TOOL = 'trading_report_read';
export class TradingReportError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'TradingReportError'; }
}
export interface TradingReportReader {
  dispatch(tool: string, args: unknown, bot: Pick<PersonalBot, 'workspace'>): Promise<TradingReportSnapshot>;
}

/** Chat routing is deterministic, never a provider-authorized action route.
 * All Trading mentions use this bounded lane, including attempted actions. */
export function isTradingReportRequest(text: string, followsReport = false): boolean {
  const lower = text.trim().toLowerCase();
  if (lower.length > 300 || /[\r\n`]/.test(lower)) return false;
  return /^(?:please\s+)?(?:show|read|get|summarize)\s+(?:me\s+)?(?:the\s+)?(?:latest\s+)?trading\s+report[.!?]*$/u.test(lower)
    || /^(?:اعرض|اقرأ|هات|لخص|عطني|أعطني)\s+(?:لي\s+)?تقرير(?:\s+عن)?(?:\s+آخر)?(?:\s+عملية)?\s+(?:التداول|تداول)[.!؟]*$/u.test(lower)
    || followsReport && /^(?:why(?: did (?:you|it) wait)?|why no_trade|status|report|ليش(?: انتظرت)?|لماذا|التقرير|الحالة)[?؟.!]*$/u.test(lower);
}

/** Only host-selected profile files can be read. No caller-supplied IDs or
 * paths; no JsonStore.load (which may sweep, quarantine or migrate files). */
export function createTradingReportReader(deps: {
  readonly profileRoot: string;
  readonly now?: () => number;
  readonly readText?: (path: string) => Promise<string>;
}): TradingReportReader {
  const read = deps.readText ?? (path => readFile(path, 'utf8'));
  async function text(path: string): Promise<string> {
    const raw = await read(path);
    if (Buffer.byteLength(raw, 'utf8') > 64 * 1024 * 1024) throw new TradingReportError('TRADING_REPORT_SNAPSHOT_TOO_LARGE');
    return raw;
  }
  return { async dispatch(tool, args, bot) {
    if (tool !== TRADING_REPORT_TOOL) throw new TradingReportError('TRADING_REPORT_ACTION_DENIED');
    if (args === null || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'recentRuns')) throw new TradingReportError('TRADING_REPORT_ARGUMENT_DENIED');
    const count = (args as { recentRuns?: unknown }).recentRuns ?? 3;
    if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > 3) throw new TradingReportError('TRADING_REPORT_ARGUMENT_DENIED');
    if (!bot.workspace) throw new TradingReportError('TRADING_REPORT_PROJECT_DENIED');
    const paths = ['muxbot.json', 'trading-studio.json', 'projects.json'].map(name => join(deps.profileRoot, name));
    let mux: MuxBotData | undefined, trading: TradingData | undefined;
    let registry: { projects: { id: string; archivedAt: string | null }[] } | undefined;
    try {
      // Two stable committed generations, no hidden retry of provider work.
      for (let attempt = 0; attempt < 2; attempt++) {
        const before = await Promise.all(paths.map(text));
        const after = await Promise.all(paths.map(text));
        if (before.some((value, i) => value !== after[i])) continue;
        const envelope = JSON.parse(after[0]!) as { version: unknown; data: MuxBotData };
        trading = JSON.parse(after[1]!) as TradingData;
        const registryEnvelope = JSON.parse(after[2]!) as { version: unknown; registry: typeof registry };
        registry = registryEnvelope.version === 1 ? registryEnvelope.registry : undefined;
        mux = envelope.version === 1 ? envelope.data : undefined;
        break;
      }
    } catch (error) {
      if (error instanceof TradingReportError) throw error;
      throw new TradingReportError('TRADING_REPORT_SNAPSHOT_UNAVAILABLE');
    }
    if (!mux || !trading) throw new TradingReportError('TRADING_REPORT_SNAPSHOT_CHANGING');
    if (!Array.isArray(mux.projects) || !Array.isArray(mux.jobs) || !Array.isArray(mux.invocations) || trading.version !== 1 || !Array.isArray(trading.sessions) || !Array.isArray(trading.attempts) || !Array.isArray(registry?.projects)) throw new TradingReportError('TRADING_REPORT_SNAPSHOT_INVALID');
    const project = mux.projects.find(p => p.id === mux!.selectedProjectId && p.templateId === 'trading');
    if (!project) throw new TradingReportError('TRADING_REPORT_SELECT_PROJECT');
    const workspace = project.workspaceRef?.projectId;
    if (!workspace || bot.workspace && bot.workspace.projectId !== workspace || !registry!.projects.some(p => p.id === workspace && p.archivedAt === null)) throw new TradingReportError('TRADING_REPORT_PROJECT_DENIED');
    return projectTradingReport(trading, mux, project.id, new Date(deps.now?.() ?? Date.now()).toISOString(), count as number);
  } };
}

export function tradingReportErrorText(code: string, userText: string): string {
  const arabic = /[\u0600-\u06ff]/u.test(userText);
  if (code === 'TRADING_REPORT_SELECT_PROJECT') return arabic ? 'اختر مشروع التداول المطلوب في Trading Studio ثم اطلب التقرير. التقارير للقراءة فقط.' : 'Select the Trading Studio project you want, then ask for its report. Reports are read-only.';
  if (code === 'TRADING_REPORT_PROJECT_DENIED') return arabic ? 'مشروع التداول المحدد غير متاح ضمن صلاحيات مساحة هذا المساعد. لم يتم تنفيذ أي إجراء تداول.' : 'The selected Trading project is outside this assistant’s authorized workspace. No Trading action was performed.';
  return arabic ? `تقرير التداول غير متاح الآن (${code}). لم يتم تنفيذ أي إجراء تداول. المتابعة المستمرة غير مفعّلة.` : `Trading report unavailable (${code}). No Trading action was performed. Ongoing monitoring is not active.`;
}

/** Deterministic response for engines without a proven zero-native-tool
 * surface. This is an explicit host report, never attributed to a model. */
export function renderTradingReport(report: TradingReportSnapshot, userText: string): string {
  const ar = /[\u0600-\u06ff]/u.test(userText);
  const lines = [ar ? `تقرير التداول · للقراءة فقط · ${report.project.name}` : `Trading report · read-only · ${report.project.name}`,
    ar ? `البيانات المحفوظة حتى: ${report.asOf}` : `Committed facts as of: ${report.asOf}`];
  if (report.runs.length === 0) lines.push(ar ? 'لا توجد عمليات تداول محفوظة في المشروع المحدد.' : 'No recorded Trading runs in the selected project.');
  for (const [index, run] of report.runs.entries()) {
    lines.push('', `${index === 0 ? ar ? 'آخر عملية' : 'Latest run' : ar ? 'عملية سابقة' : 'Earlier run'}: ${run.jobId} · ${run.environment} · ${run.symbol} · ${run.venueId ?? '—'}`);
    lines.push(ar ? `حالة التحليل: ${run.coreState}. حالة الإنهاء التقني: ${run.finalization.status}.` : `Analysis: ${run.coreState}. Technical finalization: ${run.finalization.status}.`);
    lines.push(run.decision.authoritative
      ? ar ? `القرار المعتمد: ${run.decision.value} (مرجع: ${run.decision.invocationId}).` : `Authoritative decision: ${run.decision.value} (ref: ${run.decision.invocationId}).`
      : ar ? `لا يوجد قرار معتمد موثّق في هذا التقرير. حالة الجلسة المسجلة: ${run.sessionVerdict}؛ لا تثبت وحدها قراراً تحليلياً.` : `No proven authoritative decision in this report. Recorded session label: ${run.sessionVerdict}; this alone does not prove an analytical decision.`);
    lines.push(ar ? `مراجعة المخاطر: ${run.risk.outcome} · التحقق: ${run.risk.validation}${run.risk.invocationId ? ` (مرجع: ${run.risk.invocationId})` : ''}.` : `Risk review: ${run.risk.outcome} · validation: ${run.risk.validation}${run.risk.invocationId ? ` (ref: ${run.risk.invocationId})` : ''}.`);
    if (run.finalization.error) lines.push(ar ? `تعذر الإنهاء التقني: ${run.finalization.error.code} (${run.finalization.error.stage}). هذا ليس قرار انتظار أو عدم تداول.` : `Technical failure: ${run.finalization.error.code} (${run.finalization.error.stage}). This is separate from a WAIT or NO_TRADE decision.`);
    if (run.sessionReason) lines.push(ar ? `السبب المسجل: ${run.sessionReason}` : `Recorded reason: ${run.sessionReason}`);
    lines.push(run.journal.state === 'completed'
      ? ar ? `تقرير المدير موثّق (مرجع: ${run.journal.invocationId}).` : `Manager journal verified (ref: ${run.journal.invocationId}).`
      : ar ? 'تقرير المدير غير متاح أو لم يكتمل التحقق منه.' : 'Manager journal unavailable or not yet validated.');
    if (run.journal.report) lines.push('', ar ? 'مقتطف من تقرير المدير (محتوى منقول للقراءة):' : 'Manager journal excerpt (quoted content):', ...run.journal.report.split('\n').map(line => `> ${line}`), ...(run.journal.truncated ? [ar ? 'المقتطف محدود؛ افتح تقرير التداول لقراءة الباقي.' : 'Excerpt bounded; open the Trading report for the rest.'] : []));
    lines.push(ar ? `المصادر المرصودة: ${run.sources.observedCount}. المصادر المستشهد بها: ${run.sources.citedCount}.` : `Observed sources: ${run.sources.observedCount}. Cited sources: ${run.sources.citedCount}.`);
    lines.push(run.orders.length === 0 ? ar ? 'لا توجد أوامر مسجلة لهذه العملية.' : 'No recorded orders for this run.' : run.orders.map(o => `${o.proposalId}: ${o.state} · ${o.status ?? (ar ? 'لا توجد نتيجة تنفيذ' : 'no execution result')} · ${ar ? 'الكمية المنفذة' : 'executed quantity'} ${o.executedQty ?? '—'} · ${ar ? 'آخر رصد' : 'observed'} ${o.observedAt == null ? '—' : new Date(o.observedAt).toISOString()}`).join('\n'));
  }
  lines.push('', ar ? 'المتابعة المستمرة غير مفعّلة. اطلب تقريراً جديداً للحصول على آخر البيانات المحفوظة. هذا المسار لا يبدأ التحليل ولا يوافق على الأوامر أو يرسلها أو يحدّث السوق.' : 'Ongoing monitoring is not active. Ask again for the latest committed facts. This reporting path cannot start analysis, approve or submit orders, or refresh markets.');
  return lines.join('\n');
}
