// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CommercialPdfCapturedFlow} from '../src/commercial-pdf-captured-flow.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {CommercialStorageWorker,commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {checkCommercialStoragePermit} from '../src/commercial-pdf-storage-permit.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {makeDraft} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
test('one capture, one exact later permit and independent browser consent; no new reference needed',async()=>{
  let now=100000,burns=0,loads=0,stages=0;
  const db=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:'),key=Buffer.alloc(32,7);
  const draft=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
  const pdf=Buffer.from('%PDF-1.4\nsynthetic'),reference='https://actual.example.com/fixture.pdf?synthetic=secret';
  const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+120000};
  const policy={purpose:'commercial-pdf-capture-v1',binding,expiresAt:now+60000};
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('d'.repeat(64));assert.ok(token);
  const read=async()=>draft,consent=new CommercialPdfConsent(db,sessions,read,()=>now);
  const permit={purpose:'commercial-pdf-storage-permit-v1',binding,host:'actual.example.com',address:'8.8.8.8',referenceCommitment:commercialReferenceCommitment(reference),expiresAt:now+50000};
  const worker=new CommercialStorageWorker(workerDb,key,read,async(ref,b,deadline)=>{
    checkCommercialStoragePermit(permit,ref,b,deadline,now);assert.equal(ref,reference);loads++;return Buffer.from(pdf);
  },(b,bytes)=>{assert.deepEqual(bytes,pdf);stages++;return {reviewId:b.reviewId,draftId:b.draftId,draftDigest:b.draftDigest,attachment:b.attachment,expiresAt:b.expiresAt,attachmentStored:true,approvalCreated:false,sent:false};},()=>now);
  const flow=new CommercialPdfCapturedFlow(policy,consent,sessions,key,(r,active)=>worker.execute(r,active),()=>{burns++;},()=>now);
  const input={draftId:draft.id,draftDigest:draft.digest,pdf:{download_url:reference,file_id:'fixture',mime_type:'application/pdf',file_name:'fixture.pdf'}};
  try{
    assert.throws(()=>flow.bindReviewedPermit(permit));
    assert.throws(()=>flow.capture({...input,pdf:{...input.pdf,file_name:'other.pdf'}}));
    const captured=flow.capture(input);
    assert.equal(burns,1);assert.equal(captured.referenceHost,'actual.example.com');assert.equal(captured.destinationPending,true);
    assert.equal(captured.referenceCommitment,permit.referenceCommitment);assert.ok(!JSON.stringify(captured).includes('secret'));
    assert.equal(loads,0);assert.equal(stages,0);
    assert.throws(()=>flow.capture({...input,pdf:{...input.pdf,download_url:'https://changed.example.com/fixture.pdf'}}));
    assert.throws(()=>flow.previewStart(binding.reviewId,token));
    assert.throws(()=>flow.bindReviewedPermit({...permit,host:'changed.example.com'}));
    assert.throws(()=>flow.bindReviewedPermit({...permit,referenceCommitment:'f'.repeat(64)}));
    assert.throws(()=>flow.bindReviewedPermit({...permit,address:'127.0.0.1'}));
    assert.throws(()=>flow.bindReviewedPermit({...permit,expiresAt:policy.expiresAt+1}));
    assert.throws(()=>flow.bindReviewedPermit({...permit,binding:{...binding,draftDigest:'f'.repeat(64)}}));
    const offered=flow.bindReviewedPermit(permit);assert.equal(offered.attachmentStored,false);
    assert.throws(()=>flow.bindReviewedPermit(permit));assert.equal(loads,0);
    await assert.rejects(flow.store(binding.reviewId,token));
    assert.equal(loads,0);
    const start=flow.previewStart(binding.reviewId,token);
    await flow.start(binding.reviewId,token,start.csrf);
    const review=await flow.review(binding.reviewId,token);
    assert.equal(review.target.host,permit.host);assert.equal(review.target.address,permit.address);
    await flow.decide(binding.reviewId,token,review.approve,'approve');
    const stored=await flow.store(binding.reviewId,token);
    assert.equal(stored.attachmentStored,true);assert.equal(stored.approvalCreated,false);assert.equal(stored.sent,false);
    assert.equal(loads,1);assert.equal(stages,1);
    await assert.rejects(flow.store(binding.reviewId,token));assert.equal(loads,1);
  }finally{flow.close();db.close();workerDb.close();}
});
test('captured reference expires without a destination or any dispatch',async()=>{
  let now=100000;
  const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>now),key=Buffer.alloc(32,1);
  const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000};
  const consent=new CommercialPdfConsent(db,sessions,async()=>{throw Error('not called');},()=>now);
  const flow=new CommercialPdfCapturedFlow({purpose:'commercial-pdf-capture-v1',binding,expiresAt:now+60000},consent,sessions,key,async()=>{throw Error('not called');},()=>{},()=>now);
  try{
    flow.capture({draftId:binding.draftId,draftDigest:binding.draftDigest,pdf:{download_url:'https://example.com/fixture.pdf',file_id:'fixture',mime_type:'application/pdf',file_name:'fixture.pdf'}});
    now+=60000;
    assert.throws(()=>flow.bindReviewedPermit({}));assert.throws(()=>flow.previewStart(binding.reviewId,'invalid'));
  }finally{flow.close();db.close();}
});
