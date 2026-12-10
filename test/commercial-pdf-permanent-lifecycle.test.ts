// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CommercialPdfProvisionJournal} from '../src/commercial-pdf-provision-journal.ts';
import {PermanentCommercialPdfLifecycle,type PermanentCommercialPdfPlatform} from '../src/commercial-pdf-permanent-lifecycle.ts';
import type {WorkerJob} from '../src/commercial-pdf-job-lifecycle.ts';
const start=100000;
function permit(id='a'){return {purpose:'commercial-pdf-storage-permit-v1',binding:{purpose:'commercial-pdf-storage-v1',reviewId:id.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:start+120000},referenceCommitment:'d'.repeat(64),host:'files.example.com',address:'8.8.8.8',expiresAt:start+60000};}
const setup=['assertIdle','claim','armExpiry','stage','startSocket','verifySocketAndIsolation','publishReady'];
const cleanup=['stopSocket','retractReady','stopInstances','assertQuiescent','removeCredentialsAndUnit','disarmExpiry'];
function fixture(db:DatabaseSync){
  let now=start;
  const journal=new CommercialPdfProvisionJournal(db,()=>now),events:string[]=[];
  const fail=new Set<string>();
  const call=async(name:string,job:WorkerJob)=>{
    events.push(name);
    if(name==='claim')assert.equal(journal.active()?.reviewId,job.reviewId);
    if(fail.has(name))throw Error('fixture failure');
  };
  const platform=Object.fromEntries([...setup,...cleanup].map(name=>[name,(job:WorkerJob)=>call(name,job)])) as unknown as PermanentCommercialPdfPlatform;
  platform.reconcileClosedJob=async job=>{await call('reconcile',job);return 'uncertain';};
  const create=()=>new PermanentCommercialPdfLifecycle(journal,platform,()=>now);
  return {journal,events,fail,create,advance:(n:number)=>{now=n;}};
}
test('ready follows isolation; close retains singleton until independent reconciliation',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=fixture(db),flow=f.create(),p=permit();
    await flow.activate(p,988,987);
    assert.deepEqual(f.events,setup);assert.equal(f.journal.active()?.state,'ready');
    await flow.close();
    assert.deepEqual(f.events,[...setup,...cleanup]);
    assert.equal(f.journal.active()?.state,'uncertain');
    await assert.rejects(f.create().activate(permit('e'),988,987));
    const r=await flow.recover(p,988,987);
    assert.equal(r.state,'closed');assert.equal(r.outcome,'uncertain');
    assert.equal(r.sent,false);assert.equal(r.approvalCreated,false);
    assert.equal(f.journal.active(),null);
    await assert.rejects(f.create().activate(p,988,987));
  }finally{db.close();}
});
test('failed OS claim never performs unowned cleanup and recovery is exact',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=fixture(db),flow=f.create(),p=permit();f.fail.add('claim');
    await assert.rejects(flow.activate(p,988,987));
    assert.deepEqual(f.events,['assertIdle','claim']);assert.equal(f.journal.active()?.state,'uncertain');
    const restarted=f.create();
    await assert.rejects(restarted.recover({...p,address:'1.1.1.1'},988,987));
    assert.deepEqual(f.events,['assertIdle','claim']);
    f.advance(p.expiresAt+1);
    await restarted.recover(p,988,987);
    assert.deepEqual(f.events,['assertIdle','claim','reconcile']);assert.equal(f.journal.active(),null);
  }finally{db.close();}
});
test('failed readiness or reconciliation cannot release the durable operation',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=fixture(db),flow=f.create(),p=permit();f.fail.add('publishReady');
    await assert.rejects(flow.activate(p,988,987));
    assert.deepEqual(f.events,[...setup,...cleanup]);assert.equal(f.journal.active()?.state,'uncertain');
    f.fail.add('reconcile');
    await assert.rejects(f.create().recover(p,988,987));
    assert.equal(f.journal.active()?.state,'uncertain');
    await assert.rejects(f.create().activate(permit('e'),988,987));
    f.fail.delete('reconcile');
    assert.equal((await f.create().recover(p,988,987)).state,'closed');
  }finally{db.close();}
});
test('failed idle check leaves no durable claim or cleanup',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const f=fixture(db);f.fail.add('assertIdle');
    await assert.rejects(f.create().activate(permit(),988,987));
    assert.equal(f.journal.active(),null);assert.deepEqual(f.events,['assertIdle']);
  }finally{db.close();}
});
