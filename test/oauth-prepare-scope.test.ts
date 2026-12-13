// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {gatewayConfig,paths,authorizationMetadata,selectGatewayRoute,validGatewayForm} from '../src/oauth-gateway-routing.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import type {CrmPrepareInput} from '../src/crm-prepare-tool.ts';
const c=gatewayConfig('https://mail.example.invalid','https://chatgpt.com/connector/oauth/mail-ci-fixture',true);
const cfg={resource:c.resource,issuer:c.issuer,subject:'fixture-owner',clientId:c.clientId};
const claims={active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clientId,aud:cfg.resource,exp:Math.floor(Date.now()/1000)+3600};
test('draft permission is opt-in and exact; no send permission or refresh escalation',async()=>{
  for(const scope of ['mail:prepare','mail:read mail:send','mail:read mail:prepare mail:send','mail:read mail:read','mail:read  mail:prepare','mail:read mail:prepare mail:prepare']){
    assert.equal((await createResourcePolicy(cfg,async()=>({...claims,scope}),Date.now,true).authorize('Bearer fixture')).ok,false);
  }
  for(const scope of ['mail:read mail:prepare','mail:prepare mail:read']){
    assert.equal((await createResourcePolicy(cfg,async()=>({...claims,scope})).authorize('Bearer fixture')).ok,false);
    assert.deepEqual(await createResourcePolicy(cfg,async()=>({...claims,scope}),Date.now,true).authorize('Bearer fixture'),{ok:true,canPrepare:true});
  }
  assert.deepEqual(await createResourcePolicy(cfg,async()=>({...claims,scope:'mail:read'}),Date.now,true).authorize('Bearer fixture'),{ok:true,canPrepare:false});
  assert.deepEqual(authorizationMetadata(c).scopes_supported,['mail:read','mail:prepare']);
  const p=new URLSearchParams({resource:c.resource,client_id:c.clientId,redirect_uri:c.callback,scope:'mail:read mail:prepare',state:'fixture',response_type:'code',code_challenge:'a'.repeat(43),code_challenge_method:'S256'});
  assert.equal(selectGatewayRoute('GET',paths.auth+'?'+p,c)?.kind,'auth');
  assert.equal(selectGatewayRoute('GET',paths.auth+'?'+p,gatewayConfig(c.origin,c.callback)),null);
  const basic='Basic '+Buffer.from(c.clientId+':fixture').toString('base64');
  const combined='grant_type=refresh_token&refresh_token=fixture&scope=mail%3Aread+mail%3Aprepare';
  // This is a form allowlist, not a grant. The issuer enforces the original refresh grant.
  assert.equal(validGatewayForm('token',combined,basic,c),true);
  assert.equal(validGatewayForm('token',combined,basic,gatewayConfig(c.origin,c.callback)),false);
  assert.equal(validGatewayForm('token',combined+'+mail%3Asend',basic,c),false);
  assert.equal(validGatewayForm('token',combined+'&scope=mail%3Aread',basic,c),false);
});
test('authenticated separate MCP dispatch: read cannot reserve, write accepts only CRM reference, no send',async()=>{
  const policy=createResourcePolicy(cfg,async token=>({...claims,active:token==='read'||token==='prepare',scope:token==='prepare'?'mail:read mail:prepare':'mail:read'}),Date.now,true);
  const input={brand:'kairoseth' as const,outreach:'OUT-0099',snapshot:'a'.repeat(64)};
  let calls=0;
  let mismatch=false;
  const prepare=async(v:CrmPrepareInput)=>{calls++;assert.deepEqual(v,input);return {outreach:v.outreach,snapshot:v.snapshot,leadId:'LEAD-0099',marca:mismatch?'fliparas':v.brand,draft_id:'12345678-1234-4234-8234-123456789abc',digest:'b'.repeat(64),estado:'prepared',envio_autorizado:false};};
  assert.throws(()=>makeStatusLab(createResourcePolicy(cfg,async()=>claims),undefined,undefined,prepare));
  const server=makeStatusLab(policy,undefined,undefined,prepare).listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const rpc=(token:string,method:string,params:unknown={})=>fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  try{
    const readList=await(await rpc('read','tools/list')).text();assert.match(readList,/mail_prepare_draft/);assert.match(readList,/mail:prepare/);assert.doesNotMatch(readList,/mail_send_approved/);
    const listed=await(await rpc('prepare','tools/list')).text();assert.match(listed,/mail_prepare_draft/);assert.match(listed,/mail:prepare/);assert.doesNotMatch(listed,/mail_send_approved/);
    const blocked=await(await rpc('read','tools/call',{name:'mail_prepare_draft',arguments:input})).text();assert.match(blocked,/mcp\/www_authenticate/);assert.match(blocked,/insufficient_scope/);assert.match(blocked,/mail:read mail:prepare/);assert.match(blocked,/isError/);
    assert.match(await(await rpc('prepare','tools/call',{name:'mail_prepare_draft',arguments:{...input,to:'fixture@example.invalid'}})).text(),/error|isError/i);
    assert.equal(calls,0);
    const result=await(await rpc('prepare','tools/call',{name:'mail_prepare_draft',arguments:input})).text();
    assert.match(result,/draft_id/);assert.match(result,/envio_autorizado/);assert.equal(calls,1);
    mismatch=true;const denied=await(await rpc('prepare','tools/call',{name:'mail_prepare_draft',arguments:input})).text();assert.match(denied,/isError/);assert.match(denied,/no_reintentar/);
    assert.equal((await rpc('invalid','tools/list')).status,401);
  }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
});
