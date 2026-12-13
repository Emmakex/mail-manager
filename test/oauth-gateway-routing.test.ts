// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {gatewayConfig,paths,authorizationMetadata,selectGatewayRoute,validGatewayForm,allowedIssuerRedirect} from '../src/oauth-gateway-routing.ts';
const c=gatewayConfig('https://mail.example.invalid','https://chatgpt.com/connector/oauth/mail-ci-fixture');
const params=()=>new URLSearchParams({resource:c.resource,client_id:c.clientId,redirect_uri:c.callback,scope:'mail:read',state:'fixture',response_type:'code',code_challenge:'a'.repeat(43),code_challenge_method:'S256',ui_locales:'es-ES'});
const basic='Basic '+Buffer.from(c.clientId+':fixture').toString('base64');
test('exact routing and metadata, no privileged issuer paths',()=>{
  assert.equal(authorizationMetadata(c).issuer,c.issuer);
  assert.equal(selectGatewayRoute('GET',paths.asMetadata,c)?.target,'as-metadata');
  assert.equal(selectGatewayRoute('GET',paths.metadata,c)?.target,'resource-metadata');
  assert.equal(selectGatewayRoute('POST',paths.mcp,c)?.target,'mcp');
  assert.equal(selectGatewayRoute('GET',paths.auth+'?'+params(),c)?.kind,'auth');
  assert.equal(selectGatewayRoute('GET','/resources/version/login/keycloak/css/login.css',c)?.kind,'asset');
  for(const p of ['/admin',paths.introspection,'/realms/smm/.well-known/openid-configuration','/realms/master','//evil.invalid/x','/resources/v/login/../x','/resources/v/login/%2e%2e/x',paths.mcp+'?x=1',paths.mcp+'?']){
    assert.equal(selectGatewayRoute('GET',p,c),null,p);
    assert.equal(selectGatewayRoute('POST',p,c),null,p);
  }
  for(const key of ['resource','redirect_uri','client_id','scope','code_challenge_method']){
    const p=params();p.set(key,'wrong');assert.equal(selectGatewayRoute('GET',paths.auth+'?'+p,c),null);
  }
  const p=params();p.append('resource',c.resource);assert.equal(selectGatewayRoute('GET',paths.auth+'?'+p,c),null);
});
test('token and revocation forms require exact client and bounded grant',()=>{
  const p=new URLSearchParams({grant_type:'authorization_code',code:'fixture',code_verifier:'a'.repeat(43),redirect_uri:c.callback,resource:c.resource});
  assert.equal(validGatewayForm('token',p.toString(),basic,c),true);
  assert.equal(validGatewayForm('token',p.toString(),undefined,c),false);
  assert.equal(validGatewayForm('token',p.toString()+'&resource='+encodeURIComponent(c.resource),basic,c),false);
  p.set('resource','https://social.example.invalid/mcp');assert.equal(validGatewayForm('token',p.toString(),basic,c),false);
  assert.equal(validGatewayForm('token','grant_type=refresh_token&refresh_token=fixture',basic,c),true);
  assert.equal(validGatewayForm('token','grant_type=refresh_token&refresh_token=fixture&scope=mail%3Asend',basic,c),false);
  assert.equal(validGatewayForm('token','grant_type=password&username=x&password=x',basic,c),false);
  assert.equal(validGatewayForm('revoke','token=fixture&token_type_hint=refresh_token',basic,c),true);
  assert.equal(validGatewayForm('revoke','token=fixture&client_id=smm-chatgpt',basic,c),false);
  assert.equal(allowedIssuerRedirect(c.callback+'?code=fixture&state=fixture',c),true);
  assert.equal(allowedIssuerRedirect('https://evil.invalid/',c),false);
});

test('refresh scope respects configured mode and issuer-enforced original grant',()=>{
  const prepare=gatewayConfig(c.origin,c.callback,true);
  const form=(scope?:string)=>new URLSearchParams({grant_type:'refresh_token',refresh_token:'fixture',resource:c.resource,...(scope===undefined?{}:{scope})}).toString();
  for(const config of [c,prepare]){
    for(const scope of [undefined,'mail:read'])assert.equal(validGatewayForm('token',form(scope),basic,config),true);
    for(const scope of ['','mail:prepare','mail:send','offline_access','mail:read offline_access','mail:read mail:read','mail:read mail:prepare mail:send'])assert.equal(validGatewayForm('token',form(scope),basic,config),false);
    assert.equal(validGatewayForm('token',form('mail:read')+'&scope=mail%3Aread',basic,config),false);
  }
  for(const scope of ['mail:read mail:prepare','mail:prepare mail:read']){
    assert.equal(validGatewayForm('token',form(scope),basic,c),false);
    assert.equal(validGatewayForm('token',form(scope),basic,prepare),true);
  }
});
