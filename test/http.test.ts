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

test('restricted remote profile rejects missing keys and never exposes SMTP or approval',async()=>{
  const reservation=createServer().listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port=(reservation.address() as AddressInfo).port;
  await new Promise<void>((resolve,reject)=>reservation.close(err=>err?reject(err):resolve()));
  const token='r'.repeat(64);
  const server=makeHttpServer(token,port,{host:'127.0.0.1',peer:'127.0.0.1'}).listen(port,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+port;
  try{
    assert.equal((await fetch(url+'/health')).status,404);
    assert.equal((await fetch(url+'/mcp')).status,401);
    assert.equal((await fetch(url+'/mcp',{headers:{authorization:'Bearer '+'s'.repeat(64)}})).status,401);
    assert.equal((await fetch(url+'/mcp',{headers:{authorization:'Bearer '+token,origin:'https://example.invalid'}})).status,403);
    const headers={authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'};
    const init=await fetch(url+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'remote-test',version:'1'}}})});
    assert.equal(init.status,200);await init.text();
    const listed=await fetch(url+'/mcp',{method:'POST',headers:{...headers,'mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}})});
    assert.equal(listed.status,200);
    const body=await listed.text();
    for(const name of ['mail_list_groups','mail_list_messages','mail_read_message','mail_prepare_draft','mail_get_receipt'])assert.match(body,new RegExp(name));
    assert.doesNotMatch(body,/mail_send_approved|mail_probe|mail_approve_draft/);
    const blocked=await fetch(url+'/mcp',{method:'POST',headers:{...headers,'mcp-protocol-version':'2025-03-26'},body:JSON.stringify({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'mail_send_approved',arguments:{id:'00000000-0000-4000-8000-000000000000',digest:'0'.repeat(64)}}})});
    assert.match(await blocked.text(),/error|isError/i);
  }finally{server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));}
  const reservation2=createServer().listen(0,'127.0.0.1');
  await once(reservation2,'listening');
  const deniedPort=(reservation2.address() as AddressInfo).port;
  await new Promise<void>((resolve,reject)=>reservation2.close(err=>err?reject(err):resolve()));
  const denied=makeHttpServer(token,deniedPort,{host:'127.0.0.1',peer:'127.0.0.2'}).listen(deniedPort,'127.0.0.1');
  await once(denied,'listening');
  try{assert.equal((await fetch('http://127.0.0.1:'+deniedPort+'/mcp',{headers:{authorization:'Bearer '+token,'x-forwarded-for':'127.0.0.2',connection:'close'}})).status,403);}
  finally{denied.closeAllConnections();await new Promise<void>((resolve,reject)=>denied.close(err=>err?reject(err):resolve()));}
});
