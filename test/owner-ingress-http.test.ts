// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {OwnerSessions,OWNER_ORIGIN} from '../src/owner-review-session.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';
test('public ingress requires source, binds challenge, caps outstanding forms and rate',async()=>{
  const ledger=new Outbox(':memory:'),store=new DatabaseSync(':memory:');
  const plans=new OwnerReviewPlans(store,ledger.db),sessions=new OwnerSessions(async()=>true);
  const server=makeOwnerReviewHttp(sessions,plans,Date.now,undefined,true).listen(0,'127.0.0.1');
  await once(server,'listening');const addr=server.address();assert.ok(addr&&typeof addr!=='string');const port=addr.port;
  const id='12345678-1234-4234-8234-123456789abc',path='/owner/review?draftId='+id;
  function call(source?:string,cookie?:string,fields?:Record<string,string>){
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;cookie:string;body:string}>((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path:fields?'/owner/login':path,method:fields?'POST':'GET',headers:{
        Host:new URL(OWNER_ORIGIN).host,...(source?{'X-Mail-Owner-Client-IP':source}:{}),...(cookie?{Cookie:cookie}:{}),
        ...(body?{Origin:OWNER_ORIGIN,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}:{})
      }},res=>{let text='';res.setEncoding('utf8');res.on('data',v=>text+=v);res.on('end',()=>resolve({status:res.statusCode!,cookie:res.headers['set-cookie']?.[0]?.split(';')[0]??'',body:text}));});
      req.on('error',reject);req.end(body);
    });
  }
  try{
    assert.equal((await call()).status,403);
    assert.equal((await call('192.0.2.1, 192.0.2.2')).status,403);
    const a=await call('192.0.2.1');assert.equal(a.status,200);
    const b=await call('192.0.2.1');assert.equal(b.status,200);
    assert.equal((await call('192.0.2.1')).status,429);
    const replacement=await call('192.0.2.1',a.cookie);assert.equal(replacement.status,200);
    const m=replacement.body.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);
    const fields={draftId:id,csrf:m[1],password:'a'.repeat(64)};
    assert.equal((await call('192.0.2.2',replacement.cookie,fields)).status,403);
    assert.equal((await call('192.0.2.1',replacement.cookie,fields)).status,303);
    for(let i=0;i<8;i++)await call('192.0.2.1');
    assert.equal((await call('192.0.2.1',b.cookie)).status,429);
    assert.equal((await call('192.0.2.3')).status,200);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();ledger.close();}
});
