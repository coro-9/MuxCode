import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, extname, join } from 'node:path';
import { ProviderFault } from './core.js';
import { copilotCatalogFaultCode, copilotResumeFaultCode } from './copilot-auth.js';

/**
 * Child-only Electron contamination scrub (canonical product rule):
 * Electron-based engines must never inherit a contaminated run-as-node env,
 * even when the caller supplied its own environment block. Returns a
 * sanitized COPY — the source (and process.env) is never mutated, and no
 * caller-supplied variables are merged here. Audit note (beta.13.11): of the
 * ELECTRON_* family, only ELECTRON_RUN_AS_NODE changes executable boot mode
 * (Electron-as-Node vs GUI); logging/diagnostic ELECTRON_* vars are
 * behavior-neutral for launch and are therefore left untouched.
 */
export function scrubElectronContamination(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...source };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export function runtimeLaunch(path:string,args:readonly string[],options:{supervisor?:string;env?:NodeJS.ProcessEnv}={}):{path:string;args:string[];env:NodeJS.ProcessEnv}{
  const executable=canonicalRuntime(path),env=scrubElectronContamination(options.env??subscriptionEnvironment(process.env));
  if(!options.supervisor)return {path:executable,args:[...args],env};
  const supervisor=realpathSync(options.supervisor);
  if(!isAbsolute(supervisor)||!statSync(supervisor).isFile()||extname(supervisor)!=='.cjs')throw new ProviderFault('unsupported');
  return {path:process.execPath,args:[supervisor,String(process.pid),executable,...args],env:{...env,ELECTRON_RUN_AS_NODE:'1'}};
}

export type RpcObject = Record<string, any>;
export interface RpcPeer {
  call(method: string, params?: RpcObject, timeoutMs?: number): Promise<RpcObject>;
  notify(method: string, params?: RpcObject): void;
  answer(id: string | number, result: RpcObject): void;
  reject(id: string | number): void;
  onMessage(
    fn: (method: string, params: RpcObject, id?: string | number) => void,
  ): () => void;
  onClose(fn: () => void): () => void;
  close(): Promise<void>;
}
export type RpcFactory = () => Promise<RpcPeer>;
/** Exact owned PID only; await exit before reporting disposal. Never process-name kills. */
export async function stopOwnedChild(
  child: ChildProcess,
  options: {
    platform?: NodeJS.Platform;
    spawn?: typeof spawn;
    timeout?: number;
  } = {},
): Promise<void> {
  if (
    child.exitCode !== null ||
    child.signalCode !== null ||
    child.pid === undefined
  )
    return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new ProviderFault('timeout', 'The owned runtime did not exit.'));
    }, options.timeout ?? 8000);
    const cleanup = (): void => {
      clearTimeout(timer);
      child.removeListener('close', closed);
    };
    const closed = (): void => {
      cleanup();
      resolve();
    };
    child.once('close', closed);
    if ((options.platform ?? process.platform) === 'win32') {
      const killer = (options.spawn ?? spawn)(
        join(
          process.env.SystemRoot ?? 'C:\\Windows',
          'System32',
          'taskkill.exe',
        ),
        ['/PID', String(child.pid), '/T', '/F'],
        { shell: false, windowsHide: true, stdio: 'ignore' },
      );
      killer.once('error', () => {
        child.kill();
      });
    } else child.kill('SIGTERM');
  });
}

/** Child-only policy: never mutate process.env or inspect a credential store. */
export function subscriptionEnvironment(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (/TOKEN|SECRET|API_?KEY|COOKIE|AUTHORIZATION|PASSWORD/i.test(key))
      continue;
    if (
      /^(OPENAI_|ANTHROPIC_|AZURE_OPENAI_|CODEX_|COPILOT_|GH_|GITHUB_|GOOGLE_API|GEMINI_|AWS_)/i.test(
        key,
      )
    )
      continue;
    if (
      /^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|PYTHONPATH|BASH_ENV|ENV)$/i.test(
        key,
      )
    )
      continue;
    env[key] = value;
  }
  return env;
}
/** Only an explicitly selected existing native executable. Never a PATH or shell command. */
export function canonicalRuntime(
  path: string,
  platform = process.platform,
): string {
  if (!isAbsolute(path) || path.includes('\0'))
    throw new ProviderFault('invalid-input');
  const canonical = realpathSync(path);
  if (
    !statSync(canonical).isFile() ||
    (platform === 'win32' && extname(canonical).toLowerCase() !== '.exe')
  )
    throw new ProviderFault('unavailable');
  return canonical;
}

