// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCommercialStoragePermit,checkCommercialStoragePermit} from '../src/commercial-pdf-storage-permit.ts';
import {commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
import {commercialPdfBindingSchema} from '../src/commercial-pdf-stage.ts';
const now=100000,reference='https://example.com/fixture.pdf?synthetic=1';
const binding=commercialPdfBindingSchema.parse({purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+60000});
const permit={purpose:'commercial-pdf-storage-permit-v1',binding,referenceCommitment:commercialReferenceCommitment(reference),host:'example.com',address:'8.8.8.8',expiresAt:now+30000};
test('commercial permit is exact and time-bound; no network access',()=>{
  assert.deepEqual(checkCommercialStoragePermit(permit,reference,binding,now+1000,now),permit);
  assert.throws(()=>checkCommercialStoragePermit(permit,reference+'2',binding,now+1000,now));
  assert.throws(()=>checkCommercialStoragePermit(permit,reference,{...binding,draftDigest:'d'.repeat(64)},now+1000,now));
  assert.throws(()=>checkCommercialStoragePermit(permit,reference,binding,permit.expiresAt+1,now));
  assert.throws(()=>parseCommercialStoragePermit(permit,permit.expiresAt));
  assert.throws(()=>parseCommercialStoragePermit({...permit,address:'127.0.0.1'},now));
  assert.throws(()=>parseCommercialStoragePermit({...permit,address:'169.254.169.254'},now));
  assert.throws(()=>checkCommercialStoragePermit({...permit,host:'example.org'},reference,binding,now+1000,now));
  assert.throws(()=>parseCommercialStoragePermit({...permit,purpose:'digest-only'},now));
});
