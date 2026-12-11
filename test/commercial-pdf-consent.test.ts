// Copyright (c) 2026 Eduardo Yauri. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OwnerSessions} from '../src/owner-review-session.ts';
import {CommercialPdfConsent} from '../src/commercial-pdf-consent.ts';
import {makeDraft} from '../src/outbox.ts';
const now=100000;
const d=makeDraft({brand:'iaempleado',leadId:'LEAD-9999',to:'recipient@example.invalid',subject:'Synthetic review',body:'Synthetic fixture',basis:'Explicit test invitation',evidenceUrl:'https://example.invalid/invite'},'sender@example.invalid',now);
const input={binding:{purpose:'commercial-pdf-storage-v1',reviewId:'a'.repeat(64),draftId:d.id,draftDigest:d.digest,attachment:{filename:'profile.pdf',size:42,sha256:'b'.repeat(64)},expiresAt:now+60000},referenceCommitment:'c'.repeat(64)};
test('storage grant is owner-session bound, exact and one-shot; diagnostic CSRF cannot authorize it',async()=>{
  const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>now),token=await sessions.login('d'.repeat(64));
  let live=d;
  const store=new CommercialPdfConsent(db,sessions,async()=>live,()=>now);
  try{
    await assert.rejects(store.begin(input,'e'.repeat(64)));
    await store.begin(input,token);
    await assert.rejects(store.claim(input,token));
    const wrong=sessions.issuePdfPilotReview(token,{reviewId:input.binding.reviewId,commitment:'f'.repeat(64)},now+60000);
    await assert.rejects(store.decide(input.binding.reviewId,token,wrong.approve,'approve'));
    const p=await store.review(input.binding.reviewId,token);
    assert.equal(p.to,d.to);assert.equal(p.binding.attachment.filename,'profile.pdf');
    assert.equal((await store.decide(input.binding.reviewId,token,p.approve,'approve')).state,'authorized');
    await assert.rejects(store.decide(input.binding.reviewId,token,p.approve,'approve'));
    await assert.rejects(store.claim({...input,referenceCommitment:'e'.repeat(64)},token));
    live={...d,digest:'f'.repeat(64)};
    await assert.rejects(store.claim(input,token));
    live=d;
    const grant=await store.claim(input,token);assert.equal(grant.active(),true);
    await assert.rejects(store.claim(input,token));
    await assert.rejects(new CommercialPdfConsent(db,sessions,async()=>d,()=>now).claim(input,token));
  }finally{db.close();}
});
test('rejection, expiration and new browser session cannot authorize storage',async()=>{
  let clock=now;
  const db=new DatabaseSync(':memory:'),sessions=new OwnerSessions(async()=>true,()=>clock),token=await sessions.login('d'.repeat(64));
  const store=new CommercialPdfConsent(db,sessions,async()=>d,()=>clock);
  try{
    await store.begin(input,token);
    const p=await store.review(input.binding.reviewId,token);
    await store.decide(input.binding.reviewId,token,p.reject,'reject');
    await assert.rejects(store.claim(input,token));
    const b={...input,binding:{...input.binding,reviewId:'e'.repeat(64)}};
    await store.begin(b,token);
    const q=await store.review(b.binding.reviewId,token);
    const token2=await sessions.login('d'.repeat(64));
    await assert.rejects(store.decide(b.binding.reviewId,token2,q.approve,'approve'));
    clock=now+60000;
    await assert.rejects(store.review(b.binding.reviewId,token2));
  }finally{db.close();}
});
