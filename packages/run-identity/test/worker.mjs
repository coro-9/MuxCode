import {RunIdentityStore} from '../src/index.mjs';
const [root,id,mode]=process.argv.slice(2);
function reserve(){try{new RunIdentityStore(root).reserve(id);return{result:'reserved'};}catch(error){return{result:'denied',code:error.code};}}
if(mode==='race'){process.on('message',message=>{if(message==='go'){process.send(reserve());process.disconnect();}});process.send({ready:true});}
else console.log(JSON.stringify(reserve()));
