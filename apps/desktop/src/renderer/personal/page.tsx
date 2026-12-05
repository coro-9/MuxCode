import type { AttachmentDescriptor } from '@muse-code-desktop/shared-contracts';
import type { FileWatchNotice } from '../../personal/notices.js';
import { AttachmentLabels, usePersonalAttachments } from './attachments.js';
import { PersonalReportCard } from './report-card.js';
import { CodingNoticeCard } from './coding-notice-card.js';
import { useChatTextarea } from '../use-chat-textarea.js';
import { HistoryWindow } from './history-window.js';
import { BidiText } from '../bidi.js';
import { pendingMatch, type PendingMessage } from './pending.js';
import { afterReportContextAdmission, EMPTY_REPORT_CONTEXT_SELECTION, persistReportContextSelection, ReportContextControls, reportContextForRetry, restoreReportContextSelection } from './report-context-selection.js';
// Personal MuxBot surface: lives INSIDE the MuxBot product behind the
// [Personal | Studio] switch — never a top-level MuxCode page. There is ONE
// MuxBot sidebar: in Personal mode this page portals its bot list into it
// (exactly how Studio portals its project list), so no second rail exists.
// Chat-first main pane: header, the full canonical robot at its desk as the
// bot's living presence, then the conversation (progress, tool cards and
// approvals inline) and the composer; tasks/settings stay secondary.

import * as React from 'react';
import { createPortal } from 'react-dom';
import {
  PERSONAL_BOT_COLOR_HEX,
  PERSONAL_PROVIDER_LABEL,
  PERSONAL_REACTIONS,
  type PersonalChoiceSource,
  PERSONAL_LIMITS,
  type PersonalConnectivityView,
  type PersonalTurn,
  type PersonalBotColor,
  type PersonalBotRow,
  type PersonalBotState,
  type PersonalConnectorAccess,
  type PersonalMessage,
  type PersonalPermission,
  type PersonalTask,
  type PersonalToolReceipt,
} from '../../personal/contracts.js';
import { Button, Dialog, Drawer, Field, Icon, OverlayScope } from '../primitives.js';
import { RichResponse } from '../rich-response.js';
import { safeRichUrl } from '../rich-content.js';
import { parseGenUIViewFence, type GenUIViewChoiceContinue } from '../../shared/genui-view.js';
import { validateChoiceDraft } from '../../shared/genui-choice.js';
import { useOutcomeFeedback } from '../muxbot/character-feedback.js';
import { PersonalBotAvatar, PersonalBotHero, personalEngineLabel, personalLastOutcome } from './character.js';
import { PersonalCreateSheet, type PersonalCreateInput } from './create.js';
import type { PersonalState } from './state.js';
import { en } from '../locales/en.js';
import {
  LiveStatus,
  extractToolReceiptFacts,
  liveProgressEnabled,
  type LiveSignals,
  type VerifiedToolSource,
} from '../live-progress.js';

type T = typeof en;

const STATE_LABEL: Record<PersonalBotState, string> = {
  standby: 'Standby',
  working: 'Working',
  'waiting-approval': 'Waiting',
  stopping: 'Stopping',
  scheduled: 'Scheduled',
  paused: 'Paused',
  disconnected: 'Disconnected',
  error: 'Error',
};

function stateClass(s: PersonalBotState): string {
  return `pm-state pm-state-${s}`;
}

function permissionLabel(permission: PersonalPermission): string {
  switch (permission) {
    case 'ask': return 'Ask each time';
    case 'scoped-auto': return 'Auto in workspace';
    case 'readonly': return 'Read only';
    case 'full': return 'Full access';
  }
}

