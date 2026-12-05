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
const secret='a'.repeat(64),origin=OWNER_ORIGIN,host=new URL(origin).host;
const csrf=(html:string)=>{const m=html.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);return m[1];};
const cookie=(value:string)=>value.split(';')[0];
test('actual loopback HTTP owner flow: login, exact preview, reject, no approval or sending',async()=>{
  const ledger=new Outbox(':memory:'),store=new DatabaseSync(':memory:');
  const plans=new OwnerReviewPlans(store,ledger.db),sessions=new OwnerSessions(async p=>p===secret);
  const draft=ledger.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture <img>',body:'Hola <script>alert(1)</script> & firma',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const server=makeOwnerReviewHttp(sessions,plans).listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');const port=addr.port;
  function call(path:string,fields?:Record<string,string>,headers:Record<string,string>={}){
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;cookies:string[];location:string|undefined;csp:string|undefined;cache:string|undefined}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',headers:{Host:host,...(body===undefined?{}:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,cookies:res.headers['set-cookie']??[],location:res.headers.location,csp:res.headers['content-security-policy'] as string|undefined,cache:res.headers['cache-control']}));
      });req.on('error',reject);req.end(body);
    });
  }
  try{
    const path='/owner/review?draftId='+draft.id;
    assert.equal((await call(path,undefined,{Host:'foreign.invalid'})).status,403);
    assert.equal((await call(path,undefined,{Authorization:'Bearer fixture'})).status,403);
    const login=await call(path);assert.equal(login.status,200);assert.doesNotMatch(login.body,/recipient@example.invalid/);
    assert.match(login.body,/lang="es"/);assert.match(login.csp!,/frame-ancestors 'none'/);assert.match(login.cache!,/no-store/);
    const credentials={draftId:draft.id,csrf:csrf(login.body),password:secret},pre=cookie(login.cookies[0]);
    assert.equal((await call('/owner/login',credentials,{Origin:'https://foreign.invalid',Cookie:pre})).status,403);
    assert.equal((await call('/owner/login',credentials)).status,403);
    const ok=await call('/owner/login',credentials,{Cookie:pre});assert.equal(ok.status,303);assert.equal(ok.location,path);
    assert.equal((await call('/owner/login',credentials,{Cookie:pre})).status,403);
    const owner=cookie(ok.cookies[0]);assert.match(ok.cookies[0],/Secure; HttpOnly; SameSite=Strict/);
    const begin=await call(path,undefined,{Cookie:owner});assert.equal(begin.status,200);
    const begun=await call('/owner/begin',{draftId:draft.id,csrf:csrf(begin.body)},{Cookie:owner});
    assert.equal(begun.status,303);assert.ok(begun.location?.startsWith('/owner/review?planId='));
    assert.equal((await call(begun.location!)).status,401);
    const preview=await call(begun.location!,undefined,{Cookie:owner});assert.equal(preview.status,200);
    assert.match(preview.body,/recipient@example.invalid/);assert.match(preview.body,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);assert.doesNotMatch(preview.body,/<script>/);
    assert.match(preview.body,/Aprobar correo/);assert.match(preview.body,/disabled aria-describedby/);
    const fields={planId:new URL(begun.location!,origin).searchParams.get('planId')!,draftId:draft.id,digest:draft.digest,csrf:csrf(preview.body)};
    assert.equal((await call('/owner/approve',fields,{Cookie:owner})).status,404);
    assert.equal((await call('/owner/reject',{...fields,digest:'0'.repeat(64)},{Cookie:owner})).status,403);
    assert.equal((await call('/owner/reject',fields,{Cookie:owner})).status,200);
    assert.equal((await call('/owner/reject',fields,{Cookie:owner})).status,403);
    assert.equal(ledger.receipt(draft.id).status,'prepared');
    const logout=await call('/owner/logout',undefined,{Cookie:owner});assert.equal(logout.status,200);
    assert.equal((await call('/owner/logout',{csrf:csrf(logout.body)},{Cookie:owner})).status,200);
    assert.doesNotMatch((await call(path,undefined,{Cookie:owner})).body,/recipient@example.invalid/);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();ledger.close();}
});
