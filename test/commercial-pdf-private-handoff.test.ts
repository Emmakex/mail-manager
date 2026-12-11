// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {planCommercialDestination} from '../src/commercial-pdf-destination-review.ts';
import {planCommercialPdfPrivateHandoff,validateCommercialPdfReady,readCommercialPdfReady,CommercialPdfReadyLease} from '../src/commercial-pdf-private-handoff.ts';
import {commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
const now=100000,host='actual.example.com',reference='https://actual.example.com/fixture.pdf?synthetic=secret';
const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000};
const policy={purpose:'commercial-pdf-capture-v1',binding,expiresAt:now+90000};
const capture={reviewId:binding.reviewId,referenceHost:host,referenceCommitment:commercialReferenceCommitment(reference),expiresAt:policy.expiresAt,destinationPending:true,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false};
const hosts=[host],snapshot={host,addresses:['8.8.8.8','1.1.1.1'],resolvedAt:now};
const plan=planCommercialDestination(policy,capture,hosts,snapshot,now);
const selection={purpose:'commercial-pdf-destination-selection-v1',planDigest:plan.planDigest,address:'1.1.1.1',expiresAt:now+80000};
test('handoff candidate pairs inert job and exact redacted permit',()=>{
  const h=planCommercialPdfPrivateHandoff(policy,capture,hosts,snapshot,selection,988,987,now);
  const ready=JSON.parse(h.candidateReadyJson),permit=validateCommercialPdfReady(ready,policy,capture,988,987,now);
  assert.deepEqual(permit,JSON.parse(h.job.permitJson));
  assert.equal(h.readyPath,h.job.directory+'/ready.json');
  assert.match(h.job.candidateUnit,/^Environment=MAIL_COMMERCIAL_STORAGE_ENABLED=0$/m);
  assert.equal(permit.address,'1.1.1.1');assert.equal(permit.referenceCommitment,capture.referenceCommitment);
  assert.ok(!JSON.stringify(h).includes('synthetic=secret'));
  assert.throws(()=>readCommercialPdfReady(policy,capture,0,0,987,now));
  for(const changed of [{...ready,ownerUid:987},{...ready,storageUid:988},{...ready,extra:true},{...ready,permit:{...permit,host:'other.example.com'}},{...ready,permit:{...permit,referenceCommitment:'d'.repeat(64)}},{...ready,permit:{...permit,binding:{...binding,draftDigest:'d'.repeat(64)}}},{...ready,permit:{...permit,expiresAt:policy.expiresAt+1}}])
    assert.throws(()=>validateCommercialPdfReady(changed,policy,capture,988,987,now));
  assert.throws(()=>validateCommercialPdfReady(ready,policy,capture,988,987,now+80000));
  assert.throws(()=>planCommercialPdfPrivateHandoff(policy,capture,hosts,snapshot,{...selection,address:'9.9.9.9'},988,987,now));
});

test('ready lease binds once and permanently revokes on disappearance or changed permit',()=>{
  const h=planCommercialPdfPrivateHandoff(policy,capture,hosts,snapshot,selection,988,987,now);
  const permit=validateCommercialPdfReady(JSON.parse(h.candidateReadyJson),policy,capture,988,987,now);
  let current:typeof permit|undefined,binds=0,closes=0;
  const lease=new CommercialPdfReadyLease({bindReviewedPermit(raw){
    assert.deepEqual(raw,permit);binds++;
    return {reviewId:binding.reviewId,reviewPath:'/owner/pdf-storage-start?reviewId='+binding.reviewId,expiresAt:permit.expiresAt,attachmentStored:false,approvalCreated:false,sent:false};
  },close(){closes++;}},()=>{if(!current)throw Error('not ready');return current;});
  assert.equal(lease.active(),false);assert.throws(()=>lease.bind());assert.equal(binds,0);
  current=permit;lease.bind();lease.bind();assert.equal(binds,1);assert.equal(lease.active(),true);
  current=undefined;assert.equal(lease.active(),false);assert.equal(closes,1);
  current=permit;assert.throws(()=>lease.bind());assert.equal(lease.active(),false);assert.equal(binds,1);
  lease.close();assert.equal(closes,1);
  const second=new CommercialPdfReadyLease({bindReviewedPermit:()=>({reviewId:binding.reviewId,reviewPath:'/owner/pdf-storage-start?reviewId='+binding.reviewId,expiresAt:permit.expiresAt,attachmentStored:false,approvalCreated:false,sent:false}),close(){closes++;}},()=>{if(!current)throw Error('not ready');return current;});
  second.bind();current={...permit,address:'8.8.8.8'};assert.throws(()=>second.assertReady());assert.equal(closes,2);
});
