import { createHash, randomUUID } from 'node:crypto';
import type {
  ProviderConnection,
  ProviderDescriptor,
  ProviderEvent,
  ProviderModel,
  ProviderUsageSnapshot,
  RuntimeSetupSnapshot,
} from '@muse-code-desktop/shared-contracts';
import type {
  AdapterSession,
  AdapterTurn,
  ProviderAdapter,
  ProviderInput,
} from './core.js';
import { ProviderFault } from './core.js';
import type { RpcFactory, RpcObject, RpcPeer } from './rpc.js';

/** Common process ownership only. Authentication and wire semantics stay in each adapter. */
export abstract class NativeProvider implements ProviderAdapter {
  abstract readonly descriptor: ProviderDescriptor;
  protected peer: RpcPeer | null = null;
  protected generation = 1;
  protected runtimeId = randomUUID();
  protected status: ProviderConnection['state'] = 'not-installed';
  protected accountId: string | undefined;
  protected accountLabel: string | undefined;
  protected plan: string | undefined;
  protected version: string | undefined;
  protected detail = '';
  protected login: ProviderConnection['login'];
  protected suspended = false;
  protected connectionEnabled = true;
  private canRestoreAccount?: () => boolean;
  protected requiresSignIn = false;
  protected pendingLogoutAccountId: string | undefined;
  protected authentication: NonNullable<ProviderConnection['authentication']> = 'unknown';
  private setup: RuntimeSetupSnapshot | undefined;
  private disposing = false;
  private opening: Promise<RpcPeer> | null = null;
  private readonly ownedPeers = new Set<RpcPeer>();
  private restartTimer:NodeJS.Timeout|undefined;
  private crashes:number[]=[];
  private readonly listeners = new Set<(event: ProviderEvent) => void>();
  constructor(
    protected factory: RpcFactory | null,
    protected readonly connectionId: string = randomUUID(),
  ) {
    if (factory) this.status = 'disconnected';
  }
  connection(): ProviderConnection {
    return {
      providerId: this.descriptor.id,
      connectionId: this.connectionId,
      generation: this.generation,
      runtimeId: this.runtimeId,
      state: this.status,
      connectionEnabled: this.connectionEnabled,
      requiresSignIn: this.requiresSignIn,
      pendingLogoutAccountId: this.pendingLogoutAccountId,
      authentication: this.login ? 'signing-in' : this.authentication,
      runtimeHealth: this.opening ? 'starting' : this.peer ? 'ready' : this.status === 'error' ? 'failed' : 'stopped',
      setup: this.setup,
      accountId: this.accountId,
      accountLabel: this.accountLabel,
      plan: this.plan,
      version: this.version,
      detail: this.detail,
      login: this.login,
    };
  }
  setSetup(setup: RuntimeSetupSnapshot): void { this.setup = setup; this.changed(); }
  restoreIntent(enabled: boolean,requiresSignIn=false,pendingLogoutAccountId?:string,canRestoreAccount?:()=>boolean): void { this.canRestoreAccount=canRestoreAccount; this.connectionEnabled = enabled; this.suspended = false; this.requiresSignIn=requiresSignIn;this.pendingLogoutAccountId=typeof pendingLogoutAccountId==='string'&&/^[a-f0-9]{64}$/.test(pendingLogoutAccountId)?pendingLogoutAccountId:undefined;if(requiresSignIn)this.authentication=this.pendingLogoutAccountId?'error':'signed-out'; }
  protected enableConnection(): void { this.connectionEnabled = true; this.suspended = false; this.changed(); }
  protected publish(event: ProviderEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        /* Observer isolation. */
      }
    }
  }
  protected changed(): void {
    this.publish({ type: 'connection', connection: this.connection() });
  }
  metadataAttention(detail: string): void {
    this.clearAccount('attention', detail);
  }
  protected setAccount(label: string | undefined, plan?: string,ready=true): void {
    this.pendingLogoutAccountId=undefined;
    // Official returned public account identifier, never a credential-derived key.
    const id = label
      ? createHash('sha256')
          .update(`${this.descriptor.id}\0${label}`)
          .digest('hex')
      : (this.accountId ?? randomUUID());
    const nextStatus=this.connectionEnabled?(ready?'connected':'connecting'):'disconnected';
    const changed =
      this.accountId !== id ||
      this.status !== nextStatus ||
      this.plan !== plan ||
      this.accountLabel !== label;
    if (this.accountId !== id || this.plan !== plan) {
      this.generation++;
      this.invalidate();
    }
    this.accountId = id;
    this.accountLabel = label;
    this.plan = plan;
    this.authentication = 'signed-in';
    this.status = nextStatus;
    this.detail = label ? '' : 'The runtime did not return an account label.';
    if (changed) this.changed();
  }
  protected clearAccount(
    state: ProviderConnection['state'],
    detail: string,
  ): void {
    if (
      this.status === state &&
      this.detail === detail &&
      this.accountId === undefined
    )
      return;
    this.generation++;
    this.accountId = undefined;
    this.accountLabel = undefined;
    this.plan = undefined;
    this.status = state;
    this.authentication = state === 'disconnected' ? 'signed-out' : state === 'connecting' ? 'signing-in' : 'error';
    this.detail = detail;
    this.invalidate();
    this.changed();
  }
  protected async ensure(): Promise<RpcPeer> {
    if (this.opening) return this.opening;
    if (this.peer) return this.peer;
    if (this.ownedPeers.size)
      throw new ProviderFault(
        'timeout',
        'An earlier owned runtime has not exited. Retry Disconnect before reconnecting.',
      );
    if (!this.factory) throw new ProviderFault('unavailable');
    const epoch = this.generation;
    const work = (async () => {
      let peer: RpcPeer;
      try {
        peer = await this.factory!();
      } catch (e) {
        if (!this.suspended && epoch === this.generation)
          this.clearAccount(
            e instanceof ProviderFault && e.code === 'setup-required' ? 'not-installed' : 'error',
            e instanceof ProviderFault && ['unsupported', 'setup-required'].includes(e.code)
              ? e.message
              : 'The provider engine could not start. Retry the connection.',
          );
        throw e;
      }
      this.ownedPeers.add(peer);
      if (epoch !== this.generation || this.suspended) {
        await this.closePeer(peer);
        throw new ProviderFault('stale-binding');
      }
      this.peer = peer;
      this.runtimeId = randomUUID();
      peer.onMessage((method, params, id) => {
        if (this.peer === peer) {
          try {
            this.message(method, params, id);
          } catch {
            if (id !== undefined) peer.reject(id);
          }
        }
      });
      peer.onClose(() => {
        if (this.peer === peer) {
          const reconnect=this.status==='connected'&&this.connectionEnabled&&!this.suspended&&!this.disposing;
          this.peer = null;
          this.clearAccount(
            'error',
            'The provider engine stopped. Active work failed; it will not be replayed.',
          );
          const epoch=this.generation;
          void this.closePeer(peer).then(()=>{
            this.crashes=this.crashes.filter(t=>Date.now()-t<60_000);
            if(!reconnect||this.disposing||this.suspended||this.generation!==epoch||this.crashes.length>=2)return;
            this.crashes.push(Date.now());
            this.restartTimer=setTimeout(()=>{this.restartTimer=undefined;if(this.disposing||this.suspended||this.generation!==epoch)return;void this.ensure().then(()=>this.readAccount()).catch(()=>undefined);},500*this.crashes.length);
          }).catch(()=>undefined);
        }
      });
      try {
        let timer:NodeJS.Timeout|undefined;
        try{await Promise.race([this.handshake(peer),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new ProviderFault('timeout')),20_000);})]);}finally{if(timer)clearTimeout(timer);}
        if (this.peer !== peer) throw new ProviderFault('stale-binding');
        return peer;
      } catch (e) {
        const current = this.peer === peer;
        if (current) this.peer = null;
        await this.closePeer(peer);
        if (current && !this.suspended)
          this.clearAccount(
            e instanceof ProviderFault && e.code === 'auth-mode-rejected'
              ? 'attention'
              : 'unsupported',
            e instanceof ProviderFault && e.code === 'auth-mode-rejected'
              ? e.message
              : 'The selected runtime did not pass the supported protocol handshake.',
          );
        throw e;
      }
    })();
    this.opening = work;
    try {
      return await work;
    } finally {
      if (this.opening === work) this.opening = null;
    }
  }
  protected ready(): RpcPeer {
    if (!this.peer || this.status !== 'connected')
      throw new ProviderFault('auth-required');
    return this.peer;
  }
  async inspect(): Promise<ProviderConnection> {
    // A passive status query can read a Windows-wide provider credential.
    if (!this.connectionEnabled || this.requiresSignIn || this.canRestoreAccount?.() === false) return this.connection();
    if (
      !this.factory ||
      this.suspended ||
      this.status === 'connecting' ||
      this.status === 'unsupported' ||
      this.status === 'error'
    )
      return this.connection();
    try {
      await this.ensure();
      await this.readAccount();
    } catch {
      /* Per-provider unavailable state is rendered. */
    }
    return this.connection();
  }
  async configure(factory: RpcFactory): Promise<void> {
    await this.disconnect();
    this.factory = factory;
    this.authentication='unknown';this.accountId=undefined;this.accountLabel=undefined;this.plan=undefined;
    this.suspended = false;
    this.status = 'disconnected';
    this.detail = 'Runtime selected. Connect with your subscription.';
    this.changed();
  }
  protected async closePeer(peer: RpcPeer): Promise<void> {
    await peer.close();
    this.ownedPeers.delete(peer);
  }
  async disconnect(): Promise<void> {
    if(this.restartTimer){clearTimeout(this.restartTimer);this.restartTimer=undefined;}
    if (!this.disposing) this.connectionEnabled = false;
    this.suspended = true;
    this.login = undefined;
    this.peer = null;
    this.generation++;
    this.invalidate();
    this.status = 'disconnected';
    this.detail = 'Disconnected in MuxCode. Runtime credentials are retained.';
    this.changed();
    await Promise.allSettled(
      [...this.ownedPeers].map((peer) => this.closePeer(peer)),
    );
    await this.opening?.catch(() => undefined);
    const results = await Promise.allSettled(
      [...this.ownedPeers].map((peer) => this.closePeer(peer)),
    );
    if (results.some((r) => r.status === 'rejected')) {
      this.clearAccount(
        'error',
        'An owned runtime has not exited. Retry disconnect before reconnecting or quitting.',
      );
      throw new ProviderFault('timeout', this.detail);
    }
  }
  async dispose(): Promise<void> {
    this.disposing = true;
    await this.disconnect();
    this.listeners.clear();
  }
  protected async logoutWith(operation: (peer: RpcPeer) => Promise<void>): Promise<void> {
    this.pendingLogoutAccountId??=this.accountId;
    this.requiresSignIn = true;
    this.connectionEnabled = false;
    this.suspended = false;
    this.generation++;
    this.invalidate();
    this.authentication = 'unknown';
    this.status = 'disconnected';
    this.changed();
    try {
      const peer = await this.ensure();
      await operation(peer);
      this.pendingLogoutAccountId=undefined;
      this.clearAccount('disconnected', 'Signed out of the official runtime. Browser SSO may still be active.');
      await this.disconnect();
    } catch (error) {
      this.clearAccount('error', error instanceof ProviderFault&&error.code==='stale-binding'?error.message:'Official sign-out could not be confirmed. Retry Sign out; execution is disabled.');
      throw new ProviderFault('transport', this.detail);
    }
  }
  protected assertLogoutIdentity(label:unknown):void{
    if(this.pendingLogoutAccountId&&(typeof label!=='string'||createHash('sha256').update(`${this.descriptor.id}\0${label}`).digest('hex')!==this.pendingLogoutAccountId))throw new ProviderFault('stale-binding','The official account changed. Sign in explicitly to choose the intended account before retrying logout.');
  }
  subscribe(fn: (event: ProviderEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  protected abstract handshake(peer: RpcPeer): Promise<void>;
  protected abstract readAccount(): Promise<void>;
  protected abstract message(
    method: string,
    params: RpcObject,
    id?: string | number,
  ): void;
  protected abstract invalidate(): void;
  abstract connect(mode?: 'browser' | 'device'): Promise<ProviderConnection>;
  abstract cancelConnect(): Promise<void>;
  abstract models(sessionId?: string): Promise<readonly ProviderModel[]>;
  abstract create(
    projectPath: string,
    modelId?: string,
  ): Promise<AdapterSession>;
  abstract send(
    sessionId: string,
    input: ProviderInput,
    sink: AdapterTurn,
    signal?: AbortSignal,
  ): Promise<{ text: string; stopped: boolean }>;
  abstract usage(): Promise<ProviderUsageSnapshot>;
}
