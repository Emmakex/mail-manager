// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {CommercialPdfDynamicFlow} from '../src/commercial-pdf-dynamic-flow.ts';
import {CommercialStorageWorker,commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {deriveCommercialStoragePermit,checkCommercialStorageConfig} from '../src/commercial-pdf-storage-permit.ts';
import {makeDraft} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
test('reference captured after policy setup; only approved exact authenticated dispatch can load bytes',async()=>{
  let now=100000,burns=0,loads=0,stages=0;
  const diagnostics:string[]=[];
  const db=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:'),key=Buffer.alloc(32,7);
  const draft=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
  const pdf=Buffer.from('%PDF-1.4\nsynthetic');
  const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'fixture.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+120000};
  const policy={purpose:'commercial-pdf-storage-policy-v1',binding,host:'example.com',address:'8.8.8.8',expiresAt:now+60000};
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('d'.repeat(64));assert.ok(token);
  const read=async()=>draft,consent=new CommercialPdfConsent(db,sessions,read,()=>now);
  const worker=new CommercialStorageWorker(workerDb,key,read,async(ref,b,deadline)=>{
    const permit=checkCommercialStorageConfig(policy,ref,b,deadline,now);
    assert.equal(permit.referenceCommitment,commercialReferenceCommitment(ref));loads++;return Buffer.from(pdf);
  },(b,bytes)=>{assert.deepEqual(bytes,pdf);stages++;return {reviewId:b.reviewId,draftId:b.draftId,draftDigest:b.draftDigest,attachment:b.attachment,expiresAt:b.expiresAt,attachmentStored:true,approvalCreated:false,sent:false};},()=>now);
  const flow=new CommercialPdfDynamicFlow(policy,consent,sessions,key,(r,active)=>worker.execute(r,active),()=>{burns++;},()=>now,code=>diagnostics.push(code));
  // The actual signed reference is not part of the pre-provisioned policy.
  const reference='https://example.com/fixture.pdf?synthetic=selected-later';
  const input={draftId:draft.id,draftDigest:draft.digest,pdf:{download_url:reference,file_id:'fixture',mime_type:'application/pdf',file_name:'fixture.pdf'}};
  try{
    assert.throws(()=>flow.offer({...input,pdf:{...input.pdf,download_url:'https://other.example.com/fixture.pdf'}}));
    assert.throws(()=>flow.offer({...input,draftDigest:'f'.repeat(64)}));
    assert.throws(()=>flow.offer({...input,pdf:{...input.pdf,mime_type:undefined}}));
    assert.throws(()=>flow.offer({...input,pdf:{...input.pdf,file_name:'other.pdf'}}));
    assert.deepEqual(diagnostics,['REFERENCE_OR_DESTINATION_REJECTED','DRAFT_BINDING_MISMATCH','MIME_MISSING','FILENAME_MISMATCH']);
    assert.equal(burns,0);
    const offered=flow.offer(input);assert.equal(burns,1);assert.equal(loads,0);
    assert.equal(offered.attachmentStored,false);assert.ok(!JSON.stringify(offered).includes(reference));
    assert.throws(()=>flow.offer(input));
    await assert.rejects(flow.store(binding.reviewId,token));
    assert.equal(loads,0);
    const start=flow.previewStart(binding.reviewId,token);
    await flow.start(binding.reviewId,token,start.csrf);
    const review=await flow.review(binding.reviewId,token);
    assert.equal(review.target.host,policy.host);assert.equal(review.target.address,policy.address);
    await flow.decide(binding.reviewId,token,review.approve,'approve');
    const r=await flow.store(binding.reviewId,token);assert.equal(r.attachmentStored,true);
    assert.equal(loads,1);assert.equal(stages,1);
    await assert.rejects(flow.store(binding.reviewId,token));assert.equal(loads,1);
    assert.throws(()=>deriveCommercialStoragePermit(policy,'https://other.example.com/fixture.pdf',now));
    assert.throws(()=>deriveCommercialStoragePermit({...policy,address:'127.0.0.1'},reference,now));
    now=policy.expiresAt;assert.throws(()=>deriveCommercialStoragePermit(policy,reference,now));
  }finally{flow.close();db.close();workerDb.close();}
});