export function PersonalPage({
  state,
  navSlot,
  t,
  onOpenGeneralSettings,
  onOpenPlugins,
}: {
  readonly state: PersonalState;
  /** The MuxBot sidebar host. `null` = mounted in the scene but this mode is
   * not active (render no nav); omitted = standalone (nav renders inline). */
  readonly navSlot?: HTMLElement | null;
  /** Locale bundle — falls back to English when absent (tests/standalone). */
  readonly t?: T;
  /** Opens the app-wide General settings (background/tray preference). */
  readonly onOpenGeneralSettings?: () => void;
  /** Opens the MuxCode Plugins page — account connect/reconnect lives there
   * (Personal never duplicates that flow). */
  readonly onOpenPlugins?: () => void;
}): JSX.Element {
  const tr = t ?? en;
  const { api, list, detail, catalog, deltas, error, call } = state;
  const [creating, setCreating] = React.useState(false);
  const [creatingBusy, setCreatingBusy] = React.useState(false);
  const [tasksOpen, setTasksOpen] = React.useState(false);
  const [manageOpen, setManageOpen] = React.useState(false);
  const [manageFocusPermission, setManageFocusPermission] = React.useState(false);
  const [connectOpen, setConnectOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  /** Channels with a paired owner — drives the per-message "Send to…"
   * affordance. Empty when nothing is configured (truthful: no fake
   * delivery button appears without a configured channel). */
  const [deliverChannels, setDeliverChannels] = React.useState<readonly { id: 'telegram' | 'whatsapp'; label: string }[]>([]);
  React.useEffect(() => {
    if (api === null) return;
    const load = (): void => {
      void api.connectivity().then((r) => {
        if (!r.ok) return;
        const c = r.value.channels;
        setDeliverChannels([
          ...(c.telegram.paired !== null ? [{ id: 'telegram' as const, label: 'Telegram' }] : []),
          ...(c.whatsapp.paired !== null ? [{ id: 'whatsapp' as const, label: 'WhatsApp' }] : []),
        ]);
      });
    };
    load();
    const off = api.onEvent((e) => {
      if (e.type === 'config') load();
    });
    return off;
  }, [api]);
  /** Name of a bot created in this session — its first presence says ♥. */
  const [greetName, setGreetName] = React.useState<string | null>(null);

  const bots = list?.bots ?? [];
  const selectedId = list?.selectedBotId ?? null;
  const bot = detail?.bot ?? null;
  // The greeting is a one-time acknowledgement, not a state: it expires
  // with the glyph so re-selecting the bot later never greets again.
  React.useEffect(() => {
    if (greetName === null) return;
    const t = setTimeout(() => setGreetName(null), 2500);
    return () => clearTimeout(t);
  }, [greetName]);

  const create = (input: PersonalCreateInput): void => {
    setCreatingBusy(true);
    void call((a) => a.create(input)).then((d) => {
      setCreatingBusy(false);
      if (d !== null) {
        setCreating(false);
        setGreetName(input.name);
      }
    });
  };

  const nav = (
    <PersonalNav
      bots={bots}
      selectedId={selectedId}
      onSelect={(id) => void call((a) => a.select(id))}
      onNew={() => setCreating(true)}
    />
  );
  const navNode = navSlot === undefined ? <aside className="pm-navside">{nav}</aside> : navSlot !== null ? createPortal(nav, navSlot) : null;

  const body = (() => {
    if (api === null)
      return <div className="pm-empty"><p className="muted">MuxBot is unavailable in this build.</p></div>;
    if (bots.length === 0) {
      // First use: a polished onboarding canvas, not an admin dashboard —
      // the canonical character, one line, one action.
      return (
        <div className="pm-hero">
          <PersonalBotHero />
          <h2 className="pm-hero-title">Create your first MuxBot</h2>
          <p className="muted pm-hero-sub">
            One personal agent per conversation — local or your subscription providers.
          </p>
          <Button variant="primary" onClick={() => setCreating(true)}>
            Create MuxBot
          </Button>
        </div>
      );
    }
    if (detail === null || bot === null)
      return <div className="pm-empty"><p className="muted">Pick a MuxBot on the left.</p></div>;
    return (
      <PersonalConversation
        key={bot.id}
        t={t ?? en}
        onLoadEarlier={() => state.loadEarlier?.(bot.id)}
        detail={detail}
        deltas={deltas}
        pending={(state.pending ?? []).filter(p => p.botId === bot.id)}
        onSend={(text, retryId, files, reportContext, choiceSource) => state.send ? state.send(bot.id, text, retryId, files, reportContext, choiceSource) : false}
        onStop={() => state.stop ? state.stop(bot.id) : void call((a) => a.cancel({ botId: bot.id }))}
        onDecide={(approvalId, choice) => void call((a) => a.decide({ botId: bot.id, approvalId, choice }))}
        onReact={(messageId, emoji) => void call((a) => a.react({ botId: bot.id, messageId, actor: 'user', emoji }))}
        deliverChannels={deliverChannels}
        onDeliver={(messageId, channel) => void call((a) => a.deliver({ botId: bot.id, messageId, channel }))}
        onOpenTasks={() => setTasksOpen(true)}
        onOpenManage={(focusPermission) => { setManageFocusPermission(focusPermission === true); setManageOpen(true); }}
        onOpenConnect={() => setConnectOpen(true)}
        onOpenPlugins={onOpenPlugins}
        greet={greetName !== null && greetName === bot.name}
      />
    );
  })();

  return (
    <OverlayScope active={navSlot !== null}>
    <div className="pm-page">
      {navNode}
      <div className="pm-main">{body}</div>

      {creating && (
        <PersonalCreateSheet
          catalog={catalog}
          busy={creatingBusy}
          error={error}
          onCancel={() => setCreating(false)}
          onCreate={create}
        />
      )}
      {tasksOpen && detail !== null && bot !== null && (
        <Drawer title={`${bot.name} · Tasks`} triggerKey="pm-tasks-trigger" onClose={() => setTasksOpen(false)}>
          <TasksPanel
            tasks={detail.tasks}
            error={error}
            onCreate={(input) => void call((a) => a.taskCreate({ botId: bot.id, ...input }))}
            onToggle={(taskId, enabled) => void call((a) => a.taskUpdate({ botId: bot.id, taskId, enabled }))}
            onReplacePrompt={(taskId, prompt) => void call((a) => a.taskUpdate({ botId: bot.id, taskId, prompt }))}
            onRun={(taskId) => void call((a) => a.taskRun({ botId: bot.id, taskId }))}
            onDelete={(taskId) => void call((a) => a.taskDelete({ botId: bot.id, taskId }))}
            onWatchCreate={async (prompt, contentFollowUp) => (await call((a) => a.watchCreate({ botId: bot.id, prompt, contentFollowUp }))) !== null}
            onWatchRevoke={(taskId) => void call((a) => a.watchRevoke({ botId: bot.id, taskId }))}
          />
        </Drawer>
      )}
      {connectOpen && detail !== null && bot !== null && (
        <Drawer title="MuxBot · Mobile Access" triggerKey="pm-connect-trigger" onClose={() => setConnectOpen(false)}>
          <ConnectivityPanel api={api} catalog={catalog} bots={bots} t={tr} onOpenGeneralSettings={onOpenGeneralSettings} />
        </Drawer>
      )}
      {manageOpen && detail !== null && bot !== null && (
        <ManageDialog
          detail={detail}
          catalog={catalog}
          error={error}
          focusPermission={manageFocusPermission}
          onClose={() => { setManageOpen(false); setManageFocusPermission(false); }}
          onUpdate={(patch) => call((a) => a.update({ botId: bot.id, revision: detail.bot.revision, ...patch })).then((d) => d !== null)}
          onArchive={() =>
            void call((a) => a.archive({ botId: bot.id, archived: true })).then(() => setManageOpen(false))
          }
          onDelete={() => setConfirmDelete(true)}
          onOpenPlugins={onOpenPlugins}
        />
      )}
      {confirmDelete && detail !== null && bot !== null && (
        <Dialog
          title={`Delete ${bot.name}?`}
          triggerKey="pm-manage-trigger"
          onCancel={() => setConfirmDelete(false)}
          footer={
            <>
              <Button onClick={() => setConfirmDelete(false)}>Keep</Button>
              <Button
                variant="danger"
                onClick={() =>
                  void call((a) => a.remove({ botId: bot.id })).then((r) => {
                    if (r !== null) {
                      setConfirmDelete(false);
                      setManageOpen(false);
                    }
                  })
                }
              >
                Delete
              </Button>
            </>
          }
        >
          <p>
            This removes {bot.name}, its conversation and its scheduled tasks. Your provider connections, plugins,
            chats and Studio projects are untouched.
          </p>
        </Dialog>
      )}
    </div>
    </OverlayScope>
  );
}

// ── Sidebar content (portalled into the ONE MuxBot sidebar) ────────────────
// Same navigator vocabulary as Studio's project list (mb-nav*), so the
// sidebar reads as one surface whose contents follow the selected mode.
function PersonalNav({
  bots,
  selectedId,
  onSelect,
  onNew,
}: {
  readonly bots: readonly PersonalBotRow[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onNew: () => void;
}): JSX.Element {
  return (
    <nav className="mb-nav pm-nav" aria-label="Personal MuxBots">
      <div className="mb-nav-head">
        <span className="mb-nav-title">Personal bots</span>
        <button
          type="button"
          className="mb-nav-add"
          data-trigger-key="pm-new-bot-add"
          aria-label="New MuxBot"
          title="New MuxBot"
          onClick={onNew}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      {bots.length === 0 && <p className="mb-nav-empty muted small">No personal bots yet.</p>}
      <ul className="mb-nav-list pm-nav-list">
        {bots.map((b) => (
          <li key={b.id}>
            <BotRow bot={b} selected={b.id === selectedId} onSelect={() => b.id !== selectedId && onSelect(b.id)} />
          </li>
        ))}
      </ul>
      <button type="button" className="pm-new-bot" data-trigger-key="pm-new-bot" onClick={onNew}>
        <Icon name="plus" size={14} /> <span>New MuxBot</span>
      </button>
    </nav>
  );
}

function BotRow({ bot, selected, onSelect }: { bot: PersonalBotRow; selected: boolean; onSelect: () => void }): JSX.Element {
  return (
    <button
      type="button"
      className={selected ? 'mb-nav-item pm-bot active' : 'mb-nav-item pm-bot'}
      aria-current={selected ? 'page' : undefined}
      title={bot.name}
      onClick={onSelect}
    >
      <PersonalBotAvatar name={bot.name} color={bot.color} state={bot.state} roleLabel={bot.providerLabel} size={30} />
      <span className="pm-bot-meta">
        <span className="pm-bot-line">
          <span className="pm-bot-name">{bot.name}</span>
          <span className={`${stateClass(bot.state)} pm-state-compact`}><span className="pm-state-dot" aria-hidden="true" />{STATE_LABEL[bot.state]}</span>
        </span>
        <span className="pm-bot-sub muted small">
          {bot.engineKind === 'local' ? 'MU-1 · Local' : bot.providerLabel}
          {bot.engineKind !== 'local' && bot.modelLabel !== null ? ` · ${bot.modelLabel}` : ''}
        </span>
      </span>
      {bot.unread && <span className="pm-dot" aria-label="Needs attention" />}
    </button>
  );
}

// ── Conversation ────────────────────────────────────────────────────────────
const chatScroll = new Map<string, { top: number; bottom: boolean }>();
const expandedActivity = new Set<string>();
function PersonalConversation({
  t,
  onLoadEarlier,
  pending = [],
  detail,
  deltas,
  onSend,
  onStop,
  onDecide,
  onReact,
  deliverChannels,
  onDeliver,
  onOpenTasks,
  onOpenManage,
  onOpenConnect,
  onOpenPlugins,
  greet = false,
}: {
  readonly t: T;
  readonly onLoadEarlier: () => void;
  readonly detail: NonNullable<PersonalState['detail']>;
  readonly deltas: Readonly<Record<string, string>>;
  readonly pending?: readonly PendingMessage[];
  readonly onSend: (text: string, retryId?: string, attachments?: readonly AttachmentDescriptor[], reportContext?:import('../../personal/notices.js').StudioReportContextRef, choiceSource?: PersonalChoiceSource) => boolean;
  readonly onStop: () => void;
  readonly onDecide: (approvalId: string, choice: string) => void;
  readonly onReact: (messageId: string, emoji: string | null) => void;
  /** Paired external channels — enables the per-message Send-to affordance. */
  readonly deliverChannels: readonly { id: 'telegram' | 'whatsapp'; label: string }[];
  readonly onDeliver: (messageId: string, channel: 'telegram' | 'whatsapp') => void;
  readonly onOpenTasks: () => void;
  readonly onOpenManage: (focusPermission?: boolean) => void;
  readonly onOpenConnect: () => void;
  readonly onOpenPlugins?: () => void;
  /** Freshly created in this session: the presence greets once with ♥. */
  readonly greet?: boolean;
}): JSX.Element {
  const { bot, state: serverState, stateReason, messages, turns, tasks } = detail;
  const waiting = pending.find(p => p.status !== 'failed');
  const state = waiting?.status === 'stopping' ? 'stopping' : waiting || turns.some(t => t.finishedAt === null) ? 'working' : serverState;
  const pendingRows = pending.filter(p => !pendingMatch(p, detail));
  const outcome = useOutcomeFeedback(personalLastOutcome(turns));
  const feedback = outcome ?? (greet ? { kind: 'heart' as const, key: `greet:${bot.id}` } : undefined);
  const [draft, setDraft] = React.useState(() => { try { return sessionStorage.getItem(`pm-draft:${bot.id}`) ?? ''; } catch { return ''; } });
  React.useLayoutEffect(() => { try { sessionStorage.setItem(`pm-draft:${bot.id}`, draft); } catch { /* The current draft remains visible. */ } }, [bot.id, draft]);
  const [choiceDraftSource, setChoiceDraftSource] = React.useState<PersonalChoiceSource | null>(null);
  const [choiceDraftStatus, setChoiceDraftStatus] = React.useState<string | null>(null);
  const [reportSelection,setReportSelection]=React.useState(() => restoreReportContextSelection(bot.id));
  const reportContext=reportSelection.context;
  React.useEffect(() => { persistReportContextSelection(bot.id, reportSelection); }, [bot.id, reportSelection]);
  const areaRef = React.useRef<HTMLTextAreaElement>(null);
  const composing = React.useRef(false);
  useChatTextarea(areaRef, draft);
  const attached = usePersonalAttachments(bot.id, bot.revision);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const nearBottomRef = React.useRef(chatScroll.get(bot.id)?.bottom ?? true);
  const [awayFromBottom, setAwayFromBottom] = React.useState(false);
  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    const saved = chatScroll.get(bot.id);
    if (element && saved) { element.scrollTop = saved.top; setAwayFromBottom(!saved.bottom); }
    return () => { if (element) chatScroll.set(bot.id, { top: element.scrollTop, bottom: nearBottomRef.current }); };
  }, [bot.id]);
  const activeTurn = turns.find((t) => t.finishedAt === null) ?? null;
  const activeDelta = activeTurn !== null ? (deltas[activeTurn.id] ?? '') : '';
  const working = state === 'working' || state === 'waiting-approval' || state === 'stopping';
  const liveSignals = activeTurn ? personalLiveSignals(activeTurn, activeDelta) : null;
  const showTyping = activeTurn !== null && activeDelta === '' && activeTurn.pendingApproval === null && state !== 'stopping' &&
    liveSignals?.toolTitle === null && !activeTurn.progress.some(p => p.state === 'running' && p.label === 'Finishing up');
  const choiceSourceIsLatest = (messageId: string): boolean => {
    const index = messages.findIndex(message => message.id === messageId && message.role === 'assistant' && message.botId === bot.id);
    return index >= 0 && !messages.slice(index + 1).some(message => message.role === 'user' || message.role === 'assistant');
  };
  const enabledTasks = tasks.filter((task) => task.enabled);
  // Match canonical assistant text to the current bot and turn; another reply
  // must not change a stopped turn's label. Terminal outcomes stay by the user row.
  const replyTurnIds = React.useMemo(() => new Set(messages.filter(m => m.botId === bot.id && m.role === 'assistant' && m.turnId != null && m.text.trim().length > 0).map(m => m.turnId)), [messages, bot.id]);
  const endedWithout = React.useMemo(() => new Map(
    turns
      .filter((t) => t.finishedAt !== null && (t.status === 'failed' || t.status === 'interrupted' || t.status === 'cancelled'))
      .map((t) => [t.userMessageId, t] as const),
  ), [turns]);
  const turnById = React.useMemo(() => new Map(turns.filter((t) => t.finishedAt !== null && t.toolReceipts.length > 0).map((t) => [t.id, t] as const)), [turns]);

  // Streaming-aware scroll: follow new content only while the user is near
  // the bottom — never yank them down while reading older messages. A
  // jump-to-latest control appears instead.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, pendingRows.length, activeDelta.length, activeTurn?.progress.length, activeTurn?.toolReceipts.length, activeTurn?.pendingApproval]);

  const onScroll = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    nearBottomRef.current = near;
    setAwayFromBottom(!near);
  }, []);
  const jumpToLatest = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
    setAwayFromBottom(false);
  }, []);

  const continueChoice = (message: PersonalMessage, payload: GenUIViewChoiceContinue): boolean => {
    const reject = (reason: string): false => { setChoiceDraftStatus(reason); return false; };
    if (message.role !== 'assistant' || message.botId !== bot.id || payload.messageId !== message.id || payload.viewVersion !== 1 ||
      !choiceSourceIsLatest(message.id)) return reject('This answer card is no longer current. Use the newest response.');
    const parsed = parseGenUIViewFence(message.text);
    if (parsed.state !== 'valid' || JSON.stringify(parsed.spec) !== JSON.stringify(payload.viewSpec) || payload.viewId !== `${message.id}:${parsed.spec.id}`)
      return reject('This answer card has changed. Use the newest response.');
    const block = parsed.spec.blocks.find(candidate => candidate.id === payload.blockId);
    if (!block || block.type !== 'choice' || block.mode !== payload.selectionMode)
      return reject('This answer card is invalid. Choose from the current response.');
    const optionIds = payload.selected.map(option => option.optionId);
    const source: PersonalChoiceSource = { messageId: message.id, viewId: payload.viewId, blockId: block.id, optionIds, botRevision: bot.revision };
    const expectedSelection = block.options.filter(option => optionIds.includes(option.id)).map(option => ({ optionId: option.id, label: option.label, ...(option.actionText === undefined ? {} : { actionText: option.actionText }) }));
    if (JSON.stringify(expectedSelection) !== JSON.stringify(payload.selected))
      return reject('The selected answer no longer matches this card. Choose again.');
    const text = validateChoiceDraft(message.text, source, bot.revision);
    if (text === null) return reject('This answer card is stale or invalid. Choose from the newest response.');
    if (draft !== '' || attached.files.length > 0 || attached.busy)
      return reject('Clear the composer and remove attached files before preparing this answer.');
    if (working) return reject('Wait for the current turn to finish before preparing this answer.');
    setDraft(text);
    setChoiceDraftSource(source);
    setChoiceDraftStatus('Choice prepared in the composer. Review it and use Send to continue.');
    areaRef.current?.focus();
    return true;
  };

  const send = (): void => {
    const text = draft.trim() || (attached.files.length ? 'Please analyze the attached files.' : '');
    if (text === '' || working || attached.busy) return;
    if (choiceDraftSource) {
      const sourceMessage = messages.find(message => message.id === choiceDraftSource.messageId && message.botId === bot.id);
      const expected = sourceMessage && choiceSourceIsLatest(sourceMessage.id) ? validateChoiceDraft(sourceMessage.text, choiceDraftSource, bot.revision) : null;
      if (expected === null || expected !== draft) {
        setChoiceDraftStatus('This answer is no longer current. Keep the text as a regular message or choose from the newest response.');
        return;
      }
    }
    const captured = reportContext;
    const admitted = onSend(text, undefined, attached.files, captured?.ref, choiceDraftSource ?? undefined);
    if (!admitted) return;
    setReportSelection(current => afterReportContextAdmission(current, captured, true));
    setDraft('');
    setChoiceDraftSource(null); setChoiceDraftStatus(null);
    attached.clear();
  };

  const retry = (p: PendingMessage): void => {
    onSend(p.text, p.clientRequestId, p.attachments, reportContextForRetry(p.reportContext), p.choiceSource);
  };

  const rowActions = React.useRef({ continueChoice, onReact, onDeliver });
  rowActions.current = { continueChoice, onReact, onDeliver };
  const choicesBlocked = working || draft !== '' || attached.files.length > 0 || attached.busy;
  const history = React.useMemo(() => <HistoryWindow chatId={bot.id} rows={messages} scrollRef={scrollRef} renderRow={m => (
    <React.Fragment key={m.id}>
      <MessageRow onFollowUpDraft={text=>{setChoiceDraftSource(null);setChoiceDraftStatus(null);setDraft(value=>value?value+'\n'+text:text);areaRef.current?.focus();}}
        onChoiceContinue={payload=>rowActions.current.continueChoice(m,payload)} choiceDisabled={choicesBlocked || !choiceSourceIsLatest(m.id)}
        onDiscuss={context=>{setReportSelection({context,keepDiscussing:false});setDraft(value=>value||'Help me understand this report, including its evidence and limitations.');areaRef.current?.focus();}}
        message={m} sources={m.turnId != null ? turnVerifiedSources(turnById.get(m.turnId)) : undefined}
        accent={PERSONAL_BOT_COLOR_HEX[bot.color]} recipientName={bot.name}
        onReact={(id,emoji)=>rowActions.current.onReact(id,emoji)} deliverChannels={m.localOnlyHistory ? [] : deliverChannels} onDeliver={(id,channel)=>rowActions.current.onDeliver(id,channel)}/>
      {m.role === 'user' && endedWithout.has(m.id) && <TurnOutcome turn={endedWithout.get(m.id)!} hasReply={replyTurnIds.has(endedWithout.get(m.id)!.id)}/>}
      {m.role === 'assistant' && m.turnId != null && <ActivitySummary turn={turnById.get(m.turnId)}/>}
    </React.Fragment>
  )}/>, [messages, turnById, endedWithout, replyTurnIds, choicesBlocked, bot.id, bot.color, bot.name, deliverChannels]);

  return (
    <div className="pm-conv">
      <header className="pm-conv-head">
        <div className="pm-head-meta">
          <div className="pm-head-name">{bot.name}</div>
          <div className="pm-head-sub muted small">
            {personalEngineLabel(bot)}
            {stateReason !== null ? ` — ${stateReason}` : ''}
            {' · '}
            <button type="button" className="pm-head-policy" onClick={() => onOpenManage(true)} aria-label={`Saved permission: ${permissionLabel(bot.permissionPolicy)}. Manage permissions`} title="Open this bot’s saved permission setting">{permissionLabel(bot.permissionPolicy)}</button>
          </div>
        </div>
        <span className={stateClass(state)}><span className="pm-state-dot" aria-hidden="true" />{STATE_LABEL[state]}</span>
        <button type="button" className="btn pm-head-btn" data-trigger-key="pm-connect-trigger" onClick={onOpenConnect} aria-label="Mobile Access">
          <Icon name="globe" size={14} />
          <span className="pm-head-btn-label">Mobile Access</span>
        </button>
        <button type="button" className="btn pm-head-btn" data-trigger-key="pm-tasks-trigger" onClick={onOpenTasks} aria-label={`${bot.name} scheduled tasks`}>
          <Icon name="activity" size={14} />
          <span className="pm-head-btn-label">Tasks{enabledTasks.length > 0 ? ` (${enabledTasks.length})` : ''}</span>
        </button>
        <button type="button" className="btn pm-head-btn" onClick={() => onOpenManage(false)} aria-label={`Manage ${bot.name}`}>
          <Icon name="kebab" size={14} />
        </button>
      </header>

      {/* The bot's living presence: the full canonical robot at its desk. */}
      <div className="pm-presence">
        <PersonalBotHero name={bot.name} color={bot.color} state={state} feedback={feedback} className="pm-presence-char" />
      </div>

      <div className="pm-scroll scroll-quiet" ref={scrollRef} onScroll={onScroll} tabIndex={0} role="region" aria-label="Conversation history. Use arrow keys or Page Up and Page Down to read earlier messages.">
        {messages.length === 0 && pendingRows.length === 0 && activeTurn === null && (
          <div className="pm-conv-empty">
            <p className="muted">Say hello — {bot.name} keeps this conversation between the two of you.</p>
            <div className="pm-suggest">
              <button type="button" className="pm-suggest-chip" onClick={() => setDraft('What can you do?')}>What can you do?</button>
              {bot.connectorIds.includes('gmail') && onOpenPlugins && <button type="button" className="pm-suggest-chip" onClick={onOpenPlugins}>{t.plugins} · Gmail</button>}
              {bot.connectorIds.includes('github') && <button type="button" className="pm-suggest-chip" onClick={() => setDraft('GitHub issues for ')}>GitHub issues</button>}
            </div>
          </div>
        )}
        {bot.legacyModelContextReset && <p role="note" className="muted small">{t.legacyChatContext}</p>}
        {detail.history?.before && <button type="button" className="btn pm-history-earlier" onClick={() => { nearBottomRef.current = false; onLoadEarlier(); }}>Load earlier messages · تحميل رسائل أقدم</button>}
        {detail.history && <span className="muted small" role="note">{messages.length} of {detail.history.total} messages loaded. Browser Find covers visible messages.</span>}
        {history}
        {pendingRows.map(p => <div key={p.clientRequestId} className="pm-msg pm-msg-user" data-client-request-id={p.clientRequestId}>
          <BidiText text={p.text}/>{p.attachments?.length ? <AttachmentLabels files={p.attachments} botId={p.botId}/> : null}
          <span role="status" className="muted small">{p.status === 'failed' ? 'Not confirmed · ' + p.error : p.status === 'stopping' ? 'Stopping…' : p.status === 'accepted' ? 'Accepted · updating conversation…' : 'Sending…'}</span>
          {p.status === 'failed' && <>{p.reportContext&&<span className="muted small" role="note">Bound to Studio report job {p.reportContext.jobId}; Retry keeps this source.</span>}<button type="button" className="btn" onClick={() => retry(p)}>Retry message</button></>}
        </div>)}
        {pending.filter(p => p.status === 'failed' && pendingMatch(p, detail) && !detail.turns.some(t => t.id === p.turnId && t.finishedAt !== null)).map(p => <div key={p.clientRequestId} role="alert" className="muted small">{p.error} {p.reportContext&&<span>Bound to Studio report job {p.reportContext.jobId}; Retry keeps this source. </span>}<button type="button" className="btn" onClick={() => retry(p)}>Retry message</button></div>)}
        {detail.persistence && detail.persistence !== 'saved' && <p role="status" className="muted small">{detail.persistence === 'failed' ? 'Changes are not saved yet. Saving will retry automatically.' : 'Saving changes…'}</p>}
        {activeTurn !== null && (
          <div className="pm-turn" aria-live="polite">
            {/* Passive live status: derived from the same persisted turn
             * signals the activity row uses — never writes into the turn. */}
            {!showTyping && <LiveStatus signals={liveSignals!} t={t} />}
            {/* The original message bubble owns model waiting in both progress modes. */}
            {showTyping && (
              <div className="pm-typing" role="status">
                <span className="pm-typing-label">{t.liveWaiting === en.liveWaiting ? 'MuxBot is typing' : t.liveWaiting}</span>
                <span className="pm-typing-dots" aria-hidden="true"><span /><span /><span /></span>
              </div>
            )}
            <PmActivity turn={activeTurn} />
            {activeTurn.pendingApproval !== null && (
              <div className="pm-approval" role="group" aria-label="Approval needed">
                <div className="pm-approval-title">
                  <Icon name="shield" size={14} /> {activeTurn.pendingApproval.title}
                </div>
                {activeTurn.pendingApproval.detail !== '' && (
                  <p className="muted small pm-approval-detail">{activeTurn.pendingApproval.detail}</p>
                )}
                <div className="pm-approval-actions">
                  {activeTurn.pendingApproval.choices.map((c) => (
                    <Button key={c.id} variant={c.id === 'approve' || c.id === 'allow' ? 'primary' : 'default'} onClick={() => onDecide(activeTurn.pendingApproval!.approvalId, c.id)}>
                      {c.label}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {activeDelta !== '' && (
              <div className="pm-msg pm-msg-assistant">
                <RichResponse text={activeDelta} messageId={activeTurn.id} streaming sources={turnVerifiedSources(activeTurn)} />
              </div>
            )}
          </div>
        )}
      </div>

      {awayFromBottom && (
        <button type="button" className="pm-jump" onClick={jumpToLatest} aria-label="Jump to latest">
          <Icon name="chevron-down" size={13} /> Latest
        </button>
      )}

      <footer className="pm-composer" onDragOver={e=>{if(e.dataTransfer.types.includes("Files"))e.preventDefault();}} onDrop={working ? e=>e.preventDefault() : attached.onDrop}>
        {attached.shelf}
        {choiceDraftSource && <div className="pm-choice-draft" role="status"><span>{choiceDraftStatus ?? 'Choice prepared from the latest response. Review it and use Send to continue.'}</span><button type="button" className="btn" onClick={()=>{setChoiceDraftSource(null);setChoiceDraftStatus(null);}}>Clear choice binding</button></div>}
        {choiceDraftStatus && !choiceDraftSource && <p className="muted small" role="status">{choiceDraftStatus}</p>}
        {reportContext&&<ReportContextControls context={reportContext} keepDiscussing={reportSelection.keepDiscussing} onKeepDiscussingChange={enabled=>setReportSelection(current=>({...current,keepDiscussing:enabled}))} onClear={()=>setReportSelection(EMPTY_REPORT_CONTEXT_SELECTION)} />}
        <div className="pm-composer-box">
          {!working && attached.picker}
          <textarea
            onPaste={working ? undefined : attached.onPaste}
            className="pm-input"
            ref={areaRef}
            dir="auto"
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            rows={1}
            placeholder={working ? `${bot.name} is working…` : `Message ${bot.name}…`}
            value={draft}
            disabled={working}
            onChange={(e) => {
              const next = e.target.value;
              if (choiceDraftSource && next !== draft) { setChoiceDraftSource(null); setChoiceDraftStatus('Edited choice text will be sent as a regular message.'); }
              setDraft(next);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                send();
              }
            }}
            aria-label={`Message ${bot.name}`}
          />
          {working ? (
            <button type="button" className="btn btn-primary pm-send pm-stop" onClick={onStop} disabled={state === 'stopping'} aria-label={state === 'stopping' ? 'Stopping' : 'Stop'} title="Stop the current task">
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button type="button" className="btn btn-primary pm-send" disabled={attached.busy || (draft.trim() === '' && attached.files.length === 0)} onClick={send} aria-label="Send">
              <Icon name="send" size={14} />
            </button>
          )}
        </div>
        <div className="pm-composer-help">
          {bot.workspace !== null && <span className="muted small pm-composer-hint">Workspace: {bot.workspace.label}</span>}
          <details className="pm-help-disclosure"><summary>About attachments</summary><p>Images up to 5 MiB · UTF-8 text/code up to 256 KiB · up to 4 files / 8 MiB · qualified PDF text only, no OCR. Files are shared with the selected engine only when you send.</p></details>
        </div>
      </footer>
    </div>
  );
}

/** Map the persisted turn's own signals onto the shared live projection —
 * running receipts/progress, pending approval, arriving answer text. Display
 * only; nothing here feeds back into the turn record. */
function personalLiveSignals(turn: PersonalTurn, delta: string): LiveSignals {
  const steps = activitySteps(turn);
  const runningReceipt = [...turn.toolReceipts].reverse().find(
    (r) => r.state === 'running' && r.title !== 'Finishing up' && r.title !== 'Capability summary',
  );
  const runningStep = runningReceipt === undefined
    ? [...turn.progress].reverse().find(
        (p) => p.state === 'running' && p.label !== 'MuxBot is typing…' && p.label !== 'Finishing up',
      )
    : undefined;
  const doneSteps = steps.filter((s) => s.state === 'done');
  const totalSources = turnVerifiedSources(turn).length;
  const latestQueryStep = [...steps].reverse().find((s) => typeof s.query === 'string' && s.query.length > 0);
  const runningFacts = runningReceipt !== undefined
    ? extractToolReceiptFacts({
        kind: runningReceipt.kind,
        title: runningReceipt.title,
        state: runningReceipt.state,
        output: runningReceipt.output,
        command: runningReceipt.command,
        files: runningReceipt.files,
        detail: runningReceipt.detail,
      })
    : null;

  let toolDetail: string | null = null;
  if (turn.pendingApproval !== null) {
    toolDetail = turn.pendingApproval.title;
  } else if (runningReceipt !== undefined || runningStep !== undefined) {
    const stepNum = doneSteps.length + 1;
    const q = runningFacts?.query ?? latestQueryStep?.query ?? null;
    const parts: string[] = [];
    if (q !== null) parts.push(`"${q.slice(0, 56)}"`);
    if (steps.length > 1) parts.push(`step ${stepNum}`);
    if (totalSources > 0) parts.push(`${totalSources} ${totalSources === 1 ? 'source' : 'sources'} found`);
    toolDetail = parts.length > 0 ? parts.join(' · ') : null;
  } else if (doneSteps.length > 0) {
    const parts = [`${doneSteps.length} ${doneSteps.length === 1 ? 'step' : 'steps'} completed`];
    if (totalSources > 0) parts.push(`${totalSources} ${totalSources === 1 ? 'source' : 'sources'} delivered`);
    toolDetail = parts.join(' · ');
  }

  return {
    active: true, // caller renders this only for unfinished turns
    streamingText: delta.length > 0,
    toolTitle: runningReceipt !== undefined || runningStep !== undefined
      ? activityLabel(runningReceipt, runningStep?.label)
      : null,
    toolDetail,
    // Filtered internal progress ("MuxBot is typing…") still proves the run is
    // alive, so a plain chat advances from "Request received" to "working on
    // it" instead of looking frozen while the model thinks.
    toolsSeen: Math.max(
      steps.length,
      turn.progress.some(
        (p) => p.state === 'running' && (p.label === 'MuxBot is typing…' || p.label === 'Finishing up'),
      ) ? 1 : 0,
    ),
    toolsCompleted: doneSteps.length,
    sourcesFound: totalSources,
    approvalPending: turn.pendingApproval !== null,
  };
}

/** One human-readable label for the engine's current activity — raw tool ids
 * (web_search) and command lines never surface in the conversation. */
function activityLabel(receipt: PersonalToolReceipt | undefined, progressLabel: string | undefined): string {
  // Trusted structured facts first — receipt titles embed free-text queries
  // ("report top source"), so free-text matching must not outrank evidence.
  const tool = receipt?.detail?.tool ?? '';
  const connector = (receipt?.detail?.connector ?? '').toLowerCase();
  if (tool === 'web_search') return 'Searching the web';
  if (tool === 'web_fetch' || tool === 'feed_read' || tool === 'scholar_lookup') return 'Reading sources';
  if (tool === 'web_research') return 'Researching the web';
  if (/^(github|repo|issue)_/.test(tool) || connector === 'github' || connector === 'github workspace') return 'Checking GitHub';
  if (/^mail_/.test(tool) || /mail|gmail|outlook/.test(connector)) return 'Checking mail';
  if (/^drive_/.test(tool) || connector === 'drive' || connector === 'google drive') {
    if (/_delete|purge/.test(tool)) return 'Permanently deleting from Google Drive';
    if (/trash/.test(tool)) return 'Moving a file to Drive Trash';
    if (/restore/.test(tool)) return 'Restoring a Drive file';
    if (/upload/.test(tool)) return 'Uploading to Google Drive';
    if (/create/.test(tool)) return 'Creating in Google Drive';
    if (/append|update/.test(tool)) return 'Writing to Google Drive';
    if (/rename|move|copy/.test(tool)) return 'Organizing Google Drive';
    if (/export|download|_get|read/.test(tool)) return 'Reading a Drive document';
    if (/search/.test(tool)) return 'Searching Google Drive';
    return 'Checking Google Drive';
  }
  if (/^file_/.test(tool) || connector === 'local tools') return 'Working with files';
  const s = `${receipt?.kind ?? ''} ${receipt?.title ?? ''} ${progressLabel ?? ''}`.toLowerCase();
  if (/finish|finaliz|settle|wrap/.test(s)) return 'Finishing up';
  if (/mail|gmail|outlook|inbox/.test(s)) return 'Checking mail';
  if (/\bgithub\b|\bissues?\b|\bpull\s+request|\brepos?\b|\bcommits?\b/.test(s)) return 'Checking GitHub';
  if (/file_delete|permanent/.test(s)) return 'Permanently deleting from Google Drive';
  if (/file_trash|trash/.test(s)) return 'Moving a file to Drive Trash';
  if (/file_restore|restore/.test(s)) return 'Restoring a Drive file';
  if (/file_upload|upload/.test(s)) return 'Uploading to Google Drive';
  if (/file_create|folder_create|create/.test(s)) return 'Creating in Google Drive';
  if (/doc_append|sheet_append|file_update_media|append|write initial/.test(s)) return 'Writing to Google Drive';
  if (/file_rename|file_move|rename|move/.test(s)) return 'Organizing Google Drive';
  if (/file_export|file_download|file_get|read document|read file/.test(s)) return 'Reading a Drive document';
  if (/files_search|drive[\w ]*search|search[\w ]*drive/.test(s)) return 'Searching Google Drive';
  if (/google drive|files_list|drive/.test(s)) return 'Checking Google Drive';
  if (/search|web|google|bing|ddg|brave|lookup/.test(s)) return 'Searching the web';
  if (/fetch|read|page|url|http|crawl|article|site|visit|open/.test(s)) return 'Reading sources';
  if (/review|evidence|assess/.test(s)) return 'Reviewing the evidence';
  if (/plan/.test(s)) return 'Planning';
  if (/terminal|command|shell|exec|powershell|cmd|script/.test(s)) return 'Running a command';
  if (/file|folder|dir|edit|write|move|delete|copy/.test(s)) return 'Working with files';
  if (/capability|tool/.test(s)) return 'Using a capability';
  return 'Working';
}

const PAST_LABEL: Readonly<Record<string, string>> = {
  'Searching the web': 'Searched the web',
  'Reading sources': 'Read sources',
  'Researching the web': 'Researched the web',
  'Reviewing the evidence': 'Reviewed the evidence',
  'Checking mail': 'Checked mail',
  'Checking GitHub': 'Checked GitHub',
  'Permanently deleting from Google Drive': 'Permanently deleted from Google Drive',
  'Moving a file to Drive Trash': 'Moved a file to Drive Trash',
  'Restoring a Drive file': 'Restored a Drive file',
  'Uploading to Google Drive': 'Uploaded to Google Drive',
  'Creating in Google Drive': 'Created in Google Drive',
  'Writing to Google Drive': 'Wrote to Google Drive',
  'Organizing Google Drive': 'Organized Google Drive',
  'Reading a Drive document': 'Read a Drive document',
  'Searching Google Drive': 'Searched Google Drive',
  'Checking Google Drive': 'Checked Google Drive',
  Planning: 'Planned',
  'Running a command': 'Ran a command',
  'Working with files': 'Worked with files',
  'Using a capability': 'Used a capability',
  'Finishing up': 'Finished',
  Working: 'Worked',
};

interface ActivityStep {
  readonly at: string;
  readonly key: string;
  readonly title: string;
  readonly state: 'running' | 'done' | 'failed';
  readonly detail?: PersonalToolReceipt['detail'];
  readonly query?: string | null;
  readonly sources?: readonly VerifiedToolSource[];
  readonly urlsUnavailable?: boolean;
}

function receiptState(s: string): ActivityStep['state'] {
  return s === 'running' ? 'running' : s === 'completed' || s === 'done' ? 'done' : 'failed';
}

const STEP_NAME: Readonly<Record<string, string>> = {
  'Searching the web': 'Search',
  'Reading sources': 'Read a source',
  'Checking mail': 'Mail check',
  'Checking GitHub': 'GitHub check',
  Planning: 'Plan',
  'Running a command': 'Command',
  'Working with files': 'File work',
  'Using a capability': 'Capability',
  'Finishing up': 'Finishing up',
  Working: 'Step',
};

/** One humanized step row per real tool call. Receipts arrive as
 * running→terminal event pairs sharing kind+title — collapse each pair into a
 * single step carrying the terminal state and extracted query/sources.
 * Internal settle/timing receipts ('Finishing up', 'Capability summary') do
 * not inflate user-facing tool step counts. Raw ids never surface. */
function activitySteps(turn: PersonalTurn): ActivityStep[] {
  const receiptAts = new Set(turn.toolReceipts.map((r) => r.at));
  const calls: {
    key: string;
    state: ActivityStep['state'];
    at: string;
    rawTitle: string;
    kind: string;
    output?: string;
    command?: string;
    files?: readonly string[];
    detail?: PersonalToolReceipt['detail'];
  }[] = [];
  const receipts = turn.toolReceipts;
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i]!;
    if (r.title === 'Capability summary' || r.title === 'Finishing up') continue;
    const n = receipts[i + 1];
    if (r.state === 'running' && n !== undefined && n.title === r.title && n.kind === r.kind && n.state !== 'running') {
      calls.push({
        key: activityLabel(r, undefined),
        state: n.state === 'failed' || n.state === 'error' ? 'failed' : 'done',
        at: n.at,
        rawTitle: n.title || r.title,
        kind: n.kind || r.kind,
        output: n.output ?? r.output,
        command: n.command ?? r.command,
        files: n.files ?? r.files,
        detail: n.detail ?? r.detail,
      });
      i++;
    } else {
      calls.push({
        key: activityLabel(r, undefined),
        state: receiptState(r.state),
        at: r.at,
        rawTitle: r.title,
        kind: r.kind,
        output: r.output,
        command: r.command,
        files: r.files,
        detail: r.detail,
      });
    }
  }
  const totals = new Map<string, number>();
  for (const c of calls) totals.set(c.key, (totals.get(c.key) ?? 0) + 1);
  const seen = new Map<string, number>();
  const steps: ActivityStep[] = calls.map((c, callIdx) => {
    const idx = (seen.get(c.key) ?? 0) + 1;
    seen.set(c.key, idx);
    const facts = extractToolReceiptFacts(
      {
        kind: c.kind,
        title: c.rawTitle,
        state: c.state === 'done' ? 'completed' : c.state,
        output: c.output,
        command: c.command,
        files: c.files,
        detail: c.detail,
      },
      `${turn.id}:s${callIdx + 1}`,
    );
    let title: string;
    if (c.detail?.connector !== undefined && c.detail.action !== undefined) {
      const base = `${c.detail.connector} — ${c.detail.action}`;
      title =
        facts.query !== null
          ? `${base} — "${facts.query}"${facts.sources.length > 0 ? ` · ${facts.sources.length} ${facts.sources.length === 1 ? 'source' : 'sources'}` : ''}`
          : base;
    } else {
      const named = STEP_NAME[c.key] ?? c.key;
      const numbered = totals.get(c.key)! > 1 && c.key !== 'Finishing up' && c.detail === undefined;
      const prefix = numbered ? `${named} ${idx}` : named;
      if (facts.query !== null) {
        title = `${prefix} — "${facts.query}"${facts.sources.length > 0 ? ` · ${facts.sources.length} ${facts.sources.length === 1 ? 'source' : 'sources'}` : c.state === 'done' ? ' · 0 sources' : ''}`;
      } else if (facts.sources.length > 0) {
        const domains = [...new Set(facts.sources.map((s) => s.domain))].slice(0, 3).join(', ');
        title = `${prefix} — ${domains} (${facts.sources.length} ${facts.sources.length === 1 ? 'source' : 'sources'})`;
      } else if (c.command) {
        title = `${prefix} — ${c.command.slice(0, 60)}`;
      } else if (c.files && c.files.length > 0) {
        title = `${prefix} — ${c.files.slice(0, 2).join(', ')}`;
      } else {
        title = prefix;
      }
    }
    return {
      at: c.at,
      key: c.key,
      title,
      state: c.state,
      detail: c.detail,
      ...(facts.query !== null ? { query: facts.query } : {}),
      ...(facts.sources.length > 0 ? { sources: facts.sources } : {}),
      ...(facts.urlsUnavailable ? { urlsUnavailable: true } : {}),
    };
  });
  for (const p of turn.progress) {
    if (p.label === 'MuxBot is typing…' || p.label === 'Finishing up' || receiptAts.has(p.at)) continue;
    // If real tool receipts already exist, skip coarse "Working…" progress placeholders
    // so they never duplicate the real tool steps.
    if (calls.length > 0 && (p.label === 'Working…' || RESEARCH_PHASE_UI_RE.test(p.label))) continue;
    steps.push({ at: p.at, key: p.label, title: activityLabel(undefined, p.label), state: p.state === 'running' ? 'running' : 'done' });
  }
  steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return steps;
}

/** Deep-research phase banners pushed into turn.progress for the live status
 * line — filtered from the step list once real per-op receipts exist so the
 * expanded activity shows queries/sources, not duplicated phase rows. */
const RESEARCH_PHASE_UI_RE = /^(?:planning the research|searching the web|reading sources|reviewing the evidence)/i;

/** Deduplicated verified tool sources across a turn — passed to RichResponse
 * so links backed by actual tool results are marked as verified references
 * while model-written links remain explicitly unverified. */
function turnVerifiedSources(
  turn: PersonalTurn | undefined,
): NonNullable<import('@muse-code-desktop/shared-contracts').ToolActivity['sources']> {
  if (turn === undefined) return [];
  const seen = new Map<string, { id: string; url: string; title?: string }>();
  for (const step of activitySteps(turn)) {
    for (const s of step.sources ?? []) {
      if (!seen.has(s.url)) {
        seen.set(s.url, {
          id: `${seen.size + 1}`,
          url: s.url,
          ...(s.title !== null ? { title: s.title } : {}),
        });
      }
    }
  }
  return [...seen.values()];
}

function stepStateLabel(s: ActivityStep['state']): string {
  return s === 'running' ? 'running' : s === 'done' ? 'done' : 'failed';
}

/** Trusted execution facts beneath a step title — only fields the host or
 * structured tool output actually recorded; nothing is fabricated for
 * undetailed receipts. */
function StepEvidence({
  detail,
  query,
  sources = [],
  urlsUnavailable = false,
}: {
  readonly detail?: PersonalToolReceipt['detail'];
  readonly query?: string | null;
  readonly sources?: readonly VerifiedToolSource[];
  readonly urlsUnavailable?: boolean;
}): JSX.Element {
  const url = detail?.url !== undefined ? safeRichUrl(detail.url) ?? undefined : undefined;
  const extraSources = url !== undefined ? sources.filter((s) => s.url !== url) : sources;
  return (
    <dl className="pm-activity-detail">
      {query !== undefined && query !== null && (
        <div>
          <dt>Query</dt>
          <dd dir="auto">{query}</dd>
        </div>
      )}
      {detail?.repo !== undefined && <div><dt>Source</dt><dd><code dir="ltr">{detail.repo}</code></dd></div>}
      {detail?.file !== undefined && <div><dt>File</dt><dd><code dir="ltr">{detail.file}</code></dd></div>}
      {detail?.account !== undefined && (
        <div>
          <dt>Account</dt>
          <dd>
            <code dir="ltr">{detail.account}</code>
            {detail.authenticated === true ? ' · authenticated connector' : detail.authenticated === false ? ' · not verified' : ''}
          </dd>
        </div>
      )}
      {detail?.tool !== undefined && <div><dt>Tool</dt><dd><code dir="ltr">{detail.tool}</code></dd></div>}
      {detail?.approval !== undefined && <div><dt>Approval</dt><dd>{detail.approval}</dd></div>}
      {detail?.truncated === true && <div><dt>Result</dt><dd>Bounded — the connector truncated the response</dd></div>}
      {url !== undefined && (
        <div>
          <dt>Link</dt>
          <dd>
            <a href={url} onClick={(e) => { e.preventDefault(); void window.museCode.openExternal(url).catch(() => undefined); }}>{url}</a>
            {' · '}
            <span className="muted small">Fetched &amp; read</span>
          </dd>
        </div>
      )}
      {extraSources.length > 0 && (
        <div>
          <dt>Sources</dt>
          <dd>
            <ul className="pm-source-list" aria-label="Verified tool sources">
              {extraSources.slice(0, 8).map((src) => (
                <li key={src.id} className="pm-source-item">
                  <a
                    href={src.url}
                    dir="auto"
                    className="pm-source-link"
                    onClick={(e) => {
                      e.preventDefault();
                      void window.museCode.openExternal(src.url).catch(() => undefined);
                    }}
                  >
                    {src.title ?? src.url}
                  </a>
                  <span className="pm-source-meta muted small">
                    <code dir="ltr">{src.domain}</code>
                    {' · '}
                    {src.operation}
                    {' · '}
                    {src.mode === 'read' ? 'Fetched & read' : 'Found in search'}
                  </span>
                </li>
              ))}
            </ul>
            {extraSources.length > 8 && (
              <span className="muted small">+{extraSources.length - 8} more verified sources in this step</span>
            )}
          </dd>
        </div>
      )}
      {urlsUnavailable && extraSources.length === 0 && url === undefined && (
        <div>
          <dt>Sources</dt>
          <dd className="muted">Source URLs were not exposed by the provider for this step.</dd>
        </div>
      )}
    </dl>
  );
}

/** Chronological, humanized step list — trusted execution evidence expands
 * under each step when the host recorded it. */
function ActivityDetail({ turn }: { readonly turn: PersonalTurn }): JSX.Element {
  const settled = turn.finishedAt !== null;
  const steps = activitySteps(turn);
  return (
    <ol className="pm-activity-items" tabIndex={0} aria-label="Activity steps">
      {steps.map((s, i) => {
        // A finished turn can't have a genuinely running step — an unpaired
        // 'running' record means the tool was cut off at settle; show it ended.
        const state = settled && s.state === 'running' ? 'done' : s.state;
        const hasEvidence =
          s.detail !== undefined ||
          (s.sources !== undefined && s.sources.length > 0) ||
          (s.query !== undefined && s.query !== null) ||
          s.urlsUnavailable === true;
        return (
          <li key={`s${i}`} className="pm-activity-item">
            <span className={`pm-activity-dot pm-activity-dot-${state}`} aria-hidden="true" />
            <span className="pm-activity-step-body">
              <span className="pm-activity-step-title">{s.title}</span>
              {hasEvidence && (
                <StepEvidence
                  detail={s.detail}
                  query={s.query}
                  sources={s.sources}
                  urlsUnavailable={s.urlsUnavailable}
                />
              )}
            </span>
            <span className={`pm-activity-step-state pm-state-${state}`}>{stepStateLabel(state)}</span>
          </li>
        );
      })}
    </ol>
  );
}

function doneSummaryLabel(turn: PersonalTurn): string {
  const steps = activitySteps(turn);
  const n = steps.length;
  // Dominant activity, not the trailing settle phase.
  const counts = new Map<string, number>();
  for (const s of steps) if (s.key !== 'Finishing up') counts.set(s.key, (counts.get(s.key) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const key = PAST_LABEL[top ?? 'Working'] ?? 'Worked';
  const sourcesCount = turnVerifiedSources(turn).length;
  const sourcesSuffix = sourcesCount > 0 ? ` · ${sourcesCount} source${sourcesCount === 1 ? '' : 's'}` : '';
  return n === 0 ? key : `${key} · ${n} step${n === 1 ? '' : 's'}${sourcesSuffix}`;
}

/** The ONE live activity component for a working turn — a single inline row
 * whose label follows the real tool lifecycle, animated only while a tool is
 * running. Sits in the chat flow (no card chrome); steps expand behind a chevron. */
function PmActivity({ turn }: { readonly turn: PersonalTurn }): JSX.Element | null {
  const steps = activitySteps(turn);
  if (steps.length === 0) return null;
  const live = turn.finishedAt === null;
  const running = [...turn.toolReceipts].reverse().find(
    (r) => r.state === 'running' && r.title !== 'Finishing up' && r.title !== 'Capability summary',
  );
  const runningStep = running === undefined
    ? [...turn.progress].reverse().find(
        (p) => p.state === 'running' && p.label !== 'MuxBot is typing…' && p.label !== 'Finishing up',
      )
    : undefined;
  const isToolRunning = running !== undefined || runningStep !== undefined;
  const sourcesCount = turnVerifiedSources(turn).length;
  const liveLabel = isToolRunning
    ? `${activityLabel(running, runningStep?.label)} · ${steps.length} step${steps.length === 1 ? '' : 's'}${sourcesCount > 0 ? ` · ${sourcesCount} source${sourcesCount === 1 ? '' : 's'}` : ''}`
    : doneSummaryLabel(turn);
  return (
    <details className={live ? 'pm-activity pm-activity-live' : 'pm-activity'}>
      <summary>
        <Icon name="chevron-down" size={12} />
        <span className="pm-activity-label">
          {live ? liveLabel : doneSummaryLabel(turn)}
        </span>
        {live && isToolRunning && (
          <span className="pm-typing-dots" aria-hidden="true"><span /><span /><span /></span>
        )}
      </summary>
      <ActivityDetail turn={turn} />
    </details>
  );
}

/** Settled turns collapse to one muted inline line — the steps stay expandable. */
function ActivitySummary({ turn }: { readonly turn: PersonalTurn | undefined }): JSX.Element | null {
  const [open, setOpen] = React.useState(() => turn ? expandedActivity.has(turn.id) : false);
  if (turn === undefined || activitySteps(turn).length === 0) return null;
  return (
    <details className="pm-activity pm-activity-done" open={open} onToggle={event => { const value = event.currentTarget.open; setOpen(value); if (value) expandedActivity.add(turn.id); else expandedActivity.delete(turn.id); }}>
      <summary>
        <Icon name="chevron-down" size={12} />
        <span className="pm-activity-label muted">{doneSummaryLabel(turn)}</span>
      </summary>
      <ActivityDetail turn={turn} />
    </details>
  );
}

function TurnOutcome({ turn, hasReply }: { turn: PersonalTurn; hasReply: boolean }): JSX.Element {
  if (turn.status === 'cancelled') return <>
    <p className="pm-turn-error pm-turn-stopped muted small" role="status">{hasReply ? 'Stopped — partial reply kept.' : 'Stopped — no reply.'}</p>
    {turn.providerId !== null && turn.providerRunId !== null && <p className="muted small" role="note">Per-turn token usage is unconfirmed; session snapshots may include earlier turns.</p>}
  </>;
  const engine = turn.providerId !== null ? (PERSONAL_PROVIDER_LABEL[turn.providerId as keyof typeof PERSONAL_PROVIDER_LABEL] ?? turn.providerId) : 'MU-1';
  return (
    <p className="pm-turn-error small" role="status">
      No reply · {engine} — {turn.error?.message ?? 'The turn failed.'}
    </p>
  );
}

function MessageRow({ message, sources, accent, recipientName, onReact, deliverChannels = [], onDeliver, onDiscuss, onFollowUpDraft, onChoiceContinue, choiceDisabled }: { onFollowUpDraft?:(text:string)=>void; onChoiceContinue?:import('../../shared/genui-view.js').GenUIViewChoiceContinueHandler; choiceDisabled?:boolean; onDiscuss?:(context:import('../../personal/notices.js').StudioReportContext)=>void; message: PersonalMessage; sources?: import('@muse-code-desktop/shared-contracts').ToolActivity['sources']; accent: string; recipientName:string; onReact: (messageId: string, emoji: string | null) => void; deliverChannels?: readonly { id: 'telegram' | 'whatsapp'; label: string }[]; onDeliver?: (messageId: string, channel: 'telegram' | 'whatsapp') => void }): JSX.Element {
  if (message.role === 'boundary') {
    return (
      <div className="pm-boundary" role="note">
        <span className="pm-boundary-line" />
        <span className="pm-boundary-text muted small">{message.text}</span>
        <span className="pm-boundary-line" />
      </div>
    );
  }
  if (message.role === 'system') {
    if(message.notice?.kind==='studio-report')return <PersonalReportCard notice={message.notice} botId={message.botId} messageId={message.id} recipientName={recipientName} onDiscuss={!message.localOnlyHistory && message.notice.workspaceReadPolicyVersion === 1 ? onDiscuss : undefined}/>;
    if(message.notice?.kind==='coding-completed'||message.notice?.kind==='coding-approval')return <CodingNoticeCard notice={message.notice} botId={message.botId} messageId={message.id}/>;
    if(message.notice?.kind==='file-watch')return <FileWatchNoticeCard notice={message.notice}/>;
    return <p className="muted small pm-system">{message.text}</p>;
  }
  const isUser = message.role === 'user';
  const myReaction = message.reactions?.find((r) => r.actor === 'user')?.emoji ?? null;
  const botReaction = message.reactions?.find((r) => r.actor === 'muxbot')?.emoji ?? null;
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [deliverOpen, setDeliverOpen] = React.useState(false);
  // Deliverable = an assistant result/report with real text, and only when a
  // channel is already paired — otherwise no affordance appears at all.
  const deliverable = !isUser && message.text.trim() !== '' && deliverChannels.length > 0 && onDeliver !== undefined;
  return (
    <div
      className={isUser ? 'pm-msg pm-msg-user' : 'pm-msg pm-msg-assistant'}
      style={{ ['--pm-accent' as never]: accent }}
      onMouseLeave={() => {
        setPickerOpen(false);
        setDeliverOpen(false);
      }}
    >
      <div className="pm-msg-body">
        {message.attachments?.length ? <AttachmentLabels files={message.attachments} botId={message.botId}/> : null}
        {isUser || message.localOnlyHistory ? <BidiText text={message.text}/> : <RichResponse text={message.text} messageId={message.id} streaming={false} sources={sources} onFollowUpDraft={onFollowUpDraft} onChoiceContinue={onChoiceContinue} choiceDisabled={choiceDisabled} />}
      </div>
      <div className="pm-msg-meta">
        {message.taskId != null && <span className="pm-tag muted">task</span>}
        {message.channel !== undefined && (
          <span className="pm-tag muted">{message.channel.channel} · {message.channel.senderLabel}</span>
        )}
        {message.delivery !== undefined && (
          <span className="pm-tag muted" title={`delivered to ${message.delivery.channel}`}>
            {message.delivery.state === 'sent' ? `✓ ${message.delivery.channel}` : message.delivery.state}
          </span>
        )}
        {message.provenance != null && !isUser && (
          <span className="pm-prov muted small">
            {message.provenance.source === 'host'
              ? 'MuxCode · Read-only report'
              : message.provenance.source === 'local'
              ? 'MU-1 · Local'
              : `${message.provenance.providerId ?? 'provider'} · ${message.provenance.modelId ?? ''}`}
          </span>
        )}
        <span className="pm-react-zone">
          <button
            type="button"
            className="pm-react-btn"
            aria-label="React"
            title="React"
            onClick={() => setPickerOpen((o) => !o)}
          >
            <Icon name="thumbs-up" size={12} />
          </button>
          {pickerOpen && (
            <span className="pm-react-picker" role="menu" aria-label="Choose a reaction">
              {PERSONAL_REACTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  className={myReaction === e ? 'pm-react-opt mine' : 'pm-react-opt'}
                  onClick={() => {
                    setPickerOpen(false);
                    onReact(message.id, myReaction === e ? null : e);
                  }}
                >
                  {e}
                </button>
              ))}
            </span>
          )}
        </span>
        {deliverable && (
          <span className="pm-react-zone">
            <button
              type="button"
              className="pm-react-btn"
              aria-label="Send to channel"
              title="Send to a connected channel"
              onClick={() => setDeliverOpen((o) => !o)}
            >
              <Icon name="send" size={12} />
            </button>
            {deliverOpen && (
              <span className="pm-react-picker" role="menu" aria-label="Send to channel">
                {deliverChannels.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="pm-react-opt"
                    onClick={() => {
                      setDeliverOpen(false);
                      onDeliver(message.id, c.id);
                    }}
                  >
                    {c.label}
                  </button>
                ))}
              </span>
            )}
          </span>
        )}
      </div>
      {(myReaction !== null || botReaction !== null) && (
        <span className="pm-reactions" aria-label="Reactions">
          {myReaction !== null && (
            <button type="button" className="pm-reaction mine" title="Your reaction — click to remove" onClick={() => onReact(message.id, null)}>
              {myReaction}
            </button>
          )}
          {botReaction !== null && <span className="pm-reaction bot" title="MuxBot reacted">{botReaction}</span>}
        </span>
      )}
    </div>
  );
}

