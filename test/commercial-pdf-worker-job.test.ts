// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {renderCommercialPdfWorkerJob} from '../src/commercial-pdf-worker-job.ts';
import {commercialReferenceCommitment} from '../src/commercial-pdf-worker.ts';
const now=100000;
const reference='https://actual.example.com/fixture.pdf?synthetic=secret';
const binding={purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:'12345678-1234-4234-8234-123456789abc',draftDigest:'b'.repeat(64),attachment:{filename:'fixture.pdf',size:42,sha256:'c'.repeat(64)},expiresAt:now+120000};
const permit={purpose:'commercial-pdf-storage-permit-v1',binding,host:'actual.example.com',address:'8.8.8.8',referenceCommitment:commercialReferenceCommitment(reference),expiresAt:now+60000};
test('worker job is an inert exact template with one IP pin and per-review credential paths',()=>{
  const job=renderCommercialPdfWorkerJob(permit,988,987,now);
  const dir='/run/mail-pdf-storage/jobs/'+binding.reviewId;
  const expected=readFileSync(new URL('../ops/mail-commercial-pdf-storage@.service.example',import.meta.url),'utf8')
    .replace('@OWNER_UID@','988').replace('@REVIEWED_IPV4@','8.8.8.8')
    .replace('LoadCredential=permit.json:/run/mail-pdf-storage/permit.json','LoadCredential=permit.json:'+dir+'/permit.json')
    .replace('LoadCredential=worker.key:/run/mail-pdf-storage/worker.key','LoadCredential=worker.key:'+dir+'/worker.key');
  assert.equal(job.candidateUnit,expected);
  assert.equal(job.candidateUnit.match(/^IPAddressAllow=.*$/gm)?.length,1);
  assert.match(job.candidateUnit,/^IPAddressDeny=any$/m);
  assert.match(job.candidateUnit,/^IPAddressAllow=8\.8\.8\.8\/32$/m);
  assert.match(job.candidateUnit,/^Environment=MAIL_COMMERCIAL_STORAGE_ENABLED=0$/m);
  assert.equal(job.networkAddress,'8.8.8.8/32');
  assert.equal(job.permitPath,dir+'/permit.json');assert.equal(job.keyPath,dir+'/worker.key');
  assert.deepEqual(JSON.parse(job.permitJson),permit);
  assert.ok(!JSON.stringify(job).includes('synthetic=secret'));assert.equal(job.activationRequired,true);
  const second=renderCommercialPdfWorkerJob({...permit,binding:{...binding,reviewId:'d'.repeat(64)},address:'1.1.1.1'},988,987,now);
  assert.notEqual(job.directory,second.directory);assert.notEqual(job.keyPath,second.keyPath);
  assert.match(second.candidateUnit,/^IPAddressAllow=1\.1\.1\.1\/32$/m);
  assert.ok(!second.candidateUnit.includes(job.directory));assert.ok(!second.candidateUnit.includes(job.networkAddress));
});
test('worker job rejects malformed, expired or non-exact permits and unsafe identities',()=>{
  for(const raw of [{...permit,purpose:'commercial-pdf-storage-policy-v1'},{...permit,address:'127.0.0.1'},{...permit,address:'8.8.8.8\nIPAddressAllow=any'},{...permit,expiresAt:now},{...permit,binding:{...binding,reviewId:'../escape'}},{...permit,reference:'https://example.com/'}])
    assert.throws(()=>renderCommercialPdfWorkerJob(raw,988,987,now));
  for(const [owner,storage] of [[0,987],[988,0],[988,988],[-1,987],[988,987.5],[4294967295,987]])
    assert.throws(()=>renderCommercialPdfWorkerJob(permit,owner,storage,now));
});
