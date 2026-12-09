// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {createIntrospector} from '../src/oauth-introspection.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
const config={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://issuer.example.invalid/realms/mail',subject:'synthetic-owner',clientId:'mail-chatgpt-fixture'};
const now=1700000000000;
const valid={active:true,iss:config.issuer,sub:config.subject,client_id:config.clientId,aud:config.resource,exp:now/1000+60,scope:'mail:read'};
test('resource policy rejects wrong subject, client, audience, issuer, expiration, future nbf, inactive and cross-product scopes',async()=>{
  for(const claims of [{...valid,sub:'other'},{...valid,client_id:'social-client'},{...valid,aud:[config.resource,'other']},{...valid,iss:'other'},
    {...valid,exp:now/1000},{...valid,nbf:now/1000+1},{...valid,active:false},{...valid,scope:'social:read'},{...valid,scope:'mail:read mail:send'}]){
    assert.equal((await createResourcePolicy(config,async()=>claims,()=>now).authorize('Bearer fixture')).ok,false);
  }
  assert.equal((await createResourcePolicy(config,async()=>{throw Error('offline');},()=>now).authorize('Bearer fixture')).ok,false);
  assert.equal((await createResourcePolicy(config,async()=>valid,()=>now).authorize('Bearer fixture')).ok,true);
});
test('introspection uses configured endpoint, private client auth, no redirects and bounded responses',async()=>{
  const cfg={endpoint:'https://issuer.example.invalid/introspect',clientId:'fixture',clientSecret:'synthetic-secret'};
  const introspect=createIntrospector(cfg,async(input,init)=>{
    assert.equal(input,cfg.endpoint);assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('authorization'),'Basic '+Buffer.from('fixture:synthetic-secret').toString('base64'));
    assert.equal(new URLSearchParams(String(init?.body)).get('token'),'fixture-token');
    return Response.json(valid);
  });
  assert.deepEqual(await introspect('fixture-token'),valid);
  await assert.rejects(createIntrospector(cfg,async()=>Response.json({active:true,padding:'x'.repeat(33000)}))('fixture-token'),/unavailable/);
  await assert.rejects(createIntrospector(cfg,async()=>new Response(null,{status:302,headers:{location:'https://other.invalid'}}))('fixture-token'),/unavailable/);
});
test('real loopback SDK transport exposes status only and rechecks every request',async()=>{
  let enabled=true;
  const policy=createResourcePolicy(config,async token=>({...valid,active:enabled&&token==='fixture'}),()=>now);
  const server=makeStatusLab(policy).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  const url=base+'/mcp/mail-manager';
  const headers={authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'};
  const request=(method:string,params:unknown={},id=1)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  try{
    const metadata=await fetch(base+new URL(policy.metadataUrl).pathname);
    assert.deepEqual(await metadata.json(),policy.metadata());
    const missing=await fetch(url);assert.equal(missing.status,401);assert.match(missing.headers.get('www-authenticate')??'',/resource_metadata=/);
    const init=await request('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
    assert.equal(init.status,200);await init.text();
    const listed=await request('tools/list',{},2);assert.equal(listed.status,200);
    const list=await listed.text();assert.match(list,/mail_get_status/);assert.match(list,/securitySchemes/);assert.match(list,/mail:read/);assert.doesNotMatch(list,/mail_send_approved|mail_prepare_draft|mail_list_messages|mail_check_pdf_reference|mail_check_pdf_bytes/);
    const status=await request('tools/call',{name:'mail_get_status',arguments:{}},3);
    assert.equal(status.status,200);assert.match(await status.text(),/connection-check/);
    const blocked=await request('tools/call',{name:'mail_send_approved',arguments:{}},4);
    assert.match(await blocked.text(),/error|isError/i);
    enabled=false;
    const revoked=await request('tools/list',{},5);assert.equal(revoked.status,401);
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test('opt-in PDF reference diagnostic advertises host file parameter but never downloads',async()=>{
  const policy=createResourcePolicy(config,async()=>valid,()=>now);
  const server=makeStatusLab(policy,undefined,undefined,undefined,true).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const headers={authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'};
  const call=(method:string,params:unknown)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  try{
    const list=await (await call('tools/list',{})).text();
    assert.match(list,/mail_check_pdf_reference/);assert.match(list,/openai\/fileParams/);assert.doesNotMatch(list,/mail_check_pdf_bytes/);
    const args={pdf:{download_url:'https://files.example.invalid/test?sig=DO_NOT_ECHO',file_id:'fixture-secret-id',mime_type:'application/pdf'}};
    const result=await (await call('tools/call',{name:'mail_check_pdf_reference',arguments:args})).text();
    assert.match(result,/referenceReceived/);assert.match(result,/bytesRetrieved/);assert.doesNotMatch(result,/DO_NOT_ECHO|fixture-secret-id/);
    const rejected=await (await call('tools/call',{name:'mail_check_pdf_reference',arguments:{pdf:{...args.pdf,download_url:'http://127.0.0.1/'}}})).text();
    assert.match(rejected,/isError/);
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test('digest tool is opt-in and forwards only permitted reference fields; revoked or invalid requests never reach worker',async()=>{
  let enabled=true,calls=0;
  const policy=createResourcePolicy(config,async()=>({...valid,active:enabled}),()=>now);
  const digest=async(input:import('../src/pdf-digest-protocol.ts').PdfDigestRequest)=>{
    calls++;
    assert.deepEqual(input,{download_url:'https://files.example.invalid/file?sig=secret',mime_type:'application/pdf'});
    return {size:42,sha256:'a'.repeat(64),mime:'application/pdf' as const,bytesRetrieved:true as const,attachmentStored:false as const,approvalCreated:false as const,sent:false as const};
  };
  assert.throws(()=>makeStatusLab(policy,undefined,undefined,undefined,false,digest));
  const server=makeStatusLab(policy,undefined,undefined,undefined,true,digest).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const headers={authorization:'Bearer fixture','content-type':'application/json',accept:'application/json, text/event-stream'};
  const call=(method:string,params:unknown)=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const args={pdf:{download_url:'https://files.example.invalid/file?sig=secret',mime_type:'application/pdf',file_id:'PRIVATE_ID',file_name:'PRIVATE_FILENAME.pdf'}};
  const invoke=(arguments_:unknown)=>call('tools/call',{name:'mail_check_pdf_bytes',arguments:arguments_});
  try{
    const list=await (await call('tools/list',{})).text();assert.match(list,/mail_check_pdf_bytes/);assert.doesNotMatch(list,/mail_send_approved/);
    const good=await (await invoke(args)).text();assert.match(good,/sha256/);assert.match(good,/bytesRetrieved/);assert.doesNotMatch(good,/PRIVATE_ID|PRIVATE_FILENAME|sig=secret/);assert.equal(calls,1);
    for(const pdf of [{...args.pdf,mime_type:'image/png'},{...args.pdf,download_url:'http://127.0.0.1/'},{...args.pdf,path:'/tmp/x'}]){
      assert.match(await (await invoke({pdf})).text(),/isError|error/i);
    }
    assert.equal(calls,1);
    enabled=false;assert.equal((await invoke(args)).status,401);assert.equal(calls,1);
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});

test('commercial capture requires preparation authorization and is exclusive with offer mode',async()=>{
  const writable={...valid,scope:'mail:read mail:prepare'};
  let captures=0;
  const policy=createResourcePolicy(config,async token=>token==='write'?writable:valid,()=>now,true);
  const prepare=async()=>{throw Error('not called');};
  const capture={capture:()=>{captures++;return {reviewId:'a'.repeat(64),referenceHost:'files.example.com',referenceCommitment:'b'.repeat(64),expiresAt:now+60000,destinationPending:true as const,bytesRetrieved:false as const,attachmentStored:false as const,approvalCreated:false as const,sent:false as const,provenanceVerified:false as const};}};
  assert.throws(()=>makeStatusLab(policy,undefined,undefined,undefined,false,undefined,undefined,undefined,undefined,undefined,capture));
  assert.throws(()=>makeStatusLab(policy,undefined,undefined,prepare,false,undefined,undefined,undefined,undefined,{offer:()=>{throw Error('not called');}},capture));
  const server=makeStatusLab(policy,undefined,undefined,prepare,false,undefined,undefined,undefined,undefined,undefined,capture).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const call=(token:string,method:string,params:unknown)=>fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const args={name:'mail_capture_commercial_pdf',arguments:{draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'c'.repeat(64),pdf:{download_url:'https://files.example.com/fixture.pdf?sig=PRIVATE_SECRET',file_id:'PRIVATE_ID',mime_type:'application/pdf',file_name:'fixture.pdf'}}};
  try{
    const list=await (await call('write','tools/list',{})).text();assert.match(list,/mail_capture_commercial_pdf/);assert.doesNotMatch(list,/mail_prepare_commercial_pdf|mail_send_approved/);
    const denied=await (await call('read','tools/call',args)).text();assert.match(denied,/insufficient_scope|Additional OAuth/);assert.equal(captures,0);
    const result=await (await call('write','tools/call',args)).text();assert.match(result,/destinationPending/);assert.match(result,/files.example.com/);assert.doesNotMatch(result,/PRIVATE_SECRET|PRIVATE_ID/);assert.equal(captures,1);
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
