import { PLUGIN_CONNECTORS } from '@muse-code-desktop/shared-contracts';
import type { PersonalBot, PersonalToolReceipt } from '../../personal/contracts.js';
import type { PersonalData } from './store.js';

const googleConnector = (id: string) => id === 'gmail' || id === 'drive';
const qualifiedGoogleTools = new Set(['drive_read', 'drive_compare', 'drive_create', 'drive_upload', 'drive_rename',
  'drive_move', 'drive_append', 'drive_copy', 'drive_trash', 'drive_restore', 'drive_delete', 'drive_approved_write']);
const otherTools = new Set(PLUGIN_CONNECTORS.filter(c => !googleConnector(c.id)).flatMap(c => (c.modelTools ?? []).map(t => t.name)));
for (const local of ['file_list','file_read','file_search']) otherTools.add(local);
for (const connector of PLUGIN_CONNECTORS.filter(c => googleConnector(c.id))) {
  for (const tool of connector.modelTools ?? []) {
    qualifiedGoogleTools.add(`${connector.id}.${tool.name}`);
    qualifiedGoogleTools.add(`${connector.id}_${tool.name}`);
    if (!otherTools.has(tool.name)) qualifiedGoogleTools.add(tool.name);
  }
}

function googleReceipt(receipt: PersonalToolReceipt): boolean {
  const detail = receipt?.detail;
  if (detail?.connector === 'Google Drive' || detail?.connector === 'Gmail') return true;
  if (!detail?.connector && detail?.tool && qualifiedGoogleTools.has(detail.tool)) return true;
  // Earlier host mail receipts had no detail object. Match the exact host
  // receipt format, never conversation text, command output, or generic mail tools.
  return receipt?.kind === 'capability' && receipt.state === 'completed' &&
    /^Gmail · read-only search · (?:no matches|(?:at least )?\d+ matched|\d+ messages?)$/.test(receipt.title);
}

// In 1.0.2, grant and engine edits monotonically increased bot.revision.
// A revision-1 bot never changed those settings. Muse and Codex Personal
// restricted their connector surface. MU-1 project turns could use the
// native connector; a private, non-Eco, no-project thread had no such port.
function isolatedOriginalBot(bot: PersonalBot): boolean {
  if (bot.revision !== 1 || bot.useEco !== false || !Array.isArray(bot.connectorIds) ||
      bot.connectorIds.some(googleConnector) || Object.keys(bot.connectorPermissions ?? {}).some(googleConnector)) return false;
  if (bot.engine?.kind === 'local') return bot.workspace === null && bot.session?.kind !== 'provider';
  if (bot.engine?.kind !== 'provider' || !['muse', 'codex'].includes(bot.engine.providerId)) return false;
  if (bot.session == null) return true;
  if (bot.session.kind !== 'provider' || bot.session.providerId !== bot.engine.providerId || bot.session.modelId !== bot.engine.modelId) return false;
  const pattern = bot.engine.providerId === 'muse' ? /^personal-muse-v1:web=[01]:eco=0:scope=[0-9a-f]{20}$/ :
    /^personal-codex-v2:native-deny:eco=0:scope=[0-9a-f]{20}$/;
  return pattern.test(bot.session.surface ?? '');
}

export function restrictLegacyGoogleHistory(data: PersonalData, newLocalThread: () => string, incomplete = new Set<string>()): boolean {
  if (data.legacyGoogleHistoryReviewed) return false;
  const affected = new Set(incomplete);
  const bots = new Map(data.bots.map(bot => [bot.id, bot]));
  for (const bot of data.bots) if (!isolatedOriginalBot(bot)) affected.add(bot.id);
  for (const conversation of data.conversations) {
    const bot = bots.get(conversation.botId);
    for (const message of conversation.messages) {
      if (message.notice?.kind === 'studio-report' || message.notice?.kind === 'coding-completed' || message.notice?.kind === 'coding-approval')
        message.localOnlyHistory = 'legacy-google';
      if (!bot || affected.has(bot.id)) continue;
      if (message.role !== 'assistant') continue;
      const source = message.provenance;
      if (!source || (source.source !== 'host' && !(bot?.engine.kind === 'local' && source.source === 'local') &&
          !(bot?.engine.kind === 'provider' && source.source === 'provider' && source.providerId === bot.engine.providerId))) {
        affected.add(conversation.botId);
        break;
      }
    }
  }
  for (const turn of data.turns) {
    if (turn.reportContext || turn.mailTask?.provider === 'gmail' || (Array.isArray(turn.toolReceipts) && turn.toolReceipts.some(googleReceipt))) affected.add(turn.botId);
  }
  // A later unlabelled reply can derive from an earlier tool result. Keep the
  // complete old chat readable locally while starting a clean outbound context.
  for (const bot of data.bots) if (affected.has(bot.id)) {
    if (bot.session || data.conversations.some(c => c.botId === bot.id && c.messages.length > 0)) bot.legacyModelContextReset = true;
    bot.session = bot.engine?.kind === 'local' ? { kind: 'local', threadId: newLocalThread() } : null;
  }
  for (const conversation of data.conversations) if (affected.has(conversation.botId)) {
    for (const message of conversation.messages) message.localOnlyHistory = 'legacy-google';
  }
  for (const turn of data.turns) if (affected.has(turn.botId)) turn.localOnlyHistory = 'legacy-google';
  for (const task of data.tasks) if (affected.has(task.botId) && (task.type !== 'watch' || task.watchGrant?.followUp)) task.localOnlyPrompt = 'legacy-google';
  data.legacyGoogleHistoryReviewed = true;
  return true;
}
