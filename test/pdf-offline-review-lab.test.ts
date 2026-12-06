// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OfflinePdfReviewLab} from '../src/pdf-offline-review-lab.ts';

const pdf={download_url:'https://fixture.example.test/a?sig=synthetic-secret',file_id:'fixture-id',file_name:'fixture.pdf',mime_type:'application/pdf'};
const binding={subject:'synthetic-owner',session:'session-1'};
const review={reviewed:true as const,host:'fixture.example.test',expectedSha256:'a'.repeat(64),expiresAt:2000};
const deny=/^Error: PDF laboratory review rejected\.$/;
test('exact synthetic review matches once, grants no destination or provenance',()=>{
  const lab=new OfflinePdfReviewLab(()=>1000);
  const nonce=lab.issueSynthetic(pdf,binding,review);
  const result=lab.consumeSynthetic(nonce,pdf,binding,review);
  assert.deepEqual(result,{labMatch:true,destinationApproved:false,provenanceVerified:false,bytesRetrieved:false,attachmentStored:false,approvalCreated:false,sent:false});
  assert.throws(()=>lab.consumeSynthetic(nonce,pdf,binding,review),deny);
  for(const secret of ['synthetic-secret','fixture-id','fixture.pdf',nonce])assert.ok(!JSON.stringify(result).includes(secret));
});
test('unknown, lookalike or noncanonical destinations denied before issuance',()=>{
  const lab=new OfflinePdfReviewLab(()=>1000);
  for(const download_url of ['https://other.example.test/a','https://fixture.example.test.evil.test/a','https://user:secret@fixture.example.test/a','https://fixture.example.test:443/a','http://fixture.example.test/a'])
    assert.throws(()=>lab.issueSynthetic({...pdf,download_url},binding,review),deny);
});
test('no implicit review, missing PDF MIME or invalid digest',()=>{
  const lab=new OfflinePdfReviewLab(()=>1000);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,reviewed:false} as unknown as typeof review),deny);
  assert.throws(()=>lab.issueSynthetic({...pdf,mime_type:undefined},binding,review),deny);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,expectedSha256:'bad'}),deny);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,host:'*.example.test'}),deny);
});
test('reference path, query, ID, filename and MIME are bound',()=>{
  for(const altered of [{...pdf,download_url:'https://fixture.example.test/b?sig=synthetic-secret'},{...pdf,download_url:'https://fixture.example.test/a?sig=other'},{...pdf,file_id:'other'},{...pdf,file_name:'other.pdf'},{...pdf,mime_type:'text/html'}]){
    const lab=new OfflinePdfReviewLab(()=>1000),nonce=lab.issueSynthetic(pdf,binding,review);
    assert.throws(()=>lab.consumeSynthetic(nonce,altered,binding,review),deny);
    assert.throws(()=>lab.consumeSynthetic(nonce,pdf,binding,review),deny);
  }
});
test('subject, session, digest and expiry substitution are denied',()=>{
  for(const [b,r] of [[{...binding,subject:'other'},review],[{...binding,session:'other'},review],[binding,{...review,expectedSha256:'b'.repeat(64)}],[binding,{...review,expiresAt:3000}]] as const){
    const lab=new OfflinePdfReviewLab(()=>1000),nonce=lab.issueSynthetic(pdf,binding,review);
    assert.throws(()=>lab.consumeSynthetic(nonce,pdf,b,r),deny);
  }
});
test('expiry and bounded TTL including exact deadline',()=>{
  let now=1000;const lab=new OfflinePdfReviewLab(()=>now);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,expiresAt:now}),deny);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,{...review,expiresAt:now+900001}),deny);
  const nonce=lab.issueSynthetic(pdf,binding,review);now=2000;
  assert.throws(()=>lab.consumeSynthetic(nonce,pdf,binding,review),deny);
});
test('clock regression, malformed nonce and process-local state fail closed',()=>{
  let now=1000;const lab=new OfflinePdfReviewLab(()=>now),nonce=lab.issueSynthetic(pdf,binding,review);
  assert.throws(()=>new OfflinePdfReviewLab(()=>now).consumeSynthetic(nonce,pdf,binding,review),deny);
  assert.throws(()=>lab.consumeSynthetic('secret-invalid',pdf,binding,review),deny);
  now=999;assert.throws(()=>lab.consumeSynthetic(nonce,pdf,binding,review),deny);
});
test('concurrent attempts within one process yield exactly one match',async()=>{
  const lab=new OfflinePdfReviewLab(()=>1000),nonce=lab.issueSynthetic(pdf,binding,review);
  const results=await Promise.allSettled(Array.from({length:8},()=>Promise.resolve().then(()=>lab.consumeSynthetic(nonce,pdf,binding,review))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
});
test('bounded pending capacity and expiry cleanup',()=>{
  let now=1000;const lab=new OfflinePdfReviewLab(()=>now);
  for(let i=0;i<128;i++)lab.issueSynthetic(pdf,binding,review);
  assert.throws(()=>lab.issueSynthetic(pdf,binding,review),deny);
  now=2000;assert.match(lab.issueSynthetic(pdf,binding,{...review,expiresAt:3000}),/^[a-f0-9]{64}$/);
});
