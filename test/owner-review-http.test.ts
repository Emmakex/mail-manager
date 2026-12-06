// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request} from 'node:http';
import {createServer as createUnixServer} from 'node:net';
import {mkdtempSync,lstatSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createOwnerApprovalClient} from '../src/owner-approval-client.ts';
import {parsePublishRequest,readPublicationCandidate,writeExclusiveTextManifest} from '../src/owner-approval-publisher.ts';
import {DatabaseSync} from 'node:sqlite';
import {Outbox} from '../src/outbox.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {OwnerSessions,OWNER_ORIGIN} from '../src/owner-review-session.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';
const secret='a'.repeat(64),origin=OWNER_ORIGIN,host=new URL(origin).host;
const csrf=(html:string)=>{const m=html.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);return m[1];};
const formCsrf=(html:string,action:string)=>{const fragment=html.split('action="/owner/'+action+'"')[1]?.split('</form>')[0];assert.ok(fragment);return csrf(fragment);};
const cookie=(value:string)=>value.split(';')[0];
test('actual loopback HTTP owner flow: login, exact preview, reject, no approval or sending',async()=>{
  const ledger=new Outbox(':memory:'),store=new DatabaseSync(':memory:');
  const plans=new OwnerReviewPlans(store,ledger.db),sessions=new OwnerSessions(async p=>p===secret);
  const draft=ledger.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture <img>',body:'Hola <script>alert(1)</script> & firma',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const server=makeOwnerReviewHttp(sessions,plans).listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');const port=addr.port;
  function call(path:string,fields?:Record<string,string>,headers:Record<string,string>={}){
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;cookies:string[];location:string|undefined;csp:string|undefined;cache:string|undefined;referrer:string|undefined}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',headers:{Host:host,...(body===undefined?{}:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,cookies:res.headers['set-cookie']??[],location:res.headers.location,csp:res.headers['content-security-policy'] as string|undefined,cache:res.headers['cache-control'],referrer:typeof res.headers['referrer-policy']==='string'?res.headers['referrer-policy']:undefined}));
      });req.on('error',reject);req.end(body);
    });
  }
  try{
    const path='/owner/review?draftId='+draft.id;
    assert.equal((await call(path,undefined,{Host:'foreign.invalid'})).status,403);
    assert.equal((await call(path,undefined,{Authorization:'Bearer fixture'})).status,403);
    const attributed=await call(path+'&utm_source=chatgpt.com');
    assert.equal(attributed.status,303);assert.equal(attributed.location,path);
    assert.equal((await call(path+'&extra=1')).status,400);
    const login=await call(path);assert.equal(login.status,200);assert.doesNotMatch(login.body,/recipient@example.invalid/);
    assert.match(login.body,/lang="es"/);assert.match(login.csp!,/frame-ancestors 'none'/);assert.match(login.cache!,/no-store/);assert.equal(login.referrer,'same-origin');
    const credentials={draftId:draft.id,csrf:csrf(login.body),password:secret},pre=cookie(login.cookies[0]);
    assert.equal((await call('/owner/login',credentials,{Origin:'https://foreign.invalid',Cookie:pre})).status,403);
    assert.equal((await call('/owner/login',credentials,{Origin:'null',Cookie:pre})).status,403);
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

for(const loseReceipt of [false,true])test('owner approval over real Unix socket, '+(loseReceipt?'lost receipt is not retried':'exact manifest confirmed'),async()=>{
  const ledger=new Outbox(':memory:'),store=new DatabaseSync(':memory:');
  const plans=new OwnerReviewPlans(store,ledger.db),sessions=new OwnerSessions(async p=>p===secret);
  const draft=ledger.prepare({brand:'kairoseth',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture <img>',body:'Hola <script>alert(1)</script> & firma',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const dir=mkdtempSync(join(tmpdir(),'owner-web-socket-')),sock=join(dir,'broker.sock');
  let calls=0;
  const broker=createUnixServer({allowHalfOpen:true},conn=>{
    const parts:Buffer[]=[];conn.on('data',v=>parts.push(v));conn.on('end',()=>{
      try{
        const frame=Buffer.concat(parts);
        assert.equal(frame.readUInt32BE(0),frame.length-4);
        const req=parsePublishRequest(frame.subarray(4));calls++;
        const manifest=readPublicationCandidate(store,ledger.db,req),st=lstatSync(dir);
        const result=writeExclusiveTextManifest(dir,st.uid,st.gid,manifest);
        if(loseReceipt){conn.end();return;}
        const response=Buffer.from(JSON.stringify({ok:true,result})),header=Buffer.alloc(4);
        header.writeUInt32BE(response.length);conn.end(Buffer.concat([header,response]));
      }catch{conn.end();}
    });
  }).listen(sock);await once(broker,'listening');
  const server=makeOwnerReviewHttp(sessions,plans,Date.now,createOwnerApprovalClient(sock)).listen(0,'127.0.0.1');await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');const port=addr.port;
  function call(path:string,fields?:Record<string,string>,headers:Record<string,string>={}){
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;cookies:string[];location:string|undefined;csp:string|undefined;cache:string|undefined;referrer:string|undefined}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',headers:{Host:host,...(body===undefined?{}:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,cookies:res.headers['set-cookie']??[],location:res.headers.location,csp:res.headers['content-security-policy'] as string|undefined,cache:res.headers['cache-control'],referrer:typeof res.headers['referrer-policy']==='string'?res.headers['referrer-policy']:undefined}));
      });req.on('error',reject);req.end(body);
    });
  }
  try{
    const path='/owner/review?draftId='+draft.id;
    assert.equal((await call(path,undefined,{Host:'foreign.invalid'})).status,403);
    assert.equal((await call(path,undefined,{Authorization:'Bearer fixture'})).status,403);
    const login=await call(path);assert.equal(login.status,200);assert.doesNotMatch(login.body,/recipient@example.invalid/);
    assert.match(login.body,/lang="es"/);assert.match(login.csp!,/frame-ancestors 'none'/);assert.match(login.cache!,/no-store/);assert.equal(login.referrer,'same-origin');
    const credentials={draftId:draft.id,csrf:csrf(login.body),password:secret},pre=cookie(login.cookies[0]);
    assert.equal((await call('/owner/login',credentials,{Origin:'https://foreign.invalid',Cookie:pre})).status,403);
    assert.equal((await call('/owner/login',credentials,{Origin:'null',Cookie:pre})).status,403);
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
    assert.match(preview.body,/Aprobar correo/);assert.match(preview.body,/action="\/owner\/approve"/);
    const fields={planId:new URL(begun.location!,origin).searchParams.get('planId')!,draftId:draft.id,digest:draft.digest,csrf:formCsrf(preview.body,'approve')};
    const rejectFields={...fields,csrf:formCsrf(preview.body,'reject')};
    assert.notEqual(fields.csrf,rejectFields.csrf);
    assert.equal((await call('/owner/approve',rejectFields,{Cookie:owner})).status,403);
    assert.equal((await call('/owner/reject',fields,{Cookie:owner})).status,403);
    assert.equal((await call('/owner/approve',{...fields,digest:'0'.repeat(64)},{Cookie:owner})).status,403);
    assert.equal(calls,0);
    const approved=await call('/owner/approve',fields,{Cookie:owner});
    assert.equal(approved.status,loseReceipt?409:200);
    assert.match(approved.body,loseReceipt?/No repitas la aprobación/:/Correo aprobado/);
    const bytes=readFileSync(join(dir,draft.id+'.json'));
    assert.equal(JSON.parse(bytes.toString()).digest,draft.digest);
    assert.equal((await call('/owner/approve',fields,{Cookie:owner})).status,403);
    assert.equal((await call('/owner/reject',rejectFields,{Cookie:owner})).status,403);
    assert.equal(calls,1);
    assert.deepEqual(readFileSync(join(dir,draft.id+'.json')),bytes);
    assert.equal(ledger.receipt(draft.id).status,'prepared');
    const logout=await call('/owner/logout',undefined,{Cookie:owner});assert.equal(logout.status,200);
    assert.equal((await call('/owner/logout',{csrf:csrf(logout.body)},{Cookie:owner})).status,200);
    assert.doesNotMatch((await call(path,undefined,{Cookie:owner})).body,/recipient@example.invalid/);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await new Promise<void>(resolve=>broker.close(()=>resolve()));store.close();ledger.close();rmSync(dir,{recursive:true,force:true});}
});