/** Bounded stream decoder; bytes, not JS string length, define an LSP frame. */
export class RpcDecoder {
  private buffer = Buffer.alloc(0);
  constructor(
    private readonly framing: 'jsonl' | 'lsp',
    private readonly accept: (message: RpcObject) => void,
  ) {}
  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > 16 * 1024 * 1024)
      throw new ProviderFault('transport');
    for (;;) {
      let body: Buffer;
      if (this.framing === 'jsonl') {
        const end = this.buffer.indexOf(10);
        if (end < 0) return;
        body = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end + 1);
        if (!body.toString('utf8').trim()) continue;
      } else {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end < 0) {
          if (this.buffer.length > 8192) throw new ProviderFault('transport');
          return;
        }
        const header = this.buffer.subarray(0, end).toString('ascii');
        const lengths = [
          ...header.matchAll(/^Content-Length: ([0-9]+)\r?$/gim),
        ];
        if (lengths.length !== 1) throw new ProviderFault('transport');
        const length = Number(lengths[0][1]);
        if (length < 2 || length > 16 * 1024 * 1024)
          throw new ProviderFault('transport');
        if (this.buffer.length < end + 4 + length) return;
        body = this.buffer.subarray(end + 4, end + 4 + length);
        this.buffer = this.buffer.subarray(end + 4 + length);
      }
      const message: unknown = JSON.parse(body.toString('utf8'));
      if (!message || typeof message !== 'object' || Array.isArray(message))
        throw new ProviderFault('transport');
      this.accept(message as RpcObject);
    }
  }
}
export class StdioPeer implements RpcPeer {
  private readonly child: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private ended = false;
  private closing: Promise<void> | undefined;
  private readonly requests = new Map<
    number,
    {
      resolve: (v: RpcObject) => void;
      reject: (e: Error) => void;
      timer?: NodeJS.Timeout;
      method: string;
    }
  >();
  private readonly messages = new Set<
    (m: string, p: RpcObject, id?: string | number) => void
  >();
  private readonly closed = new Set<() => void>();
  private readonly classifyError:((method:string,error:RpcObject)=>string|undefined)|undefined;
  constructor(
    path: string,
    args: readonly string[],
    private readonly framing: 'jsonl' | 'lsp',
    options: {cwd?: string; env?: NodeJS.ProcessEnv;supervisor?:string;classifyError?:(method:string,error:RpcObject)=>string|undefined} = {},
  ) {
    this.classifyError=options.classifyError;
    const launch=runtimeLaunch(path,args,options);
    this.child = spawn(launch.path, launch.args, {
      shell: false,
      windowsHide: true,
      stdio: 'pipe',
      cwd: options.cwd,
      env: launch.env,
    });
    const decoder = new RpcDecoder(framing, (m) => this.receive(m));
    this.child.stdout.on('data', (bytes: Buffer) => {
      try {
        decoder.push(bytes);
      } catch {
        this.fail();
        void this.close().catch(() => undefined);
      }
    });
    // Drain without recording diagnostics, which may contain OAuth challenges or secrets.
    this.child.stderr.resume();
    this.child.stdin.on('error', () => this.fail());
    this.child.once('error', () => this.fail());
    this.child.once('close', () => this.fail());
  }
  private write(message: RpcObject): void {
    if (this.ended) throw new ProviderFault('transport');
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    // One pipe write per complete frame preserves request order and frame boundaries.
    this.child.stdin.write(
      this.framing === 'jsonl'
        ? Buffer.concat([body, Buffer.from('\n')])
        : Buffer.concat([
            Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
            body,
          ]),
    );
    if (this.child.stdin.writableLength > 32 * 1024 * 1024) {
      this.fail();
      void this.close().catch(() => undefined);
      throw new ProviderFault('transport');
    }
  }
  call(method: string, params?: RpcObject, timeoutMs = 45_000): Promise<RpcObject> {
    if (this.ended) return Promise.reject(new ProviderFault('transport'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      // timeoutMs <= 0: no wall-clock bound. Used for ACP session/prompt,
      // whose own stop/cancel semantics govern the turn lifetime.
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.requests.delete(id);
        reject(new ProviderFault('timeout'));
      }, timeoutMs) : undefined;
      this.requests.set(id, { resolve, reject, timer, method });
      try {
        this.write({
          jsonrpc: '2.0',
          id,
          method,
          ...(params === undefined ? {} : { params }),
        });
      } catch (e) {
        clearTimeout(timer);
        this.requests.delete(id);
        reject(e);
      }
    });
  }
  notify(method: string, params?: RpcObject): void {
    this.write({
      jsonrpc: '2.0',
      method,
      ...(params === undefined ? {} : { params }),
    });
  }
  answer(id: string | number, result: RpcObject): void {
    this.write({ jsonrpc: '2.0', id, result });
  }
  reject(id: string | number): void {
    this.write({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: 'This client does not support this request.',
      },
    });
  }
  private receive(m: RpcObject): void {
    if (typeof m.method === 'string') {
      const id =
        typeof m.id === 'string' || typeof m.id === 'number' ? m.id : undefined;
      if (!this.messages.size && id !== undefined) {
        this.reject(id);
        return;
      }
      for (const fn of this.messages) fn(m.method, m.params ?? {}, id);
      return;
    }
    const p = this.requests.get(m.id);
    if (!p) return;
    this.requests.delete(m.id);
    if (p.timer) clearTimeout(p.timer);
    // Keep arbitrary upstream details private. Preserve only an allowlisted
    // session-resume classification so expired GitHub chats can recover.
    // The dead-session error can surface on the post-resume verification
    // calls too (installed Chat 4 returned generic transport because only
    // session.resume was classified), so the whole session-open method
    // family keeps its typed meaning; anything else stays transport.
    if (m.error) {
      const classified = this.classifyError?.(p.method, m.error);
      const code = classified ??
        (this.framing === 'lsp' && p.method === 'models.list'
          ? copilotCatalogFaultCode(m.error)
          : this.framing === 'lsp' &&
              (p.method === 'session.resume' ||
                p.method === 'session.model.getCurrent' ||
                p.method === 'session.metadata.activity' ||
                p.method === 'session.queue.pendingItems')
            ? copilotResumeFaultCode(m.error)
            : 'transport');
      p.reject(new ProviderFault(code, code === 'session-unresumable'
        ? (classified ? 'This provider session can’t be resumed. Start a new chat.' : 'This GitHub session can’t be resumed. Start a new chat.')
        : code === 'entitlement-required' ? 'The provider requires an eligible subscription or membership for this request.'
        : code === 'auth-required' ? 'The provider requires sign-in.'
        : code === 'invalid-input' ? 'The provider rejected this method’s parameters or option value.'
        : code === 'unsupported-model' ? 'The selected model is not supported by this provider account. Choose a supported model.'
        : code === 'rate-limit' ? 'The provider rate limit or quota was reached. Try again later.'
        : code === 'invalid-request' ? 'The provider rejected this request.'
        : code === 'provider-internal' ? 'The provider reported an internal error.'
        : code === 'cancelled' ? 'The request was cancelled.'
        : code));
    }
    else if (m.result && typeof m.result === 'object') p.resolve(m.result);
    else p.resolve({});
  }
  private fail(): void {
    if (this.ended) return;
    this.ended = true;
    for (const p of this.requests.values()) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new ProviderFault('transport'));
    }
    this.requests.clear();
    for (const fn of this.closed) fn();
  }
  onMessage(
    fn: (m: string, p: RpcObject, id?: string | number) => void,
  ): () => void {
    this.messages.add(fn);
    return () => this.messages.delete(fn);
  }
  onClose(fn: () => void): () => void {
    this.closed.add(fn);
    return () => this.closed.delete(fn);
  }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.messages.clear();
    this.closed.clear();
    this.closing = (async()=>{
      // Official Copilot shutdown, or Codex stdio EOF, precedes bounded PID-only force.
      if(this.framing==='lsp'&&!this.ended)await this.call('runtime.shutdown',{},1000).catch(()=>undefined);
      this.child.stdin.end();
      await waitForOwnedExit(this.child,2000);
      this.fail();
      await stopOwnedChild(this.child);
    })();
    try {
      await this.closing;
    } catch (e) {
      this.closing = undefined;
      throw e;
    }
  }
}

export async function waitForOwnedExit(child:ChildProcess,timeout:number):Promise<void>{
  if(child.exitCode!==null||child.signalCode!==null||child.pid===undefined)return;
  await new Promise<void>(resolve=>{const done=():void=>{clearTimeout(timer);child.removeListener('close',done);resolve();};const timer=setTimeout(done,timeout);child.once('close',done);});
}
