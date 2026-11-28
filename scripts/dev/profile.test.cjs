const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {configurePrimaryProfile,resolveNetworkMode}=require('./profile.cjs');
test('primary launch is normal by default; isolated preview stays offline and explicit overrides win',()=>{
 assert.equal(resolveNetworkMode('primary'),'enabled');
 assert.equal(resolveNetworkMode('isolated'),'offline');
 assert.equal(resolveNetworkMode('primary','offline'),'offline');
 assert.equal(resolveNetworkMode('isolated','enabled'),'enabled');
 assert.throws(()=>resolveNetworkMode('primary','on'),/Network/);
});
test('primary crypto root is selected before readiness and without credential copying',()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'mux-primary-profile-'));const calls=[];const app={isReady:()=>false,getPath:k=>{assert.equal(k,'appData');return root;},setPath:(k,v)=>calls.push([k,v])};const selected=path.join(root,'legacy');assert.equal(configurePrimaryProfile(app,p=>{assert.equal(p,root);return {root:selected};}),selected);assert.deepEqual(calls,[['userData',selected],['sessionData',selected]]);assert.deepEqual(fs.readdirSync(selected),[]);});
test('late selection is rejected before reading or changing profile state',()=>{assert.throws(()=>configurePrimaryProfile({isReady:()=>true},()=>{throw Error('must not resolve');}),/TOO_LATE/);});
test('ambiguous roots retain the resolver failure without a fallback',()=>{let wrote=false;assert.throws(()=>configurePrimaryProfile({isReady:()=>false,getPath:()=>'/fixture',setPath:()=>{wrote=true;}},()=>{throw Error('DATA_ROOT_CONFLICT');}),/DATA_ROOT_CONFLICT/);assert.equal(wrote,false);});
