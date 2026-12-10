// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ReusableCommercialPdfOwner,type ReusablePdfBoundary} from '../src/commercial-pdf-reusable-owner.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {CommercialStorageWorker} from '../src/commercial-pdf-worker.ts';
import {verifyOwnerPdfDestination} from '../src/commercial-pdf-owner-destination.ts';
import {planCommercialDestination} from '../src/commercial-pdf-destination-review.ts';
import {checkCommercialStoragePermit,type CommercialStoragePermit} from '../src/commercial-pdf-storage-permit.ts';
import {makeDraft} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
const start=100000,host='files.example.com',address='8.8.8.8';
async function fixture(){
  let now=start,loads=0,stages=0,finishes=0,failFinish=false;
  const db=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:');
  const workerKey=Buffer.alloc(32,7),destinationKey=Buffer.alloc(32,8);
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('f'.repeat(64));assert.ok(token);
  const drafts=[1,2].map(n=>makeDraft({brand:'iaempleado',leadId:'LEAD-999'+n,to:'recipient'+n+'@example.invalid',subject:'Fixture '+n,body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now));
  const pdf=Buffer.from('%PDF-1.4\nsynthetic'),reference='https://'+host+'/fixture.pdf?synthetic=secret';
  const attachment={filename:'fixture.pdf',size:pdf.length,sha256:sha256(pdf)};
  const readDraft=async(id:string)=>{const d=drafts.find(x=>x.id===id);if(!d)throw Error('draft');return d;};
  const consent=new CommercialPdfConsent(db,sessions,readDraft,()=>now);
  let published:Parameters<ReusablePdfBoundary['publish']>|undefined;
  let inputs:Parameters<typeof verifyOwnerPdfDestination>[1]|undefined;
  let permit:CommercialStoragePermit|undefined;
  const worker=new CommercialStorageWorker(workerDb,workerKey,readDraft,async(ref,b,deadline)=>{
    assert.ok(permit);checkCommercialStoragePermit(permit,ref,b,deadline,now);assert.equal(ref,reference);loads++;return Buffer.from(pdf);
  },(b,bytes)=>{assert.deepEqual(bytes,pdf);stages++;return {reviewId:b.reviewId,draftId:b.draftId,draftDigest:b.draftDigest,attachment:b.attachment,expiresAt:b.expiresAt,attachmentStored:true,approvalCreated:false,sent:false};},()=>now);
  const boundary:ReusablePdfBoundary={
    readDraft,
    publish(policy,receipt){assert.equal(permit,undefined);published=[policy,receipt];},
    readReady(policy,receipt){assert.ok(permit);assert.deepEqual(policy.binding,permit.binding);assert.equal(receipt.referenceCommitment,permit.referenceCommitment);return permit;},
    async preview(id){assert.ok(published);const [policy,capture]=published;assert.equal(id,capture.reviewId);
      const snapshot={host,addresses:[address],resolvedAt:now};
      inputs={policy,capture,hosts:[host],snapshot};
      const plan=planCommercialDestination(policy,capture,[host],snapshot,now);
      return {reviewId:id,snapshot,address,expiresAt:plan.expiresAt};
    },
    async provision(id,envelope){assert.ok(inputs);permit=verifyOwnerPdfDestination(envelope,inputs,destinationKey,now);assert.equal(permit.binding.reviewId,id);
      return {reviewId:id,expiresAt:permit.expiresAt,workerReady:true,attachmentStored:false,approvalCreated:false,sent:false};
    },
    async finish(id){assert.ok(permit);assert.equal(permit.binding.reviewId,id);finishes++;if(failFinish)throw Error('cleanup unavailable');permit=undefined;
      return {reviewId:id,closed:true,outcome:loads?'stored':'uncertain',approvalCreated:false,sent:false};
    },
    dispatch:(r,active)=>worker.execute(r,active)
  };
  const make=()=>new ReusableCommercialPdfOwner(db,sessions,consent,boundary,workerKey,destinationKey,()=>now);
  const input=(i:number)=>({draftId:drafts[i].id,draftDigest:drafts[i].digest,attachment,pdf:{download_url:reference,file_id:'fixture',mime_type:'application/pdf',file_name:attachment.filename}});
  const authorize=async(owner:ReusableCommercialPdfOwner,id:string)=>{
    const preview=await owner.preview(id,token);assert.ok(preview);
    await owner.approve(id,token,preview.csrf,address);
    const p=owner.previewStart(id,token);await owner.start(id,token,p.csrf);
    return owner.review(id,token);
  };
  return {db,workerDb,make,input,token,authorize,advance:(n:number)=>{now=n;},fail:()=>{failFinish=true;},counts:()=>({loads,stages,finishes})};
}
test('same portal processes successive exact drafts without restart and never repeats consumed reference',async()=>{
  const f=await fixture(),owner=f.make();
  try{
    await assert.rejects(owner.capture({...f.input(0),attachment:undefined}));
    await assert.rejects(owner.capture({...f.input(0),draftDigest:'0'.repeat(64)}));
    const a=await owner.capture(f.input(0));
    assert.equal(a.bytesRetrieved,false);assert.equal(f.counts().loads,0);
    await assert.rejects(owner.capture(f.input(1)));
    const p=await f.authorize(owner,a.reviewId);
    assert.equal(f.counts().loads,0);
    await owner.decide(a.reviewId,f.token,p.approve,'approve');
    const stored=await owner.store(a.reviewId,f.token);
    assert.equal(stored.attachmentStored,true);assert.equal(stored.sent,false);
    assert.deepEqual(f.counts(),{loads:1,stages:1,finishes:1});
    await assert.rejects(owner.capture(f.input(0)));
    const b=await owner.capture(f.input(1));assert.notEqual(b.reviewId,a.reviewId);
    const q=await f.authorize(owner,b.reviewId);
    await owner.decide(b.reviewId,f.token,q.reject,'reject');
    assert.deepEqual(f.counts(),{loads:1,stages:1,finishes:2});
    const rows=f.db.prepare('SELECT * FROM commercial_pdf_reusable_capture').all();
    assert.equal(rows.length,2);assert.ok(rows.every(r=>r.finished===1));
    assert.ok(!JSON.stringify(rows).includes('synthetic=secret'));
  }finally{owner.close();f.db.close();f.workerDb.close();}
});
test('uncertain cleanup retains durable exclusion and does not repeat transfer',async()=>{
  const f=await fixture(),owner=f.make();
  try{
    const a=await owner.capture(f.input(0)),p=await f.authorize(owner,a.reviewId);
    await owner.decide(a.reviewId,f.token,p.approve,'approve');f.fail();
    assert.equal((await owner.store(a.reviewId,f.token)).attachmentStored,true);
    await assert.rejects(owner.capture(f.input(1)));
    const restarted=f.make();
    try{await assert.rejects(restarted.capture(f.input(1)));await assert.rejects(restarted.capture(f.input(0)));}
    finally{restarted.close();}
    assert.deepEqual(f.counts(),{loads:1,stages:1,finishes:1});
  }finally{owner.close();f.db.close();f.workerDb.close();}
});
