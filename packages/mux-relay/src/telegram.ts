/**
 * Telegram Bot API surface used by the relay. Official api.telegram.org
 * methods only; the bot token lives exclusively inside the owner-deployed
 * relay config — never in the desktop app, store, or logs.
 */

export interface TelegramApiDeps {
  token: string;
  apiBase?: string; // default https://api.telegram.org
  fetchImpl?: typeof fetch;
}

export interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; username?: string; first_name?: string };
    text?: string;
  };
}

export interface TgSendResult {
  ok: boolean;
  messageId?: number;
  code?: string;
  retryAfterMs?: number;
  /** Timeout/transport error after Telegram may have accepted — caller must
   * treat as uncertain, never silently retry to duplicates. */
  uncertain?: boolean;
}

const apiCall = async (
  deps: TelegramApiDeps,
  method: string,
  body: Record<string, unknown>,
  timeoutMs = 20_000,
): Promise<{ status: number; json: Record<string, unknown> | null; uncertain: boolean }> => {
  const base = deps.apiBase ?? 'https://api.telegram.org';
  const doFetch = deps.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}/bot${deps.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json, uncertain: false };
  } catch {
    return { status: 0, json: null, uncertain: true };
  }
};

const tgCode = (json: Record<string, unknown> | null, status: number): string => {
  const desc = typeof json?.description === 'string' ? json.description : '';
  if (typeof json?.error_code === 'number') return `tg_${json.error_code}`;
  if (status) return `http_${status}`;
  return desc ? 'tg_error' : 'network';
};

const retryAfter = (json: Record<string, unknown> | null): number | undefined => {
  const ra = (json?.parameters as { retry_after?: number } | undefined)?.retry_after;
  return typeof ra === 'number' && ra > 0 ? Math.min(ra, 30) * 1000 : undefined;
};

export async function tgSendMessage(
  deps: TelegramApiDeps,
  chatId: string,
  text: string,
  replyToMessageId?: number,
): Promise<TgSendResult> {
  const body: Record<string, unknown> = { chat_id: chatId, text };
  if (replyToMessageId) body.reply_parameters = { message_id: replyToMessageId };
  const { status, json, uncertain } = await apiCall(deps, 'sendMessage', body);
  if (json?.ok === true) {
    const mid = (json.result as { message_id?: number } | undefined)?.message_id;
    return { ok: true, messageId: typeof mid === 'number' ? mid : undefined };
  }
  return { ok: false, code: tgCode(json, status), retryAfterMs: retryAfter(json), uncertain };
}

export async function tgChatAction(deps: TelegramApiDeps, chatId: string): Promise<void> {
  await apiCall(deps, 'sendChatAction', { chat_id: chatId, action: 'typing' });
}

export async function tgSetReaction(
  deps: TelegramApiDeps,
  chatId: string,
  messageId: number,
  emoji: string,
): Promise<TgSendResult> {
  const { status, json, uncertain } = await apiCall(deps, 'setMessageReaction', {
    chat_id: chatId,
    message_id: messageId,
    reaction: [{ type: 'emoji', emoji }],
  });
  if (json?.ok === true) return { ok: true };
  return { ok: false, code: tgCode(json, status), retryAfterMs: retryAfter(json), uncertain };
}

export async function tgGetMe(
  deps: TelegramApiDeps,
): Promise<{ ok: boolean; id?: number; username?: string }> {
  const { json } = await apiCall(deps, 'getMe', {}, 10_000);
  const r = json?.result as { id?: number; username?: string } | undefined;
  return json?.ok === true && r ? { ok: true, id: r.id, username: r.username } : { ok: false };
}

export interface PollDeps extends TelegramApiDeps {
  loadCursor: () => number;
  saveCursor: (c: number) => void;
  onUpdate: (u: TgUpdate) => Promise<void>;
  onConflict?: () => void; // 409 — another consumer holds this bot
  pollTimeoutSec?: number;
  now?: () => number;
}

/**
 * Long-poll loop. getUpdates XOR webhook per bot (official rule) — the relay
 * is the SINGLE consumer for shared mode; callers must not run their own
 * poller for the same token.
 */
export function startPoller(deps: PollDeps): { stop: () => void; running: () => boolean } {
  let alive = true;
  let running = false;
  let failures = 0;
  const tick = async () => {
    running = true;
    while (alive) {
      const { status, json, uncertain } = await apiCall(
        deps,
        'getUpdates',
        {
          offset: deps.loadCursor(),
          timeout: deps.pollTimeoutSec ?? 25,
          allowed_updates: ['message'],
        },
        (deps.pollTimeoutSec ?? 25) * 1000 + 10_000,
      );
      if (!alive) break;
      if (status === 409) {
        deps.onConflict?.();
        await sleep(5_000);
        continue;
      }
      const ra = retryAfter(json);
      if (status === 429 || ra) {
        await sleep(Math.min(ra ?? 5_000, 30_000));
        continue;
      }
      if (uncertain || json?.ok !== true || !Array.isArray(json?.result)) {
        failures = Math.min(failures + 1, 6);
        await sleep(500 * 2 ** failures + Math.floor(Math.random() * 400));
        continue;
      }
      failures = 0;
      let cursor = deps.loadCursor();
      let failed = false;
      for (const u of json.result as TgUpdate[]) {
        try {
          await deps.onUpdate(u);
          if (typeof u.update_id === 'number' && u.update_id >= cursor)
            cursor = u.update_id + 1;
        } catch {
          // Do not acknowledge an update that failed durable intake. Stop
          // this batch so the failed ID cannot be skipped by a later one.
          failed = true;
          break;
        }
      }
      try { deps.saveCursor(cursor); } catch { failed = true; }
      if (failed) await sleep(1_000);
    }
    running = false;
  };
  void tick();
  return { stop: () => (alive = false), running: () => running };
}

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
