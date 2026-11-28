import '../../apps/desktop/src/preload/muxboost.js';
import {contextBridge,ipcRenderer} from 'electron';
contextBridge.exposeInMainWorld('reviewFixture',{call:(name:string,...args:unknown[])=>ipcRenderer.invoke('review:call',name,...args),onEvent:(name:string,fn:(value:unknown)=>void)=>{const listener=(_e:unknown,value:unknown)=>fn(value);ipcRenderer.on(name,listener);return()=>ipcRenderer.removeListener(name,listener);}});

