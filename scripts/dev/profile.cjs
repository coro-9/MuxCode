// Select the real data/crypto root synchronously, before Electron readiness.
// Reuse the application's compiled resolver; never infer or migrate a profile.
const fs=require('node:fs');
function configurePrimaryProfile(app,chooseDataRoot){
 if(app.isReady())throw Error('DEV_PROFILE_SELECTION_TOO_LATE');
 const choice=chooseDataRoot(app.getPath('appData'));
 fs.mkdirSync(choice.root,{recursive:true});
 app.setPath('userData',choice.root);
 app.setPath('sessionData',choice.root);
 return choice.root;
}
function resolveNetworkMode(profile,requested){
 if(requested!==undefined&&!['offline','enabled'].includes(requested))throw Error('Network must be offline or enabled');
 return requested??(profile==='primary'?'enabled':'offline');
}
module.exports={configurePrimaryProfile,resolveNetworkMode};
