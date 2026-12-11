// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {request} from 'node:http';
import {once} from 'node:events';
import {OwnerSessions,OWNER_ORIGIN,ownerCookie} from '../src/owner-review-session.ts';
import {OwnerReviewPlans,readReviewableDraft} from '../src/owner-review-plans.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {Outbox} from '../src/outbox.ts';
import {makeOwnerReviewHttp} from '../src/owner-review-http.ts';

test('storage HTTP is opt-in, authenticated, exact and independent of diagnostic/send approval',async()=>{
  const ledger=new Outbox(':memory:'),db=new DatabaseSync(':memory:');
  const now=100000,sessions=new OwnerSessions(async()=>true,()=>now);
  const plans=new OwnerReviewPlans(db,ledger.db),token=await sessions.login('d'.repeat(64));
  assert.ok(token);
  const draft=ledger.prepare({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture <img>',body:'Synthetic <script>alert(1)</script>',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const reviewId='a'.repeat(64);
  const input={binding:{purpose:'commercial-pdf-storage-v1',reviewId,draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'profile.pdf',size:42,sha256:'b'.repeat(64)},expiresAt:now+60000},referenceCommitment:'c'.repeat(64)};
  const storage=new CommercialPdfConsent(db,sessions,async id=>readReviewableDraft(ledger.db,id),()=>now);
  await storage.begin(input,token);
  const server=makeOwnerReviewHttp(sessions,plans,()=>now,undefined,false,undefined,undefined,storage).listen(0,'127.0.0.1');
  const disabled=makeOwnerReviewHttp(sessions,plans,()=>now).listen(0,'127.0.0.1');
  await Promise.all([once(server,'listening'),once(disabled,'listening')]);
  const cookie=ownerCookie(token).split(';')[0];
  const call=(path:string,fields?:Record<string,string>,headers:Record<string,string>={},target=server)=>{
    const addr=target.address();assert.ok(addr&&typeof addr!=='string');
    const body=fields?new URLSearchParams(fields).toString():undefined;
    return new Promise<{status:number;body:string}>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:addr.port,path,method:body===undefined?'GET':'POST',headers:{Host:new URL(OWNER_ORIGIN).host,...(body===undefined?{}:{Origin:OWNER_ORIGIN,'Content-Type':'application/x-www-form-urlencoded','Content-Length':String(Buffer.byteLength(body))}),...headers}},res=>{
        let content='';res.setEncoding('utf8');res.on('data',v=>{content+=v;});res.on('end',()=>resolve({status:res.statusCode!,body:content}));
      });req.on('error',reject);req.end(body);
    });
  };
  const path='/owner/pdf-storage-review?reviewId='+reviewId,approve='/owner/pdf-storage-approve',reject='/owner/pdf-storage-reject';
  const owner={Cookie:cookie};
  try{
    assert.equal((await call(path,undefined,owner,disabled)).status,404);
    assert.equal((await call(path)).status,401);
    assert.equal((await call(path+'&reviewId='+reviewId,undefined,owner)).status,400);
    const wrong=sessions.issuePdfPilotReview(token,{reviewId,commitment:'f'.repeat(64)},now+60000);
    assert.equal((await call(approve,{reviewId,csrf:wrong.approve},owner)).status,403);
    const p=await call(path,undefined,owner);assert.equal(p.status,200);
    assert.match(p.body,/profile\.pdf/);assert.match(p.body,/42 bytes/);
    assert.ok(p.body.includes(draft.digest));assert.ok(p.body.includes('b'.repeat(64)));
    assert.ok(!p.body.includes(input.referenceCommitment));assert.ok(!p.body.includes('<script>'));
    assert.match(p.body,/&lt;script&gt;/);
    const csrf=(action:string)=>{const part=p.body.split('action="'+action+'"')[1];assert.ok(part);const m=part.match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);return m[1];};
    const fields={reviewId,csrf:csrf(approve)};
    assert.equal((await call(approve,fields)).status,401);
    assert.equal((await call(approve,fields,{...owner,Origin:'https://example.invalid'})).status,403);
    assert.equal((await call(approve,{...fields,extra:'1'},owner)).status,400);
    assert.equal((await call(approve,{reviewId,csrf:csrf(reject)},owner)).status,403);
    assert.equal((await call('/owner/approve',fields,owner)).status,404);
    const accepted=await call(approve,fields,owner);assert.equal(accepted.status,200);
    assert.match(accepted.body,/Almacenamiento autorizado/);assert.match(accepted.body,/No se ha aprobado ni enviado/);
    assert.equal((await call(approve,fields,owner)).status,403);
    assert.equal(ledger.receipt(draft.id).status,'prepared');
    const grant=await storage.claim(input,token);assert.equal(grant.active(),true);
    await assert.rejects(storage.claim(input,token));
    const second='e'.repeat(64);
    const input2={...input,binding:{...input.binding,reviewId:second}};
    await storage.begin(input2,token);
    const q=await call('/owner/pdf-storage-review?reviewId='+second,undefined,owner);
    assert.equal(q.status,200);
    const m=q.body.split('action="'+reject+'"')[1].match(/name="csrf" value="([a-f0-9]{64})"/);assert.ok(m);
    assert.equal((await call(reject,{reviewId:second,csrf:m[1]},owner)).status,200);
    await assert.rejects(storage.claim(input2,token));
  }finally{
    await Promise.all([server,disabled].map(s=>new Promise<void>(resolve=>s.close(()=>resolve()))));db.close();ledger.close();
  }
});
