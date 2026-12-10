// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {request} from 'node:http';
import {once} from 'node:events';
import {OwnerSessions,OWNER_ORIGIN,ownerCookie} from '../src/owner-review-session.ts';
import {OwnerReviewPlans} from '../src/owner-review-plans.ts';
import {Outbox} from '../src/outbox.ts';
import {makeOwnerReviewHttp,type OwnerPdfDestinationApi} from '../src/owner-review-http.ts';
import type {CommercialPdfStorageFlow} from '../src/commercial-pdf-storage-flow.ts';
import {previewOwnerPdfDestination,authorizeOwnerPdfDestination,verifyOwnerPdfDestination} from '../src/commercial-pdf-owner-destination.ts';
test('destination review is opt-in, authenticates exact approval and remains separate from storage and mail',async()=>{
  const ledger=new Outbox(':memory:'),db=new DatabaseSync(':memory:');
  const now=100000,sessions=new OwnerSessions(async()=>true,()=>now),plans=new OwnerReviewPlans(db,ledger.db);
  const token=await sessions.login('f'.repeat(64));assert.ok(token);
  const reviewId='a'.repeat(64),host='files.example.com',address='8.8.8.8',expiresAt=now+120000;
  const draft=ledger.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const binding={purpose:'commercial-pdf-storage-v1' as const,reviewId,draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt};
  const inputs={policy:{purpose:'commercial-pdf-capture-v1',binding,expiresAt},capture:{reviewId,referenceHost:host,referenceCommitment:'d'.repeat(64),expiresAt,destinationPending:true,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false},hosts:[host],snapshot:{host,addresses:[address],resolvedAt:now}};
  const key=Buffer.alloc(32,7);let ready=false,calls=0;
  const destination:OwnerPdfDestinationApi={
    async preview(id,s){assert.equal(id,reviewId);return ready?null:previewOwnerPdfDestination(sessions,s,inputs,address,now);},
    async approve(id,s,csrf,ip){
      if(ready||id!==reviewId)throw Error('already consumed');
      const grant=authorizeOwnerPdfDestination(sessions,s,csrf,inputs,ip,key,now);
      const permit=verifyOwnerPdfDestination(grant,inputs,key,now);
      ready=true;calls++;return {reviewId,expiresAt:permit.expiresAt,workerReady:true,attachmentStored:false,approvalCreated:false,sent:false};
    }
  };
  const flow={previewStart(id:string,s:unknown){assert.equal(ready,true);return {binding,host,address,expiresAt,csrf:sessions.issue(s,{purpose:'pdf-storage-begin',reviewId:id},expiresAt)};},
    async start(){throw Error('not exercised');},async review(){throw Error('not exercised');},async decide(){throw Error('not exercised');},async store(){throw Error('not exercised');}} satisfies Pick<CommercialPdfStorageFlow,'previewStart'|'start'|'review'|'decide'|'store'>;
  const server=makeOwnerReviewHttp(sessions,plans,()=>now,undefined,false,undefined,undefined,undefined,flow,destination).listen(0,'127.0.0.1');
  const disabled=makeOwnerReviewHttp(sessions,plans,()=>now).listen(0,'127.0.0.1');
  await Promise.all([once(server,'listening'),once(disabled,'listening')]);
  const cookie=ownerCookie(token).split(';')[0];
  const call=(path:string,fields?:Record<string,string>,headers:Record<string,string>={},target=server)=>{
    const addr=target.address();assert.ok(addr&&typeof addr!=='string');
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;location?:string}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:addr.port,path,method:body===undefined?'GET':'POST',headers:{Host:new URL(OWNER_ORIGIN).host,...(body===undefined?{}:{Origin:OWNER_ORIGIN,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,location:res.headers.location}));
      });req.on('error',reject);req.end(body);
    });
  };
  const path='/owner/pdf-storage-start?reviewId='+reviewId,approve='/owner/pdf-destination-approve',owner={Cookie:cookie};
  try{
    const preview=await call(path,undefined,owner);assert.equal(preview.status,200);assert.match(preview.body,/Autorizar destino PDF/);
    assert.ok(preview.body.includes(host));assert.ok(preview.body.includes(address));assert.ok(!preview.body.includes(inputs.capture.referenceCommitment));
    const m=preview.body.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);
    const fields={reviewId,address,csrf:m[1]};
    assert.equal((await call(approve,fields,owner,disabled)).status,404);
    assert.equal((await call(approve,fields)).status,401);
    assert.equal((await call(approve,fields,{...owner,Origin:'https://example.invalid'})).status,403);
    assert.equal((await call(approve,{...fields,extra:'1'},owner)).status,400);
    assert.equal((await call(approve,{...fields,address:'1.1.1.1'},owner)).status,409);
    assert.equal(calls,0);
    const result=await call(approve,fields,owner);assert.equal(result.status,303);assert.equal(result.location,path);
    assert.equal(calls,1);
    assert.equal((await call(approve,fields,owner)).status,409);assert.equal(calls,1);
    assert.match((await call(path,undefined,owner)).body,/Abrir revisión de almacenamiento/);
    assert.equal(ledger.receipt(draft.id).status,'prepared');
  }finally{await Promise.all([server,disabled].map(s=>new Promise<void>(resolve=>s.close(()=>resolve()))));db.close();ledger.close();}
});
