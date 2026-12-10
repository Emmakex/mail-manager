// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {previewOwnerPdfDestination,authorizeOwnerPdfDestination,verifyOwnerPdfDestination} from '../src/commercial-pdf-owner-destination.ts';
const start=100000;
const address='8.8.8.8',host='files.example.com',id='a'.repeat(64);
const key=Buffer.alloc(32,7);
function inputs(){
  const expiresAt=start+120000;
  return {policy:{purpose:'commercial-pdf-capture-v1',expiresAt,binding:{purpose:'commercial-pdf-storage-v1',reviewId:id,
    draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt}},
    capture:{reviewId:id,referenceHost:host,referenceCommitment:'d'.repeat(64),expiresAt,destinationPending:true,bytesRetrieved:false,
      attachmentStored:false,approvalCreated:false,sent:false,provenanceVerified:false},
    hosts:[host],snapshot:{host,addresses:[address,'1.1.1.1'],resolvedAt:start}};
}
async function fixture(){
  let now=start;
  const sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('f'.repeat(64));
  assert.ok(token);
  return {sessions,token,advance:(n:number)=>{now=n;}};
}
test('exact authenticated destination decision is single-use and root verifies independently',async()=>{
  const {sessions,token}=await fixture(),i=inputs();
  const p=previewOwnerPdfDestination(sessions,token,i,address,start);
  const grant=authorizeOwnerPdfDestination(sessions,token,p.csrf,i,address,key,start);
  const permit=verifyOwnerPdfDestination(grant,i,key,start+1);
  assert.equal(permit.binding.reviewId,id);assert.equal(permit.address,address);
  assert.equal(permit.referenceCommitment,i.capture.referenceCommitment);
  assert.throws(()=>authorizeOwnerPdfDestination(sessions,token,p.csrf,i,address,key,start));
  assert.throws(()=>verifyOwnerPdfDestination(grant,i,Buffer.alloc(32,8),start+1));
  assert.throws(()=>verifyOwnerPdfDestination({...grant,decision:{...grant.decision,address:'1.1.1.1'}},i,key,start+1));
  assert.throws(()=>verifyOwnerPdfDestination(grant,{...i,capture:{...i.capture,referenceCommitment:'e'.repeat(64)}},key,start+1));
  assert.throws(()=>verifyOwnerPdfDestination(grant,{...i,snapshot:{...i.snapshot,resolvedAt:start+1}},key,start+2));
  assert.throws(()=>verifyOwnerPdfDestination(grant,i,key,start+60000));
});
test('rejects unauthenticated, changed destination, stale DNS and unknown host',async()=>{
  const {sessions,token,advance}=await fixture(),i=inputs();
  assert.throws(()=>previewOwnerPdfDestination(sessions,'0'.repeat(64),i,address,start));
  assert.throws(()=>previewOwnerPdfDestination(sessions,token,i,'9.9.9.9',start));
  assert.throws(()=>previewOwnerPdfDestination(sessions,token,{...i,hosts:['other.example.com']},address,start));
  const p=previewOwnerPdfDestination(sessions,token,i,address,start);
  assert.throws(()=>authorizeOwnerPdfDestination(sessions,token,p.csrf,i,'1.1.1.1',key,start));
  advance(start+60000);
  assert.throws(()=>authorizeOwnerPdfDestination(sessions,token,p.csrf,i,address,key,start+60000));
});
test('logout invalidates pending destination consent',async()=>{
  const {sessions,token}=await fixture(),i=inputs();
  const p=previewOwnerPdfDestination(sessions,token,i,address,start);
  const logout=sessions.issue(token,{purpose:'logout'});
  assert.equal(sessions.logout(token,logout),true);
  assert.throws(()=>authorizeOwnerPdfDestination(sessions,token,p.csrf,i,address,key,start));
});
