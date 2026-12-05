import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtempSync,mkdirSync,symlinkSync,linkSync,writeFileSync,readFileSync,readdirSync,rmSync,truncateSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chooseDataRoot,recordDataCompatibility,isElectronBootstrapOnly} from './data-compatibility.js';
describe('MuxCode userData compatibility',()=>{
  it('retains roots containing only Electron state or unknown future files',()=>{for(const name of ['Cookies','Local Storage','future-state.bin']){const root=mkdtempSync(join(tmpdir(),'mux02-data-'));try{const old=join(root,'muse-code-desktop');mkdirSync(old);writeFileSync(join(old,name),'preserved');assert.equal(chooseDataRoot(root).root,old);}finally{rmSync(root,{recursive:true,force:true});}}});
  it('keeps all legacy app-owned bytes in place, including unknown profile IDs and binary assets',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-data-'));try{const legacy=join(root,'muse-code-desktop');mkdirSync(join(legacy,'avatars'),{recursive:true});const raw=JSON.stringify({version:1,profile:{avatar:{kind:'preset',presetId:'future-avatar'},frameStyle:'future-frame',bannerPresetId:'future-banner'}});writeFileSync(join(legacy,'profile.json'),raw);writeFileSync(join(legacy,'avatars','fixture'),Buffer.from([1,2,3]));for(const f of ['preferences','projects','auth-state','runtime-endpoint','window-state'])writeFileSync(join(legacy,f+'.json'),'{"preserved":true}');const choice=chooseDataRoot(root);assert.equal(choice.root,legacy);recordDataCompatibility(choice);recordDataCompatibility(chooseDataRoot(root));assert.equal(readFileSync(join(legacy,'profile.json'),'utf8'),raw);assert.deepEqual(readFileSync(join(legacy,'avatars','fixture')),Buffer.from([1,2,3]));for(const f of ['preferences','projects','auth-state','runtime-endpoint','window-state'])assert.equal(readFileSync(join(legacy,f+'.json'),'utf8'),'{"preserved":true}');}finally{rmSync(root,{recursive:true,force:true});}
  });
  it('refuses conflicting roots and preserves both without a blind merge',()=>{const root=mkdtempSync(join(tmpdir(),'mux02-data-'));try{for(const d of ['muse-code-desktop','MuxCode']){mkdirSync(join(root,d));writeFileSync(join(root,d,'projects.json'),d);}assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_CONFLICT/);for(const d of ['muse-code-desktop','MuxCode'])assert.equal(readFileSync(join(root,d,'projects.json'),'utf8'),d);}finally{rmSync(root,{recursive:true,force:true});}});
  it('recovers an interrupted marker write and ignores an empty legacy folder',()=>{const root=mkdtempSync(join(tmpdir(),'mux02-data-'));try{mkdirSync(join(root,'Muse Code'));const choice=chooseDataRoot(root);assert.equal(choice.root,join(root,'MuxCode'));mkdirSync(choice.root);writeFileSync(join(choice.root,'muxcode-migration-v1.json.staging'),'interrupted');recordDataCompatibility(choice);assert.equal(chooseDataRoot(root).root,choice.root);}finally{rmSync(root,{recursive:true,force:true});}});
  it('rejects unknown marker versions rather than opening blank state',()=>{const root=mkdtempSync(join(tmpdir(),'mux02-data-'));try{mkdirSync(join(root,'MuxCode'));writeFileSync(join(root,'MuxCode','muxcode-migration-v1.json'),'{"version":99}');assert.throws(()=>chooseDataRoot(root),/DATA_MARKER_INVALID/);}finally{rmSync(root,{recursive:true,force:true});}});
});

