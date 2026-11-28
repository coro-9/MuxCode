import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MuseIdleClock,type IdleClock} from './muse-idle-clock.js';
import {defaultPreferences,validatePreferences,patchPreferences} from '@muse-code-desktop/domain/preferences';
function fixture(){let now=0,safe=true,sleeps=0,id=0;const timers=new Map<number,{at:number;fn:()=>void}>();const clock:IdleClock={now:()=>now,set:(fn,delay)=>{const n=++id;timers.set(n,{at:now+delay,fn});return n;},clear:h=>{timers.delete(h as number);}};
 const idle=new MuseIdleClock(()=>safe,async()=>{sleeps++;},clock);return{idle,timers,sleeps:()=>sleeps,safe:(v:boolean)=>{safe=v;},tick:(ms:number)=>{now+=ms;for(const[n,t]of [...timers])if(t.at<=now){timers.delete(n);t.fn();}},now:()=>now};}
test('global default, four exact options, corrupt value migration and restart persistence',()=>{
 assert.equal(defaultPreferences().museAutoSleepMinutes,5);
 for(const value of [1,5,15,'never']as const){const p=patchPreferences(defaultPreferences(),{museAutoSleepMinutes:value});assert.equal(validatePreferences(JSON.parse(JSON.stringify(p))).museAutoSleepMinutes,value);}
 for(const value of [0,-1,4,60,NaN,Infinity,'1',null,{},undefined])assert.equal(validatePreferences({museAutoSleepMinutes:value}).museAutoSleepMinutes,5);
});
for(const minutes of [1,5,15]as const)test(`${minutes} minute exact monotonic deadline`,()=>{const f=fixture();f.idle.configure(minutes);f.tick(minutes*60000-1);assert.equal(f.sleeps(),0);f.tick(1);assert.equal(f.sleeps(),1);f.tick(9000000);assert.equal(f.sleeps(),1);});
test('later activity/work-completion boundary wins; >1 minute active work never sleeps',()=>{const f=fixture();f.idle.configure(1);f.tick(40000);f.idle.activity();f.tick(59000);assert.equal(f.sleeps(),0);f.safe(false);f.idle.recheck();f.tick(180000);assert.equal(f.sleeps(),0);f.safe(true);f.idle.activity();f.tick(59999);assert.equal(f.sleeps(),0);f.tick(1);assert.equal(f.sleeps(),1);});
test('all shared-host work vetoes deadline, no polling until a completion event',()=>{const f=fixture();f.idle.configure(1);f.safe(false);f.tick(60000);assert.equal(f.sleeps(),0);assert.equal(f.timers.size,0);f.tick(1000000);assert.equal(f.sleeps(),0);f.safe(true);f.idle.activity();f.tick(60000);assert.equal(f.sleeps(),1);});
test('1 to 5 to 15 to Never to 1 cancels stale callbacks with at most one deadline',()=>{const f=fixture();let stale:(()=>void)|undefined;for(const v of [1,5,15,'never',1]as const){stale=[...f.timers.values()][0]?.fn;f.idle.configure(v);stale?.();assert.equal(f.sleeps(),0);assert.ok(f.timers.size<=1);}f.tick(60000);assert.equal(f.sleeps(),1);});
test('Never while suspended cannot wake; resume boundary resets; Quit cancels scheduler',()=>{const f=fixture();f.safe(false);f.idle.configure('never');f.tick(3600000);assert.equal(f.sleeps(),0);f.safe(true);f.idle.configure(1);f.idle.activity();f.tick(59999);assert.equal(f.sleeps(),0);f.idle.dispose();f.tick(999999);assert.equal(f.sleeps(),0);assert.equal(f.timers.size,0);});
