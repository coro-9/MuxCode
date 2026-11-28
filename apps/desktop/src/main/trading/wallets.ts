import { EventEmitter } from 'node:events';
import type { WalletConnectionInfo, WalletProviderId } from '../../trading/connectors.js';

// Wallet connector foundations — MetaMask (EIP-1193/EIP-6963), Phantom
// (Solana provider semantics) and Trust Wallet (WalletConnect). These are
// user-controlled non-custodial wallets: MuxCode can request a connection,
// but approval, account choice, chain selection and every signature happen
// inside the vendor's own wallet software under the owner's control.
//
// This campaign ships the state machine + synthetic MOCK providers only. No
// real wallet popup, QR, deep link, signature request or RPC call to an owner
// account is performed or authorized. A card may therefore say at most
// "integration ready — user approval required".

export type WalletState = 'disconnected' | 'awaiting-approval' | 'connected' | 'rejected' | 'unsupported';

export interface WalletAccount {
  address: string;
  chainId: string;
  /** Chain namespace: 'eip155' for EVM wallets, 'solana' for Phantom. */
  namespace: 'eip155' | 'solana';
}

export interface WalletSessionSnapshot {
  providerId: WalletProviderId;
  state: WalletState;
  account: WalletAccount | null;
  /** The provider exists but the owner declined the connection prompt. */
  rejected: boolean;
}

/** Minimal EIP-1193-shaped provider surface the session manager consumes.
 * MOCK implementations below are the only providers in this build. */
export interface WalletProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on(event: string, listener: (...args: any[]) => void): void;
  removeListener(event: string, listener: (...args: any[]) => void): void;
}

export class WalletRejected extends Error {
  constructor(readonly code = 4001) { super('USER_REJECTED'); }
}

/** One wallet connection session. Authority lives entirely in the provider's
 * approval answers; this machine only records what the provider reported. */
export class WalletSession {
  private state: WalletState = 'disconnected';
  private account: WalletAccount | null = null;
  private rejected = false;
  private readonly listeners = new Map<string, (...args: any[]) => void>();
  constructor(readonly providerId: WalletProviderId, private readonly provider: WalletProvider, private readonly namespace: WalletAccount['namespace']) {}
  snapshot(): WalletSessionSnapshot {
    return { providerId: this.providerId, state: this.state, account: this.account ? { ...this.account } : null, rejected: this.rejected };
  }
  /** Begin a user-gesture connection request. Never auto-connects: the only
   * path to 'connected' is the provider resolving approved accounts. */
  async connect(): Promise<WalletSessionSnapshot> {
    if (this.state === 'awaiting-approval') return this.snapshot();
    this.state = 'awaiting-approval'; this.rejected = false;
    try {
      const accounts = await this.provider.request({ method: this.namespace === 'solana' ? 'connect' : 'eth_requestAccounts' });
      const list = Array.isArray(accounts) ? accounts : accounts && typeof accounts === 'object' ? [(accounts as { publicKey?: string }).publicKey ?? (accounts as { address?: string }).address] : [];
      const first = list[0];
      if (typeof first !== 'string' || !first) { this.state = 'disconnected'; return this.snapshot(); }
      const chainId = await this.chainId();
      this.account = { address: first, chainId, namespace: this.namespace };
      this.state = 'connected';
      this.subscribe();
    } catch (error) {
      this.state = 'disconnected';
      if (error instanceof WalletRejected || (error as { code?: number })?.code === 4001) this.rejected = true;
    }
    return this.snapshot();
  }
  private async chainId(): Promise<string> {
    if (this.namespace === 'solana') return 'solana:mainnet';
    const id = await this.provider.request({ method: 'eth_chainId' }).catch(() => null);
    return typeof id === 'string' ? id : 'eip155:0x1';
  }
  private subscribe(): void {
    this.track('accountsChanged', (accounts: unknown) => {
      const first = Array.isArray(accounts) ? accounts[0] : undefined;
      if (typeof first === 'string' && first) this.account = this.account ? { ...this.account, address: first } : { address: first, chainId: 'eip155:0x1', namespace: this.namespace };
      else { this.account = null; this.state = 'disconnected'; }
    });
    this.track('chainChanged', (chainId: unknown) => {
      if (typeof chainId === 'string' && this.account) this.account = { ...this.account, chainId };
    });
    this.track('disconnect', () => { this.account = null; this.state = 'disconnected'; });
  }
  private track(event: string, listener: (...args: any[]) => void): void {
    this.listeners.set(event, listener);
    this.provider.on(event, listener);
  }
  /** Owner-initiated disconnect: drops local session state and asks the
   * provider to revoke when it supports that method. */
  async disconnect(): Promise<WalletSessionSnapshot> {
    for (const [event, listener] of this.listeners) this.provider.removeListener(event, listener);
    this.listeners.clear();
    await this.provider.request({ method: this.namespace === 'solana' ? 'disconnect' : 'wallet_revokePermissions', params: [{}] }).catch(() => undefined);
    this.account = null; this.state = 'disconnected';
    return this.snapshot();
  }
}

