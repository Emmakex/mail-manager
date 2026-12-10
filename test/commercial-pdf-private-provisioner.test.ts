// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {previewOwnerPdfDestination,authorizeOwnerPdfDestination} from '../src/commercial-pdf-owner-destination.ts';
import {CommercialPdfProvisionJournal} from '../src/commercial-pdf-provision-journal.ts';
import {PermanentCommercialPdfLifecycle,type PermanentCommercialPdfPlatform} from '../src/commercial-pdf-permanent-lifecycle.ts';
import {PrivatePdfProvisioner,type PrivatePdfProvisionBoundary} from '../src/commercial-pdf-private-provisioner.ts';
import type {WorkerJob} from '../src/commercial-pdf-job-lifecycle.ts';
const start=100000,key=Buffer.alloc(32,7),host='files.example.com',address='8.8.8.8',id='a'.repeat(64);
function inputs(){
  const expiresAt=start+120000;
  return {policy:{purpose:'commercial-pdf-capture-v1',expiresAt,binding:{purpose:'commercial-pdf-storage-v1',reviewId:id,
    draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt}},
    capture:{reviewId:id,referenceHost:host,referenceCommitment:'d'.repeat(64),expiresAt,destinationPending:true,bytesRetrieved:false,
      attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false},
    hosts:[host],snapshot:{host,addresses:[address],resolvedAt:start}};
}
async function fixture(db:DatabaseSync){
  let now=start,locked=false,blocked=false,failIdle=false;
  const i=inputs(),events:string[]=[];
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('f'.repeat(64));
  assert.ok(token);
  const preview=previewOwnerPdfDestination(sessions,token,i,address,now);
  const grant=authorizeOwnerPdfDestination(sessions,token,preview.csrf,i,address,key,now);
  const journal=new CommercialPdfProvisionJournal(db,()=>now);
  const methods=['assertIdle','claim','armExpiry','stage','startSocket','verifySocketAndIsolation','publishReady','stopSocket','retractReady','stopInstances','assertQuiescent','removeCredentialsAndUnit','disarmExpiry'];
  const platform=Object.fromEntries(methods.map(name=>[name,async(job:WorkerJob)=>{
    assert.ok(locked);assert.equal(job.reviewId,id);events.push(name);
    if(name==='assertIdle'&&failIdle)throw Error('idle');
    if(name==='claim')assert.equal(journal.active()?.reviewId,id);
  }])) as unknown as PermanentCommercialPdfPlatform;
  platform.reconcileClosedJob=async job=>{assert.ok(locked);assert.equal(job.reviewId,id);events.push('reconcile');return 'uncertain';};
  const boundary:PrivatePdfProvisionBoundary={
    async exclusive(operation){assert.equal(locked,false);locked=true;try{return await operation();}finally{locked=false;}},
    async loadInputs(reviewId){assert.ok(locked);assert.equal(reviewId,id);return i;},
    async assertPreparedDraft(draftId,digest){assert.ok(locked);assert.equal(draftId,i.policy.binding.draftId);assert.equal(digest,i.policy.binding.draftDigest);if(blocked)throw Error('draft unavailable');}
  };
  const make=()=>new PrivatePdfProvisioner(db,journal,new PermanentCommercialPdfLifecycle(journal,platform,()=>now),boundary,key,988,987,()=>now);
  return {make,grant,journal,events,advance:(n:number)=>{now=n;},block:()=>{blocked=true;},failIdle:()=>{failIdle=true;}};
}
test('signed browser decision reaches private lifecycle; restart recovery uses persisted permit only',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=await fixture(db),p=f.make();
    const r=await p.provision({reviewId:id},f.grant);
    assert.equal(r.workerReady,true);assert.equal(r.attachmentStored,false);assert.equal(r.sent,false);
    assert.equal(f.journal.active()?.state,'ready');
    await assert.rejects(f.make().provision({reviewId:id},f.grant));
    f.advance(start+120001);
    const recovered=await f.make().recover();
    assert.equal(recovered?.outcome,'uncertain');assert.equal(f.journal.active(),null);
    const row=db.prepare('SELECT permit FROM pdf_destination_consumed WHERE review_id=?').get(id);
    assert.equal(row?.permit,null);
    await assert.rejects(f.make().provision({reviewId:id},f.grant));
  }finally{db.close();}
});
test('tampered grant or blocked draft cannot reserve or activate worker',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=await fixture(db),p=f.make();
    await assert.rejects(p.provision({reviewId:id},{...f.grant,mac:'0'.repeat(64)}));
    f.block();
    await assert.rejects(p.provision({reviewId:id},f.grant));
    assert.deepEqual(f.events,[]);assert.equal(f.journal.active(),null);
    assert.equal(db.prepare('SELECT 1 FROM pdf_destination_consumed').get(),undefined);
  }finally{db.close();}
});
test('ambiguous pre-claim failure burns review; recovery never cleans unowned job',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=await fixture(db);f.failIdle();
    await assert.rejects(f.make().provision({reviewId:id},f.grant));
    assert.equal(f.journal.active(),null);
    await assert.rejects(f.make().provision({reviewId:id},f.grant));
    assert.equal(await f.make().recover(),null);
    assert.deepEqual(f.events,['assertIdle']);
  }finally{db.close();}
});
test('recovery rejects corrupted original permit without invoking platform',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=await fixture(db);
    await f.make().provision({reviewId:id},f.grant);
    db.prepare('UPDATE pdf_destination_consumed SET permit=? WHERE review_id=?').run('{}',id);
    await assert.rejects(f.make().recover());
    assert.equal(f.events.includes('reconcile'),false);assert.equal(f.journal.active()?.state,'ready');
  }finally{db.close();}
});
