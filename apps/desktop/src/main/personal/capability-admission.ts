import { isPluginConnectorId, pluginModelTool } from '@muse-code-desktop/shared-contracts';
import type { PersonalBot } from '../../personal/contracts.js';
import type { PersonalCapabilityIntent } from './capabilities.js';

type Kind = PersonalCapabilityIntent['kind'];
const NETWORK = new Set<Kind>(['web-search', 'web-fetch', 'web-research', 'feed', 'scholar', 'github', 'mail', 'drive']);

/** Explicit thorough-research command. Single source for detection (the
 * capabilities module imports it) and admission — never matches a bare
 * "search"/"find", so ordinary asks stay on the fast single-shot path. */
export const RESEARCH_INTENT_RE =
  /(?:\bdeep[- ]?research\b|\b(?:thorough|in[- ]?depth|detailed|comprehensive|exhaustive|proper)\s+(?:web\s+|online\s+)?(?:research|investigation|analysis|comparison)\b|\bresearch\s+(?:this|it|that|thoroughly|deeply|in[- ]?depth)\b|\bdeep\s+dive\b|^research\s+\S|بحث\s+(?:عميق|معمق|معمّق|شامل|تفصيلي|دقيق)|تحقيق\s+معمق|قارن\s+(?:بدقة|بعمق|مقارنة\s+شاملة))/i;
/** Scholarly markers keep "research papers on X" on the scholar lane. */
export const RESEARCH_SCHOLAR_EXCLUDE_RE = /\b(?:papers?|studies|articles?|publications?|preprints?|journal|doi|crossref|scholarly)\b|أبحاث|ابحاث|دراسات|أوراق\s+بحثية|اوراق\s+بحثية|مقالات\s+علمية/i;

/** Conservative per-task research budget — the approval card quotes these
 * bounds, so they live beside the admission text. Host ops per round stay
 * under these caps regardless of what a planner suggests. */
export interface ResearchBudget {
  readonly rounds: number;
  readonly searches: number;
  readonly reads: number;
  readonly elapsedMs: number;
  /** Run-level pool of retries for transient search faults (5xx, 429,
   * timeout, network). Bounded: retries can never exceed the searches
   * quota or push the run past elapsedMs. */
  readonly retries: number;
}
export const RESEARCH_BUDGET: ResearchBudget = { rounds: 4, searches: 12, reads: 12, elapsedMs: 300_000, retries: 3 };
const FILES = new Set<Kind>(['file-search', 'file-list', 'file-read']);
const MEMORY = new Set<Kind>(['remember', 'forget', 'memory-list']);

/** Quoted/code/report text is data, never an automatic host action. Keep the
 * original text for arguments; this view is used only to establish authority. */
export function capabilityAuthorityText(input: string): string {
  return input.normalize('NFKC').replace(/’/g, "'").replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)/g, ' [quoted data] ')
    .replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)|«[^»\n]*(?:»|$)|(?:^|\s)'[^'\n]+'(?=\s|[.,;!?]|$)/g, ' [quoted data] ')
    .replace(/^\s*>.*$/gm, ' ').trim();
}

function command(input: string): string {
  return capabilityAuthorityText(capabilityCommandSource(input)).trim();
}

