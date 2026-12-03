// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {makeDraft} from '../src/outbox.ts';
import {sha256,approvedPresentation} from '../src/reviewed-send.ts';
import {ownerGrantBytes,verifyOwnerGrant,GRANT_TTL_MS,MANIFEST_TTL_MS} from '../src/owner-review-grant.ts';

function fixture(){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const draft=makeDraft({brand:'kairoseth',leadId:'LEAD-9999',
    to:'recipient@example.invalid',subject:'Synthetic review',
    body:'Synthetic text only',basis:'Explicit test invitation',
    evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid');
  const pdf=Buffer.from('%PDF-1.4\nsynthetic test fixture\n%%EOF');
  const reviewedAt=1700000000000;
  const grant={version:1,audience:'mail-manager-reviewed-broker',
    ownerSubject:'owner-test',nonce:randomUUID(),draftId:draft.id,
    draftDigest:draft.digest,reviewedAt,expiresAt:reviewedAt+GRANT_TTL_MS,
    attachment:{filename:'profile.pdf',sha256:sha256(pdf),size:pdf.length}};
  const signature=sign(null,ownerGrantBytes(grant),privateKey).toString('base64url');
  const opts={publicKey,expectedOwner:'owner-test',draft,pdf,now:reviewedAt+1};
  return {grant,signature,opts,privateKey,reviewedAt};
}
test('owner grant produces exact candidate manifest without any writes',()=>{
  const {grant,signature,opts,reviewedAt}=fixture();
  const result=verifyOwnerGrant(grant,signature,opts);
  assert.equal(result.nonce,grant.nonce);
  assert.equal(result.approval.expiresAt,reviewedAt+MANIFEST_TTL_MS);
  assert.deepEqual(result.approval.attachment,grant.attachment);
  assert.deepEqual(approvedPresentation(result.approval,opts.draft,()=>opts.pdf,opts.now).attachment?.content,opts.pdf);
});
test('tampering with any signed field rejects approval',()=>{
  const {grant,signature,opts}=fixture();
  for(const changed of [
    {...grant,ownerSubject:'other-owner'},
    {...grant,nonce:randomUUID()},
    {...grant,draftId:randomUUID()},
    {...grant,draftDigest:'0'.repeat(64)},
    {...grant,reviewedAt:grant.reviewedAt-1,expiresAt:grant.expiresAt-1},
    {...grant,attachment:{...grant.attachment,filename:'other.pdf'}},
    {...grant,attachment:{...grant.attachment,sha256:'0'.repeat(64)}},
    {...grant,attachment:{...grant.attachment,size:grant.attachment.size+1}},
    {...grant,attachment:{...grant.attachment,url:'https://example.invalid'}},
    {...grant,audience:'other-service'},
    {...grant,path:'/tmp/other.pdf'}
  ])assert.throws(()=>verifyOwnerGrant(changed,signature,opts));
});
test('rejects incorrect owner, key, signature, ledger or PDF',()=>{
  const {grant,signature,opts,privateKey}=fixture();
  const other=generateKeyPairSync('ed25519');
  for(const changed of [
    {...opts,expectedOwner:'wrong-owner'},
    {...opts,publicKey:other.publicKey},
    {...opts,publicKey:privateKey},
    {...opts,draft:{...opts.draft,digest:'0'.repeat(64)}},
    {...opts,pdf:Buffer.from('%PDF-1.4\nchanged')},
    {...opts,now:NaN}
  ])assert.throws(()=>verifyOwnerGrant(grant,signature,changed));
  assert.throws(()=>verifyOwnerGrant(grant,signature+'=',opts));
});
test('rejects future, expired and overlong signed grants',()=>{
  const {grant,signature,opts,privateKey}=fixture();
  assert.throws(()=>verifyOwnerGrant(grant,signature,{...opts,now:grant.reviewedAt-1}));
  assert.throws(()=>verifyOwnerGrant(grant,signature,{...opts,now:grant.expiresAt}));
  const changed={...grant,expiresAt:grant.expiresAt+1};
  const signed=sign(null,ownerGrantBytes(changed),privateKey).toString('base64url');
  assert.throws(()=>verifyOwnerGrant(changed,signed,opts));
});

test('signed no-attachment grant cannot authorize a PDF and vice versa',()=>{
 const {grant,signature,opts,privateKey}=fixture();const empty={...grant,attachment:null};
 const signed=sign(null,ownerGrantBytes(empty),privateKey).toString('base64url');
 const verified=verifyOwnerGrant(empty,signed,{...opts,pdf:Buffer.alloc(0)});
 assert.equal(verified.approval.attachment,undefined);
 assert.equal(approvedPresentation(verified.approval,opts.draft,()=>{throw Error('No PDF may be read');},opts.now).attachment,undefined);
 assert.throws(()=>verifyOwnerGrant(empty,signed,opts),/Unexpected attachment/);
 assert.throws(()=>verifyOwnerGrant(empty,signature,{...opts,pdf:Buffer.alloc(0)}));
 assert.throws(()=>verifyOwnerGrant(grant,signed,opts));
});
