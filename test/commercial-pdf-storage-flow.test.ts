// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,chmodSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {request} from 'node:http';
import {OwnerSessions,OWNER_ORIGIN} from '../src/owner-review-session.ts';
import {OwnerReviewPlans,readReviewableDraft} from '../src/owner-review-plans.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {CommercialPdfStorageFlow} from '../src/commercial-pdf-storage-flow.ts';
import {CommercialStorageWorker,commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {stageCommercialPdf,readStagedCommercialPdf,cleanupCommercialPdfStage} from '../src/commercial-pdf-stage.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';
import {Outbox} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
const uid=process.getuid?.()??0;
for(const fail of [false,true])test('owner portal to storage worker, '+(fail?'lost receipt is not retried':'exact synthetic package'),{skip:uid===0},async()=>{
  let now=Date.now(),loads=0;
  const dir=mkdtempSync(join(tmpdir(),'commercial-flow-'));chmodSync(dir,0o700);
  const ledger=new Outbox(':memory:'),db=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:');
  const draft=ledger.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const read=async(id:string)=>readReviewableDraft(ledger.db,id);
  const sessions=new OwnerSessions(async p=>p==='d'.repeat(64),()=>now);let cookie='';
  const pdf=Buffer.from('%PDF-1.4\nprivate synthetic fixture'),reference='https://example.com/fixture.pdf?private=synthetic',key=Buffer.alloc(32,7),reviewId='a'.repeat(64);
  const binding={purpose:'commercial-pdf-storage-v1',reviewId,draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+120000};
  const permit={purpose:'commercial-pdf-storage-permit-v1',binding,referenceCommitment:commercialReferenceCommitment(reference),host:'example.com',address:'8.8.8.8',expiresAt:now+60000};
  const consent=new CommercialPdfConsent(db,sessions,read,()=>now);
  const worker=new CommercialStorageWorker(workerDb,key,read,async ref=>{assert.equal(ref,reference);loads++;return Buffer.from(pdf);},(b,bytes,t)=>stageCommercialPdf(dir,uid,b,bytes,t),()=>now);
  const flow=new CommercialPdfStorageFlow(permit,consent,sessions,key,async(r,active)=>{assert.equal(r.payload.deadline,permit.expiresAt);const result=await worker.execute(r,active);if(fail)throw Error('lost receipt');return result;},()=>now);
  assert.throws(()=>flow.offer(reference+'x'));
  const offered=flow.offer(reference);assert.throws(()=>flow.offer(reference));
  const server=makeOwnerReviewHttp(sessions,new OwnerReviewPlans(db,ledger.db),()=>now,undefined,false,undefined,undefined,undefined,flow).listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();assert.ok(addr&&typeof addr!=='string');
  const call=(path:string,fields?:Record<string,string>,auth=true,extraCookie?:string)=>{
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string;location?:string;cookies?:string[]}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:addr.port,path,method:body===undefined?'GET':'POST',headers:{Host:new URL(OWNER_ORIGIN).host,...(extraCookie?{Cookie:extraCookie}:auth&&cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{Origin:OWNER_ORIGIN,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))})}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content,location:res.headers.location,cookies:res.headers['set-cookie']}));
      });req.on('error',reject);req.end(body);
    });
  };
  const csrf=(html:string,action:string)=>{const part=html.split('action="'+action+'"')[1];assert.ok(part);const m=part.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);return m[1];};
  try{
    const tracked=await call(offered.reviewPath+'&utm_source=chatgpt.com',undefined,false);
    assert.equal(tracked.status,303);assert.equal(tracked.location,offered.reviewPath);
    assert.equal((await call(offered.reviewPath+'&utm_source=other',undefined,false)).status,400);
    const login=await call(offered.reviewPath,undefined,false);assert.equal(login.status,200);
    const pre=login.cookies?.find(c=>c.startsWith('__Host-mail-prelogin='))?.split(';')[0];assert.ok(pre);
    const credentials={reviewId,csrf:csrf(login.body,'/owner/pdf-storage-login'),password:'d'.repeat(64)};
    assert.equal((await call('/owner/pdf-storage-login',credentials,false)).status,403);
    assert.equal((await call('/owner/pdf-login',credentials,false,pre)).status,404);
    const logged=await call('/owner/pdf-storage-login',credentials,false,pre);assert.equal(logged.status,303);
    assert.equal(logged.location,offered.reviewPath);
    cookie=logged.cookies?.find(c=>c.startsWith('__Host-mail-owner='))?.split(';')[0]??'';assert.ok(cookie);
    assert.equal(loads,0);
    assert.equal((await call('/owner/pdf-storage-login',credentials,false,pre)).status,403);
    const start=await call(offered.reviewPath);assert.equal(start.status,200);assert.equal(loads,0);
    const begin={reviewId,csrf:csrf(start.body,'/owner/pdf-storage-start')};
    const started=await call('/owner/pdf-storage-start',begin);assert.equal(started.status,303);
    assert.notEqual((await call('/owner/pdf-storage-start',begin)).status,303);
    const page=await call(started.location!);assert.equal(page.status,200);
    assert.match(page.body,/example\.com/);assert.match(page.body,/8\.8\.8\.8/);assert.ok(!page.body.includes(reference));
    assert.deepEqual(readdirSync(dir),[]);
    const fields={reviewId,csrf:csrf(page.body,'/owner/pdf-storage-approve')};
    assert.equal((await call('/owner/pdf-storage-approve',fields, false)).status,401);
    const result=await call('/owner/pdf-storage-approve',fields);assert.equal(result.status,fail?409:200);
    assert.match(result.body,fail?/Almacenamiento no confirmado/:/PDF almacenado/);
    assert.equal(loads,1);
    assert.notEqual((await call('/owner/pdf-storage-approve',fields)).status,200);assert.equal(loads,1);
    assert.equal(worker.receipt(reviewId).state,'stored');
    assert.equal(ledger.receipt(draft.id).status,'prepared');
    const stored=readStagedCommercialPdf(dir,uid,binding, draft,now);try{assert.deepEqual(stored.bytes,pdf);}finally{stored.bytes.fill(0);}
    now=binding.expiresAt+1;assert.equal(cleanupCommercialPdfStage(dir,uid,now).removed,1);
  }finally{flow.close();await new Promise<void>(r=>server.close(()=>r()));db.close();workerDb.close();ledger.close();rmSync(dir,{recursive:true,force:true});}
});
