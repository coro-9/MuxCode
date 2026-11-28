// Conversation view-state law (beta.12.4): an already-committed
// conversation's LOCAL PERSISTED TRANSCRIPT is the rendering authority for
// historical messages. The provider/local session is only the continuation
// binding — a resume failure must never blank or erase the transcript.
//
// One explicit state per selected conversation:
//   loading-transcript   local transcript store still hydrating (skeleton)
//   transcript-ready     historical content available (possibly empty)
//   session-connecting   transcript ready; provider/local binding in flight
//   session-recovery     session resume failed; transcript stays visible
//   transcript-error     transcript store itself failed; retry offered
//
// Pure function — unit-tested without a DOM.

export type ConversationViewState =
  | 'loading-transcript'
  | 'transcript-ready'
  | 'session-connecting'
  | 'session-recovery'
  | 'transcript-error';

export interface ConversationViewInput {
  /** True when the conversation is the local (MU-1) backend. Local convs
   * keep their transcript in the LocalChats thread store, not the
   * registry, so `hasTurns` only becomes true once the thread resolves. */
  readonly local: boolean;
  /** The registry row already carries historical messages. */
  readonly hasPersistedMessages: boolean;
  /** Turns already materialized for this conversation. */
  readonly hasTurns: boolean;
  /** Local thread resolved (local convs only). */
  readonly threadLoaded: boolean;
  /** Provider/local session binding established (or offline viewing, which
   * deliberately never binds). */
  readonly sessionReady: boolean;
  /** An open/hydration attempt is in flight for this conversation. */
  readonly busy: boolean;
  /** A session-open failure is recorded for this conversation. */
  readonly failed: boolean;
  /** Marked offline-viewing by the user. */
  readonly offline: boolean;
}

export function conversationViewState(
  input: ConversationViewInput,
): ConversationViewState {
  const transcriptAvailable =
    input.hasTurns ||
    input.threadLoaded ||
    (!input.local && input.hasPersistedMessages);
  if (input.failed) {
    // Local convs: the thread IS the transcript — a failed load with no
    // turns means the transcript store itself is unavailable.
    if (!transcriptAvailable && input.local) return 'transcript-error';
    return 'session-recovery';
  }
  if (!transcriptAvailable) {
    if (input.local) {
      // A genuinely empty local thread is 'ready' only after it loads;
      // before that we cannot distinguish empty from still-loading.
      return 'loading-transcript';
    }
    // Non-local committed conversation with no persisted messages: the
    // transcript authority says "empty" — that is a truthful empty state,
    // not a loading placeholder.
    return 'transcript-ready';
  }
  if (input.busy && !input.sessionReady && !input.offline)
    return 'session-connecting';
  return 'transcript-ready';
}