export function FileWatchNoticeCard({notice}:{notice:FileWatchNotice}):JSX.Element {
  const name=notice.displayName.replace(/[\\/]+/g,'/').split('/').filter(Boolean).at(-1)??'File';
  const local=(value:string):string=>{const d=new Date(value);return Number.isNaN(d.getTime())?value:d.toLocaleString();};
  return <section className="pm-system pm-file-watch-notice" aria-label="File change notice" dir="auto" style={{textAlign:'start',margin:'8px auto',padding:'10px 12px',maxWidth:'78ch',border:'1px solid var(--border)',borderRadius:10,background:'var(--surface-alt, var(--surface))'}}>
    <strong>File changed</strong>
    <p><bdi>{name}</bdi> · {notice.before.size} → {notice.after.size} bytes</p>
    <p>Modified: {local(notice.before.modifiedAt)} → {local(notice.after.modifiedAt)}</p>
    <small className="muted">Metadata only · File contents were not read.</small>
  </section>;
}

// ── Tasks drawer ────────────────────────────────────────────────────────────
export function TasksPanel({
  tasks,
  error,
  onCreate,
  onToggle,
  onReplacePrompt,
  onRun,
  onDelete,
  onWatchCreate,
  onWatchRevoke,
}: {
  readonly tasks: readonly PersonalTask[];
  readonly error: string|null;
  readonly onCreate: (input: { prompt: string; type: PersonalTask['type']; schedule: PersonalTask['schedule'] }) => void;
  readonly onToggle: (taskId: string, enabled: boolean) => void;
  readonly onReplacePrompt?: (taskId: string, prompt: string) => void;
  readonly onRun: (taskId: string) => void;
  readonly onDelete: (taskId: string) => void;
  readonly onWatchCreate: (prompt:string, contentFollowUp?:boolean) => Promise<boolean>;
  readonly onWatchRevoke: (taskId:string) => void;
}): JSX.Element {
  const [prompt, setPrompt] = React.useState('');
  const [type, setType] = React.useState<PersonalTask['type']>('once');
  const [at, setAt] = React.useState('');
  const [every, setEvery] = React.useState(60);
  const [hhmm, setHhmm] = React.useState('09:00');
  const [watchBusy, setWatchBusy] = React.useState(false);
  const [contentFollowUp, setContentFollowUp] = React.useState(false);

  const create = (): void => {
    if (prompt.trim() === '') return;
    let schedule: PersonalTask['schedule'];
    switch (type) {
      case 'once': {
        const ms = Date.parse(at);
        if (Number.isNaN(ms)) return;
        schedule = { kind: 'once', at: new Date(ms).toISOString() };
        break;
      }
      case 'interval':
        schedule = { kind: 'interval', everyMinutes: every };
        break;
      case 'daily':
        schedule = { kind: 'daily', hhmm };
        break;
      case 'watch':
        return;
    }
    onCreate({ prompt: prompt.trim(), type, schedule });
    setPrompt('');
  };
  const createWatch = async ():Promise<void>=>{
    const text=prompt.trim();if(!text||watchBusy)return;
    setWatchBusy(true);
    try{if(await onWatchCreate(text,contentFollowUp))setPrompt('');}
    finally{setWatchBusy(false);}
  };

  return (
    <div className="pm-tasks">
      {error!==null&&<p className="pm-error" role="alert">{error}</p>}
      {tasks.length === 0 && <p className="muted small">No tasks yet. Scheduled work runs while MuxCode is open — or in the background when your General setting allows it.</p>}
      {tasks.map((task) => {
        const watch=task.type==='watch'?(task.watchGrant??undefined):undefined;
        const watchStatus=watch?.state??'permission';
        const watchStatusLabel=watchStatus==='permission'?'Needs file permission':watchStatus==='offline'?'File unavailable':watchStatus==='watching'?'Watching':watchStatus==='paused'?'Paused':watchStatus==='changed'?'File changed':watchStatus==='error'?'Watch error':'Access revoked';
        return <div key={task.id} className="pm-task">
          <div className="pm-task-head">
            <span className={`pm-task-badge ${task.type==='watch'?`pm-task-watch-${watchStatus}`:`pm-task-${task.status}`}`}>{task.type==='watch'?watchStatusLabel:task.status}</span>
            <span className="pm-task-type muted small">{describeSchedule(task)}</span>
            <span style={{ flex: 1 }} />
            <label className="pm-task-toggle">
              <input type="checkbox" checked={task.enabled} disabled={task.type==='watch'&&watch?.state==='revoked'} aria-label={task.type==='watch'?`${task.enabled?'Pause':'Resume'} ${watch?.displayName??'file watch'}`:undefined} onChange={(e) => onToggle(task.id, e.target.checked)} />
              <span className="muted small">{task.type==='watch'?(watch?.state==='revoked'?'Access revoked':task.enabled?'Pause':'Resume'):(task.enabled?'On':'Off')}</span>
            </label>
          </div>
          <p className="pm-task-prompt">{task.prompt}</p>
          {task.localOnlyPrompt && <form onSubmit={event => {
            event.preventDefault();
            const text = new FormData(event.currentTarget).get('replacement');
            if (typeof text === 'string' && text.trim() && text.trim() !== task.prompt) onReplacePrompt?.(task.id, text.trim());
          }}>
            <label>This task has older data whose source could not be verified. Enter new instructions to resume its schedule.
              <textarea className="input" name="replacement" required maxLength={PERSONAL_LIMITS.promptTask} />
            </label>
            <button type="submit" className="btn pm-task-btn">Save instructions</button>
          </form>}
          {watch?.followUp && <p className="muted small">Content follow-up · {watch.followUp.outcome} · {watch.followUp.calls}/{watch.followUp.maxCalls} calls reserved · expires {new Date(watch.followUp.expiresAt).toLocaleTimeString()}. Source claims are not independently verified.</p>}
          {task.type==='watch'&&<p className="muted small">{watch?.displayName??'Needs file permission'}{watch?.size!=null?` · ${watch.size} bytes`:''}{watch?.modifiedAt?` · modified ${new Date(watch.modifiedAt).toLocaleString()}`:''}{watch?.observedAt?` · checked ${new Date(watch.observedAt).toLocaleString()}`:''}{watch?.error?` · ${watch.error}`:''}</p>}
          <div className="pm-task-foot muted small">
            {task.type!=='watch'&&!task.localOnlyPrompt&&task.nextRun !== null && <span>Next: {new Date(task.nextRun).toLocaleString()}</span>}
            {task.lastRun !== null && <span>Last: {new Date(task.lastRun).toLocaleString()}</span>}
            <span style={{ flex: 1 }} />
            {task.type==='watch'&&<button type="button" className="btn pm-task-btn" disabled={!watch||watch.state==='revoked'} onClick={()=>onWatchRevoke(task.id)}>Revoke file access</button>}
            {task.type!=='watch'&&<button type="button" className="btn pm-task-btn" disabled={task.status === 'running' || !task.enabled || !!task.localOnlyPrompt} onClick={() => onRun(task.id)}>Run now</button>}
            <button type="button" className="btn pm-task-btn" disabled={task.status === 'running'} onClick={() => onDelete(task.id)}>
              Delete
            </button>
          </div>
        </div>;
      })}

      <div className="pm-task-new">
        <p className="pm-field-label">New task</p>
        <textarea
          className="input"
          rows={2}
          placeholder="e.g. Check this project and tell me if tests fail."
          value={prompt}
          maxLength={4096}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <div className="pm-task-grid">
          <select className="input" value={type} onChange={(e) => setType(e.target.value as PersonalTask['type'])} aria-label="Task type">
            <option value="once">One time</option>
            <option value="interval">Every N minutes</option>
            <option value="daily">Daily</option>
            <option value="watch">Watch a file</option>
          </select>
          {type === 'once' && (
            <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} aria-label="Run at" />
          )}
          {type === 'interval' && (
            <label className="pm-task-inline muted small">
              Every
              <input className="input" type="number" min={5} max={10080} value={every} onChange={(e) => setEvery(parseInt(e.target.value, 10) || 60)} aria-label="Interval minutes" />
              min
            </label>
          )}
          {type === 'daily' && (
            <input className="input" type="time" value={hhmm} onChange={(e) => setHhmm(e.target.value)} aria-label="Daily time" />
          )}
        </div>
        {type==='watch'?<><label className="muted small"><input type="checkbox" checked={contentFollowUp} onChange={e=>setContentFollowUp(e.target.checked)}/> Allow exact-file content summaries</label><p className="muted small">{contentFollowUp ? 'Permission: read this selected text file (up to 16 KiB) and send its contents to this bot’s Muse connection for up to 3 follow-ups. First check after 90 seconds, then changed content only. Expires in 30 minutes. No tools, actions, or external messages. Pause or revoke at any time.' : 'Metadata only: file contents are never sent to a model.'} The watch runs while the MuxCode host is running; Eco is not required.</p><Button variant="primary" onClick={()=>void createWatch()} disabled={prompt.trim()===''||watchBusy}>{watchBusy?'Choosing file…':contentFollowUp?'Choose file and authorize follow-ups':'Choose file and start watch'}</Button></>:<Button variant="primary" onClick={create} disabled={prompt.trim() === ''}>Add task</Button>}
      </div>
    </div>
  );
}

