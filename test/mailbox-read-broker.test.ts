// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {request} from 'node:http';
import {makeMailboxReadBroker} from '../src/mailbox-read-broker.ts';
import {createMailboxReadClient} from '../src/mailbox-read-client.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import type {AddressInfo} from 'node:net';
test('Unix read broker and authenticated MCP expose only dedicated reads',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'mail-read-'));const path=join(dir,'read.sock');
  let calls=0;
  const broker=makeMailboxReadBroker({groups:async()=>{calls++;return [{group:'kairoseth'}];},list:async input=>{calls++;return {group:input.brand,limit:input.limit,untrustedContent:true};},read:async input=>{calls++;return {uid:input.uid,text:'synthetic only',untrustedContent:true};}}).listen(path);
  await once(broker,'listening');
  const reads=createMailboxReadClient(path);
  const c={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://mail.example.invalid/realms/mail-manager',subject:'owner',clientId:'fixture'};
  const policy=createResourcePolicy(c,async token=>({active:token==='fixture',iss:c.issuer,sub:c.subject,client_id:c.clientId,aud:c.resource,exp:Math.floor(Date.now()/1000)+60,scope:'mail:read'}));
  const mcp=makeStatusLab(policy,reads).listen(0,'127.0.0.1');
  await once(mcp,'listening');
  const url='http://127.0.0.1:'+(mcp.address() as AddressInfo).port+'/mcp/mail-manager';
  const rpc=(method:string,params:unknown={},auth=true)=>fetch(url,{method:'POST',headers:{...(auth?{authorization:'Bearer fixture'}:{}),'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  try{
    assert.equal((await rpc('tools/call',{name:'mail_list_groups',arguments:{}},false)).status,401);assert.equal(calls,0);
    const list=await (await rpc('tools/list')).text();
    for(const name of ['mail_get_status','mail_list_groups','mail_list_messages','mail_read_message'])assert.ok(list.includes(name));
    assert.doesNotMatch(list,/mail_send_approved|mail_prepare_draft|mail_get_receipt/);
    const groups=await (await rpc('tools/call',{name:'mail_list_groups',arguments:{}})).text();assert.match(groups,/kairoseth/);
    const messages=await (await rpc('tools/call',{name:'mail_list_messages',arguments:{brand:'fliparas',limit:2}})).text();assert.match(messages,/fliparas/);
    const message=await (await rpc('tools/call',{name:'mail_read_message',arguments:{brand:'iaempleado',uid:1,uidValidity:'1'}})).text();assert.match(message,/synthetic only/);
    assert.equal(calls,3);
    await assert.rejects(reads.list({brand:'emmake',limit:1} as never));assert.equal(calls,3);
    await assert.rejects(reads.list({brand:'fliparas',limit:21}));assert.equal(calls,3);
    const denied=await new Promise<number>((ok,fail)=>{const r=request({socketPath:path,path:'/send',method:'POST',headers:{host:'mailbox-read.local','content-type':'application/json','content-length':2}},res=>{res.resume();ok(res.statusCode??0);});r.on('error',fail);r.end('{}');});
    assert.equal(denied,404);assert.equal(calls,3);
  }finally{mcp.closeAllConnections();broker.closeAllConnections();await Promise.all([new Promise<void>(ok=>mcp.close(()=>ok())),new Promise<void>(ok=>broker.close(()=>ok()))]);await rm(dir,{recursive:true,force:true});}
});
