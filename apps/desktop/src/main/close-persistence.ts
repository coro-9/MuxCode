import { randomUUID } from "node:crypto";
/** Close waits for the mounted writers and the serialized registry queue. */
export class ClosePersistence {
  private pending?: {
    token: string;
    finish: (saved: boolean) => void;
    promise: Promise<void>;
  };
  constructor(
    private send: (token: string) => void,
    private timeoutMs = 15000,
  ) {}
  flush(): Promise<void> {
    if (this.pending) return this.pending.promise;
    const token = randomUUID();
    let finish!: (saved: boolean) => void;
    const promise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(false), this.timeoutMs);
      finish = (saved) => {
        clearTimeout(timer);
        this.pending = undefined;
        saved ? resolve() : reject(new Error("PERSISTENCE_FLUSH_FAILED"));
      };
    });
    this.pending = { token, finish, promise };
    try {
      this.send(token);
    } catch {
      finish(false);
    }
    return promise;
  }
  resolve(token: unknown, saved: unknown): void {
    if (typeof token !== "string" || typeof saved !== "boolean")
      throw new Error("IPC_ARG: persistence");
    if (this.pending?.token === token) this.pending.finish(saved);
  }
}
