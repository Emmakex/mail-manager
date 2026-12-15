// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import type {ReplyReference} from '../src/crm-prepare-tool.ts';
const cfg={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://mail.example.invalid/realms/mail-manager',subject:'fixture-owner',clientId:'mail-manager-chatgpt'};
const claims={active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clientId,aud:cfg.resource,exp:Math.floor(Date.now()/1000)+3600};
test('reply tool opt-in, read scope cannot reserve, write scope cannot inject raw body, headers or send',async()=>{
  const policy=createResourcePolicy(cfg,async token=>({...claims,active:token==='read'||token==='prepare',scope:token==='prepare'?'mail:read mail:prepare':'mail:read'}),Date.now,true);
  const input={brand:'kairoseth' as const,reply:'REP-9999',snapshot:'a'.repeat(64)};
  let calls=0;
  let mismatch=false;
  const prepareReply=async(v:ReplyReference)=>{calls++;assert.deepEqual(v,input);return {reply:v.reply,snapshot:v.snapshot,outreach:'OUT-9999',leadId:'LEAD-9999',marca:mismatch?'fliparas':v.brand,draft_id:'12345678-1234-4234-8234-123456789abc',digest:'b'.repeat(64),estado:'prepared',envio_autorizado:false};};
  const prepare=async()=>{throw Error('Wrong route');};
  assert.throws(()=>makeStatusLab(policy,undefined,undefined,undefined,false,undefined,undefined,undefined,undefined,undefined,undefined,prepareReply));
  const server=makeStatusLab(policy,undefined,undefined,prepare,false,undefined,undefined,undefined,undefined,undefined,undefined,prepareReply).listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/mcp/mail-manager';
  const rpc=(token:string,method:string,params:unknown={})=>fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  try{
    const listed=await(await rpc('read','tools/list')).text();
    assert.match(listed,/mail_prepare_reply/);assert.doesNotMatch(listed,/mail_send_approved/);
    const blocked=await(await rpc('read','tools/call',{name:'mail_prepare_reply',arguments:input})).text();
    assert.match(blocked,/insufficient_scope/);assert.match(blocked,/isError/);
    for(const extra of [{body:'unsafe'},{to:'other@invalid.test'},{inReplyTo:'<arbitrary@invalid.test>'}]){
      assert.match(await(await rpc('prepare','tools/call',{name:'mail_prepare_reply',arguments:{...input,...extra}})).text(),/error|isError/i);
    }
    assert.equal(calls,0);
    const result=await(await rpc('prepare','tools/call',{name:'mail_prepare_reply',arguments:input})).text();
    assert.match(result,/draft_id/);assert.match(result,/envio_autorizado/);assert.equal(calls,1);
    mismatch=true;
    assert.match(await(await rpc('prepare','tools/call',{name:'mail_prepare_reply',arguments:input})).text(),/no_reintentar/);
    assert.equal(calls,2);
  }finally{server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));}
});