function describeSchedule(task: PersonalTask): string {
  switch (task.schedule.kind) {
    case 'once':
      return `Once · ${new Date(task.schedule.at).toLocaleString()}`;
    case 'interval':
      return `Every ${task.schedule.everyMinutes} min`;
    case 'daily':
      return `Daily · ${task.schedule.hhmm}`;
    case 'watch': {
      const grant=task.watchGrant;
      return grant?.displayName?`File · ${grant.displayName}`:'File permission required';
    }
  }
}

// ── Manage dialog ───────────────────────────────────────────────────────────
function ManageDialog({
  detail,
  catalog,
  error,
  focusPermission,
  onClose,
  onUpdate,
  onArchive,
  onDelete,
  onOpenPlugins,
}: {
  readonly detail: NonNullable<PersonalState['detail']>;
  readonly catalog: PersonalState['catalog'];
  readonly error: string | null;
  readonly focusPermission: boolean;
  readonly onClose: () => void;
  /** Resolves true once the update persisted. */
  readonly onUpdate: (patch: Record<string, unknown>) => Promise<boolean>;
  readonly onArchive: () => void;
  readonly onDelete: () => void;
  /** Opens the Plugins page (MuxCode mode) — the only surface that runs
   * account reconnect flows. */
  readonly onOpenPlugins?: () => void;
}): JSX.Element {
  const { bot } = detail;
  const [name, setName] = React.useState(bot.name);
  const [color, setColor] = React.useState<PersonalBotColor>(bot.color);
  const [engineSel, setEngineSel] = React.useState(
    bot.engine.kind === 'local' ? 'local' : `${bot.engine.providerId}:${bot.engine.modelId}`,
  );
  const [permission, setPermission] = React.useState<PersonalPermission>(bot.permissionPolicy);
  const [instructions, setInstructions] = React.useState(bot.instructions);
  const [connectorIds, setConnectorIds] = React.useState<readonly string[]>(bot.connectorIds);
  const [connectorPerms, setConnectorPerms] = React.useState<Record<string, PersonalConnectorAccess>>({ ...(bot.connectorPermissions ?? {}) });
  const [useEco, setUseEco] = React.useState(bot.useEco === true);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!focusPermission) return;
    const frame = requestAnimationFrame(() => document.getElementById('pm-manage-perm')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusPermission]);

  const save = async (): Promise<void> => {
    const patch: Record<string, unknown> = {};
    if (name.trim() !== bot.name) patch.name = name.trim();
    if (color !== bot.color) patch.color = color;
    const currentEngine = bot.engine.kind === 'local' ? 'local' : `${bot.engine.providerId}:${bot.engine.modelId}`;
    if (engineSel !== currentEngine) {
      patch.engine =
        engineSel === 'local'
          ? { kind: 'local' }
          : { kind: 'provider', providerId: engineSel.split(':')[0], modelId: engineSel.split(':').slice(1).join(':') };
    }
    if (permission !== bot.permissionPolicy) patch.permissionPolicy = permission;
    if (instructions !== bot.instructions) patch.instructions = instructions;
    if (JSON.stringify(connectorIds) !== JSON.stringify(bot.connectorIds)) patch.connectorIds = connectorIds;
    if (JSON.stringify(connectorPerms) !== JSON.stringify(bot.connectorPermissions ?? {})) patch.connectorPermissions = connectorPerms;
    // useEco applies to every engine now — provider sessions get the
    // session-scoped Eco MCP surface; local engines run the Eco lane.
    if (useEco !== (bot.useEco === true)) patch.useEco = useEco;
    if (Object.keys(patch).length === 0) return onClose();
    // Close only once the change persisted; a rejected save stays open and
    // says why instead of silently dropping the user's edits.
    setSaving(true);
    const ok = await onUpdate(patch);
    setSaving(false);
    if (ok) onClose();
    else setFailed(true);
  };

  return (
    <Dialog title={`${bot.name} — settings`} triggerKey="pm-manage-trigger" onCancel={onClose} hasUnsavedEdits wide footer={
      <>
        <Button variant="danger" onClick={onDelete}>Delete…</Button>
        <span style={{ flex: 1 }} />
        <Button onClick={onArchive}>Archive</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
      </>
    }>
      <div className="pm-sheet pm-manage">
      {failed && error !== null && <p className="pm-error" role="alert">{error}</p>}
      <Field label="Name" controlId="pm-manage-name">
        <input id="pm-manage-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Color" controlId="pm-manage-color">
        <div className="pm-swatches" role="radiogroup" aria-label="Color">
          {Object.keys(PERSONAL_BOT_COLOR_HEX).map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              className={color === c ? 'pm-swatch active' : 'pm-swatch'}
              style={{ ['--swatch' as never]: PERSONAL_BOT_COLOR_HEX[c as PersonalBotColor] }}
              onClick={() => setColor(c as PersonalBotColor)}
            >
              <span className="pm-swatch-dot" />
            </button>
          ))}
        </div>
      </Field>
      <Field label="Brain" controlId="pm-manage-engine" helper="Switching brain starts a fresh engine session — the boundary is marked in the conversation.">
        <select
          id="pm-manage-engine"
          className="input"
          value={engineSel}
          onChange={(e) => setEngineSel(e.target.value)}
        >
          <option value="local">MU-1 · Local · Free</option>
          {(catalog?.providers ?? [])
            .filter((p) => p.auth.provenance === 'subscription')
            .flatMap((p) =>
              p.models.map((m) => (
                <option key={`${p.providerId}:${m.modelId}`} value={`${p.providerId}:${m.modelId}`}>
                  {p.label} · {m.displayName}
                </option>
              )),
            )}
        </select>
      </Field>
      <Field label="Permissions" controlId="pm-manage-perm">
        <select id="pm-manage-perm" className="input" value={permission} onChange={(e) => setPermission(e.target.value as PersonalPermission)}>
          <option value="ask">Ask each time</option>
          <option value="scoped-auto">Auto in workspace</option>
          {bot.engine.kind === 'local' && <option value="readonly">Read only</option>}
          {bot.engine.kind === 'local' && <option value="full">Full access</option>}
        </select>
      </Field>
      <Field label="Eco for simple tasks" controlId="pm-manage-eco" helper="Bounded helper tools for this bot's chats. Requires Eco enabled in MuxBoost settings — the per-bot switch can only ever narrow, never widen, that global gate.">
        <label className="pm-connector">
          <input
            id="pm-manage-eco"
            type="checkbox"
            checked={useEco}
            onChange={(e) => setUseEco(e.target.checked)}
          />
          <span>Use Eco for this bot</span>
        </label>
      </Field>
      <Field label="Connected apps" controlId="pm-manage-connectors" helper="Accounts connect on the Plugins page; these switches choose what this bot may use.">
        <div className="pm-connectors">
          {(
            [
              { title: 'Apps & accounts', rows: (catalog?.connectors ?? []).filter((c) => c.kind === 'cloud') },
              { title: 'Local tools', rows: (catalog?.connectors ?? []).filter((c) => c.kind === 'local') },
            ] as const
          ).map((group) =>
            group.rows.length === 0 ? null : (
              <React.Fragment key={group.title}>
                <p className="pm-conn-group muted small">{group.title}</p>
                {group.rows.map((c) => {
                  const on = connectorIds.includes(c.id);
                  // A granted-but-disconnected connector must stay checkable —
                  // otherwise the stale grant can never be revoked from this bot.
                  const disabled = !c.connected && !on;
                  const reconnectRequired = c.status === 'needs-attention' && c.attention !== 'probe';
                  // Local tools are installed runtimes, not accounts — label
                  // them Ready/Not installed instead of Connected.
                  const statusLabel = c.kind === 'local'
                    ? c.status === 'ready'
                      ? 'Ready'
                      : 'Not installed'
                    : c.connected
                      ? 'Connected'
                      : c.status === 'needs-attention'
                        ? reconnectRequired
                          ? 'Reconnect required'
                          : 'Connection issue — retrying'
                        : c.status === 'verifying' || c.status === 'verification-pending'
                          ? 'Checking…'
                          : 'Not connected';
                  const stateKind =
                    c.status === 'needs-attention' ? 'attention'
                    : c.connected || c.status === 'ready' ? 'ok'
                    : 'off';
                  return (
                    <div key={c.id} className={on ? 'pm-conn on' : 'pm-conn'}>
                      <label className="pm-conn-main">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={disabled}
                          aria-label={`${c.name} for ${bot.name}`}
                          onChange={(e) =>
                            setConnectorIds(e.target.checked ? [...connectorIds, c.id] : connectorIds.filter((x) => x !== c.id))
                          }
                        />
                        <span className="pm-conn-name">{c.name}</span>
                        <span className="pm-conn-status" data-state={stateKind}>{statusLabel}</span>
                      </label>
                      {reconnectRequired && onOpenPlugins !== undefined && (
                        <button
                          type="button"
                          className="pm-conn-action"
                          onClick={() => {
                            onClose();
                            onOpenPlugins();
                          }}
                        >
                          Reconnect
                        </button>
                      )}
                      {on && c.writable === true && (
                        <select
                          className="input pm-conn-tier"
                          aria-label={`${c.name} access level for ${bot.name}`}
                          value={connectorPerms[c.id] ?? 'read'}
                          onChange={(e) =>
                            setConnectorPerms((p) => ({ ...p, [c.id]: e.target.value as PersonalConnectorAccess }))
                          }
                        >
                          <option value="read">Read only</option>
                          <option value="create">Create &amp; upload</option>
                          <option value="edit">Edit &amp; organize</option>
                          <option value="trash">Trash &amp; restore</option>
                          <option value="delete">Full — incl. permanent delete</option>
                        </select>
                      )}
                    </div>
                  );
                })}
              </React.Fragment>
            ),
          )}
        </div>
      </Field>
      <Field label="Custom instructions" controlId="pm-manage-instructions" helper="Per-bot reply guidance only; does not change tool grants or permissions.">
        <textarea id="pm-manage-instructions" className="input pm-instructions" rows={7} maxLength={8192} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </Field>
      </div>
    </Dialog>
  );
}


