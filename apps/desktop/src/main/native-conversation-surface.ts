import {Menu,dialog,type BrowserWindow,type MenuItemConstructorOptions} from 'electron';
import type {NativeAuthorityOption,NativeAuthoritySurface} from './trusted-conversation-authority.js';
const label=(s:string)=>s.replace(/[\r\n\t]/g,' ').replaceAll('&','&&').slice(0,180);
/** Only MAIN constructs these native Menu callbacks. No select-result IPC exists. */
export function nativeConversationSurface(window:()=>BrowserWindow|null,flush:()=>Promise<void>):NativeAuthoritySurface {
 const pendingDialogs=new Set<AbortController>(),pendingMenus=new Set<Menu>();
 return{
  cancelPending:()=>{for(const c of pendingDialogs)c.abort();const w=window();for(const menu of pendingMenus)menu.closePopup(w&&!w.isDestroyed()?w:undefined);},
  flush,
  resume:()=>{const w=window();if(w&&!w.isDestroyed())w.webContents.send('persistence:resume',{});},
  choose:options=>new Promise<string|null>((resolve,reject)=>{
   const w=window();if(!w||w.isDestroyed()){reject(Error('WINDOW_UNAVAILABLE'));return;}
   let chosen:string|null=null;
   const groups=new Map<string,NativeAuthorityOption[]>();
   for(const item of options){const key=item.group??'Conversations';groups.set(key,[...(groups.get(key)??[]),item]);}
   const items:MenuItemConstructorOptions[]=[];
   for(const[group,rows]of groups){
    const pages:MenuItemConstructorOptions[]=[];
    for(let start=0;start<rows.length;start+=40){
     const page=rows.slice(start,start+40).map(item=>({label:label(item.label),click:()=>{chosen=item.key;}}));
     if(rows.length<=40)pages.push(...page);
     else pages.push({label:`${start+1}–${Math.min(start+40,rows.length)}`,submenu:page});
    }
    items.push({label:label(group),submenu:pages});
   }
   items.push({type:'separator'},{label:'Cancel',click:()=>{chosen=null;}});
   const menu=Menu.buildFromTemplate(items);
   pendingMenus.add(menu);menu.popup({window:w,callback:()=>{pendingMenus.delete(menu);resolve(chosen);}});
  }),
  chooseMany:async options=>{
   const chosen=new Set<string>();
   for(;;){
    const action=await new Promise<string|null>((resolve,reject)=>{
     const w=window();if(!w||w.isDestroyed()){reject(Error('WINDOW_UNAVAILABLE'));return;}
     let result:string|null=null;
     const groups=new Map<string,NativeAuthorityOption[]>();
     for(const item of options){const key=item.group??'Files';groups.set(key,[...(groups.get(key)??[]),item]);}
     const template:MenuItemConstructorOptions[]=[];
     for(const[group,rows]of groups){const pages:MenuItemConstructorOptions[]=[];
      for(let i=0;i<rows.length;i+=40){const page:MenuItemConstructorOptions[]=rows.slice(i,i+40).map(item=>({label:label(item.label),type:'checkbox',checked:chosen.has(item.key),click:()=>{result=item.key;}}));
       pages.push({label:rows.length<=40?label(group):String(i+1)+'–'+Math.min(i+40,rows.length),submenu:page});}
      template.push({label:label(group),submenu:pages});}
     template.push({type:'separator'},{label:'Read selected files ('+chosen.size+'/8)',enabled:chosen.size>0,click:()=>{result='__done';}},{label:'Cancel'});
     const menu=Menu.buildFromTemplate(template);pendingMenus.add(menu);menu.popup({window:w,callback:()=>{pendingMenus.delete(menu);resolve(result);}});
    });
    if(action===null)return null;if(action==='__done')return [...chosen];
    if(chosen.has(action))chosen.delete(action);else if(chosen.size<8)chosen.add(action);
   }
  },
  confirm:async(message,detail)=>{
   const w=window();if(!w||w.isDestroyed())throw Error('WINDOW_UNAVAILABLE');
   const controller=new AbortController();pendingDialogs.add(controller);
   try{const result=await dialog.showMessageBox(w,{type:'question',title:'MuxCode — trusted authorization',message,detail,signal:controller.signal,
    buttons:['Cancel','Authorize this action'],defaultId:0,cancelId:0,noLink:true});
   return !controller.signal.aborted&&result.response===1;}finally{pendingDialogs.delete(controller);}
  },
  confirmTask:async(message,detail)=>{
   const w=window();if(!w||w.isDestroyed())throw Error('WINDOW_UNAVAILABLE');
   const controller=new AbortController();pendingDialogs.add(controller);
   try{const result=await dialog.showMessageBox(w,{type:'question',title:'MuxCode — trusted authorization',message,detail,signal:controller.signal,
    buttons:['Cancel','Stop task','Authorize this action'],defaultId:0,cancelId:0,noLink:true});
    if(controller.signal.aborted||w.isDestroyed()||window()!==w)return false;
    return result.response===1?'stop':result.response===2;
   }catch(error){if(controller.signal.aborted||w.isDestroyed()||window()!==w)return false;throw error;}
   finally{pendingDialogs.delete(controller);}
  },
 };
}
