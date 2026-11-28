/** UI dismissal observation only: no IPC invoke, execution, approvals or global keyboard interception. */
export function observeMediaEscape(contents:{on:(name:'before-input-event',fn:(event:unknown,input:{type:string;key:string;isAutoRepeat?:boolean})=>void)=>unknown;send:(channel:string,payload:unknown)=>void}){
 contents.on('before-input-event',(_event,input)=>{if(input.type==='keyDown'&&input.key==='Escape'&&!input.isAutoRepeat)contents.send('ui:media-escape',{at:Date.now()});});
}
