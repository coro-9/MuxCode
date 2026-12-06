import { request, type RequestOptions } from 'node:https';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { GitHubRateLimitError, type GitHubTransport } from './github-update-discovery.js';

/** MAIN-only test seam. Production always uses node:https with certificate
 * validation, no shared agent, credentials, cookies, proxy or redirects. */
export type GitHubHttpsRequest = (url: URL, options: RequestOptions) => ClientRequest;

function rateLimitDelay(headers: IncomingHttpHeaders): number | undefined {
  // Use GitHub's clocks for scheduling only. The installed authority still
  // supplies trusted time when validating the signed release after the wait.
  const seconds = (value?: string | string[]) =>
    typeof value === 'string' && /^\d{1,12}$/.test(value) ? Number(value) : undefined;
  const retryAfter = seconds(headers['retry-after']);
  const resetAt = seconds(headers['x-ratelimit-reset']);
  const serverTime = Date.parse(headers.date ?? '');
  const untilReset = resetAt !== undefined && Number.isFinite(serverTime) ? resetAt - serverTime / 1000 : undefined;
  if (retryAfter === undefined && untilReset === undefined) return;
  const wait = Math.max(1, retryAfter ?? 0, untilReset ?? 0);
  return wait <= 3600 ? (wait + 1) * 1000 : undefined;
}

export function createGitHubHttpsTransport(requestHop: GitHubHttpsRequest = request, deadlineMs?: number, artifactDeadlineMs = deadlineMs === undefined ? 600_000 : deadlineMs): GitHubTransport {
  // Omitted duration uses production budgets even through the installed
  // runtime's zero-argument factory. Explicit test durations still apply to
  // both kinds of request unless an artifact duration is supplied separately.
  const metadataDeadlineMs = deadlineMs === undefined ? 60_000 : deadlineMs;
  if (!Number.isSafeInteger(metadataDeadlineMs) || metadataDeadlineMs < 1 || metadataDeadlineMs > 60_000 ||
      !Number.isSafeInteger(artifactDeadlineMs) || artifactDeadlineMs < 1 || artifactDeadlineMs > 600_000) throw Error('update-deadline-invalid');
  return (url, cap, signal) => new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
      if (url.length > 4096 || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.hash ||
          parsed.href !== url || /[\s\\]/.test(url) || /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(url) ||
          !['api.github.com', 'github.com', 'release-assets.githubusercontent.com'].includes(parsed.hostname) ||
          !/^[A-Za-z0-9_.~/-]+$/.test(parsed.pathname) || (parsed.search && parsed.hostname !== 'release-assets.githubusercontent.com') ||
          !Number.isSafeInteger(cap) || cap <= 0 || cap > 2 * 1024 ** 3) throw Error('update-request-invalid');
      if (signal.aborted) throw Error('update-aborted');
    } catch (error) { reject(error); return; }

    let req: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let terminalError: Error | undefined;
    let closed = false;
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); };
    const close = () => { if (closed) return; closed = true; cleanup(); response?.destroy(); req?.destroy(); };
    const fail = (error: Error) => {
      if (terminalError || closed) return;
      terminalError = error; cleanup();
      response?.destroy(error); req?.destroy(error); reject(error);
    };
    const onAbort = () => fail(Error('update-aborted'));
    // Artifact headers and the entire body share one absolute bounded budget.
    // JSON keeps its short budget. Opaque CDN metadata always has a 128-KiB
    // cap; an ambiguous smaller CDN body conservatively keeps the short bound.
    // This selects a duration only: URL, TLS, redirect and length checks remain
    // mandatory, and no progress/chunk resets the timer.
    const artifact = parsed.hostname === 'github.com' && (parsed.pathname.endsWith('-full.nupkg') || parsed.pathname.endsWith('/MuxCode-Desktop-Windows-Setup-x64.exe')) ||
      parsed.hostname === 'release-assets.githubusercontent.com' && cap > 128 * 1024;
    const timer = setTimeout(() => fail(Error('update-deadline')), artifact ? artifactDeadlineMs : metadataDeadlineMs);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      req = requestHop(parsed, {
        method: 'GET', agent: false, rejectUnauthorized: true, signal,
        headers: { 'User-Agent': 'MuxCode-Updater', Accept: parsed.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'application/octet-stream', 'Accept-Encoding': 'identity' },
      });
      req.on('error', fail);
      req.on('response', incoming => {
        response = incoming;
        // Install a listener before resolving, including while nobody consumes
        // the body yet. Async iteration still observes the stream's error.
        incoming.on('error', fail);
        incoming.on('close', () => { if (!closed && !incoming.complete) fail(Error('update-response-incomplete')); });
        if (terminalError || signal.aborted || closed) { incoming.destroy(); fail(Error('update-aborted')); return; }
        if (parsed.hostname === 'api.github.com' && (incoming.statusCode === 429 ||
            (incoming.statusCode === 403 && (incoming.headers['x-ratelimit-remaining'] === '0' ||
              incoming.headers['retry-after'] !== undefined)))) {
          fail(new GitHubRateLimitError(rateLimitDelay(incoming.headers))); return;
        }
        const encoding = incoming.headers['content-encoding'];
        if (encoding !== undefined && encoding !== 'identity') { fail(Error('update-response-encoding')); return; }
        if (incoming.statusCode === 302) {
          const location = incoming.headers.location;
          if (typeof location !== 'string' || location.length < 1 || location.length > 4096) { fail(Error('update-redirect-invalid')); return; }
          // Discovery authenticates the redirect's exact CDN boundary. Never
          // follow it here or read an untrusted redirect response body.
          close();
          resolve({ status: 302, url, location, length: 0, encoding: 'identity', body: (async function* () {})(), close });
          return;
        }
        const length = incoming.headers['content-length'];
        if (incoming.statusCode !== 200 || typeof length !== 'string' || !/^[1-9]\d*$/.test(length) ||
            !Number.isSafeInteger(Number(length)) || Number(length) > cap) { fail(Error('update-response-bounds')); return; }
        const expected = Number(length);
        const body = (async function* () {
          let received = 0;
          try {
            if (terminalError) throw terminalError;
            if (closed || signal.aborted) throw Error('update-response-closed');
            for await (const bytes of incoming) {
              if (terminalError) throw terminalError;
              if (closed || signal.aborted) throw Error('update-response-closed');
              if (!(bytes instanceof Uint8Array) || (received += bytes.byteLength) > expected || received > cap) throw Error('update-response-oversized');
              yield bytes;
            }
            if (terminalError) throw terminalError;
            if (closed || signal.aborted || !incoming.complete || received !== expected) throw Error('update-response-incomplete');
          } finally { close(); }
        })();
        resolve({ status: 200, url, length: expected, encoding: 'identity', body, close });
      });
      if (signal.aborted) onAbort();
      if (terminalError) req.destroy(terminalError);
      else req.end();
    } catch (error) { fail(error instanceof Error ? error : Error('update-request-failed')); }
  });
}

/** Dormant transport only; no controller factory, feed, trust pin, installer,
 * protected ledger or trusted clock is activated by importing this module. */
export const githubHttpsTransport: GitHubTransport = createGitHubHttpsTransport(request, 60_000, 600_000);