export function capabilityCommandSource(input: string): string {
  return input.trim().replace(/^(?:(?:(?:no|without|do not|don't)\b|(?:لا|دون|بدون)\s)[^.;!؟\n]*[.;!؟\n]\s*)+/i, '')
    .replace(/^(?:(?:please|can you|could you|would you)\s+|(?:من فضلك|لو سمحت|هل يمكنك|ممكن)\s+)+/i, '').trim();
}

export function isCapabilityContinuation(input: string): boolean {
  if (input.trim().length > 60) return false;
  return /^(?:(?:ok|yes|please|طيب|نعم|تمام)[,،\s]+)?(?:try (?:it |that )?again|retry|again|once more|do it|go ahead|proceed|search now|continue|ابحث(?: الآن| الان| مرة ثانية(?: وتأكد)?)?|أعد المحاولة|اعد المحاولة|حاول مرة أخرى|حاول مجددا|جرب مجددا|جرب مرة أخرى|مرة ثانية|تابع|كمل|نفذها?)[.!؟?\s]*$/i.test(command(input));
}

/** Resource-specific prohibitions do not disable unrelated capabilities.
 * Direct mail q= arguments are opaque query data, not owner instructions. */
export function capabilityProhibited(input: string, kind: Kind): boolean {
  const text = capabilityAuthorityText(input).replace(/^(gmail|outlook)\s+(search|read|count)\s+account=\S+\s+q=[\s\S]*$/i, '$1 $2');
  if (NETWORK.has(kind) && /\boffline only\b|\bonly (?:from|using) (?:memory|this conversation|the provided (?:text|data))\b|محليا فقط|دون اتصال|بدون اتصال/i.test(text)) return true;
  const clauses = text.match(/\b(?:no|never|without|avoid|do not|don't|dont|refrain from)\b[^.;!?\n]*|(?:لا\s+|دون\s+|بدون\s+|بلا\s+|عدم\s+|من غير\s+|ممنوع\s+)[^.;!؟\n]*/gi) ?? [];
  for (const clause of clauses) {
    if (/\b(?:no|never|without|avoid|do not|don't|dont|refrain from)(?:\s+(?:use|using|invoke|run|perform|execute|any|all|the))*\s+(?:tools?|actions?|anything)\b|(?:لا|دون|بدون|بلا|عدم|من غير|ممنوع)(?:\s+(?:تستخدم|تستعمل|تنفذ|أي|اي|استخدام|استعمال|تنفيذ))*\s+(?:ال)?(?:أدوات|ادوات|إجراء|اجراء|إجراءات|اجراءات)|\b(?:do not|don't)\s+(?:do (?:it|that)|execute(?=\s*(?:[.!;]|$)|\s+(?:it|that|anything)\b))\b/i.test(clause)) return true;
    if (NETWORK.has(kind) && /\b(?:network|internet|online|external|services?|web|brows\w*|fetch|search|lookup|look up|connect)\b|شبك|انترنت|إنترنت|خارج|خدمات|تصفح|ابحث|تبحث|اتصال|تتصل|الويب|النت/i.test(clause)) return true;
    if (FILES.has(kind) && /\b(?:files?|folders?|disk|filesystem|documents?)\b|ملف|ملفات|مجلد|قرص/i.test(clause)) return true;
    if (kind === 'mail' && /\b(?:mail|email|gmail|outlook|inbox)\b|بريد|رسائل|إيميل|ايميل/i.test(clause)) return true;
    if (kind === 'github' && /\b(?:github|repository|repo)\b|مستودع/i.test(clause)) return true;
    if (kind === 'drive' && /\b(?:google\s*drive|drive)\b|درايف|دريف|جوجل/i.test(clause)) return true;
    if (MEMORY.has(kind) && /\b(?:memory|remember|forget|save|store|delete|erase)\b|ذاكرة|تذكر|تحفظ|تخزن|تمسح|تنسى/i.test(clause)) return true;
  }
  return false;
}

/** Conservative command admission, not a language model or a second validator.
 * Ambiguous discussion stays in conversation; only affirmative owner commands
 * can auto-route. Models/quoted examples cannot grant host authority. */
export function affirmativeCapability(input: string, kind: Kind): boolean {
  const text = command(input);
  if (!text || capabilityProhibited(input, kind)) return false;
  const prose = text.replace(/https?:\/\/\S+|\S+@\S+/gi, ' ');
  // Judged on the command's leading clause only: a trailing conditional
  // ("read it; if the tool fails, tell me") constrains the execution, not the
  // authority. A leading hypothetical still fails closed.
  const lead = (prose.split(/[.!؟?\n]/, 1)[0] ?? '').trim();
  if (/\b(?:if|unless|suppose|imagine|hypothetically|hypothetical|pretend)\b|(?:^|[.;!]\s*)example\s*[: ]|(?:^|\s)(?:إذا|اذا|لو|افترض|تخيل|مثال)(?:\s|[،:])/i.test(lead)) return false;
  switch (kind) {
    case 'scholar':
      if (/\bpaper\s+(?:boats?|planes?|airplanes?|bags?|cups?|sheets?|towels?|crafts?)\b/i.test(text)) return false;
      return /^(?:(?:find|search for|look up|lookup|research)\s+(?:(?:the|a|that|academic|scholarly|research|journal)\s+)*(?:papers?|stud(?:y|ies)|articles?|publications?|preprints?|doi|crossref)\b|(?:look up|search)\s+(?:on|in|using)\s+crossref\b|who wrote (?:the )?.*\b(?:paper|study|article)\b|(?:ابحث|أبحث|اعثر)\s+عن\s+(?:أبحاث|ابحاث|دراسات|دراسة|أوراق بحثية|اوراق بحثية|ورقة بحثية|مقالات علمية))/i.test(text);
    case 'web-search': return /^(?:search the web|web search|search online|look (?:it |that )?up online|google\b|browse the web|(?:ابحث|أبحث|فتش|دور)\s+(?:في|على|ب)?\s*(?:النت|الانترنت|الإنترنت|الويب|اونلاين|أونلاين))/i.test(text);
    case 'web-research': return RESEARCH_INTENT_RE.test(text) && !RESEARCH_SCHOLAR_EXCLUDE_RE.test(text);
    case 'web-fetch': case 'feed': return /^(?:read|fetch|open|get|summari[sz]e|check|اقرأ|افتح|اجلب|لخص)\s+/i.test(text);
    case 'github': return /^(?:list|show|check|read|get|find|open|use|add|post|write|leave|publish|comment|summari[sz]e|describe|explain|what|اعرض|اقرأ|ابحث|استخدم|افتح|أضف|اضف|اكتب|علّق|علق|انشر|لخّ?ص|وضّ?ح|اشرح|ما\s|ماذا|مين)\s*/i.test(text);
    case 'drive': return /^(?:(?:permanently)\s+)?(?:list|show|check|read|get|find|open|use|count|search|create|make|save|delete|trash|restore|rename|move|upload|add|append|insert|write|update|compare|اعرض|اقرأ|ابحث|استخدم|افتح|عدد|قائمة|اذكر|أنشئ|انشئ|اصنع|احفظ|احذف|امسح|ارم|ارمه|ارمي|تخلص|تخلّص|استرجع|استعد|ارجع|غيّر|غير|سمّ|سم|انقل|حرّك|حرك|ارفع|أضف|اضف|ألحق|اكتب|قارن|وازن|لخّص|لخص|وضّح|اشرح|شوف|انسخ|نسخ|سوّ?|اسوي|اعمل|copy|duplicate|clone)\s+/i.test(text);
    case 'file-search': case 'file-list': case 'file-read': return /^(?:search|find|list|read|open|show|look|ابحث|اقرأ|اعرض|افتح)\s+/i.test(text);
    case 'mail': return /^(?:gmail|outlook)\s+(?:search|read|count)\s+account=/i.test(text) || /^(?:search|read|check|find|count|show|list|ابحث|اقرأ|اعرض|تحقق|عد|هل يمكن البحث|هل يمكن قراءة)\s+/i.test(text) && /\b(?:mail|email|gmail|outlook|inbox)\b|بريد|رسائل|رسالة|إيميل|ايميل|جيميل/i.test(text);
    case 'remember': return /^(?:remember|تذكر)\s/i.test(text);
    case 'forget': return /^(?:forget|erase|delete|انسى|انس|امسح)\s/i.test(text);
    case 'memory-list': return /^(?:what (?:did|do)|show|list|ماذا تتذكر|شو تتذكر|ايش تتذكر|وش تتذكر|إيش تتذكر|عرض الملاحظات|الملاحظات)/i.test(text);
    case 'capability-list': case 'progress-ask': return true; // detection is whole-message anchored
  }
}

export type CapabilityAdmission = 'deny' | 'approve' | 'allow';

/** Drive write ops → the connector permission tier they require. Reads are
 * the implicit level of every grant; writes additionally ALWAYS ask (the
 * Personal card is the concrete preview — account, target, operation —
 * regardless of the bot's saved permission policy; no "always allow"
 * bypass for mutations, and permanent deletion never auto-runs). */
const DRIVE_OP_TIER: Partial<Record<Extract<PersonalCapabilityIntent, { kind: 'drive' }>['op'], 'create' | 'edit' | 'trash' | 'delete'>> = {
  create: 'create',
  upload: 'create',
  rename: 'edit',
  move: 'edit',
  append: 'edit',
  copy: 'create',
  'copy-append': 'create',
  trash: 'trash',
  restore: 'trash',
  purge: 'delete',
};
const DRIVE_TIER_RANK: Record<string, number> = { read: 0, create: 1, edit: 2, trash: 3, delete: 4 };

/** Connector WRITE TOOL → required permission tier, derived from the shared
 * tool contract's `op` category — one classification source for every
 * surface. Enforced a second time at the trusted execution boundary (the
 * Personal connectors.writeTool bridge), so a read-only bot cannot reach a
 * mutation through any entry point — admission denial is only the UX layer.
 * Fail-closed: a write tool whose contract `op` is missing or not a tiered
 * operation is refused outright on Drive; other connectors keep the
 * pre-existing ungated behavior only when the catalog declares no tier. */
function connectorToolTier(connectorId: string, tool: string): 'create' | 'edit' | 'trash' | 'delete' | undefined {
  const op = (() => { try { return isPluginConnectorId(connectorId) ? pluginModelTool(connectorId, tool).op : undefined; } catch { return undefined; } })();
  return op === 'create' || op === 'edit' || op === 'trash' || op === 'delete' ? op : undefined;
}

export function connectorWriteAllowed(
  bot: { readonly connectorPermissions?: Partial<Record<string, string>> },
  connectorId: string,
  tool: string,
  readOnly: boolean | undefined,
): boolean {
  if (readOnly === true) return true;
  const need = connectorToolTier(connectorId, tool);
  if (need === undefined) return connectorId !== 'drive';
  const held = bot.connectorPermissions?.[connectorId] ?? 'read';
  return (DRIVE_TIER_RANK[held] ?? 0) >= DRIVE_TIER_RANK[need];
}

/** The tier a connector intent needs vs the tier the bot holds — or null when
 * the grant itself is missing / the op is ungated. Lets the runtime report the
 * exact missing permission instead of a silent fallthrough to model text. */
export function connectorTierDenied(
  bot: { readonly connectorIds: readonly string[]; readonly connectorPermissions?: Partial<Record<string, string>> },
  intent: PersonalCapabilityIntent,
): { connector: string; held: string; need: string } | null {
  if (intent.kind === 'drive' && bot.connectorIds.includes('drive')) {
    const need = intent.op === 'create' && intent.text !== undefined ? 'edit' : DRIVE_OP_TIER[intent.op];
    if (need === undefined) return null;
    const held = bot.connectorPermissions?.['drive'] ?? 'read';
    return (DRIVE_TIER_RANK[held] ?? 0) < (DRIVE_TIER_RANK[need] ?? 0) ? { connector: 'drive', held, need } : null;
  }
  if (intent.kind === 'github' && intent.op === 'comment' && bot.connectorIds.includes('github')) {
    const held = bot.connectorPermissions?.['github'] ?? 'read';
    return (DRIVE_TIER_RANK[held] ?? 0) < DRIVE_TIER_RANK['create'] ? { connector: 'github', held, need: 'create' } : null;
  }
  return null;
}

export function driveTierDenied(
  bot: { readonly connectorIds: readonly string[]; readonly connectorPermissions?: Partial<Record<string, string>> },
  intent: PersonalCapabilityIntent,
): { held: string; need: string } | null {
  const denied = connectorTierDenied(bot, intent);
  return denied !== null && denied.connector === 'drive' ? { held: denied.held, need: denied.need } : null;
}

export function capabilityAdmission(bot: PersonalBot, intent: PersonalCapabilityIntent, text: string, webEnabled: boolean): CapabilityAdmission {
  if (!bot.enabled || bot.archivedAt !== null || !affirmativeCapability(text, intent.kind)) return 'deny';
  if (bot.engine.kind === 'provider' && !['ask', 'scoped-auto'].includes(bot.permissionPolicy)) return 'deny';
  if (['web-search', 'web-fetch', 'web-research', 'feed', 'scholar'].includes(intent.kind) && !webEnabled) return 'deny';
  if (intent.kind === 'github') {
    if (!bot.connectorIds.includes('github')) return 'deny';
    // Issue-comment writes: insufficient tier denies deterministically (the
    // runtime reports the exact missing tier); sufficient tier still forces
    // the owner-visible card — connector mutations never auto-run.
    if (connectorTierDenied(bot, intent) !== null) return 'deny';
    if (intent.op === 'comment') return 'approve';
  }
  if (intent.kind === 'drive') {
    if (!bot.connectorIds.includes('drive')) return 'deny';
    // Create-with-content is composite: file_create needs 'create' but the
    // follow-up content write needs 'edit'. Deny upfront (no card) so the
    // owner is asked for the right permission before anything is created.
    // Insufficient tier: admission denies (no lane, no card); the runtime
    // reports the exact missing tier via driveTierDenied instead of letting
    // the model guess at connectivity.
    if (driveTierDenied(bot, intent) !== null) return 'deny';
    if (DRIVE_OP_TIER[intent.op] !== undefined) return 'approve';
  }
  if (intent.kind === 'mail' && (intent.provider === 'auto' ? !bot.connectorIds.some(id => ['gmail', 'outlook'].includes(id)) : !bot.connectorIds.includes(intent.provider))) return 'deny';
  if (bot.permissionPolicy === 'readonly' && ['remember', 'forget'].includes(intent.kind)) return 'deny';
  if (['progress-ask', 'memory-list', 'capability-list'].includes(intent.kind)) return 'allow';
  // Approved folder grants may include paths outside the bot's workspace; do
  // not turn Auto in workspace into blanket external/file authority.
  if (bot.permissionPolicy === 'ask' || bot.permissionPolicy === 'scoped-auto') return 'approve';
  return bot.permissionPolicy === 'full' || bot.permissionPolicy === 'readonly' ? 'allow' : 'deny';
}

export const CAPABILITY_FACES: Record<Kind, string> = {
  scholar: 'Look up scholarly sources', 'web-search': 'Search the web', 'web-fetch': 'Read a web page', 'web-research': 'Research the web in depth', feed: 'Read a feed', github: 'Read GitHub information', mail: 'Read mail', drive: 'Use Google Drive',
  'file-search': 'Search approved folders', 'file-list': 'List approved files', 'file-read': 'Read an approved file', remember: 'Save a memory note', forget: 'Remove a memory note',
  'memory-list': 'Read memory notes', 'capability-list': 'Show available capabilities', 'progress-ask': 'Show task progress',
};

/** Concrete approval-card text for Drive ops — the preview names the
 * operation and the owner-resolved target before any network mutation. */
export function capabilityFaceDetail(intent: PersonalCapabilityIntent): string {
  if (intent.kind === 'web-research')
    return `Bounded public web research — up to ${RESEARCH_BUDGET.searches} searches and ${RESEARCH_BUDGET.reads} page reads, then a sourced answer. Read-only; for this request only.`;
  if (intent.kind === 'github') {
    if (intent.op === 'comment')
      return `Post a comment on GitHub issue ${intent.repo} #${intent.number ?? '?'}${intent.body !== undefined && intent.body !== '' ? `: "${intent.body.slice(0, 140)}"` : ''}`;
    if (intent.op === 'issue')
      return `Read GitHub issue ${intent.repo} #${intent.number ?? '?'} — title, state, author and body (read-only).`;
    if (intent.op === 'comments')
      return `Read the comments on GitHub issue ${intent.repo} #${intent.number ?? '?'} (read-only).`;
    if (intent.op === 'pull')
      return `Read GitHub pull request ${intent.repo} #${intent.number ?? '?'}${intent.discussion === true ? ' and its review comments' : ''} (read-only).`;
    if (intent.op === 'repo')
      return `Read GitHub repository info for ${intent.repo} (read-only).`;
    return '';
  }
  if (intent.kind !== 'drive') return '';
  const q = (s?: string) => (s === undefined ? '' : ` "${s.slice(0, 120)}"`);
  switch (intent.op) {
    case 'list': return `List up to ${intent.limit ?? 10} files in Google Drive (read-only).`;
    case 'search': return `Search Google Drive for${q(intent.query)} (read-only).`;
    case 'read': return `Read the Google Drive file${q(intent.name)} and summarize its content (read-only).`;
    case 'compare': return `Read and compare ${(intent.names ?? []).length} Google Drive files (read-only).`;
    case 'create': return `Create${intent.mime === 'application/vnd.google-apps.folder' ? ' folder' : ' file'}${q(intent.name ?? 'Untitled document')} in Google Drive.`;
    case 'upload': return `Upload the local file "${(intent.path?.replace(/\\/g, '/').split('/').pop() ?? 'file').slice(0, 200)}" to Google Drive${intent.folder !== undefined ? ` (folder${q(intent.folder)})` : ''}.`;
    case 'rename': return `Rename Google Drive file${q(intent.name)} to${q(intent.newName)}.`;
    case 'move': return `Move Google Drive file${q(intent.name)} to folder${q(intent.folder)}.`;
    case 'copy-append': return 'Create a new file in My Drive named' + q(intent.newName) + ' from the complete text of' + q(intent.name) + ' and your requested addition.';
    case 'append': return `Append text to Google Drive file${q(intent.name)}.`;
    case 'copy': return `Copy Google Drive file${q(intent.name)} to${q(intent.newName)}${intent.folder === 'root' ? ' in My Drive' : intent.folder !== undefined ? ` in folder${q(intent.folder)}` : ''} — the original stays unchanged.`;
    case 'trash': return `Move Google Drive file${q(intent.name)} to Trash — reversible from Drive's Trash folder.`;
    case 'restore': return `Restore Google Drive file${q(intent.name)} from Trash.`;
    case 'purge': return `PERMANENTLY DELETE Google Drive file${q(intent.name)} — this is irreversible and cannot be undone.`;
    default: return 'Use Google Drive.';
  }
}
