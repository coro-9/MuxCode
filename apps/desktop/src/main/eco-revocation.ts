import {createServer,createConnection,type Server,type Socket} from 'node:net';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

/** Ephemeral local authority channel, never a provider credential. */
export interface EcoLease { endpoint:string; token:string; }
type Grant={expires:number;sockets:Set<Socket>};
export class EcoLeaseHost {
  private readonly endpoint=process.platform==='win32'?`\\\\.\\pipe\\muxcode-eco-${process.pid}-${randomUUID()}`:join(tmpdir(),`muxcode-eco-${process.pid}-${randomUUID()}.sock`);
  private readonly grants=new Map<string,Grant>();
  private readonly sockets=new Set<Socket>();
  private server:Server|undefined;
  private starting:Promise<void>|undefined;
  private timer:ReturnType<typeof setInterval>|undefined;
  private closed=false;
  private epoch=0;
  constructor(private readonly enabled:()=>boolean){}
  /** Called synchronously on Settings authority changes; timer also catches expiry. */
  refresh():void {
    if(this.closed||!this.enabled()){
      this.epoch++;
      for(const socket of this.sockets)socket.destroy();
      this.grants.clear();
      return;
    }
    for(const [token,grant]of this.grants)if(!grant.sockets.size&&grant.expires<Date.now())this.grants.delete(token);
  }
  private start():Promise<void>{
    return this.starting??=new Promise((resolve,reject)=>{
      const server=this.server=createServer(socket=>{
        this.sockets.add(socket);socket.on('error',()=>{});
        let pending='',authenticated=false,grant:Grant|undefined;
        socket.setTimeout(2000,()=>socket.destroy());
        socket.on('close',()=>{this.sockets.delete(socket);grant?.sockets.delete(socket);});
        socket.on('data',bytes=>{
          if(authenticated){socket.destroy();return;}
          pending+=bytes.toString('utf8');
          if(pending.length>128){socket.destroy();return;}
          if(!pending.endsWith('\n'))return;
          const token=pending.trim();grant=this.grants.get(token);
          if(!grant||grant.expires<Date.now()||this.closed||!this.enabled()){socket.destroy();return;}
          authenticated=true;grant.sockets.add(socket);socket.setTimeout(0);socket.write('active\n');
        });
      });
      server.maxConnections=64;
      server.on('error',reject);
      server.listen(this.endpoint,()=>{server.unref();resolve();});
      this.timer=setInterval(()=>this.refresh(),100);this.timer.unref();
    });
  }
  async grant():Promise<EcoLease|null>{
    this.refresh();if(this.closed||!this.enabled())return null;
    const epoch=this.epoch;await this.start();
    if(this.closed||!this.enabled()||epoch!==this.epoch||this.grants.size>=256)return null;
    const token=randomUUID();this.grants.set(token,{expires:Date.now()+300_000,sockets:new Set()});
    return{endpoint:this.endpoint,token};
  }
  dispose():void {
    this.closed=true;this.refresh();if(this.timer)clearInterval(this.timer);this.server?.close();
  }
}

/** Connection loss is permanent revocation for this session, including MAIN exit. */
export async function connectEcoLease(lease:EcoLease):Promise<{signal:AbortSignal;close:()=>void}>{
  if(!lease.endpoint||lease.endpoint.length>256||!/^[-a-f0-9]{36}$/.test(lease.token))throw Error('ECO_LEASE_REQUIRED');
  const controller=new AbortController(),socket=createConnection(lease.endpoint);
  const close=()=>{controller.abort();socket.destroy();};
  await new Promise<void>((resolve,reject)=>{
    let ready=false,buffer='';
    const failed=()=>{close();if(!ready)reject(Error('ECO_LEASE_UNAVAILABLE'));};
    socket.setTimeout(2000,failed);socket.on('error',failed);socket.on('close',failed);
    socket.on('connect',()=>socket.write(lease.token+'\n'));
    socket.on('data',bytes=>{
      buffer+=bytes.toString('utf8');
      if(buffer.length>32){failed();return;}
      if(buffer==='active\n'&&!ready){ready=true;socket.setTimeout(0);resolve();}
      else if(ready||buffer.includes('\n'))failed();
    });
  });
  return{signal:controller.signal,close};
}
