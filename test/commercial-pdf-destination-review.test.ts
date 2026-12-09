// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {commercialDestinationHost,planCommercialDestination,issueReviewedCommercialPermit} from '../src/commercial-pdf-destination-review.ts';
import {commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {checkCommercialStoragePermit} from '../src/commercial-pdf-storage-permit.ts';
const now=100000,host='actual.example.com',reference='https://actual.example.com/fixture.pdf?synthetic=secret';
const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000};
const policy={purpose:'commercial-pdf-capture-v1',binding,expiresAt:now+90000};
const capture={reviewId:binding.reviewId,referenceHost:host,referenceCommitment:commercialReferenceCommitment(reference),expiresAt:policy.expiresAt,destinationPending:true,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false};
const hosts=[host,'other.example.com'],snapshot={host,addresses:['8.8.8.8','1.1.1.1'],resolvedAt:now};
const plan=()=>planCommercialDestination(policy,capture,hosts,snapshot,now);
const selection=()=>({purpose:'commercial-pdf-destination-selection-v1',planDigest:plan().planDigest,address:'1.1.1.1',expiresAt:now+80000});
test('reviewed plan binds exact captured reference, independently configured host and one DNS IPv4',()=>{
  assert.equal(commercialDestinationHost(policy,capture,hosts,now),host);
  const p=plan();assert.deepEqual(p.addresses,['1.1.1.1','8.8.8.8']);assert.ok(!JSON.stringify(p).includes('secret'));
  assert.equal(planCommercialDestination(policy,capture,hosts,{...snapshot,addresses:[...snapshot.addresses].reverse()},now).planDigest,p.planDigest);
  const permit=issueReviewedCommercialPermit(policy,capture,hosts,snapshot,selection(),now);
  assert.equal(permit.address,'1.1.1.1');assert.equal(permit.host,host);
  checkCommercialStoragePermit(permit,reference,permit.binding,now+1000,now);
  assert.throws(()=>checkCommercialStoragePermit(permit,reference+'changed',permit.binding,now+1000,now));
});
test('fail closed on any unapproved host, changed capture, snapshot or selection',()=>{
  for(const list of [['example.com'],['*.example.com'],[host,host]])assert.throws(()=>commercialDestinationHost(policy,capture,list,now));
  for(const changed of [{...capture,reviewId:'d'.repeat(64)},{...capture,expiresAt:capture.expiresAt-1},{...capture,referenceHost:'evil.example.com'},{...capture,bytesRetrieved:true}])assert.throws(()=>commercialDestinationHost(policy,changed,hosts,now));
  for(const bad of [{...snapshot,host:'other.example.com'},{...snapshot,addresses:['8.8.8.8','127.0.0.1']},{...snapshot,addresses:['169.254.169.254']},{...snapshot,addresses:['224.0.0.1']},{...snapshot,addresses:['::1']},{...snapshot,addresses:[]},{...snapshot,addresses:['1.1.1.1','1.1.1.1']},{...snapshot,resolvedAt:now+1},{...snapshot,resolvedAt:now-60000}])assert.throws(()=>planCommercialDestination(policy,capture,hosts,bad,now));
  for(const bad of [{...selection(),address:'9.9.9.9'},{...selection(),planDigest:'d'.repeat(64)},{...selection(),expiresAt:now},{...selection(),expiresAt:policy.expiresAt+1}])assert.throws(()=>issueReviewedCommercialPermit(policy,capture,hosts,snapshot,bad,now));
  assert.throws(()=>issueReviewedCommercialPermit(policy,{...capture,referenceCommitment:'d'.repeat(64)},hosts,snapshot,selection(),now));
  assert.throws(()=>issueReviewedCommercialPermit(policy,capture,hosts,{...snapshot,addresses:['1.1.1.1']},selection(),now));
  assert.throws(()=>issueReviewedCommercialPermit(policy,capture,hosts,snapshot,selection(),now+60000));
});
