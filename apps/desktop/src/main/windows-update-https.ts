import { request } from 'node:https';
import { PUBLISHER_UPDATE_CONFIG } from './publisher-update-config.js';
import { checkWindowsUpdate, type UpdateContext, type UpdateResponse, type UpdateTransport } from './windows-update-workflow.js';

/** No proxy/env customization, credentials, cookies, redirect following or TLS
 * override. Total deadline includes the streamed body, not just idle sockets. */
export const httpsUpdateTransport: UpdateTransport = (url, maxBytes, signal) => new Promise((resolve, reject) => {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.hash || parsed.search ||
      parsed.href !== url || /[\s\\%]/.test(url) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 2 * 1024 ** 3) {
    reject(Error('update-request-invalid')); return;
  }
  const req = request(parsed, { method: 'GET', agent: false, rejectUnauthorized: true, signal,
    headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' } });
  const timer = setTimeout(() => req.destroy(Error('update-deadline')), 60_000);
  timer.unref();
  req.on('error', error => { clearTimeout(timer); reject(error); });
  req.on('response', response => {
    const length = response.headers['content-length'];
    const encoding = response.headers['content-encoding'];
    if (response.statusCode !== 200 || (encoding !== undefined && encoding !== 'identity') ||
        (length !== undefined && (!/^(0|[1-9]\d*)$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > maxBytes))) {
      response.destroy(); req.destroy(); clearTimeout(timer); reject(Error('update-response-invalid')); return;
    }
    response.on('close', () => clearTimeout(timer));
    const body = (async function* () {
      let received = 0;
      try {
        for await (const chunk of response) {
          if (!(chunk instanceof Uint8Array) || (received += chunk.length) > maxBytes) throw Error('update-response-oversized');
          yield chunk;
        }
        if (!response.complete || (length !== undefined && received !== Number(length))) throw Error('update-response-incomplete');
      } finally { response.destroy(); req.destroy(); clearTimeout(timer); }
    })();
    resolve({ status: 200, url, redirected: false, body,
      close: () => { response.destroy(); req.destroy(); clearTimeout(timer); } } satisfies UpdateResponse);
  });
  req.end();
});

/** Only production entry: source-controlled trust boundary. With the checked-in
 * null configuration, returns trust-anchor-unconfigured before any network I/O.
 * No IPC caller, automatic polling, installation or restart is enabled. */
export const checkConfiguredWindowsUpdate = (context: UpdateContext) =>
  checkWindowsUpdate(PUBLISHER_UPDATE_CONFIG, httpsUpdateTransport, context);
