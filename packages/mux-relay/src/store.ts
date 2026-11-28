/**
 * Bounded relay store. In-memory by default; optional single-file JSON
 * persistence (atomic tmp+rename) for owner deployments. Caps every map and
 * queue so a flood cannot grow memory unboundedly; overflow is always
 * reported, never silent.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  RELAY_LIMITS,
  type BindingId,
  type DeviceId,
  type LinkTransaction,
  type PendingDelivery,
  type PendingQueue,
  type RelayBinding,
  type RelayDevice,
  type TxId,
} from './protocol.js';

interface StoreData {
  devices: [DeviceId, RelayDevice][];
  transactions: [TxId, LinkTransaction][];
  bindings: [BindingId, RelayBinding][];
  pending: [BindingId, PendingQueue][];
  deviceBinding: [DeviceId, BindingId][]; // one active binding per device
  payloadIndex: [string, BindingId][]; // startPayloadHash → binding
  cursor: number;
  seenUpdates?: [number, number][]; // update id -> acceptance time, independent of ACK/binding
}

export class RelayStore {
  private devices = new Map<DeviceId, RelayDevice>();
  private transactions = new Map<TxId, LinkTransaction>();
  private bindings = new Map<BindingId, RelayBinding>();
  private pending = new Map<BindingId, PendingQueue>();
  private deviceBinding = new Map<DeviceId, BindingId>();
  private payloadIndex = new Map<string, BindingId>();
  private cursor = 0;
  private seenUpdates = new Map<number, number>();
  private dirty = false;
  private failed = false;
  private readonly file: string | null;

  constructor(
    file: string | null = null,
    private onFlushError: ((err: unknown) => void) | null = null,
  ) {
    this.file = file;
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoreData>;
        if (!raw || typeof raw !== 'object' ||
            !['devices', 'transactions', 'bindings', 'pending', 'deviceBinding', 'payloadIndex'].every(k => Array.isArray(raw[k as keyof StoreData])) ||
            !Number.isSafeInteger(raw.cursor) || (raw.cursor ?? -1) < 0 ||
            (raw.seenUpdates !== undefined && !Array.isArray(raw.seenUpdates)))
          throw new Error('invalid store');
        this.devices = new Map(raw.devices ?? []);
        this.transactions = new Map(raw.transactions ?? []);
        this.bindings = new Map(raw.bindings ?? []);
        this.pending = new Map(raw.pending ?? []);
        this.deviceBinding = new Map(raw.deviceBinding ?? []);
        this.payloadIndex = new Map(raw.payloadIndex ?? []);
        this.cursor = raw.cursor ?? 0;
        this.seenUpdates = new Map(raw.seenUpdates ?? []);
        // Upgrade existing queues without losing the receipts still present
        // in an older store. Previously ACKed historical IDs are unknowable.
        for (const q of this.pending.values()) for (const record of q.records)
          if (!this.seenUpdates.has(record.updateId))
            this.seenUpdates.set(record.updateId, Date.parse(record.at));
      } catch {
        // Never replace an unreadable operator store with a fresh identity.
        throw new Error('relay_store_unreadable');
      }
    }
  }

  // ----- devices -----
  device(id: DeviceId): RelayDevice | undefined {
    return this.devices.get(id);
  }
  putDevice(d: RelayDevice): boolean {
    if (!this.devices.has(d.deviceId) && this.devices.size >= RELAY_LIMITS.MAX_DEVICES)
      return false;
    this.devices.set(d.deviceId, d);
    this.touch();
    return true;
  }
  touchDevice(id: DeviceId, at: string): void {
    const d = this.devices.get(id);
    if (d) {
      d.lastSeenAt = at;
      this.touch();
    }
  }

  // ----- transactions -----
  tx(id: TxId): LinkTransaction | undefined {
    const t = this.transactions.get(id);
    return t;
  }
  txByState(state: string): LinkTransaction | undefined {
    for (const t of this.transactions.values()) if (t.state === state) return t;
    return undefined;
  }
  txForBinding(bindingId: BindingId): LinkTransaction | undefined {
    for (const t of this.transactions.values()) if (t.bindingId === bindingId) return t;
    return undefined;
  }
  pendingTransactionsForDevice(deviceId: DeviceId): LinkTransaction[] {
    return [...this.transactions.values()].filter(t => t.deviceId === deviceId &&
      (t.status === 'waiting' || t.status === 'confirm' || t.status === 'start-chat'));
  }
  putTx(t: LinkTransaction): boolean {
    if (!this.transactions.has(t.txId)) {
      this.sweepTransactions();
      if (this.liveTxCount() >= RELAY_LIMITS.MAX_LIVE_TRANSACTIONS) return false;
    }
    this.transactions.set(t.txId, t);
    this.touch();
    return true;
  }
  liveTxCount(): number {
    let n = 0;
    for (const t of this.transactions.values())
      if (t.status === 'waiting' || t.status === 'confirm' || t.status === 'start-chat') n++;
    return n;
  }
  sweepTransactions(now = Date.now()): void {
    let changed = false;
    for (const [id, t] of this.transactions) {
      if (t.expiresAt < now) {
        this.transactions.delete(id);
        changed = true;
      }
    }
    if (changed) this.touch();
  }

  // ----- bindings -----
  binding(id: BindingId): RelayBinding | undefined {
    return this.bindings.get(id);
  }
  putBinding(b: RelayBinding): boolean {
    if (!this.bindings.has(b.bindingId) && this.bindings.size >= RELAY_LIMITS.MAX_BINDINGS)
      return false;
    this.bindings.set(b.bindingId, b);
    this.touch();
    return true;
  }
  activeBindingForDevice(deviceId: DeviceId): RelayBinding | undefined {
    const id = this.deviceBinding.get(deviceId);
    const b = id ? this.bindings.get(id) : undefined;
    return b && b.state === 'active' ? b : undefined;
  }
  setDeviceBinding(deviceId: DeviceId, bindingId: BindingId | null): void {
    if (bindingId === null) this.deviceBinding.delete(deviceId);
    else this.deviceBinding.set(deviceId, bindingId);
    this.touch();
  }
  bindingByPayloadHash(hash: string): RelayBinding | undefined {
    const id = this.payloadIndex.get(hash);
    const b = id ? this.bindings.get(id) : undefined;
    return b && b.state === 'pending-start' ? b : undefined;
  }
  indexPayload(hash: string, bindingId: BindingId): void {
    this.payloadIndex.set(hash, bindingId);
    this.touch();
  }
  dropPayload(hash: string): void {
    if (this.payloadIndex.delete(hash)) this.touch();
  }
  bindingByChat(chatId: string): RelayBinding | undefined {
    for (const b of this.bindings.values())
      if (b.state === 'active' && b.chatId === chatId) return b;
    return undefined;
  }
  sweepStaleStarts(now = Date.now(), ttlMs: number): number {
    let n = 0;
    for (const [id, b] of this.bindings) {
      if (b.state === 'pending-start' && now - Date.parse(b.createdAt) > ttlMs) {
        this.dropPayload(b.startPayloadHash);
        this.bindings.delete(id);
        n++;
      }
    }
    if (n) this.touch();
    return n;
  }

  // ----- pending deliveries -----
  enqueuePending(bindingId: BindingId, d: PendingDelivery): { queued: boolean; dropped: number } {
    const now = Date.parse(d.at);
    for (const [id, at] of this.seenUpdates)
      if (now - at >= RELAY_LIMITS.SEEN_UPDATE_TTL_MS) this.seenUpdates.delete(id);
    if (this.seenUpdates.has(d.updateId))
      return { queued: false, dropped: this.pending.get(bindingId)?.dropped ?? 0 };
    if (this.seenUpdates.size >= RELAY_LIMITS.MAX_SEEN_UPDATES)
      throw new Error('relay_replay_budget_exhausted');
    let q = this.pending.get(bindingId);
    if (!q) {
      q = { records: [], dropped: 0 };
      this.pending.set(bindingId, q);
    }
    // dedupe by updateId+messageId — Telegram may redeliver
    if (q.records.some(r => r.updateId === d.updateId && r.messageId === d.messageId))
      return { queued: false, dropped: q.dropped };
    let bytes = q.records.reduce((n, r) => n + r.text.length * 2, 0);
    while (
      q.records.length >= RELAY_LIMITS.MAX_PENDING_PER_BINDING ||
      bytes + d.text.length * 2 > RELAY_LIMITS.MAX_PENDING_BYTES_PER_BINDING
    ) {
      const dropped = q.records.shift();
      if (!dropped) break;
      bytes -= dropped.text.length * 2;
      q.dropped++;
    }
    q.records.push(d);
    // Persist queue insertion and its receipt together. ACK removes only the
    // queued content, so a retry cannot acquire a fresh delivery ID later.
    this.seenUpdates.set(d.updateId, now);
    this.touch();
    return { queued: true, dropped: q.dropped };
  }
  pendingFor(bindingId: BindingId): PendingQueue {
    return this.pending.get(bindingId) ?? { records: [], dropped: 0 };
  }
  ackPending(bindingId: BindingId, ids: string[]): number {
    const q = this.pending.get(bindingId);
    if (!q) return 0;
    const idSet = new Set(ids.slice(0, RELAY_LIMITS.MAX_PENDING_PER_BINDING));
    const before = q.records.length;
    q.records = q.records.filter(r => !idSet.has(r.deliveryId));
    const acked = before - q.records.length;
    if (acked) this.touch();
    return acked;
  }
  sweepPending(now = Date.now()): number {
    let n = 0;
    for (const q of this.pending.values()) {
      const before = q.records.length;
      q.records = q.records.filter(
        r => now - Date.parse(r.at) < RELAY_LIMITS.PENDING_TTL_MS,
      );
      const dropped = before - q.records.length;
      if (dropped) {
        q.dropped += dropped;
        n += dropped;
      }
    }
    if (n) this.touch();
    return n;
  }

  // ----- telegram cursor -----
  updateCursor(): number {
    return this.cursor;
  }
  setUpdateCursor(c: number): void {
    if (c > this.cursor) {
      const previous = this.cursor;
      this.cursor = c;
      try { this.touch(); } catch (e) { this.cursor = previous; throw e; }
    }
  }

  // ----- persistence -----
  private touch(): void {
    if (this.failed) throw new Error('relay_store_unavailable');
    this.dirty = true;
    if (this.file) this.persist();
  }
  healthy(): boolean { return !this.failed; }
  async flush(): Promise<void> {
    this.persist();
  }
  private persist(): void {
    if (this.failed) throw new Error('relay_store_unavailable');
    if (!this.file || !this.dirty) return;
    const file = this.file;
    const data: StoreData = {
      devices: [...this.devices],
      transactions: [...this.transactions],
      bindings: [...this.bindings],
      pending: [...this.pending],
      deviceBinding: [...this.deviceBinding],
      payloadIndex: [...this.payloadIndex],
      cursor: this.cursor,
      seenUpdates: [...this.seenUpdates],
    };
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(data));
      renameSync(tmp, file);
      this.dirty = false;
    } catch (e) {
      this.failed = true;
      this.onFlushError?.((e as { code?: string }).code ?? 'io_error');
      // An acknowledged mutation must already be durable. Quarantine this
      // process on failure; operator repair/restart is required, not re-pair.
      throw new Error('relay_store_write_failed');
    }
  }
}