export interface MockWalletScenario {
  accounts?: string[];
  rejectCode?: number;
  chainId?: string;
  /** Phantom connect returns { publicKey } rather than an array. */
  solanaObject?: boolean;
}

/** MOCK provider — synthetic fixture for tests and the dev card. It emits no
 * network traffic, holds no keys and is permanently labeled non-real. */
export function createMockWalletProvider(scenario: MockWalletScenario = {}): WalletProvider & { emitter: EventEmitter } {
  const emitter = new EventEmitter();
  const accounts = scenario.accounts ?? ['0xMOCK000000000000000000000000000000000001'];
  return {
    emitter,
    async request({ method }) {
      if (method === 'eth_requestAccounts' || method === 'connect') {
        if (scenario.rejectCode !== undefined) { const e = new Error('rejected'); (e as { code?: number }).code = scenario.rejectCode; throw e; }
        return scenario.solanaObject ? { publicKey: accounts[0] } : accounts;
      }
      if (method === 'eth_chainId') return scenario.chainId ?? '0x1';
      if (method === 'wallet_revokePermissions' || method === 'disconnect') return null;
      throw new Error(`UNSUPPORTED_METHOD_${method}`);
    },
    on: (event, listener) => { emitter.on(event, listener); },
    removeListener: (event, listener) => { emitter.removeListener(event, listener); },
  };
}

/** Static, honest wallet card facts for the Trading Connections surface. */
export const WALLET_CONNECTION_INFO: readonly WalletConnectionInfo[] = [
  {
    id: 'metamask', state: 'integration-ready',
    prerequisite: 'Requires MetaMask installed and the owner to approve a connection request inside the wallet — MuxCode never requests credentials or signatures itself.',
    scope: 'EIP-1193/EIP-6963 provider discovery → read-only account address + chain watch.',
  },
  {
    id: 'phantom', state: 'integration-ready',
    prerequisite: 'Requires Phantom installed and the owner to approve connection in the wallet; desktop deep-link or injected provider only — never assumed present.',
    scope: 'Solana connect → read-only public address + cluster watch.',
  },
  {
    id: 'trust-wallet', state: 'integration-ready',
    prerequisite: 'Requires a WalletConnect/TrustConnect session approved by the owner in Trust Wallet; a registered project id is a vendor prerequisite.',
    scope: 'WalletConnect session → read-only approved addresses + namespace watch.',
  },
];

export function walletConnectionInfo(id: WalletProviderId): WalletConnectionInfo {
  const info = WALLET_CONNECTION_INFO.find(w => w.id === id);
  if (!info) return { id, state: 'unsupported', prerequisite: 'This wallet provider is not part of the integration boundary.', scope: 'none' };
  return info;
}
