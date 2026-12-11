// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CommercialPdfProvisionJournal} from '../src/commercial-pdf-provision-journal.ts';
const start=100000;
function permit(id='a'){
  return {purpose:'commercial-pdf-storage-permit-v1',binding:{purpose:'commercial-pdf-storage-v1',
    reviewId:id.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),
    attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:start+120000},
    referenceCommitment:'d'.repeat(64),host:'files.example.com',address:'8.8.8.8',expiresAt:start+60000};
}
test('durable singleton and consumed ID survive process/database reopen',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pdf-provision-'));
  const path=join(dir,'journal.db');
  let db=new DatabaseSync(path);
  try{
    let j=new CommercialPdfProvisionJournal(db,()=>start);
    const claim=j.claim(permit());
    assert.throws(()=>j.claim(permit('e')));
    db.close();db=new DatabaseSync(path);
    j=new CommercialPdfProvisionJournal(db,()=>start+1);
    assert.equal(j.active()?.reviewId,claim.reviewId);
    assert.throws(()=>j.claim(permit('e')));
    j.markReady(claim);
    const closed=j.closeAfterReconciliation(claim,'stored');
    assert.equal(closed.outcome,'stored');
    assert.equal(closed.approvalCreated,false);assert.equal(closed.sent,false);
    assert.deepEqual(j.closeAfterReconciliation(claim,'stored'),closed);
    assert.throws(()=>j.closeAfterReconciliation(claim,'not-stored'));
    assert.equal(j.active(),null);
    db.close();db=new DatabaseSync(path);
    j=new CommercialPdfProvisionJournal(db,()=>start+2);
    assert.throws(()=>j.claim(permit()));
    assert.equal(j.claim(permit('e')).reviewId,'e'.repeat(64));
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
test('uncertainty blocks activation until verified cleanup; never reuses same review',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const j=new CommercialPdfProvisionJournal(db,()=>start);
    const claim=j.claim(permit());
    j.markUncertain(claim);
    assert.throws(()=>j.markReady(claim));
    assert.throws(()=>j.claim(permit('e')));
    assert.throws(()=>j.closeAfterReconciliation({...claim,permitDigest:'f'.repeat(64)},'not-stored'));
    assert.equal(j.closeAfterReconciliation(claim,'uncertain').outcome,'uncertain');
    assert.throws(()=>j.claim(permit()));
    j.claim(permit('e'));
  }finally{db.close();}
});
test('expired or mismatched claim never becomes ready; cleanup allowed after expiry',()=>{
  let now=start;const db=new DatabaseSync(':memory:');
  try{
    const j=new CommercialPdfProvisionJournal(db,()=>now);
    const claim=j.claim(permit());
    assert.throws(()=>j.markReady({...claim,permitDigest:'f'.repeat(64)}));
    now=permit().expiresAt;
    assert.throws(()=>j.markReady(claim));
    assert.throws(()=>j.claim(permit('e')));
    assert.equal(j.closeAfterReconciliation(claim,'uncertain').state,'closed');
    const receipt=JSON.stringify(j.receipt(claim.reviewId));
    for(const value of ['files.example.com','8.8.8.8','fixture.pdf','12345678-1234-4234-8234-123456789abc'])
      assert.equal(receipt.includes(value),false);
  }finally{db.close();}
});
test('two database connections cannot hold simultaneous claims',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pdf-provision-'));
  const a=new DatabaseSync(join(dir,'journal.db')),b=new DatabaseSync(join(dir,'journal.db'));
  try{
    const j=new CommercialPdfProvisionJournal(a,()=>start),k=new CommercialPdfProvisionJournal(b,()=>start);
    j.claim(permit());
    assert.throws(()=>k.claim(permit('e')));
    assert.equal(k.active()?.reviewId,'a'.repeat(64));
  }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true});}
});
