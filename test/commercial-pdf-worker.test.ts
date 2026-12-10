// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,chmodSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {CommercialStorageWorker,commercialReferenceCommitment,dispatchCommercialStorage,type CommercialStorageRequest} from '../src/commercial-pdf-worker.ts';
import {stageCommercialPdf,readStagedCommercialPdf,cleanupCommercialPdfStage} from '../src/commercial-pdf-stage.ts';
import {makeDraft} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
const key=Buffer.alloc(32,7),reference='synthetic-private-reference',pdf=Buffer.from('%PDF-1.4\nprivate synthetic fixture');
const uid=process.getuid?.()??0;
test('owner decision to independent one-use worker, exact PDF and durable result',{skip:uid===0},async()=>{
  let now=Date.now(),loads=0;
  const dir=mkdtempSync(join(tmpdir(),'commercial-worker-'));chmodSync(dir,0o700);
  const ownerDb=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:');
  const draft=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('d'.repeat(64));
  const consent=new CommercialPdfConsent(ownerDb,sessions,async()=>draft,()=>now);
  const input={binding:{purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+60000},referenceCommitment:commercialReferenceCommitment(reference)};
  let captured:CommercialStorageRequest|undefined;
  const worker=new CommercialStorageWorker(workerDb,key,async()=>draft,async ref=>{assert.equal(ref,reference);loads++;return Buffer.from(pdf);},(b,bytes,t)=>stageCommercialPdf(dir,uid,b,bytes,t),()=>now);
  const dispatch=(r:CommercialStorageRequest,active:()=>boolean)=>{captured=r;return worker.execute(r,active);};
  try{
    await consent.begin(input,token);
    await assert.rejects(dispatchCommercialStorage(consent,input,reference,token,key,dispatch,()=>now));
    const page=await consent.review(input.binding.reviewId,token);
    await consent.decide(input.binding.reviewId,token,page.approve,'approve');
    await assert.rejects(dispatchCommercialStorage(consent,input,'different',token,key,dispatch,()=>now));
    const result=await dispatchCommercialStorage(consent,input,reference,token,key,dispatch,()=>now);
    assert.equal(result.attachmentStored,true);assert.equal(result.approvalCreated,false);assert.equal(result.sent,false);assert.equal(loads,1);
    assert.deepEqual(worker.receipt(input.binding.reviewId),{state:'stored',receipt:result});
    assert.equal(workerDb.prepare('SELECT phase FROM commercial_pdf_worker_progress WHERE review_id=?').get(input.binding.reviewId)?.phase,'stored');
    assert.ok(captured);const saved=captured;
    await assert.rejects(worker.execute({...saved,mac:'0'.repeat(64)},()=>true));
    await assert.rejects(worker.execute({...saved,payload:{...saved.payload,reference:'other'}},()=>true));
    await assert.rejects(worker.execute(saved,()=>true));
    await assert.rejects(dispatchCommercialStorage(consent,input,reference,token,key,dispatch,()=>now));
    assert.equal(loads,1);
    const read=readStagedCommercialPdf(dir,uid,input.binding,draft,now);try{assert.deepEqual(read.bytes,pdf);}finally{read.bytes.fill(0);}
    now=input.binding.expiresAt+1;assert.equal(cleanupCommercialPdfStage(dir,uid,now).removed,1);assert.deepEqual(readdirSync(dir),[]);
  }finally{ownerDb.close();workerDb.close();rmSync(dir,{recursive:true,force:true});}
});
test('failed or corrupted worker transfer is uncertain and cannot be replayed',async()=>{
  const now=100000,ownerDb=new DatabaseSync(':memory:'),workerDb=new DatabaseSync(':memory:');
  const draft=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Fixture',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('d'.repeat(64));
  const consent=new CommercialPdfConsent(ownerDb,sessions,async()=>draft,()=>now);
  const input={binding:{purpose:'commercial-pdf-storage-v1',reviewId:'e'.repeat(64),draftId:draft.id,draftDigest:draft.digest,attachment:{filename:'profile.pdf',size:pdf.length,sha256:sha256(pdf)},expiresAt:now+60000},referenceCommitment:commercialReferenceCommitment(reference)};
  let loads=0,stages=0,captured:CommercialStorageRequest|undefined;
  const worker=new CommercialStorageWorker(workerDb,key,async()=>draft,async()=>{loads++;return Buffer.from('%PDF-wrong');},()=>{stages++;throw Error('must not stage');},()=>now);
  const dispatch=(r:CommercialStorageRequest,active:()=>boolean)=>{captured=r;return worker.execute(r,active);};
  try{
    await consent.begin(input,token);const p=await consent.review(input.binding.reviewId,token);
    await consent.decide(input.binding.reviewId,token,p.approve,'approve');
    await assert.rejects(dispatchCommercialStorage(consent,input,reference,token,key,dispatch,()=>now));
    assert.deepEqual(worker.receipt(input.binding.reviewId),{state:'uncertain'});
    assert.ok(captured);await assert.rejects(worker.execute(captured,()=>true));
    await assert.rejects(dispatchCommercialStorage(consent,input,reference,token,key,dispatch,()=>now));
    assert.equal(loads,1);assert.equal(stages,0);
    assert.equal(workerDb.prepare('SELECT phase FROM commercial_pdf_worker_progress WHERE review_id=?').get(input.binding.reviewId)?.phase,'validate-pdf');
  }finally{ownerDb.close();workerDb.close();}
});
