// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Outbox} from '../src/outbox.ts';
import {sha256} from '../src/reviewed-send.ts';
import {ownerGrantBytes,GRANT_TTL_MS} from '../src/owner-review-grant.ts';
import {OwnerReviewLedger} from '../src/owner-review-ledger.ts';

function fixture(){
  const directory=mkdtempSync(join(tmpdir(),'owner-review-test-'));
  const box=new Outbox(':memory:');
  const path=join(directory,'reviews.sqlite');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const draft=box.draft(box.prepare({brand:'kairoseth',leadId:'LEAD-9999',
    to:'recipient@example.invalid',subject:'Synthetic review',
    body:'Synthetic text only',basis:'Explicit test invitation',
    evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
  const pdf=Buffer.from('%PDF-1.4\nsynthetic test fixture\n%%EOF');
  const reviewedAt=1700000000000;
  const grant={version:1,audience:'mail-manager-reviewed-broker',
    ownerSubject:'owner-test',nonce:randomUUID(),draftId:draft.id,
    draftDigest:draft.digest,reviewedAt,expiresAt:reviewedAt+GRANT_TTL_MS,
    attachment:{filename:'profile.pdf',sha256:sha256(pdf),size:pdf.length}};
  const signed=(g:unknown)=>sign(null,ownerGrantBytes(g),privateKey).toString('base64url');
  const opts={outbox:box.db,publicKey,expectedOwner:'owner-test',now:reviewedAt+1};
  return {path,box,draft,pdf,grant,signed,opts,cleanup(){box.close();rmSync(directory,{recursive:true,force:true});}};
}

test('reservation survives reopen; same nonce and different nonce for same draft denied',()=>{
  const f=fixture();
  let ledger=new OwnerReviewLedger(f.path);
  try{
    const signature=f.signed(f.grant);
    assert.equal(ledger.status(f.draft.id),null);
    const result=ledger.reserve(f.grant,signature,f.pdf,f.opts);
    assert.equal(result.nonce,f.grant.nonce);
    assert.equal(ledger.status(f.draft.id)?.state,'reserved');
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
    ledger.close();
    ledger=new OwnerReviewLedger(f.path);
    assert.equal(ledger.status(f.draft.id)?.attachment_sha256,sha256(f.pdf));
    assert.throws(()=>ledger.reserve(f.grant,signature,f.pdf,f.opts),/already reserved/);
    const fresh={...f.grant,nonce:randomUUID()};
    assert.throws(()=>ledger.reserve(fresh,f.signed(fresh),f.pdf,f.opts),/already reserved/);
  }finally{ledger.close();f.cleanup();}
});

test('same nonce for a different valid draft is denied',()=>{
  const f=fixture(),ledger=new OwnerReviewLedger(f.path);
  try{
    ledger.reserve(f.grant,f.signed(f.grant),f.pdf,f.opts);
    const d=f.box.draft(f.box.prepare({brand:'kairoseth',leadId:'LEAD-9998',
      to:'different@example.invalid',subject:'Another test',
      body:'Synthetic text',basis:'Explicit test invitation',
      evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid').id);
    const g={...f.grant,draftId:d.id,draftDigest:d.digest};
    assert.throws(()=>ledger.reserve(g,f.signed(g),f.pdf,f.opts),/already reserved/);
    assert.equal(ledger.status(d.id),null);
  }finally{ledger.close();f.cleanup();}
});

test('invalid signature, changed PDF and expired grant leave no reservation',()=>{
  const f=fixture(),ledger=new OwnerReviewLedger(f.path);
  try{
    const signature=f.signed(f.grant);
    assert.throws(()=>ledger.reserve(f.grant,'invalid',f.pdf,f.opts));
    assert.throws(()=>ledger.reserve(f.grant,signature,Buffer.from('%PDF-1.4 changed'),f.opts));
    assert.throws(()=>ledger.reserve(f.grant,signature,f.pdf,{...f.opts,now:f.grant.expiresAt}));
    assert.equal(ledger.status(f.draft.id),null);
    assert.equal(f.box.receipt(f.draft.id).status,'prepared');
  }finally{ledger.close();f.cleanup();}
});

test('suppressed recipient cannot reserve an otherwise valid grant',()=>{
  const f=fixture(),ledger=new OwnerReviewLedger(f.path);
  try{
    f.box.suppress(f.draft.to,'owner-block');
    assert.throws(()=>ledger.reserve(f.grant,f.signed(f.grant),f.pdf,f.opts),/Recipient blocked/);
    assert.equal(ledger.status(f.draft.id),null);
  }finally{ledger.close();f.cleanup();}
});

test('claimed or terminal draft cannot reserve another grant',()=>{
  const f=fixture(),ledger=new OwnerReviewLedger(f.path);
  try{
    f.box.claim(f.draft.id,f.draft.digest);
    assert.throws(()=>ledger.reserve(f.grant,f.signed(f.grant),f.pdf,f.opts),/not prepared/);
    f.box.finish(f.draft.id,'accepted');
    assert.throws(()=>ledger.reserve(f.grant,f.signed(f.grant),f.pdf,f.opts),/not prepared/);
    assert.equal(ledger.status(f.draft.id),null);
  }finally{ledger.close();f.cleanup();}
});

test('no-attachment reservation is durable and blocks later attachment substitution',()=>{
 const f=fixture();let ledger=new OwnerReviewLedger(f.path);try{
 const g={...f.grant,attachment:null};const bytes=Buffer.alloc(0);const sig=f.signed(g);
 assert.throws(()=>ledger.reserve(g,sig,f.pdf,f.opts),/Unexpected attachment/);
 assert.equal(ledger.status(f.draft.id),null);
 const r=ledger.reserve(g,sig,bytes,f.opts);assert.equal(r.approval.attachment,undefined);
 ledger.close();ledger=new OwnerReviewLedger(f.path);
 assert.equal(ledger.status(f.draft.id)?.attachment_sha256,null);
 assert.equal(ledger.status(f.draft.id)?.attachment_size,null);
 assert.throws(()=>ledger.reserve(f.grant,f.signed(f.grant),f.pdf,f.opts),/already reserved/);
 }finally{ledger.close();f.cleanup();}
});
