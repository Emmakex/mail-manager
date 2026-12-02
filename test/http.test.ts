// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHttpServer } from '../src/http-server.ts';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
test('reject invalid staging token and port',()=>{
  assert.throws(()=>makeHttpServer('short',18765));
  assert.throws(()=>makeHttpServer('a'.repeat(43),80));
});
test('HTTP auth, origin and route checks; list tools through authorized MCP',async()=>{
  const reservation=createServer().listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port=(reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve,reject)=>reservation.close(err=>err?reject(err):resolve()));
  const token='s'.repeat(43);
  const server=makeHttpServer(token,port).listen(port,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+port;
  try {
    assert.equal((await fetch(url+'/health')).status,200);
    assert.equal((await fetch(url+'/mcp')).status,401);
    assert.equal((await fetch(url+'/mcp',{headers:{authorization:'Bearer wrong'}})).status,401);
    assert.equal((await fetch(url+'/mcp',{headers:{authorization:'Bearer '+token,origin:'https://example.invalid'}})).status,403);
    assert.equal((await fetch(url+'/missing',{headers:{authorization:'Bearer '+token}})).status,404);
    const headers={authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'};
    const init=await fetch(url+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'synthetic-test',version:'1'}}})});
    assert.equal(init.status,200); await init.text();
    const listed=await fetch(url+'/mcp',{method:'POST',headers:{...headers,'mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}})});
    assert.equal(listed.status,200);const body=await listed.text();
    assert.match(body,/mail_list_groups/);assert.match(body,/mail_probe/);assert.match(body,/mail_list_messages/);assert.match(body,/mail_read_message/);assert.match(body,/mail_prepare_draft/);assert.match(body,/mail_get_receipt/);assert.match(body,/mail_send_approved/);assert.doesNotMatch(body,/mail_approve_draft/);
    const rejected=await fetch(url+'/mcp',{method:'POST',headers:{...headers,'mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'mail_list_messages',arguments:{brand:'fliparas',limit:21}}})});
    const rejectedBody=await rejected.text();assert.match(rejectedBody,/error|isError/i);
  } finally {server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));}
});
