import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {assertOfficialCodexRouting,officialCodexChatgptBase,CODEX_SUBSCRIPTION_ROUTING_ERROR} from './codex-routing.js';
import {CODEX_01534_CAPTURE,officialCodexConfig} from './codex-config.fixture.js';
import {CodexProvider,officialCodexLoginUrl} from './codex.js';
import {FixturePeer} from './fixtures.js';
import {subscriptionEnvironment} from './rpc.js';

const rejected=(error:unknown):boolean=>error instanceof Error&&(error as any).code==='auth-mode-rejected'&&error.message===CODEX_SUBSCRIPTION_ROUTING_ERROR;
const negatives=['http://chatgpt.com/backend-api/','https://evil.example/backend-api/','https://example.com/backend-api/','https://chatgpt.com.evil.example/backend-api/','https://evil.chatgpt.com/backend-api/','https://user@chatgpt.com/backend-api/','https://user:pass@chatgpt.com/backend-api/','https://chatgpt.com@evil.example/backend-api/','https://chatgpt.com/backend-api/../other/','https://chatgpt.com/x/../backend-api/','https://chatgpt.com/%2e%2e/backend-api/','https://chatgpt.com/other/','https://chatgpt.com/custom/','https://chatgpt.com/backend-api?target=evil','https://chatgpt.com/backend-api/?x=1','https://chatgpt.com/backend-api/?','https://chatgpt.com/backend-api/#override','https://chatgpt.com/backend-api/#','https://chatgpt.com:444/backend-api/','https://chatgpt.com/backend-api/codex','https://chatgpt.com/backend-api//','https://chatgpt.com./backend-api/','https:///chatgpt.com/backend-api/','https:chatgpt.com/backend-api/','https://chatgpt.com\\backend-api/',' https://chatgpt.com/backend-api/','https://chatgpt.com/backend-api/\n','file:///C:/fixture','ws://chatgpt.com/backend-api/','https://localhost/backend-api/','https://127.0.0.1/backend-api/','localhost','127.0.0.1','\\\\server\\share','C:\\fixture','','not a URL'];

