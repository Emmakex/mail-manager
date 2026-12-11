// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {CommercialPdfStorageFlow} from '../src/commercial-pdf-storage-flow.ts';
import {commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {makeCommercialPdfIntake} from '../src/commercial-pdf-intake.ts';
test('exact selected PDF offer consumes only the private offer marker; no transfer',()=>{
  const now=100000,reference='https://example.com/fixture.pdf?synthetic=1';
  const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000};
  const permit={purpose:'commercial-pdf-storage-permit-v1',binding,referenceCommitment:commercialReferenceCommitment(reference),host:'example.com',address:'8.8.8.8',expiresAt:now+60000};
  const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>now);
  let burns=0,dispatches=0;
  const consent=new CommercialPdfConsent(db,sessions,async()=>{throw Error('not called');},()=>now);
  const flow=new CommercialPdfStorageFlow(permit,consent,sessions,Buffer.alloc(32,7),async()=>{dispatches++;throw Error('not called');},()=>now);
  const intake=makeCommercialPdfIntake(permit,flow,()=>{burns++;},()=>now);
  const input={draftId:binding.draftId,draftDigest:binding.draftDigest,pdf:{download_url:reference,file_id:'synthetic-fixture',mime_type:'application/pdf',file_name:'fixture.pdf'}};
  try{
    assert.throws(()=>intake.offer({...input,draftDigest:'d'.repeat(64)}));
    assert.throws(()=>intake.offer({...input,pdf:{...input.pdf,download_url:reference+'x'}}));
    assert.equal(burns,0);
    const result=intake.offer(input);
    assert.deepEqual(result,{reviewId:binding.reviewId,reviewPath:'/owner/pdf-storage-start?reviewId='+binding.reviewId,expiresAt:permit.expiresAt,attachmentStored:false,approvalCreated:false,sent:false});
    assert.throws(()=>intake.offer(input));assert.equal(burns,1);assert.equal(dispatches,0);
    assert.ok(!JSON.stringify(result).includes(reference));
  }finally{flow.close();db.close();}
});
