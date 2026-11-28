import type { RpcObject, RpcPeer } from './rpc.js';
/** Test-only wire peer; never connected to a live runtime or provider account. */
export class FixturePeer implements RpcPeer {
  readonly calls: { method: string; params: RpcObject }[] = [];
  readonly answers: { id: string | number; result: RpcObject }[] = [];
  readonly rejected: (string | number)[] = [];
  readonly handlers = new Map<
    string,
    (params: RpcObject) => RpcObject | Promise<RpcObject>
  >();
  private messages = new Set<
    (method: string, params: RpcObject, id?: string | number) => void
  >();
  private closed = new Set<() => void>();
  async call(method: string, params: RpcObject = {}): Promise<RpcObject> {
    this.calls.push({ method, params });
    const handler = this.handlers.get(method);
    if (!handler) throw new Error(`Unspecified fixture method ${method}`);
    return handler(params);
  }
  notify(method: string, params: RpcObject = {}): void {
    this.calls.push({ method, params });
  }
  answer(id: string | number, result: RpcObject): void {
    this.answers.push({ id, result });
  }
  reject(id: string | number): void {
    this.rejected.push(id);
  }
  onMessage(
    fn: (method: string, params: RpcObject, id?: string | number) => void,
  ): () => void {
    this.messages.add(fn);
    return () => this.messages.delete(fn);
  }
  onClose(fn: () => void): () => void {
    this.closed.add(fn);
    return () => this.closed.delete(fn);
  }
  event(method: string, params: RpcObject, id?: string | number): void {
    for (const fn of this.messages) fn(method, params, id);
  }
  async close(): Promise<void> {
    for (const fn of this.closed) fn();
    this.closed.clear();
  }
}
export const flush = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));