describe('IND-OPENAI-001 measured official base and strict subscription routing',()=>{
  it('accepts the actual 0.153.4 config that produced the exact independent-review error',()=>{
    assert.equal(CODEX_01534_CAPTURE.binarySha256,'444a3f0008050605cae73cd9b7a2dcac61294062dfaab56dd20430fd6498518b');
    assert.equal(officialCodexConfig.chatgpt_base_url,'https://chatgpt.com/backend-api/');
    assert.doesNotThrow(()=>assertOfficialCodexRouting(officialCodexConfig));
    assert.equal(new URL(officialCodexConfig.chatgpt_base_url).pathname.replace(/\/$/, '')==='/backend-api/codex',false,'the retained old production comparison rejects this measured config');
  });
  it('accepts only the evidenced base normalization and expected HTTPS port',()=>{
    for(const base of ['https://chatgpt.com/backend-api/','https://chatgpt.com/backend-api','https://chatgpt.com:443/backend-api/'])assert.doesNotThrow(()=>assertOfficialCodexRouting({...officialCodexConfig,chatgpt_base_url:base}));
  });
  for(const base of negatives)it('rejects '+JSON.stringify(base),()=>{
    assert.equal(officialCodexChatgptBase(base),false);
    assert.throws(()=>assertOfficialCodexRouting({...officialCodexConfig,chatgpt_base_url:base},true),rejected);
  });
  it('permits omitted built-in defaults only behind verified bundled-runtime identity',()=>{
    for(const missing of [null,undefined]){
      const config={...officialCodexConfig,chatgpt_base_url:missing};
      assert.throws(()=>assertOfficialCodexRouting(config),rejected);
      assert.doesNotThrow(()=>assertOfficialCodexRouting(config,true));
    }
    assert.throws(()=>assertOfficialCodexRouting({}),rejected);
    assert.doesNotThrow(()=>assertOfficialCodexRouting({},true));
    for(const invalid of ['',false,0,[],{}])assert.throws(()=>assertOfficialCodexRouting({...officialCodexConfig,chatgpt_base_url:invalid},true),rejected);
  });
  it('rejects model transport/BYOK overrides and malformed provider tables',()=>{
    for(const openai_base_url of ['https://api.openai.com/v1','https://chatgpt.com/backend-api/codex','https://example.com/v1',''])assert.throws(()=>assertOfficialCodexRouting({...officialCodexConfig,openai_base_url},true),rejected);
    for(const model_provider of ['custom','',false,{}])assert.throws(()=>assertOfficialCodexRouting({...officialCodexConfig,model_provider},true),rejected);
    for(const model_providers of [{openai:{base_url:'https://example.com'}},{openai:{name:'override'}},{openai:[]},{openai:''},[],false])assert.throws(()=>assertOfficialCodexRouting({...officialCodexConfig,model_providers},true),rejected);
    assert.doesNotThrow(()=>assertOfficialCodexRouting({...officialCodexConfig,model_providers:{openai:{}}}));
  });
  for(const mode of ['browser','device'] as const)it('measured config reaches official '+mode+' auth initiation and cancellation without credentials',async()=>{
    const peer=new FixturePeer();peer.handlers.set('initialize',()=>({userAgent:'muxcode/0.158.0 (Windows)',codexHome:'fixture',platformFamily:'windows',platformOs:'windows'}));peer.handlers.set('config/read',()=>({config:structuredClone(officialCodexConfig)}));peer.handlers.set('account/read',()=>({account:null}));
    peer.handlers.set('account/login/start',p=>{assert.equal(p.type,mode==='device'?'chatgptDeviceCode':'chatgpt');return mode==='device'?{type:p.type,loginId:'synthetic',verificationUrl:'https://auth.openai.com/codex/device',userCode:'SYNTHETIC'}:{type:p.type,loginId:'synthetic',authUrl:'https://auth.openai.com/authorize?state=synthetic'};});peer.handlers.set('account/login/cancel',()=>({}));
    const provider=new CodexProvider(async()=>peer);try{const c=await provider.connect(mode);assert.equal(c.state,'connecting');assert.equal(c.runtimeHealth,'ready');assert.ok(c.login&&officialCodexLoginUrl(c.login.url));assert.equal(peer.calls.filter(c=>c.method==='account/login/start').length,1);await provider.cancelConnect();assert.equal(provider.connection().state,'disconnected');assert.equal(peer.calls.filter(c=>c.method==='account/login/cancel').length,1);assert.equal(peer.calls.some(c=>c.method==='turn/start'),false);}finally{await provider.dispose();}
  });
  it('every unsafe base fails before account read or either auth initiation',async()=>{
    for(const base of negatives){const peer=new FixturePeer();peer.handlers.set('initialize',()=>({userAgent:'muxcode/0.158.0 (Windows)',codexHome:'fixture',platformFamily:'windows',platformOs:'windows'}));peer.handlers.set('config/read',()=>({config:{...officialCodexConfig,chatgpt_base_url:base}}));const provider=new CodexProvider(async()=>peer);try{await assert.rejects(provider.connect('device'),rejected);assert.equal(peer.calls.some(c=>c.method.startsWith('account/')),false);}finally{await provider.dispose();}}
  });
  it('strips exact routing/auth environment overrides in child copies and preserves unrelated transport settings',()=>{
    const source:NodeJS.ProcessEnv={KEEP_THIS:'ordinary',HTTPS_PROXY:'http://proxy.invalid:8080',SSL_CERT_FILE:'company-ca.pem'};
    for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_BASE_URL','CODEX_REFRESH_TOKEN_URL_OVERRIDE','CODEX_REVOKE_TOKEN_URL_OVERRIDE','CODEX_APP_SERVER_LOGIN_CLIENT_ID','CODEX_AUTHAPI_BASE_URL','CODEX_AGENT_IDENTITY_AUTHAPI_BASE_URL','CODEX_AGENT_IDENTITY_JWKS_BASE_URL','CODEX_APP_SERVER_LOGIN_ISSUER','CODEX_APP_SERVER_DEV_OPEN_APP_URL']){source[key]='synthetic';source[key.toLowerCase()]='synthetic';}
    const env=subscriptionEnvironment(source);assert.deepEqual(env,{KEEP_THIS:'ordinary',HTTPS_PROXY:'http://proxy.invalid:8080',SSL_CERT_FILE:'company-ca.pem'});assert.equal(source.OPENAI_API_KEY,'synthetic');
  });
});
