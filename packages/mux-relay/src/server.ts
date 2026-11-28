/**
 * node:http adapter over MuxRelayService.dispatch(). Localhost fixtures bind
 * 127.0.0.1; production deploys terminate TLS in front (reverse proxy).
 */

import { createServer, type Server } from 'node:http';
import { RELAY_LIMITS } from './protocol.js';
import type { MuxRelayService } from './service.js';

/**
 * Log only route templates and known query-key presence. Paths can contain
 * webhook credentials or link handles; query values/unknown keys are untrusted.
 */
export function createMuxRelayServer(
  service: MuxRelayService,
  opts?: { log?: (line: string) => void },
): Server {
  const log = opts?.log;
  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const query: Record<string, string> = {};
      url.searchParams.forEach((v, k) => (query[k] = v));
      let body: Record<string, unknown> | null = null;
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += (c as Buffer).length;
          if (size > RELAY_LIMITS.MAX_BODY_BYTES) {
            res.writeHead(413, { 'content-type': 'application/json' });
            res.end('{"error":{"code":"bad_request","message":"body too large"}}');
            return;
          }
          chunks.push(c as Buffer);
        }
        if (chunks.length) {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
              body = parsed as Record<string, unknown>;
          } catch {
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end('{"error":{"code":"bad_request","message":"invalid json"}}');
            return;
          }
        }
      }
      const headers: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k] = v;
      const out = await service.dispatch(req.method ?? 'GET', url.pathname, query, headers, body);
      if (log) {
        const route = /^\/v1\/hook\//.test(url.pathname) ? '/v1/hook/:redacted' :
          /^\/v1\/link\/[A-Za-z0-9_-]+\/(go|status|confirm|cancel)$/.test(url.pathname)
            ? url.pathname.replace(/\/link\/[^/]+\//, '/link/:id/') :
          /^\/v1\/bindings\/[A-Za-z0-9_-]+\/(state|pending|ack|send|typing|react|revoke)$/.test(url.pathname)
            ? url.pathname.replace(/\/bindings\/[^/]+\//, '/bindings/:id/') :
          ['/v1/oidc/callback', '/v1/health', '/v1/device/register', '/v1/link/begin'].includes(url.pathname)
            ? url.pathname : '/:unknown';
        const method = ['GET', 'POST'].includes(req.method ?? '') ? req.method : 'OTHER';
        let line = `req ${method} ${route} -> ${out.status}`;
        if (url.pathname === '/v1/oidc/callback') {
          const keys = ['code', 'state', 'error', 'error_description'].filter(k => url.searchParams.has(k)).join(',') || 'none';
          line += ` params=${keys}`;
        }
        log(line);
      }
      if (out.redirect) {
        res.writeHead(out.status, { location: out.redirect });
        res.end();
        return;
      }
      if (out.html !== undefined) {
        res.writeHead(out.status, { 'content-type': 'text/html; charset=utf-8' });
        res.end(out.html);
        return;
      }
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.json ?? {}));
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":{"code":"internal"}}');
    });
  });
}

export async function listen(
  service: MuxRelayService,
  port: number,
  host = '127.0.0.1',
  opts?: { log?: (line: string) => void },
): Promise<{ server: Server; url: string }> {
  const server = createMuxRelayServer(service, opts);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  const p = typeof addr === 'object' && addr ? addr.port : port;
  return { server, url: `http://${host}:${p}` };
}
