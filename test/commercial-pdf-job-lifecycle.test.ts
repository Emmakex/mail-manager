// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CommercialJobLifecycle,type CommercialJobPlatform,type WorkerJob} from '../src/commercial-pdf-job-lifecycle.ts';
const start=100000;
const permit={purpose:'commercial-pdf-storage-permit-v1',binding:{purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:start+120000},referenceCommitment:'d'.repeat(64),host:'files.example.com',address:'8.8.8.8',expiresAt:start+60000};
const setup=['assertIdle','claim','armExpiry','stage','startSocket','verifySocketAndIsolation','publishReady'];
const cleanup=['stopSocket','retractReady','stopInstances','assertQuiescent','removeCredentialsAndUnit','disarmExpiry'];
function fixture(fail:string[]=[],advance?:string){
  const events:string[]=[];let now=start;
  const call=async(name:string,job:WorkerJob)=>{
    events.push(name);assert.equal(job.reviewId,permit.binding.reviewId);assert.equal(job.networkAddress,'8.8.8.8/32');
    if(advance===name)now=permit.expiresAt;
    if(fail.includes(name))throw Error('fixture failure');
  };
  const platform=Object.fromEntries([...setup,...cleanup].map(name=>[name,(job:WorkerJob)=>call(name,job)])) as unknown as CommercialJobPlatform;
  platform.publishReady=async(job,raw)=>{
    const ready=JSON.parse(raw);assert.deepEqual(ready.permit,permit);assert.equal(ready.ownerUid,988);assert.equal(ready.storageUid,987);
    await call('publishReady',job);
  };
  return {events,flow:new CommercialJobLifecycle(platform,()=>now)};
}
test('one reviewed job, readiness last, shutdown before credential cleanup',async()=>{
  const {events,flow}=fixture();
  const a=flow.activate(permit,988,987);
  await assert.rejects(flow.activate(permit,988,987));
  assert.deepEqual(await a,{reviewId:permit.binding.reviewId,expiresAt:permit.expiresAt});
  assert.equal(flow.state,'ready');assert.deepEqual(events,setup);
  await flow.close();assert.equal(flow.state,'closed');assert.deepEqual(events,[...setup,...cleanup]);
  await assert.rejects(flow.activate(permit,988,987));await assert.rejects(flow.close());
});
test('failed claim never cleans another job',async()=>{
  for(const name of ['assertIdle','claim']){
    const {events,flow}=fixture([name]);await assert.rejects(flow.activate(permit,988,987));
    assert.deepEqual(events,setup.slice(0,setup.indexOf(name)+1));assert.equal(flow.state,'uncertain');
  }
});
test('every post-claim activation failure revokes and cleans in order',async()=>{
  for(const name of setup.slice(2)){
    const {events,flow}=fixture([name]);await assert.rejects(flow.activate(permit,988,987));
    assert.deepEqual(events,[...setup.slice(0,setup.indexOf(name)+1),...cleanup]);assert.equal(flow.state,'closed');
  }
});
test('expiry and failed quiescence block readiness or credential removal',async()=>{
  const expired=fixture([], 'stage');await assert.rejects(expired.flow.activate(permit,988,987));
  assert.deepEqual(expired.events,[...setup.slice(0,4),...cleanup]);
  for(const name of cleanup.slice(0,4)){
    const {events,flow}=fixture([name]);await flow.activate(permit,988,987);await assert.rejects(flow.close());
    assert.deepEqual(events,[...setup,...cleanup.slice(0,4)]);assert.equal(flow.state,'uncertain');
  }
});