// ── Connectivity drawer ────────────────────────────────────────────────────
// One settings surface for everything outside the chat itself: mail pointers
// (managed on the Plugins page — this drawer never duplicates that flow),
// capability toggles, approved file roots, external channels with owner
// pairing, and the background-mode pointer (managed in General settings —
// same rule: no second settings system).
function ConnectivityPanel({
  api,
  catalog,
  bots,
  t,
  onOpenGeneralSettings,
}: {
  readonly api: PersonalState['api'];
  readonly catalog: PersonalState['catalog'];
  readonly bots: readonly PersonalBotRow[];
  readonly t: T;
  readonly onOpenGeneralSettings?: () => void;
}): JSX.Element {
  const [view, setView] = React.useState<PersonalConnectivityView | null>(null);
  const [tgToken, setTgToken] = React.useState('');
  const [tgSetup, setTgSetup] = React.useState(false);

  const [note, setNote] = React.useState<string | null>(null);

  const run = React.useCallback(
    (fn: (a: NonNullable<PersonalState['api']>) => Promise<unknown>, ok?: string) => {
      if (api === null) return;
      void fn(api).then((r) => {
        const res = r as { ok: boolean; value?: unknown; error?: { message: string } };
        if (res.ok) {
          const v = res.value;
          if (v !== undefined && typeof v === 'object' && 'web' in (v as object)) setView(v as PersonalConnectivityView);
          setNote(ok ?? null);
        } else {
          setNote(res.error?.message ?? 'Something went wrong.');
        }
      });
    },
    [api],
  );

  React.useEffect(() => {
    if (api === null) return;
    void api.connectivity().then((r) => {
      if (r.ok) setView(r.value);
    });
    const off = api.onEvent((e) => {
      if (e.type === 'config') void api.connectivity().then((r) => r.ok && setView(r.value));
    });
    return off;
  }, [api]);

  const mail = (catalog?.connectors ?? []).filter((c) => c.id === 'gmail' || c.id === 'outlook');
  const pickFolder = async (): Promise<string | null> => {
    const picker = (window as unknown as { museCode?: { pickFolder?: () => Promise<string | null> } }).museCode?.pickFolder;
    return picker ? picker() : null;
  };


  // Customer-owned bot: no developer service, relay URL or shared token.
  const telegramCard = (cfg: PersonalConnectivityView['channels']['telegram']): JSX.Element => {
    const local = cfg.local ?? null;
    const pending = cfg.pendingPair ?? null;
    const owner = cfg.paired?.label;
    return (
      <div className="pm-channel" key="telegram">
        <div className="pm-channel-head">
          <span className="pm-channel-mark" aria-hidden="true"><TelegramMark /></span>
          <span className="pm-channel-name">Telegram</span>
          <span className={`pm-channel-dot ${cfg.connected && cfg.paired ? 'on' : ''}`} aria-hidden="true" />
          <span className="muted small">
            {local ? `${cfg.connected && owner ? 'Connected as ' : ''}@${local.botUsername} · ${owner ? 'Owner: ' + owner : 'Owner not paired'}` : 'Set up your own bot'}
            {local && owner && (!cfg.enabled || !cfg.connected) ? ' · paused or offline' : ''}
          </span>
        </div>
        <p className="muted small">Text access to the Personal bot you select below, using its existing permissions. MuxCode must be running and this PC awake and online. Closing to the tray follows your General settings.</p>
        <p className="muted small">AI work and files stay on this PC. Chat text travels through Telegram’s cloud; this is not end-to-end encrypted. Use this bot with one MuxCode installation.</p>
        {cfg.lastError && <p className="pm-field-error small" role="status">{cfg.lastError}</p>}
        {!local && (cfg.shared || cfg.transport === 'shared') && <p className="muted small">Your previous shared connection is retained in local data but is inactive. Set up a bot you own to use Mobile Access.</p>}
        {(!local || tgSetup) && <div className="pm-channel-form">
          <p className="small"><strong>1. Create your bot in Telegram</strong></p>
          <p className="muted small">Open the official verified @BotFather in Telegram, send /newbot, then choose a name and unique username. BotFather will give you a token. Anyone with it can control your bot—paste it only below.</p>
          <p className="small"><strong>2. Add the token on this PC</strong></p>
          <div className="pm-channel-row">
            <input className="input pm-secret" type="password" aria-label="Telegram bot token" placeholder="Paste your BotFather token" value={tgToken} onChange={e => setTgToken(e.target.value)} autoComplete="off" spellCheck={false} />
            <Button variant="primary" disabled={tgToken.trim() === ''} onClick={() => {
              const token = tgToken; setTgToken(''); setTgSetup(false);
              run(a => a.channelConnect({channel:'telegram',token}), 'Bot verified. Choose its Personal target, then open the pairing link.');
            }}>{local ? 'Verify and change bot' : 'Set up my bot'}</Button>
            <Button onClick={() => { setTgToken(''); setTgSetup(false); run(a => a.channelLinkCancel({channel:'telegram'}), 'Setup cancelled.'); }}>Cancel setup</Button>
          </div>
          {local && <p className="muted small">Invalid credentials leave your current bot unchanged. A verified replacement retires its local connection and must be paired to the same owner. The old bot remains in Telegram until you delete it through BotFather.</p>}
        </div>}
        {local && <>
          <div className="pm-channel-row">
            <label className="muted small" htmlFor="pm-tg-target">Personal bot</label>
            <select id="pm-tg-target" className="input pm-channel-bot" aria-label="Bound MuxBot" value={cfg.botId ?? ''} onChange={e => run(a => a.channelBot({channel:'telegram',botId:e.target.value || null}))}>
              <option value="">Choose a Personal bot</option>
              {bots.filter(b => b.enabled && !b.archivedAt).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
          {!cfg.paired && !pending && <div className="pm-channel-form">
            <p className="small"><strong>3. Pair your private Telegram account</strong></p>
            <p className="muted small">Open the pairing link, press Start in Telegram, then confirm the account here. The link expires after ten minutes and can be used once.</p>
            <Button variant="primary" onClick={() => run(a => a.channelDeepLink({channel:'telegram'}), 'Press Start in Telegram, then return here to confirm your account.')}>Open pairing link</Button>
            <Button onClick={() => run(a => a.channelLinkCancel({channel:'telegram'}), 'Pairing cancelled.')}>Cancel pairing</Button>
          </div>}
          {pending && <div className="pm-channel-form">
            <p className="small">Confirm this Telegram account: <strong>{pending.label}</strong></p>
            <Button variant="primary" onClick={() => run(a => a.channelPairConfirm({channel:'telegram'}), 'Owner paired. Text messages use the selected Personal bot’s permissions.')}>Confirm my account</Button>
            <Button onClick={() => run(a => a.channelPairDismiss({channel:'telegram'}), 'Pairing dismissed.')}>Dismiss</Button>
          </div>}
          <div className="pm-channel-row">
            {cfg.paired && <>
              <label className="pm-task-toggle"><input type="checkbox" checked={cfg.enabled} onChange={e => run(a => a.channelEnable({channel:'telegram',enabled:e.target.checked}))} /><span className="muted small">{cfg.enabled ? 'Enabled' : 'Paused'}</span></label>
              <Button onClick={() => run(a => a.channelOpenChat({channel:'telegram'}))}>Open bot chat</Button>
              <Button onClick={() => run(a => a.channelTest({channel:'telegram'}), 'Test message sent.')}>Send test</Button>
            </>}
            <Button onClick={() => setTgSetup(true)}>Change Telegram bot</Button>
            <Button onClick={() => run(a => a.channelDisconnect({channel:'telegram'}), 'Disconnected on this PC. The bot account remains in Telegram.')}>Disconnect</Button>
          </div>
          <p className="muted small">Bot ID: {local.botId}. Text only; photos, audio and files are not supported here. High-impact actions still use your existing consent gates.</p>
        </>}
      </div>
    );
  };

  return (
    <div className="pm-connectivity">
      <section>
        <p className="pm-field-label">Mail</p>
        {mail.length === 0 && <p className="muted small">Gmail and Outlook connectors live on the Plugins page — connect them there first, then grant them to this MuxBot under Manage → Connected apps.</p>}
        {mail.map((c) => (
          <div key={c.id} className="pm-channel-row">
            <span className="pm-channel-name">{c.name}</span>
            <span className={`pm-channel-dot ${c.connected ? 'on' : ''}`} aria-hidden="true" />
            <span className="muted small">{c.connected ? 'Connected — read & search only' : 'Not connected (Plugins page)'}</span>
          </div>
        ))}
        <p className="muted small">Mail is read &amp; search only — MuxBot can never send, draft, move or delete mail.</p>
      </section>

      <section>
        <p className="pm-field-label">Capabilities</p>
        <label className="pm-task-toggle">
          <input type="checkbox" checked={view?.web.enabled ?? false} onChange={(e) => run((a) => a.setCapability({ key: 'web', enabled: e.target.checked }))} />
          <span>Web search &amp; fetch</span>
        </label>
        <label className="pm-task-toggle">
          <input type="checkbox" checked={view?.files.enabled ?? false} onChange={(e) => run((a) => a.setCapability({ key: 'files', enabled: e.target.checked }))} />
          <span>Local file reading (approved folders only)</span>
        </label>
        {view !== null && view.files.enabled && (
          <div className="pm-roots">
            {view.files.roots.map((r) => (
              <div key={r.id} className="pm-channel-row">
                <span className="pm-root-path" title={r.path}>{r.label}</span>
                <span className="muted small">{r.path}</span>
                <Button onClick={() => run((a) => a.fileRootRemove({ rootId: r.id }))}>Remove</Button>
              </div>
            ))}
            <Button
              onClick={() => {
                void pickFolder().then((path) => {
                  if (path !== null) run((a) => a.fileRootAdd({ path }), 'Folder approved.');
                });
              }}
            >
              + Add folder
            </Button>
          </div>
        )}
      </section>

      <section>
        {view !== null && telegramCard(view.channels.telegram)}
        {/* WhatsApp is dormant — hidden from Mobile Access, no card, no init. */}
      </section>

      <section>
        <p className="pm-field-label">Background</p>
        <p className="muted small">
          "Keep MuxCode running in the background" and "Start with Windows" live in Settings → General — channels and
          scheduled tasks keep working while MuxCode stays in the tray.
        </p>
        {onOpenGeneralSettings !== undefined && (
          <Button onClick={onOpenGeneralSettings}>Settings → General</Button>
        )}
      </section>

      {note !== null && <p className="muted small pm-connect-note">{note}</p>}
    </div>
  );
}

/** Official Telegram mark — paper-plane glyph, brand blue. */
function TelegramMark(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" role="img" aria-label="Telegram">
      <circle cx="12" cy="12" r="12" fill="#229ED9" />
      <path
        fill="#fff"
        d="M17.4 6.9 5.9 11.4c-.8.3-.8.8-.15 1l2.9.9 1.1 3.4c.14.4.6.55.95.25l1.6-1.55 3 2.2c.55.3.94.14 1.1-.5l2-8.5c.15-.6-.25-.88-1-.62Zm-6.1 8.1-.4-2.7 5.3-4.5c.23-.19.05-.28-.14-.12l-6 4.3-2.4-.75Z"
      />
    </svg>
  );
}