describe('marked legacy plus bounded Chromium bootstrap caches',()=>{
  const key='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',marker='muxcode-migration-v1.json';
  function fixture(marked=true){
    const root=mkdtempSync(join(tmpdir(),'mux-data-cache-')),legacy=join(root,'muse-code-desktop'),current=join(root,'MuxCode');
    mkdirSync(legacy);writeFileSync(join(legacy,'projects.json'),'{"saved":"must remain"}');
    if(marked)recordDataCompatibility({root:legacy,legacy:true,version:1});
    mkdirSync(current);writeFileSync(join(current,'Local State'),'{"browser":{"enabled_labs_experiments":[]}}');
    const shader=join(current,'ShaderCache'),gpu=join(current,'GPUPersistentCache'),dawn=join(gpu,'DawnGraphiteCache'),cache=join(dawn,key);
    mkdirSync(shader);mkdirSync(cache,{recursive:true});
    for(const name of ['index','data_0','data_1','data_2','data_3'])writeFileSync(join(shader,name),Buffer.from([1,2,3]));
    for(const name of ['cache.db','cache.db-wal','cache.journal'])writeFileSync(join(cache,name),Buffer.from([4,5,6]));
    return {root,legacy,current,shader,gpu,dawn,cache};
  }
  function snapshot(dir:string):Record<string,string>{
    const result:Record<string,string>={};
    const visit=(at:string,prefix:string)=>{for(const n of readdirSync(at,{withFileTypes:true})){const relative=prefix+n.name;if(n.isDirectory()){result[relative+'/']='directory';visit(join(at,n.name),relative+'/');}else result[relative]=readFileSync(join(at,n.name)).toString('hex');}};
    visit(dir,'');return result;
  }
  it('selects one marked legacy root and preserves all legacy/cache bytes across repeated launches',()=>{
    const f=fixture();try{const before=snapshot(f.root);for(let i=0;i<3;i++){const c=chooseDataRoot(f.root);assert.equal(c.root,f.legacy);recordDataCompatibility(c);}assert.deepEqual(snapshot(f.root),before);}finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('accepts safe partial/empty recognized cache directories while Chromium initializes them',()=>{
    const f=fixture();try{
      for(const dir of [f.shader,f.cache])for(const n of readdirSync(dir))rmSync(join(dir,n));
      assert.equal(chooseDataRoot(f.root).root,f.legacy);
      rmSync(f.cache,{recursive:true});assert.equal(chooseDataRoot(f.root).root,f.legacy);
      rmSync(f.dawn,{recursive:true});assert.equal(chooseDataRoot(f.root).root,f.legacy);
      rmSync(f.gpu,{recursive:true});writeFileSync(join(f.shader,'index'),'partial');assert.equal(chooseDataRoot(f.root).root,f.legacy);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('never reads cache contents or rejects a regular cache solely for its size',t=>{
    const f=fixture();try{
      truncateSync(join(f.cache,'cache.db'),129*1024*1024);
      const realRead=fs.readFileSync;
      t.mock.method(fs,'readFileSync',function(...args:Parameters<typeof fs.readFileSync>){
        if(typeof args[0]==='number')assert.ok(fs.fstatSync(args[0]).size<1024*1024,'only bounded Local State/marker content is read');
        return Reflect.apply(realRead,fs,args);
      });
      assert.equal(chooseDataRoot(f.root).root,f.legacy);
    }finally{t.mock.restoreAll();rmSync(f.root,{recursive:true,force:true});}
  });
  it('requires a valid legacy retain-in-place marker for the extra-cache exception',()=>{
    const f=fixture(false);try{
      assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
      for(const body of ['not json','null','[]','{"version":99}',JSON.stringify({version:1,strategy:'retain-in-place',directory:'MuxCode'}),JSON.stringify({version:1,strategy:'copy',directory:'muse-code-desktop'})]){
        writeFileSync(join(f.legacy,marker),body);assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
      }
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('does not infer a legacy profile when only MuxCode exists, or choose between two legacy profiles',()=>{
    const f=fixture();try{
      const second=join(f.root,'Muse Code');mkdirSync(second);writeFileSync(join(second,'projects.json'),'saved');recordDataCompatibility({root:second,legacy:true,version:1});
      assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
      rmSync(second,{recursive:true});rmSync(f.legacy,{recursive:true});assert.equal(chooseDataRoot(f.root).root,f.current);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects unknown entries at every accepted cache depth and meaningful current-profile state',()=>{
    const f=fixture();try{
      for(const dir of [f.current,f.shader,f.gpu,f.dawn,f.cache]){
        const p=join(dir,'unknown-state');writeFileSync(p,'preserve');assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);assert.equal(readFileSync(p,'utf8'),'preserve');rmSync(p);
      }
      for(const name of ['projects.json','Preferences','Cookies',marker]){writeFileSync(join(f.current,name),'{}');assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);rmSync(join(f.current,name));}
      mkdirSync(join(f.dawn,'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'));assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects malformed cache keys and directories occupying expected file leaves',()=>{
    const f=fixture();try{
      rmSync(f.cache,{recursive:true});
      for(const bad of ['lowercase','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA0','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']){const p=join(f.dawn,bad);mkdirSync(p);assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);rmSync(p,{recursive:true});}
      rmSync(join(f.shader,'index'));mkdirSync(join(f.shader,'index'));assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects missing, malformed, and oversized Local State alongside caches',()=>{
    const f=fixture();try{
      const p=join(f.current,'Local State');rmSync(p);assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
      for(const body of ['null','[]','not-json','"text"','']){writeFileSync(p,body);assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);}
      writeFileSync(p,JSON.stringify({large:'x'.repeat(1024*1024)}));assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects hardlinked Local State, marker, and recognized cache files without changing either link',()=>{
    const f=fixture();try{
      for(const p of [join(f.current,'Local State'),join(f.legacy,marker),join(f.shader,'index'),join(f.cache,'cache.db')]){
        const alias=join(f.root,'linked-original');
        const before=readFileSync(p), original=fs.lstatSync(p,{bigint:true});
        linkSync(p,alias);
        try {
          assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
          for(const name of [p,alias]){
            const linked=fs.lstatSync(name,{bigint:true});
            assert.equal(linked.dev,original.dev);assert.equal(linked.ino,original.ino);
            assert.equal(linked.nlink,2n);assert.equal(linked.size,original.size);
          }
        } finally { fs.unlinkSync(alias); }
        assert.deepEqual(readFileSync(p),before);
      }
    }finally{rmSync(f.root,{recursive:true,force:true});}
  });
  it('rejects junctions at every recognized cache-directory level',()=>{
    for(const level of ['shader','gpu','dawn','cache'] as const){const f=fixture();try{
      const outside=join(f.root,'physical-cache');mkdirSync(outside);rmSync(f[level],{recursive:true});symlinkSync(outside,f[level],'junction');assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);assert.deepEqual(readdirSync(outside),[]);
    }finally{rmSync(f.root,{recursive:true,force:true});}}
  });
  it('fails closed on an inaccessible recognized cache file',t=>{
    const f=fixture();try{
      const realOpen=fs.openSync,p=join(f.cache,'cache.db');
      t.mock.method(fs,'openSync',function(...args:Parameters<typeof fs.openSync>){if(args[0]===p)throw Object.assign(new Error('synthetic access denied'),{code:'EACCES'});return Reflect.apply(realOpen,fs,args);});
      assert.throws(()=>chooseDataRoot(f.root),/DATA_ROOT_CONFLICT/);
    }finally{t.mock.restoreAll();rmSync(f.root,{recursive:true,force:true});}
  });
});
/** P0 first-run repair: Electron bootstrap exhaust must not poison launch. */
describe('fresh legacy to MuxCode first launch (P0)',()=>{
  /** Canonical fixture: populated legacy root + stray Chromium bootstrap file. */
  const seedLegacy=(root:string)=>{
    const legacy=join(root,'muse-code-desktop');mkdirSync(legacy,{recursive:true});
    writeFileSync(join(legacy,'profile.json'),'{"version":1,"displayName":"Ada"}');
    writeFileSync(join(legacy,'projects.json'),'{"projects":[]}');
    writeFileSync(join(legacy,'preferences.json'),'{"theme":"dark"}');
    writeFileSync(join(legacy,'window-state.json'),'{"bounds":{}}');
    writeFileSync(join(legacy,'auth-state.json'),'{"lastProven":false}');
    return legacy;
  };
  /** Chromium writes this BEFORE app logic redirects userData (proven 434 B dict). */
  const seedBootstrap=(root:string,body='{"browser":{"window_placement":{}}}')=>{
    const fresh=join(root,'MuxCode');mkdirSync(fresh,{recursive:true});
    writeFileSync(join(fresh,'Local State'),body);return fresh;
  };
  it('selects the legacy root when MuxCode holds only Electron bootstrap state',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);
      // Bootstrap appears between process start and compatibility logic.
      const fresh=seedBootstrap(root);
      const choice=chooseDataRoot(root);
      assert.equal(choice.root,legacy);assert.equal(choice.legacy,true);
      assert.ok(isElectronBootstrapOnly(fresh));
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('first launch succeeds and repeated launches do not re-poison',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);const fresh=seedBootstrap(root);
      const first=chooseDataRoot(root);recordDataCompatibility(first);
      const marker=readFileSync(join(legacy,'muxcode-migration-v1.json'),'utf8');
      for(let i=0;i<5;i++){
        const again=chooseDataRoot(root);
        assert.equal(again.root,legacy,`launch ${i+2} stays on the legacy root`);
        recordDataCompatibility(again);
      }
      assert.equal(readFileSync(join(legacy,'muxcode-migration-v1.json'),'utf8'),marker);
      assert.deepEqual(readdirSync(fresh),['Local State']);
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('preserves profile/projects/preferences/window/auth bytes and migrates no credentials',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);const fresh=seedBootstrap(root);
      const before=new Map(['profile.json','projects.json','preferences.json','window-state.json','auth-state.json'].map(f=>[f,readFileSync(join(legacy,f),'utf8')] as [string,string]));
      const choice=chooseDataRoot(root);recordDataCompatibility(choice);
      for(const [f,raw] of before)assert.equal(readFileSync(join(legacy,f),'utf8'),raw,`${f} byte-identical`);
      assert.deepEqual(readdirSync(fresh),['Local State']);
      assert.ok(!readdirSync(legacy).includes('Local State'));
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('still fails closed on meaningful MuxCode state (conflict, unknown files, marker)',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      seedLegacy(root);
      for(const extra of ['projects.json','Preferences','notes.txt','muxcode-migration-v1.json']){
        const fresh=join(root,'MuxCode');mkdirSync(fresh,{recursive:true});
        writeFileSync(join(fresh,'Local State'),'{"browser":{}}');
        writeFileSync(join(fresh,extra),'{"meaningful":true}');
        assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_CONFLICT/,extra);
        rmSync(fresh,{recursive:true,force:true});
      }
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('treats bootstrap-adjacent edge shapes as meaningful, never ignorable',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);const fresh=join(root,'MuxCode');mkdirSync(fresh,{recursive:true});
      // Corrupt, array, scalar, and empty Local State bodies stay strict.
      for(const body of ['not-json{{{','[1,2]','"text"', '']){
        writeFileSync(join(fresh,'Local State'),body);
        assert.ok(!isElectronBootstrapOnly(fresh),`rejects ${JSON.stringify(body)}`);
        assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_CONFLICT/);
      }
      // A Local State directory or symlink is meaningful state, not exhaust.
      rmSync(join(fresh,'Local State'));mkdirSync(join(fresh,'Local State'));
      assert.ok(!isElectronBootstrapOnly(fresh));
      assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_CONFLICT/);
      rmSync(join(fresh,'Local State'),{recursive:true,force:true});
      // A lone junction/symlink named Local State is a link, not exhaust:
      // the single-entry shape reaches the isFile gate and must fail it.
      symlinkSync(legacy,join(fresh,'Local State'),'junction');
      assert.ok(!isElectronBootstrapOnly(fresh));
      assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_CONFLICT/);
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('keeps a linked MuxCode root fail-closed',(t)=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);
      const linked=join(root,'MuxCode');
      // beta.12.8 TH-03: symlink creation needs a privilege stock Windows
      // lacks. Probe it; when the environment cannot create the link at all,
      // report SKIP_UNSUPPORTED_ENVIRONMENT rather than a fake PASS — the
      // security assertion itself is unchanged and still runs wherever the
      // capability exists.
      try{symlinkSync(legacy,linked);}
      catch(e){
        const code=(e as NodeJS.ErrnoException).code;
        if(code==='EPERM'||code==='ENOTSUP'||code==='EACCES'){
          t.skip(`SKIP_UNSUPPORTED_ENVIRONMENT: symlink creation unavailable (${code})`);
          return;
        }
        throw e;
      }
      // A MuxCode root that is itself a symlink still fails closed.
      assert.throws(()=>chooseDataRoot(root),/DATA_ROOT_LINK/);
    }finally{rmSync(root,{recursive:true,force:true});}
  });
  it('an empty MuxCode root never steals ownership from populated legacy',()=>{
    const root=mkdtempSync(join(tmpdir(),'mux02-firstrun-'));try{
      const legacy=seedLegacy(root);
      const linked=join(root,'MuxCode');mkdirSync(linked);
      assert.equal(chooseDataRoot(root).root,legacy);
    }finally{rmSync(root,{recursive:true,force:true});}
  });
});
