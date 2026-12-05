// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,chmod,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {request} from 'node:http';
import {Outbox} from '../src/outbox.ts';
import {createLedgerQueries} from '../src/ledger-read-query.ts';
import {makeLedgerReadBroker} from '../src/ledger-read-broker.ts';
import {createLedgerReadClient} from '../src/ledger-read-client.ts';
import {makeStatusLab} from '../src/oauth-status-lab.ts';
import {createResourcePolicy} from '../src/oauth-resource.ts';
import type {AddressInfo} from 'node:net';
test('real SQLite and Unix broker, exact queries only, authenticated MCP and no mutation',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-read-'));const path=join(dir,'outbox.sqlite'),sock=join(dir,'ledger.sock');
  const box=new Outbox(path);
  const input={brand:'kairoseth' as const,leadId:'LEAD-1234',to:'fixture@example.invalid',subject:'Fixture',body:'Synthetic only',basis:'Synthetic test basis',evidenceUrl:'https://example.invalid'};
  const d=box.prepare(input,'fixture@sender.invalid');
  box.suppress('blocked@example.invalid','opt-out');
  await chmod(path,0o600);
  const ledger=createLedgerQueries(path);
  const broker=makeLedgerReadBroker(ledger).listen(sock);await once(broker,'listening');
  const client=createLedgerReadClient(sock);
  const c={resource:'https://mail.example.invalid/mcp/mail-manager',issuer:'https://mail.example.invalid/realms/mail-manager',subject:'owner',clientId:'fixture'};
  const policy=createResourcePolicy(c,async token=>({active:token==='fixture',iss:c.issuer,sub:c.subject,client_id:c.clientId,aud:c.resource,exp:Math.floor(Date.now()/1000)+60,scope:'mail:read'}));
  const mcp=makeStatusLab(policy,undefined,client).listen(0,'127.0.0.1');await once(mcp,'listening');
  const url='http://127.0.0.1:'+(mcp.address() as AddressInfo).port+'/mcp/mail-manager';
  const rpc=(method:string,params:unknown={},auth=true)=>fetch(url,{method:'POST',headers:{...(auth?{authorization:'Bearer fixture'}:{}),'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  try{
    assert.equal((await rpc('tools/call',{name:'mail_get_receipt',arguments:{id:d.id}},false)).status,401);
    const listed=await(await rpc('tools/list')).text();
    assert.match(listed,/mail_check_contact/);assert.match(listed,/mail_get_receipt/);assert.doesNotMatch(listed,/mail_prepare_draft|mail_send_approved/);
    const contact=await(await rpc('tools/call',{name:'mail_check_contact',arguments:{leadId:input.leadId,to:input.to}})).text();assert.match(contact,/reserved/);
    assert.deepEqual(await client.contact({leadId:input.leadId,to:input.to}),{blocked:false,reserved:true});
    assert.deepEqual(await client.contact({leadId:'LEAD-9999',to:'blocked@example.invalid'}),{blocked:true,reserved:false});
    assert.deepEqual(await client.receipt({id:d.id}),box.receipt(d.id));
    const receipt=await(await rpc('tools/call',{name:'mail_get_receipt',arguments:{id:d.id}})).text();
    assert.match(receipt,/prepared/);assert.doesNotMatch(receipt,/fixture@example.invalid|Synthetic only/);
    await assert.rejects(client.receipt({id:'invalid'}));
    await assert.rejects(client.receipt({id:'11111111-1111-4111-8111-111111111111'}));
    const denied=await new Promise<number>((ok,fail)=>{const r=request({socketPath:sock,path:'/prepare',method:'POST',headers:{host:'ledger-read.local','content-type':'application/json','content-length':2}},res=>{res.resume();ok(res.statusCode??0);});r.on('error',fail);r.end('{}');});
    assert.equal(denied,404);assert.equal(box.receipt(d.id).status,'prepared');
    assert.equal(box.db.prepare('SELECT count(*) AS n FROM drafts').get()?.n,1);
    const missing=join(dir,'missing.sqlite');await assert.rejects(createLedgerQueries(missing).receipt({id:d.id}));await assert.rejects(stat(missing));
  }finally{mcp.closeAllConnections();broker.closeAllConnections();await Promise.all([new Promise<void>(ok=>mcp.close(()=>ok())),new Promise<void>(ok=>broker.close(()=>ok()))]);box.close();await rm(dir,{recursive:true,force:true});}
});
